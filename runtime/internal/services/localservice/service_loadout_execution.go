// @nimi-authority: rule.nimi.runtime.local-compute.r100

package localservice

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"strings"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/capabilitydriver"
	"github.com/nimiplatform/nimi/runtime/internal/engine"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
	"github.com/nimiplatform/nimi/runtime/internal/localexecution"
	"github.com/nimiplatform/nimi/runtime/internal/runtimeidentity"
	"github.com/oklog/ulid/v2"
	"google.golang.org/grpc/codes"
	"google.golang.org/protobuf/proto"
)

func (s *Service) ProjectSelectedLocalLoadout(ctx context.Context, capabilityContract string) (localexecution.LoadoutOption, bool, error) {
	if err := ctx.Err(); err != nil {
		return localexecution.LoadoutOption{}, false, err
	}
	capabilityContract = strings.TrimSpace(capabilityContract)
	if s == nil || capabilityContract == "" {
		return localexecution.LoadoutOption{}, false, loadoutError(codes.InvalidArgument, runtimev1.ReasonCode_AI_CONFIG_INVALID, "capability contract is required", nil)
	}
	s.loadoutMutationMu.Lock()
	defer s.loadoutMutationMu.Unlock()
	if err := ctx.Err(); err != nil {
		return localexecution.LoadoutOption{}, false, err
	}
	s.mu.RLock()
	selection := cloneLoadoutSelection(s.loadoutSelections[capabilityContract])
	loadout := cloneLoadout(s.loadouts[selection.GetLoadoutId()])
	s.mu.RUnlock()
	if err := ctx.Err(); err != nil {
		return localexecution.LoadoutOption{}, false, err
	}
	if selection == nil || strings.TrimSpace(selection.GetLoadoutId()) == "" {
		return localexecution.LoadoutOption{}, false, nil
	}
	if loadout == nil {
		return localexecution.LoadoutOption{
			LoadoutID: selection.GetLoadoutId(), CapabilityContract: capabilityContract,
			ValidationState: runtimev1.LoadoutValidationState_LOADOUT_VALIDATION_STATE_BLOCKED,
			Reasons:         []runtimev1.ReasonCode{runtimev1.ReasonCode_AI_LOADOUT_NOT_FOUND},
		}, true, nil
	}
	loadout, validation, err := s.deriveCurrentLoadoutProjection(ctx, loadout, nil)
	if err != nil {
		return localexecution.LoadoutOption{}, false, err
	}
	implementation, _ := proto.Clone(loadout.GetImplementation()).(*runtimev1.CapabilityImplementationIdentity)
	var profileBindings []capabilitydriver.ProfileBindingFacts
	if loadout.GetValidationState() == runtimev1.LoadoutValidationState_LOADOUT_VALIDATION_STATE_CONFIGURED {
		profileBindings = profileBindingFactsFromAxes(validation.axes)
	}
	option := localexecution.LoadoutOption{
		LoadoutRevision:                 loadout.GetRevision(),
		LoadoutID:                       loadout.GetLoadoutId(),
		DisplayName:                     loadout.GetDisplayName(),
		CapabilityContract:              loadout.GetCapabilityContract(),
		RecipeID:                        loadout.GetRecipeId(),
		PortableConfig:                  cloneStruct(loadout.GetOptions()),
		PlatformTuple:                   strings.ToLower(strings.TrimSpace(localRuntimeGOOS)) + "/" + strings.ToLower(strings.TrimSpace(localRuntimeGOARCH)),
		Bindings:                        profileBindings,
		Implementation:                  implementation,
		ImplementationSupportedFeatures: append([]string(nil), loadout.GetImplementationSupportedFeatures()...),
		ConfiguredFeatures:              append([]string(nil), loadout.GetConfiguredFeatures()...),
		TextBehaviors:                   cloneTextBehaviorCapabilityProjections(loadout.GetTextBehaviors()),
		ValidationState:                 loadout.GetValidationState(),
		Reasons:                         append([]runtimev1.ReasonCode(nil), loadout.GetReasons()...),
	}
	// Model configuration alone does not make the selected local route usable.
	// Project the same current environment contract the owner setup flow uses,
	// without entering admission or hashing model payloads.
	if option.ValidationState == runtimev1.LoadoutValidationState_LOADOUT_VALIDATION_STATE_CONFIGURED {
		profile, err := localexecution.ReadProjectionDeviceProfile(ctx, func(ctx context.Context) (*runtimev1.LocalDeviceProfile, error) {
			profile := collectDeviceProfile(ctx)
			return profile, ctx.Err()
		})
		if err != nil {
			return localexecution.LoadoutOption{}, false, err
		}
		if pack, consumer, supported := localEnvironmentTargetForDriver(validation.driver, localEnvironmentHostProfileFromDeviceProfile(profile)); supported {
			gate, err := s.resolveLocalEnvironmentConsumerActivationGate(ctx, localEnvironmentConsumerActivationGateRequest{ConsumerID: consumer, PackID: pack, HostProfile: profile})
			if err != nil {
				return localexecution.LoadoutOption{}, false, err
			}
			if gate.State != localEnvironmentActivationStateReady {
				option.ValidationState = runtimev1.LoadoutValidationState_LOADOUT_VALIDATION_STATE_BLOCKED
				option.Reasons = append(option.Reasons, runtimev1.ReasonCode_AI_LOCAL_CONFIGURATION_NOT_CONFIGURED)
			}
		} else if consumer != "" {
			option.ValidationState = runtimev1.LoadoutValidationState_LOADOUT_VALIDATION_STATE_BLOCKED
			option.Reasons = append(option.Reasons, runtimev1.ReasonCode_AI_LOADOUT_DRIVER_UNAVAILABLE)
		}
		if loadoutNeedsLlamaVideoCodec(validation.driver, loadout) {
			if _, ready, _ := s.readySelectedSourceForFamilyAndConsumer(localEnvironmentFamilyMediaCodec, "media-codec"); !ready {
				option.ValidationState = runtimev1.LoadoutValidationState_LOADOUT_VALIDATION_STATE_BLOCKED
				option.Reasons = append(option.Reasons, runtimev1.ReasonCode_AI_LOCAL_CONFIGURATION_NOT_CONFIGURED)
			}
		}
	}
	if capabilityContract == "text.generate" && loadout.GetValidationState() == runtimev1.LoadoutValidationState_LOADOUT_VALIDATION_STATE_CONFIGURED {
		identity := &localexecution.TextBehaviorIdentity{
			Match: capabilitydriver.TextBehaviorAdapterMatchFacts{
				RecipeID: loadout.GetRecipeId(), RecipeRevision: loadout.GetRecipeRevision(),
				DriverDialect: implementation.GetDriverDialect(),
			},
			PortableConfig: cloneStruct(loadout.GetOptions()),
		}
		for _, axis := range validation.axes {
			if axis.requirement.GetRequirementId() == capabilitydriver.MainGGUFRequirementID {
				identity.Match.ModelAssetID = axis.slot.GetModelAssetId()
				identity.Match.VerifiedContentID = axis.slot.GetExpectedContentId()
				identity.Match.EntrySHA256 = axis.entrySHA256
				if driver, ok := validation.driver.(capabilitydriver.TextInvocationDriver); ok {
					capacity, err := driver.TextContextWindow(identity.PortableConfig, axis.contextWindow)
					if err != nil {
						option.ValidationState = runtimev1.LoadoutValidationState_LOADOUT_VALIDATION_STATE_BLOCKED
						option.Reasons = appendReasonCode(option.Reasons, runtimev1.ReasonCode_AI_CONFIG_INVALID)
					} else {
						option.ContextWindowTokens = capacity
					}
				}
				identity.Match.TemplateIdentity = axis.templateIdentity
				identity.Match.Architecture = axis.architecture
				identity.Match.TokenizerFacts = capabilitydriver.CloneLlamaTokenizerFacts(axis.tokenizerFacts)
				break
			}
		}
		option.TextBehaviorIdentity = identity
	}
	if err := ctx.Err(); err != nil {
		return localexecution.LoadoutOption{}, false, err
	}
	return option, true, nil
}

