package ai

import (
	"context"
	"encoding/json"
	"fmt"
	"sort"
	"strings"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/capabilitydriver"
	"github.com/nimiplatform/nimi/runtime/internal/executionintent"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
	"github.com/nimiplatform/nimi/runtime/internal/nimillm"
	"google.golang.org/grpc/codes"
)

// scenarioJobRouteAdapter encapsulates route-owned ScenarioJob lifecycle hooks
// behind a RoutePolicy-keyed contract so each execution route (Local, Cloud,
// and future routes) owns its own submission, disk capture encode/decode,
// persisted validation, receipt/observation, cancellation, and custody rules.
type scenarioJobRouteAdapter interface {
	// Route returns the canonical RoutePolicy handled by this adapter.
	Route() runtimev1.RoutePolicy

	// ValidIntent reports whether intent is complete and valid for this route.
	ValidIntent(intent executionintent.Intent) bool

	// Submit dispatches a validated ASYNC_JOB SubmitScenarioJobRequest onto this
	// route's capture and execution path.
	Submit(
		ctx context.Context,
		s *Service,
		req *runtimev1.SubmitScenarioJobRequest,
		intent executionintent.Intent,
		mode runtimev1.ExecutionMode,
		ignored []*runtimev1.IgnoredScenarioExtension,
	) (*runtimev1.SubmitScenarioJobResponse, error)

	// EncodeDiskCapture marshals this route's private captured inputs from record
	// onto its disk field in row, preserving wire-format compatibility.
	EncodeDiskCapture(jobID string, record *scenarioJobRecord, row *scenarioJobDiskRecord) error

	// DecodeDiskCapture strictly decodes this route's private captured inputs
	// from row into record. Called for every registered route on load so
	// cross-route contamination is always decoded and rejected by validation.
	DecodeDiskCapture(row *scenarioJobDiskRecord, record *scenarioJobRecord) error

	// HasCapturedInputs reports whether record carries private captured inputs
	// belonging to this route.
	HasCapturedInputs(record *scenarioJobRecord) bool

	// ClearCapturedInputs clears this route's private captured inputs from record
	// and returns a rollback closure to restore them if persistence fails.
	ClearCapturedInputs(record *scenarioJobRecord) func()

	// ValidatePersistedJob validates route-specific invariants on the public
	// ScenarioJob row itself (independent of whether private captures were
	// disposed).
	ValidatePersistedJob(job *runtimev1.ScenarioJob) error

	// ValidateCapturedInputs validates this route's private captured inputs
	// against record.job after cross-route exclusivity has been verified.
	ValidateCapturedInputs(record *scenarioJobRecord) error

	// AcceptsExecutionOnRunning reports whether entering RUNNING for an ASYNC_JOB
	// immediately proves accepted execution and possible dispatch (true for
	// Local; false for networked routes such as Cloud or External, which stay
	// UNKNOWN until explicit dispatch-intent / receipt persistence).
	AcceptsExecutionOnRunning() bool

	// ValidatePersistedReceiptAndResult validates route-specific persisted
	// receipt and staged async result invariants.
	ValidatePersistedReceiptAndResult(record *scenarioJobRecord) error

	// ValidateNativeResult validates a staged AsyncTaskObservation for record.
	ValidateNativeResult(record *scenarioJobRecord) error

	// HasRecoveryHandle reports whether record holds a remote execution handle
	// (e.g., native receipt) that supports live observation recovery, stop
	// confirmation, and surviving Runtime restart when persisted.
	HasRecoveryHandle(record *scenarioJobRecord) bool

	// HasObservationWork reports whether record has route-specific remote
	// observation work eligible for a fresh GetScenarioJob claim.
	HasObservationWork(record *scenarioJobRecord) bool

	// HasTerminalCleanupWork reports whether a terminal record still has route-
	// specific remote cleanup work eligible for an observation claim.
	HasTerminalCleanupWork(record *scenarioJobRecord) bool

	// HasPrivateRetentionDuty reports whether public eviction must keep the
	// private record alive until route-owned resources are released.
	HasPrivateRetentionDuty(record *scenarioJobRecord) bool

	// Observe runs one claimed finite observation or stop-observation turn for
	// jobID after common result-candidate commit handling.
	Observe(ctx context.Context, s *Service, jobID string, version uint64)

	// AfterCancel runs route-specific post-cancellation work and returns the
	// public Job snapshot for CancelScenarioJob.
	AfterCancel(ctx context.Context, s *Service, job *runtimev1.ScenarioJob) *runtimev1.ScenarioJob

	// ReleaseTerminalCustody durably releases any route-owned credential custody
	// held for jobID once the job is terminal and eligible for release.
	ReleaseTerminalCustody(s *Service, jobID string) error
}

