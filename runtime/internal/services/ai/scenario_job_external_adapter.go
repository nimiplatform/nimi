package ai

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math"
	"strconv"
	"strings"
	"sync"
	"time"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/authn"
	"github.com/nimiplatform/nimi/runtime/internal/executionintent"
	"github.com/nimiplatform/nimi/runtime/internal/externalexec"
	"github.com/nimiplatform/nimi/runtime/internal/externalexec/comfyui"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
	"github.com/nimiplatform/nimi/runtime/internal/mediacustody"
	"github.com/nimiplatform/nimi/runtime/internal/scheduler"
	externalexecservice "github.com/nimiplatform/nimi/runtime/internal/services/externalexec"
	runtimeartifact "github.com/nimiplatform/nimi/runtime/internal/services/runtimeartifact"
	"github.com/oklog/ulid/v2"
	"google.golang.org/grpc/codes"
	"google.golang.org/protobuf/proto"
	"google.golang.org/protobuf/types/known/structpb"
	"google.golang.org/protobuf/types/known/timestamppb"
)

const (
	maxExternalMediaInputArtifactBytes  = 50 << 20
	maxExternalMediaOutputArtifactBytes = 512 << 20
	defaultExternalMediaSubmitTimeout   = 60 * time.Second
	defaultExternalMediaObserveTimeout  = 5 * time.Minute
	defaultExternalMediaObserveTurn     = 30 * time.Second
	defaultExternalMediaCancelTimeout   = 15 * time.Second
	defaultExternalMediaCollectTimeout  = 2 * time.Minute
	defaultExternalMediaPollInterval    = 250 * time.Millisecond
	maxExternalMediaRandomSeed          = math.MaxInt64
)

const externalResolvedAssemblyVersion = 2

// externalResolvedAssembly is the durable private capture persisted on an
// External ASYNC_JOB ScenarioJob row. It freezes ResolvedOrigin, target graph,
// bound parameters/seed, zero-raw-bytes captured input metadata backed by
// JobBodyStore (CustodyBodyID), optional opaque credential custody ref (NEVER
// raw Bearer tokens), and the accepted remote receipt.
type externalResolvedAssembly struct {
	Version          int                                    `json:"version"`
	AccountID        string                                 `json:"account_id"`
	AIConfigRevision uint64                                 `json:"ai_config_revision,omitempty"`
	Capture          *externalexec.ExternalExecutionCapture `json:"capture"`
	Inputs           []mediacustody.CapturedInput           `json:"inputs,omitempty"`
	Receipt          *externalexec.ExternalJobReceipt       `json:"receipt,omitempty"`
	ReceiptPending   bool                                   `json:"receipt_pending,omitempty"`
}

func cloneExternalResolvedAssembly(src *externalResolvedAssembly) (*externalResolvedAssembly, error) {
	if src == nil {
		return nil, nil
	}
	raw, err := json.Marshal(src)
	if err != nil {
		return nil, fmt.Errorf("marshal External ResolvedAssembly: %w", err)
	}
	var out externalResolvedAssembly
	if err := decodeScenarioJobStrictJSON(raw, &out); err != nil {
		return nil, fmt.Errorf("unmarshal External ResolvedAssembly: %w", err)
	}
	return &out, nil
}

// @nimi-authority: rule.nimi.runtime.ai-provider.external-execution-capture
type externalScenarioJobRouteAdapter struct{}

func (externalScenarioJobRouteAdapter) Route() runtimev1.RoutePolicy {
	return runtimev1.RoutePolicy_ROUTE_POLICY_EXTERNAL
}

func (externalScenarioJobRouteAdapter) ValidIntent(intent executionintent.Intent) bool {
	return intent.IsExternal()
}

func (externalScenarioJobRouteAdapter) Submit(
	ctx context.Context,
	s *Service,
	req *runtimev1.SubmitScenarioJobRequest,
	intent executionintent.Intent,
	mode runtimev1.ExecutionMode,
	ignored []*runtimev1.IgnoredScenarioExtension,
) (*runtimev1.SubmitScenarioJobResponse, error) {
	switch req.GetScenarioType() {
	case runtimev1.ScenarioType_SCENARIO_TYPE_IMAGE_GENERATE,
		runtimev1.ScenarioType_SCENARIO_TYPE_VIDEO_GENERATE:
		return s.submitExternalMediaScenarioJob(ctx, req, intent, mode, ignored)
	default:
		return nil, grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_ROUTE_UNSUPPORTED)
	}
}

func (externalScenarioJobRouteAdapter) EncodeDiskCapture(jobID string, record *scenarioJobRecord, row *scenarioJobDiskRecord) error {
	if record == nil || record.externalAssembly == nil {
		return nil
	}
	raw, err := json.Marshal(record.externalAssembly)
	if err != nil {
		return fmt.Errorf("marshal scenario job %q External ResolvedAssembly: %w", jobID, err)
	}
	row.ExternalResolvedAssembly = raw
	return nil
}

func (externalScenarioJobRouteAdapter) DecodeDiskCapture(row *scenarioJobDiskRecord, record *scenarioJobRecord) error {
	if row == nil || len(row.ExternalResolvedAssembly) == 0 {
		return nil
	}
	assembly := &externalResolvedAssembly{}
	if err := decodeScenarioJobStrictJSON(row.ExternalResolvedAssembly, assembly); err != nil {
		return err
	}
	record.externalAssembly = assembly
	return nil
}

func (externalScenarioJobRouteAdapter) HasCapturedInputs(record *scenarioJobRecord) bool {
	return record != nil && record.externalAssembly != nil
}

func (externalScenarioJobRouteAdapter) ClearCapturedInputs(record *scenarioJobRecord) func() {
	if record == nil || record.externalAssembly == nil {
		return nil
	}
	previous := record.externalAssembly
	record.externalAssembly = nil
	return func() {
		record.externalAssembly = previous
	}
}

func (externalScenarioJobRouteAdapter) ValidatePersistedJob(job *runtimev1.ScenarioJob) error {
	if job == nil || job.GetRouteDecision() != runtimev1.RoutePolicy_ROUTE_POLICY_EXTERNAL {
		return fmt.Errorf("persisted External ScenarioJob route is invalid")
	}
	return nil
}

func (externalScenarioJobRouteAdapter) ValidateCapturedInputs(record *scenarioJobRecord) error {
	return validateExternalScenarioJobCapturedInputs(record.job, record.externalAssembly)
}

func (externalScenarioJobRouteAdapter) AcceptsExecutionOnRunning() bool {
	return false
}

func (externalScenarioJobRouteAdapter) ValidatePersistedReceiptAndResult(record *scenarioJobRecord) error {
	if record == nil {
		return fmt.Errorf("External ScenarioJob record is required")
	}
	if record.nativeResult != nil {
		return fmt.Errorf("cloud native result is not supported for External ScenarioJob")
	}
	if record.nativeReceipt != nil && !record.nativeReceiptPending {
		return fmt.Errorf("cloud native receipt is not supported for External ScenarioJob")
	}
	if record.externalAssembly != nil && record.externalAssembly.Receipt != nil &&
		!record.externalAssembly.ReceiptPending &&
		strings.TrimSpace(record.externalAssembly.Receipt.RemoteJobID) != "" {
		if record.job.GetExecutionMode() != runtimev1.ExecutionMode_EXECUTION_MODE_ASYNC_JOB {
			return fmt.Errorf("external receipt requires an ASYNC_JOB owner")
		}
		return validatePersistedNativeReceiptDispatchFacts(record.job)
	}
	return nil
}

func (externalScenarioJobRouteAdapter) ValidateNativeResult(_ *scenarioJobRecord) error {
	return fmt.Errorf("cloud native result is not supported for External ScenarioJob")
}

func (externalScenarioJobRouteAdapter) HasRecoveryHandle(record *scenarioJobRecord) bool {
	return record != nil &&
		record.externalAssembly != nil &&
		record.externalAssembly.Receipt != nil &&
		!record.externalAssembly.ReceiptPending &&
		strings.TrimSpace(record.externalAssembly.Receipt.RemoteJobID) != ""
}

func (externalScenarioJobRouteAdapter) HasObservationWork(record *scenarioJobRecord) bool {
	return record != nil &&
		record.externalAssembly != nil &&
		record.externalAssembly.Receipt != nil &&
		strings.TrimSpace(record.externalAssembly.Receipt.RemoteJobID) != ""
}

func (externalScenarioJobRouteAdapter) HasTerminalCleanupWork(_ *scenarioJobRecord) bool {
	return false
}

func (externalScenarioJobRouteAdapter) HasPrivateRetentionDuty(record *scenarioJobRecord) bool {
	return record != nil &&
		record.externalAssembly != nil &&
		record.externalAssembly.Capture != nil &&
		strings.TrimSpace(record.externalAssembly.Capture.CredentialRef) != ""
}

func (externalScenarioJobRouteAdapter) Observe(ctx context.Context, s *Service, jobID string, version uint64) {
	s.runExternalMediaObservation(ctx, jobID, version)
}

func (externalScenarioJobRouteAdapter) AfterCancel(ctx context.Context, s *Service, job *runtimev1.ScenarioJob) *runtimev1.ScenarioJob {
	if s == nil || job == nil || !isTerminalScenarioJobStatus(job.GetStatus()) {
		return job
	}
	jobID := strings.TrimSpace(job.GetJobId())
	if job.GetStatus() == runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_CANCELED &&
		job.GetStopOutcome() == runtimev1.ScenarioJobStopOutcome_SCENARIO_JOB_STOP_OUTCOME_UNCONFIRMED {
		if updated := s.attemptExternalRemoteCancel(ctx, jobID); updated != nil {
			job = updated
		}
	}
	if job.GetStopOutcome() != runtimev1.ScenarioJobStopOutcome_SCENARIO_JOB_STOP_OUTCOME_UNCONFIRMED ||
		!s.scenarioJobs.hasExternalRecoveryHandle(jobID) {
		s.releaseRouteCredentialCustodyForJob(jobID)
	}
	return job
}

func (externalScenarioJobRouteAdapter) ReleaseTerminalCustody(s *Service, jobID string) error {
	return s.releaseExternalCredentialCustodyForJobDurably(jobID)
}

func validateExternalScenarioJobCapturedInputs(job *runtimev1.ScenarioJob, assembly *externalResolvedAssembly) error {
	if job == nil {
		return fmt.Errorf("External ScenarioJob is required")
	}
	if assembly == nil {
		if isTerminalScenarioJobStatus(job.GetStatus()) {
			return nil
		}
		return fmt.Errorf("nonterminal External ScenarioJob requires captured assembly")
	}
	if job.GetRouteDecision() != runtimev1.RoutePolicy_ROUTE_POLICY_EXTERNAL {
		return fmt.Errorf("External assembly requires ROUTE_POLICY_EXTERNAL")
	}
	if assembly.Version != externalResolvedAssemblyVersion {
		return fmt.Errorf("External assembly version %d is invalid", assembly.Version)
	}
	if strings.TrimSpace(assembly.AccountID) == "" {
		return fmt.Errorf("External assembly requires account_id")
	}
	cap := assembly.Capture
	if cap == nil {
		return fmt.Errorf("External assembly requires capture")
	}
	if strings.TrimSpace(cap.ExecutorID) == "" ||
		strings.TrimSpace(cap.ResolvedOrigin) == "" ||
		!cap.AdapterKind.Valid() ||
		!cap.Locality.Valid() ||
		!cap.AuthKind.Valid() ||
		strings.TrimSpace(cap.TargetID) == "" ||
		strings.TrimSpace(cap.CapabilityContract) == "" {
		return fmt.Errorf("External assembly capture identity is incomplete")
	}
	if cap.AuthKind == externalexec.AuthNone && strings.TrimSpace(cap.CredentialRef) != "" {
		return fmt.Errorf("keyless External assembly cannot carry credential_ref")
	}
	if job.GetScenarioType() == runtimev1.ScenarioType_SCENARIO_TYPE_TEXT_EMBED {
		if job.GetExecutionMode() != runtimev1.ExecutionMode_EXECUTION_MODE_SYNC {
			return fmt.Errorf("External text.embed assembly requires EXECUTION_MODE_SYNC")
		}
		if cap.Media != nil || len(assembly.Inputs) != 0 {
			return fmt.Errorf("External text.embed assembly must not carry media inputs")
		}
		if cap.Embed == nil ||
			strings.TrimSpace(cap.Embed.ModelName) == "" ||
			strings.TrimSpace(cap.Embed.ModelDigest) == "" ||
			len(cap.Embed.Inputs) == 0 ||
			cap.Embed.ExpectedDimensions <= 0 ||
			cap.Embed.Truncate {
			return fmt.Errorf("External assembly embed capture is incomplete")
		}
		if cap.Embed.Dimensions != nil && *cap.Embed.Dimensions <= 0 {
			return fmt.Errorf("External assembly embed dimensions must be positive")
		}
		return nil
	}
	if cap.Media == nil || strings.TrimSpace(cap.Media.FrozenAPIPromptJSON) == "" {
		return fmt.Errorf("External assembly media capture is incomplete")
	}
	if err := validateCapturedInputsMetadata(assembly.Inputs, true); err != nil {
		return fmt.Errorf("External assembly captured inputs invalid: %w", err)
	}
	if len(assembly.Inputs) != len(cap.Media.InputArtifacts) {
		return fmt.Errorf("External assembly captured inputs count mismatch")
	}
	capturedBySlot := make(map[externalexec.ComfyMediaSlotKey]mediacustody.CapturedInput, len(assembly.Inputs))
	for _, in := range assembly.Inputs {
		key := externalexec.ComfyMediaSlotKey{
			Role:      in.Role,
			MediaKind: in.MediaKind,
			Ordinal:   in.Ordinal,
		}
		capturedBySlot[key] = in
	}
	for i, ref := range cap.Media.InputArtifacts {
		slotKey := externalexec.ComfyMediaSlotKey{
			Role:      ref.Role,
			MediaKind: ref.MediaKind,
			Ordinal:   ref.Ordinal,
		}
		in, ok := capturedBySlot[slotKey]
		if !ok ||
			in.ArtifactID != strings.TrimSpace(ref.ArtifactID) ||
			strings.TrimSpace(in.CustodyBodyID) == "" ||
			(strings.TrimSpace(ref.CustodyBodyID) != "" && strings.TrimSpace(ref.CustodyBodyID) != strings.TrimSpace(in.CustodyBodyID)) ||
			(ref.SizeBytes > 0 && in.SizeBytes != ref.SizeBytes) ||
			(ref.ContentSHA256 != "" && normalizeHexSHA256(in.SHA256) != normalizeHexSHA256(ref.ContentSHA256)) ||
			(ref.LogicalField != "" && in.Attributes["logical_field"] != ref.LogicalField) {
			return fmt.Errorf("External assembly captured input %d (%s) mismatch", i, slotKey.String())
		}
	}
	return nil
}

