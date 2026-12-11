package ai

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"reflect"
	"strings"
	"time"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/aicapabilities"
	"github.com/nimiplatform/nimi/runtime/internal/aitelemetry"
	"github.com/nimiplatform/nimi/runtime/internal/capabilitydriver"
	"github.com/nimiplatform/nimi/runtime/internal/executionintent"
	"github.com/nimiplatform/nimi/runtime/internal/externalexec"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
	"github.com/nimiplatform/nimi/runtime/internal/localexecution"
	"github.com/nimiplatform/nimi/runtime/internal/scheduler"
	externalexecservice "github.com/nimiplatform/nimi/runtime/internal/services/externalexec"
	"google.golang.org/grpc/codes"
)

const memoryEmbeddingBatchSize = 10

// MemoryEmbeddingDescription is compatibility metadata, never a Job or route selector.
// The predicted identity must still agree with each actual execution result.
type MemoryEmbeddingDescription struct {
	ConfigRevision uint64
	SpaceID        string
	Dimension      int
}

type MemoryEmbeddingResult struct {
	Vectors   [][]float64
	Dimension int
	SpaceID   string
}

type externalMemoryEmbeddingSelection struct {
	accountID           string
	record              externalexecservice.ExecutorRecord
	modelName           string
	modelDigest         string
	dimension           int
	requestedDimensions *int
	capture             *externalexec.ExternalExecutionCapture
}

type memoryEmbeddingSelection struct {
	MemoryEmbeddingDescription
	ctx      context.Context
	head     *runtimev1.ScenarioRequestHead
	intent   executionintent.Intent
	local    *localexecution.SelectedLocalExecution
	cloud    *cloudEmbedEffectiveInputs
	external *externalMemoryEmbeddingSelection
}

type memoryEmbeddingExecution struct {
	Owner          EmbeddingOwner `json:"owner"`
	ConfigRevision uint64         `json:"config_revision"`
	Version        int            `json:"version"`
	SpaceID        string         `json:"space_id"`
	Dimension      int            `json:"dimension"`
	Jobs           []string       `json:"jobs"`
}

// @nimi-authority: rule.nimi.runtime.ai-provider.embedding-space-identity
func (s *Service) DescribeMemoryEmbedding(ctx context.Context) (MemoryEmbeddingDescription, error) {
	ctx, releaseModelAssets := localexecution.WithModelAssetUseScope(ctx)
	defer releaseModelAssets()

	selected, err := s.resolveMemoryEmbeddingSelection(ctx)
	if err != nil {
		return MemoryEmbeddingDescription{}, err
	}
	return selected.MemoryEmbeddingDescription, nil
}