// scenarioJobRouteRegistry is an immutable, RoutePolicy-ordered registry of
// ScenarioJob route adapters. All mutations return a new registry value.
type scenarioJobRouteRegistry struct {
	adapters []scenarioJobRouteAdapter
}

var builtinScenarioJobRouteRegistry = newScenarioJobRouteRegistry(
	localScenarioJobRouteAdapter{},
	cloudScenarioJobRouteAdapter{},
	externalScenarioJobRouteAdapter{},
)

func defaultScenarioJobRouteRegistry() *scenarioJobRouteRegistry {
	return builtinScenarioJobRouteRegistry
}

func newScenarioJobRouteRegistry(adapters ...scenarioJobRouteAdapter) *scenarioJobRouteRegistry {
	byRoute := make(map[runtimev1.RoutePolicy]scenarioJobRouteAdapter, len(adapters))
	for _, adapter := range adapters {
		if adapter == nil || adapter.Route() == runtimev1.RoutePolicy_ROUTE_POLICY_UNSPECIFIED {
			continue
		}
		byRoute[adapter.Route()] = adapter
	}
	ordered := make([]scenarioJobRouteAdapter, 0, len(byRoute))
	for _, adapter := range byRoute {
		ordered = append(ordered, adapter)
	}
	sort.Slice(ordered, func(i, j int) bool {
		return int32(ordered[i].Route()) < int32(ordered[j].Route())
	})
	return &scenarioJobRouteRegistry{adapters: ordered}
}

func (r *scenarioJobRouteRegistry) withAdapters(extra ...scenarioJobRouteAdapter) *scenarioJobRouteRegistry {
	var combined []scenarioJobRouteAdapter
	if r != nil {
		combined = append(combined, r.adapters...)
	}
	combined = append(combined, extra...)
	return newScenarioJobRouteRegistry(combined...)
}

func (r *scenarioJobRouteRegistry) lookup(route runtimev1.RoutePolicy) (scenarioJobRouteAdapter, bool) {
	if r == nil || route == runtimev1.RoutePolicy_ROUTE_POLICY_UNSPECIFIED {
		return nil, false
	}
	for _, adapter := range r.adapters {
		if adapter.Route() == route {
			return adapter, true
		}
	}
	return nil, false
}

func (r *scenarioJobRouteRegistry) validIntent(intent executionintent.Intent) bool {
	adapter, ok := r.lookup(intent.Route)
	return ok && adapter.ValidIntent(intent)
}

func (r *scenarioJobRouteRegistry) acceptsExecutionOnRunning(route runtimev1.RoutePolicy) bool {
	adapter, ok := r.lookup(route)
	return ok && adapter.AcceptsExecutionOnRunning()
}

func (r *scenarioJobRouteRegistry) encodeDiskCaptures(jobID string, record *scenarioJobRecord, row *scenarioJobDiskRecord) error {
	if r == nil {
		return nil
	}
	for _, adapter := range r.adapters {
		if err := adapter.EncodeDiskCapture(jobID, record, row); err != nil {
			return err
		}
	}
	return nil
}