func (s *Service) prepareExternalScenarioJob(
	ctx context.Context,
	head *runtimev1.ScenarioRequestHead,
	scenarioType runtimev1.ScenarioType,
	mode runtimev1.ExecutionMode,
	modelResolved string,
	ignored []*runtimev1.IgnoredScenarioExtension,
	assembly *externalResolvedAssembly,
	payload ...*embeddingPayload,
) (*runtimev1.ScenarioJob, context.Context, error) {
	if s == nil || s.scenarioJobs == nil || s.externalExecSvc == nil || head == nil || assembly == nil || assembly.Capture == nil {
		return nil, nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_PROTOCOL_ENVELOPE_INVALID)
	}
	owner, protectedAvatar, err := canonicalScenarioJobOwnerWithProvider(ctx, s.runtimeAccountProjection)
	if err != nil {
		return nil, nil, err
	}
	capturedHead := cloneScenarioHead(head)
	capturedHead.SubjectUserId = owner
	if protectedAvatar {
		normalized := &runtimev1.SubmitScenarioJobRequest{Head: capturedHead}
		normalized, err = s.normalizeSubmitScenarioJobOwner(ctx, normalized)
		if err != nil {
			return nil, nil, err
		}
		capturedHead = normalized.GetHead()
	}
	jobID := ulid.Make().String()
	clonedAssembly, err := cloneExternalResolvedAssembly(assembly)
	if err != nil {
		return nil, nil, grpcerr.WrapWithReasonCode(codes.Internal, runtimev1.ReasonCode_AI_OUTPUT_INVALID, err, grpcerr.ReasonOptions{})
	}
	credRef := ""
	if clonedAssembly.Capture.AuthKind == externalexec.AuthBearerToken {
		var capErr error
		_, credRef, capErr = s.externalExecSvc.Store().CaptureJobCredential(clonedAssembly.AccountID, clonedAssembly.Capture.ExecutorID, jobID)
		if capErr != nil {
			return nil, nil, sanitizeExternalExecError(capErr, externalexec.ResolvedEndpoint{})
		}
		clonedAssembly.Capture.CredentialRef = credRef
	}
	releasePendingCred := func() {
		if credRef != "" {
			_ = s.externalExecSvc.Store().ReleaseJobCredential(jobID, credRef)
		}
	}
	jobCtx, cancel := context.WithCancel(ctx)
	if identity := authn.IdentityFromContext(ctx); identity != nil {
		jobCtx = authn.WithIdentity(jobCtx, identity)
	}
	now := timestamppb.New(time.Now().UTC())
	job := &runtimev1.ScenarioJob{
		JobId:             jobID,
		Head:              capturedHead,
		ScenarioType:      scenarioType,
		ExecutionMode:     mode,
		RouteDecision:     runtimev1.RoutePolicy_ROUTE_POLICY_EXTERNAL,
		ModelResolved:     strings.TrimSpace(modelResolved),
		Status:            runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_SUBMITTED,
		ReasonCode:        runtimev1.ReasonCode_ACTION_EXECUTED,
		CreatedAt:         now,
		UpdatedAt:         now,
		TraceId:           ulid.Make().String(),
		IgnoredExtensions: cloneIgnoredScenarioExtensions(ignored),
	}
	stored, created, persistErr := s.scenarioJobs.createOwnedAndBindCapturedInputsWithCustodyModeChecked(
		job, cancel, localAppJobOwnerFromContext(ctx), "", nil, nil, clonedAssembly,
		false, nil, payload...,
	)
	if persistErr != nil {
		cancel()
		releasePendingCred()
		s.logScenarioJobPersistenceFailure(
			"External ScenarioJob capture persistence failed",
			"job_id", job.GetJobId(),
			"scenario_type", scenarioType.String(),
			"error", persistErr,
		)
		return nil, nil, grpcerr.WrapWithReasonCode(codes.Internal, runtimev1.ReasonCode_AI_OUTPUT_INVALID, persistErr, grpcerr.ReasonOptions{
			Message: "captured External ResolvedAssembly and ScenarioJob could not be committed atomically",
		})
	}
	if !created || stored == nil {
		cancel()
		if !created {
			releasePendingCred()
		}
		return nil, nil, grpcerr.WithReasonCode(codes.Internal, runtimev1.ReasonCode_AI_OUTPUT_INVALID)
	}
	return stored, s.scenarioObservationContext(jobCtx, stored.GetJobId()), nil
}

// ReconcileExternalCredentialCustody releases any retained external credential
// custody belonging to recovered terminal External ScenarioJobs on startup.
func (s *Service) ReconcileExternalCredentialCustody() error {
	if s == nil || s.scenarioJobs == nil || s.externalExecSvc == nil {
		return nil
	}
	s.scenarioJobs.mu.RLock()
	jobIDs := make([]string, 0)
	for jobID, rec := range s.scenarioJobs.jobs {
		if rec == nil || rec.job == nil || rec.externalAssembly == nil || rec.externalAssembly.Capture == nil {
			continue
		}
		if rec.job.GetRouteDecision() != runtimev1.RoutePolicy_ROUTE_POLICY_EXTERNAL {
			continue
		}
		if !isTerminalScenarioJobStatus(rec.job.GetStatus()) {
			continue
		}
		if rec.executionStarted || rec.terminalUnpersisted {
			continue
		}
		if rec.job.GetStatus() == runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_CANCELED &&
			rec.job.GetStopOutcome() == runtimev1.ScenarioJobStopOutcome_SCENARIO_JOB_STOP_OUTCOME_UNCONFIRMED &&
			(externalScenarioJobRouteAdapter{}).HasRecoveryHandle(rec) &&
			!scenarioJobPublicExpired(rec, time.Now()) {
			continue
		}
		if strings.TrimSpace(rec.externalAssembly.Capture.CredentialRef) != "" {
			jobIDs = append(jobIDs, jobID)
		}
	}
	s.scenarioJobs.mu.RUnlock()
	var firstErr error
	for _, jobID := range jobIDs {
		if err := s.releaseExternalCredentialCustodyForJobDurably(jobID); err != nil && firstErr == nil {
			firstErr = err
		}
	}
	return firstErr
}