func (s *Service) resolveMemoryEmbeddingSelection(ctx context.Context) (*memoryEmbeddingSelection, error) {
	ctx, head, intent, revision, err := s.captureMemoryEmbeddingIntentAndRevision(ctx)
	if err != nil {
		return nil, err
	}
	selected := &memoryEmbeddingSelection{ctx: ctx, head: head, intent: intent}
	selected.ConfigRevision = revision
	if intent.IsLocal() {
		selected.local, err = s.resolveReferencedLocalExecution(ctx, intent)
		if err != nil {
			return nil, err
		}
		if !validSelectedEmbedExecution(selected.local) || len(selected.local.ExactBindings) != 1 {
			return nil, memoryEmbeddingUnavailable()
		}
		if err := requireSelectedFeatures(intent.RequiredFeatures, selected.local.ConfiguredFeatures); err != nil {
			return nil, err
		}
		dimension := selected.local.EmbeddingDimension
		if dimension <= 0 && intent.Defaults != nil {
			if rawDim, hasDim := intent.Defaults.GetFields()["dimensions"]; hasDim && rawDim != nil {
				dim32, ok := defaultInt32(intent.Defaults.GetFields(), "dimensions")
				if !ok || dim32 <= 0 {
					return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_CONFIG_INVALID)
				}
				dimension = int(dim32)
				selected.local.EmbeddingDimension = dimension
			}
		}
		if dimension <= 0 {
			return nil, grpcerr.WithReasonCodeOptions(codes.FailedPrecondition, runtimev1.ReasonCode_CAPABILITY_CATALOG_MISMATCH, grpcerr.ReasonOptions{
				ActionHint: "configure_embedding_dimensions",
				Message:    "embedding output dimensions are unknown for this local model; configure AIConfig defaults.dimensions",
			})
		}
		selected.Dimension = int(dimension)
		family, _, familyErr := capabilitydriver.EmbeddingRepresentation(selected.local.ExactBindings[0].EmbeddingInputProtocol, runtimev1.TextEmbedPurpose_TEXT_EMBED_PURPOSE_RETRIEVAL_DOCUMENT)
		if familyErr != nil {
			return nil, familyErr
		}
		parts, partsErr := localEmbeddingSpaceParts(projectLoadoutEffectiveInputIdentity(selected.local), family)
		if partsErr != nil {
			return nil, partsErr
		}
		selected.SpaceID, err = embeddingSpaceIDForDimensions("local", "", selected.Dimension, parts...)
	} else if intent.IsCloud() {
		selected.cloud, err = s.captureCloudEmbedBinding(ctx, head)
		if err != nil {
			return nil, err
		}
		if selected.cloud.dimension <= 0 {
			return nil, grpcerr.WithReasonCodeOptions(codes.FailedPrecondition, runtimev1.ReasonCode_CAPABILITY_CATALOG_MISMATCH, grpcerr.ReasonOptions{
				ActionHint: "configure_embedding_dimensions",
				Message:    "embedding output dimensions are unknown for this model; configure AIConfig defaults.dimensions",
			})
		}
		selected.Dimension = selected.cloud.dimension
		selected.SpaceID, err = embeddingSpaceIDForDimensions("cloud", selected.cloud.connector.ConnectorID, selected.Dimension, cloudEmbeddingSpaceParts(selected.cloud)...)
	} else if intent.IsExternal() {
		selected.external, err = s.resolveExternalMemoryEmbeddingSelection(head.GetSubjectUserId(), intent)
		if err != nil {
			return nil, err
		}
		selected.Dimension = selected.external.dimension
		selected.SpaceID, err = externalEmbeddingSpaceIDForDimensions(selected.external.capture, selected.external.modelDigest, selected.Dimension)
	} else {
		return nil, missingAIConfigRouteError()
	}
	if err != nil {
		return nil, err
	}
	return selected, nil
}

func memoryEmbeddingUnavailable() error {
	return grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_CAPABILITY_CATALOG_MISMATCH)
}