func (r *scenarioJobRouteRegistry) decodeDiskCaptures(row *scenarioJobDiskRecord, record *scenarioJobRecord) error {
	if r == nil {
		return nil
	}
	for _, adapter := range r.adapters {
		if err := adapter.DecodeDiskCapture(row, record); err != nil {
			return err
		}
	}
	return nil
}

func (r *scenarioJobRouteRegistry) hasAnyCapturedInputs(record *scenarioJobRecord) bool {
	if r == nil || record == nil {
		return false
	}
	for _, adapter := range r.adapters {
		if adapter.HasCapturedInputs(record) {
			return true
		}
	}
	return false
}

func (r *scenarioJobRouteRegistry) clearAllCapturedInputs(record *scenarioJobRecord) func() {
	if r == nil || record == nil {
		return func() {}
	}
	restorers := make([]func(), 0, len(r.adapters))
	for _, adapter := range r.adapters {
		if restore := adapter.ClearCapturedInputs(record); restore != nil {
			restorers = append(restorers, restore)
		}
	}
	return func() {
		for _, restore := range restorers {
			restore()
		}
	}
}

func (r *scenarioJobRouteRegistry) hasRecoveryHandle(record *scenarioJobRecord) bool {
	if r == nil || record == nil || record.job == nil {
		return false
	}
	adapter, ok := r.lookup(record.job.GetRouteDecision())
	return ok && adapter.HasRecoveryHandle(record)
}

func (r *scenarioJobRouteRegistry) hasPrivateRetentionDuty(record *scenarioJobRecord) bool {
	if r == nil || record == nil {
		return false
	}
	if record.job != nil {
		if adapter, ok := r.lookup(record.job.GetRouteDecision()); ok {
			return adapter.HasPrivateRetentionDuty(record)
		}
	}
	for _, adapter := range r.adapters {
		if adapter.HasPrivateRetentionDuty(record) {
			return true
		}
	}
	return false
}

func validateScenarioJobCapturedInputsWithRegistry(registry *scenarioJobRouteRegistry, record *scenarioJobRecord) error {
	if record == nil || record.job == nil {
		return fmt.Errorf("ScenarioJob is required")
	}
	if registry == nil {
		registry = defaultScenarioJobRouteRegistry()
	}
	job := record.job
	route := job.GetRouteDecision()
	capturedCount := 0
	for _, candidate := range registry.adapters {
		if !candidate.HasCapturedInputs(record) {
			continue
		}
		capturedCount++
		if capturedCount > 1 {
			return fmt.Errorf("ScenarioJob cannot contain captured inputs from multiple routes")
		}
		if candidate.Route() != route {
			return fmt.Errorf("ScenarioJob route %s cannot contain captured inputs from route %s", route.String(), candidate.Route().String())
		}
	}
	adapter, ok := registry.lookup(route)
	if !ok {
		return nil
	}
	return adapter.ValidateCapturedInputs(record)
}

func (s *Service) scenarioJobRouteRegistry() *scenarioJobRouteRegistry {
	if s != nil {
		if s.scenarioJobRoutes != nil {
			return s.scenarioJobRoutes
		}
		if s.scenarioJobs != nil && s.scenarioJobs.routes != nil {
			return s.scenarioJobs.routes
		}
	}
	return defaultScenarioJobRouteRegistry()
}

func (s *Service) scenarioJobRouteAdapter(route runtimev1.RoutePolicy) (scenarioJobRouteAdapter, bool) {
	return s.scenarioJobRouteRegistry().lookup(route)
}

