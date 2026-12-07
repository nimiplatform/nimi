package catalog

import (
	"fmt"
	"path"
	"regexp"
	"strings"

	runtimecatalog "github.com/nimiplatform/nimi/runtime/catalog"
	"gopkg.in/yaml.v3"
)

// localProviderID is the local provider identity.
const localProviderID = "local"

// localOffersSnapshotFile is the embedded built-in Local pure download offers snapshot.
const localOffersSnapshotFile = "local/offers.yaml"

// LocalProviderCatalog is the parsed Local pure download offers catalog
// (runtime/catalog/local/offers.yaml). It owns download offers, transfer
// integrity, host fitness, and non-binding per-slot variant recommendations —
// never Loadout recipe execution contracts or slot topology.
type LocalProviderCatalog struct {
	CatalogVersion      string
	models              []LocalModelOffer
	modelByID           map[string]*LocalModelOffer
	slotRecommendations []LocalSlotRecommendation
	recommendationByID  map[string]*LocalSlotRecommendation
}

// LoadBuiltInLocalProviderCatalog parses the embedded built-in Local pure
// download offers catalog (runtime/catalog/local/offers.yaml). It fails closed
// when the snapshot is missing, unparseable, or structurally invalid.
func LoadBuiltInLocalProviderCatalog() (*LocalProviderCatalog, error) {
	raw, err := runtimecatalog.LocalOffersFS.ReadFile(path.Join(localOffersSnapshotFile))
	if err != nil {
		return nil, fmt.Errorf("read embedded local offers snapshot: %w", err)
	}
	var doc LocalOffersDocument
	if err := yaml.Unmarshal(raw, &doc); err != nil {
		return nil, fmt.Errorf("parse embedded local offers snapshot: %w", err)
	}
	if normalizeProvider(doc.Provider) != localProviderID {
		return nil, fmt.Errorf("embedded local offers snapshot has unexpected provider %q", doc.Provider)
	}
	catalog := &LocalProviderCatalog{
		CatalogVersion:      strings.TrimSpace(doc.CatalogVersion),
		models:              append([]LocalModelOffer(nil), doc.Models...),
		modelByID:           make(map[string]*LocalModelOffer, len(doc.Models)),
		slotRecommendations: append([]LocalSlotRecommendation(nil), doc.SlotRecommendations...),
		recommendationByID:  make(map[string]*LocalSlotRecommendation, len(doc.SlotRecommendations)),
	}
	for i := range catalog.models {
		key := normalizeID(catalog.models[i].ModelID)
		if key == "" {
			return nil, fmt.Errorf("local offers snapshot has a model row with empty model_id")
		}
		catalog.models[i].Provider = localProviderID
		catalog.modelByID[key] = &catalog.models[i]
	}
	for i := range catalog.slotRecommendations {
		recipeID := strings.TrimSpace(catalog.slotRecommendations[i].RecipeID)
		if recipeID == "" || recipeID != catalog.slotRecommendations[i].RecipeID {
			return nil, fmt.Errorf("local offers snapshot has a slot recommendation with invalid recipe_id")
		}
		if _, duplicate := catalog.recommendationByID[recipeID]; duplicate {
			return nil, fmt.Errorf("local offers snapshot has duplicate slot recommendation %q", recipeID)
		}
		catalog.recommendationByID[recipeID] = &catalog.slotRecommendations[i]
	}
	if err := catalog.validateLocalPlane(); err != nil {
		return nil, err
	}
	return catalog, nil
}

var localPassiveModelTypes = map[string]struct{}{
	"vae":        {},
	"clip":       {},
	"lora":       {},
	"controlnet": {},
	"auxiliary":  {},
}

var localExactSHA256Pattern = regexp.MustCompile(`^sha256:[0-9a-f]{64}$`)

