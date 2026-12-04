package localservice

import (
	"context"
	"encoding/binary"
	"encoding/json"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"slices"
	"strings"
	"testing"
	"time"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	catalog "github.com/nimiplatform/nimi/runtime/internal/aicatalog"
	"github.com/nimiplatform/nimi/runtime/internal/authn"
	"github.com/nimiplatform/nimi/runtime/internal/capabilitydriver"
	"github.com/nimiplatform/nimi/runtime/internal/engine"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"
	"google.golang.org/protobuf/proto"
	"google.golang.org/protobuf/types/known/structpb"
)

func selectedLoadoutRefForTest(t *testing.T, svc *Service, capabilityContract string) string {
	t.Helper()
	svc.mu.RLock()
	selection := cloneLoadoutSelection(svc.loadoutSelections[capabilityContract])
	svc.mu.RUnlock()
	if selection == nil || selection.GetLoadoutId() == "" {
		t.Fatalf("no test Loadout preference for %s", capabilityContract)
	}
	return selection.GetLoadoutId()
}

func TestLoadoutPrepareCommitSelectAndResolveEmbeddingModelAsset(t *testing.T) {
	setLocalRuntimePlatformForTest(t, "darwin", "arm64")
	svc, asset := loadoutEmbeddingFixture(t)
	prepared := prepareEmbeddingLoadoutForTest(t, svc, context.Background(), "", "Embedding primary", asset)
	preparedAxis := prepared.GetProposedLoadout().GetModelAxes()[0]
	if prepared.GetProposedLoadout().GetValidationState() != runtimev1.LoadoutValidationState_LOADOUT_VALIDATION_STATE_CONFIGURED ||
		!preparedAxis.GetRecipeCompatible() ||
		preparedAxis.GetPresence() != runtimev1.LocalCapabilityRequirementPresence_LOCAL_CAPABILITY_REQUIREMENT_PRESENCE_REQUIRED ||
		preparedAxis.GetResolution() != runtimev1.LocalCapabilityRequirementResolution_LOCAL_CAPABILITY_REQUIREMENT_RESOLUTION_CONFIGURED ||
		len(preparedAxis.GetConditionalFeatures()) != 0 {
		t.Fatalf("prepared Loadout = %+v", prepared.GetProposedLoadout())
	}
	if len(prepared.GetProposedLoadout().GetTextBehaviors()) != 0 {
		t.Fatalf("embedding Loadout projected text behaviors: %+v", prepared.GetProposedLoadout().GetTextBehaviors())
	}
	committed := commitLoadoutForTest(t, svc, context.Background(), prepared.GetPrepareId(), false)
	if committed.GetLoadoutId() == "" || committed.GetRecipeId() != capabilitydriver.LlamaEmbedGGUFRecipeID || len(committed.GetRecipeCustody()) != 0 {
		t.Fatalf("committed Loadout = %+v", committed)
	}
	if _, err := svc.SelectLoadout(context.Background(), &runtimev1.SelectLoadoutRequest{CapabilityContract: capabilitydriver.TextEmbedCapabilityContract, LoadoutId: committed.GetLoadoutId()}); status.Code(err) != codes.FailedPrecondition {
		t.Fatalf("SelectLoadout without confirmation = %v", err)
	}
	if _, err := svc.SelectLoadout(context.Background(), &runtimev1.SelectLoadoutRequest{CapabilityContract: capabilitydriver.TextEmbedCapabilityContract, LoadoutId: committed.GetLoadoutId(), ConfirmedMachineImpact: true}); err != nil {
		t.Fatal(err)
	}
	projected, found, err := svc.ProjectSelectedLocalLoadout(context.Background(), capabilitydriver.TextEmbedCapabilityContract)
	if err != nil || !found || projected.LoadoutID != committed.GetLoadoutId() {
		t.Fatalf("selected Loadout projection = %+v found=%v err=%v", projected, found, err)
	}
	if len(projected.TextBehaviors) != 0 {
		t.Fatalf("embedding selected projection contained text behaviors: %+v", projected.TextBehaviors)
	}
	resolved, err := svc.ResolveSelectedLocalExecution(capabilitydriver.TextEmbedCapabilityContract)
	if err != nil {
		t.Fatal(err)
	}
	if resolved.LoadoutID != committed.GetLoadoutId() || resolved.RecipeID != capabilitydriver.LlamaEmbedGGUFRecipeID || len(resolved.ExactBindings) != 1 || len(resolved.ExactDependencySources) == 0 || resolved.ExactBindings[0].ModelAssetID != asset.GetModelAssetId() || !filepath.IsAbs(resolved.ExactBindings[0].AbsolutePath) || resolved.ModelContextWindowTokens != 8192 || resolved.EmbeddingDimension != 768 || resolved.ExactBindings[0].TemplateIdentity != "" ||
		resolved.ExecutionTarget == nil || resolved.ExecutionTarget.GetLocalRuntime().GetReadinessRef() != "model-asset://"+asset.GetModelAssetId() {
		t.Fatalf("ResolvedAssembly = %+v", resolved)
	}

	preparedB := prepareEmbeddingLoadoutForTest(t, svc, context.Background(), "", "Embedding secondary", asset)
	committedB := commitLoadoutForTest(t, svc, context.Background(), preparedB.GetPrepareId(), false)
	if _, err := svc.SelectLoadout(context.Background(), &runtimev1.SelectLoadoutRequest{
		CapabilityContract:     capabilitydriver.TextEmbedCapabilityContract,
		LoadoutId:              committedB.GetLoadoutId(),
		ConfirmedMachineImpact: true,
	}); err != nil {
		t.Fatal(err)
	}
	resolvedB, err := svc.ResolveSelectedLocalExecution(capabilitydriver.TextEmbedCapabilityContract)
	if err != nil {
		t.Fatal(err)
	}
	if resolvedB.LoadoutID != committedB.GetLoadoutId() || resolved.LoadoutID != committed.GetLoadoutId() {
		t.Fatalf("machine switch rewrote capture: before=%q after=%q", resolved.LoadoutID, resolvedB.LoadoutID)
	}
}

func TestRetiredGemmaV1LoadoutRemainsRecordedButBlockedWithoutMigration(t *testing.T) {
	svc, asset := loadoutEmbeddingFixture(t)
	prepared := prepareEmbeddingLoadoutForTest(t, svc, context.Background(), "", "Retired Gemma record", asset)
	committed := commitLoadoutForTest(t, svc, context.Background(), prepared.GetPrepareId(), false)

	svc.mu.Lock()
	stored := svc.loadouts[committed.GetLoadoutId()]
	stored.CapabilityContract = capabilitydriver.LlamaCapabilityContract
	stored.RecipeId = "llama.text-generate.gemma-4-e2b-it.v1"
	stored.Implementation.ImplementationId = capabilitydriver.LlamaImplementationID
	stored.Implementation.DriverDialect = "llama.cpp/text-generate/v1"
	stored.ImplementationSupportedFeatures = nil
	stored.ConfiguredFeatures = nil
	stored.TextBehaviors = nil
	svc.mu.Unlock()

	response, err := svc.GetLoadout(context.Background(), &runtimev1.GetLoadoutRequest{LoadoutId: committed.GetLoadoutId()})
	if err != nil {
		t.Fatal(err)
	}
	blocked := response.GetLoadout()
	if blocked.GetRecipeId() != "llama.text-generate.gemma-4-e2b-it.v1" || blocked.GetImplementation().GetDriverDialect() != "llama.cpp/text-generate/v1" ||
		blocked.GetValidationState() != runtimev1.LoadoutValidationState_LOADOUT_VALIDATION_STATE_BLOCKED ||
		!slices.Equal(blocked.GetReasons(), []runtimev1.ReasonCode{runtimev1.ReasonCode_AI_LOADOUT_DRIVER_UNAVAILABLE}) {
		t.Fatalf("retired Loadout projection = %+v", blocked)
	}
	if _, err := svc.ResolveLocalExecution(capabilitydriver.LlamaCapabilityContract, committed.GetLoadoutId()); grpcReasonForTest(err) != runtimev1.ReasonCode_AI_LOADOUT_DRIVER_UNAVAILABLE {
		t.Fatalf("retired Loadout execution = %v", err)
	}
	if _, err := svc.PrepareLoadout(context.Background(), &runtimev1.PrepareLoadoutRequest{
		CapabilityContract: capabilitydriver.LlamaCapabilityContract,
		RecipeId:           "llama.text-generate.gemma-4-e2b-it.v1",
		DisplayName:        "No alias",
	}); grpcReasonForTest(err) != runtimev1.ReasonCode_AI_LOADOUT_RECIPE_NOT_FOUND {
		t.Fatalf("retired recipe PrepareLoadout = %v", err)
	}
}

func TestRetiredAudioSpeechDialectRequiresANewLoadoutForTheCurrentRecipe(t *testing.T) {
	ctx := context.Background()
	svc := newLoadoutTestService(t, t.TempDir())
	input := &runtimev1.PrepareLoadoutRequest{
		CapabilityContract: "audio.synthesize",
		RecipeId:           "qwen3-tts.audio-cpp.synthesize.v1",
		DisplayName:        "Voice setup",
	}
	prepared, err := svc.PrepareLoadout(ctx, input)
	if err != nil {
		t.Fatal(err)
	}
	committed := commitLoadoutForTest(t, svc, ctx, prepared.GetPrepareId(), false)
	svc.mu.Lock()
	stored := svc.loadouts[committed.GetLoadoutId()]
	stored.Implementation.DriverDialect = "audio.cpp/qwen3_tts/audio-synthesize/v1"
	stored.ValidationState = runtimev1.LoadoutValidationState_LOADOUT_VALIDATION_STATE_CONFIGURED
	stored.ModelAxes[0].ModelAssetId = "stored-model"
	stored.ModelAxes[0].ExpectedContentId = "sha256:" + strings.Repeat("a", 64)
	stored.ModelAxes[0].Resolution = runtimev1.LocalCapabilityRequirementResolution_LOCAL_CAPABILITY_REQUIREMENT_RESOLUTION_CONFIGURED
	stored.ModelAxes[0].RecipeCompatible = true
	svc.mu.Unlock()

	replacement := proto.Clone(input).(*runtimev1.PrepareLoadoutRequest)
	replacement.LoadoutId = committed.GetLoadoutId()
	replacement.ExpectedLoadoutRevision = committed.GetRevision()
	if _, err := svc.PrepareLoadout(ctx, replacement); grpcReasonForTest(err) != runtimev1.ReasonCode_AI_LOADOUT_DRIVER_UNAVAILABLE {
		t.Fatalf("existing V1 Loadout must not prepare a V2 replacement under the same ID: %v", err)
	}
	current, err := svc.GetLoadout(ctx, &runtimev1.GetLoadoutRequest{LoadoutId: committed.GetLoadoutId()})
	if err != nil {
		t.Fatal(err)
	}
	blocked := current.GetLoadout()
	axis := blocked.GetModelAxes()[0]
	if blocked.GetValidationState() != runtimev1.LoadoutValidationState_LOADOUT_VALIDATION_STATE_BLOCKED ||
		axis.GetRecipeCompatible() || axis.GetResolution() != runtimev1.LocalCapabilityRequirementResolution_LOCAL_CAPABILITY_REQUIREMENT_RESOLUTION_UNRESOLVED ||
		axis.GetModelAssetId() != "stored-model" {
		t.Fatalf("retired Loadout must keep its binding without projecting it as configured: %+v, axis: %+v", blocked, axis)
	}
	prepared, err = svc.PrepareLoadout(ctx, input)
	if err != nil {
		t.Fatal(err)
	}
	if next := prepared.GetProposedLoadout(); next.GetLoadoutId() == committed.GetLoadoutId() ||
		next.GetImplementation().GetDriverDialect() != "audio.cpp/qwen3_tts/audio-synthesize/v2" {
		t.Fatalf("new Loadout must use the current dialect and a new identity: %+v", next)
	}
}

func TestMusic3CatalogRecommendationMatchesDriverContentIdentity(t *testing.T) {
	svc := newLoadoutTestService(t, t.TempDir())
	recipe, ok := svc.localProviderCatalog.LoadoutRecipe(capabilitydriver.MiniMaxMusic3RecipeID)
	if !ok || len(recipe.SlotMetadata) != 1 || len(recipe.SlotMetadata[0].RecommendedContentIDs) != 1 {
		t.Fatalf("Music3 recipe recommendation = %+v", recipe)
	}
	if got := recipe.SlotMetadata[0].RecommendedContentIDs[0]; got != capabilitydriver.MiniMaxMusic3VerifiedContentID {
		t.Fatalf("Music3 recommendation content ID = %q, Driver expects %q", got, capabilitydriver.MiniMaxMusic3VerifiedContentID)
	}
}

func TestQwen3TTSAudioCppCatalogRecommendationMatchesDriverContentIdentity(t *testing.T) {
	svc := newLoadoutTestService(t, t.TempDir())
	recipe, ok := svc.localProviderCatalog.LoadoutRecipe(capabilitydriver.Qwen3TTSAudioCppRecipeID)
	if !ok || len(recipe.SlotMetadata) != 1 || len(recipe.SlotMetadata[0].RecommendedContentIDs) != 1 {
		t.Fatalf("Qwen3-TTS audio.cpp recipe recommendation = %+v", recipe)
	}
	if got := recipe.SlotMetadata[0].RecommendedContentIDs[0]; got != capabilitydriver.Qwen3TTSAudioCppVerifiedContentID {
		t.Fatalf("Qwen3-TTS audio.cpp recommendation content ID = %q, Driver expects %q", got, capabilitydriver.Qwen3TTSAudioCppVerifiedContentID)
	}
}

func TestPrepareLoadoutExplicitAbsentAxisSuppressesReceiverRecommendation(t *testing.T) {
	svc := newLoadoutTestService(t, t.TempDir())
	recipe, ok := svc.localProviderCatalog.LoadoutRecipe(capabilitydriver.LlamaGenericGGUFRecipeID)
	if !ok || len(recipe.SlotMetadata) != 2 || len(recipe.SlotMetadata[0].RecommendedContentIDs) == 0 {
		t.Fatalf("unified GGUF recipe recommendation = %+v", recipe)
	}
	recommended := &runtimev1.ModelAssetRecord{
		ModelAssetId: "receiver-recommended", ContentId: recipe.SlotMetadata[0].RecommendedContentIDs[0], ContentVerified: true,
	}
	svc.mu.Lock()
	svc.modelAssets[recommended.GetModelAssetId()] = recommended
	svc.mu.Unlock()
	prepared, err := svc.PrepareLoadout(context.Background(), &runtimev1.PrepareLoadoutRequest{
		CapabilityContract: capabilitydriver.LlamaCapabilityContract,
		RecipeId:           capabilitydriver.LlamaGenericGGUFRecipeID,
		DisplayName:        "Explicit absent Profile axis",
		ModelAxes: []*runtimev1.LoadoutModelAxisInput{{
			SlotId: capabilitydriver.MainGGUFRequirementID,
		}},
	})
	if err != nil {
		t.Fatal(err)
	}
	axes := prepared.GetProposedLoadout().GetModelAxes()
	if len(axes) != 2 || axes[0].GetModelAssetId() != "" || axes[0].GetExpectedContentId() != "" ||
		prepared.GetProposedLoadout().GetValidationState() != runtimev1.LoadoutValidationState_LOADOUT_VALIDATION_STATE_UNRESOLVED {
		t.Fatalf("explicit absent axis was replaced by receiver recommendation: %+v", prepared.GetProposedLoadout())
	}
	committed := commitLoadoutForTest(t, svc, context.Background(), prepared.GetPrepareId(), false)
	if committed.GetModelAxes()[0].GetExpectedContentId() != "" || committed.GetModelAxes()[0].GetResolution() != runtimev1.LocalCapabilityRequirementResolution_LOCAL_CAPABILITY_REQUIREMENT_RESOLUTION_UNRESOLVED {
		t.Fatalf("committed absent required axis = %+v", committed.GetModelAxes())
	}
	if _, err := svc.SelectLoadout(context.Background(), &runtimev1.SelectLoadoutRequest{
		CapabilityContract: capabilitydriver.LlamaCapabilityContract, LoadoutId: committed.GetLoadoutId(), ConfirmedMachineImpact: true,
	}); grpcReasonForTest(err) != runtimev1.ReasonCode_AI_LOADOUT_NOT_CONFIGURED {
		t.Fatalf("content-only SelectLoadout = %v", err)
	}
}

func TestStoredLoadoutSurvivesCatalogRecipeRevisionUpgradeAndRemovalWithoutExecutionCatalogReads(t *testing.T) {
	setLocalRuntimePlatformForTest(t, "darwin", "arm64")
	svc, asset := loadoutEmbeddingFixture(t)
	prepared := prepareEmbeddingLoadoutForTest(t, svc, context.Background(), "", "custody snapshot", asset)
	fakeRecipe, ok := svc.localProviderCatalog.LoadoutRecipe(capabilitydriver.LlamaEmbedGGUFRecipeID)
	if !ok {
		t.Fatal("embedding recipe fixture is unavailable")
	}
	fakeRecipe.Custody = []catalog.LocalRecipeCustody{{
		File: "loader/config.json", SHA256: "sha256:" + strings.Repeat("a", 64), Source: "test-fixture", Role: "loader-config",
	}}
	held := svc.heldLoadoutPrepares[prepared.GetPrepareId()]
	held.recipe = fakeRecipe
	svc.heldLoadoutPrepares[prepared.GetPrepareId()] = held

	committed := commitLoadoutForTest(t, svc, context.Background(), prepared.GetPrepareId(), false)
	currentRecipeRevision := committed.GetRecipeRevision()
	if got := committed.GetRecipeCustody(); len(got) != 1 || got[0].GetCustodyId() != capabilitydriver.LlamaEmbedGGUFRecipeID+"/loader/config.json" || got[0].GetExpectedContentId() != "sha256:"+strings.Repeat("a", 64) {
		t.Fatalf("committed recipe custody = %+v", got)
	}
	svc.mu.RLock()
	stored := cloneLoadout(svc.loadouts[committed.GetLoadoutId()])
	svc.mu.RUnlock()
	if !proto.Equal(stored.GetRecipeCustody()[0], committed.GetRecipeCustody()[0]) {
		t.Fatalf("stored Loadout did not retain self-contained custody: %+v", stored)
	}
	// Model a Loadout committed under the previous catalog revision. The stored
	// recipe revision is immutable input; the current catalog must not rewrite it.
	svc.mu.Lock()
	svc.loadouts[committed.GetLoadoutId()].RecipeRevision = "previous-revision"
	persistErr := svc.loadoutStore.Save(svc.loadoutRowsLocked(), svc.loadoutSelectionRowsLocked(), svc.loadoutSelectionRevisions)
	svc.mu.Unlock()
	if persistErr != nil {
		t.Fatalf("persist previous-revision Loadout: %v", persistErr)
	}
	if _, err := svc.SelectLoadout(context.Background(), &runtimev1.SelectLoadoutRequest{CapabilityContract: capabilitydriver.TextEmbedCapabilityContract, LoadoutId: committed.GetLoadoutId(), ConfirmedMachineImpact: true}); err != nil {
		t.Fatal(err)
	}
	svc.localProviderCatalog = nil
	resolved, err := svc.ResolveLocalExecution(capabilitydriver.TextEmbedCapabilityContract, selectedLoadoutRefForTest(t, svc, capabilitydriver.TextEmbedCapabilityContract))
	if err != nil {
		t.Fatal(err)
	}
	if resolved.RecipeRevision != "previous-revision" {
		t.Fatalf("catalog upgrade rewrote stored recipe revision: %q", resolved.RecipeRevision)
	}
	if got := resolved.RecipeCustody; len(got) != 1 || !proto.Equal(got[0], committed.GetRecipeCustody()[0]) {
		t.Fatalf("resolved frozen recipe custody = %+v", got)
	}

	newSvc, newAsset := loadoutEmbeddingFixture(t)
	newPrepared := prepareEmbeddingLoadoutForTest(t, newSvc, context.Background(), "", "current catalog recommendation", newAsset)
	if got := newPrepared.GetProposedLoadout().GetRecipeRevision(); got != currentRecipeRevision || got == "previous-revision" {
		t.Fatalf("new Loadout recipe revision = %q, want current %q", got, currentRecipeRevision)
	}
}