// @nimi-authority: rule.nimi.runtime.ai-provider.external-execution-capture
func (s *Service) submitExternalMediaScenarioJob(
	ctx context.Context,
	req *runtimev1.SubmitScenarioJobRequest,
	intent executionintent.Intent,
	mode runtimev1.ExecutionMode,
	ignored []*runtimev1.IgnoredScenarioExtension,
) (*runtimev1.SubmitScenarioJobResponse, error) {
	if s == nil || req == nil || req.GetHead() == nil || req.GetSpec() == nil {
		return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_PROTOCOL_ENVELOPE_INVALID)
	}
	if s.externalExecSvc == nil {
		return nil, grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_PROVIDER_UNAVAILABLE)
	}
	registry := s.ExternalExecutorRegistry()
	if registry == nil {
		return nil, grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_PROVIDER_UNAVAILABLE)
	}
	capabilityContract := scenarioTargetCapability(req.GetScenarioType())
	if !intent.IsExternal() || intent.CapabilityContract != capabilityContract {
		return nil, grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_CONFIG_INVALID)
	}

	// V02: Reject any App-injected URLs, raw workflow graphs, or unsupported controls BEFORE dispatch.
	if err := rejectForbiddenExternalMediaRequestInputs(req); err != nil {
		return nil, err
	}

	caller, err := scenarioAppAIConfigCaller(ctx, req.GetHead())
	if err != nil {
		return nil, err
	}
	resolved, err := s.externalExecSvc.ResolveForCapabilityExecution(
		ctx,
		caller.accountNamespace,
		intent.ExternalExecutorRef,
		intent.ExternalTargetRef,
		capabilityContract,
	)
	if err != nil {
		return nil, sanitizeExternalExecError(err, externalexec.ResolvedEndpoint{})
	}
	if _, ok := registry.MediaJob(resolved.Endpoint.AdapterKind); !ok {
		return nil, grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_ROUTE_UNSUPPORTED)
	}
	if resolved.Target == nil || resolved.Target.ComfyWorkflow == nil {
		return nil, grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_MODEL_NOT_FOUND)
	}
	if spec := req.GetSpec().GetImageGenerate(); spec != nil {
		if err := validateExternalImageControls(spec, intent.Defaults, resolved.Target.ComfyWorkflow); err != nil {
			return nil, err
		}
	}
	if spec := req.GetSpec().GetVideoGenerate(); spec != nil {
		if err := validateExternalVideoControls(spec, resolved.Target.ComfyWorkflow); err != nil {
			return nil, err
		}
	}
	supportedFeatures := resolvedSupportedFeatures(resolved)
	if err := validateExternalRequiredFeatures(intent.RequiredFeatures, supportedFeatures); err != nil {
		return nil, err
	}

	idempotencyScope, err := buildScenarioJobIdempotencyScope(ctx, req)
	if err != nil {
		return nil, grpcerr.WrapWithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_INPUT_INVALID, err, grpcerr.ReasonOptions{
			Message: "scenario job idempotency scope is invalid",
		})
	}
	if idempotencyScope != "" {
		if existing, ok := s.scenarioJobs.getByIdempotency(idempotencyScope); ok {
			return &runtimev1.SubmitScenarioJobResponse{Job: existing}, nil
		}
	}

	// Validate media input capability & freeze owned RuntimeArtifact bytes before dispatch.
	inputArtifacts, deferredSlots, stagedInputs, err := s.freezeExternalMediaInputArtifacts(ctx, req, caller.accountNamespace, resolved.Endpoint.AdapterKind, resolved.Target, supportedFeatures)
	if err != nil {
		return nil, err
	}
	defer releasePendingJobBodyInputs(stagedInputs)

	// Freeze workflow JSON strictly at declared InputBindings via comfyui.BuildFrozenGraph
	// (preserving 64-bit ints, explicit seed=0, and D-09 canonical media slots).
	frozenPromptJSON, resolvedSeed, err := freezeComfyAPIPromptJSON(req, intent.Defaults, resolved.Target.ComfyWorkflow, resolved.Target.SupportedFeatures, deferredSlots)
	if err != nil {
		return nil, err
	}

	jobID := ulid.Make().String()
	remoteIdemKey := "nimi-ext-" + jobID

	capturedInputs, inputSlots, err := assignJobInputCustodyIDs(jobID, stagedInputs)
	if err != nil {
		return nil, grpcerr.WrapWithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_INPUT_INVALID, err, grpcerr.ReasonOptions{
			Message: "External ScenarioJob captured input identity could not be assigned",
		})
	}
	capturedBySlot := make(map[externalexec.ComfyMediaSlotKey]mediacustody.CapturedInput, len(capturedInputs))
	for _, in := range capturedInputs {
		key := externalexec.ComfyMediaSlotKey{
			Role:      in.Role,
			MediaKind: in.MediaKind,
			Ordinal:   in.Ordinal,
		}
		capturedBySlot[key] = in
	}
	for i := range inputArtifacts {
		key := externalexec.ComfyMediaSlotKey{
			Role:      inputArtifacts[i].Role,
			MediaKind: inputArtifacts[i].MediaKind,
			Ordinal:   inputArtifacts[i].Ordinal,
		}
		matched, ok := capturedBySlot[key]
		if !ok || strings.TrimSpace(matched.CustodyBodyID) == "" {
			return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_INPUT_INVALID)
		}
		inputArtifacts[i].CustodyBodyID = matched.CustodyBodyID
	}

	// Seal optional credential custody for BEARER_TOKEN; leave empty for keyless NONE.
	credRef := ""
	if resolved.Endpoint.AuthKind == externalexec.AuthBearerToken {
		var capErr error
		_, credRef, capErr = s.externalExecSvc.Store().CaptureJobCredential(caller.accountNamespace, resolved.Executor.ExecutorID, jobID)
		if capErr != nil {
			return nil, sanitizeExternalExecError(capErr, resolved.Endpoint)
		}
	}
	releasePendingCred := func() {
		if credRef != "" {
			_ = s.externalExecSvc.Store().ReleaseJobCredential(jobID, credRef)
		}
	}

	clonedTemplate := resolved.Target.ComfyWorkflow.Clone()
	mediaCapture := &externalexec.MediaJobCapture{
		JobID:               jobID,
		IdempotencyKey:      remoteIdemKey,
		TargetID:            resolved.Target.TargetID,
		CapabilityContract:  capabilityContract,
		ContentSHA256:       resolved.Target.ContentSHA256,
		FrozenAPIPromptJSON: frozenPromptJSON,
		RequiredNodeClasses: append([]string(nil), clonedTemplate.RequiredNodeClasses...),
		InputBindings:       append([]externalexec.ComfyInputBinding(nil), clonedTemplate.InputBindings...),
		OutputBindings:      append([]externalexec.ComfyOutputBinding(nil), clonedTemplate.OutputBindings...),
		InputArtifacts:      inputArtifacts,
		ResolvedSeed:        resolvedSeed,
		RequestedImageCount: req.GetSpec().GetImageGenerate().GetN(),
	}
	capture := &externalexec.ExternalExecutionCapture{
		ExecutorID:         resolved.Executor.ExecutorID,
		ExecutorGeneration: resolved.Endpoint.Generation,
		ResolvedOrigin:     resolved.Endpoint.BaseURL,
		AdapterKind:        resolved.Endpoint.AdapterKind,
		Locality:           resolved.Endpoint.Locality,
		AuthKind:           resolved.Endpoint.AuthKind,
		CredentialRef:      credRef,
		TargetID:           resolved.Target.TargetID,
		CapabilityContract: capabilityContract,
		DriverDialect:      resolved.Endpoint.AdapterKind.DriverDialect(),
		TargetContentSHA:   resolved.Target.ContentSHA256,
		CapturedAt:         time.Now().UTC(),
		Media:              mediaCapture,
	}
	assembly := &externalResolvedAssembly{
		Version:   externalResolvedAssemblyVersion,
		AccountID: caller.accountNamespace,
		Capture:   capture,
		Inputs:    capturedInputs,
	}

	jobCtx := newDetachedAsyncJobContext(ctx)
	jobCtx, cancel := context.WithCancel(jobCtx)
	if identity := authn.IdentityFromContext(ctx); identity != nil {
		jobCtx = authn.WithIdentity(jobCtx, &authn.Identity{SubjectUserID: identity.SubjectUserID})
	}

	now := timestamppb.New(time.Now().UTC())
	modelResolved := strings.TrimSpace(resolved.Target.DisplayName)
	if modelResolved == "" {
		modelResolved = resolved.Target.TargetID
	}
	job := &runtimev1.ScenarioJob{
		JobId:             jobID,
		Head:              cloneScenarioHead(req.GetHead()),
		ScenarioType:      req.GetScenarioType(),
		ExecutionMode:     mode,
		RouteDecision:     runtimev1.RoutePolicy_ROUTE_POLICY_EXTERNAL,
		ModelResolved:     modelResolved,
		Status:            runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_SUBMITTED,
		SubmissionOutcome: runtimev1.ScenarioJobSubmissionOutcome_SCENARIO_JOB_SUBMISSION_OUTCOME_NOT_DISPATCHED,
		ReasonCode:        runtimev1.ReasonCode_ACTION_EXECUTED,
		CreatedAt:         now,
		UpdatedAt:         now,
		TraceId:           ulid.Make().String(),
		IgnoredExtensions: cloneIgnoredScenarioExtensions(ignored),
	}

	if len(inputSlots) > 0 {
		_, releaseCapture := s.scenarioJobs.captureRowScope(ctx, job)
		defer releaseCapture()
		captureRec := &scenarioJobRecord{
			job:              cloneScenarioJob(job),
			externalAssembly: assembly,
			localAppOwner:    cloneLocalAppJobOwner(localAppJobOwnerFromContext(ctx)),
			musicSubmission:  cloneLocalAppMusicSubmission(localAppMusicSubmissionFromContext(ctx)),
			createdAt:        now.AsTime(),
			updatedAt:        now.AsTime(),
		}
		if err := s.admitScenarioCaptureRow(captureRec, inputSlots); err != nil {
			cancel()
			releasePendingCred()
			return nil, err
		}
		if err := s.stagePendingJobInputBodies(ctx, jobID, nil, stagedInputs); err != nil {
			cancel()
			releasePendingCred()
			if errors.Is(err, runtimeartifact.ErrJobBodyCapacity) {
				return nil, jobCapacityError(err)
			}
			return nil, scenarioJobSubmissionError(err, "External ScenarioJob input custody could not be staged")
		}
	}

	snapshot, created, persistErr := s.scenarioJobs.createOwnedAndBindCapturedInputsWithCustodyModeChecked(
		job, cancel, localAppJobOwnerFromContext(ctx), idempotencyScope, nil, nil, assembly,
		false, localAppMusicSubmissionFromContext(ctx),
	)
	if persistErr != nil {
		cancel()
		releasePendingCred()
		if errors.Is(persistErr, errLocalAppSubmissionConflict) || errors.Is(persistErr, errMusicRecoveryExpired) {
			return nil, localAppSubmissionError(persistErr)
		}
		return nil, scenarioJobSubmissionError(persistErr, "External ScenarioJob submission could not be persisted")
	}
	if snapshot == nil {
		cancel()
		releasePendingCred()
		return nil, grpcerr.WithReasonCode(codes.Internal, runtimev1.ReasonCode_AI_OUTPUT_INVALID)
	}
	if !created {
		cancel()
		releasePendingCred()
		return &runtimev1.SubmitScenarioJobResponse{Job: snapshot}, nil
	}

	go s.executeExternalScenarioAsyncJob(s.scenarioObservationContext(jobCtx, jobID), jobID)
	return &runtimev1.SubmitScenarioJobResponse{Job: snapshot}, nil
}

func rejectForbiddenExternalMediaRequestInputs(req *runtimev1.SubmitScenarioJobRequest) error {
	// Reject any scenario extension trying to inject raw workflows, endpoints, or URLs.
	if len(req.GetExtensions()) > 0 {
		for _, ext := range req.GetExtensions() {
			if ext != nil && ext.GetPayload() != nil {
				for key := range ext.GetPayload().GetFields() {
					lower := strings.ToLower(strings.TrimSpace(key))
					if strings.Contains(lower, "workflow") ||
						strings.Contains(lower, "prompt_json") ||
						strings.Contains(lower, "base_url") ||
						strings.Contains(lower, "endpoint") ||
						strings.Contains(lower, "url") {
						return grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_INPUT_INVALID)
					}
				}
			}
		}
		return grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED)
	}

	switch req.GetScenarioType() {
	case runtimev1.ScenarioType_SCENARIO_TYPE_IMAGE_GENERATE:
		spec := req.GetSpec().GetImageGenerate()
		if spec == nil {
			return grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_SPEC_INVALID)
		}
		// V02: Reject raw external HTTPS URLs supplied directly by Apps; ComfyUI requires owned Runtime artifacts.
		for _, item := range spec.GetInputs() {
			if item == nil {
				continue
			}
			if strings.TrimSpace(item.GetRef().GetHttpsUrl()) != "" {
				return grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_INPUT_INVALID)
			}
		}
	case runtimev1.ScenarioType_SCENARIO_TYPE_VIDEO_GENERATE:
		spec := req.GetSpec().GetVideoGenerate()
		if spec == nil {
			return grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_SPEC_INVALID)
		}
		for _, item := range spec.GetInputs() {
			if item == nil {
				continue
			}
			if strings.TrimSpace(item.GetRef().GetHttpsUrl()) != "" {
				return grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_INPUT_INVALID)
			}
		}
	}
	return nil
}

// Only controls with a mapping in this target can change the rendered image.
func validateExternalImageControls(spec *runtimev1.ImageGenerateScenarioSpec, defaults *structpb.Struct, tpl *externalexec.ComfyWorkflowTemplate) error {
	if err := rejectUnsupportedImageBackground(spec.GetBackground(), defaults); err != nil {
		return err
	}
	fields := make(map[string]bool, len(tpl.InputBindings))
	for _, b := range tpl.InputBindings {
		fields[b.LogicalField] = true
	}
	unsupported := func() error {
		return grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED)
	}
	if spec.GetStyle() != "" || spec.GetQuality() != "" || spec.GetAspectRatio() != "" || spec.GetComplexity() != "" || spec.FrameDurationMs != nil ||
		(spec.FrameCount != nil && !fields["frames"]) ||
		(spec.GetNegativePrompt() != "" && !fields["negative_prompt"]) || (spec.Seed != nil && !fields["seed"]) || (spec.GetN() > 1 && !fields["batch_size"]) ||
		(spec.Strength != nil && !fields["strength"] && !fields["denoise"]) {
		return unsupported()
	}
	if spec.GetSize() != "" {
		if _, _, valid := parseWidthHeightSize(spec.GetSize()); !valid {
			return grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_INPUT_INVALID)
		}
		if !fields["width"] || !fields["height"] {
			return unsupported()
		}
	}
	if format := spec.GetOutputFormat(); format != "" {
		for _, b := range tpl.OutputBindings {
			if b.ExpectedMimeType != "image/"+format {
				return unsupported()
			}
		}
	}
	return nil
}

// Only video controls and canonical media input slots mapped by this target can
// affect the rendered video; unbound options or unsupported roles fail closed pre-dispatch.
func validateExternalVideoControls(spec *runtimev1.VideoGenerateScenarioSpec, tpl *externalexec.ComfyWorkflowTemplate) error {
	fields := make(map[string]bool, len(tpl.InputBindings))
	declaredSlots := make(map[externalexec.ComfyMediaSlotKey]bool)
	hasImageRef := false
	hasFirstFrame := false
	hasLastFrame := false
	for _, b := range tpl.InputBindings {
		fields[b.LogicalField] = true
		if !b.ValueType.IsMediaRef() {
			continue
		}
		if b.ValueType == externalexec.ComfyValueImageRef || b.ValueType == externalexec.ComfyValueMediaRef {
			hasImageRef = true
		}
		if slot, _, err := externalexec.ParseComfyMediaSlotKey(b.LogicalField); err == nil {
			declaredSlots[slot] = true
			if slot.MediaKind == mediacustody.MediaKindImage {
				if slot.Role == mediacustody.RoleFirstFrame {
					hasFirstFrame = true
				}
				if slot.Role == mediacustody.RoleLastFrame {
					hasLastFrame = true
				}
			}
		}
	}
	unsupported := func() error {
		return grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED)
	}
	invalid := func() error {
		return grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_INPUT_INVALID)
	}

	switch spec.GetMode() {
	case runtimev1.VideoMode_VIDEO_MODE_UNSPECIFIED,
		runtimev1.VideoMode_VIDEO_MODE_T2V:
	case runtimev1.VideoMode_VIDEO_MODE_I2V_FIRST_FRAME:
		if !hasFirstFrame {
			return unsupported()
		}
	case runtimev1.VideoMode_VIDEO_MODE_I2V_REFERENCE:
		if !hasImageRef {
			return unsupported()
		}
	case runtimev1.VideoMode_VIDEO_MODE_I2V_FIRST_LAST:
		if !hasFirstFrame || !hasLastFrame {
			return unsupported()
		}
	default:
		return unsupported()
	}

	if spec.GetNegativePrompt() != "" && !fields["negative_prompt"] {
		return unsupported()
	}

	type roleKindKey struct {
		role mediacustody.Role
		kind mediacustody.MediaKind
	}
	ordinals := make(map[roleKindKey]int)
	inputCount := 0
	for _, item := range spec.GetInputs() {
		if item == nil {
			continue
		}
		if strings.TrimSpace(item.GetRef().GetHttpsUrl()) != "" {
			return invalid()
		}
		if spec.GetMode() == runtimev1.VideoMode_VIDEO_MODE_T2V {
			return invalid()
		}
		if strings.TrimSpace(item.GetRef().GetArtifactId()) == "" {
			return invalid()
		}
		role, ok := mediacustody.RoleFromProto(item.GetRole())
		if !ok {
			return invalid()
		}
		if item.GetMediaKind() != runtimev1.MediaKind_MEDIA_KIND_UNSPECIFIED {
			parsedKind, validKind := mediacustody.MediaKindFromProto(item.GetMediaKind())
			if !validKind {
				return invalid()
			}
			rk := roleKindKey{role: role, kind: parsedKind}
			ordinal := ordinals[rk]
			ordinals[rk] = ordinal + 1
			slotKey, slotErr := externalexec.ComfySlotKeyForCapturedInput(mediacustody.CapturedInput{
				Role:      role,
				MediaKind: parsedKind,
				Ordinal:   ordinal,
			})
			if slotErr != nil || !declaredSlots[slotKey] {
				return unsupported()
			}
		} else {
			roleDeclared := false
			for slot := range declaredSlots {
				if slot.Role == role {
					roleDeclared = true
					break
				}
			}
			if !roleDeclared {
				return unsupported()
			}
		}
		inputCount++
	}
	if (spec.GetMode() == runtimev1.VideoMode_VIDEO_MODE_I2V_FIRST_FRAME ||
		spec.GetMode() == runtimev1.VideoMode_VIDEO_MODE_I2V_REFERENCE ||
		spec.GetMode() == runtimev1.VideoMode_VIDEO_MODE_I2V_FIRST_LAST) && inputCount == 0 {
		return invalid()
	}

	if opts := spec.GetOptions(); opts != nil {
		if opts.GetRatio() != "" ||
			opts.CameraFixed != nil ||
			opts.Watermark != nil ||
			opts.GenerateAudio != nil ||
			opts.Draft != nil ||
			opts.GetServiceTier() != "" ||
			opts.GetExecutionExpiresAfterSeconds() != 0 ||
			opts.ReturnLastFrame != nil {
			return unsupported()
		}
		if opts.Seed != nil && !fields["seed"] {
			return unsupported()
		}
		if opts.Frames != nil {
			if opts.GetFrames() <= 0 {
				return invalid()
			}
			if !fields["frames"] {
				return unsupported()
			}
		}
		if opts.Fps != nil {
			if opts.GetFps() <= 0 {
				return invalid()
			}
			if !fields["fps"] {
				return unsupported()
			}
		}
		if opts.DurationSeconds != nil {
			if opts.GetDurationSeconds() <= 0 {
				return invalid()
			}
			if !fields["duration_sec"] {
				return unsupported()
			}
		}
		if opts.GetResolution() != "" {
			if _, _, validSize := parseWidthHeightSize(opts.GetResolution()); !validSize {
				return invalid()
			}
			if !fields["width"] || !fields["height"] {
				return unsupported()
			}
		}
	}
	return nil
}