func validateLocalPlaneVariants(scope string, variants []LocalPlaneVariant, seenVariants map[string]struct{}, capacityOptional bool) error {
	for _, variant := range variants {
		variantID := strings.TrimSpace(variant.VariantID)
		if variantID == "" {
			return fmt.Errorf("%s has a variant with empty variant_id", scope)
		}
		if _, dup := seenVariants[strings.ToLower(variantID)]; dup {
			return fmt.Errorf("%s has duplicate variant_id %q", scope, variantID)
		}
		seenVariants[strings.ToLower(variantID)] = struct{}{}
		if len(variant.Files) == 0 {
			return fmt.Errorf("local variant %q declares no files", variantID)
		}
		for _, file := range variant.Files {
			hash := strings.TrimSpace(variant.Hashes[file])
			if hash == "" {
				return fmt.Errorf("local variant %q file %q is missing an integrity hash", variantID, file)
			}
		}
		if variant.TotalSizeBytes <= 0 {
			return fmt.Errorf("local variant %q total_size_bytes must be positive", variantID)
		}
		repo := strings.TrimSpace(variant.Repo)
		revision := strings.TrimSpace(variant.Revision)
		if (repo == "") != (revision == "") || strings.EqualFold(revision, "main") {
			return fmt.Errorf("local variant %q source override requires repo and pinned revision together", variantID)
		}
		backend := strings.ToLower(strings.TrimSpace(variant.DriverBackend))
		if backend != "" && backend != "standard" && backend != "mlx" {
			return fmt.Errorf("local variant %q driver_backend must be standard or mlx", variantID)
		}
		accelerator := strings.ToLower(strings.TrimSpace(variant.HostRequirement.Accelerator))
		if accelerator != "cpu" && accelerator != "metal" && accelerator != "cuda" {
			return fmt.Errorf("local variant %q host_requirement.accelerator must be cpu|metal|cuda", variantID)
		}
		if !capacityOptional && accelerator != "cpu" && variant.HostRequirement.MinVRAMBytes <= 0 {
			return fmt.Errorf("local variant %q host_requirement.min_vram_bytes is required for accelerator %q", variantID, accelerator)
		}
	}
	return nil
}

// validateLocalPlane fails closed on structurally incomplete independent local
// ModelAsset offers. Integrity material is mandatory.
// @nimi-authority: rule.nimi.runtime.model-catalog.r031
func (c *LocalProviderCatalog) validateLocalPlane() error {
	allVariants := make(map[string]struct{})
	for i := range c.models {
		model := &c.models[i]
		if model.Install == nil && len(model.Variants) == 0 && model.Fitness == nil {
			continue
		}
		if model.Install == nil || len(model.Variants) == 0 {
			return fmt.Errorf("local model %q local-plane block requires install and variants together", model.ModelID)
		}
		_, passive := localPassiveModelTypes[strings.ToLower(strings.TrimSpace(model.ModelType))]
		vision := strings.EqualFold(strings.TrimSpace(model.ModelType), "vision")
		fitnessOptional := localAudioDerivedSymbolicOffer(model) || vision || strings.EqualFold(strings.TrimSpace(model.ModelType), "tts") || strings.EqualFold(strings.TrimSpace(model.ModelType), "stt")
		if vision && strings.TrimSpace(model.Install.PreferredEngine) != "" {
			return fmt.Errorf("local vision ModelAsset offer %q must not select a public engine", model.ModelID)
		}
		if passive && (len(model.Capabilities) != 0 || model.Fitness != nil || strings.TrimSpace(model.Install.PreferredEngine) != "") {
			return fmt.Errorf("local passive ModelAsset offer %q carries capability, fitness, or engine authority", model.ModelID)
		}
		if !passive && !fitnessOptional && model.Fitness == nil {
			return fmt.Errorf("local runnable model %q requires fitness", model.ModelID)
		}
		if err := validateLocalPlaneContextEvidence(model.ModelID, model.Fitness); err != nil {
			return err
		}
		if strings.TrimSpace(model.Install.Repo) == "" {
			return fmt.Errorf("local model %q install.repo is required", model.ModelID)
		}
		revision := strings.TrimSpace(model.Install.Revision)
		if revision == "" || strings.EqualFold(revision, "main") {
			return fmt.Errorf("local model %q install.revision must be a pinned commit sha", model.ModelID)
		}
		seenVariants := make(map[string]struct{}, len(model.Variants))
		capacityOptional := passive || fitnessOptional || strings.EqualFold(strings.TrimSpace(model.ModelType), "image")
		if err := validateLocalPlaneVariants(fmt.Sprintf("local model %q", model.ModelID), model.Variants, seenVariants, capacityOptional); err != nil {
			return err
		}
		releaseArchive := strings.TrimSpace(model.Install.InstallKind) == LocalInstallKindReleaseArchive
		for _, variant := range model.Variants {
			allVariants[strings.TrimSpace(variant.VariantID)] = struct{}{}
			if variant.SourceEntry != "" && (model.Install.InstallKind != "weights" || !ValidHFWeightsSourceEntry(variant.SourceEntry)) {
				return fmt.Errorf("local variant %q has invalid source_entry", variant.VariantID)
			}
			if (variant.Archive != nil) != releaseArchive {
				return fmt.Errorf("local variant %q archive must be declared exactly for install_kind %s", variant.VariantID, LocalInstallKindReleaseArchive)
			}
			if variant.Archive == nil {
				continue
			}
			repo, revision := strings.TrimSpace(variant.Repo), strings.TrimSpace(variant.Revision)
			if repo == "" {
				repo, revision = strings.TrimSpace(model.Install.Repo), strings.TrimSpace(model.Install.Revision)
			}
			if err := ValidateLocalPlaneArchive(repo, revision, *variant.Archive, variant.Files); err != nil {
				return fmt.Errorf("local variant %q: %w", variant.VariantID, err)
			}
		}
	}
	return c.validateSlotRecommendations(allVariants)
}