func (s *Service) collectAdmissionDeviceProfile(ctx context.Context) *runtimev1.LocalDeviceProfile {
	if ctx == nil {
		ctx = context.Background()
	}
	if s != nil {
		s.mu.RLock()
		collector := s.admissionDeviceProfile
		s.mu.RUnlock()
		if collector != nil {
			return collector(ctx)
		}
	}
	return collectDeviceProfile(ctx)
}

// ResolveSelectedLocalExecution atomically captures the current machine
// selection and resolves every ModelAsset axis to immutable absolute paths and
// content identities. Callers retain this ResolvedAssembly and never reread
// AIConfig, Loadout, inventory, catalog, machine selection, or process state.
func (s *Service) ResolveSelectedLocalExecution(capabilityContract string) (*localexecution.SelectedLocalExecution, error) {
	capabilityContract = strings.TrimSpace(capabilityContract)
	if s == nil || capabilityContract == "" {
		return nil, loadoutError(codes.InvalidArgument, runtimev1.ReasonCode_AI_CONFIG_INVALID, "capability contract is required", nil)
	}
	profile := s.collectAdmissionDeviceProfile(context.Background())
	s.loadoutMutationMu.Lock()
	defer s.loadoutMutationMu.Unlock()
	s.modelAssetMutationMu.Lock()
	defer s.modelAssetMutationMu.Unlock()
	s.mu.RLock()
	selection := cloneLoadoutSelection(s.loadoutSelections[capabilityContract])
	s.mu.RUnlock()
	if selection == nil || strings.TrimSpace(selection.GetLoadoutId()) == "" {
		return nil, loadoutError(codes.FailedPrecondition, runtimev1.ReasonCode_AI_LOCAL_SELECTION_NOT_FOUND, "no Loadout is selected for the capability contract", map[string]string{"capability_contract": capabilityContract})
	}
	return s.resolveLocalExecutionLockedWithProfile(context.Background(), admissionPass{}, capabilityContract, selection.GetLoadoutId(), profile)
}

// ResolveLocalExecution resolves an exact Loadout identity already captured by
// a Runtime-private caller. AIConfig admission uses ResolveSelectedLocalExecution.
func (s *Service) ResolveLocalExecution(capabilityContract string, loadoutRef string) (*localexecution.SelectedLocalExecution, error) {
	capabilityContract = strings.TrimSpace(capabilityContract)
	loadoutRef = strings.TrimSpace(loadoutRef)
	if s == nil || capabilityContract == "" || loadoutRef == "" {
		return nil, loadoutError(codes.InvalidArgument, runtimev1.ReasonCode_AI_CONFIG_INVALID, "capability contract and loadout_ref are required", nil)
	}
	profile := s.collectAdmissionDeviceProfile(context.Background())
	s.loadoutMutationMu.Lock()
	defer s.loadoutMutationMu.Unlock()
	s.modelAssetMutationMu.Lock()
	defer s.modelAssetMutationMu.Unlock()
	return s.resolveLocalExecutionLockedWithProfile(context.Background(), admissionPass{}, capabilityContract, loadoutRef, profile)
}

func (s *Service) resolveLocalExecutionLocked(ctx context.Context, pass admissionPass, capabilityContract string, loadoutRef string) (*localexecution.SelectedLocalExecution, error) {
	return s.resolveLocalExecutionLockedWithProfile(ctx, pass, capabilityContract, loadoutRef, nil)
}