// @nimi-authority: rule.nimi.runtime.security-core.r064
// Capture persists canonical ScenarioJobs and their complete assemblies before
// returning the private delivery references. No provider I/O occurs here.
func (s *Service) CaptureMemoryEmbedding(ctx context.Context, inputs []string, expectedSpaceID string, owner EmbeddingOwner, purpose runtimev1.TextEmbedPurpose) (_ MemoryEmbeddingDescription, _ []byte, resultErr error) {
	ctx, releaseModelAssets := localexecution.WithModelAssetUseScope(ctx)
	defer releaseModelAssets()

	if len(inputs) == 0 || strings.TrimSpace(expectedSpaceID) == "" || !owner.valid() {
		return MemoryEmbeddingDescription{}, nil, memoryEmbeddingUnavailable()
	}
	for _, input := range inputs {
		if strings.TrimSpace(input) == "" || len([]byte(input)) > 16*1024 {
			return MemoryEmbeddingDescription{}, nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_INPUT_INVALID)
		}
	}
	selected, err := s.resolveMemoryEmbeddingSelection(ctx)
	if err != nil {
		return MemoryEmbeddingDescription{}, nil, err
	}
	if selected.SpaceID != expectedSpaceID {
		return MemoryEmbeddingDescription{}, nil, grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_CONFIG_INVALID)
	}
	// Shutdown may cancel a published batch before its AfterFunc is installed.
	// Count the capture until it has registered every cleanup with the drain.
	store := s.scenarioJobs
	store.mu.Lock()
	if store.runtimeStopping.Load() {
		store.mu.Unlock()
		return MemoryEmbeddingDescription{}, nil, runtimeJobStopping()
	}
	store.runtimeWorkers.Add(1)
	store.mu.Unlock()
	defer store.runtimeWorkers.Done()

	execution := memoryEmbeddingExecution{Owner: owner, Version: 2, ConfigRevision: selected.ConfigRevision, SpaceID: selected.SpaceID, Dimension: selected.Dimension}
	committed := false
	defer func() {
		if !committed && len(execution.Jobs) > 0 {
			if err := s.discardMemoryEmbeddingJobs(context.WithoutCancel(ctx), execution.Jobs, execution.Owner); err != nil {
				resultErr = errors.Join(resultErr, fmt.Errorf("discard incomplete embedding capture: %w", err))
			}
		}
	}()
	for offset := 0; offset < len(inputs); offset += memoryEmbeddingBatchSize {
		spec := &runtimev1.TextEmbedScenarioSpec{Inputs: append([]string(nil), inputs[offset:min(offset+memoryEmbeddingBatchSize, len(inputs))]...), Purpose: purpose}
		var job *runtimev1.ScenarioJob
		var preparedCtx context.Context
		if selected.local != nil {
			effective, captureErr := s.captureSelectedLocalEmbedEffectiveInputs(spec, selected.local, selected.intent.RequiredFeatures)
			if captureErr != nil {
				return MemoryEmbeddingDescription{}, nil, captureErr
			}
			effective.resolvedAssembly.AIConfigRevision = selected.ConfigRevision
			job, preparedCtx, err = s.prepareLocalScenarioJob(selected.ctx, selected.head, runtimev1.ScenarioType_SCENARIO_TYPE_TEXT_EMBED,
				runtimev1.ExecutionMode_EXECUTION_MODE_SYNC, effective.modelResolved(), nil, effective.effectiveInputIdentity, effective.resolvedAssembly, &embeddingPayload{Owner: owner, State: "retained"})
		} else if selected.external != nil {
			assembly, captureErr := bindExternalMemoryEmbedAssembly(selected.external, spec, selected.ConfigRevision)
			if captureErr != nil {
				return MemoryEmbeddingDescription{}, nil, captureErr
			}
			job, preparedCtx, err = s.prepareExternalScenarioJob(selected.ctx, selected.head, runtimev1.ScenarioType_SCENARIO_TYPE_TEXT_EMBED,
				runtimev1.ExecutionMode_EXECUTION_MODE_SYNC, selected.external.modelName, nil, assembly, &embeddingPayload{Owner: owner, State: "retained"})
		} else {
			effective, captureErr := s.bindCloudEmbedRequest(selected.ctx, selected.cloud, spec)
			if captureErr != nil {
				return MemoryEmbeddingDescription{}, nil, captureErr
			}
			effective.resolvedAssembly.AIConfigRevision = selected.ConfigRevision
			job, preparedCtx, err = s.prepareCloudScenarioJob(selected.ctx, selected.head, runtimev1.ScenarioType_SCENARIO_TYPE_TEXT_EMBED,
				runtimev1.ExecutionMode_EXECUTION_MODE_SYNC, effective.modelResolved(), nil, effective.resolvedAssembly, &embeddingPayload{Owner: owner, State: "retained"})
			effective.release()
		}
		if err != nil {
			return MemoryEmbeddingDescription{}, nil, err
		}
		execution.Jobs = append(execution.Jobs, job.GetJobId())
		id := job.GetJobId()
		store.runtimeWorkers.Add(1)
		context.AfterFunc(preparedCtx, func() {
			defer store.runtimeWorkers.Done()
			s.cancelUnstartedMemoryEmbedding(id)
		})
	}
	raw, err := json.Marshal(execution)
	if err != nil {
		return MemoryEmbeddingDescription{}, nil, err
	}
	committed = true
	return selected.MemoryEmbeddingDescription, raw, nil
}