func (s *Service) scenarioJobRouteAdapterForJob(jobID string) (scenarioJobRouteAdapter, bool) {
	if s == nil || s.scenarioJobs == nil {
		return nil, false
	}
	id := strings.TrimSpace(jobID)
	if id == "" {
		return nil, false
	}
	s.scenarioJobs.mu.RLock()
	record := s.scenarioJobs.jobs[id]
	var route runtimev1.RoutePolicy
	if record != nil && record.job != nil {
		route = record.job.GetRouteDecision()
	}
	s.scenarioJobs.mu.RUnlock()
	if route == runtimev1.RoutePolicy_ROUTE_POLICY_UNSPECIFIED {
		return nil, false
	}
	return s.scenarioJobRouteAdapter(route)
}

func (s *Service) setScenarioJobRouteRegistry(registry *scenarioJobRouteRegistry) {
	if s == nil || registry == nil {
		return
	}
	s.scenarioJobRoutes = registry
	if s.scenarioJobs != nil {
		s.scenarioJobs.mu.Lock()
		s.scenarioJobs.routes = registry
		s.scenarioJobs.mu.Unlock()
	}
}

func (s *Service) releaseRouteCredentialCustodyForJob(jobID string) {
	if err := s.releaseRouteCredentialCustodyForJobDurably(jobID); err != nil {
		s.logScenarioJobPersistenceFailure(
			"terminal ScenarioJob credential custody could not be released",
			"job_id", strings.TrimSpace(jobID),
			"error", err,
		)
	}
}

func (s *Service) releaseRouteCredentialCustodyForJobDurably(jobID string) error {
	if s == nil || s.scenarioJobs == nil {
		return nil
	}
	adapter, ok := s.scenarioJobRouteAdapterForJob(jobID)
	if !ok {
		return nil
	}
	return adapter.ReleaseTerminalCustody(s, jobID)
}

type localScenarioJobRouteAdapter struct{}

func (localScenarioJobRouteAdapter) Route() runtimev1.RoutePolicy {
	return runtimev1.RoutePolicy_ROUTE_POLICY_LOCAL
}

func (localScenarioJobRouteAdapter) ValidIntent(intent executionintent.Intent) bool {
	return intent.IsLocal()
}