func (s *Service) freezeExternalMediaInputArtifacts(
	ctx context.Context,
	req *runtimev1.SubmitScenarioJobRequest,
	accountID string,
	adapterKind externalexec.AdapterKind,
	target *externalexecservice.TargetRecord,
	supportedFeatures map[string]struct{},
) ([]externalexec.InputArtifactRef, []externalexec.ComfyMediaSlotKey, []pendingJobBodyInput, error) {
	for _, b := range target.ComfyWorkflow.InputBindings {
		if !b.ValueType.IsMediaRef() {
			continue
		}
		if _, _, err := externalexec.ParseComfyMediaSlotKey(b.LogicalField); err != nil {
			return nil, nil, nil, grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_CONFIG_INVALID)
		}
	}

	slots, slotSummaryErr := externalexec.SummarizeComfyMediaSlots(target.ComfyWorkflow.InputBindings)
	if slotSummaryErr != nil {
		return nil, nil, nil, grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_CONFIG_INVALID)
	}

	var specInputs []*runtimev1.MediaInputItem
	switch req.GetScenarioType() {
	case runtimev1.ScenarioType_SCENARIO_TYPE_IMAGE_GENERATE:
		specInputs = req.GetSpec().GetImageGenerate().GetInputs()
	case runtimev1.ScenarioType_SCENARIO_TYPE_VIDEO_GENERATE:
		specInputs = req.GetSpec().GetVideoGenerate().GetInputs()
	}

	ownerAppID := ""
	if req.GetHead() != nil {
		ownerAppID = strings.TrimSpace(req.GetHead().GetAppId())
	}

	if len(specInputs) == 0 {
		inputArtifacts, mapErr := externalexec.MapCapturedInputsToComfyArtifacts(adapterKind, target.ComfyWorkflow.InputBindings, nil)
		if mapErr != nil {
			return nil, nil, nil, mapErr
		}
		return inputArtifacts, nil, nil, nil
	}

	for _, item := range specInputs {
		if item == nil || item.GetRef() == nil {
			return nil, nil, nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_INPUT_INVALID)
		}
		if strings.TrimSpace(item.GetRef().GetHttpsUrl()) != "" {
			return nil, nil, nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_INPUT_INVALID)
		}
		artifactID := strings.TrimSpace(item.GetRef().GetArtifactId())
		if artifactID == "" || artifactID != item.GetRef().GetArtifactId() {
			return nil, nil, nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_ARTIFACT_INVALID_INPUT)
		}
	}

	captureInputs, convErr := mediacustody.CaptureInputsFromProto(specInputs)
	if convErr != nil {
		return nil, nil, nil, convErr
	}

	budget := buildExternalComfyCustodyBudget(slots)
	for _, in := range captureInputs {
		if in.MediaKind != "" {
			if !adapterKind.SupportsUploadMediaKind(in.MediaKind) {
				return nil, nil, nil, grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_MODALITY_NOT_SUPPORTED)
			}
			if in.MediaKind == mediacustody.MediaKindImage {
				if in.Role == mediacustody.RoleMask {
					_, hasMask := supportedFeatures["input.mask"]
					_, hasImage := supportedFeatures["input.image"]
					if !hasMask && !hasImage {
						return nil, nil, nil, grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED)
					}
				} else if _, hasImage := supportedFeatures["input.image"]; !hasImage {
					return nil, nil, nil, grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED)
				}
			}
		}
	}

	set, captureErr := mediacustody.Capture(ctx, s.mediaCustodyDeps(req.GetHead(), false), mediacustody.CaptureRequest{
		Caller:  s.mediaCustodyCaller(ctx, req.GetHead()),
		Dialect: externalexec.AdapterComfyUIServer.DriverDialect(),
		Budget:  budget,
		Inputs:  captureInputs,
	})
	if captureErr != nil {
		return nil, nil, nil, captureErr
	}
	defer func() { _ = set.Close() }()

	capturedInputs := make([]mediacustody.CapturedInput, 0, len(set.Inputs()))
	stagedInputs := make([]pendingJobBodyInput, 0, len(set.Inputs()))

	for _, in := range set.Inputs() {
		slotKey, slotErr := externalexec.ComfySlotKeyForCapturedInput(in)
		if slotErr != nil {
			releasePendingJobBodyInputs(stagedInputs)
			return nil, nil, nil, grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED)
		}
		if !adapterKind.SupportsUploadMediaKind(in.MediaKind) {
			releasePendingJobBodyInputs(stagedInputs)
			return nil, nil, nil, grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_MODALITY_NOT_SUPPORTED)
		}
		if in.MediaKind == mediacustody.MediaKindImage {
			if in.Role == mediacustody.RoleMask {
				_, hasMask := supportedFeatures["input.mask"]
				_, hasImage := supportedFeatures["input.image"]
				if !hasMask && !hasImage {
					releasePendingJobBodyInputs(stagedInputs)
					return nil, nil, nil, grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED)
				}
			} else if _, hasImage := supportedFeatures["input.image"]; !hasImage {
				releasePendingJobBodyInputs(stagedInputs)
				return nil, nil, nil, grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED)
			}
		}

		payload, readErr := set.Bytes(ctx, in)
		if readErr != nil {
			releasePendingJobBodyInputs(stagedInputs)
			return nil, nil, nil, readErr
		}
		cloned := in.Clone()
		if cloned.Attributes == nil {
			cloned.Attributes = map[string]string{}
		}
		cloned.Attributes["logical_field"] = slotKey.String()
		capturedInputs = append(capturedInputs, cloned)
		stagedInputs = append(stagedInputs, pendingJobBodyInput{
			input: cloned,
			bytes: payload,
		})
	}

	inputArtifacts, mapErr := externalexec.MapCapturedInputsToComfyArtifacts(adapterKind, target.ComfyWorkflow.InputBindings, capturedInputs)
	if mapErr != nil {
		releasePendingJobBodyInputs(stagedInputs)
		return nil, nil, nil, mapErr
	}
	deferredSlots := make([]externalexec.ComfyMediaSlotKey, 0, len(inputArtifacts))
	for i := range inputArtifacts {
		inputArtifacts[i].OwnerAccount = strings.TrimSpace(accountID)
		inputArtifacts[i].OwnerAppID = ownerAppID
		if sha := strings.TrimSpace(inputArtifacts[i].ContentSHA256); sha != "" && !strings.HasPrefix(sha, "sha256:") {
			inputArtifacts[i].ContentSHA256 = "sha256:" + sha
		}
		deferredSlots = append(deferredSlots, externalexec.ComfyMediaSlotKey{
			Role:      inputArtifacts[i].Role,
			MediaKind: inputArtifacts[i].MediaKind,
			Ordinal:   inputArtifacts[i].Ordinal,
		})
	}
	return inputArtifacts, deferredSlots, stagedInputs, nil
}

func buildExternalComfyCustodyBudget(slots []externalexec.ComfyMediaSlotSummary) mediacustody.CustodyBudget {
	maxItems := make(map[mediacustody.Role]int)
	maxBytes := make(map[mediacustody.Role]int64)
	allowedMIMEs := make(map[mediacustody.Role][]string)
	seenMIME := make(map[mediacustody.Role]map[string]struct{})
	addMIMEs := func(role mediacustody.Role, mimes []string) {
		if seenMIME[role] == nil {
			seenMIME[role] = make(map[string]struct{}, len(mimes))
		}
		for _, m := range mimes {
			if _, ok := seenMIME[role][m]; !ok {
				seenMIME[role][m] = struct{}{}
				allowedMIMEs[role] = append(allowedMIMEs[role], m)
			}
		}
	}
	for _, slot := range slots {
		role := slot.Key.Role
		// Let MapCapturedInputsToComfyArtifacts enforce exact slot cardinality
		// with AI_MEDIA_OPTION_UNSUPPORTED while mediacustody enforces role admission.
		maxItems[role] = -1
		maxBytes[role] += maxExternalMediaInputArtifactBytes
		switch slot.Key.MediaKind {
		case mediacustody.MediaKindImage:
			addMIMEs(role, []string{"image/png", "image/jpeg", "image/webp", "image/gif", "image/bmp"})
		case mediacustody.MediaKindVideo:
			addMIMEs(role, []string{"video/mp4", "video/webm", "video/quicktime"})
		case mediacustody.MediaKindAudio:
			addMIMEs(role, []string{"audio/wav", "audio/x-wav", "audio/wave", "audio/mpeg", "audio/flac", "audio/ogg", "audio/mp4", "audio/aac"})
		}
	}
	totalBudget := int64(max(len(slots), 1)) * maxExternalMediaInputArtifactBytes
	return mediacustody.CustodyBudget{
		MaxItemsPerRole:    maxItems,
		MaxBytesPerRole:    maxBytes,
		MaxTotalBytes:      totalBudget,
		AllowedMIMEsByRole: allowedMIMEs,
	}
}

// freezeComfyAPIPromptJSON delegates workflow parameter & seed injection to the
// canonical comfyui.BuildFrozenGraph injector, preserving exact 64-bit integers,
// explicit seed=0, and D-09 deferred media slots without duplicating freeze logic.
func freezeComfyAPIPromptJSON(
	req *runtimev1.SubmitScenarioJobRequest,
	defaults *structpb.Struct,
	tpl *externalexec.ComfyWorkflowTemplate,
	supportedFeatures []string,
	deferredSlots []externalexec.ComfyMediaSlotKey,
) (string, *int64, error) {
	if tpl == nil || strings.TrimSpace(tpl.APIPromptJSON) == "" {
		return "", nil, grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_MODEL_NOT_FOUND)
	}
	rawValues := extractCanonicalMediaBindingValues(req, defaults)
	bindingTypeByField := make(map[string]externalexec.ComfyValueType, len(tpl.InputBindings))
	for _, b := range tpl.InputBindings {
		if !b.ValueType.IsMediaRef() {
			bindingTypeByField[b.LogicalField] = b.ValueType
		}
	}
	params := make(comfyui.ParameterValues, len(bindingTypeByField))
	for field, valType := range bindingTypeByField {
		raw, supplied := rawValues[field]
		if !supplied {
			continue
		}
		if valType == externalexec.ComfyValueInt64 {
			if f, isFloat := raw.(float64); isFloat && !math.IsNaN(f) && !math.IsInf(f, 0) && math.Trunc(f) == f {
				raw = int64(f)
			}
		}
		params[field] = raw
	}
	frozen, err := comfyui.BuildFrozenGraph(*tpl, supportedFeatures, params, comfyui.InjectOptions{
		DeferredMediaSlots: deferredSlots,
	})
	if err != nil {
		return "", nil, err
	}
	return frozen.FrozenAPIPromptJSON, frozen.ResolvedSeed, nil
}