// @nimi-authority: rule.nimi.cognition.runtime-bridge.r022
// A retry uses these exact jobs or fails; it never publishes replacement jobs.
// ScenarioJob restart policy already makes interrupted execution terminal.
func (s *Service) ExecuteMemoryEmbedding(ctx context.Context, raw []byte) (result MemoryEmbeddingResult, resultErr error) {
	ctx, releaseModelAssets := localexecution.WithModelAssetUseScope(ctx)
	defer releaseModelAssets()

	if s == nil || s.scenarioJobs == nil {
		return MemoryEmbeddingResult{}, memoryEmbeddingUnavailable()
	}
	var execution memoryEmbeddingExecution
	if err := decodeScenarioJobStrictJSON(raw, &execution); err != nil || execution.Version != 2 || execution.ConfigRevision == 0 || len(execution.Jobs) == 0 || execution.SpaceID == "" || execution.Dimension <= 0 {
		return MemoryEmbeddingResult{}, grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_OUTPUT_INVALID)
	}
	result = MemoryEmbeddingResult{Dimension: execution.Dimension, SpaceID: execution.SpaceID}
	ownsExecution := false
	defer func() {
		if ownsExecution {
			if err := s.discardMemoryEmbeddingJobs(context.WithoutCancel(ctx), execution.Jobs, execution.Owner); err != nil {
				result = MemoryEmbeddingResult{}
				resultErr = errors.Join(resultErr, fmt.Errorf("discard executed embedding payload: %w", err))
			}
		}
	}()
	for _, id := range execution.Jobs {
		s.scenarioJobs.mu.RLock()
		record := s.scenarioJobs.jobs[id]
		owned := record != nil && record.payload != nil && record.payload.State == "retained" && reflect.DeepEqual(record.payload.Owner, execution.Owner)
		s.scenarioJobs.mu.RUnlock()
		job, found := s.scenarioJobs.get(id)
		if !owned || !found || job.GetHead().GetSubjectUserId() != memoryEmbeddingAccountID(ctx) || job.GetScenarioType() != runtimev1.ScenarioType_SCENARIO_TYPE_TEXT_EMBED || job.GetExecutionMode() != runtimev1.ExecutionMode_EXECUTION_MODE_SYNC || job.GetStatus() != runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_SUBMITTED {
			return MemoryEmbeddingResult{}, grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_OUTPUT_INVALID)
		}
		jobCtx, cancel, claimErr := s.scenarioJobs.claimPreparedEmbedding(ctx, id)
		if claimErr != nil {
			return MemoryEmbeddingResult{}, claimErr
		}
		jobCtx = aitelemetry.WithSource(jobCtx, aitelemetry.Source{Kind: "agent-background", ID: execution.Owner.AgentRef, Label: "Agent memory", ParentID: execution.Owner.OperationID, ParentKind: "agent-background"})
		jobCtx = s.scenarioObservationContext(jobCtx, id)
		defer cancel()
		defer s.finishScenarioJobExecution(id)
		ownsExecution = true
		var vectors []*runtimev1.EmbeddingVector
		var spaceID string
		var err error
		if job.GetRouteDecision() == runtimev1.RoutePolicy_ROUTE_POLICY_LOCAL {
			assembly, ok := s.scenarioJobs.resolvedAssembly(id)
			if !ok || assembly.AIConfigRevision != execution.ConfigRevision {
				return MemoryEmbeddingResult{}, memoryEmbeddingUnavailable()
			}
			effective, restoreErr := s.localEmbedEffectiveInputsFromResolvedAssembly(assembly)
			if restoreErr != nil {
				return MemoryEmbeddingResult{}, restoreErr
			}
			batch, _, _, runErr := s.runCapturedLocalEmbedJob(jobCtx, job, func(batch localexecution.EmbedResult) error {
				actual, err := localEmbeddingSpaceID(effective, batch.Vectors)
				return requireMemoryEmbeddingSpace(execution.SpaceID, actual, err)
			})
			if runErr != nil {
				return MemoryEmbeddingResult{}, runErr
			}
			vectors = batch.Vectors
			spaceID, err = localEmbeddingSpaceID(effective, vectors)
		} else if job.GetRouteDecision() == runtimev1.RoutePolicy_ROUTE_POLICY_CLOUD {
			assembly, ok := s.scenarioJobs.cloudResolvedAssembly(id)
			if !ok || assembly.AIConfigRevision != execution.ConfigRevision {
				return MemoryEmbeddingResult{}, memoryEmbeddingUnavailable()
			}
			effective, restoreErr := s.cloudEmbedEffectiveInputsFromResolvedAssembly(assembly)
			if restoreErr != nil {
				return MemoryEmbeddingResult{}, restoreErr
			}
			batch, _, runErr := s.runCapturedCloudEmbedJob(jobCtx, job, func(batch cloudEmbedResult) error {
				actual, err := cloudEmbeddingSpaceID(effective, batch.Vectors)
				return requireMemoryEmbeddingSpace(execution.SpaceID, actual, err)
			})
			if runErr != nil {
				effective.release()
				return MemoryEmbeddingResult{}, runErr
			}
			vectors = batch.Vectors
			spaceID, err = cloudEmbeddingSpaceID(effective, vectors)
			effective.release()
		} else if job.GetRouteDecision() == runtimev1.RoutePolicy_ROUTE_POLICY_EXTERNAL {
			assembly, ok := s.scenarioJobs.externalResolvedAssembly(id)
			if !ok || assembly.AIConfigRevision != execution.ConfigRevision || assembly.Capture == nil || assembly.Capture.Embed == nil {
				return MemoryEmbeddingResult{}, memoryEmbeddingUnavailable()
			}
			batchVectors, observedDigest, runErr := s.runCapturedExternalEmbedJob(jobCtx, job, assembly, func(batchVectors []*runtimev1.EmbeddingVector, digest string) error {
				actual, spaceErr := externalEmbeddingSpaceID(assembly.Capture, digest, batchVectors)
				return requireMemoryEmbeddingSpace(execution.SpaceID, actual, spaceErr)
			})
			if runErr != nil {
				return MemoryEmbeddingResult{}, runErr
			}
			vectors = batchVectors
			spaceID, err = externalEmbeddingSpaceID(assembly.Capture, observedDigest, vectors)
		} else {
			return MemoryEmbeddingResult{}, memoryEmbeddingUnavailable()
		}
		if err != nil {
			return MemoryEmbeddingResult{}, err
		}
		if spaceID != execution.SpaceID {
			return MemoryEmbeddingResult{}, grpcerr.WithReasonCode(codes.Internal, runtimev1.ReasonCode_AI_OUTPUT_INVALID)
		}
		for _, vector := range vectors {
			result.Vectors = append(result.Vectors, append([]float64(nil), vector.GetValues()...))
		}
	}
	return result, nil
}