func (localScenarioJobRouteAdapter) Submit(
	ctx context.Context,
	s *Service,
	req *runtimev1.SubmitScenarioJobRequest,
	intent executionintent.Intent,
	mode runtimev1.ExecutionMode,
	ignored []*runtimev1.IgnoredScenarioExtension,
) (*runtimev1.SubmitScenarioJobResponse, error) {
	switch req.GetScenarioType() {
	case runtimev1.ScenarioType_SCENARIO_TYPE_AUDIO_SPEAKER_EMBED:
		return s.submitLocalSpeakerEmbeddingScenarioJob(ctx, req, mode, ignored)
	case runtimev1.ScenarioType_SCENARIO_TYPE_TEXT_ANNOTATE:
		return s.submitLocalAnnotationScenarioJob(ctx, req, mode, ignored)
	case runtimev1.ScenarioType_SCENARIO_TYPE_AUDIO_SEPARATE:
		return s.submitLocalSpeechScenarioJob(ctx, req, mode, ignored)
	case runtimev1.ScenarioType_SCENARIO_TYPE_VIDEO_FACE_SWAP:
		return s.submitLocalVideoFaceSwapJob(ctx, req, mode, ignored)
	case runtimev1.ScenarioType_SCENARIO_TYPE_IMAGE_FACE_SWAP:
		return s.submitLocalFaceSwapJob(ctx, req, mode, ignored)
	case runtimev1.ScenarioType_SCENARIO_TYPE_IMAGE_UPSCALE, runtimev1.ScenarioType_SCENARIO_TYPE_VIDEO_UPSCALE:
		return s.submitLocalUpscaleJob(ctx, req, mode, ignored)
	case runtimev1.ScenarioType_SCENARIO_TYPE_DOCUMENT_LAYOUT, runtimev1.ScenarioType_SCENARIO_TYPE_DOCUMENT_OCR:
		return s.submitLocalDocumentJob(ctx, req, mode, ignored)
	case runtimev1.ScenarioType_SCENARIO_TYPE_VISION_HEAD_RECONSTRUCT, runtimev1.ScenarioType_SCENARIO_TYPE_VISION_FACE_TRACK:
		return s.submitFaceAnalysisJob(ctx, req, mode, ignored)
	case runtimev1.ScenarioType_SCENARIO_TYPE_VISION_HAND_LANDMARKS, runtimev1.ScenarioType_SCENARIO_TYPE_IMAGE_NORMAL_MAP:
		return s.submitImageAnalysisJob(ctx, req, mode, ignored)
	case runtimev1.ScenarioType_SCENARIO_TYPE_VISION_LOCATE:
		return s.submitLocalVisionScenarioJob(ctx, req, mode, ignored)
	case runtimev1.ScenarioType_SCENARIO_TYPE_VOICE_CREATE:
		return s.submitLocalVoiceWorkflowScenarioJob(ctx, req, intent, ignored)
	case runtimev1.ScenarioType_SCENARIO_TYPE_IMAGE_GENERATE:
		return s.submitLocalImageScenarioJob(ctx, req, mode, ignored)
	case runtimev1.ScenarioType_SCENARIO_TYPE_VIDEO_GENERATE:
		return s.submitLocalVideoScenarioJob(ctx, req, mode, ignored)
	case runtimev1.ScenarioType_SCENARIO_TYPE_SPEECH_SYNTHESIZE,
		runtimev1.ScenarioType_SCENARIO_TYPE_SPEECH_TRANSCRIBE:
		return s.submitLocalSpeechScenarioJob(ctx, req, mode, ignored)
	case runtimev1.ScenarioType_SCENARIO_TYPE_MUSIC_GENERATE,
		runtimev1.ScenarioType_SCENARIO_TYPE_MUSIC_TRANSCRIBE,
		runtimev1.ScenarioType_SCENARIO_TYPE_AUDIO_VOICE_CONVERT:
		return s.submitLocalMusicScenarioJob(ctx, req, mode, ignored)
	case runtimev1.ScenarioType_SCENARIO_TYPE_SOUND_EFFECT_GENERATE, runtimev1.ScenarioType_SCENARIO_TYPE_WORLD_GENERATE:
		return nil, localExactMediaUnsupportedError(req.GetScenarioType())
	default:
		return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_ROUTE_UNSUPPORTED)
	}
}

func (localScenarioJobRouteAdapter) EncodeDiskCapture(jobID string, record *scenarioJobRecord, row *scenarioJobDiskRecord) error {
	if record == nil || record.resolvedAssembly == nil {
		return nil
	}
	raw, err := json.Marshal(record.resolvedAssembly)
	if err != nil {
		return fmt.Errorf("marshal scenario job %q ResolvedAssembly: %w", jobID, err)
	}
	row.ResolvedAssembly = raw
	return nil
}

func (localScenarioJobRouteAdapter) DecodeDiskCapture(row *scenarioJobDiskRecord, record *scenarioJobRecord) error {
	if row == nil || len(row.ResolvedAssembly) == 0 {
		return nil
	}
	assembly := &localResolvedAssembly{}
	if err := decodeScenarioJobStrictJSON(row.ResolvedAssembly, assembly); err != nil {
		return err
	}
	record.resolvedAssembly = assembly
	return nil
}

func (localScenarioJobRouteAdapter) HasCapturedInputs(record *scenarioJobRecord) bool {
	return record != nil && record.resolvedAssembly != nil
}

func (localScenarioJobRouteAdapter) ClearCapturedInputs(record *scenarioJobRecord) func() {
	if record == nil || record.resolvedAssembly == nil {
		return nil
	}
	previous := record.resolvedAssembly
	record.resolvedAssembly = nil
	return func() {
		record.resolvedAssembly = previous
	}
}

func (localScenarioJobRouteAdapter) ValidatePersistedJob(_ *runtimev1.ScenarioJob) error {
	return nil
}