func extractCanonicalMediaBindingValues(req *runtimev1.SubmitScenarioJobRequest, defaults *structpb.Struct) map[string]any {
	out := make(map[string]any)
	// Load AIConfig defaults first (lowest precedence).
	if defaults != nil {
		for k, v := range defaults.GetFields() {
			if v == nil {
				continue
			}
			switch kind := v.GetKind().(type) {
			case *structpb.Value_StringValue:
				if strings.TrimSpace(kind.StringValue) != "" {
					out[k] = kind.StringValue
				}
			case *structpb.Value_NumberValue:
				if !math.IsNaN(kind.NumberValue) && !math.IsInf(kind.NumberValue, 0) {
					out[k] = kind.NumberValue
				}
			case *structpb.Value_BoolValue:
				out[k] = kind.BoolValue
			}
		}
	}

	switch req.GetScenarioType() {
	case runtimev1.ScenarioType_SCENARIO_TYPE_IMAGE_GENERATE:
		spec := req.GetSpec().GetImageGenerate()
		if spec == nil {
			return out
		}
		if spec.GetPrompt() != "" {
			out["prompt"] = spec.GetPrompt()
		}
		if spec.GetNegativePrompt() != "" {
			out["negative_prompt"] = spec.GetNegativePrompt()
		}
		if w, h, ok := parseWidthHeightSize(spec.GetSize()); ok {
			out["width"] = w
			out["height"] = h
		}
		if spec.Seed != nil {
			// Preserve explicit seed verbatim, including seed == 0!
			out["seed"] = spec.GetSeed()
		}
		if spec.N != nil && spec.GetN() > 0 {
			out["batch_size"] = int64(spec.GetN())
		}
		if spec.Strength != nil {
			out["denoise"] = float64(spec.GetStrength())
			out["strength"] = float64(spec.GetStrength())
		}
		if spec.FrameCount != nil && spec.GetFrameCount() > 0 {
			out["frames"] = int64(spec.GetFrameCount())
		}
	case runtimev1.ScenarioType_SCENARIO_TYPE_VIDEO_GENERATE:
		spec := req.GetSpec().GetVideoGenerate()
		if spec == nil {
			return out
		}
		if spec.GetPrompt() != "" {
			out["prompt"] = spec.GetPrompt()
		}
		if spec.GetNegativePrompt() != "" {
			out["negative_prompt"] = spec.GetNegativePrompt()
		}
		if opts := spec.GetOptions(); opts != nil {
			if opts.Seed != nil {
				out["seed"] = opts.GetSeed()
			}
			if opts.Frames != nil && opts.GetFrames() > 0 {
				out["frames"] = int64(opts.GetFrames())
			}
			if opts.Fps != nil && opts.GetFps() > 0 {
				out["fps"] = int64(opts.GetFps())
			}
			if opts.DurationSeconds != nil && opts.GetDurationSeconds() > 0 {
				out["duration_sec"] = int64(opts.GetDurationSeconds())
			}
			if w, h, ok := parseWidthHeightSize(opts.GetResolution()); ok {
				out["width"] = w
				out["height"] = h
			}
		}
	}
	return out
}

func parseWidthHeightSize(raw string) (int64, int64, bool) {
	trimmed := strings.ToLower(strings.TrimSpace(raw))
	if trimmed == "" {
		return 0, 0, false
	}
	parts := strings.Split(trimmed, "x")
	if len(parts) != 2 {
		return 0, 0, false
	}
	w, errW := strconv.ParseInt(strings.TrimSpace(parts[0]), 10, 64)
	h, errH := strconv.ParseInt(strings.TrimSpace(parts[1]), 10, 64)
	if errW != nil || errH != nil || w <= 0 || h <= 0 {
		return 0, 0, false
	}
	return w, h, true
}

func (s *Service) checkExternalAccess(accountID, executorID, jobID string) error {
	if jobID != "" {
		if err := s.scenarioJobs.withJobWorkAuthority(jobID, func() error { return nil }); err != nil {
			return err
		}
	}
	_, err := s.externalExecSvc.CheckExecutionAccess(accountID, executorID, 0)
	return err
}

func (s *Service) externalIOContext(ctx context.Context, accountID, executorID, jobID string) context.Context {
	return externalexec.WithOutboundCheck(ctx, func() error { return s.checkExternalAccess(accountID, executorID, jobID) })
}

// openExternalJobEndpoint verifies executor active status (blocking disabled or
// deleted executors immediately for V02) and job work authority, then builds a
// ResolvedEndpoint strictly using the frozen capture.ResolvedOrigin (so later
// base_url edits never corrupt an in-flight job) and optional job credential.
func (s *Service) openExternalJobEndpoint(jobID string, assembly *externalResolvedAssembly) (externalexec.ResolvedEndpoint, error) {
	if s == nil || s.externalExecSvc == nil || assembly == nil || assembly.Capture == nil {
		return externalexec.ResolvedEndpoint{}, grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_PROVIDER_UNAVAILABLE)
	}
	cap := assembly.Capture
	if err := s.checkExternalAccess(assembly.AccountID, cap.ExecutorID, jobID); err != nil {
		return externalexec.ResolvedEndpoint{}, err
	}

	token := ""
	if cap.AuthKind == externalexec.AuthBearerToken {
		var err error
		if strings.TrimSpace(cap.CredentialRef) != "" {
			token, err = s.externalExecSvc.Store().OpenJobCredential(assembly.AccountID, cap.ExecutorID, jobID, cap.CredentialRef, cap.AuthKind)
		} else {
			token, err = s.externalExecSvc.OpenCredentialForCapture(assembly.AccountID, cap.ExecutorID, cap.AuthKind)
		}
		if err != nil {
			return externalexec.ResolvedEndpoint{}, sanitizeExternalExecError(err, externalexec.ResolvedEndpoint{})
		}
	}

	return externalexec.ResolvedEndpoint{
		ExecutorID:    cap.ExecutorID,
		AdapterKind:   cap.AdapterKind,
		Locality:      cap.Locality,
		BaseURL:       cap.ResolvedOrigin, // STRICTLY frozen admission-time origin (V02)
		AuthKind:      cap.AuthKind,
		BearerToken:   token,
		Generation:    cap.ExecutorGeneration,
		CredentialRef: cap.CredentialRef,
	}, nil
}

func (s *Service) attachExternalMediaHooks(jobCtx context.Context, jobID string, assembly *externalResolvedAssembly) *externalexec.MediaJobCapture {
	src := assembly.Capture.Media
	cloned := *src
	cloned.RequiredNodeClasses = append([]string(nil), src.RequiredNodeClasses...)
	cloned.InputBindings = append([]externalexec.ComfyInputBinding(nil), src.InputBindings...)
	cloned.OutputBindings = append([]externalexec.ComfyOutputBinding(nil), src.OutputBindings...)
	cloned.InputArtifacts = append([]externalexec.InputArtifactRef(nil), src.InputArtifacts...)

	allowedInputs := make(map[string]mediacustody.CapturedInput, len(assembly.Inputs)*2)
	for _, in := range assembly.Inputs {
		if id := strings.TrimSpace(in.ArtifactID); id != "" {
			allowedInputs[id] = in.Clone()
		}
		if bodyID := strings.TrimSpace(in.CustodyBodyID); bodyID != "" {
			allowedInputs[bodyID] = in.Clone()
		}
	}

	cloned.OpenInputArtifact = func(ctx context.Context, artifactID string) (io.ReadCloser, string, int64, error) {
		// V02: block artifact reads if executor was disabled or job work authority revoked.
		if _, err := s.openExternalJobEndpoint(jobID, assembly); err != nil {
			return nil, "", 0, err
		}
		in, ok := allowedInputs[strings.TrimSpace(artifactID)]
		if !ok || strings.TrimSpace(in.CustodyBodyID) == "" {
			return nil, "", 0, grpcerr.WithReasonCode(codes.PermissionDenied, runtimev1.ReasonCode_ARTIFACT_FORBIDDEN)
		}
		bodyStore, ok := s.runtimeArtifacts.(runtimeartifact.JobBodyStore)
		if !ok || bodyStore == nil {
			return nil, "", 0, grpcerr.WithReasonCode(codes.NotFound, runtimev1.ReasonCode_ARTIFACT_NOT_FOUND)
		}
		source, found := bodyStore.OpenJobBody(ctx, jobID, in.CustodyBodyID)
		if !found || source == nil || source.Body == nil {
			return nil, "", 0, grpcerr.WithReasonCode(codes.NotFound, runtimev1.ReasonCode_ARTIFACT_NOT_FOUND)
		}
		if strings.TrimSpace(source.Record.ProducerJobID) != strings.TrimSpace(jobID) {
			_ = source.Body.Close()
			return nil, "", 0, grpcerr.WithReasonCode(codes.PermissionDenied, runtimev1.ReasonCode_ARTIFACT_FORBIDDEN)
		}
		var jobHead *runtimev1.ScenarioRequestHead
		if job, exists := s.scenarioJobs.get(jobID); exists && job != nil {
			jobHead = job.GetHead()
		}
		expectedOwner := s.runtimeArtifactOwnerForJob(jobID, jobHead)
		if expectedOwner != nil && !artifactOwnersMatch(source.Record.Owner, expectedOwner) {
			_ = source.Body.Close()
			return nil, "", 0, grpcerr.WithReasonCode(codes.PermissionDenied, runtimev1.ReasonCode_ARTIFACT_FORBIDDEN)
		}
		if (in.SHA256 != "" && normalizeHexSHA256(source.Record.ContentSHA256) != normalizeHexSHA256(in.SHA256)) ||
			(in.SizeBytes > 0 && source.Record.SizeBytes != in.SizeBytes) {
			_ = source.Body.Close()
			return nil, "", 0, grpcerr.WithReasonCode(codes.PermissionDenied, runtimev1.ReasonCode_ARTIFACT_FORBIDDEN)
		}
		return newVerifiedStreamReadCloser(source.Body, in.SizeBytes, in.SHA256), source.Record.MimeType, source.Record.SizeBytes, nil
	}

	cloned.OnDispatchPossible = func() error {
		if err := s.checkExternalAccess(assembly.AccountID, assembly.Capture.ExecutorID, jobID); err != nil {
			return err
		}
		return s.scenarioJobs.markScenarioDispatchPossible(jobCtx, jobID)
	}

	cloned.OnReceiptAccepted = func(receipt externalexec.ExternalJobReceipt) error {
		return s.scenarioJobs.bindExternalReceipt(jobID, receipt)
	}

	return &cloned
}