func (s *Service) resolveLocalExecutionLockedWithProfile(ctx context.Context, pass admissionPass, capabilityContract string, loadoutRef string, profile *runtimev1.LocalDeviceProfile) (*localexecution.SelectedLocalExecution, error) {
	s.mu.RLock()
	loadout := cloneLoadout(s.loadouts[loadoutRef])
	s.mu.RUnlock()
	if loadout == nil {
		return nil, loadoutError(codes.NotFound, runtimev1.ReasonCode_AI_LOADOUT_NOT_FOUND, "referenced Loadout was not found", map[string]string{"loadout_ref": loadoutRef})
	}
	if loadout.GetCapabilityContract() != capabilityContract {
		return nil, loadoutError(codes.FailedPrecondition, runtimev1.ReasonCode_AI_LOCAL_CAPABILITY_MISMATCH, "referenced Loadout capability is mismatched", map[string]string{"loadout_ref": loadoutRef})
	}
	driver, requirements, err := s.projectStoredLoadout(loadout)
	if err != nil {
		return nil, err
	}
	validation, validationErr := s.validateLoadoutForJobAdmission(ctx, pass, loadout, driver, requirements)
	// A caller that ended during verification is not byte drift.
	if err := ctx.Err(); err != nil {
		return nil, admissionContextError(err)
	}
	if validationErr != nil {
		return nil, validationErr
	}
	if validation.state != runtimev1.LoadoutValidationState_LOADOUT_VALIDATION_STATE_CONFIGURED {
		for _, reason := range validation.reasons {
			if reason == runtimev1.ReasonCode_AI_LOADOUT_MODEL_ASSET_CONTENT_MISMATCH {
				return nil, loadoutError(codes.FailedPrecondition, reason, "Local Job admission rejected byte drift or content identity drift against the captured binding", map[string]string{"loadout_id": loadout.GetLoadoutId()})
			}
		}
		return nil, loadoutValidationError(validation, loadout.GetLoadoutId())
	}

	resolvedBySlot := make(map[string]resolvedLoadoutAxis, len(validation.axes))
	for _, axis := range validation.axes {
		resolvedBySlot[axis.requirement.GetRequirementId()] = axis
	}
	exact := make([]localexecution.ExactBinding, 0, len(requirements))
	var contextWindow uint64
	var embeddingDimension int
	var executionTarget *runtimeidentity.Target
	for _, requirement := range requirements {
		axis, ok := resolvedBySlot[requirement.GetRequirementId()]
		if !ok {
			if requirement.GetPresence() == runtimev1.LocalCapabilityRequirementPresence_LOCAL_CAPABILITY_REQUIREMENT_PRESENCE_OPTIONAL_CONDITIONAL {
				continue
			}
			return nil, loadoutError(codes.FailedPrecondition, runtimev1.ReasonCode_AI_LOADOUT_NOT_CONFIGURED, "Loadout ResolvedAssembly is incomplete", nil)
		}
		exact = append(exact, localexecution.ExactBinding{
			RequirementID: requirement.GetRequirementId(), RequirementRole: requirement.GetRole(),
			OccurrenceOrdinal: requirement.GetOccurrenceOrdinal(), DisplayLabel: requirement.GetDisplayLabel(),
			ModelAssetID: axis.slot.GetModelAssetId(),
			AbsolutePath: axis.absolutePath, BundleDir: axis.bundleDir, DeclaredFiles: append([]string(nil), axis.declaredFiles...),
			VerifiedContentID: axis.slot.GetExpectedContentId(), EntrySHA256: axis.entrySHA256,
			TemplateIdentity: axis.templateIdentity, Architecture: axis.architecture, TokenizerFacts: capabilitydriver.CloneLlamaTokenizerFacts(axis.tokenizerFacts),
			EmbeddingInputProtocol: axis.embeddingInputProtocol,
		})
		if requirement.GetRole() == capabilitydriver.LocalCapabilityRequirementRoleMain && axis.contextWindow > 0 {
			contextWindow = axis.contextWindow
		}
		if requirement.GetRole() == capabilitydriver.LocalCapabilityRequirementRoleMain {
			embeddingDimension = axis.embeddingDimension
			executionTarget = &runtimeidentity.Target{Local: &runtimeidentity.LocalTarget{
				ReadinessRef: "model-asset://" + axis.slot.GetModelAssetId(),
			}}
		}
	}
	if executionTarget == nil || !executionTarget.Valid() {
		return nil, loadoutError(codes.FailedPrecondition, runtimev1.ReasonCode_AI_LOADOUT_NOT_CONFIGURED, "Loadout has no canonical main ModelAsset execution target", nil)
	}
	identity, _ := proto.Clone(loadout.GetImplementation()).(*runtimev1.CapabilityImplementationIdentity)
	dependencySources, dependencyErr := s.resolveSelectedLocalExecutionDependencySourcesWithContextAndProfile(ctx, capabilityContract, driver, identity, profile)
	if dependencyErr != nil {
		return nil, dependencyErr
	}
	if loadoutNeedsLlamaVideoCodec(driver, loadout) {
		codec, codecErr := s.captureLlamaMediaCodecSource(ctx)
		if codecErr != nil {
			return nil, codecErr
		}
		dependencySources = append(dependencySources, codec)
	}
	return &localexecution.SelectedLocalExecution{
		LoadoutRevision: loadout.GetRevision(), LoadoutID: loadout.GetLoadoutId(),
		CapabilityContract: capabilityContract, DisplayName: loadout.GetDisplayName(),
		RecipeID: loadout.GetRecipeId(), RecipeRevision: loadout.GetRecipeRevision(),
		DriverIdentity: identity, PortableConfig: cloneStruct(loadout.GetOptions()),
		EmbeddingDimension: embeddingDimension, ModelContextWindowTokens: contextWindow, Requirements: cloneLocalCapabilityRequirements(requirements),
		ExactBindings: exact, ExactDependencySources: dependencySources,
		ImplementationSupportedFeatures: append([]string(nil), loadout.GetImplementationSupportedFeatures()...),
		ConfiguredFeatures:              append([]string(nil), loadout.GetConfiguredFeatures()...),
		TextBehaviors:                   cloneTextBehaviorCapabilityProjections(loadout.GetTextBehaviors()),
		ExecutionTarget:                 executionTarget, Configured: true,
	}, nil
}

// CaptureLocalExecution admits one Local Job's inputs. Bound payloads are
// verified before the mutation locks are taken, so the atomic capture normally
// only confirms each file's identity and generation; waiting for the locks and
// every payload read end when ctx does, publishing nothing.
func (s *Service) CaptureLocalExecution(ctx context.Context, capabilityContract, loadoutRef string) (*localexecution.SelectedLocalExecution, error) {
	if ctx == nil {
		ctx = context.Background()
	}
	pass, err := s.preverifyLocalExecutionPayloads(ctx, capabilityContract, loadoutRef)
	if err != nil {
		return nil, admissionContextError(err)
	}
	defer pass.close()
	profile := s.collectAdmissionDeviceProfile(ctx)
	if err := ctx.Err(); err != nil {
		return nil, admissionContextError(err)
	}
	if err := s.loadoutMutationMu.LockContext(ctx); err != nil {
		return nil, admissionContextError(err)
	}
	defer s.loadoutMutationMu.Unlock()
	if err := s.modelAssetMutationMu.LockContext(ctx); err != nil {
		return nil, admissionContextError(err)
	}
	defer s.modelAssetMutationMu.Unlock()
	if strings.TrimSpace(loadoutRef) == "" {
		s.mu.RLock()
		loadoutRef = s.loadoutSelections[capabilityContract].GetLoadoutId()
		s.mu.RUnlock()
		if loadoutRef == "" {
			return nil, loadoutError(codes.FailedPrecondition, runtimev1.ReasonCode_AI_LOCAL_SELECTION_NOT_FOUND, "no Loadout is selected for the capability contract", nil)
		}
	}
	selected, err := s.resolveLocalExecutionLockedWithProfile(ctx, pass, capabilityContract, loadoutRef, profile)
	if err != nil {
		return nil, err
	}
	selected.ModelAssetUse, err = s.holdCapturedLocalExecutionLocked(selected)
	return selected, err
}