func (s *Service) DiscardMemoryEmbedding(ctx context.Context, raw []byte) error {
	var execution memoryEmbeddingExecution
	if err := decodeScenarioJobStrictJSON(raw, &execution); err != nil || execution.Version != 2 || !execution.Owner.valid() || len(execution.Jobs) == 0 {
		return fmt.Errorf("invalid embedding disposal reference")
	}
	return s.discardMemoryEmbeddingJobs(ctx, execution.Jobs, execution.Owner)
}

func (s *Service) discardMemoryEmbeddingJobs(ctx context.Context, ids []string, owner EmbeddingOwner) error {
	if s == nil || s.scenarioJobs == nil {
		return memoryEmbeddingUnavailable()
	}
	jobs := make(map[string]bool, len(ids))
	for _, id := range ids {
		if id == "" || strings.TrimSpace(id) != id {
			return fmt.Errorf("invalid embedding Job reference")
		}
		jobs[id] = true
	}
	return s.disposeEmbeddingPayloads(ctx, embeddingDisposalScope{account: memoryEmbeddingAccountID(ctx), owner: &owner, jobs: jobs})
}

func (s *Service) cancelUnstartedMemoryEmbedding(id string) {
	store := s.scenarioJobs
	store.mu.Lock()
	record := store.jobs[id]
	if record == nil || record.job == nil {
		store.mu.Unlock()
		return
	}
	cancel := record.cancel
	if record.executionStarted {
		store.mu.Unlock()
		if cancel != nil {
			cancel()
		}
		return
	}
	if record.job.GetStatus() != runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_SUBMITTED {
		store.mu.Unlock()
		return
	}
	record.cancelRequested = true
	record.cancelReason = "Memory embedding context ended before execution"
	account := record.job.GetHead().GetSubjectUserId()
	payload := cloneEmbeddingPayload(record.payload)
	store.mu.Unlock()

	s.finishScenarioJobExecution(id)
	if job, found := store.get(id); payload != nil && found && isTerminalScenarioJobStatus(job.GetStatus()) {
		ctx, cancelCleanup := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancelCleanup()
		if err := s.disposeEmbeddingJob(ctx, id, account, payload.Owner); err != nil {
			s.logScenarioJobPersistenceFailure("embedding payload cleanup pending", "job_id", id, "error", err)
		}
	}
}