func TestVoxCPMLoadoutDirectoryAssetUsesEntryAndStructuralContract(t *testing.T) {
	setLocalRuntimePlatformForTest(t, "windows", "amd64")
	svc := newLoadoutTestService(t, t.TempDir())
	asset := importVoxCPMModelAssetForLoadoutTest(t, svc, "voxcpm2", voxcpm2SafetensorsLoadoutTestBytes())
	if asset.GetEntry() != "model.safetensors" || len(asset.GetFiles()) < 3 {
		t.Fatalf("VoxCPM directory ModelAsset = %+v", asset)
	}
	prepared := prepareVoxCPMLoadoutForTest(t, svc, "VoxCPM directory", asset)
	if prepared.GetProposedLoadout().GetValidationState() != runtimev1.LoadoutValidationState_LOADOUT_VALIDATION_STATE_CONFIGURED {
		t.Fatalf("prepared VoxCPM Loadout = %+v", prepared.GetProposedLoadout())
	}
	committed := commitLoadoutForTest(t, svc, context.Background(), prepared.GetPrepareId(), false)
	if committed.GetValidationState() != runtimev1.LoadoutValidationState_LOADOUT_VALIDATION_STATE_CONFIGURED || len(committed.GetRecipeCustody()) != 0 {
		t.Fatalf("committed VoxCPM Loadout = %+v", committed)
	}
	if _, err := svc.SelectLoadout(context.Background(), &runtimev1.SelectLoadoutRequest{CapabilityContract: capabilitydriver.AudioSynthesizeContract, LoadoutId: committed.GetLoadoutId(), ConfirmedMachineImpact: true}); err != nil {
		t.Fatal(err)
	}
	projection, err := svc.GetMachineLoadouts(context.Background(), &runtimev1.GetMachineLoadoutsRequest{})
	if err != nil {
		t.Fatal(err)
	}
	selections := projection.GetAggregate().GetSelections()
	if len(selections) != 1 || selections[0].GetCapabilityContract() != capabilitydriver.AudioSynthesizeContract || selections[0].GetEffectiveDefaults() != nil {
		t.Fatalf("VoxCPM selection defaults = %+v, want nil", selections)
	}
	resolved, err := svc.ResolveLocalExecution(capabilitydriver.AudioSynthesizeContract, selectedLoadoutRefForTest(t, svc, capabilitydriver.AudioSynthesizeContract))
	if err != nil {
		t.Fatal(err)
	}
	wantIdentity := (&capabilitydriver.Identity{
		ImplementationID: capabilitydriver.VoxCPMImplementationID,
		DriverID:         capabilitydriver.VoxCPMDriverID,
		DriverDialect:    capabilitydriver.VoxCPMDriverDialect,
	}).Proto()
	if !resolved.Configured || resolved.LoadoutID != committed.GetLoadoutId() ||
		resolved.CapabilityContract != capabilitydriver.AudioSynthesizeContract || resolved.RecipeID != capabilitydriver.VoxCPMRecipeID || resolved.RecipeRevision != "3" ||
		resolved.PortableConfig == nil || len(resolved.PortableConfig.GetFields()) != 0 ||
		!proto.Equal(resolved.DriverIdentity, wantIdentity) || len(resolved.Requirements) != 1 || len(resolved.ExactBindings) != 1 {
		t.Fatalf("resolved VoxCPM execution shape = %+v", resolved)
	}
	svc.mu.RLock()
	wantEntry := filepath.Join(svc.modelAssetDirectories[asset.GetModelAssetId()], "model.safetensors")
	svc.mu.RUnlock()
	if resolved.ExactBindings[0].ModelAssetID != asset.GetModelAssetId() || resolved.ExactBindings[0].AbsolutePath != wantEntry || !filepath.IsAbs(resolved.ExactBindings[0].AbsolutePath) ||
		resolved.ExactBindings[0].BundleDir != filepath.Dir(wantEntry) || len(resolved.ExactBindings[0].DeclaredFiles) != len(asset.GetFiles()) {
		t.Fatalf("resolved VoxCPM axis = %+v, want asset %q entry %q and %d declared files", resolved.ExactBindings, asset.GetModelAssetId(), wantEntry, len(asset.GetFiles()))
	}
	// The fixture selects the Windows standard backend. Only a Windows process
	// can invoke that selected implementation through the native planner.
	if runtime.GOOS != "windows" || runtime.GOARCH != "amd64" {
		return
	}
	binding := resolved.ExactBindings[0]
	plan, err := (capabilitydriver.VoxCPMDriver{}).PlanSpeechSynthesizeInvocation(capabilitydriver.SpeechSynthesizeInvocationInput{
		PortableConfig: resolved.PortableConfig,
		ExactBindings: []capabilitydriver.InvocationExactBinding{{
			RequirementID: binding.RequirementID, ModelAssetID: binding.ModelAssetID,
			AbsolutePath: binding.AbsolutePath, BundleDir: binding.BundleDir, DeclaredFiles: append([]string(nil), binding.DeclaredFiles...),
			VerifiedContentID: binding.VerifiedContentID, EntrySHA256: binding.EntrySHA256,
		}},
		Request: &runtimev1.SpeechSynthesizeScenarioSpec{Text: "live VoxCPM reproduction"},
	})
	if err != nil || plan == nil || plan.ModelAssetID() != asset.GetModelAssetId() {
		t.Fatalf("VoxCPM selected assembly was not executable: plan=%+v err=%v", plan, err)
	}
}

func TestVoxCPMMLXLoadoutUsesDarwinArm64PrivateContract(t *testing.T) {
	setLocalRuntimePlatformForTest(t, "darwin", "arm64")
	svc := newLoadoutTestService(t, t.TempDir())
	mlxAsset := importVoxCPMModelAssetForLoadoutTest(
		t, svc, "voxcpm2", safetensorsLoadoutTestBytes(map[string][]int64{"model.embed_tokens.weight": {32000, 2048}}),
		"audiovae.pth", "tokenization_voxcpm2.py",
	)
	prepared := prepareVoxCPMLoadoutForTest(t, svc, "VoxCPM MLX", mlxAsset)
	if prepared.GetProposedLoadout().GetValidationState() != runtimev1.LoadoutValidationState_LOADOUT_VALIDATION_STATE_CONFIGURED {
		t.Fatalf("Darwin/arm64 MLX proposal = %+v", prepared.GetProposedLoadout())
	}
	committed := commitLoadoutForTest(t, svc, context.Background(), prepared.GetPrepareId(), false)
	if committed.GetValidationState() != runtimev1.LoadoutValidationState_LOADOUT_VALIDATION_STATE_CONFIGURED {
		t.Fatalf("Darwin/arm64 MLX Loadout = %+v", committed)
	}
}

func TestVoxCPMBackendContractsRejectCrossPostureAssets(t *testing.T) {
	t.Run("standard rejects MLX", func(t *testing.T) {
		setLocalRuntimePlatformForTest(t, "windows", "amd64")
		svc := newLoadoutTestService(t, t.TempDir())
		mlxAsset := importVoxCPMModelAssetForLoadoutTest(
			t, svc, "voxcpm2", safetensorsLoadoutTestBytes(map[string][]int64{"model.embed_tokens.weight": {32000, 2048}}),
			"audiovae.pth", "tokenization_voxcpm2.py",
		)
		_, err := svc.PrepareLoadout(context.Background(), voxCPMLoadoutRequestForTest("MLX on standard", mlxAsset))
		if grpcReasonForTest(err) != runtimev1.ReasonCode_AI_LOADOUT_MODEL_CONTRACT_FAILED {
			t.Fatalf("standard accepted MLX asset: %v", err)
		}
	})
	t.Run("MLX rejects standard", func(t *testing.T) {
		setLocalRuntimePlatformForTest(t, "darwin", "arm64")
		svc := newLoadoutTestService(t, t.TempDir())
		standardAsset := importVoxCPMModelAssetForLoadoutTest(t, svc, "voxcpm2", voxcpm2SafetensorsLoadoutTestBytes())
		_, err := svc.PrepareLoadout(context.Background(), voxCPMLoadoutRequestForTest("standard on MLX", standardAsset))
		if grpcReasonForTest(err) != runtimev1.ReasonCode_AI_LOADOUT_MODEL_CONTRACT_FAILED {
			t.Fatalf("MLX accepted standard asset: %v", err)
		}
	})
}

func TestVoxCPMRecommendationsFollowPrivateHostBackend(t *testing.T) {
	for _, test := range []struct {
		name, goos, goarch, backend string
		wantVariants                int
	}{
		{name: "Windows standard", goos: "windows", goarch: "amd64", backend: capabilitydriver.VoxCPMBackendStandard, wantVariants: 1},
		{name: "Darwin MLX", goos: "darwin", goarch: "arm64", backend: capabilitydriver.VoxCPMBackendMLX, wantVariants: 1},
	} {
		t.Run(test.name, func(t *testing.T) {
			setLocalRuntimePlatformForTest(t, test.goos, test.goarch)
			svc := newLoadoutTestService(t, t.TempDir())
			recipe, ok := svc.localProviderCatalog.LoadoutRecipe(capabilitydriver.VoxCPMRecipeID)
			if !ok || len(recipe.SlotMetadata) != 1 {
				t.Fatalf("VoxCPM recipe = %+v", recipe)
			}
			_, requirements, _, err := svc.projectRecipe(
				recipe.RecipeID, recipe.CapabilityContract,
				(&capabilitydriver.Identity{ImplementationID: recipe.ImplementationID, DriverID: recipe.DriverID, DriverDialect: recipe.DriverDialect}).Proto(),
				&structpb.Struct{}, nil,
			)
			if err != nil || len(requirements) != 1 || requirements[0].GetCompatibilityConstraints().GetFields()["driver_backend"].GetStringValue() != test.backend {
				t.Fatalf("private VoxCPM projection = %+v err=%v", requirements, err)
			}
			contentIDs := svc.recommendedContentIDsForRequirement(recipe.SlotMetadata[0], requirements[0])
			if len(contentIDs) != test.wantVariants || !strings.HasPrefix(contentIDs[0], "sha256:") {
				t.Fatalf("private VoxCPM recommendations = %+v", contentIDs)
			}
		})
	}
}

func TestResolveLocalEnvironmentPlanForFreshCustomVoxCPMLoadoutUsesConsumerProfileOnly(t *testing.T) {
	setLocalRuntimePlatformForTest(t, "windows", "amd64")
	root := t.TempDir()
	svc, err := NewWithProductControlDataRoot(nil, nil, filepath.Join(root, "local-state.json"), 0, filepath.Join(root, "models"), root)
	if err != nil {
		t.Fatalf("construct Product Control-bound local service: %v", err)
	}
	t.Cleanup(svc.Close)
	svc.SetEngineManager(&mockEngineManager{})
	asset := importVoxCPMModelAssetForLoadoutTest(t, svc, "voxcpm2", voxcpm2SafetensorsLoadoutTestBytes())
	prepared := prepareVoxCPMLoadoutForTest(t, svc, "Fresh custom VoxCPM", asset)
	committed := commitLoadoutForTest(t, svc, context.Background(), prepared.GetPrepareId(), false)
	if _, err := svc.SelectLoadout(context.Background(), &runtimev1.SelectLoadoutRequest{
		CapabilityContract:     capabilitydriver.AudioSynthesizeContract,
		LoadoutId:              committed.GetLoadoutId(),
		ConfirmedMachineImpact: true,
	}); err != nil {
		t.Fatalf("select custom VoxCPM Loadout: %v", err)
	}

	response, err := svc.ResolveLocalEnvironmentPlan(context.Background(), &runtimev1.ResolveLocalEnvironmentPlanRequest{
		CapabilityContract: capabilitydriver.AudioSynthesizeContract,
		HostProfile:        localEnvironmentNvidiaProfile(),
	})
	if err != nil {
		t.Fatalf("ResolveLocalEnvironmentPlan: %v", err)
	}
	plan := response.GetPlan()
	if plan.GetState() != localEnvironmentStateNeedsConfirmation {
		t.Fatalf("fresh environment plan state = %q, want confirmable setup plan: %+v", plan.GetState(), plan)
	}
	dependenciesByFamily := make(map[string]*runtimev1.LocalEnvironmentPlanDependency)
	for _, dependency := range plan.GetDependencies() {
		if dependency.GetState() == localEnvironmentStateUnsupported {
			t.Fatalf("fresh environment plan contains unsupported dependency: %+v", dependency)
		}
		dependenciesByFamily[dependency.GetDependencyFamily()] = dependency
	}
	for _, family := range []string{
		localEnvironmentFamilyPythonUV,
		localEnvironmentFamilyPythonRuntime,
		localEnvironmentFamilyPythonVenv,
		localEnvironmentFamilyPythonPackageSet,
		localEnvironmentFamilyPythonTorchWheel,
	} {
		dependency := dependenciesByFamily[family]
		if dependency == nil || dependency.GetDependencyId() == "" || dependency.GetEnvironmentKey() == "" || dependency.GetConsumerScope() == "" {
			t.Fatalf("fresh custom plan Python line %s is incomplete: %+v", family, dependency)
		}
	}
	if len(svc.modelAssets) != 1 {
		t.Fatalf("environment planning mutated ModelAsset inventory: count=%d", len(svc.modelAssets))
	}
}

func TestLoadoutJobAdmissionReusesIdentityBoundProofAndRehashesAfterMutation(t *testing.T) {
	setLocalRuntimePlatformForTest(t, "darwin", "arm64")
	root := t.TempDir()
	svc := newLoadoutTestService(t, root)
	seedLlamaSelectedSourcesForLoadoutTest(t, svc, root, capabilitydriver.LlamaEmbedDriver{})
	source := filepath.Join(root, "job-admission-embedding")
	if err := os.MkdirAll(source, 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(source, "model.gguf"), validEmbeddingTestGGUF(), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(source, "tokenizer.json"), []byte(`{"model":"job-admission-fixture"}`), 0o600); err != nil {
		t.Fatal(err)
	}
	asset := importModelAssetForTest(t, svc, source, "Job admission embedding")
	prepared := prepareEmbeddingLoadoutForTest(t, svc, context.Background(), "", "Job admission rehash", asset)
	committed := commitLoadoutForTest(t, svc, context.Background(), prepared.GetPrepareId(), false)
	if _, err := svc.SelectLoadout(context.Background(), &runtimev1.SelectLoadoutRequest{
		CapabilityContract:     capabilitydriver.TextEmbedCapabilityContract,
		LoadoutId:              committed.GetLoadoutId(),
		ConfirmedMachineImpact: true,
	}); err != nil {
		t.Fatal(err)
	}

	hashCalls := 0
	svc.mu.Lock()
	svc.entryHashCache = make(map[string]entryHashCacheState)
	svc.admissionPayloadProofs = make(map[string]admissionPayloadProof)
	bundleDir := svc.modelAssetDirectories[asset.GetModelAssetId()]
	svc.entryFileSHA256 = func(path string) (string, error) {
		hashCalls++
		return computeFileSHA256(path)
	}
	svc.mu.Unlock()
	declaredFileCount := len(asset.GetFiles())
	if declaredFileCount == 0 {
		t.Fatal("ModelAsset fixture has no declared payloads")
	}
	entryPath := filepath.Join(bundleDir, filepath.FromSlash(asset.GetEntry()))

	firstProjection, err := svc.GetMachineLoadouts(context.Background(), &runtimev1.GetMachineLoadoutsRequest{})
	if err != nil {
		t.Fatal(err)
	}
	projected := findLoadout(firstProjection.GetAggregate().GetLoadouts(), committed.GetLoadoutId())
	if projected == nil || projected.GetValidationState() != runtimev1.LoadoutValidationState_LOADOUT_VALIDATION_STATE_CONFIGURED {
		t.Fatalf("first cached projection = %+v", projected)
	}
	if hashCalls != declaredFileCount {
		t.Fatalf("first projection hash calls = %d, want %d", hashCalls, declaredFileCount)
	}
	if _, err := svc.GetMachineLoadouts(context.Background(), &runtimev1.GetMachineLoadoutsRequest{}); err != nil {
		t.Fatal(err)
	}
	if hashCalls != declaredFileCount {
		t.Fatalf("second projection reread payloads: calls=%d", hashCalls)
	}
	if _, found, err := svc.ProjectSelectedLocalLoadout(context.Background(), capabilitydriver.TextEmbedCapabilityContract); err != nil || !found {
		t.Fatalf("AIConfig selected projection: found=%v err=%v", found, err)
	}
	if hashCalls != declaredFileCount {
		t.Fatalf("AIConfig selected projection reread warm payloads: calls=%d", hashCalls)
	}

	// First cold Job admission hashes once and caches identity-bound proofs.
	resolved, err := svc.ResolveLocalExecution(capabilitydriver.TextEmbedCapabilityContract, selectedLoadoutRefForTest(t, svc, capabilitydriver.TextEmbedCapabilityContract))
	if err != nil {
		t.Fatalf("fresh Job admission: %v", err)
	}
	if hashCalls != 2*declaredFileCount {
		t.Fatalf("first Job admission hash calls = %d, want %d", hashCalls, 2*declaredFileCount)
	}
	expectedEntrySHA := ""
	for _, file := range asset.GetFiles() {
		if file.GetRelativePath() == asset.GetEntry() {
			expectedEntrySHA = file.GetSha256()
		}
	}
	if len(resolved.ExactBindings) != 1 || resolved.ExactBindings[0].EntrySHA256 != expectedEntrySHA ||
		len(resolved.ExactBindings[0].DeclaredFiles) != declaredFileCount {
		t.Fatalf("fresh ResolvedAssembly verification = %+v", resolved.ExactBindings)
	}
	// Subsequent hot-path admissions reuse the identity-bound proofs on all platforms (0 rehashes).
	if _, err := svc.ResolveLocalExecution(capabilitydriver.TextEmbedCapabilityContract, selectedLoadoutRefForTest(t, svc, capabilitydriver.TextEmbedCapabilityContract)); err != nil {
		t.Fatalf("second Job admission: %v", err)
	}
	wantCalls := 2 * declaredFileCount
	if hashCalls != wantCalls {
		t.Fatalf("second Job admission hash calls = %d, want %d", hashCalls, wantCalls)
	}

	originalInfo, err := os.Stat(entryPath)
	if err != nil {
		t.Fatal(err)
	}
	drifted, err := os.ReadFile(entryPath)
	if err != nil {
		t.Fatal(err)
	}
	drifted[len(drifted)-1] ^= 0x01
	// A managed ModelAsset mutation invalidates every cached admission proof.
	svc.lockModelAssetMutation()
	svc.modelAssetMutationMu.Unlock()
	if err := os.WriteFile(entryPath, drifted, originalInfo.Mode().Perm()); err != nil {
		t.Fatal(err)
	}
	if err := os.Chtimes(entryPath, originalInfo.ModTime(), originalInfo.ModTime()); err != nil {
		t.Fatal(err)
	}

	cachedProjection, err := svc.GetMachineLoadouts(context.Background(), &runtimev1.GetMachineLoadoutsRequest{})
	if err != nil {
		t.Fatal(err)
	}
	projected = findLoadout(cachedProjection.GetAggregate().GetLoadouts(), committed.GetLoadoutId())
	if projected == nil || projected.GetValidationState() != runtimev1.LoadoutValidationState_LOADOUT_VALIDATION_STATE_CONFIGURED {
		t.Fatalf("projection did not retain imported identity fact after metadata rollback: %+v", projected)
	}
	if hashCalls != wantCalls {
		t.Fatalf("cached projection reread same-size, same-mtime drift: calls=%d", hashCalls)
	}
	// After managed mutation invalidation, Job admission re-verifies every file and rejects drift.
	_, err = svc.ResolveLocalExecution(capabilitydriver.TextEmbedCapabilityContract, selectedLoadoutRefForTest(t, svc, capabilitydriver.TextEmbedCapabilityContract))
	if grpcReasonForTest(err) != runtimev1.ReasonCode_AI_LOADOUT_MODEL_ASSET_CONTENT_MISMATCH || !strings.Contains(status.Convert(err).Message(), "byte drift") {
		t.Fatalf("Job admission drift rejection = reason:%s err:%v", grpcReasonForTest(err), err)
	}
	if hashCalls != wantCalls+declaredFileCount {
		t.Fatalf("drifted Job admission rehash calls = %d, want every payload reread", hashCalls-wantCalls)
	}
}

func TestLoadoutJobAdmissionRehashesModifiedPayloadEvenWithOpenWriter(t *testing.T) {
	svc, asset := loadoutEmbeddingFixture(t)
	prepared := prepareEmbeddingLoadoutForTest(t, svc, context.Background(), "", "Embedding modified payload", asset)
	committed := commitLoadoutForTest(t, svc, context.Background(), prepared.GetPrepareId(), false)
	svc.mu.RLock()
	bundleDir := svc.modelAssetDirectories[asset.GetModelAssetId()]
	svc.mu.RUnlock()
	entryPath := filepath.Join(bundleDir, filepath.FromSlash(asset.GetEntry()))
	hashCalls := 0
	svc.mu.Lock()
	svc.entryFileSHA256 = func(path string) (string, error) {
		hashCalls++
		return computeFileSHA256(path)
	}
	svc.mu.Unlock()
	// Post-import admission is already verified by import intake (0 rehashes).
	for admission := 1; admission <= 3; admission++ {
		if _, err := svc.ResolveLocalExecution(capabilitydriver.TextEmbedCapabilityContract, committed.GetLoadoutId()); err != nil {
			t.Fatalf("admission %d: %v", admission, err)
		}
	}
	if hashCalls != 0 {
		t.Fatalf("post-import hot-path admissions hashed %d times, want 0", hashCalls)
	}
	// Modifying the payload (changing mtime) forces re-verification and rejects corruption.
	original, err := os.ReadFile(entryPath)
	if err != nil {
		t.Fatal(err)
	}
	info, err := os.Stat(entryPath)
	if err != nil {
		t.Fatal(err)
	}
	drifted := append([]byte(nil), original...)
	drifted[len(drifted)-1] ^= 0x01
	if err := os.WriteFile(entryPath, drifted, info.Mode().Perm()); err != nil {
		t.Fatal(err)
	}
	nextModTime := info.ModTime().Add(2 * time.Second)
	if err := os.Chtimes(entryPath, nextModTime, nextModTime); err != nil {
		t.Fatal(err)
	}
	if _, err := svc.ResolveLocalExecution(capabilitydriver.TextEmbedCapabilityContract, committed.GetLoadoutId()); grpcReasonForTest(err) != runtimev1.ReasonCode_AI_LOADOUT_MODEL_ASSET_CONTENT_MISMATCH {
		t.Fatalf("corrupted payload admission err = %v", err)
	}
	if hashCalls != 1 {
		t.Fatalf("corrupted payload rehash calls = %d, want 1", hashCalls)
	}
}

func TestLoadoutJobAdmissionRehashesAReplacedPayload(t *testing.T) {
	svc, asset := loadoutEmbeddingFixture(t)
	prepared := prepareEmbeddingLoadoutForTest(t, svc, context.Background(), "", "Embedding replaced payload", asset)
	committed := commitLoadoutForTest(t, svc, context.Background(), prepared.GetPrepareId(), false)
	hashCalls := 0
	svc.mu.Lock()
	bundleDir := svc.modelAssetDirectories[asset.GetModelAssetId()]
	svc.entryFileSHA256 = func(path string) (string, error) {
		hashCalls++
		return computeFileSHA256(path)
	}
	svc.mu.Unlock()
	entryPath := filepath.Join(bundleDir, filepath.FromSlash(asset.GetEntry()))
	if _, err := svc.ResolveLocalExecution(capabilitydriver.TextEmbedCapabilityContract, committed.GetLoadoutId()); err != nil {
		t.Fatal(err)
	}
	verified := hashCalls
	// Replacing the file with a new inode (even with identical bytes, size, and
	// restored mtime) must trigger re-verification of the replaced entry only.
	content, err := os.ReadFile(entryPath)
	if err != nil {
		t.Fatal(err)
	}
	info, err := os.Stat(entryPath)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.Remove(entryPath); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(entryPath, content, info.Mode().Perm()); err != nil {
		t.Fatal(err)
	}
	if err := os.Chtimes(entryPath, info.ModTime(), info.ModTime()); err != nil {
		t.Fatal(err)
	}
	if _, err := svc.ResolveLocalExecution(capabilitydriver.TextEmbedCapabilityContract, committed.GetLoadoutId()); err != nil {
		t.Fatalf("replaced identical payload: %v", err)
	}
	if hashCalls != verified+1 {
		t.Fatalf("replaced payload rehash calls = %d, want 1", hashCalls-verified)
	}
}