// preverifyLocalExecutionPayloads verifies the Loadout's bound payloads without
// the mutation locks. It is advisory: the atomic capture repeats every check on
// the records it reads and accepts a verification from the returned pass only
// for the same file identity and generation. It fails only when ctx ended, and
// then holds nothing.
func (s *Service) preverifyLocalExecutionPayloads(ctx context.Context, capabilityContract, loadoutRef string) (admissionPass, error) {
	type payload struct {
		path, generation string
	}
	var payloads []payload
	s.mu.RLock()
	if strings.TrimSpace(loadoutRef) == "" {
		loadoutRef = s.loadoutSelections[capabilityContract].GetLoadoutId()
	}
	loadout := s.loadouts[loadoutRef]
	for _, axis := range loadout.GetModelAxes() {
		asset := s.modelAssets[axis.GetModelAssetId()]
		directory := s.modelAssetDirectories[axis.GetModelAssetId()]
		if asset == nil || directory == "" || asset.GetContentId() != axis.GetExpectedContentId() {
			continue
		}
		if s.canReuseResidentMLXLocked(loadout, directory, axis.GetExpectedContentId()) {
			continue
		}
		for _, file := range asset.GetFiles() {
			if file == nil || !safeModelAssetRelativePath(file.GetRelativePath()) {
				continue
			}
			absolute := filepath.Join(directory, filepath.FromSlash(file.GetRelativePath()))
			if pathWithinBase(directory, absolute, false) {
				payloads = append(payloads, payload{path: absolute, generation: modelAssetFileVerificationGeneration(asset, file)})
			}
		}
	}
	s.mu.RUnlock()
	pass := make(admissionPass, len(payloads))
	for _, item := range payloads {
		info, err := os.Lstat(item.path)
		if err != nil || !info.Mode().IsRegular() || info.Mode()&os.ModeSymlink != 0 {
			continue
		}
		if payload, err := s.verifyAdmissionPayload(ctx, item.path, info, item.generation); err == nil {
			pass[admissionPayloadKey(item.path)] = payload
		}
		if err := ctx.Err(); err != nil {
			pass.close()
			return nil, err
		}
	}
	return pass, nil
}

// admissionContextError reports a caller that ended admission: an elapsed
// deadline stays a timeout and a cancel stays a cancel, never byte drift.
func admissionContextError(err error) error {
	if errors.Is(err, context.DeadlineExceeded) {
		return grpcerr.WrapWithReasonCode(codes.DeadlineExceeded, runtimev1.ReasonCode_AI_PROVIDER_TIMEOUT, err, grpcerr.ReasonOptions{Message: "Local Job admission exceeded the request deadline"})
	}
	return grpcerr.WrapWithReasonCode(codes.Canceled, runtimev1.ReasonCode_AI_LOCAL_EXECUTION_CANCELED, err, grpcerr.ReasonOptions{})
}

func (s *Service) HoldCapturedLocalExecution(selected *localexecution.SelectedLocalExecution) (*localexecution.ModelAssetUse, error) {
	s.modelAssetMutationMu.Lock()
	defer s.modelAssetMutationMu.Unlock()
	return s.holdCapturedLocalExecutionLocked(selected)
}

func (s *Service) holdCapturedLocalExecutionLocked(selected *localexecution.SelectedLocalExecution) (*localexecution.ModelAssetUse, error) {
	if selected == nil {
		return nil, loadoutError(codes.FailedPrecondition, runtimev1.ReasonCode_AI_LOCAL_MODEL_UNAVAILABLE, "captured local execution is missing", nil)
	}
	s.mu.RLock()
	defer s.mu.RUnlock()
	for _, binding := range selected.ExactBindings {
		asset := s.modelAssets[binding.ModelAssetID]
		directory := s.modelAssetDirectories[binding.ModelAssetID]
		if asset == nil || asset.GetContentId() != binding.VerifiedContentID ||
			canonicalReportPath(directory) != canonicalReportPath(binding.BundleDir) ||
			canonicalReportPath(filepath.Join(directory, filepath.FromSlash(asset.GetEntry()))) != canonicalReportPath(binding.AbsolutePath) {
			return nil, loadoutError(codes.FailedPrecondition, runtimev1.ReasonCode_AI_LOCAL_MODEL_UNAVAILABLE, "captured ModelAsset was removed or changed before admission", nil)
		}
	}
	holder := "admission:" + strings.ToLower(ulid.Make().String())
	releases := make([]func(), 0, len(selected.ExactBindings))
	seen := make(map[string]bool)
	for _, binding := range selected.ExactBindings {
		if !seen[binding.ModelAssetID] {
			seen[binding.ModelAssetID] = true
			releases = append(releases, s.acquireModelAssetUse(binding.ModelAssetID, holder))
		}
	}
	return localexecution.NewModelAssetUse(func() {
		for _, release := range releases {
			release()
		}
	}), nil
}

func cloneTextBehaviorCapabilityProjections(values []*runtimev1.TextBehaviorCapabilityProjection) []*runtimev1.TextBehaviorCapabilityProjection {
	result := make([]*runtimev1.TextBehaviorCapabilityProjection, 0, len(values))
	for _, value := range values {
		if value != nil {
			result = append(result, proto.Clone(value).(*runtimev1.TextBehaviorCapabilityProjection))
		}
	}
	return result
}

func loadoutNeedsLlamaVideoCodec(driver capabilitydriver.Driver, loadout *runtimev1.Loadout) bool {
	if loadout.GetCapabilityContract() == capabilitydriver.VideoUpscaleContract {
		return true
	}
	if codecDriver, ok := driver.(capabilitydriver.MediaCodecRequirementDriver); ok {
		return codecDriver.RequiresVideoCodec(loadout.GetRecipeId(), loadout.GetConfiguredFeatures())
	}
	return false
}

func (s *Service) captureLlamaMediaCodecSource(ctx context.Context) (localexecution.ExactDependencySource, error) {
	return s.captureMediaCodecSource(ctx, "Prepare the unified model's managed audio and video tools in AI Capabilities")
}