func requireMemoryEmbeddingSpace(expected, actual string, err error) error {
	if err != nil {
		return err
	}
	if expected == "" || actual != expected {
		return grpcerr.WithReasonCode(codes.Internal, runtimev1.ReasonCode_AI_OUTPUT_INVALID)
	}
	return nil
}

// resolveExternalMemoryEmbeddingSelection resolves External/Ollama memory
// embedding identity strictly from local persisted state (0 outbound network
// calls per D-08) via a single atomic (executor, snapshot) lookup verifying
// exact snapshot.ExecutorGeneration == executor.Generation.
func (s *Service) resolveExternalMemoryEmbeddingSelection(accountID string, intent executionintent.Intent) (*externalMemoryEmbeddingSelection, error) {
	if s == nil || s.externalExecSvc == nil {
		return nil, grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_PROVIDER_UNAVAILABLE)
	}
	registry := s.ExternalExecutorRegistry()
	if registry == nil {
		return nil, grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_PROVIDER_UNAVAILABLE)
	}
	accountID = strings.TrimSpace(accountID)
	executorID := strings.TrimSpace(intent.ExternalExecutorRef)
	modelName := strings.TrimSpace(intent.ExternalTargetRef)
	if accountID == "" || executorID == "" || modelName == "" {
		return nil, grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_CONFIG_INVALID)
	}
	rec, snapshot, found, err := s.externalExecSvc.ResolveOllamaEmbeddingSnapshotAccess(accountID, executorID, modelName)
	if err != nil {
		return nil, sanitizeExternalExecError(err, externalexec.ResolvedEndpoint{})
	}
	if _, ok := registry.TextEmbed(rec.AdapterKind); !ok {
		return nil, grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_ROUTE_UNSUPPORTED)
	}
	digest := strings.TrimSpace(snapshot.Digest)
	if !found || digest == "" || snapshot.ExecutorGeneration == 0 || snapshot.ExecutorGeneration != rec.Generation {
		return nil, grpcerr.WithReasonCodeOptions(codes.FailedPrecondition, runtimev1.ReasonCode_CAPABILITY_CATALOG_MISMATCH, grpcerr.ReasonOptions{
			ActionHint: "configure_embedding_dimensions",
			Message:    "persisted Ollama model snapshot is unavailable; refresh external models before using Cognition Memory",
		})
	}

	var requestedDimensions *int
	dimension := 0
	if intent.Defaults != nil {
		if rawDim, hasDim := intent.Defaults.GetFields()["dimensions"]; hasDim && rawDim != nil {
			dim32, ok := defaultInt32(intent.Defaults.GetFields(), "dimensions")
			if !ok || dim32 <= 0 {
				return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_CONFIG_INVALID)
			}
			v := int(dim32)
			requestedDimensions = &v
			dimension = v
		}
	}
	if dimension <= 0 && snapshot.EmbeddingLength > 0 {
		dimension = int(snapshot.EmbeddingLength)
	}
	if dimension <= 0 {
		return nil, grpcerr.WithReasonCodeOptions(codes.FailedPrecondition, runtimev1.ReasonCode_CAPABILITY_CATALOG_MISMATCH, grpcerr.ReasonOptions{
			ActionHint: "configure_embedding_dimensions",
			Message:    "embedding output dimensions are unknown for this Ollama model; configure AIConfig defaults.dimensions",
		})
	}

	resolvedModelName := strings.TrimSpace(snapshot.ModelName)
	if resolvedModelName == "" {
		resolvedModelName = modelName
	}
	resolvedOrigin := strings.TrimSpace(rec.BaseURL)
	if resolvedOrigin == "" {
		return nil, grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_CONFIG_INVALID)
	}
	capture := &externalexec.ExternalExecutionCapture{
		ExecutorID:         rec.ExecutorID,
		ExecutorGeneration: rec.Generation,
		ResolvedOrigin:     resolvedOrigin,
		AdapterKind:        rec.AdapterKind,
		Locality:           rec.Locality,
		AuthKind:           rec.AuthKind,
		TargetID:           modelName,
		CapabilityContract: aicapabilities.TextEmbed,
		DriverDialect:      rec.AdapterKind.DriverDialect(),
		Embed: &externalexec.EmbedCapture{
			ModelName:          resolvedModelName,
			ModelDigest:        digest,
			Truncate:           false,
			ExpectedDimensions: dimension,
			Dimensions:         requestedDimensions,
		},
	}
	return &externalMemoryEmbeddingSelection{
		accountID:           accountID,
		record:              rec,
		modelName:           resolvedModelName,
		modelDigest:         digest,
		dimension:           dimension,
		requestedDimensions: requestedDimensions,
		capture:             capture,
	}, nil
}