func (localScenarioJobRouteAdapter) ValidateCapturedInputs(record *scenarioJobRecord) error {
	return validateScenarioJobResolvedAssemblyPair(record.job, record.resolvedAssembly)
}

func (localScenarioJobRouteAdapter) AcceptsExecutionOnRunning() bool {
	return true
}

func (localScenarioJobRouteAdapter) ValidatePersistedReceiptAndResult(record *scenarioJobRecord) error {
	if record.nativeResult != nil {
		return fmt.Errorf("native result is not supported for Local ScenarioJob")
	}
	if record.nativeReceipt != nil && !record.nativeReceiptPending {
		return fmt.Errorf("native receipt is not supported for Local ScenarioJob")
	}
	return nil
}

func (localScenarioJobRouteAdapter) ValidateNativeResult(_ *scenarioJobRecord) error {
	return fmt.Errorf("native result is not supported for Local ScenarioJob")
}

func (localScenarioJobRouteAdapter) HasRecoveryHandle(_ *scenarioJobRecord) bool {
	return false
}

func (localScenarioJobRouteAdapter) HasObservationWork(_ *scenarioJobRecord) bool {
	return false
}

func (localScenarioJobRouteAdapter) HasTerminalCleanupWork(_ *scenarioJobRecord) bool {
	return false
}

func (localScenarioJobRouteAdapter) HasPrivateRetentionDuty(record *scenarioJobRecord) bool {
	return record != nil && len(record.modelAssetUses) > 0
}

func (localScenarioJobRouteAdapter) Observe(_ context.Context, _ *Service, _ string, _ uint64) {}

func (localScenarioJobRouteAdapter) AfterCancel(ctx context.Context, s *Service, job *runtimev1.ScenarioJob) *runtimev1.ScenarioJob {
	if s == nil || s.scenarioJobs == nil {
		return job
	}
	return s.scenarioJobs.awaitLocalMusicStop(ctx, job)
}

func (localScenarioJobRouteAdapter) ReleaseTerminalCustody(_ *Service, _ string) error {
	return nil
}

type cloudScenarioJobRouteAdapter struct{}

func (cloudScenarioJobRouteAdapter) Route() runtimev1.RoutePolicy {
	return runtimev1.RoutePolicy_ROUTE_POLICY_CLOUD
}

func (cloudScenarioJobRouteAdapter) ValidIntent(intent executionintent.Intent) bool {
	return intent.IsCloud()
}