func (s *Service) captureMediaCodecSource(ctx context.Context, missingMessage string) (localexecution.ExactDependencySource, error) {
	if ctx == nil {
		ctx = context.Background()
	}
	record, ready, _ := s.readySelectedSourceForFamilyAndConsumer(localEnvironmentFamilyMediaCodec, "media-codec")
	if ready {
		ffmpeg, ffprobe, err := s.ResolveMediaCodecDependency(ctx)
		if err == nil {
			verifiedArtifacts := append([]string(nil), record.VerifiedArtifacts...)
			if len(verifiedArtifacts) == 0 {
				verifiedArtifacts = []string{ffmpeg, ffprobe}
			}
			candidate := localexecution.ExactDependencySource{
				DependencyFamily:       record.DependencyFamily,
				DependencyID:           record.DependencyID,
				ConsumerScope:          "media-codec",
				SelectedSourceRecordID: record.RecordID,
				CanonicalRoot:          record.CanonicalRoot,
				Version:                record.Version,
				VerifiedArtifacts:      verifiedArtifacts,
				Hashes:                 cloneStringMap(record.Hashes),
			}
			if _, _, validateErr := capabilitydriver.CaptureMediaCodecInvocationPlan([]capabilitydriver.InvocationExactDependencySource{{
				DependencyFamily:       candidate.DependencyFamily,
				DependencyID:           candidate.DependencyID,
				ConsumerScope:          candidate.ConsumerScope,
				SelectedSourceRecordID: candidate.SelectedSourceRecordID,
				CanonicalRoot:          candidate.CanonicalRoot,
				Version:                candidate.Version,
				VerifiedArtifacts:      candidate.VerifiedArtifacts,
				Hashes:                 candidate.Hashes,
			}}); validateErr == nil {
				return candidate, nil
			}
		}
	}
	return localexecution.ExactDependencySource{}, loadoutError(codes.FailedPrecondition, runtimev1.ReasonCode_AI_MEDIA_CODEC_UNAVAILABLE, missingMessage, nil)
}

func (s *Service) resolveSelectedLocalExecutionDependencySources(capabilityContract string, driver capabilitydriver.Driver, identity *runtimev1.CapabilityImplementationIdentity) ([]localexecution.ExactDependencySource, error) {
	return s.resolveSelectedLocalExecutionDependencySourcesWithContextAndProfile(context.Background(), capabilityContract, driver, identity, nil)
}

func (s *Service) resolveSelectedLocalExecutionDependencySourcesWithProfile(capabilityContract string, driver capabilitydriver.Driver, identity *runtimev1.CapabilityImplementationIdentity, profile *runtimev1.LocalDeviceProfile) ([]localexecution.ExactDependencySource, error) {
	return s.resolveSelectedLocalExecutionDependencySourcesWithContextAndProfile(context.Background(), capabilityContract, driver, identity, profile)
}