func (s *Service) executeExternalScenarioAsyncJob(ctx context.Context, jobID string) {
	if !s.scenarioJobs.startExecution(jobID) {
		_ = s.releaseScenarioBodyCandidates(jobID)
		return
	}
	defer s.finishScenarioJobExecution(jobID)

	assembly, ok := s.scenarioJobs.externalResolvedAssembly(jobID)
	if !ok || assembly == nil || assembly.Capture == nil || assembly.Capture.Media == nil {
		s.failScenarioJobPersistencePrecondition(jobID, "scenario-job-external-inputs-missing", nil)
		return
	}
	job, exists := s.scenarioJobs.get(jobID)
	if !exists || job == nil {
		return
	}

	if _, transitioned, transitionErr := s.transitionScenarioJob(jobID, runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_QUEUED, runtimev1.ScenarioJobEventType_SCENARIO_JOB_EVENT_QUEUED, nil); transitionErr != nil {
		s.failScenarioJobPersistencePrecondition(jobID, scenarioJobQueuedPersistenceFailedReason, transitionErr)
		return
	} else if !transitioned {
		return
	}

	endpointKey := scheduler.ExternalEndpointKey(string(assembly.Capture.Locality), assembly.Capture.ExecutorID)
	admission, hasAdmission := scheduler.ExecutionAdmissionFromContext(ctx)
	priority := admission.Priority
	if !hasAdmission {
		priority = scheduler.PriorityP1Interactive
	}
	release, acquireResult, err := s.scheduler.AcquireForEndpoint(ctx, endpointKey, priority, admission.Preempt)
	if err != nil {
		if errors.Is(err, context.DeadlineExceeded) || errors.Is(ctx.Err(), context.DeadlineExceeded) {
			err = grpcerr.WrapWithReasonCode(
				codes.DeadlineExceeded,
				runtimev1.ReasonCode_AI_PROVIDER_TIMEOUT,
				err,
				grpcerr.ReasonOptions{
					ActionHint: "retry_with_a_longer_timeout",
					Message:    "runtime scheduler wait exceeded the scenario job deadline",
				},
			)
		} else {
			err = schedulerAcquireError(err)
		}
		s.finishExternalScenarioJobFailure(jobID, err, runtimev1.ScenarioJobSubmissionOutcome_SCENARIO_JOB_SUBMISSION_OUTCOME_NOT_DISPATCHED)
		return
	}
	defer release()
	s.attachQueueWait(ctx, acquireResult)
	s.logQueueWait("scenario_job_external_media", job.GetHead().GetAppId(), acquireResult)

	registry := s.ExternalExecutorRegistry()
	if registry == nil {
		s.finishExternalScenarioJobFailure(jobID, grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_PROVIDER_UNAVAILABLE), runtimev1.ScenarioJobSubmissionOutcome_SCENARIO_JOB_SUBMISSION_OUTCOME_NOT_DISPATCHED)
		return
	}
	mediaExec, ok := registry.MediaJob(assembly.Capture.AdapterKind)
	if !ok {
		s.finishExternalScenarioJobFailure(jobID, grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_ROUTE_UNSUPPORTED), runtimev1.ScenarioJobSubmissionOutcome_SCENARIO_JOB_SUBMISSION_OUTCOME_NOT_DISPATCHED)
		return
	}

	// V02: verify executor is active & work authority holds BEFORE transitioning to RUNNING / dispatching.
	ep, epErr := s.openExternalJobEndpoint(jobID, assembly)
	if epErr != nil {
		s.finishExternalScenarioJobFailure(jobID, epErr, runtimev1.ScenarioJobSubmissionOutcome_SCENARIO_JOB_SUBMISSION_OUTCOME_NOT_DISPATCHED)
		return
	}

	if _, transitioned, transitionErr := s.transitionScenarioJob(jobID, runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_RUNNING, runtimev1.ScenarioJobEventType_SCENARIO_JOB_EVENT_RUNNING, nil); transitionErr != nil {
		s.failScenarioJobPersistencePrecondition(jobID, scenarioJobRunningPersistenceFailedReason, transitionErr)
		return
	} else if !transitioned {
		return
	}

	mediaCap := s.attachExternalMediaHooks(ctx, jobID, assembly)
	submitCtx, submitCancel := context.WithTimeout(ctx, defaultExternalMediaSubmitTimeout)
	receipt, submitErr := mediaExec.SubmitMediaJob(s.externalIOContext(submitCtx, assembly.AccountID, assembly.Capture.ExecutorID, jobID), ep, mediaCap)
	submitCancel()

	// If the adapter persisted a receipt via OnReceiptAccepted before returning an
	// error with an empty return receipt, recover the persisted receipt here.
	if strings.TrimSpace(receipt.RemoteJobID) == "" {
		if persisted, ok := s.scenarioJobs.externalResolvedAssembly(jobID); ok && persisted != nil && persisted.Receipt != nil &&
			strings.TrimSpace(persisted.Receipt.RemoteJobID) != "" {
			receipt = *persisted.Receipt
		}
	}

	// Case 1: Adapter returned or persisted an accepted remote job ID (prompt_id / remote job_id).
	if strings.TrimSpace(receipt.RemoteJobID) != "" {
		// Ensure receipt is persisted even if adapter returned it without calling OnReceiptAccepted.
		if bindErr := s.scenarioJobs.bindExternalReceipt(jobID, receipt); bindErr != nil {
			s.scenarioJobs.setExternalObservationIssue(jobID, runtimev1.ReasonCode_AI_OUTPUT_INVALID)
			return
		}
		if submitErr != nil {
			// If adapter returned a post-accept observation issue, leave RUNNING for observation.
			if receipt.ObservationIssue != nil && *receipt.ObservationIssue != runtimev1.ReasonCode_REASON_CODE_UNSPECIFIED {
				s.scenarioJobs.setExternalObservationIssue(jobID, *receipt.ObservationIssue)
				return
			}
			// Fatal post-accept error (e.g., required-output node_errors): fail job while preserving
			// ProviderJobId and ACCEPTED submission outcome.
			sanitized := sanitizeExternalExecError(submitErr, ep)
			s.finishExternalScenarioJobFailure(jobID, sanitized, runtimev1.ScenarioJobSubmissionOutcome_SCENARIO_JOB_SUBMISSION_OUTCOME_ACCEPTED)
			return
		}
		// Refresh assembly with bound receipt and run live observation loop.
		updatedAssembly, ok := s.scenarioJobs.externalResolvedAssembly(jobID)
		if !ok || updatedAssembly == nil || updatedAssembly.Receipt == nil {
			s.scenarioJobs.setExternalObservationIssue(jobID, runtimev1.ReasonCode_AI_PROVIDER_INTERNAL)
			return
		}
		s.observeExternalMediaJobLive(ctx, jobID, updatedAssembly, mediaExec)
		return
	}

	// Case 2: No confirmed remote job ID was received.
	dispatchPossible := s.scenarioJobs.isExternalDispatchPossible(jobID)
	explicitNonUncertain := receipt.SubmissionOutcome == runtimev1.ScenarioJobSubmissionOutcome_SCENARIO_JOB_SUBMISSION_OUTCOME_REJECTED ||
		receipt.SubmissionOutcome == runtimev1.ScenarioJobSubmissionOutcome_SCENARIO_JOB_SUBMISSION_OUTCOME_NOT_DISPATCHED
	uncertainSubmit := receipt.SubmissionOutcome == runtimev1.ScenarioJobSubmissionOutcome_SCENARIO_JOB_SUBMISSION_OUTCOME_UNKNOWN ||
		(dispatchPossible && !explicitNonUncertain)
	if uncertainSubmit {
		// R10 / V07 anti-replay: NEVER replay with a new idempotency key!
		// While the Runtime process is alive, keep RUNNING + UNKNOWN + observation_issue.
		// If the Runtime restarts without a confirmed remote receipt, loadDurableJobs marks
		// FAILED / AI_EXECUTION_INTERRUPTED / OUTCOME_UNCERTAIN.
		issueReason := runtimev1.ReasonCode_AI_PROVIDER_UNAVAILABLE
		if receipt.ObservationIssue != nil && *receipt.ObservationIssue != runtimev1.ReasonCode_REASON_CODE_UNSPECIFIED {
			issueReason = *receipt.ObservationIssue
		} else if submitErr != nil {
			sanitized := sanitizeExternalExecError(submitErr, ep)
			if extracted, ok := grpcerr.ExtractReasonCode(sanitized); ok && extracted != runtimev1.ReasonCode_REASON_CODE_UNSPECIFIED {
				issueReason = extracted
			}
		}
		s.scenarioJobs.setExternalObservationIssue(jobID, issueReason)
		return
	}

	// Case 3: Definite pre-dispatch failure or explicit remote rejection (e.g. HTTP 400/401/403/422).
	outcome := runtimev1.ScenarioJobSubmissionOutcome_SCENARIO_JOB_SUBMISSION_OUTCOME_NOT_DISPATCHED
	if receipt.SubmissionOutcome == runtimev1.ScenarioJobSubmissionOutcome_SCENARIO_JOB_SUBMISSION_OUTCOME_REJECTED {
		outcome = runtimev1.ScenarioJobSubmissionOutcome_SCENARIO_JOB_SUBMISSION_OUTCOME_REJECTED
	}
	if submitErr == nil {
		submitErr = grpcerr.WithReasonCode(codes.Unavailable, runtimev1.ReasonCode_AI_PROVIDER_UNAVAILABLE)
	}
	s.finishExternalScenarioJobFailure(jobID, sanitizeExternalExecError(submitErr, ep), outcome)
}

func (s *Service) observeExternalMediaJobLive(
	ctx context.Context,
	jobID string,
	assembly *externalResolvedAssembly,
	mediaExec externalexec.MediaJobExecutor,
) {
	deadline := time.Now().Add(defaultExternalMediaObserveTimeout)
	for {
		if ctx.Err() != nil {
			return
		}
		if current, ok := s.scenarioJobs.get(jobID); !ok || isTerminalScenarioJobStatus(current.GetStatus()) {
			return
		}
		remaining := time.Until(deadline)
		if remaining <= 0 {
			s.scenarioJobs.setExternalObservationIssue(jobID, runtimev1.ReasonCode_AI_PROVIDER_TIMEOUT)
			return
		}
		terminal, transientErr := s.observeExternalMediaJobTurn(ctx, jobID, assembly, mediaExec, false, 0, remaining)
		if terminal || transientErr {
			// On transient error, exit live worker cleanly so subsequent GetScenarioJob
			// calls can claim finite observation turns without tight background spinning.
			return
		}
		select {
		case <-ctx.Done():
			return
		case <-time.After(defaultExternalMediaPollInterval):
		}
	}
}

func (s *Service) runExternalMediaObservation(ctx context.Context, jobID string, version uint64) {
	assembly, ok := s.scenarioJobs.externalResolvedAssembly(jobID)
	if !ok || assembly == nil || assembly.Capture == nil || assembly.Receipt == nil {
		s.setNativeObservationIssue(jobID, version, grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_PROVIDER_INTERNAL))
		return
	}
	registry := s.ExternalExecutorRegistry()
	if registry == nil {
		s.setNativeObservationIssue(jobID, version, grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_PROVIDER_UNAVAILABLE))
		return
	}
	mediaExec, ok := registry.MediaJob(assembly.Capture.AdapterKind)
	if !ok {
		s.setNativeObservationIssue(jobID, version, grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_ROUTE_UNSUPPORTED))
		return
	}
	job, exists := s.scenarioJobs.get(jobID)
	if !exists || job == nil {
		return
	}
	if job.GetStatus() == runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_CANCELED {
		s.runExternalStopObservation(ctx, jobID, version, assembly, mediaExec)
		return
	}
	s.observeExternalMediaJobTurn(ctx, jobID, assembly, mediaExec, true, version, defaultExternalMediaObserveTurn)
}

func (s *Service) runExternalStopObservation(
	ctx context.Context,
	jobID string,
	version uint64,
	assembly *externalResolvedAssembly,
	mediaExec externalexec.MediaJobExecutor,
) {
	ep, err := s.openExternalJobEndpoint(jobID, assembly)
	if err != nil {
		s.setNativeObservationIssue(jobID, version, err)
		return
	}
	cancelCtx, cancel := context.WithTimeout(ctx, defaultExternalMediaCancelTimeout)
	defer cancel()
	outcome, cancelErr := mediaExec.CancelMediaJob(s.externalIOContext(cancelCtx, assembly.AccountID, assembly.Capture.ExecutorID, jobID), ep, assembly.Capture.Media, *assembly.Receipt)
	if cancelErr != nil {
		s.setNativeObservationIssue(jobID, version, sanitizeExternalExecError(cancelErr, ep))
		return
	}
	if outcome.StopOutcome == runtimev1.ScenarioJobStopOutcome_SCENARIO_JOB_STOP_OUTCOME_CONFIRMED {
		if err := s.scenarioJobs.withJobWorkAuthority(jobID, func() error {
			return s.scenarioJobs.confirmNativeStop(ctx, jobID)
		}); err != nil {
			s.setNativeObservationIssue(jobID, version, err)
			return
		}
		s.releaseRouteCredentialCustodyForJob(jobID)
		s.setNativeObservationIssue(jobID, version, nil)
		return
	}
	// Honest UNCONFIRMED stop outcome — keep stop_outcome UNCONFIRMED and surface observation issue if provided.
	if outcome.ReasonCode != runtimev1.ReasonCode_REASON_CODE_UNSPECIFIED && outcome.ReasonCode != runtimev1.ReasonCode_ACTION_EXECUTED {
		s.setNativeObservationIssue(jobID, version, grpcerr.WithReasonCode(codes.Unavailable, outcome.ReasonCode))
	} else {
		s.setNativeObservationIssue(jobID, version, nil)
	}
}

func (s *Service) attemptExternalRemoteCancel(ctx context.Context, jobID string) *runtimev1.ScenarioJob {
	assembly, ok := s.scenarioJobs.externalResolvedAssembly(jobID)
	if !ok || assembly == nil || assembly.Capture == nil || assembly.Receipt == nil ||
		strings.TrimSpace(assembly.Receipt.RemoteJobID) == "" {
		return nil
	}
	registry := s.ExternalExecutorRegistry()
	if registry == nil {
		return nil
	}
	mediaExec, ok := registry.MediaJob(assembly.Capture.AdapterKind)
	if !ok {
		return nil
	}
	ep, err := s.openExternalJobEndpoint(jobID, assembly)
	if err != nil {
		return nil
	}
	cancelCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), defaultExternalMediaCancelTimeout)
	defer cancel()
	outcome, cancelErr := mediaExec.CancelMediaJob(s.externalIOContext(cancelCtx, assembly.AccountID, assembly.Capture.ExecutorID, jobID), ep, assembly.Capture.Media, *assembly.Receipt)
	if cancelErr != nil || outcome.StopOutcome != runtimev1.ScenarioJobStopOutcome_SCENARIO_JOB_STOP_OUTCOME_CONFIRMED {
		return nil
	}
	if updated := s.scenarioJobs.confirmExternalStopAfterCancel(jobID); updated != nil {
		return updated
	}
	return nil
}