func bindExternalMemoryEmbedAssembly(
	selected *externalMemoryEmbeddingSelection,
	spec *runtimev1.TextEmbedScenarioSpec,
	configRevision uint64,
) (*externalResolvedAssembly, error) {
	if selected == nil || selected.capture == nil || spec == nil || len(spec.GetInputs()) == 0 {
		return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_INPUT_INVALID)
	}
	// External/Ollama uses native representation across memory document/query retrieval.
	switch spec.GetPurpose() {
	case runtimev1.TextEmbedPurpose_TEXT_EMBED_PURPOSE_UNSPECIFIED,
		runtimev1.TextEmbedPurpose_TEXT_EMBED_PURPOSE_RETRIEVAL_DOCUMENT,
		runtimev1.TextEmbedPurpose_TEXT_EMBED_PURPOSE_RETRIEVAL_QUERY:
	default:
		return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED)
	}
	var reqDims *int
	if selected.requestedDimensions != nil {
		v := *selected.requestedDimensions
		reqDims = &v
	}
	batchCapture := &externalexec.ExternalExecutionCapture{
		ExecutorID:         selected.capture.ExecutorID,
		ExecutorGeneration: selected.capture.ExecutorGeneration,
		ResolvedOrigin:     selected.capture.ResolvedOrigin,
		AdapterKind:        selected.capture.AdapterKind,
		Locality:           selected.capture.Locality,
		AuthKind:           selected.capture.AuthKind,
		TargetID:           selected.capture.TargetID,
		CapabilityContract: aicapabilities.TextEmbed,
		DriverDialect:      selected.capture.DriverDialect,
		CapturedAt:         time.Now().UTC(),
		Embed: &externalexec.EmbedCapture{
			ModelName:          selected.modelName,
			ModelDigest:        selected.modelDigest,
			Inputs:             append([]string(nil), spec.GetInputs()...),
			Truncate:           false,
			ExpectedDimensions: selected.dimension,
			Dimensions:         reqDims,
		},
	}
	return &externalResolvedAssembly{
		Version:          externalResolvedAssemblyVersion,
		AccountID:        selected.accountID,
		AIConfigRevision: configRevision,
		Capture:          batchCapture,
	}, nil
}