func TestCaptureLocalExecutionEndsWithItsCaller(t *testing.T) {
	svc, asset := loadoutEmbeddingFixture(t)
	prepared := prepareEmbeddingLoadoutForTest(t, svc, context.Background(), "", "Embedding capture cancel", asset)
	committed := commitLoadoutForTest(t, svc, context.Background(), prepared.GetPrepareId(), false)

	canceled, cancel := context.WithCancel(context.Background())
	cancel()
	if selected, err := svc.CaptureLocalExecution(canceled, capabilitydriver.TextEmbedCapabilityContract, committed.GetLoadoutId()); selected != nil ||
		status.Code(err) != codes.Canceled || grpcReasonForTest(err) != runtimev1.ReasonCode_AI_LOCAL_EXECUTION_CANCELED {
		t.Fatalf("canceled capture = %+v code=%v reason=%v", selected, status.Code(err), grpcReasonForTest(err))
	}

	// A caller waiting behind a long inventory mutation gives up at its deadline.
	svc.modelAssetMutationMu.Lock()
	deadline, stop := context.WithTimeout(context.Background(), 50*time.Millisecond)
	started := time.Now()
	selected, err := svc.CaptureLocalExecution(deadline, capabilitydriver.TextEmbedCapabilityContract, committed.GetLoadoutId())
	waited := time.Since(started)
	stop()
	svc.modelAssetMutationMu.Unlock()
	if selected != nil || status.Code(err) != codes.DeadlineExceeded || grpcReasonForTest(err) != runtimev1.ReasonCode_AI_PROVIDER_TIMEOUT {
		t.Fatalf("capture past its deadline = %+v code=%v reason=%v", selected, status.Code(err), grpcReasonForTest(err))
	}
	if waited > 5*time.Second {
		t.Fatalf("capture waited %s for the mutation lock after its deadline", waited)
	}

	// A released lock admits the next capture normally.
	selected, err = svc.CaptureLocalExecution(context.Background(), capabilitydriver.TextEmbedCapabilityContract, committed.GetLoadoutId())
	if err != nil || selected == nil || selected.ModelAssetUse == nil {
		t.Fatalf("capture after release = %+v err=%v", selected, err)
	}
	selected.ModelAssetUse.Release()
}

func TestLocalJobAdmissionProbesTheHostOncePerDependencyLookup(t *testing.T) {
	originalLookPath := localRuntimeLookPath
	t.Cleanup(func() { localRuntimeLookPath = originalLookPath })
	gpuProbes := 0
	localRuntimeLookPath = func(name string) (string, error) {
		if name == "nvidia-smi" {
			gpuProbes++
		}
		return "", exec.ErrNotFound
	}
	svc := newLocalEnvironmentTestService(t)
	defer svc.Close()
	for _, driver := range []capabilitydriver.Driver{
		capabilitydriver.LayaDriver{}, capabilitydriver.SpacyDriver{},
		capabilitydriver.InsightFaceImageDriver{}, capabilitydriver.LocateAnythingDriver{}, capabilitydriver.GroundingDinoDriver{},
	} {
		gpuProbes = 0
		// The environment is not prepared here; only the host probing matters.
		_, _ = svc.resolveSelectedLocalExecutionDependencySources("", driver, nil)
		if gpuProbes != 1 {
			t.Fatalf("%T admission probed the host %d times, want one live profile", driver, gpuProbes)
		}
	}
}

func TestHyperSwapAdmissionRequiresTheManagedFaceProfile(t *testing.T) {
	svc := newLocalEnvironmentTestService(t)
	defer svc.Close()
	for _, driver := range []capabilitydriver.Driver{capabilitydriver.HyperSwapImageDriver{}, capabilitydriver.HyperSwapVideoDriver{}} {
		sources, err := svc.resolveSelectedLocalExecutionDependencySources("", driver, nil)
		if err == nil || sources != nil || grpcReasonForTest(err) != runtimev1.ReasonCode_AI_LOCAL_CONFIGURATION_NOT_CONFIGURED {
			t.Fatalf("%T admitted without the exact managed face profile: sources=%+v err=%v", driver, sources, err)
		}
	}
}

func TestSelectedLoadoutProjectionBlocksMissingEnvironmentWithValidModels(t *testing.T) {
	svc, asset := loadoutEmbeddingFixture(t)
	prepared := prepareEmbeddingLoadoutForTest(t, svc, context.Background(), "", "Environment readiness", asset)
	committed := commitLoadoutForTest(t, svc, context.Background(), prepared.GetPrepareId(), false)
	if _, err := svc.SelectLoadout(context.Background(), &runtimev1.SelectLoadoutRequest{CapabilityContract: capabilitydriver.TextEmbedCapabilityContract, LoadoutId: committed.GetLoadoutId(), ConfirmedMachineImpact: true}); err != nil {
		t.Fatal(err)
	}
	option, found, err := svc.ProjectSelectedLocalLoadout(context.Background(), capabilitydriver.TextEmbedCapabilityContract)
	if err != nil || !found || option.ValidationState != runtimev1.LoadoutValidationState_LOADOUT_VALIDATION_STATE_CONFIGURED {
		t.Fatalf("prepared environment projection: %+v %v", option, err)
	}
	svc.mu.Lock()
	svc.localEnvironmentSelectedSources = nil
	svc.mu.Unlock()
	option, found, err = svc.ProjectSelectedLocalLoadout(context.Background(), capabilitydriver.TextEmbedCapabilityContract)
	if err != nil || !found || option.ValidationState != runtimev1.LoadoutValidationState_LOADOUT_VALIDATION_STATE_BLOCKED || !slices.Contains(option.Reasons, runtimev1.ReasonCode_AI_LOCAL_CONFIGURATION_NOT_CONFIGURED) {
		t.Fatalf("missing dependency reported ready with valid models: %+v %v", option, err)
	}
}

func TestCaptureLocalExecutionVerifiesPayloadsBeforeTakingTheLocks(t *testing.T) {
	svc, asset := loadoutEmbeddingFixture(t)
	prepared := prepareEmbeddingLoadoutForTest(t, svc, context.Background(), "", "Embedding pre-verification", asset)
	committed := commitLoadoutForTest(t, svc, context.Background(), prepared.GetPrepareId(), false)
	hashed, hashedUnderLock := 0, 0
	svc.mu.Lock()
	svc.entryFileSHA256 = func(path string) (string, error) {
		hashed++
		if svc.modelAssetMutationMu.TryLock() {
			svc.modelAssetMutationMu.Unlock()
		} else {
			hashedUnderLock++
		}
		return computeFileSHA256(path)
	}
	svc.mu.Unlock()
	// Warm post-import capture reuses import-verified proofs with 0 hashes.
	selected, err := svc.CaptureLocalExecution(context.Background(), capabilitydriver.TextEmbedCapabilityContract, committed.GetLoadoutId())
	if err != nil || selected == nil {
		t.Fatalf("warm capture = %+v err=%v", selected, err)
	}
	selected.ModelAssetUse.Release()
	if hashed != 0 {
		t.Fatalf("warm post-import capture hashed %d times, want 0", hashed)
	}
	// After invalidation, cold capture hashes outside the mutation locks.
	svc.releaseAdmissionHolds()
	selected, err = svc.CaptureLocalExecution(context.Background(), capabilitydriver.TextEmbedCapabilityContract, committed.GetLoadoutId())
	if err != nil || selected == nil {
		t.Fatalf("cold capture = %+v err=%v", selected, err)
	}
	selected.ModelAssetUse.Release()
	if hashed != len(asset.GetFiles()) || hashedUnderLock != 0 {
		t.Fatalf("cold payload hashes = %d (%d under the mutation lock), want %d outside it", hashed, hashedUnderLock, len(asset.GetFiles()))
	}
}

func TestLoadoutJobAdmissionRejectsUndeclaredBundlePayload(t *testing.T) {
	svc, asset := loadoutEmbeddingFixture(t)
	prepared := prepareEmbeddingLoadoutForTest(t, svc, context.Background(), "", "Embedding undeclared payload", asset)
	committed := commitLoadoutForTest(t, svc, context.Background(), prepared.GetPrepareId(), false)
	if _, err := svc.SelectLoadout(context.Background(), &runtimev1.SelectLoadoutRequest{
		CapabilityContract:     capabilitydriver.TextEmbedCapabilityContract,
		LoadoutId:              committed.GetLoadoutId(),
		ConfirmedMachineImpact: true,
	}); err != nil {
		t.Fatal(err)
	}
	svc.mu.RLock()
	bundleDir := svc.modelAssetDirectories[asset.GetModelAssetId()]
	svc.mu.RUnlock()
	if err := os.WriteFile(filepath.Join(bundleDir, "generation_config.json"), []byte(`{"undeclared":true}`), 0o600); err != nil {
		t.Fatal(err)
	}

	_, err := svc.ResolveLocalExecution(capabilitydriver.TextEmbedCapabilityContract, selectedLoadoutRefForTest(t, svc, capabilitydriver.TextEmbedCapabilityContract))
	if grpcReasonForTest(err) != runtimev1.ReasonCode_AI_LOADOUT_MODEL_ASSET_CONTENT_MISMATCH {
		t.Fatalf("undeclared bundle payload admission = reason:%s err:%v", grpcReasonForTest(err), err)
	}
}

func TestQwen3SpeechLoadoutsResolveExecutableSelectedAssembly(t *testing.T) {
	setLocalRuntimePlatformForTest(t, "darwin", "arm64")
	setManagedImageHostForTest(t, "Apple M4 Max")
	tests := []struct {
		name, contract, recipeID, requirementID string
		identity                                capabilitydriver.Identity
		features                                []string
	}{
		{
			name: "tts", contract: capabilitydriver.AudioSynthesizeContract,
			recipeID: capabilitydriver.Qwen3TTSCustomVoiceRecipeID, requirementID: capabilitydriver.Qwen3TTSModelRequirementID,
			identity: capabilitydriver.Identity{ImplementationID: capabilitydriver.Qwen3TTSImplementationID, DriverID: capabilitydriver.Qwen3TTSDriverID, DriverDialect: capabilitydriver.Qwen3TTSDriverDialect},
		},
		{
			name: "voice-clone", contract: capabilitydriver.VoiceCreateContract,
			recipeID: capabilitydriver.Qwen3VoiceCloneRecipeID, requirementID: capabilitydriver.Qwen3VoiceCreateModelRequirementID,
			identity: capabilitydriver.Identity{ImplementationID: capabilitydriver.Qwen3VoiceCreateImplementationID, DriverID: capabilitydriver.Qwen3TTSDriverID, DriverDialect: capabilitydriver.Qwen3VoiceCreateDriverDialect},
			features: []string{"input.audio"},
		},
		{
			name: "voice-design", contract: capabilitydriver.VoiceCreateContract,
			recipeID: capabilitydriver.Qwen3VoiceDesignRecipeID, requirementID: capabilitydriver.Qwen3VoiceCreateModelRequirementID,
			identity: capabilitydriver.Identity{ImplementationID: capabilitydriver.Qwen3VoiceCreateImplementationID, DriverID: capabilitydriver.Qwen3TTSDriverID, DriverDialect: capabilitydriver.Qwen3VoiceCreateDriverDialect},
			features: []string{"input.text"},
		},
		{
			name: "asr", contract: capabilitydriver.AudioTranscribeContract,
			recipeID: capabilitydriver.Qwen3ASRRecipeID, requirementID: capabilitydriver.Qwen3ASRModelRequirementID,
			identity: capabilitydriver.Identity{ImplementationID: capabilitydriver.Qwen3ASRImplementationID, DriverID: capabilitydriver.Qwen3ASRDriverID, DriverDialect: capabilitydriver.Qwen3ASRDriverDialect},
		},
	}
	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			svc := newLoadoutTestService(t, t.TempDir())
			asset := importSpeechModelAssetForLoadoutTest(t, svc, test.name)
			prepared, err := svc.PrepareLoadout(context.Background(), &runtimev1.PrepareLoadoutRequest{
				CapabilityContract: test.contract, RecipeId: test.recipeID, Options: &structpb.Struct{}, DisplayName: "Qwen3 " + test.name,
				ModelAxes: []*runtimev1.LoadoutModelAxisInput{{SlotId: test.requirementID, ModelAssetId: asset.GetModelAssetId(), ExpectedContentId: asset.GetContentId()}},
			})
			if err != nil {
				t.Fatalf("PrepareLoadout(%s): %v", test.recipeID, err)
			}
			committed := commitLoadoutForTest(t, svc, context.Background(), prepared.GetPrepareId(), false)
			if _, err := svc.SelectLoadout(context.Background(), &runtimev1.SelectLoadoutRequest{CapabilityContract: test.contract, LoadoutId: committed.GetLoadoutId(), ConfirmedMachineImpact: true}); err != nil {
				t.Fatalf("SelectLoadout(%s): %v", test.recipeID, err)
			}
			if test.contract == capabilitydriver.AudioTranscribeContract {
				svc.runtimeDataRoot = t.TempDir()
				consumer := "speech.qwen3-asr.python"
				root := currentSpeechDependencyProfileRootForTest(t, svc, consumer)
				upsertVerifiedSpeechPackageSetForTest(t, svc, consumer, root, "", engine.SpeechQwen3ASRDriverPath)
			}
			resolved, err := svc.ResolveLocalExecution(test.contract, selectedLoadoutRefForTest(t, svc, test.contract))
			if err != nil {
				t.Fatalf("ResolveSelectedLocalExecution(%s): %v", test.contract, err)
			}
			if !resolved.Configured || resolved.LoadoutID != committed.GetLoadoutId() || resolved.CapabilityContract != test.contract ||
				resolved.RecipeID != test.recipeID || resolved.RecipeRevision != "1" || resolved.PortableConfig == nil || len(resolved.PortableConfig.GetFields()) != 0 ||
				!proto.Equal(resolved.DriverIdentity, test.identity.Proto()) || len(resolved.Requirements) != 1 || len(resolved.ExactBindings) != 1 ||
				resolved.ExactBindings[0].ModelAssetID != asset.GetModelAssetId() ||
				resolved.ExactBindings[0].BundleDir == "" || len(resolved.ExactBindings[0].DeclaredFiles) != len(asset.GetFiles()) ||
				strings.Join(resolved.ImplementationSupportedFeatures, "\x00") != strings.Join(test.features, "\x00") ||
				strings.Join(resolved.ConfiguredFeatures, "\x00") != strings.Join(test.features, "\x00") {
				t.Fatalf("resolved %s execution = %+v", test.recipeID, resolved)
			}
			binding := resolved.ExactBindings[0]
			invocationBinding := capabilitydriver.InvocationExactBinding{
				RequirementID: binding.RequirementID, ModelAssetID: binding.ModelAssetID,
				AbsolutePath: binding.AbsolutePath, BundleDir: binding.BundleDir, DeclaredFiles: append([]string(nil), binding.DeclaredFiles...),
				VerifiedContentID: binding.VerifiedContentID, EntrySHA256: binding.EntrySHA256,
			}
			driver, reason := svc.capabilityDrivers.Resolve(test.contract, capabilitydriver.IdentityFromProto(resolved.DriverIdentity))
			if reason != runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_UNSPECIFIED || driver == nil {
				t.Fatalf("Resolve Driver(%s): driver=%T reason=%s", test.recipeID, driver, reason)
			}
			switch typed := driver.(type) {
			case capabilitydriver.SpeechSynthesizeInvocationDriver:
				plan, planErr := typed.PlanSpeechSynthesizeInvocation(capabilitydriver.SpeechSynthesizeInvocationInput{
					RecipeID: resolved.RecipeID, PortableConfig: resolved.PortableConfig, ExactBindings: []capabilitydriver.InvocationExactBinding{invocationBinding},
					Request: &runtimev1.SpeechSynthesizeScenarioSpec{Text: "Qwen3 TTS reproduction", VoiceRef: &runtimev1.VoiceReference{
						Kind:      runtimev1.VoiceReferenceKind_VOICE_REFERENCE_KIND_PRESET,
						Reference: &runtimev1.VoiceReference_PresetVoiceId{PresetVoiceId: "vivian"},
					}},
				})
				if planErr != nil || plan == nil || plan.ModelAssetID() != asset.GetModelAssetId() {
					t.Fatalf("PlanSpeechSynthesizeInvocation(%s): plan=%+v err=%v", test.recipeID, plan, planErr)
				}
			case capabilitydriver.SpeechTranscribeInvocationDriver:
				plan, planErr := typed.PlanSpeechTranscribeInvocation(capabilitydriver.SpeechTranscribeInvocationInput{
					PortableConfig: resolved.PortableConfig, ExactBindings: []capabilitydriver.InvocationExactBinding{invocationBinding},
					Request: &runtimev1.SpeechTranscribeScenarioSpec{}, AudioBytes: []byte("RIFF"), MIMEType: "audio/wav",
				})
				if planErr != nil || plan == nil || plan.ModelAssetID() != asset.GetModelAssetId() {
					t.Fatalf("PlanSpeechTranscribeInvocation(%s): plan=%+v err=%v", test.recipeID, plan, planErr)
				}
			case capabilitydriver.VoiceCreateInvocationDriver:
				request := &runtimev1.VoiceCreateScenarioSpec{Source: &runtimev1.VoiceCreateScenarioSpec_TextDescription{TextDescription: &runtimev1.VoiceT2VInput{InstructionText: "warm narrator", PreviewText: "hello"}}}
				if len(test.features) == 1 && test.features[0] == "input.audio" {
					request = &runtimev1.VoiceCreateScenarioSpec{Source: &runtimev1.VoiceCreateScenarioSpec_ReferenceAudio{ReferenceAudio: &runtimev1.VoiceV2VInput{ReferenceAudioBytes: []byte("audio"), ReferenceAudioMime: "audio/wav", Text: "hello"}}}
				}
				plan, planErr := typed.PlanVoiceCreateInvocation(capabilitydriver.VoiceCreateInvocationInput{
					PortableConfig: resolved.PortableConfig, ExactBindings: []capabilitydriver.InvocationExactBinding{invocationBinding},
					SupportedFeatures: test.features, Request: request,
				})
				if planErr != nil || plan == nil || plan.ModelAssetID() != asset.GetModelAssetId() {
					t.Fatalf("PlanVoiceCreateInvocation(%s): plan=%+v err=%v", test.recipeID, plan, planErr)
				}
			default:
				t.Fatalf("recipe %s resolved non-speech Driver %T", test.recipeID, driver)
			}
		})
	}
}

func TestVoxCPMLoadoutStructuralContractRejectsWrongFormatHeaderArchitectureAndTensors(t *testing.T) {
	setLocalRuntimePlatformForTest(t, "windows", "amd64")
	svc := newLoadoutTestService(t, t.TempDir())
	chat := importModelAssetBytesForLoadoutTest(t, svc, "chat.gguf", validGemma4TestGGUF())
	malformed := importVoxCPMModelAssetForLoadoutTest(t, svc, "voxcpm2", []byte("not a safetensors header"))
	wrongArchitecture := importVoxCPMModelAssetForLoadoutTest(t, svc, "other", voxcpm2SafetensorsLoadoutTestBytes())
	wrongTensors := importVoxCPMModelAssetForLoadoutTest(t, svc, "voxcpm2", safetensorsLoadoutTestBytes(map[string][]int64{"unrelated.weight": {1}}))
	missingTokenizer := importVoxCPMModelAssetForLoadoutTest(t, svc, "voxcpm2", voxcpm2SafetensorsLoadoutTestBytes(), "tokenizer.json")
	missingAudioVAE := importVoxCPMModelAssetForLoadoutTest(t, svc, "voxcpm2", voxcpm2SafetensorsLoadoutTestBytes(), "audiovae.pth")
	for _, test := range []struct {
		name  string
		asset *runtimev1.ModelAssetRecord
	}{
		{name: "chat GGUF", asset: chat},
		{name: "malformed safetensors header", asset: malformed},
		{name: "wrong architecture", asset: wrongArchitecture},
		{name: "wrong tensor schema", asset: wrongTensors},
		{name: "missing tokenizer layout", asset: missingTokenizer},
		{name: "missing audio VAE", asset: missingAudioVAE},
	} {
		t.Run(test.name, func(t *testing.T) {
			_, err := svc.PrepareLoadout(context.Background(), voxCPMLoadoutRequestForTest(test.name, test.asset))
			if grpcReasonForTest(err) != runtimev1.ReasonCode_AI_LOADOUT_MODEL_CONTRACT_FAILED {
				t.Fatalf("VoxCPM structural rejection = %v", err)
			}
		})
	}
}

func TestZImageAndIdeogram4LoadoutsUseExactRecipeModelContracts(t *testing.T) {
	setLocalRuntimePlatformForTest(t, "windows", "amd64")
	svc := newLoadoutTestService(t, t.TempDir())
	zMain := importModelAssetBytesForLoadoutTest(t, svc, "z-image.gguf", validImageTestGGUF())
	ideogramMain := importModelAssetBytesForLoadoutTest(t, svc, "ideogram4.gguf", validIdeogram4ImageTestGGUFWithoutMetadata())
	qwenEncoder := importModelAssetBytesForLoadoutTest(t, svc, "qwen-encoder.gguf", validTestGGUF())
	qwenVLEncoder := importModelAssetBytesForLoadoutTest(t, svc, "qwen-vl-encoder.gguf", validQwenVLTestGGUF())
	flux1VAE := importModelAssetBytesForLoadoutTest(t, svc, "flux1-vae.safetensors", fluxVAETestBytes())
	flux2VAE := importModelAssetBytesForLoadoutTest(t, svc, "flux2-vae.safetensors", flux2VAETestBytes())

	zPrepared := prepareImageLoadoutForTest(t, svc, "z-image", "Z-Image", zMain, qwenEncoder, flux1VAE)
	zLoadout := commitLoadoutForTest(t, svc, context.Background(), zPrepared.GetPrepareId(), false)
	ideogramPrepared, err := svc.PrepareLoadout(context.Background(), ideogram4LoadoutRequestForTest("Ideogram4", ideogramMain, qwenVLEncoder, flux2VAE, ideogramMain))
	if err != nil {
		t.Fatal(err)
	}
	ideogramLoadout := commitLoadoutForTest(t, svc, context.Background(), ideogramPrepared.GetPrepareId(), false)
	if zLoadout.GetValidationState() != runtimev1.LoadoutValidationState_LOADOUT_VALIDATION_STATE_CONFIGURED || ideogramLoadout.GetValidationState() != runtimev1.LoadoutValidationState_LOADOUT_VALIDATION_STATE_CONFIGURED {
		t.Fatalf("recipe-specific image contracts: z-image=%+v ideogram4=%+v", zLoadout, ideogramLoadout)
	}
}