func validateLocalPlaneContextEvidence(modelID string, fitness *LocalPlaneFitness) error {
	if fitness == nil || (fitness.AuthoredContextLength == 0 && fitness.KVCacheBytesPerToken == 0) {
		return nil
	}
	if fitness.AuthoredContextLength <= 0 || fitness.KVCacheBytesPerToken <= 0 {
		return fmt.Errorf("local model %q fitness context evidence requires positive authored_context_length and kv_cache_bytes_per_token together", modelID)
	}
	if fitness.ContextLength <= 0 || fitness.AuthoredContextLength < fitness.ContextLength {
		return fmt.Errorf("local model %q fitness.authored_context_length must be at least the reference context_length", modelID)
	}
	return nil
}

var (
	localReleaseRepoPattern    = regexp.MustCompile(`^[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?/[A-Za-z0-9_.-]+$`)
	localReleaseSegmentPattern = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9_.+-]*$`)
)

func ValidateLocalPlaneArchive(repo string, revision string, archive LocalPlaneArchive, files []string) error {
	if !localReleaseRepoPattern.MatchString(repo) || strings.Contains(repo, "..") {
		return fmt.Errorf("release archive repo %q must be an owner/repository name", repo)
	}
	if !localReleaseSegmentPattern.MatchString(revision) || strings.Contains(revision, "..") {
		return fmt.Errorf("release archive revision %q must be one release tag", revision)
	}
	if !localReleaseSegmentPattern.MatchString(archive.File) || strings.Contains(archive.File, "..") {
		return fmt.Errorf("release archive file %q must be one asset name", archive.File)
	}
	if archive.Format != "zip" && archive.Format != "tar.gz" {
		return fmt.Errorf("release archive format %q is not admitted", archive.Format)
	}
	if !localExactSHA256Pattern.MatchString(archive.SHA256) {
		return fmt.Errorf("release archive sha256 must be sha256:<64 lowercase hex>")
	}
	if archive.SizeBytes <= 0 {
		return fmt.Errorf("release archive size_bytes must be positive")
	}
	if !(archive.Format == "tar.gz" && archive.Root == ".") && !canonicalArchivePath(archive.Root) {
		return fmt.Errorf("release archive root %q is not canonical", archive.Root)
	}
	if len(files) == 0 {
		return fmt.Errorf("release archive declares no files")
	}
	for _, file := range files {
		if !canonicalArchivePath(file) {
			return fmt.Errorf("release archive file path %q is not canonical", file)
		}
	}
	return nil
}

var hfWeightsPathCharacters = regexp.MustCompile(`^[A-Za-z0-9._/-]+$`)

func ValidHFWeightsSourceEntry(value string) bool {
	return canonicalArchivePath(value) && hfWeightsPathCharacters.MatchString(value)
}

func canonicalArchivePath(value string) bool {
	if value == "" || strings.ContainsAny(value, "\\:\x00") || strings.HasPrefix(value, "/") || strings.HasSuffix(value, "/") {
		return false
	}
	for _, segment := range strings.Split(value, "/") {
		if segment == "" || segment == "." || segment == ".." || strings.TrimSpace(segment) != segment {
			return false
		}
	}
	return true
}

func (c *LocalProviderCatalog) validateSlotRecommendations(knownVariants map[string]struct{}) error {
	for _, rec := range c.slotRecommendations {
		for _, value := range []string{rec.RecipeID, rec.Title, rec.CapabilityContract} {
			if strings.TrimSpace(value) == "" || strings.TrimSpace(value) != value {
				return fmt.Errorf("local slot recommendation %q has incomplete or non-canonical identity", rec.RecipeID)
			}
		}
		if len(rec.Slots) == 0 {
			return fmt.Errorf("local slot recommendation %q has no slots", rec.RecipeID)
		}
		seenSlots := make(map[string]struct{}, len(rec.Slots))
		for _, slot := range rec.Slots {
			slotID := strings.TrimSpace(slot.SlotID)
			if slotID == "" || slotID != slot.SlotID {
				return fmt.Errorf("local slot recommendation %q has invalid slot_id", rec.RecipeID)
			}
			if _, duplicate := seenSlots[slotID]; duplicate {
				return fmt.Errorf("local slot recommendation %q has duplicate slot %q", rec.RecipeID, slotID)
			}
			seenSlots[slotID] = struct{}{}
			for _, variantID := range slot.RecommendedVariantIDs {
				if _, ok := knownVariants[strings.TrimSpace(variantID)]; !ok {
					return fmt.Errorf("local slot recommendation %q slot %q references unknown variant %q", rec.RecipeID, slotID, variantID)
				}
			}
			seenContents := make(map[string]struct{}, len(slot.RecommendedContentIDs))
			for _, contentID := range slot.RecommendedContentIDs {
				if !localExactSHA256Pattern.MatchString(contentID) {
					return fmt.Errorf("local slot recommendation %q slot %q has invalid recommended content identity", rec.RecipeID, slotID)
				}
				if _, duplicate := seenContents[contentID]; duplicate {
					return fmt.Errorf("local slot recommendation %q slot %q has duplicate recommended content identity", rec.RecipeID, slotID)
				}
				seenContents[contentID] = struct{}{}
			}
		}
	}
	return nil
}

// ModelRow returns the local-plane download offer row for a model id.
func (c *LocalProviderCatalog) ModelRow(modelID string) (*LocalModelOffer, bool) {
	if c == nil {
		return nil, false
	}
	model, ok := c.modelByID[normalizeID(modelID)]
	return model, ok
}

// LocalPlaneModels returns every local-plane download offer row.
func (c *LocalProviderCatalog) LocalPlaneModels() []LocalModelOffer {
	if c == nil {
		return nil
	}
	out := make([]LocalModelOffer, 0, len(c.models))
	for _, model := range c.models {
		if model.Install == nil || len(model.Variants) == 0 {
			continue
		}
		out = append(out, model)
	}
	return out
}

// SlotRecommendation returns the pure download variant recommendations for a
// Driver-owned recipe ID when curated recommendations exist.
func (c *LocalProviderCatalog) SlotRecommendation(recipeID string) (LocalSlotRecommendation, bool) {
	if c == nil {
		return LocalSlotRecommendation{}, false
	}
	rec := c.recommendationByID[strings.TrimSpace(recipeID)]
	if rec == nil {
		return LocalSlotRecommendation{}, false
	}
	return cloneLocalSlotRecommendation(*rec), true
}

// SlotRecommendations returns a defensive copy of all curated per-recipe
// download variant recommendations.
func (c *LocalProviderCatalog) SlotRecommendations() []LocalSlotRecommendation {
	if c == nil {
		return nil
	}
	result := make([]LocalSlotRecommendation, 0, len(c.slotRecommendations))
	for _, rec := range c.slotRecommendations {
		result = append(result, cloneLocalSlotRecommendation(rec))
	}
	return result
}

// RecommendedSlotForRecipe returns the curated download recommendations for one
// Driver-owned (recipeID, slotID) pair.
func (c *LocalProviderCatalog) RecommendedSlotForRecipe(recipeID string, slotID string) (LocalSlotRecommendedVariants, bool) {
	rec, ok := c.SlotRecommendation(recipeID)
	if !ok {
		return LocalSlotRecommendedVariants{}, false
	}
	targetSlot := strings.TrimSpace(slotID)
	for _, slot := range rec.Slots {
		if strings.TrimSpace(slot.SlotID) == targetSlot {
			return slot, true
		}
	}
	return LocalSlotRecommendedVariants{}, false
}

func cloneLocalSlotRecommendation(rec LocalSlotRecommendation) LocalSlotRecommendation {
	slots := make([]LocalSlotRecommendedVariants, 0, len(rec.Slots))
	for _, slot := range rec.Slots {
		slot.RecommendedVariantIDs = append([]string(nil), slot.RecommendedVariantIDs...)
		slot.RecommendedContentIDs = append([]string(nil), slot.RecommendedContentIDs...)
		slots = append(slots, slot)
	}
	rec.Slots = slots
	return rec
}

func localAudioDerivedSymbolicOffer(model *LocalModelOffer) bool {
	for _, capability := range model.Capabilities {
		if capability == "music.transcribe" || capability == "audio.separate" {
			return true
		}
	}
	return false
}