func (cloudScenarioJobRouteAdapter) Submit(
	ctx context.Context,
	s *Service,
	req *runtimev1.SubmitScenarioJobRequest,
	_ executionintent.Intent,
	mode runtimev1.ExecutionMode,
	ignored []*runtimev1.IgnoredScenarioExtension,
) (*runtimev1.SubmitScenarioJobResponse, error) {
	switch req.GetScenarioType() {
	case runtimev1.ScenarioType_SCENARIO_TYPE_AUDIO_SPEAKER_EMBED,
		runtimev1.ScenarioType_SCENARIO_TYPE_TEXT_ANNOTATE,
		runtimev1.ScenarioType_SCENARIO_TYPE_AUDIO_SEPARATE,
		runtimev1.ScenarioType_SCENARIO_TYPE_VIDEO_FACE_SWAP,
		runtimev1.ScenarioType_SCENARIO_TYPE_IMAGE_FACE_SWAP,
		runtimev1.ScenarioType_SCENARIO_TYPE_IMAGE_UPSCALE,
		runtimev1.ScenarioType_SCENARIO_TYPE_DOCUMENT_LAYOUT,
		runtimev1.ScenarioType_SCENARIO_TYPE_DOCUMENT_OCR,
		runtimev1.ScenarioType_SCENARIO_TYPE_VISION_LOCATE,
		runtimev1.ScenarioType_SCENARIO_TYPE_MUSIC_TRANSCRIBE,
		runtimev1.ScenarioType_SCENARIO_TYPE_AUDIO_VOICE_CONVERT:
		return nil, grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_ROUTE_UNSUPPORTED)
	case runtimev1.ScenarioType_SCENARIO_TYPE_VOICE_CREATE:
		return s.submitCloudVoiceWorkflowJob(ctx, req, ignored)
	case runtimev1.ScenarioType_SCENARIO_TYPE_IMAGE_GENERATE:
		if len(capabilitydriver.ImageSpecControlInputs(req.GetSpec().GetImageGenerate())) > 0 {
			return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED)
		}
		return s.submitScenarioAsyncJob(ctx, req, mode, ignored)
	case runtimev1.ScenarioType_SCENARIO_TYPE_VIDEO_GENERATE,
		runtimev1.ScenarioType_SCENARIO_TYPE_VIDEO_UPSCALE, runtimev1.ScenarioType_SCENARIO_TYPE_VIDEO_PORTRAIT_ANIMATE, runtimev1.ScenarioType_SCENARIO_TYPE_VIDEO_TRANSFORM,
		runtimev1.ScenarioType_SCENARIO_TYPE_SPEECH_SYNTHESIZE,
		runtimev1.ScenarioType_SCENARIO_TYPE_SPEECH_TRANSCRIBE,
		runtimev1.ScenarioType_SCENARIO_TYPE_MUSIC_GENERATE,
		runtimev1.ScenarioType_SCENARIO_TYPE_SOUND_EFFECT_GENERATE,
		runtimev1.ScenarioType_SCENARIO_TYPE_WORLD_GENERATE:
		return s.submitScenarioAsyncJob(ctx, req, mode, ignored)
	default:
		return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_ROUTE_UNSUPPORTED)
	}
}

func (cloudScenarioJobRouteAdapter) EncodeDiskCapture(jobID string, record *scenarioJobRecord, row *scenarioJobDiskRecord) error {
	if record == nil || record.cloudAssembly == nil {
		return nil
	}
	raw, err := json.Marshal(record.cloudAssembly)
	if err != nil {
		return fmt.Errorf("marshal scenario job %q Cloud ResolvedAssembly: %w", jobID, err)
	}
	row.CloudResolvedAssembly = raw
	return nil
}

func (cloudScenarioJobRouteAdapter) DecodeDiskCapture(row *scenarioJobDiskRecord, record *scenarioJobRecord) error {
	if row == nil || len(row.CloudResolvedAssembly) == 0 {
		return nil
	}
	assembly := &cloudResolvedAssembly{}
	if err := decodeScenarioJobStrictJSON(row.CloudResolvedAssembly, assembly); err != nil {
		return err
	}
	record.cloudAssembly = assembly
	return nil
}

func (cloudScenarioJobRouteAdapter) HasCapturedInputs(record *scenarioJobRecord) bool {
	return record != nil && record.cloudAssembly != nil
}

func (cloudScenarioJobRouteAdapter) ClearCapturedInputs(record *scenarioJobRecord) func() {
	if record == nil || record.cloudAssembly == nil {
		return nil
	}
	previous := record.cloudAssembly
	record.cloudAssembly = nil
	return func() {
		record.cloudAssembly = previous
	}
}

func (cloudScenarioJobRouteAdapter) ValidatePersistedJob(_ *runtimev1.ScenarioJob) error {
	return nil
}

func (cloudScenarioJobRouteAdapter) ValidateCapturedInputs(record *scenarioJobRecord) error {
	return validateCloudScenarioJobCapturedInputs(record.job, record.cloudAssembly)
}

func (cloudScenarioJobRouteAdapter) AcceptsExecutionOnRunning() bool {
	return false
}