func TestQwenImageLoadoutsShareCompanionsAndAdmitCustomMainByStructuralContract(t *testing.T) {
	setLocalRuntimePlatformForTest(t, "darwin", "arm64")
	setManagedImageHostForTest(t, "Apple M4 Max")
	root := t.TempDir()
	svc := newLoadoutTestService(t, root)
	seedStableDiffusionSelectedSourcesForLoadoutTest(t, svc, root)
	generateMain := importModelAssetBytesForLoadoutTest(t, svc, "qwen-generate.gguf", validQwenImageTestGGUF("qwen-generate"))
	editMain := importModelAssetBytesForLoadoutTest(t, svc, "qwen-edit.gguf", validQwenImageTestGGUF("qwen-edit-custom"))
	encoder := importModelAssetBytesForLoadoutTest(t, svc, "qwen-vl.gguf", validQwenVLTestGGUF())
	vae := importModelAssetBytesForLoadoutTest(t, svc, "qwen-vae.safetensors", qwenImageVAETestBytes())

	generate := prepareImageLoadoutForTest(t, svc, capabilitydriver.StableDiffusionQwenImageRecipeID, "Qwen Generate", generateMain, encoder, vae)
	generateLoadout := commitLoadoutForTest(t, svc, context.Background(), generate.GetPrepareId(), false)
	edit := prepareImageLoadoutForTest(t, svc, capabilitydriver.StableDiffusionQwenImageEditRecipeID, "Qwen Edit custom", editMain, encoder, vae)
	editLoadout := commitLoadoutForTest(t, svc, context.Background(), edit.GetPrepareId(), false)
	if generateLoadout.GetValidationState() != runtimev1.LoadoutValidationState_LOADOUT_VALIDATION_STATE_CONFIGURED || editLoadout.GetValidationState() != runtimev1.LoadoutValidationState_LOADOUT_VALIDATION_STATE_CONFIGURED {
		t.Fatalf("image Loadouts were not configured: generate=%+v edit=%+v", generateLoadout, editLoadout)
	}
	if len(generateLoadout.GetModelAxes()) != 3 || len(editLoadout.GetModelAxes()) != 3 ||
		generateLoadout.GetModelAxes()[1].GetModelAssetId() != editLoadout.GetModelAxes()[1].GetModelAssetId() ||
		generateLoadout.GetModelAxes()[2].GetModelAssetId() != editLoadout.GetModelAxes()[2].GetModelAssetId() {
		t.Fatalf("Qwen shared companion axes = generate=%+v edit=%+v", generateLoadout.GetModelAxes(), editLoadout.GetModelAxes())
	}
	if _, err := svc.SelectLoadout(context.Background(), &runtimev1.SelectLoadoutRequest{CapabilityContract: capabilitydriver.StableDiffusionCapabilityContract, LoadoutId: editLoadout.GetLoadoutId(), ConfirmedMachineImpact: true}); err != nil {
		t.Fatal(err)
	}
	resolved, err := svc.ResolveLocalExecution(capabilitydriver.StableDiffusionCapabilityContract, selectedLoadoutRefForTest(t, svc, capabilitydriver.StableDiffusionCapabilityContract))
	if err != nil || resolved.LoadoutID != editLoadout.GetLoadoutId() || resolved.RecipeID != capabilitydriver.StableDiffusionQwenImageEditRecipeID || len(resolved.ExactBindings) != 3 {
		t.Fatalf("image ResolvedAssembly = %+v err=%v", resolved, err)
	}
	svc.mu.RLock()
	transferCount, assetCount := len(svc.transfers), len(svc.modelAssets)
	svc.mu.RUnlock()
	if transferCount != 0 || assetCount != 4 {
		t.Fatalf("Loadout lifecycle acquired content: transfers=%d assets=%d", transferCount, assetCount)
	}
}

func TestQwenImageLoadoutContractRejectsChatGGUFAndFluxVAE(t *testing.T) {
	setLocalRuntimePlatformForTest(t, "windows", "amd64")
	svc := newLoadoutTestService(t, t.TempDir())
	qwenMain := importModelAssetBytesForLoadoutTest(t, svc, "qwen-main.gguf", validQwenImageTestGGUF("qwen-main"))
	encoder := importModelAssetBytesForLoadoutTest(t, svc, "qwen-vl.gguf", validQwenVLTestGGUF())
	qwenVAE := importModelAssetBytesForLoadoutTest(t, svc, "qwen-vae.safetensors", qwenImageVAETestBytes())
	chat := importModelAssetBytesForLoadoutTest(t, svc, "chat.gguf", validGemma4TestGGUF())
	fluxVAE := importModelAssetBytesForLoadoutTest(t, svc, "flux-vae.safetensors", fluxVAETestBytes())

	for _, test := range []struct {
		name      string
		main, vae *runtimev1.ModelAssetRecord
	}{
		{name: "chat main", main: chat, vae: qwenVAE},
		{name: "flux VAE", main: qwenMain, vae: fluxVAE},
	} {
		t.Run(test.name, func(t *testing.T) {
			_, err := svc.PrepareLoadout(context.Background(), imageLoadoutRequestForTest(capabilitydriver.StableDiffusionQwenImageRecipeID, test.name, test.main, encoder, test.vae))
			if grpcReasonForTest(err) != runtimev1.ReasonCode_AI_LOADOUT_MODEL_CONTRACT_FAILED {
				t.Fatalf("contract rejection = %v", err)
			}
		})
	}
}

func TestImageLoadoutRecipeContractsRejectWrongAxesAndMissingIdeogramUncond(t *testing.T) {
	setLocalRuntimePlatformForTest(t, "windows", "amd64")
	svc := newLoadoutTestService(t, t.TempDir())
	zMain := importModelAssetBytesForLoadoutTest(t, svc, "z-image.gguf", validImageTestGGUF())
	ideogramMain := importModelAssetBytesForLoadoutTest(t, svc, "ideogram4.gguf", validIdeogram4ImageTestGGUFWithoutMetadata())
	qwenEncoder := importModelAssetBytesForLoadoutTest(t, svc, "qwen-encoder.gguf", validTestGGUF())
	qwenVLEncoder := importModelAssetBytesForLoadoutTest(t, svc, "qwen-vl-encoder.gguf", validQwenVLTestGGUF())
	flux1VAE := importModelAssetBytesForLoadoutTest(t, svc, "flux1-vae.safetensors", fluxVAETestBytes())
	flux2VAE := importModelAssetBytesForLoadoutTest(t, svc, "flux2-vae.safetensors", flux2VAETestBytes())

	for _, test := range []struct {
		name    string
		request *runtimev1.PrepareLoadoutRequest
	}{
		{name: "Z-Image main", request: imageLoadoutRequestForTest("z-image", "wrong Z-Image main", ideogramMain, qwenEncoder, flux1VAE)},
		{name: "Z-Image encoder", request: imageLoadoutRequestForTest("z-image", "wrong Z-Image encoder", zMain, qwenVLEncoder, flux1VAE)},
		{name: "Z-Image VAE", request: imageLoadoutRequestForTest("z-image", "wrong Z-Image VAE", zMain, qwenEncoder, flux2VAE)},
		{name: "Ideogram4 main", request: ideogram4LoadoutRequestForTest("wrong Ideogram4 main", zMain, qwenVLEncoder, flux2VAE, ideogramMain)},
		{name: "Ideogram4 encoder", request: ideogram4LoadoutRequestForTest("wrong Ideogram4 encoder", ideogramMain, qwenEncoder, flux2VAE, ideogramMain)},
		{name: "Ideogram4 VAE", request: ideogram4LoadoutRequestForTest("wrong Ideogram4 VAE", ideogramMain, qwenVLEncoder, flux1VAE, ideogramMain)},
		{name: "Ideogram4 uncond", request: ideogram4LoadoutRequestForTest("wrong Ideogram4 uncond", ideogramMain, qwenVLEncoder, flux2VAE, zMain)},
	} {
		t.Run(test.name, func(t *testing.T) {
			_, err := svc.PrepareLoadout(context.Background(), test.request)
			if grpcReasonForTest(err) != runtimev1.ReasonCode_AI_LOADOUT_MODEL_CONTRACT_FAILED {
				t.Fatalf("recipe Model Contract rejection = %v", err)
			}
		})
	}

	missingUncond := ideogram4LoadoutRequestForTest("missing Ideogram4 uncond", ideogramMain, qwenVLEncoder, flux2VAE, nil)
	prepared, err := svc.PrepareLoadout(context.Background(), missingUncond)
	if err != nil {
		t.Fatal(err)
	}
	if prepared.GetProposedLoadout().GetValidationState() != runtimev1.LoadoutValidationState_LOADOUT_VALIDATION_STATE_UNRESOLVED {
		t.Fatalf("missing uncond proposal = %+v", prepared.GetProposedLoadout())
	}
	committed := commitLoadoutForTest(t, svc, context.Background(), prepared.GetPrepareId(), false)
	if _, err := svc.SelectLoadout(context.Background(), &runtimev1.SelectLoadoutRequest{
		CapabilityContract: capabilitydriver.StableDiffusionCapabilityContract, LoadoutId: committed.GetLoadoutId(), ConfirmedMachineImpact: true,
	}); grpcReasonForTest(err) != runtimev1.ReasonCode_AI_LOADOUT_NOT_CONFIGURED {
		t.Fatalf("missing uncond SelectLoadout = %v", err)
	}
}

func TestQwenImageLoadoutMissingSlotCommitsUnresolvedWithoutDownloadAndCannotSelect(t *testing.T) {
	setLocalRuntimePlatformForTest(t, "windows", "amd64")
	svc := newLoadoutTestService(t, t.TempDir())
	prepared, err := svc.PrepareLoadout(context.Background(), &runtimev1.PrepareLoadoutRequest{
		CapabilityContract: capabilitydriver.StableDiffusionCapabilityContract,
		RecipeId:           capabilitydriver.StableDiffusionQwenImageEditRecipeID,
		DisplayName:        "Unresolved Qwen Edit",
	})
	if err != nil {
		t.Fatal(err)
	}
	if prepared.GetProposedLoadout().GetValidationState() != runtimev1.LoadoutValidationState_LOADOUT_VALIDATION_STATE_UNRESOLVED || len(prepared.GetProposedLoadout().GetModelAxes()) != 3 {
		t.Fatalf("unresolved proposal = %+v", prepared.GetProposedLoadout())
	}
	committed := commitLoadoutForTest(t, svc, context.Background(), prepared.GetPrepareId(), false)
	if _, err := svc.SelectLoadout(context.Background(), &runtimev1.SelectLoadoutRequest{CapabilityContract: capabilitydriver.StableDiffusionCapabilityContract, LoadoutId: committed.GetLoadoutId(), ConfirmedMachineImpact: true}); grpcReasonForTest(err) != runtimev1.ReasonCode_AI_LOADOUT_NOT_CONFIGURED {
		t.Fatalf("unresolved SelectLoadout = %v", err)
	}
	svc.mu.RLock()
	transferCount := len(svc.transfers)
	svc.mu.RUnlock()
	if transferCount != 0 {
		t.Fatalf("unresolved Loadout started %d transfers", transferCount)
	}
}