// observeExternalMediaJobTurn runs one bounded remote observation check and, on
// completion, streams all artifacts into RuntimeArtifact custody before
// committing COMPLETED. Returns (terminal, transientErr).
func (s *Service) observeExternalMediaJobTurn(
	ctx context.Context,
	jobID string,
	assembly *externalResolvedAssembly,
	mediaExec externalexec.MediaJobExecutor,
	isClaimedObserve bool,
	version uint64,
	turnTimeout time.Duration,
) (bool, bool) {
	// V02: Re-check executor active status + work authority BEFORE every outbound poll!
	ep, epErr := s.openExternalJobEndpoint(jobID, assembly)
	if epErr != nil {
		s.finishExternalScenarioJobFailureWithClaim(ctx, jobID, epErr, runtimev1.ScenarioJobSubmissionOutcome_SCENARIO_JOB_SUBMISSION_OUTCOME_ACCEPTED, isClaimedObserve)
		return true, false
	}

	recordIssue := func(err error) {
		if isClaimedObserve {
			s.setNativeObservationIssue(jobID, version, err)
			return
		}
		if err == nil {
			s.scenarioJobs.clearExternalObservationIssue(jobID)
			return
		}
		reason := reasonCodeFromMediaError(err)
		if reason == runtimev1.ReasonCode_ACTION_EXECUTED {
			reason = runtimev1.ReasonCode_AI_PROVIDER_UNAVAILABLE
		}
		s.scenarioJobs.setExternalObservationIssue(jobID, reason)
	}

	if turnTimeout <= 0 {
		turnTimeout = defaultExternalMediaObserveTurn
	}
	obsCtx, obsCancel := context.WithTimeout(ctx, turnTimeout)
	obs, err := mediaExec.ObserveMediaJob(s.externalIOContext(obsCtx, assembly.AccountID, assembly.Capture.ExecutorID, jobID), ep, assembly.Capture.Media, *assembly.Receipt, func(p externalexec.ExternalJobProgress) {
		_, _, _ = s.scenarioJobs.updateProgress(jobID, p.CurrentStep, p.TotalSteps, p.Percent)
	})
	obsCancel()

	if err != nil {
		if ctx.Err() != nil {
			if authorityErr := s.scenarioJobs.withJobWorkAuthority(jobID, func() error { return nil }); authorityErr != nil {
				var workCtx []context.Context
				if isClaimedObserve {
					workCtx = []context.Context{ctx}
				}
				s.scenarioJobs.failJobWorkAuthority(jobID, authorityErr, workCtx...)
				s.releaseRouteCredentialCustodyForJob(jobID)
				return true, false
			}
			return false, true
		}
		if accessErr := s.checkExternalAccess(assembly.AccountID, assembly.Capture.ExecutorID, jobID); accessErr != nil {
			s.finishExternalScenarioJobFailureWithClaim(ctx, jobID, accessErr, runtimev1.ScenarioJobSubmissionOutcome_SCENARIO_JOB_SUBMISSION_OUTCOME_ACCEPTED, isClaimedObserve)
			return true, false
		}
		recordIssue(sanitizeExternalExecError(err, ep))
		return false, true
	}

	switch obs.State {
	case externalexec.ExternalJobStatePending, externalexec.ExternalJobStateRunning:
		if obs.ObservationIssue != nil && *obs.ObservationIssue != runtimev1.ReasonCode_REASON_CODE_UNSPECIFIED {
			recordIssue(grpcerr.WithReasonCode(codes.Unavailable, *obs.ObservationIssue))
		} else {
			recordIssue(nil)
		}
		return false, false

	case externalexec.ExternalJobStateFailed:
		reason := obs.ReasonCode
		if reason == runtimev1.ReasonCode_REASON_CODE_UNSPECIFIED || reason == runtimev1.ReasonCode_ACTION_EXECUTED {
			reason = runtimev1.ReasonCode_AI_PROVIDER_INTERNAL
		}
		failErr := sanitizeExternalExecError(grpcerr.WithReasonCode(codes.Internal, reason), ep)
		s.finishExternalScenarioJobFailureWithClaim(ctx, jobID, failErr, runtimev1.ScenarioJobSubmissionOutcome_SCENARIO_JOB_SUBMISSION_OUTCOME_ACCEPTED, isClaimedObserve)
		return true, false

	case externalexec.ExternalJobStateExpired:
		var workCtx []context.Context
		if isClaimedObserve {
			workCtx = append(workCtx, ctx)
		}
		_, _, _ = s.transitionScenarioJob(jobID, runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_TIMEOUT, runtimev1.ScenarioJobEventType_SCENARIO_JOB_EVENT_TIMEOUT, func(j *runtimev1.ScenarioJob) {
			j.ReasonCode = runtimev1.ReasonCode_AI_PROVIDER_TASK_EXPIRED
			j.SubmissionOutcome = runtimev1.ScenarioJobSubmissionOutcome_SCENARIO_JOB_SUBMISSION_OUTCOME_ACCEPTED
		}, workCtx...)
		return true, false
	case externalexec.ExternalJobStateCanceled:
		var workCtx []context.Context
		if isClaimedObserve {
			workCtx = []context.Context{ctx}
		}
		_, _, _ = s.transitionScenarioJob(
			jobID,
			runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_CANCELED,
			runtimev1.ScenarioJobEventType_SCENARIO_JOB_EVENT_CANCELED,
			func(j *runtimev1.ScenarioJob) {
				j.ReasonCode = runtimev1.ReasonCode_AI_PROVIDER_TASK_CANCELED
				j.ReasonDetail = ""
				j.Diagnostic = nil
				j.SubmissionOutcome = runtimev1.ScenarioJobSubmissionOutcome_SCENARIO_JOB_SUBMISSION_OUTCOME_ACCEPTED
				j.StopOutcome = runtimev1.ScenarioJobStopOutcome_SCENARIO_JOB_STOP_OUTCOME_CONFIRMED
			},
			workCtx...,
		)
		return true, false

	case externalexec.ExternalJobStateCompleted:
		return s.collectAndCompleteExternalMediaJob(ctx, jobID, assembly, mediaExec, obs, isClaimedObserve), false

	default:
		recordIssue(grpcerr.WithReasonCode(codes.Unavailable, runtimev1.ReasonCode_AI_OUTPUT_INVALID))
		return false, true
	}
}

func (s *Service) collectAndCompleteExternalMediaJob(
	ctx context.Context,
	jobID string,
	assembly *externalResolvedAssembly,
	mediaExec externalexec.MediaJobExecutor,
	obs externalexec.ExternalJobObservation,
	isClaimedObserve bool,
) bool {
	// V02: Re-check active status + work authority BEFORE collecting outputs.
	ep, epErr := s.openExternalJobEndpoint(jobID, assembly)
	if epErr != nil {
		s.finishExternalScenarioJobFailureWithClaim(ctx, jobID, epErr, runtimev1.ScenarioJobSubmissionOutcome_SCENARIO_JOB_SUBMISSION_OUTCOME_ACCEPTED, isClaimedObserve)
		return true
	}

	job, ok := s.scenarioJobs.get(jobID)
	if !ok || job == nil || isTerminalScenarioJobStatus(job.GetStatus()) {
		return true
	}
	if s.runtimeArtifacts == nil {
		s.finishExternalScenarioJobFailureWithClaim(ctx, jobID, grpcerr.WithReasonCode(codes.Internal, runtimev1.ReasonCode_AI_OUTPUT_INVALID), runtimev1.ScenarioJobSubmissionOutcome_SCENARIO_JOB_SUBMISSION_OUTCOME_ACCEPTED, isClaimedObserve)
		return true
	}
	owner := s.runtimeArtifactOwnerForJob(jobID, job.GetHead())
	if owner == nil {
		s.finishExternalScenarioJobFailureWithClaim(ctx, jobID, grpcerr.WithReasonCode(codes.PermissionDenied, runtimev1.ReasonCode_ARTIFACT_FORBIDDEN), runtimev1.ScenarioJobSubmissionOutcome_SCENARIO_JOB_SUBMISSION_OUTCOME_ACCEPTED, isClaimedObserve)
		return true
	}

	var (
		stagedMu  sync.Mutex
		stagedIDs []string
	)
	rollbackStaged := func(reason string) {
		stagedMu.Lock()
		ids := append([]string(nil), stagedIDs...)
		stagedIDs = nil
		stagedMu.Unlock()
		for _, id := range ids {
			s.deleteRuntimeArtifactCandidate(id, reason)
		}
	}

	sink := externalexec.ArtifactSinkFunc(func(sinkCtx context.Context, outputSlot string, mimeType string, body io.Reader, sizeHint int64) (externalexec.CollectedArtifact, error) {
		if body == nil {
			return externalexec.CollectedArtifact{}, grpcerr.WithReasonCode(codes.Internal, runtimev1.ReasonCode_AI_OUTPUT_INVALID)
		}
		if sizeHint > maxExternalMediaOutputArtifactBytes {
			return externalexec.CollectedArtifact{}, grpcerr.WithReasonCode(codes.ResourceExhausted, runtimev1.ReasonCode_ARTIFACT_TOO_LARGE)
		}
		trimmedMime := strings.TrimSpace(mimeType)
		if trimmedMime == "" {
			trimmedMime = "application/octet-stream"
		}
		artifactID := ulid.Make().String()
		bounded := &boundedExternalArtifactReader{
			reader: body,
			limit:  maxExternalMediaOutputArtifactBytes,
		}
		if err := s.runtimeArtifacts.PutStream(sinkCtx, artifactID, runtimeartifact.ArtifactRecord{
			MimeType:      trimmedMime,
			ProducerJobID: jobID,
			Owner:         owner,
		}, io.NopCloser(bounded)); err != nil {
			return externalexec.CollectedArtifact{}, err
		}
		if bounded.exceeded {
			s.deleteRuntimeArtifactCandidate(artifactID, "external artifact exceeded size cap")
			return externalexec.CollectedArtifact{}, grpcerr.WithReasonCode(codes.ResourceExhausted, runtimev1.ReasonCode_ARTIFACT_TOO_LARGE)
		}
		meta, found := s.runtimeArtifacts.Stat(artifactID)
		if !found || meta.SizeBytes <= 0 {
			s.deleteRuntimeArtifactCandidate(artifactID, "external artifact empty or missing after PutStream")
			return externalexec.CollectedArtifact{}, grpcerr.WithReasonCode(codes.Internal, runtimev1.ReasonCode_AI_OUTPUT_INVALID)
		}
		stagedMu.Lock()
		stagedIDs = append(stagedIDs, artifactID)
		stagedMu.Unlock()
		return externalexec.CollectedArtifact{
			ArtifactID:    artifactID,
			OutputSlot:    strings.TrimSpace(outputSlot),
			MimeType:      meta.MimeType,
			SizeBytes:     meta.SizeBytes,
			ContentSHA256: meta.ContentSHA256,
		}, nil
	})

	collectCtx, collectCancel := context.WithTimeout(ctx, defaultExternalMediaCollectTimeout)
	collected, collectErr := mediaExec.CollectMediaArtifacts(s.externalIOContext(collectCtx, assembly.AccountID, assembly.Capture.ExecutorID, jobID), ep, assembly.Capture.Media, obs, sink)
	collectCancel()
	if collectErr != nil {
		rollbackStaged("external artifact collection failed")
		s.finishExternalScenarioJobFailureWithClaim(ctx, jobID, sanitizeExternalExecError(collectErr, ep), runtimev1.ScenarioJobSubmissionOutcome_SCENARIO_JOB_SUBMISSION_OUTCOME_ACCEPTED, isClaimedObserve)
		return true
	}

	// Verify ALL required OutputBindings were produced and validated before COMPLETED!
	if expected := assembly.Capture.Media.RequestedImageCount; expected > 0 && int64(len(collected)) != int64(expected) {
		rollbackStaged("external image count mismatch")
		s.finishExternalScenarioJobFailureWithClaim(ctx, jobID, grpcerr.WithReasonCode(codes.DataLoss, runtimev1.ReasonCode_AI_OUTPUT_INVALID), runtimev1.ScenarioJobSubmissionOutcome_SCENARIO_JOB_SUBMISSION_OUTCOME_ACCEPTED, isClaimedObserve)
		return true
	}

	if err := validateCollectedExternalOutputs(assembly.Capture.Media.OutputBindings, collected); err != nil {
		rollbackStaged("required external output missing")
		s.finishExternalScenarioJobFailureWithClaim(ctx, jobID, err, runtimev1.ScenarioJobSubmissionOutcome_SCENARIO_JOB_SUBMISSION_OUTCOME_ACCEPTED, isClaimedObserve)
		return true
	}

	// V02 final publication gate: re-verify executor is still ACTIVE and work authority holds
	// immediately before committing COMPLETED and publishing artifacts!
	if _, gateErr := s.openExternalJobEndpoint(jobID, assembly); gateErr != nil {
		rollbackStaged("external executor disabled or access revoked before publication")
		s.finishExternalScenarioJobFailureWithClaim(ctx, jobID, gateErr, runtimev1.ScenarioJobSubmissionOutcome_SCENARIO_JOB_SUBMISSION_OUTCOME_ACCEPTED, isClaimedObserve)
		return true
	}

	scenarioArtifacts := make([]*runtimev1.ScenarioArtifact, 0, len(collected))
	for _, item := range collected {
		metaFields := map[string]*structpb.Value{}
		if item.OutputSlot != "" {
			metaFields["output_slot"] = structpb.NewStringValue(item.OutputSlot)
		}
		scenarioArtifacts = append(scenarioArtifacts, &runtimev1.ScenarioArtifact{
			ArtifactId: item.ArtifactID,
			MimeType:   item.MimeType,
			SizeBytes:  item.SizeBytes,
			Sha256:     item.ContentSHA256,
			Metadata:   &structpb.Struct{Fields: metaFields},
		})
	}
	boundArtifacts, bindErr := bindRuntimeJobArtifacts(jobID, job.GetHead(), scenarioArtifacts)
	if bindErr != nil {
		rollbackStaged("external artifact binding failed")
		s.finishExternalScenarioJobFailureWithClaim(ctx, jobID, grpcerr.WithReasonCode(codes.Internal, runtimev1.ReasonCode_AI_OUTPUT_INVALID), runtimev1.ScenarioJobSubmissionOutcome_SCENARIO_JOB_SUBMISSION_OUTCOME_ACCEPTED, isClaimedObserve)
		return true
	}

	var workCtx []context.Context
	if isClaimedObserve {
		workCtx = []context.Context{ctx}
	}
	_, transitioned, transErr := s.transitionScenarioJob(
		jobID,
		runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_COMPLETED,
		runtimev1.ScenarioJobEventType_SCENARIO_JOB_EVENT_COMPLETED,
		func(j *runtimev1.ScenarioJob) {
			j.ReasonCode = runtimev1.ReasonCode_ACTION_EXECUTED
			j.ReasonDetail = ""
			j.Diagnostic = nil
			j.SubmissionOutcome = runtimev1.ScenarioJobSubmissionOutcome_SCENARIO_JOB_SUBMISSION_OUTCOME_ACCEPTED
			j.Artifacts = boundArtifacts
		},
		workCtx...,
	)
	if transErr != nil || !transitioned {
		if !s.scenarioJobs.hasResultCandidate(jobID) {
			rollbackStaged("external completion transition rejected")
		}
		return true
	}
	return true
}