func (cloudScenarioJobRouteAdapter) validateAsyncReceiptBind(record *scenarioJobRecord, receipt *nimillm.AsyncTaskReceipt) error {
	if err := nimillm.ValidateAsyncTaskReceiptShape(receipt); err != nil {
		return err
	}
	if record.job.GetExecutionMode() != runtimev1.ExecutionMode_EXECUTION_MODE_ASYNC_JOB || record.cloudAssembly == nil || record.cloudAssembly.CredentialCustodyRef == "" {
		return fmt.Errorf("async receipt has no captured Cloud Job owner")
	}
	return nil
}

func (cloudScenarioJobRouteAdapter) ValidatePersistedReceiptAndResult(record *scenarioJobRecord) error {
	if err := validateCloudNativeResult(record); err != nil {
		return err
	}
	if record.nativeReceipt == nil || record.nativeReceiptPending {
		return nil
	}
	if err := nimillm.ValidateAsyncTaskReceiptShape(record.nativeReceipt); err != nil {
		return err
	}
	if record.job.GetExecutionMode() != runtimev1.ExecutionMode_EXECUTION_MODE_ASYNC_JOB || record.cloudAssembly == nil {
		return fmt.Errorf("async receipt has no captured Cloud Job owner")
	}
	return validatePersistedNativeReceiptDispatchFacts(record.job)
}

func (cloudScenarioJobRouteAdapter) ValidateNativeResult(record *scenarioJobRecord) error {
	return validateCloudNativeResult(record)
}

func (cloudScenarioJobRouteAdapter) HasRecoveryHandle(record *scenarioJobRecord) bool {
	return record != nil && record.nativeReceipt != nil
}

func (cloudScenarioJobRouteAdapter) HasObservationWork(record *scenarioJobRecord) bool {
	return record != nil && (record.nativeReceipt != nil || record.nativeResult != nil)
}

func (cloudScenarioJobRouteAdapter) HasTerminalCleanupWork(record *scenarioJobRecord) bool {
	return pikaInputCleanupPending(record) || (record != nil && len(record.stagedInputs) > 0 && record.stagedInputs[0].Mode == "realm_relay" && record.inputCleanup == nil && isTerminalScenarioJobStatus(record.job.GetStatus()))
}

func (cloudScenarioJobRouteAdapter) HasPrivateRetentionDuty(record *scenarioJobRecord) bool {
	return record != nil && record.cloudAssembly != nil && record.cloudAssembly.CredentialCustodyRef != ""
}

func (cloudScenarioJobRouteAdapter) Observe(ctx context.Context, s *Service, jobID string, version uint64) {
	s.runCloudNativeObservation(ctx, jobID, version)
}

func (cloudScenarioJobRouteAdapter) AfterCancel(ctx context.Context, s *Service, job *runtimev1.ScenarioJob) *runtimev1.ScenarioJob {
	if s == nil || job == nil || !isTerminalScenarioJobStatus(job.GetStatus()) {
		return job
	}
	jobID := strings.TrimSpace(job.GetJobId())
	if receipt := s.scenarioJobs.originalNativeReceipt(jobID); receipt != nil && receipt.DialectID == nimillm.DialectGeminiOmniVideo {
		if cleanupErr := s.observeScenarioNativeJob(ctx, jobID); cleanupErr != nil && s.logger != nil {
			s.logger.Warn("Gemini resource cleanup could not be admitted after cancellation", "job_id", jobID, "error", cleanupErr)
		}
	}
	if cleanupErr := s.releaseScenarioBodyCandidates(jobID); cleanupErr != nil {
		s.logScenarioJobPersistenceFailure("Job body cleanup remains pending after cancel", "job_id", jobID, "error", cleanupErr)
	}
	s.releaseRouteCredentialCustodyForJob(jobID)
	return job
}

func (cloudScenarioJobRouteAdapter) ReleaseTerminalCustody(s *Service, jobID string) error {
	return s.releaseCloudCredentialCustodyForJobDurably(jobID)
}