func TestMiniMaxH3LoadoutCommitsFiveIndependentAxesWithoutCombinationPin(t *testing.T) {
	setLocalRuntimePlatformForTest(t, "windows", "amd64")
	setNvidiaGPUProbeForTest(t, true)
	root := t.TempDir()
	svc := newLoadoutTestService(t, root)
	seedStableDiffusionSelectedSourcesForLoadoutTest(t, svc, root)
	strictOptions, err := structpb.NewStruct(map[string]any{
		"fl2vaRequirementPolicy": "strict",
		"fl2vaVerifiedContentId": "sha256:" + strings.Repeat("a", 64),
	})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := svc.PrepareLoadout(context.Background(), &runtimev1.PrepareLoadoutRequest{
		CapabilityContract: capabilitydriver.StableDiffusionVideoCapabilityContract,
		RecipeId:           capabilitydriver.StableDiffusionVideoRecipeID,
		DisplayName:        "caller-pinned MiniMax-H3",
		Options:            strictOptions,
	}); grpcReasonForTest(err) != runtimev1.ReasonCode_AI_CONFIG_INVALID {
		t.Fatalf("caller-authored strict content pin was admitted: %v", err)
	}
	ditProbe := []byte("GGUF blocks.0.adaln_proj.linear. condition_proj. audio_patch_proj.")
	fl2va := importModelAssetBytesForLoadoutTest(t, svc, "minimax-fl2va.gguf", append(append([]byte(nil), ditProbe...), []byte(" fl2va")...))
	ref2va := importModelAssetBytesForLoadoutTest(t, svc, "minimax-ref2va.gguf", append(append([]byte(nil), ditProbe...), []byte(" independently-versioned-ref2va")...))
	encoder := importModelAssetBytesForLoadoutTest(t, svc, "minimax-encoder.gguf", []byte("GGUF visual.deepstack_merger_list."))
	videoVAE := importModelAssetBytesForLoadoutTest(t, svc, "minimax-video-vae.safetensors", safetensorsLoadoutTestBytes(map[string][]int64{"decoder.mask_token": {1}}))
	audioVAE := importModelAssetBytesForLoadoutTest(t, svc, "minimax-audio-vae.safetensors", safetensorsLoadoutTestBytes(map[string][]int64{"dec_in_proj.weight": {1}}))
	axis := func(slotID string, asset *runtimev1.ModelAssetRecord) *runtimev1.LoadoutModelAxisInput {
		return &runtimev1.LoadoutModelAxisInput{SlotId: slotID, ModelAssetId: asset.GetModelAssetId(), ExpectedContentId: asset.GetContentId()}
	}
	prepared, err := svc.PrepareLoadout(context.Background(), &runtimev1.PrepareLoadoutRequest{
		CapabilityContract: capabilitydriver.StableDiffusionVideoCapabilityContract,
		RecipeId:           capabilitydriver.StableDiffusionVideoRecipeID,
		DisplayName:        "independently versioned MiniMax-H3",
		ModelAxes: []*runtimev1.LoadoutModelAxisInput{
			axis(capabilitydriver.StableDiffusionVideoFL2VARequirementID, fl2va),
			axis(capabilitydriver.StableDiffusionVideoRef2VARequirementID, ref2va),
			axis(capabilitydriver.StableDiffusionVideoEncoderRequirementID, encoder),
			axis(capabilitydriver.StableDiffusionVideoVAERequirementID, videoVAE),
			axis(capabilitydriver.StableDiffusionAudioVAERequirementID, audioVAE),
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	committed := commitLoadoutForTest(t, svc, context.Background(), prepared.GetPrepareId(), false)
	if committed.GetValidationState() != runtimev1.LoadoutValidationState_LOADOUT_VALIDATION_STATE_CONFIGURED || len(committed.GetModelAxes()) != 5 {
		t.Fatalf("MiniMax-H3 Loadout = %+v", committed)
	}
	if _, err := svc.SelectLoadout(context.Background(), &runtimev1.SelectLoadoutRequest{
		CapabilityContract: capabilitydriver.StableDiffusionVideoCapabilityContract,
		LoadoutId:          committed.GetLoadoutId(), ConfirmedMachineImpact: true,
	}); err != nil {
		t.Fatal(err)
	}
	resolved, err := svc.ResolveLocalExecution(capabilitydriver.StableDiffusionVideoCapabilityContract, selectedLoadoutRefForTest(t, svc, capabilitydriver.StableDiffusionVideoCapabilityContract))
	if err != nil || len(resolved.ExactBindings) != 5 || resolved.RecipeID != capabilitydriver.StableDiffusionVideoRecipeID {
		t.Fatalf("MiniMax-H3 ResolvedAssembly = %+v err=%v", resolved, err)
	}
}

func TestLoadoutUpdateChangesOneAxisWithoutAcquisitionAndSharesModelAsset(t *testing.T) {
	svc, asset := loadoutEmbeddingFixture(t)
	first := commitLoadoutForTest(t, svc, context.Background(), prepareEmbeddingLoadoutForTest(t, svc, context.Background(), "", "first", asset).GetPrepareId(), false)
	second := commitLoadoutForTest(t, svc, context.Background(), prepareEmbeddingLoadoutForTest(t, svc, context.Background(), "", "second", asset).GetPrepareId(), false)
	if first.GetLoadoutId() == second.GetLoadoutId() || first.GetModelAxes()[0].GetModelAssetId() != second.GetModelAxes()[0].GetModelAssetId() {
		t.Fatalf("shared ModelAsset Loadouts = %+v %+v", first, second)
	}
	svc.mu.RLock()
	transferCount := len(svc.transfers)
	assetCount := len(svc.modelAssets)
	svc.mu.RUnlock()
	prepared := prepareEmbeddingLoadoutForTest(t, svc, context.Background(), first.GetLoadoutId(), "first updated", asset)
	updated := commitLoadoutForTest(t, svc, context.Background(), prepared.GetPrepareId(), false)
	svc.mu.RLock()
	afterTransfers := len(svc.transfers)
	afterAssets := len(svc.modelAssets)
	svc.mu.RUnlock()
	if updated.GetLoadoutId() != first.GetLoadoutId() || transferCount != afterTransfers || assetCount != afterAssets {
		t.Fatalf("Update acquired content or changed identity")
	}
}

func TestLoadoutPrepareTTLReplayOwnerRestartAndCAS(t *testing.T) {
	svc, asset := loadoutEmbeddingFixture(t)
	ownerA := authn.WithIdentity(context.Background(), &authn.Identity{SubjectUserID: "user-a", SessionID: "session-a"})
	ownerB := authn.WithIdentity(context.Background(), &authn.Identity{SubjectUserID: "user-b", SessionID: "session-b"})
	now := time.Date(2026, 8, 15, 0, 0, 0, 0, time.UTC)
	svc.loadoutNow = func() time.Time { return now }
	expiring := prepareEmbeddingLoadoutForTest(t, svc, ownerA, "", "expire", asset)
	now = now.Add(loadoutPrepareTTL + time.Second)
	if _, err := svc.CommitLoadout(ownerA, &runtimev1.CommitLoadoutRequest{PrepareId: expiring.GetPrepareId()}); grpcReasonForTest(err) != runtimev1.ReasonCode_AI_LOADOUT_PREPARE_EXPIRED {
		t.Fatalf("expired prepare = %v", err)
	}
	now = now.Add(-loadoutPrepareTTL)
	foreign := prepareEmbeddingLoadoutForTest(t, svc, ownerA, "", "foreign", asset)
	if _, err := svc.CommitLoadout(ownerB, &runtimev1.CommitLoadoutRequest{PrepareId: foreign.GetPrepareId()}); grpcReasonForTest(err) != runtimev1.ReasonCode_AI_LOADOUT_PREPARE_OWNER_MISMATCH {
		t.Fatalf("foreign prepare = %v", err)
	}
	committed := commitLoadoutForTest(t, svc, ownerA, foreign.GetPrepareId(), false)
	if _, err := svc.CommitLoadout(ownerA, &runtimev1.CommitLoadoutRequest{PrepareId: foreign.GetPrepareId()}); grpcReasonForTest(err) != runtimev1.ReasonCode_AI_LOADOUT_PREPARE_NOT_FOUND {
		t.Fatalf("replay = %v", err)
	}
	first := prepareEmbeddingLoadoutForTest(t, svc, ownerA, committed.GetLoadoutId(), "cas-first", asset)
	second := prepareEmbeddingLoadoutForTest(t, svc, ownerA, committed.GetLoadoutId(), "cas-second", asset)
	_ = commitLoadoutForTest(t, svc, ownerA, first.GetPrepareId(), false)
	if _, err := svc.CommitLoadout(ownerA, &runtimev1.CommitLoadoutRequest{PrepareId: second.GetPrepareId()}); grpcReasonForTest(err) != runtimev1.ReasonCode_AI_LOADOUT_COMMIT_CONFLICT {
		t.Fatalf("stale CAS = %v", err)
	}
	restarted := restartModelAssetServiceForTest(t, svc.stateStorePath, svc.localModelsPath)
	stale := prepareEmbeddingLoadoutForTest(t, svc, ownerA, committed.GetLoadoutId(), "restart-stale", asset)
	if _, err := restarted.CommitLoadout(ownerA, &runtimev1.CommitLoadoutRequest{PrepareId: stale.GetPrepareId()}); grpcReasonForTest(err) != runtimev1.ReasonCode_AI_LOADOUT_PREPARE_NOT_FOUND {
		t.Fatalf("restart-stale = %v", err)
	}
}

func TestCopiedDataRootReopensModelAssetAndLoadoutIdentity(t *testing.T) {
	rootOne := filepath.Join(t.TempDir(), "root-one")
	stateOne := filepath.Join(rootOne, "accounts", "runtime", "local-state.json")
	service, err := NewWithProductControlDataRoot(nil, nil, stateOne, 0, filepath.Join(rootOne, "models"), rootOne)
	if err != nil {
		t.Fatal(err)
	}
	source := filepath.Join(t.TempDir(), "portable-embedding.gguf")
	if err := os.WriteFile(source, validEmbeddingTestGGUF(), 0o600); err != nil {
		service.Close()
		t.Fatal(err)
	}
	asset := importModelAssetForTest(t, service, source, "Portable embedding")
	loadout := commitLoadoutForTest(t, service, context.Background(), prepareEmbeddingLoadoutForTest(t, service, context.Background(), "", "Portable Loadout", asset).GetPrepareId(), false)
	if _, err := service.SelectLoadout(context.Background(), &runtimev1.SelectLoadoutRequest{CapabilityContract: capabilitydriver.TextEmbedCapabilityContract, LoadoutId: loadout.GetLoadoutId(), ConfirmedMachineImpact: true}); err != nil {
		service.Close()
		t.Fatal(err)
	}
	service.Close()

	rootTwo := filepath.Join(t.TempDir(), "root-two")
	if err := os.CopyFS(rootTwo, os.DirFS(rootOne)); err != nil {
		t.Fatal(err)
	}
	decoded, decodeErr := loadModelAssetStore(filepath.Join(rootTwo, "accounts", "runtime", modelAssetStoreFileName), filepath.Join(rootTwo, "models"))
	if decodeErr != nil || len(decoded.Assets) != 1 {
		t.Fatalf("copied ModelAsset store decode = assets:%d diagnostics:%+v err=%v", len(decoded.Assets), decoded.Diagnostics, decodeErr)
	}
	reopened, err := NewWithProductControlDataRoot(nil, nil, filepath.Join(rootTwo, "accounts", "runtime", "local-state.json"), 0, filepath.Join(rootTwo, "models"), rootTwo)
	if err != nil {
		t.Fatal(err)
	}
	defer reopened.Close()
	reopened.mu.RLock()
	reopenedAsset := cloneModelAsset(reopened.modelAssets[asset.GetModelAssetId()])
	reopenedDirectory := reopened.modelAssetDirectories[asset.GetModelAssetId()]
	reopenedLoadout := cloneLoadout(reopened.loadouts[loadout.GetLoadoutId()])
	reopenedSelection := cloneLoadoutSelection(reopened.loadoutSelections[capabilitydriver.TextEmbedCapabilityContract])
	reopened.mu.RUnlock()
	if reopenedAsset == nil || reopenedAsset.GetContentId() != asset.GetContentId() || !modelAssetManagedDirectoryWithinRoot(filepath.Join(rootTwo, "models"), reopenedDirectory) {
		t.Fatalf("copied ModelAsset did not rebase with identity: asset=%+v directory=%q", reopenedAsset, reopenedDirectory)
	}
	if reopenedLoadout == nil || reopenedLoadout.GetLoadoutId() != loadout.GetLoadoutId() || len(reopenedLoadout.GetModelAxes()) != 1 || reopenedLoadout.GetModelAxes()[0].GetModelAssetId() != asset.GetModelAssetId() || reopenedLoadout.GetModelAxes()[0].GetExpectedContentId() != asset.GetContentId() {
		t.Fatalf("copied Loadout intent did not reopen: %+v", reopenedLoadout)
	}
	if reopenedSelection == nil || reopenedSelection.GetLoadoutId() != loadout.GetLoadoutId() {
		t.Fatalf("copied Loadout selection changed or fell back: %+v", reopenedSelection)
	}
	driver, requirements, err := reopened.projectStoredLoadout(reopenedLoadout)
	if err != nil {
		t.Fatalf("project copied Loadout: %v", err)
	}
	validation, validationErr := reopened.validateLoadoutForJobAdmission(context.Background(), admissionPass{}, reopenedLoadout, driver, requirements)
	if validationErr != nil {
		t.Fatal(validationErr)
	}
	if validation.state != runtimev1.LoadoutValidationState_LOADOUT_VALIDATION_STATE_CONFIGURED || len(validation.axes) != 1 || validation.axes[0].templateIdentity != "" || validation.axes[0].contextWindow != 8192 {
		t.Fatalf("copied Loadout exact binding = %+v", validation)
	}
	storePayload, err := os.ReadFile(filepath.Join(rootTwo, "accounts", "runtime", modelAssetStoreFileName))
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(string(storePayload), rootOne) || strings.Contains(string(storePayload), rootTwo) {
		t.Fatalf("ModelAsset inventory retained an absolute data root: %s", storePayload)
	}
}

func TestLegacyAbsoluteModelAssetLocatorDetachesInMemoryBeforeOwnerCheckSyncDurableRebase(t *testing.T) {
	rootOne := filepath.Join(t.TempDir(), "model-owner-root-one")
	service, err := NewWithProductControlDataRoot(nil, nil, filepath.Join(rootOne, "accounts", "runtime", "local-state.json"), 0, filepath.Join(rootOne, "models"), rootOne)
	if err != nil {
		t.Fatal(err)
	}
	source := filepath.Join(t.TempDir(), "legacy-owner-model.gguf")
	if err := os.WriteFile(source, validGemma4TestGGUF(), 0o600); err != nil {
		service.Close()
		t.Fatal(err)
	}
	asset := importModelAssetForTest(t, service, source, "Legacy owner model")
	service.mu.RLock()
	legacyDirectory := service.modelAssetDirectories[asset.GetModelAssetId()]
	service.mu.RUnlock()
	service.Close()

	// A same-volume move keeps every object link intact; an expanded copy
	// would be an offline-conversion case, not a locator rebase.
	rootTwo := filepath.Join(t.TempDir(), "model-owner-root-two")
	if err := os.Rename(rootOne, rootTwo); err != nil {
		t.Fatal(err)
	}
	copiedByBasename := filepath.Join(rootTwo, "models", "resolved", filepath.Base(legacyDirectory))
	exactManifestDirectory := filepath.Join(rootTwo, "models", "resolved", "exact-owner-manifest")
	if err := os.Rename(copiedByBasename, exactManifestDirectory); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(copiedByBasename, 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(copiedByBasename, "unclaimed.bin"), []byte("not the registered ModelAsset"), 0o600); err != nil {
		t.Fatal(err)
	}
	storePath := filepath.Join(rootTwo, "accounts", "runtime", modelAssetStoreFileName)
	payload, err := os.ReadFile(storePath)
	if err != nil {
		t.Fatal(err)
	}
	var snapshot modelAssetStoreSnapshot
	if err := json.Unmarshal(payload, &snapshot); err != nil || len(snapshot.Assets) != 1 {
		t.Fatalf("decode copied ModelAsset store: rows=%d err=%v", len(snapshot.Assets), err)
	}
	var row modelAssetStoreRecord
	if err := json.Unmarshal(snapshot.Assets[0], &row); err != nil {
		t.Fatal(err)
	}
	row.ManagedDirectory = legacyDirectory
	snapshot.Assets[0], err = json.Marshal(row)
	if err != nil {
		t.Fatal(err)
	}
	payload, err = json.Marshal(snapshot)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(storePath, payload, 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.RemoveAll(rootOne); err != nil {
		t.Fatal(err)
	}

	reopened, err := NewWithProductControlDataRoot(nil, nil, filepath.Join(rootTwo, "accounts", "runtime", "local-state.json"), 0, filepath.Join(rootTwo, "models"), rootTwo)
	if err != nil {
		t.Fatal(err)
	}
	defer reopened.Close()
	reopened.mu.RLock()
	loadedDirectory := reopened.modelAssetDirectories[asset.GetModelAssetId()]
	pendingDirectory := reopened.modelAssetPendingDirectoryRebases[asset.GetModelAssetId()]
	reopened.mu.RUnlock()
	if loadedDirectory != pendingDirectory || loadedDirectory != exactManifestDirectory || loadedDirectory == copiedByBasename || loadedDirectory == legacyDirectory || !modelAssetManagedDirectoryWithinRoot(filepath.Join(rootTwo, "models"), pendingDirectory) {
		t.Fatalf("loader exposed former-root locator before Check & Sync: loaded=%q pending=%q legacy=%q", loadedDirectory, pendingDirectory, legacyDirectory)
	}
	before, err := os.ReadFile(storePath)
	var beforeSnapshot modelAssetStoreSnapshot
	var beforeRow modelAssetStoreRecord
	if err != nil || json.Unmarshal(before, &beforeSnapshot) != nil || len(beforeSnapshot.Assets) != 1 ||
		json.Unmarshal(beforeSnapshot.Assets[0], &beforeRow) != nil || beforeRow.ManagedDirectory != legacyDirectory {
		t.Fatalf("loader rewrote legacy locator before owner reconciliation: %s err=%v", before, err)
	}

	result := reopened.reconcileProductControlCheckSyncModelAssets(context.Background(), ProductControlCheckSyncInput{
		RootActivationID: "rootact_model_owner", DataRoot: rootTwo,
	})
	foundRebase := false
	for _, resource := range result.Resources {
		foundRebase = foundRebase || resource.Kind == "model_asset" && resource.Reference != nil &&
			*resource.Reference == asset.GetModelAssetId() && resource.Status == "available" &&
			resource.Change != nil && *resource.Change == "rebased" && resource.Reason == "MODEL_INVENTORY_REBASED"
	}
	if !foundRebase {
		t.Fatalf("ModelAsset owner did not report rebase: %+v", result)
	}
	reopened.mu.RLock()
	rebasedDirectory := reopened.modelAssetDirectories[asset.GetModelAssetId()]
	pendingCount := len(reopened.modelAssetPendingDirectoryRebases)
	reopened.mu.RUnlock()
	if !modelAssetManagedDirectoryWithinRoot(filepath.Join(rootTwo, "models"), rebasedDirectory) || pendingCount != 0 {
		t.Fatalf("owner rebase did not commit: directory=%q pending=%d", rebasedDirectory, pendingCount)
	}
	after, err := os.ReadFile(storePath)
	var afterSnapshot modelAssetStoreSnapshot
	var afterRow modelAssetStoreRecord
	if err != nil || json.Unmarshal(after, &afterSnapshot) != nil || len(afterSnapshot.Assets) != 1 ||
		json.Unmarshal(afterSnapshot.Assets[0], &afterRow) != nil || filepath.IsAbs(afterRow.ManagedDirectory) ||
		filepath.ToSlash(afterRow.ManagedDirectory) == filepath.ToSlash(legacyDirectory) {
		t.Fatalf("owner reconciliation did not persist a portable locator: %s err=%v", after, err)
	}
}

func TestLoadoutCommitFailureAndModelAssetDriftDoNotPublish(t *testing.T) {
	svc, asset := loadoutEmbeddingFixture(t)
	baseline := commitLoadoutForTest(t, svc, context.Background(), prepareEmbeddingLoadoutForTest(t, svc, context.Background(), "", "baseline", asset).GetPrepareId(), false)
	prepared := prepareEmbeddingLoadoutForTest(t, svc, context.Background(), baseline.GetLoadoutId(), "not-published", asset)
	svc.loadoutStore = failingLoadoutStore{err: errors.New("disk full")}
	if _, err := svc.CommitLoadout(context.Background(), &runtimev1.CommitLoadoutRequest{PrepareId: prepared.GetPrepareId()}); grpcReasonForTest(err) != runtimev1.ReasonCode_AI_LOADOUT_PERSISTENCE_UNAVAILABLE {
		t.Fatalf("persistence failure = %v", err)
	}
	svc.mu.RLock()
	current := cloneLoadout(svc.loadouts[baseline.GetLoadoutId()])
	svc.mu.RUnlock()
	if current.GetDisplayName() != "baseline" {
		t.Fatalf("failed Commit published %+v", current)
	}

	svc.loadoutStore = newDiskLoadoutStore(svc.stateStorePath)
	drift := prepareEmbeddingLoadoutForTest(t, svc, context.Background(), baseline.GetLoadoutId(), "drift", asset)
	svc.mu.RLock()
	directory := svc.modelAssetDirectories[asset.GetModelAssetId()]
	svc.mu.RUnlock()
	entry := filepath.Join(directory, filepath.FromSlash(asset.GetEntry()))
	payload, _ := os.ReadFile(entry)
	payload[len(payload)-1] ^= 0xff
	if err := os.WriteFile(entry, payload, 0o600); err != nil {
		t.Fatal(err)
	}
	if _, err := svc.CommitLoadout(context.Background(), &runtimev1.CommitLoadoutRequest{PrepareId: drift.GetPrepareId()}); grpcReasonForTest(err) != runtimev1.ReasonCode_AI_LOADOUT_MODEL_ASSET_CONTENT_MISMATCH {
		t.Fatalf("drift Commit = %v", err)
	}
}

func TestLoadoutForceRemovedAssetPreservesCommittedAxesAndSelection(t *testing.T) {
	svc, asset := loadoutEmbeddingFixture(t)
	loadout := commitLoadoutForTest(t, svc, context.Background(), prepareEmbeddingLoadoutForTest(t, svc, context.Background(), "", "selected", asset).GetPrepareId(), false)
	if _, err := svc.SelectLoadout(context.Background(), &runtimev1.SelectLoadoutRequest{CapabilityContract: capabilitydriver.TextEmbedCapabilityContract, LoadoutId: loadout.GetLoadoutId(), ConfirmedMachineImpact: true}); err != nil {
		t.Fatal(err)
	}
	inspection, err := svc.RemoveModelAsset(context.Background(), &runtimev1.RemoveModelAssetRequest{ModelAssetId: asset.GetModelAssetId()})
	if err != nil {
		t.Fatal(err)
	}
	if len(inspection.GetReferencingLoadoutIds()) != 1 || inspection.GetReferencingLoadoutIds()[0] != loadout.GetLoadoutId() {
		t.Fatalf("references = %v", inspection.GetReferencingLoadoutIds())
	}
	if _, err := svc.RemoveModelAsset(context.Background(), &runtimev1.RemoveModelAssetRequest{ModelAssetId: asset.GetModelAssetId(), Force: true}); err != nil {
		t.Fatal(err)
	}
	response, err := svc.GetLoadout(context.Background(), &runtimev1.GetLoadoutRequest{LoadoutId: loadout.GetLoadoutId()})
	if err != nil {
		t.Fatal(err)
	}
	if response.GetLoadout().GetValidationState() != runtimev1.LoadoutValidationState_LOADOUT_VALIDATION_STATE_BLOCKED || response.GetLoadout().GetModelAxes()[0].GetModelAssetId() != asset.GetModelAssetId() {
		t.Fatalf("derived missing Loadout = %+v", response.GetLoadout())
	}
	svc.mu.RLock()
	selection := cloneLoadoutSelection(svc.loadoutSelections[capabilitydriver.TextEmbedCapabilityContract])
	svc.mu.RUnlock()
	if selection.GetLoadoutId() != loadout.GetLoadoutId() {
		t.Fatalf("selection was ambiently cleared")
	}
}

func TestLoadoutStoreRecordAndDocumentIsolation(t *testing.T) {
	svc, asset := loadoutEmbeddingFixture(t)
	_ = commitLoadoutForTest(t, svc, context.Background(), prepareEmbeddingLoadoutForTest(t, svc, context.Background(), "", "healthy-a", asset).GetPrepareId(), false)
	_ = commitLoadoutForTest(t, svc, context.Background(), prepareEmbeddingLoadoutForTest(t, svc, context.Background(), "", "healthy-b", asset).GetPrepareId(), false)
	path := filepath.Join(filepath.Dir(svc.stateStorePath), loadoutStoreFileName)
	payload, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	var document map[string]any
	if err := json.Unmarshal(payload, &document); err != nil {
		t.Fatal(err)
	}
	rows := document["loadouts"].([]any)
	document["loadouts"] = append(rows, map[string]any{"loadout_id": "broken"})
	poisoned, _ := json.Marshal(document)
	if err := os.WriteFile(path, poisoned, 0o600); err != nil {
		t.Fatal(err)
	}
	recordRestart := restartModelAssetServiceForTest(t, svc.stateStorePath, svc.localModelsPath)
	recordState, err := recordRestart.GetMachineLoadouts(context.Background(), &runtimev1.GetMachineLoadoutsRequest{})
	if err != nil {
		t.Fatal(err)
	}
	if len(recordState.GetAggregate().GetLoadouts()) != 2 {
		t.Fatalf("record isolation = loadouts=%d", len(recordState.GetAggregate().GetLoadouts()))
	}
	if err := os.WriteFile(path, []byte(`{"schemaVersion":1,"loadouts":[`), 0o600); err != nil {
		t.Fatal(err)
	}
	documentRestart := restartModelAssetServiceForTest(t, svc.stateStorePath, svc.localModelsPath)
	documentState, err := documentRestart.GetMachineLoadouts(context.Background(), &runtimev1.GetMachineLoadoutsRequest{})
	if err != nil {
		t.Fatal(err)
	}
	assets, err := documentRestart.ListModelAssets(context.Background(), &runtimev1.ListModelAssetsRequest{})
	if err != nil {
		t.Fatal(err)
	}
	if len(documentState.GetAggregate().GetLoadouts()) != 0 || len(assets.GetAssets()) != 1 {
		t.Fatalf("document isolation = loadouts=%d assets=%d", len(documentState.GetAggregate().GetLoadouts()), len(assets.GetAssets()))
	}
}

func TestLoadoutStoreRejectsNonCanonicalPersistedRow(t *testing.T) {
	svc, asset := loadoutEmbeddingFixture(t)
	first := commitLoadoutForTest(t, svc, context.Background(), prepareEmbeddingLoadoutForTest(t, svc, context.Background(), "", "canonical-a", asset).GetPrepareId(), false)
	second := commitLoadoutForTest(t, svc, context.Background(), prepareEmbeddingLoadoutForTest(t, svc, context.Background(), "", "canonical-b", asset).GetPrepareId(), false)
	path := filepath.Join(filepath.Dir(svc.stateStorePath), loadoutStoreFileName)
	payload, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	var document map[string]any
	if err := json.Unmarshal(payload, &document); err != nil {
		t.Fatal(err)
	}
	for _, raw := range document["loadouts"].([]any) {
		row := raw.(map[string]any)
		if row["loadout_id"] == first.GetLoadoutId() {
			row["display_name"] = "  canonical-a  "
		}
	}
	poisoned, _ := json.Marshal(document)
	if err := os.WriteFile(path, poisoned, 0o600); err != nil {
		t.Fatal(err)
	}

	restarted := restartModelAssetServiceForTest(t, svc.stateStorePath, svc.localModelsPath)
	state, err := restarted.GetMachineLoadouts(context.Background(), &runtimev1.GetMachineLoadoutsRequest{})
	if err != nil {
		t.Fatal(err)
	}
	loadouts := state.GetAggregate().GetLoadouts()
	if len(loadouts) != 1 || loadouts[0].GetLoadoutId() != second.GetLoadoutId() {
		t.Fatalf("non-canonical row isolation = loadouts=%+v", loadouts)
	}
}

func TestLoadoutBlockedValidationDominatesLaterUnresolvedAxis(t *testing.T) {
	svc := newLoadoutTestService(t, t.TempDir())
	contentID := "sha256:" + strings.Repeat("a", 64)
	loadout := &runtimev1.Loadout{ModelAxes: []*runtimev1.LoadoutModelAxis{
		{SlotId: "blocked", ModelAssetId: "missing", ExpectedContentId: contentID},
		{SlotId: "unresolved"},
	}}
	requirements := []*runtimev1.LocalCapabilityRequirement{
		{RequirementId: "blocked"},
		{RequirementId: "unresolved"},
	}
	result, validationErr := svc.validateLoadoutWithAxisResolver(context.Background(), loadout, capabilitydriver.LlamaTextDriver{}, requirements,
		func(_ *runtimev1.Loadout, _ capabilitydriver.Driver, requirement *runtimev1.LocalCapabilityRequirement, _ *runtimev1.LoadoutModelAxis) (resolvedLoadoutAxis, runtimev1.ReasonCode, error) {
			if requirement.GetRequirementId() == "blocked" {
				return resolvedLoadoutAxis{}, runtimev1.ReasonCode_AI_LOADOUT_MODEL_ASSET_NOT_FOUND, nil
			}
			return resolvedLoadoutAxis{}, runtimev1.ReasonCode_REASON_CODE_UNSPECIFIED, nil
		})
	if validationErr != nil {
		t.Fatal(validationErr)
	}
	if result.state != runtimev1.LoadoutValidationState_LOADOUT_VALIDATION_STATE_BLOCKED {
		t.Fatalf("validation state = %s, reasons=%v", result.state, result.reasons)
	}
	if len(result.reasons) != 2 || result.reasons[0] != runtimev1.ReasonCode_AI_LOADOUT_MODEL_ASSET_NOT_FOUND || result.reasons[1] != runtimev1.ReasonCode_AI_LOADOUT_NOT_CONFIGURED {
		t.Fatalf("validation reasons = %v", result.reasons)
	}
	applyLoadoutValidation(loadout, result)
	if got := loadout.GetModelAxes()[0].GetReasons(); len(got) != 1 || got[0] != runtimev1.ReasonCode_AI_LOADOUT_MODEL_ASSET_NOT_FOUND {
		t.Fatalf("blocked axis reasons = %v, want only AI_LOADOUT_MODEL_ASSET_NOT_FOUND", got)
	}
	if got := loadout.GetModelAxes()[1].GetReasons(); len(got) != 1 || got[0] != runtimev1.ReasonCode_AI_LOADOUT_NOT_CONFIGURED {
		t.Fatalf("unresolved axis reasons = %v, want only AI_LOADOUT_NOT_CONFIGURED", got)
	}
}

func TestApplyLoadoutValidationProjectsOptionalConditionalAbsence(t *testing.T) {
	mainRequirement := &runtimev1.LocalCapabilityRequirement{
		RequirementId: "main", Presence: runtimev1.LocalCapabilityRequirementPresence_LOCAL_CAPABILITY_REQUIREMENT_PRESENCE_REQUIRED,
	}
	conditionalRequirement := &runtimev1.LocalCapabilityRequirement{
		RequirementId:       "projector",
		Presence:            runtimev1.LocalCapabilityRequirementPresence_LOCAL_CAPABILITY_REQUIREMENT_PRESENCE_OPTIONAL_CONDITIONAL,
		ConditionalFeatures: []string{"input.image"},
	}
	mainAxis := &runtimev1.LoadoutModelAxis{SlotId: "main", ModelAssetId: "main-asset", ExpectedContentId: "sha256:" + strings.Repeat("a", 64)}
	conditionalAxis := &runtimev1.LoadoutModelAxis{SlotId: "projector"}
	loadout := &runtimev1.Loadout{
		ImplementationSupportedFeatures: []string{"input.image"},
		ModelAxes:                       []*runtimev1.LoadoutModelAxis{mainAxis, conditionalAxis},
	}
	validation := loadoutValidationResult{
		state:        runtimev1.LoadoutValidationState_LOADOUT_VALIDATION_STATE_CONFIGURED,
		axes:         []resolvedLoadoutAxis{{slot: mainAxis, requirement: mainRequirement}},
		requirements: []*runtimev1.LocalCapabilityRequirement{mainRequirement, conditionalRequirement},
		axisReasons:  map[string][]runtimev1.ReasonCode{},
	}
	validation.configuredFeatures = deriveConfiguredLoadoutFeatures(loadout.GetImplementationSupportedFeatures(), validation.requirements, validation)
	applyLoadoutValidation(loadout, validation)
	if loadout.GetValidationState() != runtimev1.LoadoutValidationState_LOADOUT_VALIDATION_STATE_CONFIGURED || len(loadout.GetConfiguredFeatures()) != 0 {
		t.Fatalf("optional absence invalidated base Loadout or configured its feature: %+v", loadout)
	}
	if conditionalAxis.GetPresence() != runtimev1.LocalCapabilityRequirementPresence_LOCAL_CAPABILITY_REQUIREMENT_PRESENCE_OPTIONAL_CONDITIONAL ||
		conditionalAxis.GetResolution() != runtimev1.LocalCapabilityRequirementResolution_LOCAL_CAPABILITY_REQUIREMENT_RESOLUTION_NOT_CONFIGURED ||
		len(conditionalAxis.GetReasons()) != 0 || strings.Join(conditionalAxis.GetConditionalFeatures(), ",") != "input.image" {
		t.Fatalf("optional absent axis projection = %+v", conditionalAxis)
	}

	conditionalAxis.ModelAssetId = "projector-asset"
	conditionalAxis.ExpectedContentId = "sha256:" + strings.Repeat("b", 64)
	validation.axes = append(validation.axes, resolvedLoadoutAxis{slot: conditionalAxis, requirement: conditionalRequirement})
	validation.configuredFeatures = deriveConfiguredLoadoutFeatures(loadout.GetImplementationSupportedFeatures(), validation.requirements, validation)
	applyLoadoutValidation(loadout, validation)
	if strings.Join(loadout.GetConfiguredFeatures(), ",") != "input.image" ||
		conditionalAxis.GetResolution() != runtimev1.LocalCapabilityRequirementResolution_LOCAL_CAPABILITY_REQUIREMENT_RESOLUTION_CONFIGURED {
		t.Fatalf("configured optional axis projection = loadout:%+v axis:%+v", loadout, conditionalAxis)
	}
}

func TestListLoadoutRecipesProjectsSpeechCatalogAndCustody(t *testing.T) {
	setLocalRuntimePlatformForTest(t, "darwin", "arm64")
	setManagedImageHostForTest(t, "Apple M4 Max")
	previousProbeRAM := localRuntimeProbeRAM
	localRuntimeProbeRAM = func() (int64, int64) { return 128 << 30, 96 << 30 }
	t.Cleanup(func() { localRuntimeProbeRAM = previousProbeRAM })
	svc := newLoadoutTestService(t, t.TempDir())
	list := func(contract string) []*runtimev1.LoadoutRecipeDescriptor {
		t.Helper()
		response, err := svc.ListLoadoutRecipes(context.Background(), &runtimev1.ListLoadoutRecipesRequest{CapabilityContract: contract})
		if err != nil {
			t.Fatalf("ListLoadoutRecipes(%q): %v", contract, err)
		}
		return response.GetRecipes()
	}

	all := list("")
	if len(all) != 137 {
		t.Fatalf("all Loadout recipes = %d, want 137", len(all))
	}
	byID := make(map[string]*runtimev1.LoadoutRecipeDescriptor, len(all))
	for _, recipe := range all {
		byID[recipe.GetRecipeId()] = recipe
	}
	if recipe := byID[capabilitydriver.LlamaRerankRecipeID]; recipe == nil || recipe.GetCapabilityContract() != "text.rerank" || len(recipe.GetSlots()) != 1 || recipe.GetSlots()[0].GetSlotId() != capabilitydriver.RerankerGGUFSlot {
		t.Fatal("local document reranking recipe is missing its classifier")
	}
	for _, driver := range []capabilitydriver.DocumentDriver{capabilitydriver.LayoutDriver, capabilitydriver.OCRDriver} {
		recipe := byID[driver.Recipe]
		if recipe == nil || recipe.GetCapabilityContract() != driver.Contract || len(recipe.GetSlots()) != 1 {
			t.Fatalf("document page recipe %s is missing its model slot", driver.Recipe)
		}
	}
	if recipe := byID["mediapipe-hands.onnx-cpu.v1"]; recipe == nil || recipe.GetCapabilityContract() != capabilitydriver.HandLandmarksContract || len(recipe.GetSlots()) != 2 {
		t.Fatal("hand analysis must project both the palm and landmark models")
	}
	if recipe := byID["deepbump.onnx-cpu.v1"]; recipe == nil || recipe.GetCapabilityContract() != capabilitydriver.MaterialNormalsContract || len(recipe.GetSlots()) != 1 {
		t.Fatal("normal maps must project their material model")
	}
	if recipe := byID[capabilitydriver.StableDiffusionFlux3KleinRecipeID]; recipe == nil || recipe.GetCapabilityContract() != "image.generate" || len(recipe.GetSlots()) != 3 {
		t.Fatal("FLUX3 Klein independent main, encoder and VAE slots missing")
	}
	if recipe := byID[capabilitydriver.StableDiffusionQwenImage21RecipeID]; recipe == nil ||
		len(recipe.GetSlots()) != 3 || recipe.GetApplicability() != runtimev1.LocalRecommendationApplicability_LOCAL_RECOMMENDATION_APPLICABILITY_UNSUPPORTED {
		t.Fatalf("Windows-only Qwen Image 2.1 must expose three slots and report unsupported on macOS: %+v", recipe)
	}
	if recipe := byID[capabilitydriver.SherpaSpeakerEmbedRecipeID]; recipe == nil || recipe.GetCapabilityContract() != capabilitydriver.SpeakerEmbedContract || len(recipe.GetSlots()) != 1 || recipe.GetImplementation().GetDriverId() != capabilitydriver.SherpaSpeakerEmbedDriverID {
		t.Fatal("speaker representation recipe lost its exact single encoder projection")
	}
	for _, id := range []string{capabilitydriver.HyperSwapImageRecipeID, capabilitydriver.HyperSwapVideoRecipeID} {
		if recipe := byID[id]; recipe == nil || recipe.GetImplementation().GetDriverId() != capabilitydriver.HyperSwapDriverID || len(recipe.GetSlots()) != 3 {
			t.Fatalf("HyperSwap recipe %s missing exact three-slot projection", id)
		}
	}
	for _, id := range []string{capabilitydriver.SpleeterRecipe2, capabilitydriver.SpleeterRecipe4} {
		if recipe := byID[id]; recipe == nil || recipe.GetImplementation().GetDriverId() != capabilitydriver.SpleeterDriverID {
			t.Fatalf("Spleeter recipe %s missing or mismatched", id)
		}
	}
	if byID["basic-pitch.python-cpu.v1"] != nil {
		t.Fatal("retired Python Basic Pitch recipe is still listed")
	}
	basicPitchORT := byID[capabilitydriver.BasicPitchRecipeID]
	if basicPitchORT == nil || basicPitchORT.GetApplicability() == runtimev1.LocalRecommendationApplicability_LOCAL_RECOMMENDATION_APPLICABILITY_UNSUPPORTED ||
		basicPitchORT.GetImplementation().GetDriverDialect() != capabilitydriver.BasicPitchDriverDialect || len(basicPitchORT.GetSlots()) != 1 || basicPitchORT.GetSlots()[0].GetSlotId() != capabilitydriver.BasicPitchRequirementID {
		t.Fatalf("native ORT Basic Pitch is missing its admitted macOS projection: %+v", basicPitchORT)
	}
	groundingDino := byID[capabilitydriver.GroundingDinoRecipeID]
	if groundingDino == nil || groundingDino.GetApplicability() != runtimev1.LocalRecommendationApplicability_LOCAL_RECOMMENDATION_APPLICABILITY_UNSUPPORTED || len(groundingDino.GetSlots()) != 1 {
		t.Fatalf("Windows-only Grounding DINO must remain visible but unsupported on macOS: %+v", groundingDino)
	}
	transformer := byID[capabilitydriver.SpacyTrfRecipeID]
	if transformer == nil || len(transformer.GetSlots()) != 1 || transformer.GetSlots()[0].GetSlotId() != capabilitydriver.SpacyModelSlot ||
		transformer.GetImplementation().GetDriverDialect() != capabilitydriver.SpacyTrfDriverDialect {
		t.Fatalf("English transformer annotation must retain its own recipe and model slot: %+v", transformer)
	}
	for _, id := range []string{capabilitydriver.SpacyTrfGermanRecipeID, capabilitydriver.SpacyTrfChineseRecipeID} {
		recipe := byID[id]
		if recipe == nil || recipe.GetImplementation().GetDriverDialect() != capabilitydriver.SpacyTrfDriverDialect || len(recipe.GetSlots()) != 1 ||
			recipe.GetApplicability() == runtimev1.LocalRecommendationApplicability_LOCAL_RECOMMENDATION_APPLICABILITY_SUPPORTED {
			t.Fatalf("unmeasured transformer projected a supported recipe: %+v", recipe)
		}
	}
	qwenEmbedding := byID[capabilitydriver.LlamaQwen3EmbedRecipeID]
	if qwenEmbedding == nil || len(qwenEmbedding.GetSlots()) != 1 ||
		qwenEmbedding.GetSlots()[0].GetSlotId() != capabilitydriver.EmbeddingGGUFRequirementID {
		t.Fatalf("Qwen3 embedding recipe must project one exact model slot: %+v", qwenEmbedding)
	}
	whisper := byID[capabilitydriver.FasterWhisperRecipeID]
	library := byID[capabilitydriver.Qwen3VoiceLibraryRecipeID]
	if library == nil || len(library.GetSlots()) != 2 || library.GetSlots()[0].GetSlotId() != capabilitydriver.Qwen3VoiceLibraryBaseRequirementID || library.GetSlots()[1].GetSlotId() != capabilitydriver.Qwen3VoiceLibraryDesignRequirementID || !slices.Equal(library.GetImplementationSupportedFeatures(), []string{"input.audio", "input.text"}) {
		t.Fatalf("voice library must expose both models and source features: %+v", library)
	}
	for _, slot := range library.GetSlots() {
		if slot.GetPresence() != runtimev1.LocalCapabilityRequirementPresence_LOCAL_CAPABILITY_REQUIREMENT_PRESENCE_REQUIRED || len(slot.GetOffers()) == 0 {
			t.Fatalf("voice library required model offer is missing: %+v", slot)
		}
	}
	if whisper == nil || len(whisper.GetSlots()) != 2 || whisper.GetSlots()[1].GetSlotId() != capabilitydriver.FasterWhisperVADRequirementID || whisper.GetSlots()[1].GetPresence() != runtimev1.LocalCapabilityRequirementPresence_LOCAL_CAPABILITY_REQUIREMENT_PRESENCE_REQUIRED {
		t.Fatalf("Whisper transcription must expose captured VAD: %+v", whisper)
	}
	aligned := byID[capabilitydriver.Qwen3ASRAlignedRecipeID]
	if aligned == nil || len(aligned.GetSlots()) != 2 || aligned.GetSlots()[0].GetSlotId() != capabilitydriver.Qwen3ASRModelRequirementID || aligned.GetSlots()[1].GetSlotId() != capabilitydriver.Qwen3ASRAlignerRequirementID || aligned.GetSlots()[1].GetPresence() != runtimev1.LocalCapabilityRequirementPresence_LOCAL_CAPABILITY_REQUIREMENT_PRESENCE_REQUIRED {
		t.Fatalf("aligned transcription must expose both required model slots: %+v", aligned)
	}
	for _, recipeID := range []string{
		capabilitydriver.LlamaGenericGGUFRecipeID,
		capabilitydriver.LlamaEmbedGGUFRecipeID,
		capabilitydriver.LocateAnythingRecipeID,
		capabilitydriver.InsightFaceRecipeID,
		capabilitydriver.StableDiffusionQwenImageRecipeID,
		capabilitydriver.StableDiffusionQwenImageEditRecipeID,
		"z-image",
		"ideogram4",
		capabilitydriver.StableDiffusionVideoRecipeID,
	} {
		if byID[recipeID] == nil {
			t.Fatalf("existing Loadout recipe %q regressed", recipeID)
		}
	}
	genericRecipe := byID[capabilitydriver.LlamaGenericGGUFRecipeID]
	if !slices.Equal(genericRecipe.GetImplementationSupportedFeatures(), []string{"input.image"}) || len(genericRecipe.GetSlots()) != 2 ||
		genericRecipe.GetSlots()[0].GetSlotId() != capabilitydriver.MainGGUFRequirementID ||
		genericRecipe.GetSlots()[0].GetPresence() != runtimev1.LocalCapabilityRequirementPresence_LOCAL_CAPABILITY_REQUIREMENT_PRESENCE_REQUIRED ||
		genericRecipe.GetSlots()[1].GetSlotId() != capabilitydriver.CompanionMMProjRequirementID ||
		genericRecipe.GetSlots()[1].GetPresence() != runtimev1.LocalCapabilityRequirementPresence_LOCAL_CAPABILITY_REQUIREMENT_PRESENCE_OPTIONAL_CONDITIONAL ||
		!slices.Equal(genericRecipe.GetSlots()[1].GetConditionalFeatures(), []string{"input.image"}) {
		t.Fatalf("production unified llama v3 recipe projection = %+v", genericRecipe)
	}
	for _, retiredID := range []string{
		"llama.text-generate.gemma-4-e2b-it.v1",
		"llama.text-generate.gemma-4-26b-a4b-it.v1",
		"llama.text-generate.gemma4.v1",
		"llama.text-generate.qwen35-4b.v1",
		"llama.text-generate.qwen35-4b-vision.v1",
		"llama.text-generate.qwen38-27b.v1",
		"llama.text-generate.lfm3-1.7b.v1",
		"llama.text-generate.inkling2-mini.v1",
	} {
		if byID[retiredID] != nil {
			t.Fatalf("retired llama text recipe remained registered: %q", retiredID)
		}
	}
	video := list(capabilitydriver.StableDiffusionVideoCapabilityContract)
	if len(video) != 3 || len(byID[capabilitydriver.HyperFlowH3VideoRecipeID].GetSlots()) != 5 || len(byID[capabilitydriver.StableDiffusionVideoRecipeID].GetSlots()) != 5 || len(byID[capabilitydriver.Wan22VideoRecipeID].GetSlots()) != 3 || byID[capabilitydriver.Wan22VideoRecipeID].GetApplicability() != runtimev1.LocalRecommendationApplicability_LOCAL_RECOMMENDATION_APPLICABILITY_UNSUPPORTED || byID[capabilitydriver.HyperFlowH3VideoRecipeID].GetApplicability() != runtimev1.LocalRecommendationApplicability_LOCAL_RECOMMENDATION_APPLICABILITY_SUPPORTED {
		t.Fatalf("video recipes = %+v", video)
	}
	video = []*runtimev1.LoadoutRecipeDescriptor{byID[capabilitydriver.StableDiffusionVideoRecipeID]}
	if video[0].GetApplicability() != runtimev1.LocalRecommendationApplicability_LOCAL_RECOMMENDATION_APPLICABILITY_UNSUPPORTED {
		t.Fatalf("Apple Silicon must report MiniMax-H3 video as unsupported: %+v", video[0])
	}
	if _, err := svc.PrepareLoadout(context.Background(), &runtimev1.PrepareLoadoutRequest{
		CapabilityContract: capabilitydriver.StableDiffusionVideoCapabilityContract,
		RecipeId:           capabilitydriver.StableDiffusionVideoRecipeID,
		DisplayName:        "MiniMax-H3 video on Apple Silicon",
	}); grpcReasonForTest(err) != runtimev1.ReasonCode_AI_LOADOUT_DRIVER_UNAVAILABLE {
		t.Fatalf("Apple Silicon admitted MiniMax-H3 video preparation: %v", err)
	}
	for index, slotID := range []string{
		capabilitydriver.StableDiffusionVideoFL2VARequirementID,
		capabilitydriver.StableDiffusionVideoRef2VARequirementID,
		capabilitydriver.StableDiffusionVideoEncoderRequirementID,
		capabilitydriver.StableDiffusionVideoVAERequirementID,
		capabilitydriver.StableDiffusionAudioVAERequirementID,
	} {
		slot := video[0].GetSlots()[index]
		if slot.GetSlotId() != slotID {
			t.Fatalf("video slot[%d] = %+v", index, video[0].GetSlots()[index])
		}
		for _, offer := range slot.GetOffers() {
			if offer.GetCandidate().GetOfferRef() == "" || offer.GetApplicability() == runtimev1.LocalRecommendationApplicability_LOCAL_RECOMMENDATION_APPLICABILITY_UNSPECIFIED {
				t.Fatalf("video slot[%d] offer = %+v", index, offer)
			}
		}
	}
	music := list(capabilitydriver.MiniMaxMusic3CapabilityContract)
	if len(music) != 2 {
		t.Fatalf("music recipes = %+v", music)
	}
	for _, expected := range []struct{ recipe, implementation, content string }{
		{capabilitydriver.MiniMaxMusic3RecipeID, capabilitydriver.MiniMaxMusic3ImplementationID, capabilitydriver.MiniMaxMusic3VerifiedContentID},
		{capabilitydriver.YuE2RecipeID, capabilitydriver.YuE2ImplementationID, capabilitydriver.YuE2VerifiedContentID},
	} {
		item := byID[expected.recipe]
		if item == nil || item.GetImplementation().GetImplementationId() != expected.implementation || len(item.GetSlots()) != 1 || item.GetSlots()[0].GetSlotId() != "music.bundle" {
			t.Fatalf("music recipe missing: %s", expected.recipe)
		}
		metadata, ok := svc.localProviderCatalog.LoadoutRecipe(expected.recipe)
		if !ok || len(metadata.SlotMetadata) != 1 || len(metadata.SlotMetadata[0].RecommendedContentIDs) != 1 || metadata.SlotMetadata[0].RecommendedContentIDs[0] != expected.content {
			t.Fatalf("music catalog digest drift: %s %+v", expected.recipe, metadata)
		}
	}

	synthesize := list(capabilitydriver.AudioSynthesizeContract)
	transcribe := list(capabilitydriver.AudioTranscribeContract)
	voiceCreate := list(capabilitydriver.VoiceCreateContract)
	if len(synthesize) != 33 || len(transcribe) != 16 || len(voiceCreate) != 27 {
		t.Fatalf("speech capability filters = synthesize:%d transcribe:%d voice.create:%d, want 33/16/27", len(synthesize), len(transcribe), len(voiceCreate))
	}
	for _, registration := range append(capabilitydriver.AudioCppSpeechRegistrations(), capabilitydriver.AudioCppReferenceVoiceRegistrations()...) {
		recipe := byID[registration.RecipeID]
		if recipe == nil || recipe.GetCapabilityContract() != registration.CapabilityContract || recipe.GetImplementation().GetImplementationId() != registration.Identity.ImplementationID || recipe.GetImplementation().GetDriverId() != registration.Identity.DriverID || recipe.GetImplementation().GetDriverDialect() != registration.Identity.DriverDialect {
			t.Fatalf("audio.cpp recipe %q = %+v", registration.RecipeID, recipe)
		}
	}
	for _, recipeID := range []string{"voxcpm2", "qwen3-tts-customvoice", capabilitydriver.Qwen3TTSAudioCppRecipeID, "qwen3-tts-base", "qwen3-tts-voicedesign"} {
		recipe := byID[recipeID]
		wantRevision := "1"
		if recipeID == capabilitydriver.VoxCPMRecipeID {
			wantRevision = "3"
		}
		if recipe == nil || recipe.GetRevision() != wantRevision || recipe.GetCapabilityContract() != capabilitydriver.AudioSynthesizeContract || len(recipe.GetSlots()) != 1 || recipe.GetSlots()[0].GetSlotId() != "tts.model" || len(recipe.GetImplementationSupportedFeatures()) != 0 || len(recipe.GetDefaultOptions().GetFields()) != 0 || recipe.GetSlots()[0].GetPresence() != runtimev1.LocalCapabilityRequirementPresence_LOCAL_CAPABILITY_REQUIREMENT_PRESENCE_REQUIRED || len(recipe.GetSlots()[0].GetConditionalFeatures()) != 0 {
			t.Fatalf("synthesis recipe %q = %+v", recipeID, recipe)
		}
	}
	qwenAudioCpp := byID[capabilitydriver.Qwen3TTSAudioCppRecipeID]
	if qwenAudioCpp.GetImplementation().GetImplementationId() != capabilitydriver.Qwen3TTSAudioCppImplementationID || qwenAudioCpp.GetImplementation().GetDriverId() != capabilitydriver.Qwen3TTSAudioCppDriverID {
		t.Fatalf("Qwen audio.cpp recipe = %+v", qwenAudioCpp)
	}
	rawQwenAudioCpp, ok := svc.localProviderCatalog.LoadoutRecipe(capabilitydriver.Qwen3TTSAudioCppRecipeID)
	if !ok || len(rawQwenAudioCpp.SlotMetadata) != 1 {
		t.Fatalf("raw Qwen audio.cpp recipe = %+v", rawQwenAudioCpp)
	}
	_, recommendedOnHost := svc.localProviderCatalog.RecommendVariantForHost(
		rawQwenAudioCpp.SlotMetadata[0].RecommendedVariantIDs,
		collectDeviceProfile(context.Background()),
	)
	projectedOffers := qwenAudioCpp.GetSlots()[0].GetOffers()
	if recommendedOnHost {
		if len(projectedOffers) == 0 || projectedOffers[0].GetCandidate().GetOfferRef() == "" {
			t.Fatalf("host-compatible Qwen audio.cpp recommendation = %+v", qwenAudioCpp)
		}
	} else if len(projectedOffers) > 0 && projectedOffers[0].GetApplicability() == runtimev1.LocalRecommendationApplicability_LOCAL_RECOMMENDATION_APPLICABILITY_SUPPORTED {
		t.Fatalf("host-incompatible Qwen audio.cpp recommendation was marked supported: %+v", qwenAudioCpp)
	}
	for _, recipeID := range []string{"qwen3-asr", "qwen3-asr-transformers"} {
		recipe := byID[recipeID]
		if recipe == nil || recipe.GetRevision() != "1" || recipe.GetCapabilityContract() != capabilitydriver.AudioTranscribeContract || len(recipe.GetSlots()) != 1 || recipe.GetSlots()[0].GetSlotId() != "stt.model" || len(recipe.GetImplementationSupportedFeatures()) != 0 || len(recipe.GetDefaultOptions().GetFields()) != 0 || recipe.GetSlots()[0].GetPresence() != runtimev1.LocalCapabilityRequirementPresence_LOCAL_CAPABILITY_REQUIREMENT_PRESENCE_REQUIRED || len(recipe.GetSlots()[0].GetConditionalFeatures()) != 0 {
			t.Fatalf("transcription recipe %q = %+v", recipeID, recipe)
		}
	}
	for _, test := range []struct {
		recipeID string
		feature  string
		variant  string
	}{
		{recipeID: capabilitydriver.Qwen3VoiceCloneRecipeID, feature: "input.audio", variant: "local.voice.qwen3-tts-base-0.6b.safetensors"},
		{recipeID: capabilitydriver.Qwen3VoiceDesignRecipeID, feature: "input.text", variant: "local.voice.qwen3-tts-voicedesign-1.7b.safetensors"},
	} {
		recipe := byID[test.recipeID]
		if recipe == nil || recipe.GetRevision() != "1" || recipe.GetCapabilityContract() != capabilitydriver.VoiceCreateContract ||
			len(recipe.GetSlots()) != 1 || recipe.GetSlots()[0].GetSlotId() != capabilitydriver.Qwen3VoiceCreateModelRequirementID ||
			len(recipe.GetImplementationSupportedFeatures()) != 1 || recipe.GetImplementationSupportedFeatures()[0] != test.feature ||
			recipe.GetSlots()[0].GetPresence() != runtimev1.LocalCapabilityRequirementPresence_LOCAL_CAPABILITY_REQUIREMENT_PRESENCE_REQUIRED || len(recipe.GetSlots()[0].GetConditionalFeatures()) != 0 ||
			len(recipe.GetSlots()[0].GetOffers()) == 0 || recipe.GetSlots()[0].GetOffers()[0].GetCandidate().GetOfferRef() == "" {
			t.Fatalf("voice.create recipe %q = %+v", test.recipeID, recipe)
		}
	}
	voxcpm := byID["voxcpm2"]
	if len(voxcpm.GetCustody()) != 0 {
		t.Fatalf("VoxCPM custody = %+v, want empty", voxcpm.GetCustody())
	}
	contract := voxcpm.GetSlots()[0].GetModelContract().AsMap()
	backendContracts, _ := contract["backend_contracts"].(map[string]any)
	standardContract, _ := backendContracts[capabilitydriver.VoxCPMBackendStandard].(map[string]any)
	mlxContract, _ := backendContracts[capabilitydriver.VoxCPMBackendMLX].(map[string]any)
	if contract["format"] != "safetensors" || contract["architecture"] != "voxcpm2" || contract["artifact_role"] != "tts_model" ||
		standardContract["tensor_contract"] != "voxcpm2-main-v1" || mlxContract["tensor_contract"] != "voxcpm2-mlx-bundle-v1" {
		t.Fatalf("VoxCPM Model Contract = %+v", contract)
	}
	gotRecommendation := voxcpm.GetSlots()[0].GetOffers()
	if len(gotRecommendation) == 0 {
		t.Fatalf("VoxCPM host-projected recommendation = %v", gotRecommendation)
	}
	if gotRecommendation[0].GetCandidate().GetOfferRef() == "" ||
		gotRecommendation[0].GetApplicability() != runtimev1.LocalRecommendationApplicability_LOCAL_RECOMMENDATION_APPLICABILITY_SUPPORTED {
		t.Fatalf("VoxCPM first host-ranked recommendation = %v", gotRecommendation[0])
	}
	for _, recipeID := range []string{"voxcpm2", "qwen3-tts-customvoice", capabilitydriver.Qwen3TTSAudioCppRecipeID, "qwen3-tts-base", "qwen3-tts-voicedesign", capabilitydriver.Qwen3VoiceCloneRecipeID, capabilitydriver.Qwen3VoiceDesignRecipeID, "qwen3-asr", "qwen3-asr-transformers"} {
		if len(byID[recipeID].GetCustody()) != 0 {
			t.Fatalf("recipe %q unexpectedly projects custody", recipeID)
		}
	}
}

func TestCatalogLoadoutRecipeSlotValidatorUsesLiveDriverProjection(t *testing.T) {
	local, err := catalog.LoadBuiltInLocalProviderCatalog()
	if err != nil {
		t.Fatal(err)
	}
	registry := capabilitydriver.NewProductionRegistry()
	project := func(recipe catalog.LocalLoadoutRecipe) ([]string, error) {
		driver, reason := registry.Resolve(recipe.CapabilityContract, capabilitydriver.Identity{ImplementationID: recipe.ImplementationID, DriverID: recipe.DriverID, DriverDialect: recipe.DriverDialect})
		if reason != 0 {
			return nil, errors.New(reason.String())
		}
		recipeDriver, ok := driver.(capabilitydriver.RecipeDriver)
		if !ok {
			return nil, errors.New("Driver does not support recipe projection")
		}
		options, _ := structpb.NewStruct(recipe.DefaultOptions)
		features, reason := recipeDriver.ImplementationSupportedFeatures(recipe.RecipeID)
		if reason != 0 || !stableStringSetsEqual(features, recipe.SupportedFeatures) {
			return nil, errors.New("catalog supported_features do not match Driver declaration")
		}
		requirements, reason := recipeDriver.ProjectRecipe(recipe.RecipeID, options, features)
		if reason != 0 {
			return nil, errors.New(reason.String())
		}
		ids := make([]string, 0, len(requirements))
		for _, requirement := range requirements {
			ids = append(ids, requirement.GetRequirementId())
		}
		return ids, nil
	}
	if err := local.ValidateLoadoutRecipeSlots(project); err != nil {
		t.Fatalf("exact catalog: %v", err)
	}
	if err := local.ValidateLoadoutRecipeSlots(func(recipe catalog.LocalLoadoutRecipe) ([]string, error) {
		ids, err := project(recipe)
		return append(ids, "missing.from.metadata"), err
	}); err == nil {
		t.Fatal("missing metadata slot was admitted")
	}
	if err := local.ValidateLoadoutRecipeSlots(func(recipe catalog.LocalLoadoutRecipe) ([]string, error) { return nil, nil }); err == nil {
		t.Fatal("extra metadata slot was admitted")
	}
	if err := local.ValidateLoadoutRecipeSlots(func(recipe catalog.LocalLoadoutRecipe) ([]string, error) {
		ids, err := project(recipe)
		if len(ids) > 0 {
			ids = append(ids, ids[0])
		}
		return ids, err
	}); err == nil {
		t.Fatal("duplicate Driver slot was admitted")
	}
}

func TestModelAssetFormatProbeLimitUsesDriverScopedGGUFMetadataBudget(t *testing.T) {
	driver := capabilitydriver.LlamaTextDriver{}
	large, ok := modelAssetFormatProbeLimit(driver, capabilitydriver.ModelAssetFormatProbeInput{
		RecipeID:      capabilitydriver.LlamaGenericGGUFRecipeID,
		RequirementID: capabilitydriver.MainGGUFRequirementID,
		RelativePath:  "model.gguf_file", Entry: true,
	})
	if !ok || large != capabilitydriver.MaxDriverAssetFormatProbeBytes {
		t.Fatalf("unified llama v3 main probe budget = (%d, %v)", large, ok)
	}
	ordinary, ok := modelAssetFormatProbeLimit(capabilitydriver.LlamaEmbedDriver{}, capabilitydriver.ModelAssetFormatProbeInput{
		RecipeID:      capabilitydriver.LlamaEmbedGGUFRecipeID,
		RequirementID: capabilitydriver.EmbeddingGGUFRequirementID,
		RelativePath:  "embedding.gguf", Entry: true,
	})
	if !ok || ordinary != capabilitydriver.MaxDriverAssetFormatProbeBytes {
		t.Fatalf("ordinary probe budget = (%d, %v)", ordinary, ok)
	}
}

func TestProjectRecipeUsesDriverFeatureDeclarationAndRejectsCatalogDrift(t *testing.T) {
	svc := newLoadoutTestService(t, t.TempDir())
	recipe, ok := svc.localProviderCatalog.LoadoutRecipe(capabilitydriver.Qwen3VoiceCloneRecipeID)
	if !ok {
		t.Fatal("voice clone recipe is unavailable")
	}
	identity := (&capabilitydriver.Identity{
		ImplementationID: recipe.ImplementationID, DriverID: recipe.DriverID, DriverDialect: recipe.DriverDialect,
	}).Proto()
	_, requirements, features, err := svc.projectRecipe(
		recipe.RecipeID, recipe.CapabilityContract, identity, &structpb.Struct{}, []string{"input.audio"},
	)
	if err != nil || len(requirements) != 1 || !slices.Equal(features, []string{"input.audio"}) {
		t.Fatalf("Driver feature projection = requirements:%+v features:%v err:%v", requirements, features, err)
	}
	_, _, _, err = svc.projectRecipe(
		recipe.RecipeID, recipe.CapabilityContract, identity, &structpb.Struct{}, []string{"input.text"},
	)
	if grpcReasonForTest(err) != runtimev1.ReasonCode_AI_LOADOUT_DRIVER_UNAVAILABLE {
		t.Fatalf("catalog feature drift was admitted: %v", err)
	}
}

type failingLoadoutStore struct{ err error }

func (store failingLoadoutStore) Load() ([]*runtimev1.Loadout, []*runtimev1.LoadoutSelection, map[string]string, error) {
	return nil, nil, nil, store.err
}
func (store failingLoadoutStore) Save([]*runtimev1.Loadout, []*runtimev1.LoadoutSelection, map[string]string) error {
	return store.err
}

func loadoutEmbeddingFixture(t *testing.T) (*Service, *runtimev1.ModelAssetRecord) {
	t.Helper()
	// Admission tests need a supported Loadout host regardless of the test runner.
	setLocalRuntimePlatformForTest(t, "darwin", "arm64")
	root := t.TempDir()
	svc := newLoadoutTestService(t, root)
	source := filepath.Join(root, "embedding.gguf")
	if err := os.WriteFile(source, validEmbeddingTestGGUF(), 0o600); err != nil {
		t.Fatal(err)
	}
	asset := importModelAssetForTest(t, svc, source, "Embedding test")
	seedLlamaSelectedSourcesForLoadoutTest(t, svc, root, capabilitydriver.LlamaEmbedDriver{})
	return svc, asset
}

func seedLlamaSelectedSourcesForLoadoutTest(t *testing.T, svc *Service, root string, driver capabilitydriver.Driver) {
	t.Helper()
	profile := localEnvironmentHostProfileFromDeviceProfile(collectDeviceProfile(context.Background()))
	_, consumer, ok := localEnvironmentTargetForDriver(driver, profile)
	if ok {
		nativeRoot := filepath.Join(root, "environments", "llama", engine.DefaultLlamaConfig().Version)
		nativeRecord := verifiedSelectedSourceRecordForTest(localEnvironmentSelectedSourceRecordState{
			EnvironmentKey:   localEnvironmentNativeLlamaKey(engine.DefaultLlamaConfig().Version, localEnvironmentPlatformTuple(profile)),
			DependencyFamily: localEnvironmentFamilyNativeLlama, DependencyID: "llama.cpp.package", CanonicalRoot: filepath.Join(nativeRoot, "llama-server"),
			Version: engine.DefaultLlamaConfig().Version, Hashes: map[string]string{"sha256": "test-llama-package"}, SelectedConsumers: []string{consumer}, VerifiedArtifacts: []string{filepath.Join(nativeRoot, "llama-server")},
		})
		writeSelectedSourceLocalArtifactsForTest(t, nativeRecord)
		svc.upsertLocalEnvironmentSelectedSourceRecord(nativeRecord)
		if consumer == "llama.cpp.cuda" {
			cudaRoot := filepath.Join(root, "dependencies", "cuda12")
			cudaRecord := verifiedSelectedSourceRecordForTest(localEnvironmentSelectedSourceRecordState{
				EnvironmentKey:   localEnvironmentKey(localEnvironmentFamilyCUDA, cudaUserSpaceRuntimeDependencyID, profile.HostProfileID, localEnvironmentPlatformTuple(profile), root),
				DependencyFamily: localEnvironmentFamilyCUDA, DependencyID: cudaUserSpaceRuntimeDependencyID, CanonicalRoot: cudaRoot,
				Version: "cuda_major=12", SelectedConsumers: []string{consumer}, VerifiedArtifacts: []string{filepath.Join(cudaRoot, "cublas64_12.dll")},
			})
			writeSelectedSourceLocalArtifactsForTest(t, cudaRecord)
			svc.upsertLocalEnvironmentSelectedSourceRecord(cudaRecord)
		}
	}
}

func seedStableDiffusionSelectedSourcesForLoadoutTest(t *testing.T, svc *Service, root string) {
	t.Helper()
	profile := localEnvironmentHostProfileFromDeviceProfile(collectDeviceProfile(context.Background()))
	_, consumer, ok := localEnvironmentTargetForDriver(capabilitydriver.StableDiffusionImageDriver{}, profile)
	if !ok {
		return
	}
	packageRoot := filepath.Join(root, "environments", "stable-diffusion")
	executable := "sd-cli.exe"
	archiveSHA256 := "cd62cb294132e175ca17024d997b8925888438c2d4bdb72968f61935dcdab68e" // pragma: allowlist secret
	if profile.OS == "darwin" {
		executable = "sd-cli"
		archiveSHA256 = "f354db28227615974edec21cf64df336f0312a11279fe7574f23c9d622afe226" // pragma: allowlist secret
	}
	packageRecord := verifiedSelectedSourceRecordForTest(localEnvironmentSelectedSourceRecordState{
		EnvironmentKey:   localEnvironmentKey(localEnvironmentFamilyNativeSDCPP, "stable-diffusion.cpp.package", profile.HostProfileID, localEnvironmentPlatformTuple(profile), root),
		DependencyFamily: localEnvironmentFamilyNativeSDCPP, DependencyID: "stable-diffusion.cpp.package", CanonicalRoot: packageRoot,
		Version: "master-1147-3b0426f", Hashes: map[string]string{"archive_sha256": archiveSHA256}, SelectedConsumers: []string{consumer}, VerifiedArtifacts: []string{filepath.Join(packageRoot, executable)},
	})
	writeSelectedSourceLocalArtifactsForTest(t, packageRecord)
	svc.upsertLocalEnvironmentSelectedSourceRecord(packageRecord)
	if consumer == stableDiffusionCUDAConsumerID {
		cudaRoot := filepath.Join(root, "dependencies", "cuda12-image")
		cudaRecord := verifiedSelectedSourceRecordForTest(localEnvironmentSelectedSourceRecordState{
			EnvironmentKey:   localEnvironmentKey(localEnvironmentFamilyCUDA, cudaUserSpaceRuntimeDependencyID, profile.HostProfileID, localEnvironmentPlatformTuple(profile), root),
			DependencyFamily: localEnvironmentFamilyCUDA, DependencyID: cudaUserSpaceRuntimeDependencyID, CanonicalRoot: cudaRoot,
			Version: engine.NVIDIACUDAUserSpaceRuntimeVersion, SelectedConsumers: []string{consumer}, VerifiedArtifacts: []string{filepath.Join(cudaRoot, "cublas64_12.dll")},
		})
		writeSelectedSourceLocalArtifactsForTest(t, cudaRecord)
		svc.upsertLocalEnvironmentSelectedSourceRecord(cudaRecord)
	}
}

func assertUnavailableTextBehaviorProjections(t *testing.T, values []*runtimev1.TextBehaviorCapabilityProjection) {
	t.Helper()
	if len(values) != 3 {
		t.Fatalf("text behavior projection count = %d, want 3: %+v", len(values), values)
	}
	for index, wantKind := range []runtimev1.TextBehaviorKind{
		runtimev1.TextBehaviorKind_TEXT_BEHAVIOR_KIND_TOOL_USE,
		runtimev1.TextBehaviorKind_TEXT_BEHAVIOR_KIND_REASONING,
		runtimev1.TextBehaviorKind_TEXT_BEHAVIOR_KIND_STRUCTURED_OUTPUT,
	} {
		value := values[index]
		if value.GetKind() != wantKind || !value.GetImplementationSupported() || value.GetConfigurationState() != runtimev1.TextBehaviorConfigurationState_TEXT_BEHAVIOR_CONFIGURATION_STATE_UNAVAILABLE ||
			len(value.GetReasons()) != 1 || value.GetReasons()[0] != runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_TEXT_BEHAVIOR_UNAVAILABLE {
			t.Fatalf("text behavior projection[%d] = %+v", index, value)
		}
	}
}

func TestApplyValidatedLoadoutTextBehaviorsUsesTemplateIdentityWithoutWeightWhitelist(t *testing.T) {
	sha := strings.Repeat("a", 64)
	mainRequirement := &runtimev1.LocalCapabilityRequirement{RequirementId: capabilitydriver.MainGGUFRequirementID}
	loadout := &runtimev1.Loadout{RecipeId: capabilitydriver.LlamaGenericGGUFRecipeID}
	validation := loadoutValidationResult{
		state:  runtimev1.LoadoutValidationState_LOADOUT_VALIDATION_STATE_CONFIGURED,
		driver: capabilitydriver.LlamaTextDriver{},
		axes: []resolvedLoadoutAxis{{
			requirement: mainRequirement,
			binding: &runtimev1.ModelAssetExactBinding{
				RequirementId:     capabilitydriver.MainGGUFRequirementID,
				VerifiedContentId: "sha256:" + sha, EntrySha256: sha,
			},
			templateIdentity: capabilitydriver.Gemma4E2BTemplateIdentity,
			architecture:     "gemma4",
			tokenizerFacts:   capabilitydriver.LlamaTokenizerFactsForProtocol(capabilitydriver.LlamaTokenizerProtocolGemma4),
		}},
	}
	applyValidatedLoadoutTextBehaviors(loadout, validation)
	if len(loadout.GetTextBehaviors()) != 3 {
		t.Fatalf("configured Loadout behaviors = %#v", loadout.GetTextBehaviors())
	}
	for _, behavior := range loadout.GetTextBehaviors() {
		if !behavior.GetImplementationSupported() || behavior.GetConfigurationState() != runtimev1.TextBehaviorConfigurationState_TEXT_BEHAVIOR_CONFIGURATION_STATE_CONFIGURED {
			t.Fatalf("configured Loadout behavior = %#v", behavior)
		}
	}
	validation.state = runtimev1.LoadoutValidationState_LOADOUT_VALIDATION_STATE_BLOCKED
	applyValidatedLoadoutTextBehaviors(loadout, validation)
	if loadout.GetTextBehaviors()[0].GetConfigurationState() != runtimev1.TextBehaviorConfigurationState_TEXT_BEHAVIOR_CONFIGURATION_STATE_UNAVAILABLE {
		t.Fatalf("blocked Loadout behavior = %#v", loadout.GetTextBehaviors())
	}
}

func TestPrepareLoadoutRejectsContextSizeExceedingModelCapacityAndExposesBudgetCause(t *testing.T) {
	svc := newTestService(t)
	ctx := context.Background()
	appendString := func(dst []byte, value string) []byte {
		dst = binary.LittleEndian.AppendUint64(dst, uint64(len(value)))
		return append(dst, value...)
	}
	buildTextGGUF := func(ctxLen uint32, oversizedPadBytes uint64) []byte {
		kvCount := uint64(2)
		if oversizedPadBytes > 0 {
			kvCount++
		}
		raw := append([]byte(nil), "GGUF"...)
		raw = binary.LittleEndian.AppendUint32(raw, 3)
		raw = binary.LittleEndian.AppendUint64(raw, 1)
		raw = binary.LittleEndian.AppendUint64(raw, kvCount)
		raw = appendString(raw, "general.architecture")
		raw = binary.LittleEndian.AppendUint32(raw, 8)
		raw = appendString(raw, "llama")
		raw = appendString(raw, "llama.context_length")
		raw = binary.LittleEndian.AppendUint32(raw, 4)
		raw = binary.LittleEndian.AppendUint32(raw, ctxLen)
		if oversizedPadBytes > 0 {
			raw = appendString(raw, "ignored.padding")
			raw = binary.LittleEndian.AppendUint32(raw, 9) // array
			raw = binary.LittleEndian.AppendUint32(raw, 0) // uint8
			raw = binary.LittleEndian.AppendUint64(raw, oversizedPadBytes)
			raw = append(raw, make([]byte, oversizedPadBytes)...)
		}
		raw = appendString(raw, "token_embd.weight")
		raw = binary.LittleEndian.AppendUint32(raw, 1)
		raw = binary.LittleEndian.AppendUint64(raw, 4)
		raw = binary.LittleEndian.AppendUint32(raw, 0)
		raw = binary.LittleEndian.AppendUint64(raw, 0)
		padding := (32 - len(raw)%32) % 32
		return append(raw, make([]byte, padding+16)...)
	}

	smallCtxAsset := importModelAssetBytesForLoadoutTest(t, svc, "llama2-4k.gguf", buildTextGGUF(4096, 0))
	tooLargeOptions, err := structpb.NewStruct(map[string]any{"contextSize": float64(8192)})
	if err != nil {
		t.Fatal(err)
	}
	_, err = svc.PrepareLoadout(ctx, &runtimev1.PrepareLoadoutRequest{
		CapabilityContract: "text.generate",
		RecipeId:           capabilitydriver.LlamaGenericGGUFRecipeID,
		DisplayName:        "Too-large context",
		Options:            tooLargeOptions,
		ModelAxes: []*runtimev1.LoadoutModelAxisInput{{
			SlotId: capabilitydriver.MainGGUFRequirementID, ModelAssetId: smallCtxAsset.GetModelAssetId(), ExpectedContentId: smallCtxAsset.GetContentId(),
		}},
	})
	if grpcReasonForTest(err) != runtimev1.ReasonCode_AI_CONFIG_INVALID {
		t.Fatalf("PrepareLoadout(8192 > 4096) err = %v, want AI_CONFIG_INVALID", err)
	}
	if msg, _ := grpcerr.ExtractPublicMessage(err); !strings.Contains(msg, "8192") || !strings.Contains(msg, "4096") {
		t.Fatalf("PrepareLoadout(8192 > 4096) missing capacity details: msg=%q err=%v", msg, err)
	}
	if meta, ok := grpcerr.ExtractReasonMetadata(err); !ok || meta["max_context_size"] != "4096" {
		t.Fatalf("PrepareLoadout(8192 > 4096) metadata = %+v ok=%v, want max_context_size=4096", meta, ok)
	}

	prepared, err := svc.PrepareLoadout(ctx, &runtimev1.PrepareLoadoutRequest{
		CapabilityContract: "text.generate",
		RecipeId:           capabilitydriver.LlamaGenericGGUFRecipeID,
		DisplayName:        "Automatic 4K context",
		ModelAxes: []*runtimev1.LoadoutModelAxisInput{{
			SlotId: capabilitydriver.MainGGUFRequirementID, ModelAssetId: smallCtxAsset.GetModelAssetId(), ExpectedContentId: smallCtxAsset.GetContentId(),
		}},
	})
	if err != nil {
		t.Fatalf("PrepareLoadout with automatic 4K context: %v", err)
	}
	committed := commitLoadoutForTest(t, svc, ctx, prepared.GetPrepareId(), false)
	if committed.GetValidationState() != runtimev1.LoadoutValidationState_LOADOUT_VALIDATION_STATE_CONFIGURED {
		t.Fatalf("committed 4K Loadout state = %s, reasons=%v", committed.GetValidationState(), committed.GetReasons())
	}

	// Oversized KV section (> 64 MiB) surfaces AI_LOADOUT_MODEL_CONTRACT_FAILED with visible budget detail.
	oversizedAsset := importModelAssetBytesForLoadoutTest(t, svc, "oversized-kv.gguf", buildTextGGUF(4096, 64<<20))
	_, err = svc.PrepareLoadout(ctx, &runtimev1.PrepareLoadoutRequest{
		CapabilityContract: "text.generate",
		RecipeId:           capabilitydriver.LlamaGenericGGUFRecipeID,
		DisplayName:        "Oversized KV",
		ModelAxes: []*runtimev1.LoadoutModelAxisInput{{
			SlotId: capabilitydriver.MainGGUFRequirementID, ModelAssetId: oversizedAsset.GetModelAssetId(), ExpectedContentId: oversizedAsset.GetContentId(),
		}},
	})
	if grpcReasonForTest(err) != runtimev1.ReasonCode_AI_LOADOUT_MODEL_CONTRACT_FAILED {
		t.Fatalf("PrepareLoadout(oversized KV) err = %v, want AI_LOADOUT_MODEL_CONTRACT_FAILED", err)
	}
	if msg, _ := grpcerr.ExtractPublicMessage(err); !strings.Contains(strings.ToLower(msg), "budget") {
		t.Fatalf("PrepareLoadout(oversized KV) hid budget cause: msg=%q err=%v", msg, err)
	}
	if meta, ok := grpcerr.ExtractReasonMetadata(err); !ok || meta["probe_failure"] != "gguf_metadata_budget_exceeded" {
		t.Fatalf("PrepareLoadout(oversized KV) metadata = %+v ok=%v, want probe_failure=gguf_metadata_budget_exceeded", meta, ok)
	}
}

func TestSafeModelAssetEntryPrioritizesGGUFFileAndONNXOverLicense(t *testing.T) {
	if got := safeModelAssetEntry([]*runtimev1.ModelAssetFile{
		{RelativePath: "LICENSE"},
		{RelativePath: "NOTICE"},
		{RelativePath: "basic_pitch/nmp.onnx"},
	}); got != "basic_pitch/nmp.onnx" {
		t.Fatalf("safeModelAssetEntry(.onnx) = %q, want basic_pitch/nmp.onnx", got)
	}
	if got := safeModelAssetEntry([]*runtimev1.ModelAssetFile{
		{RelativePath: "README.md"},
		{RelativePath: "Inkling-2-Mini.gguf_file"},
	}); got != "Inkling-2-Mini.gguf_file" {
		t.Fatalf("safeModelAssetEntry(.gguf_file) = %q, want Inkling-2-Mini.gguf_file", got)
	}
	// Mixed bundle with an auxiliary .onnx sorted before a primary .gguf must still choose .gguf.
	if got := safeModelAssetEntry([]*runtimev1.ModelAssetFile{
		{RelativePath: "aux_preprocess.onnx"},
		{RelativePath: "model.gguf"},
	}); got != "model.gguf" {
		t.Fatalf("safeModelAssetEntry(mixed .onnx + .gguf) = %q, want model.gguf", got)
	}
	// .gguf_file must be recognized across HF catalog discovery and offer format helpers.
	if got := variantFormatForEntry("Mainline_Support/Inkling-2-Mini-UD-Q8_K_XL.gguf_file"); got != "gguf" {
		t.Fatalf("variantFormatForEntry(.gguf_file) = %q, want gguf", got)
	}
	if got := catalogOfferFormat("Mainline_Support/Inkling-2-Mini-UD-Q8_K_XL.gguf_file"); got != "gguf" {
		t.Fatalf("catalogOfferFormat(.gguf_file) = %q, want gguf", got)
	}
	variants := listHFCatalogVariantsFromDetails(&hfModelDetails{
		Siblings: []hfModelSibling{
			{Rfilename: "Mainline_Support/Inkling-2-Mini-UD-Q8_K_XL.gguf_file", Lfs: &hfModelSiblingLFS{Size: 1024, Sha256: strings.Repeat("a", 64)}},
		},
	})
	if len(variants) != 1 || variants[0].Format != "gguf" || variants[0].Entry != "Mainline_Support/Inkling-2-Mini-UD-Q8_K_XL.gguf_file" {
		t.Fatalf("listHFCatalogVariantsFromDetails(.gguf_file) = %+v", variants)
	}
}

func TestImportAndPrepareCreativeImageRecipes(t *testing.T) {
	if os.Getenv("NIMI_LIVE_NORMAL_MODEL") == "" {
		t.Skip("requires the pinned model files and their companion licenses")
	}
	svc := newLocalEnvironmentTestService(t)
	t.Cleanup(svc.Close)
	ctx, cancel := context.WithTimeout(context.Background(), time.Minute)
	defer cancel()
	// Exercise the same environment owner as Home in an isolated store, using
	// a copy of its content-addressed archive to prevent network acquisition.
	ort, err := engine.ONNXRuntimePackageForPlatform(runtime.GOOS + "/" + runtime.GOARCH)
	if err != nil {
		t.Skip(err)
	}
	archive := os.Getenv("NIMI_LIVE_ORT_ARCHIVE")
	if archive == "" {
		t.Skip("requires the pinned ORT archive from the release cache")
	}
	cache := filepath.Join(svc.runtimeDataRoot, "dependencies", "release-archives")
	if err := os.MkdirAll(cache, 0o755); err != nil {
		t.Fatal(err)
	}
	data, err := os.ReadFile(archive)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(cache, ort.ArchiveSHA256), data, 0o600); err != nil {
		t.Fatal(err)
	}
	manager, err := engine.NewManager(nil, engine.ManagedRoots{Environments: filepath.Join(svc.runtimeDataRoot, "environments"), Dependencies: filepath.Dir(cache)}, nil)
	if err != nil {
		t.Fatal(err)
	}
	svc.SetEngineManager(engine.NewServiceAdapter(manager))
	for _, tc := range []struct {
		contract, recipe string
		slots            map[string]string
	}{
		{capabilitydriver.HandLandmarksContract, "mediapipe-hands.onnx-cpu.v1", map[string]string{"vision.palms": "NIMI_LIVE_PALM_MODEL", "vision.hands": "NIMI_LIVE_HAND_MODEL"}},
		{capabilitydriver.MaterialNormalsContract, "deepbump.onnx-cpu.v1", map[string]string{"image.normals": "NIMI_LIVE_NORMAL_MODEL"}},
	} {
		req := &runtimev1.PrepareLoadoutRequest{CapabilityContract: tc.contract, RecipeId: tc.recipe, DisplayName: tc.recipe}
		for slot, env := range tc.slots {
			model := os.Getenv(env)
			folder := t.TempDir()
			for _, name := range []string{filepath.Base(model), "LICENSE"} {
				data, err := os.ReadFile(filepath.Join(filepath.Dir(model), name))
				if err != nil {
					t.Fatal(err)
				}
				if err := os.WriteFile(filepath.Join(folder, name), data, 0o600); err != nil {
					t.Fatal(err)
				}
			}
			asset := importModelAssetForTest(t, svc, folder, slot)
			req.ModelAxes = append(req.ModelAxes, &runtimev1.LoadoutModelAxisInput{SlotId: slot, ModelAssetId: asset.GetModelAssetId(), ExpectedContentId: asset.GetContentId()})
		}
		prepared, err := svc.PrepareLoadout(context.Background(), req)
		if err != nil {
			t.Fatal(err)
		}
		loadout := prepared.GetProposedLoadout()
		for _, axis := range loadout.GetModelAxes() {
			if !axis.GetRecipeCompatible() || axis.GetResolution() != runtimev1.LocalCapabilityRequirementResolution_LOCAL_CAPABILITY_REQUIREMENT_RESOLUTION_CONFIGURED {
				t.Fatalf("%s model slot %s is not usable: %+v", tc.contract, axis.GetSlotId(), axis)
			}
		}
		committed := commitLoadoutForTest(t, svc, context.Background(), prepared.GetPrepareId(), false)
		if committed.GetRecipeId() != tc.recipe || len(committed.GetModelAxes()) != len(tc.slots) {
			t.Fatalf("incomplete %s loadout: %+v", tc.contract, committed)
		}
		request := &runtimev1.ResolveLocalEnvironmentPlanRequest{CandidateLoadoutId: committed.GetLoadoutId()}
		envPlan, err := svc.ResolveLocalEnvironmentPlan(ctx, request)
		if err != nil {
			t.Fatal(err)
		}
		applied, err := svc.ApplyLocalEnvironmentPlan(ctx, &runtimev1.ApplyLocalEnvironmentPlanRequest{Resolution: request, ExpectedPlanId: envPlan.GetPlan().GetPlanId(), Confirmed: true})
		if err != nil {
			t.Fatal(err)
		}
		for _, job := range applied.GetJobs() {
			for {
				current, ok := svc.localEnvironmentDependencyJob(job.GetJobId())
				if !ok || current.State == localEnvironmentStateFailed || current.State == localEnvironmentStateCancelled || current.State == localEnvironmentStateUnsupported {
					t.Fatalf("ORT preparation failed: %+v", current)
				}
				if current.State == localEnvironmentStateReadyManaged {
					break
				}
				select {
				case <-ctx.Done():
					t.Fatal(ctx.Err())
				case <-time.After(50 * time.Millisecond):
				}
			}
		}
		if _, err := svc.SelectLoadout(ctx, &runtimev1.SelectLoadoutRequest{CapabilityContract: tc.contract, LoadoutId: committed.GetLoadoutId(), ConfirmedMachineImpact: true}); err != nil {
			t.Fatal(err)
		}
		resolved, err := svc.ResolveSelectedLocalExecution(tc.contract)
		if err != nil {
			t.Fatal(err)
		}
		defer resolved.ModelAssetUse.Release()
		if len(resolved.ExactDependencySources) != 1 {
			t.Fatalf("%s resolved %d dependencies; expected its ORT runtime", tc.recipe, len(resolved.ExactDependencySources))
		}
		var bindings []capabilitydriver.InvocationExactBinding
		for _, b := range resolved.ExactBindings {
			bindings = append(bindings, capabilitydriver.InvocationExactBinding{RequirementID: b.RequirementID, ModelAssetID: b.ModelAssetID,
				BundleDir: b.BundleDir, DeclaredFiles: b.DeclaredFiles, AbsolutePath: b.AbsolutePath, VerifiedContentID: b.VerifiedContentID, EntrySHA256: b.EntrySHA256})
		}
		dep := resolved.ExactDependencySources[0]
		sources := []capabilitydriver.InvocationExactDependencySource{{DependencyFamily: dep.DependencyFamily, DependencyID: dep.DependencyID, ConsumerScope: dep.ConsumerScope,
			SelectedSourceRecordID: dep.SelectedSourceRecordID, CanonicalRoot: dep.CanonicalRoot, Version: dep.Version, VerifiedArtifacts: dep.VerifiedArtifacts, Hashes: dep.Hashes}}
		driver := capabilitydriver.ONNXImageDriver{Hand: tc.contract == capabilitydriver.HandLandmarksContract}
		var normal *runtimev1.NormalMapScenarioSpec
		if !driver.Hand {
			normal = &runtimev1.NormalMapScenarioSpec{ImageArtifactId: "source", Convention: runtimev1.NormalMapConvention_NORMAL_MAP_CONVENTION_OPENGL}
		}
		imagePath := os.Getenv("NIMI_LIVE_NORMAL_IMAGE")
		if driver.Hand {
			imagePath = os.Getenv("NIMI_LIVE_HAND_IMAGE")
		}
		image, err := os.ReadFile(imagePath)
		if err != nil {
			t.Fatal(err)
		}
		plan, err := driver.Plan(resolved.RecipeID, runtime.GOOS+"/"+runtime.GOARCH, "source", normal, image, bindings, sources)
		if err != nil || plan.ORT.ConsumerID != engine.ONNXRuntimeImageConsumerID || plan.ORT.LibrarySHA256 != ort.ExpectedFileSHA256[ort.LibraryName] || len(plan.Models) != len(tc.slots) {
			t.Fatalf("%s could not plan the selected models and verified ORT: %v", tc.recipe, err)
		}
		t.Logf("%s: resolved %d verified model(s) with %s", tc.recipe, len(plan.Models), plan.ORT.ConsumerID)
	}
}

func prepareEmbeddingLoadoutForTest(t *testing.T, svc *Service, ctx context.Context, loadoutID, displayName string, asset *runtimev1.ModelAssetRecord) *runtimev1.PrepareLoadoutResponse {
	t.Helper()
	response, err := svc.PrepareLoadout(ctx, &runtimev1.PrepareLoadoutRequest{LoadoutId: loadoutID, CapabilityContract: capabilitydriver.TextEmbedCapabilityContract, RecipeId: capabilitydriver.LlamaEmbedGGUFRecipeID, DisplayName: displayName, ModelAxes: []*runtimev1.LoadoutModelAxisInput{{SlotId: capabilitydriver.EmbeddingGGUFRequirementID, ModelAssetId: asset.GetModelAssetId(), ExpectedContentId: asset.GetContentId()}}})
	if err != nil {
		t.Fatalf("PrepareLoadout: %v", err)
	}
	return response
}
func commitLoadoutForTest(t *testing.T, svc *Service, ctx context.Context, prepareID string, confirmed bool) *runtimev1.Loadout {
	t.Helper()
	response, err := svc.CommitLoadout(ctx, &runtimev1.CommitLoadoutRequest{PrepareId: prepareID, ConfirmedMachineImpact: confirmed})
	if err != nil {
		t.Fatalf("CommitLoadout: %v", err)
	}
	return response.GetLoadout()
}
func importModelAssetBytesForLoadoutTest(t *testing.T, svc *Service, name string, content []byte) *runtimev1.ModelAssetRecord {
	t.Helper()
	path := filepath.Join(t.TempDir(), name)
	if err := os.WriteFile(path, content, 0o600); err != nil {
		t.Fatal(err)
	}
	return importModelAssetForTest(t, svc, path, name)
}

func prepareVoxCPMLoadoutForTest(t *testing.T, svc *Service, name string, asset *runtimev1.ModelAssetRecord) *runtimev1.PrepareLoadoutResponse {
	t.Helper()
	response, err := svc.PrepareLoadout(context.Background(), voxCPMLoadoutRequestForTest(name, asset))
	if err != nil {
		t.Fatalf("PrepareLoadout(VoxCPM): %v", err)
	}
	return response
}

func voxCPMLoadoutRequestForTest(name string, asset *runtimev1.ModelAssetRecord) *runtimev1.PrepareLoadoutRequest {
	return &runtimev1.PrepareLoadoutRequest{
		CapabilityContract: capabilitydriver.AudioSynthesizeContract,
		RecipeId:           capabilitydriver.VoxCPMRecipeID,
		Options:            &structpb.Struct{},
		DisplayName:        name,
		ModelAxes: []*runtimev1.LoadoutModelAxisInput{{
			SlotId: capabilitydriver.VoxCPMModelRequirementID, ModelAssetId: asset.GetModelAssetId(), ExpectedContentId: asset.GetContentId(),
		}},
	}
}

func importVoxCPMModelAssetForLoadoutTest(t *testing.T, svc *Service, architecture string, model []byte, omitted ...string) *runtimev1.ModelAssetRecord {
	t.Helper()
	source := t.TempDir()
	files := map[string][]byte{
		"audiovae.pth":            []byte("captured-audio-vae"),
		"config.json":             []byte(`{"architecture":"` + architecture + `"}`),
		"model.safetensors":       model,
		"tokenization_voxcpm2.py": []byte("raise RuntimeError('non-executable fixture')\n"),
		"tokenizer.json":          []byte(`{"version":"1.0"}`),
		"tokenizer_config.json":   []byte(`{"tokenizer_class":"LlamaTokenizerFast"}`),
	}
	for _, relativePath := range omitted {
		delete(files, relativePath)
	}
	for relativePath, content := range files {
		if err := os.WriteFile(filepath.Join(source, relativePath), content, 0o600); err != nil {
			t.Fatal(err)
		}
	}
	return importModelAssetForTest(t, svc, source, "VoxCPM "+architecture+" "+ulidSuffixForTest(t))
}

func importSpeechModelAssetForLoadoutTest(t *testing.T, svc *Service, family string) *runtimev1.ModelAssetRecord {
	t.Helper()
	source := t.TempDir()
	files := map[string][]byte{
		"config.json":       []byte(`{"model_type":"` + family + `"}`),
		"model.safetensors": safetensorsLoadoutTestBytes(map[string][]int64{"model.weight": {1}}),
	}
	for relativePath, content := range files {
		if err := os.WriteFile(filepath.Join(source, relativePath), content, 0o600); err != nil {
			t.Fatal(err)
		}
	}
	return importModelAssetForTest(t, svc, source, "Qwen3 "+family+" "+ulidSuffixForTest(t))
}

func prepareImageLoadoutForTest(t *testing.T, svc *Service, recipeID, name string, main, encoder, vae *runtimev1.ModelAssetRecord) *runtimev1.PrepareLoadoutResponse {
	t.Helper()
	response, err := svc.PrepareLoadout(context.Background(), imageLoadoutRequestForTest(recipeID, name, main, encoder, vae))
	if err != nil {
		t.Fatalf("PrepareLoadout: %v", err)
	}
	return response
}

func imageLoadoutRequestForTest(recipeID, name string, main, encoder, vae *runtimev1.ModelAssetRecord) *runtimev1.PrepareLoadoutRequest {
	axis := func(slotID string, asset *runtimev1.ModelAssetRecord) *runtimev1.LoadoutModelAxisInput {
		return &runtimev1.LoadoutModelAxisInput{SlotId: slotID, ModelAssetId: asset.GetModelAssetId(), ExpectedContentId: asset.GetContentId()}
	}
	return &runtimev1.PrepareLoadoutRequest{
		CapabilityContract: capabilitydriver.StableDiffusionCapabilityContract,
		RecipeId:           recipeID,
		DisplayName:        name,
		ModelAxes: []*runtimev1.LoadoutModelAxisInput{
			axis(capabilitydriver.StableDiffusionMainRequirementID, main),
			axis(capabilitydriver.StableDiffusionTextEncoderRequirementID, encoder),
			axis(capabilitydriver.StableDiffusionVAERequirementID, vae),
		},
	}
}

func ideogram4LoadoutRequestForTest(name string, main, encoder, vae, uncond *runtimev1.ModelAssetRecord) *runtimev1.PrepareLoadoutRequest {
	axis := func(slotID string, asset *runtimev1.ModelAssetRecord) *runtimev1.LoadoutModelAxisInput {
		return &runtimev1.LoadoutModelAxisInput{SlotId: slotID, ModelAssetId: asset.GetModelAssetId(), ExpectedContentId: asset.GetContentId()}
	}
	axes := []*runtimev1.LoadoutModelAxisInput{
		axis(capabilitydriver.StableDiffusionMainRequirementID, main),
		axis(capabilitydriver.StableDiffusionTextEncoderRequirementID, encoder),
		axis(capabilitydriver.StableDiffusionVAERequirementID, vae),
	}
	if uncond != nil {
		axes = append(axes, axis(capabilitydriver.StableDiffusionUncondDiffusionRequirementID, uncond))
	}
	return &runtimev1.PrepareLoadoutRequest{
		CapabilityContract: capabilitydriver.StableDiffusionCapabilityContract,
		RecipeId:           "ideogram4",
		DisplayName:        name,
		ModelAxes:          axes,
	}
}

func voxcpm2SafetensorsLoadoutTestBytes() []byte {
	return safetensorsLoadoutTestBytes(map[string][]int64{
		"base_lm.embed_tokens.weight": {73448, 2048},
		"feat_encoder.in_proj.weight": {1024, 64},
		"fsq_layer.in_proj.weight":    {512, 2048},
		"stop_head.weight":            {2, 2048},
	})
}

func qwenImageVAETestBytes() []byte {
	return safetensorsLoadoutTestBytes(map[string][]int64{
		"decoder.conv1.weight":  {384, 16, 3, 3, 3},
		"decoder.head.2.weight": {3, 96, 3, 3, 3},
	})
}

func fluxVAETestBytes() []byte {
	return safetensorsLoadoutTestBytes(map[string][]int64{
		"decoder.conv_in.weight":  {512, 16, 3, 3},
		"decoder.conv_out.weight": {3, 128, 3, 3},
	})
}

func flux2VAETestBytes() []byte {
	return safetensorsLoadoutTestBytes(map[string][]int64{
		"decoder.conv_in.weight":  {512, 32, 3, 3},
		"decoder.conv_out.weight": {3, 128, 3, 3},
	})
}

func safetensorsLoadoutTestBytes(shapes map[string][]int64) []byte {
	header := make(map[string]any, len(shapes))
	offset := int64(0)
	for name, shape := range shapes {
		header[name] = map[string]any{"dtype": "F32", "shape": shape, "data_offsets": []int64{offset, offset + 4}}
		offset += 4
	}
	payload, _ := json.Marshal(header)
	result := make([]byte, 8+len(payload)+int(offset))
	binary.LittleEndian.PutUint64(result[:8], uint64(len(payload)))
	copy(result[8:], payload)
	return result
}

func grpcReasonForTest(err error) runtimev1.ReasonCode {
	reason, _ := grpcerr.ExtractReasonCode(err)
	return reason
}
func protoEqualForTest(left, right proto.Message) bool { return proto.Equal(left, right) }