func validateCollectedExternalOutputs(bindings []externalexec.ComfyOutputBinding, collected []externalexec.CollectedArtifact) error {
	if len(collected) == 0 {
		return grpcerr.WithReasonCode(codes.Internal, runtimev1.ReasonCode_AI_OUTPUT_INVALID)
	}
	collectedSlots := make(map[string]bool, len(collected))
	for _, item := range collected {
		if strings.TrimSpace(item.ArtifactID) == "" || item.SizeBytes <= 0 {
			return grpcerr.WithReasonCode(codes.Internal, runtimev1.ReasonCode_AI_OUTPUT_INVALID)
		}
		if slot := strings.TrimSpace(item.OutputSlot); slot != "" {
			collectedSlots[slot] = true
		}
	}
	for _, b := range bindings {
		if b.Required && !collectedSlots[strings.TrimSpace(b.OutputSlot)] {
			return grpcerr.WithReasonCode(codes.Internal, runtimev1.ReasonCode_AI_OUTPUT_INVALID)
		}
	}
	return nil
}

type boundedExternalArtifactReader struct {
	reader   io.Reader
	limit    int64
	read     int64
	exceeded bool
}

func (b *boundedExternalArtifactReader) Read(p []byte) (int, error) {
	if b.exceeded {
		return 0, io.ErrShortBuffer
	}
	remaining := b.limit - b.read
	if int64(len(p)) > remaining+1 {
		p = p[:remaining+1]
	}
	n, err := b.reader.Read(p)
	b.read += int64(n)
	if b.read > b.limit {
		b.exceeded = true
		return 0, io.ErrShortBuffer
	}
	return n, err
}

func (s *Service) finishExternalScenarioJobFailure(jobID string, err error, submissionOutcome runtimev1.ScenarioJobSubmissionOutcome) {
	s.finishExternalScenarioJobFailureWithClaim(context.Background(), jobID, err, submissionOutcome, false)
}

func (s *Service) finishExternalScenarioJobFailureWithClaim(
	ctx context.Context,
	jobID string,
	err error,
	submissionOutcome runtimev1.ScenarioJobSubmissionOutcome,
	isClaimedObserve bool,
) {
	reason := reasonCodeFromMediaError(err)
	if reason == runtimev1.ReasonCode_REASON_CODE_UNSPECIFIED || reason == runtimev1.ReasonCode_ACTION_EXECUTED {
		reason = runtimev1.ReasonCode_AI_PROVIDER_UNAVAILABLE
	}
	detail := extractSafeExternalDetail(err, externalexec.ResolvedEndpoint{})
	if detail == "" {
		detail = safeExternalErrorMessage(reason)
	}
	var workCtx []context.Context
	if isClaimedObserve {
		workCtx = []context.Context{ctx}
	}
	_, _, _ = s.transitionScenarioJob(
		jobID,
		runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_FAILED,
		runtimev1.ScenarioJobEventType_SCENARIO_JOB_EVENT_FAILED,
		func(j *runtimev1.ScenarioJob) {
			j.ReasonCode = reason
			j.ReasonDetail = detail
			j.Diagnostic = scenarioJobDiagnostic(err, reason)
			if submissionOutcome != runtimev1.ScenarioJobSubmissionOutcome_SCENARIO_JOB_SUBMISSION_OUTCOME_UNSPECIFIED {
				if j.SubmissionOutcome != runtimev1.ScenarioJobSubmissionOutcome_SCENARIO_JOB_SUBMISSION_OUTCOME_ACCEPTED {
					j.SubmissionOutcome = submissionOutcome
				}
			}
			_ = prepareFailedScenarioJobProjection(j)
		},
		workCtx...,
	)
}

func (s *Service) releaseExternalCredentialCustodyForJobDurably(jobID string) error {
	if s == nil || s.scenarioJobs == nil || s.externalExecSvc == nil {
		return nil
	}
	id := strings.TrimSpace(jobID)
	if id == "" {
		return nil
	}
	s.scenarioJobs.mu.RLock()
	rec := s.scenarioJobs.jobs[id]
	credRef := ""
	canRelease := rec != nil && rec.job != nil &&
		rec.externalAssembly != nil && rec.externalAssembly.Capture != nil &&
		isTerminalScenarioJobStatus(rec.job.GetStatus()) &&
		!rec.executionStarted && !rec.terminalUnpersisted
	if canRelease && rec.job.GetStatus() == runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_CANCELED &&
		rec.job.GetStopOutcome() == runtimev1.ScenarioJobStopOutcome_SCENARIO_JOB_STOP_OUTCOME_UNCONFIRMED &&
		(externalScenarioJobRouteAdapter{}).HasRecoveryHandle(rec) &&
		!scenarioJobPublicExpired(rec, time.Now()) {
		canRelease = false
	}
	if canRelease {
		credRef = strings.TrimSpace(rec.externalAssembly.Capture.CredentialRef)
	}
	s.scenarioJobs.mu.RUnlock()
	if credRef == "" {
		return nil
	}
	if err := s.externalExecSvc.Store().ReleaseJobCredential(id, credRef); err != nil {
		return err
	}
	return s.scenarioJobs.clearExternalCredentialRef(id)
}

// --- scenarioJobStore helpers for External ScenarioJobs ---

func (s *scenarioJobStore) externalResolvedAssembly(jobID string) (*externalResolvedAssembly, bool) {
	s.mu.RLock()
	defer s.mu.RUnlock()
	r := s.jobs[strings.TrimSpace(jobID)]
	if r == nil || r.externalAssembly == nil {
		return nil, false
	}
	cloned, err := cloneExternalResolvedAssembly(r.externalAssembly)
	if err != nil {
		return nil, false
	}
	return cloned, true
}

func (s *scenarioJobStore) hasExternalRecoveryHandle(jobID string) bool {
	s.mu.RLock()
	defer s.mu.RUnlock()
	r := s.jobs[strings.TrimSpace(jobID)]
	return (externalScenarioJobRouteAdapter{}).HasRecoveryHandle(r)
}

func (s *scenarioJobStore) isExternalDispatchPossible(jobID string) bool {
	s.mu.RLock()
	defer s.mu.RUnlock()
	r := s.jobs[strings.TrimSpace(jobID)]
	if r == nil || r.dispatchPossible == nil {
		return false
	}
	return *r.dispatchPossible
}

func (s *scenarioJobStore) bindExternalReceipt(jobID string, receipt externalexec.ExternalJobReceipt) error {
	remoteJobID := strings.TrimSpace(receipt.RemoteJobID)
	if remoteJobID == "" {
		return fmt.Errorf("external receipt requires non-empty remote_job_id")
	}
	id := strings.TrimSpace(jobID)
	s.mu.Lock()
	defer s.mu.Unlock()
	r := s.jobs[id]
	if r == nil || r.job == nil || r.externalAssembly == nil {
		return fmt.Errorf("external receipt has no owning External ScenarioJob")
	}
	if r.externalAssembly.Receipt != nil && strings.TrimSpace(r.externalAssembly.Receipt.RemoteJobID) != "" &&
		strings.TrimSpace(r.externalAssembly.Receipt.RemoteJobID) != remoteJobID {
		return fmt.Errorf("external receipt changed original remote_job_id")
	}
	receiptCopy := receipt
	receiptCopy.RemoteJobID = remoteJobID
	if receiptCopy.SubmissionOutcome == runtimev1.ScenarioJobSubmissionOutcome_SCENARIO_JOB_SUBMISSION_OUTCOME_UNSPECIFIED {
		receiptCopy.SubmissionOutcome = runtimev1.ScenarioJobSubmissionOutcome_SCENARIO_JOB_SUBMISSION_OUTCOME_ACCEPTED
	}
	if receiptCopy.SubmittedAt.IsZero() {
		receiptCopy.SubmittedAt = time.Now().UTC()
	}

	prevReceipt := r.externalAssembly.Receipt
	prevPending := r.externalAssembly.ReceiptPending
	prevDispatch := r.dispatchPossible
	prevJob := cloneScenarioJob(r.job)
	prevUpdatedAt := r.updatedAt
	prevIssue := r.observationIssue

	r.externalAssembly.Receipt = &receiptCopy
	r.externalAssembly.ReceiptPending = false
	r.dispatchPossible = proto.Bool(true)
	if !isTerminalScenarioJobStatus(r.job.GetStatus()) {
		r.job.ProviderJobId = remoteJobID
		r.job.SubmissionOutcome = runtimev1.ScenarioJobSubmissionOutcome_SCENARIO_JOB_SUBMISSION_OUTCOME_ACCEPTED
		r.updatedAt = time.Now().UTC()
		r.job.UpdatedAt = timestamppb.New(r.updatedAt)
		r.observationIssue = nil
	}
	if err := s.persistDurableJobsLocked(scenarioJobPersistenceAttempt{Operation: scenarioJobPersistTransition, JobID: id, Status: r.job.GetStatus()}); err != nil {
		if prevReceipt != nil && !prevPending {
			r.externalAssembly.Receipt = prevReceipt
			r.externalAssembly.ReceiptPending = false
			r.dispatchPossible = prevDispatch
		} else {
			r.externalAssembly.ReceiptPending = true
		}
		r.job = prevJob
		r.updatedAt = prevUpdatedAt
		r.observationIssue = prevIssue
		return err
	}
	return nil
}

func (s *scenarioJobStore) setExternalObservationIssue(jobID string, reason runtimev1.ReasonCode) {
	id := strings.TrimSpace(jobID)
	s.mu.Lock()
	defer s.mu.Unlock()
	r := s.jobs[id]
	if r == nil {
		return
	}
	if reason == runtimev1.ReasonCode_REASON_CODE_UNSPECIFIED || reason == runtimev1.ReasonCode_ACTION_EXECUTED {
		reason = runtimev1.ReasonCode_AI_PROVIDER_UNAVAILABLE
	}
	r.observationIssue = &runtimev1.ScenarioJobObservationIssue{
		ReasonCode: reason,
		ObservedAt: timestamppb.Now(),
	}
}

func (s *scenarioJobStore) clearExternalObservationIssue(jobID string) {
	id := strings.TrimSpace(jobID)
	s.mu.Lock()
	defer s.mu.Unlock()
	r := s.jobs[id]
	if r == nil {
		return
	}
	r.observationIssue = nil
}

func (s *scenarioJobStore) confirmExternalStopAfterCancel(jobID string) *runtimev1.ScenarioJob {
	id := strings.TrimSpace(jobID)
	s.mu.Lock()
	defer s.mu.Unlock()
	r := s.jobs[id]
	if r == nil || r.job == nil ||
		r.job.GetStatus() != runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_CANCELED ||
		!(externalScenarioJobRouteAdapter{}).HasRecoveryHandle(r) {
		return nil
	}
	prevStop := r.job.StopOutcome
	prevSub := r.job.SubmissionOutcome
	r.job.SubmissionOutcome = runtimev1.ScenarioJobSubmissionOutcome_SCENARIO_JOB_SUBMISSION_OUTCOME_ACCEPTED
	r.job.StopOutcome = runtimev1.ScenarioJobStopOutcome_SCENARIO_JOB_STOP_OUTCOME_CONFIRMED
	if err := s.persistDurableJobsLocked(scenarioJobPersistenceAttempt{Operation: scenarioJobPersistTransition, JobID: id, Status: r.job.GetStatus()}); err != nil {
		r.job.StopOutcome = prevStop
		r.job.SubmissionOutcome = prevSub
		return nil
	}
	return cloneScenarioJob(r.job)
}

func (s *scenarioJobStore) clearExternalCredentialRef(jobID string) error {
	id := strings.TrimSpace(jobID)
	s.mu.Lock()
	defer s.mu.Unlock()
	r := s.jobs[id]
	if r == nil || r.externalAssembly == nil || r.externalAssembly.Capture == nil ||
		strings.TrimSpace(r.externalAssembly.Capture.CredentialRef) == "" {
		return nil
	}
	prev := r.externalAssembly.Capture.CredentialRef
	r.externalAssembly.Capture.CredentialRef = ""
	if err := s.persistDurableJobsLocked(scenarioJobPersistenceAttempt{Operation: scenarioJobPersistCustodyRelease, JobID: id, Status: r.job.GetStatus()}); err != nil {
		r.externalAssembly.Capture.CredentialRef = prev
		return err
	}
	return nil
}