func (s *Service) runCapturedExternalEmbedJob(
	jobCtx context.Context,
	job *runtimev1.ScenarioJob,
	assembly *externalResolvedAssembly,
	validate func([]*runtimev1.EmbeddingVector, string) error,
) ([]*runtimev1.EmbeddingVector, string, error) {
	head := job.GetHead()
	jobID := job.GetJobId()
	defer s.releaseRouteCredentialCustodyForJob(jobID)
	defer s.finishScenarioJobExecution(jobID)

	fail := func(err error) ([]*runtimev1.EmbeddingVector, string, error) {
		s.finishLocalTextScenarioJobFailure(jobCtx, jobID, err)
		return nil, "", err
	}
	if s.externalExecSvc == nil || s.ExternalExecutorRegistry() == nil {
		return fail(grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_PROVIDER_UNAVAILABLE))
	}
	exec, ok := s.ExternalExecutorRegistry().TextEmbed(assembly.Capture.AdapterKind)
	if !ok {
		return fail(grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_ROUTE_UNSUPPORTED))
	}
	if err := s.queueImmediateScenarioJob(jobID); err != nil {
		return nil, "", err
	}
	endpointKey := scheduler.ExternalEndpointKey(string(assembly.Capture.Locality), assembly.Capture.ExecutorID)
	admission, _ := scheduler.ExecutionAdmissionFromContext(jobCtx)
	release, acquireResult, err := s.scheduler.AcquireForEndpoint(jobCtx, endpointKey, admission.Priority, admission.Preempt)
	if err != nil {
		return fail(schedulerAcquireError(err))
	}
	defer release()
	s.attachQueueWaitUnary(jobCtx, acquireResult)
	if err := s.startImmediateScenarioJob(jobID); err != nil {
		return nil, "", err
	}
	requestCtx, cancel, err := withTimeout(jobCtx, head.GetTimeoutMs(), defaultEmbedTimeout)
	if err != nil {
		return fail(err)
	}
	defer cancel()

	ep, err := s.openExternalJobEndpoint(jobID, assembly)
	if err != nil {
		return fail(sanitizeExternalExecError(err, externalexec.ResolvedEndpoint{}))
	}
	markImmediateCloudExecution(requestCtx)
	markImmediateCloudDispatchPossible(requestCtx)

	outcome, err := exec.ExecuteEmbed(s.externalIOContext(requestCtx, assembly.AccountID, assembly.Capture.ExecutorID, jobID), ep, assembly.Capture.Embed)
	if err != nil {
		return fail(sanitizeExternalExecError(err, ep))
	}
	if err := s.checkExternalAccess(assembly.AccountID, assembly.Capture.ExecutorID, jobID); err != nil {
		return fail(sanitizeExternalExecError(err, ep))
	}

	capturedDigest := strings.TrimSpace(assembly.Capture.Embed.ModelDigest)
	observedDigest := strings.TrimSpace(outcome.ModelDigest)
	if capturedDigest == "" || observedDigest == "" || observedDigest != capturedDigest {
		return fail(grpcerr.WithReasonCodeOptions(codes.FailedPrecondition, runtimev1.ReasonCode_AI_OUTPUT_INVALID, grpcerr.ReasonOptions{
			Message: "embedding model digest changed during execution",
		}))
	}

	vectors := make([]*runtimev1.EmbeddingVector, 0, len(outcome.Vectors))
	for _, row := range outcome.Vectors {
		vectors = append(vectors, &runtimev1.EmbeddingVector{Values: append([]float64(nil), row...)})
	}
	if err := validateEmbeddingOutput(vectors, len(assembly.Capture.Embed.Inputs), assembly.Capture.Embed.ExpectedDimensions); err != nil {
		return fail(err)
	}
	if validate != nil {
		if err := validate(vectors, observedDigest); err != nil {
			return fail(err)
		}
	}
	if err := s.completeImmediateScenarioJob(jobID, nil, outcome.Usage); err != nil {
		return fail(err)
	}
	return vectors, observedDigest, nil
}