func (s *Service) resolveSelectedLocalExecutionDependencySourcesWithContextAndProfile(ctx context.Context, capabilityContract string, driver capabilitydriver.Driver, identity *runtimev1.CapabilityImplementationIdentity, profile *runtimev1.LocalDeviceProfile) ([]localexecution.ExactDependencySource, error) {
	if ctx == nil {
		ctx = context.Background()
	}
	consumer := ""
	type requiredDependency struct {
		family, dependencyID, version string
	}
	var required []requiredDependency
	requireMediaCodec := false
	// One live device profile serves every dependency lookup of this admission.
	// Callers on the dual-lock admission path collect it outside the mutation
	// locks so slow host probing never stalls Loadout or ModelAsset writers.
	if profile == nil {
		profile = s.collectAdmissionDeviceProfile(ctx)
	}
	host := localEnvironmentHostProfileFromDeviceProfile(profile)
	switch typed := driver.(type) {
	case capabilitydriver.Qwen3ASRDriver, capabilitydriver.Qwen3ASRTransformersDriver, capabilitydriver.Qwen3ASRAlignedDriver:
		consumer := "speech.qwen3-asr-transformers.python"
		driverPath := engine.SpeechQwen3ASRTransformersDriverPath
		if _, native := typed.(capabilitydriver.Qwen3ASRDriver); native {
			consumer, driverPath = "speech.qwen3-asr.python", engine.SpeechQwen3ASRDriverPath
		}
		record, _, ok, detail := s.selectedPythonPackageSetSourceForConsumerOnHost(consumer, driverPath, profile)
		if !ok {
			return nil, loadoutError(codes.FailedPrecondition, runtimev1.ReasonCode_AI_LOCAL_CONFIGURATION_NOT_CONFIGURED, "Qwen ASR environment is not ready; prepare the selected setup in AI Capabilities", map[string]string{"detail": detail})
		}
		return []localexecution.ExactDependencySource{{DependencyFamily: record.DependencyFamily, DependencyID: record.DependencyID, ConsumerScope: consumer, SelectedSourceRecordID: record.RecordID, CanonicalRoot: record.CanonicalRoot, Version: record.Version, VerifiedArtifacts: append([]string(nil), record.VerifiedArtifacts...), Hashes: cloneStringMap(record.Hashes)}}, nil
	case capabilitydriver.FasterWhisperSherpaDriver:
		whisperRecord, _, ok, detail := s.selectedPythonPackageSetSourceForConsumerAndPlaneOnHost("speech.faster-whisper.python", "cpu", engine.SpeechFasterWhisperDriverPath, profile)
		if !ok {
			return nil, loadoutError(codes.FailedPrecondition, runtimev1.ReasonCode_AI_LOCAL_CONFIGURATION_NOT_CONFIGURED, "Faster Whisper CPU recognition environment is not ready", map[string]string{"detail": detail})
		}
		sherpaSource, sherpaErr := s.captureVerifiedNativeSherpaONNXSource(sherpaWhisperDiarizationCPUConsumerID, host)
		if sherpaErr != nil {
			return nil, sherpaErr
		}
		whisperSource := localexecution.ExactDependencySource{
			DependencyFamily:       whisperRecord.DependencyFamily,
			DependencyID:           whisperRecord.DependencyID,
			ConsumerScope:          "speech.faster-whisper.python",
			SelectedSourceRecordID: whisperRecord.RecordID,
			CanonicalRoot:          whisperRecord.CanonicalRoot,
			Version:                whisperRecord.Version,
			VerifiedArtifacts:      append([]string(nil), whisperRecord.VerifiedArtifacts...),
			Hashes:                 cloneStringMap(whisperRecord.Hashes),
		}
		return []localexecution.ExactDependencySource{whisperSource, sherpaSource}, nil
	case capabilitydriver.SherpaSpeakerEmbedDriver:
		sherpaSource, sherpaErr := s.captureVerifiedNativeSherpaONNXSource(sherpaSpeakerEmbedCPUConsumerID, host)
		if sherpaErr != nil {
			return nil, sherpaErr
		}
		return []localexecution.ExactDependencySource{sherpaSource}, nil
	case capabilitydriver.SpleeterDriver:
		record, _, ok, detail := s.selectedPythonPackageSetSourceForConsumerOnHost(engine.SpleeterConsumerID, func(root string) string { return filepath.Join(root, "spleeter_driver.py") }, profile)
		if !ok {
			return nil, loadoutError(codes.FailedPrecondition, runtimev1.ReasonCode_AI_LOCAL_CONFIGURATION_NOT_CONFIGURED, "Audio separation environment is not ready", map[string]string{"detail": detail})
		}
		return []localexecution.ExactDependencySource{{DependencyFamily: record.DependencyFamily, DependencyID: record.DependencyID, ConsumerScope: engine.SpleeterConsumerID, SelectedSourceRecordID: record.RecordID, CanonicalRoot: record.CanonicalRoot, Version: record.Version, VerifiedArtifacts: append([]string(nil), record.VerifiedArtifacts...), Hashes: cloneStringMap(record.Hashes)}}, nil
	case capabilitydriver.BasicPitchDriver, capabilitydriver.ONNXImageDriver:
		_, resolvedConsumer, ok := localEnvironmentTargetForDriver(typed, host)
		if !ok {
			return nil, loadoutError(codes.FailedPrecondition, runtimev1.ReasonCode_AI_LOCAL_CONFIGURATION_NOT_CONFIGURED, "ONNX Runtime native package is unsupported on the exact host tuple", nil)
		}
		consumer = resolvedConsumer
		required = append(required, requiredDependency{family: localEnvironmentFamilyNativeONNXRuntime, dependencyID: engine.ONNXRuntimeDependencyID})
		_, requireMediaCodec = typed.(capabilitydriver.BasicPitchDriver)
	case capabilitydriver.VoxCPMDriver:
		pack, resolvedConsumer, supported := localEnvironmentTargetForDriver(typed, host)
		if !supported || pack != mlxVoxCPMPackID {
			return nil, nil
		}
		consumer = resolvedConsumer
		required = append(required, requiredDependency{family: localEnvironmentFamilyNativeMLX, dependencyID: engine.MLXDependencyID, version: engine.MLXSelectedSourceVersion})
	case capabilitydriver.DocumentDriver:
		if typed.Contract == capabilitydriver.LayoutDriver.Contract {
			_, resolvedConsumer, ok := localEnvironmentTargetForDriver(typed, host)
			if !ok {
				return nil, loadoutError(codes.FailedPrecondition, runtimev1.ReasonCode_AI_LOCAL_CONFIGURATION_NOT_CONFIGURED, "ONNX Runtime native package is unsupported on the exact host tuple", nil)
			}
			consumer = resolvedConsumer
			required = append(required, requiredDependency{family: localEnvironmentFamilyNativeONNXRuntime, dependencyID: engine.ONNXRuntimeDependencyID})
			break
		}
		record, _, ok, detail := s.selectedPythonPackageSetSourceForConsumerOnHost(engine.DocumentConsumerID, func(root string) string { return filepath.Join(root, "document_pages.py") }, profile)
		if !ok {
			return nil, loadoutError(codes.FailedPrecondition, runtimev1.ReasonCode_AI_LOCAL_CONFIGURATION_NOT_CONFIGURED, "Document analysis environment is not ready", map[string]string{"detail": detail})
		}
		return []localexecution.ExactDependencySource{{DependencyFamily: record.DependencyFamily, DependencyID: record.DependencyID, ConsumerScope: engine.DocumentConsumerID, SelectedSourceRecordID: record.RecordID, CanonicalRoot: record.CanonicalRoot, Version: record.Version, VerifiedArtifacts: append([]string(nil), record.VerifiedArtifacts...), Hashes: cloneStringMap(record.Hashes)}}, nil
	case capabilitydriver.GNMHeadDriver, capabilitydriver.GNMTrackDriver:
		consumer, script := engine.GNMHeadConsumerID, "worker.py"
		if _, tracking := typed.(capabilitydriver.GNMTrackDriver); tracking {
			consumer, script = engine.GNMTrackConsumerID, "track.py"
		}
		record, _, ok, detail := s.selectedPythonPackageSetSourceForConsumerOnHost(consumer, func(root string) string { return filepath.Join(root, script) }, profile)
		if !ok {
			return nil, loadoutError(codes.FailedPrecondition, runtimev1.ReasonCode_AI_LOCAL_CONFIGURATION_NOT_CONFIGURED, "Face processing environment is not ready", map[string]string{"detail": detail})
		}
		return []localexecution.ExactDependencySource{{DependencyFamily: record.DependencyFamily, DependencyID: record.DependencyID,
			ConsumerScope: consumer, SelectedSourceRecordID: record.RecordID, CanonicalRoot: record.CanonicalRoot, Version: record.Version,
			VerifiedArtifacts: append([]string(nil), record.VerifiedArtifacts...), Hashes: cloneStringMap(record.Hashes)}}, nil
	case capabilitydriver.SpacyDriver, capabilitydriver.SpacyTrfDriver:
		annotationConsumer := engine.TextAnnotationConsumerID
		if _, transformer := typed.(capabilitydriver.SpacyTrfDriver); transformer {
			annotationConsumer = engine.TextAnnotationTrfConsumerID
		}
		record, _, ok, detail := s.selectedPythonPackageSetSourceForConsumerOnHost(annotationConsumer, func(root string) string { return filepath.Join(root, "text_annotation_server.py") }, profile)
		if !ok {
			return nil, loadoutError(codes.FailedPrecondition, runtimev1.ReasonCode_AI_LOCAL_CONFIGURATION_NOT_CONFIGURED, "Language analysis environment is not ready", map[string]string{"detail": detail})
		}
		return []localexecution.ExactDependencySource{{DependencyFamily: record.DependencyFamily, DependencyID: record.DependencyID,
			ConsumerScope: annotationConsumer, SelectedSourceRecordID: record.RecordID, CanonicalRoot: record.CanonicalRoot, Version: record.Version,
			VerifiedArtifacts: append([]string(nil), record.VerifiedArtifacts...), Hashes: cloneStringMap(record.Hashes)}}, nil
	case capabilitydriver.InsightFaceImageDriver, capabilitydriver.InsightFaceVideoDriver, capabilitydriver.HyperSwapImageDriver, capabilitydriver.HyperSwapVideoDriver:
		record, _, ok, detail := s.selectedPythonPackageSetSourceForConsumerOnHost(engine.FaceSwapConsumerID, func(root string) string { return filepath.Join(root, "face_swap_server.py") }, profile)
		if !ok {
			return nil, loadoutError(codes.FailedPrecondition, runtimev1.ReasonCode_AI_LOCAL_CONFIGURATION_NOT_CONFIGURED, "Face replacement managed profile is not ready", map[string]string{"detail": detail})
		}
		return []localexecution.ExactDependencySource{{DependencyFamily: record.DependencyFamily, DependencyID: record.DependencyID,
			ConsumerScope: engine.FaceSwapConsumerID, SelectedSourceRecordID: record.RecordID, CanonicalRoot: record.CanonicalRoot, Version: record.Version,
			VerifiedArtifacts: append([]string(nil), record.VerifiedArtifacts...), Hashes: cloneStringMap(record.Hashes)}}, nil
	case capabilitydriver.LocateAnythingDriver, capabilitydriver.GroundingDinoDriver:
		visionConsumer := engine.VisionLocateConsumerID
		if _, groundingDino := typed.(capabilitydriver.GroundingDinoDriver); groundingDino {
			visionConsumer = engine.GroundingDinoConsumerID
		}
		record, _, ok, detail := s.selectedPythonPackageSetSourceForConsumerOnHost(visionConsumer, func(root string) string { return filepath.Join(root, "vision_server.py") }, profile)
		if !ok {
			return nil, loadoutError(codes.FailedPrecondition, runtimev1.ReasonCode_AI_LOCAL_CONFIGURATION_NOT_CONFIGURED, "Locate managed profile is not ready", map[string]string{"detail": detail})
		}
		return []localexecution.ExactDependencySource{{
			DependencyFamily: record.DependencyFamily, DependencyID: record.DependencyID,
			ConsumerScope: visionConsumer, SelectedSourceRecordID: record.RecordID,
			CanonicalRoot: record.CanonicalRoot, Version: record.Version,
			VerifiedArtifacts: append([]string(nil), record.VerifiedArtifacts...), Hashes: cloneStringMap(record.Hashes),
		}}, nil
	case capabilitydriver.LayaDriver:
		return s.localDecisionDependencySources(profile)
	case capabilitydriver.LlamaTextDriver, capabilitydriver.LlamaEmbedDriver, capabilitydriver.LlamaRerankDriver:
		_, resolvedConsumer, ok := localEnvironmentTargetForDriver(typed, host)
		if !ok {
			return nil, loadoutError(codes.FailedPrecondition, runtimev1.ReasonCode_AI_LOCAL_CONFIGURATION_NOT_CONFIGURED, "llama Runtime package is unsupported on the exact host tuple", nil)
		}
		consumer = resolvedConsumer
		s.mu.RLock()
		version := strings.TrimSpace(s.llamaEngineVersion)
		s.mu.RUnlock()
		required = append(required, requiredDependency{family: localEnvironmentFamilyNativeLlama, dependencyID: "llama.cpp.package", version: version})
		if consumer == "llama.cpp.cuda" {
			required = append(required, requiredDependency{family: localEnvironmentFamilyCUDA, dependencyID: cudaUserSpaceRuntimeDependencyID})
		}
	case capabilitydriver.VeVo2AudioCppDriver:
		_, resolvedConsumer, ok := localEnvironmentTargetForDriver(typed, host)
		if !ok {
			return nil, loadoutError(codes.FailedPrecondition, runtimev1.ReasonCode_AI_LOCAL_CONFIGURATION_NOT_CONFIGURED, "VeVo2 native package is unsupported on this host", nil)
		}
		consumer = resolvedConsumer
		required = append(required, requiredDependency{family: localEnvironmentFamilyNativeAudioCPP, dependencyID: "audio.cpp.package"})
		if consumer == audioCppCUDAConsumerID {
			required = append(required, requiredDependency{family: localEnvironmentFamilyCUDA, dependencyID: cuda13UserSpaceRuntimeDependencyID})
		}
	case capabilitydriver.StableDiffusionImageDriver, capabilitydriver.StableDiffusionVideoDriver, capabilitydriver.Wan22VideoDriver, capabilitydriver.UpscaleDriver:
		_, resolvedConsumer, ok := localEnvironmentTargetForDriver(typed, host)
		if !ok {
			return nil, loadoutError(codes.FailedPrecondition, runtimev1.ReasonCode_AI_LOCAL_CONFIGURATION_NOT_CONFIGURED, "stable-diffusion.cpp Runtime package is unsupported on the exact host tuple", nil)
		}
		consumer = resolvedConsumer
		required = append(required, requiredDependency{family: localEnvironmentFamilyNativeSDCPP, dependencyID: "stable-diffusion.cpp.package"})
		if consumer == stableDiffusionCUDAConsumerID {
			required = append(required, requiredDependency{family: localEnvironmentFamilyCUDA, dependencyID: cudaUserSpaceRuntimeDependencyID})
		}
	default:
		platformTuple := localEnvironmentPlatformTuple(host)
		usesCUDA := audioCppPlatformUsesCUDA(platformTuple)
		musicConsumer := audioCppCUDAConsumerID
		if !usesCUDA {
			musicConsumer = audioCppMetalConsumerID
		}
		switch {
		case strings.TrimSpace(capabilityContract) == capabilitydriver.MiniMaxMusic3CapabilityContract && (identity.GetDriverId() == capabilitydriver.MiniMaxMusic3DriverID || identity.GetDriverId() == capabilitydriver.YuE2DriverID):
			consumer = musicConsumer
		case strings.TrimSpace(capabilityContract) == capabilitydriver.MusicTranscribeCapabilityContract && identity.GetDriverId() == capabilitydriver.SheetSage2DriverID:
			consumer = musicConsumer
		case strings.TrimSpace(capabilityContract) == capabilitydriver.VoiceConvertCapabilityContract && identity.GetDriverId() == capabilitydriver.SeedVCDriverID:
			if !usesCUDA {
				return nil, loadoutError(codes.FailedPrecondition, runtimev1.ReasonCode_AI_LOCAL_CONFIGURATION_NOT_CONFIGURED, "Seed-VC audio.cpp voice conversion is unsupported on non-CUDA platforms", nil)
			}
			consumer = audioCppCUDAConsumerID
		case strings.TrimSpace(capabilityContract) == capabilitydriver.AudioSeparateContract && identity.GetDriverId() == capabilitydriver.HTDemucsDriverID:
			consumer = musicConsumer
		case strings.TrimSpace(capabilityContract) == capabilitydriver.AudioSynthesizeContract && identity.GetDriverId() == capabilitydriver.Qwen3TTSAudioCppDriverID:
			consumer = audioCppQwen3TTSCUDAConsumerID
		default:
			var ok bool
			consumer, ok = capabilitydriver.AudioCppSpeechConsumerID(strings.TrimSpace(capabilityContract), capabilitydriver.IdentityFromProto(identity))
			if !ok {
				return nil, nil
			}
		}
		required = []requiredDependency{
			{family: localEnvironmentFamilyNativeAudioCPP, dependencyID: "audio.cpp.package"},
		}
		if usesCUDA {
			required = append(required, requiredDependency{family: localEnvironmentFamilyCUDA, dependencyID: cuda13UserSpaceRuntimeDependencyID})
		}
		if consumer == audioCppInflectTTSConsumerID && strings.EqualFold(host.OS, "windows") && strings.EqualFold(host.Arch, "amd64") {
			required = append(required, requiredDependency{family: localEnvironmentFamilyESpeakNG, dependencyID: engine.ESpeakNGDependencyID})
		}
	}
	result := make([]localexecution.ExactDependencySource, 0, len(required))
	for _, item := range required {
		record, ok, detail := s.readySelectedSourceForFamilyAndConsumer(item.family, consumer)
		if !ok || strings.TrimSpace(record.DependencyID) != item.dependencyID || item.version != "" && strings.TrimSpace(record.Version) != item.version {
			return nil, loadoutError(codes.FailedPrecondition, runtimev1.ReasonCode_AI_LOCAL_CONFIGURATION_NOT_CONFIGURED, "Runtime dependency selected-source is not ready for the exact Loadout and host tuple", map[string]string{"dependency_family": item.family, "dependency_id": item.dependencyID, "detail": detail})
		}
		if item.family == localEnvironmentFamilyNativeAudioCPP {
			expectedVersion := engine.AudioCppSelectedSourceVersion
			mgr := s.engineManagerOrNil()
			recordRoot := filepath.Clean(strings.TrimSpace(record.CanonicalRoot))
			expectedBinaryPath := filepath.Join(recordRoot, engine.AudioCppCLIExecutableForPlatform(host.OS+"/"+host.Arch))
			artifactMatches := false
			for _, artifact := range normalizeStringSlice(record.VerifiedArtifacts) {
				candidate := localEnvironmentSelectedSourceArtifactLocalPath(recordRoot, true, artifact)
				if candidate != "" && productControlPathsEqual(filepath.Clean(candidate), expectedBinaryPath) {
					artifactMatches = true
					break
				}
			}
			if mgr == nil || !filepath.IsAbs(recordRoot) || strings.TrimSpace(record.Version) != expectedVersion || !artifactMatches {
				return nil, loadoutError(codes.FailedPrecondition, runtimev1.ReasonCode_AI_LOCAL_CONFIGURATION_NOT_CONFIGURED, "Runtime native audio dependency requires fresh owner verification", map[string]string{"dependency_family": item.family, "dependency_id": item.dependencyID, "detail": "native audio package owner or exact version is unavailable"})
			}
			if err := mgr.VerifyEngineBinaryDependency("audio-cpp", engine.AudioCppPackageVersion, expectedBinaryPath); err != nil {
				return nil, loadoutError(codes.FailedPrecondition, runtimev1.ReasonCode_AI_LOCAL_CONFIGURATION_NOT_CONFIGURED, "Runtime native audio dependency failed fresh owner verification", map[string]string{"dependency_family": item.family, "dependency_id": item.dependencyID, "detail": err.Error()})
			}
		}
		if record.SourceKind == localEnvironmentSourceBundled && (item.family == localEnvironmentFamilyNativeMLX || item.family == localEnvironmentFamilyNativeONNXRuntime) {
			if err := validateBundledInferenceReceipt(record); err != nil {
				return nil, loadoutError(codes.FailedPrecondition, runtimev1.ReasonCode_AI_LOCAL_CONFIGURATION_NOT_CONFIGURED, err.Error(), nil)
			}
		} else if item.family == localEnvironmentFamilyNativeMLX {
			return nil, loadoutError(codes.FailedPrecondition, runtimev1.ReasonCode_AI_LOCAL_CONFIGURATION_NOT_CONFIGURED, "Prepare the Runtime-supplied MLX package", nil)
		} else if item.family == localEnvironmentFamilyNativeONNXRuntime {
			expectedVersion := engine.ONNXRuntimeSelectedSourceVersion
			mgr := s.engineManagerOrNil()
			recordRoot := filepath.Clean(strings.TrimSpace(record.CanonicalRoot))
			expectedLibraryPath := filepath.Join(recordRoot, engine.ONNXRuntimeLibraryForPlatform(host.OS+"/"+host.Arch))
			artifactMatches := false
			for _, artifact := range normalizeStringSlice(record.VerifiedArtifacts) {
				candidate := localEnvironmentSelectedSourceArtifactLocalPath(recordRoot, true, artifact)
				if candidate != "" && productControlPathsEqual(filepath.Clean(candidate), expectedLibraryPath) {
					artifactMatches = true
					break
				}
			}
			if mgr == nil || !filepath.IsAbs(recordRoot) || strings.TrimSpace(record.Version) != expectedVersion || !artifactMatches {
				return nil, loadoutError(codes.FailedPrecondition, runtimev1.ReasonCode_AI_LOCAL_CONFIGURATION_NOT_CONFIGURED, "Runtime ONNX Runtime dependency requires fresh owner verification", map[string]string{"dependency_family": item.family, "dependency_id": item.dependencyID, "detail": "native ONNX Runtime package owner or exact version is unavailable"})
			}
			if err := mgr.VerifyEngineBinaryDependency("onnxruntime", engine.ONNXRuntimePackageVersion, expectedLibraryPath); err != nil {
				return nil, loadoutError(codes.FailedPrecondition, runtimev1.ReasonCode_AI_LOCAL_CONFIGURATION_NOT_CONFIGURED, "Runtime ONNX Runtime dependency failed fresh owner verification", map[string]string{"dependency_family": item.family, "dependency_id": item.dependencyID, "detail": err.Error()})
			}
		}
		hashes := make(map[string]string, len(record.Hashes))
		for key, value := range record.Hashes {
			hashes[key] = value
		}
		result = append(result, localexecution.ExactDependencySource{DependencyFamily: record.DependencyFamily, DependencyID: record.DependencyID, ConsumerScope: consumer, SelectedSourceRecordID: record.RecordID, CanonicalRoot: record.CanonicalRoot, Version: record.Version, VerifiedArtifacts: append([]string(nil), record.VerifiedArtifacts...), Hashes: hashes})
	}
	if requireMediaCodec {
		codec, codecErr := s.captureMediaCodecSource(ctx, "Prepare the managed audio and video tools in AI Capabilities for music note estimation")
		if codecErr != nil {
			return nil, codecErr
		}
		result = append(result, codec)
	}
	return result, nil
}
