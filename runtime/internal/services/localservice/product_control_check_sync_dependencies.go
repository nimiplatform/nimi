package localservice

import (
	"path/filepath"
	"reflect"
	"sort"
	"strings"
	"time"

	"github.com/nimiplatform/nimi/runtime/internal/engine"
)

type checkSyncMaterialMatch func(kind, reference, locator, reason string, requireAvailable bool) bool

// @nimi-authority: rule.nimi.runtime.local-compute.r077
func productControlCheckSyncTorchMaterialSupportsRecord(record localEnvironmentSelectedSourceRecordState, material []engine.ManagedEnvironmentCheckResult, dataRoot string, match checkSyncMaterialMatch) bool {
	cacheRoot := filepath.Join(dataRoot, "dependencies", "python-package-cache")
	parts := strings.Split(record.EnvironmentKey, "|")
	if record.SourceKind != localEnvironmentSourceManaged || len(parts) != 8 || !productControlPathsEqual(record.CanonicalRoot, cacheRoot) ||
		len(record.VerifiedArtifacts) != 1 || !productControlPathsEqual(record.VerifiedArtifacts[0], cacheRoot) {
		return false
	}
	// A shared wheel selection is re-established only through a consuming
	// profile that passed the owner's full package/import/allocation verifier.
	// A cache directory or static lock file alone never establishes readiness.
	for _, row := range material {
		if row.PythonProfile == nil {
			continue
		}
		manifest := row.PythonProfile
		consumer := manifest.ValidationConsumer + "." + manifest.Identity.AcceleratorPlane
		wheel, err := engine.ResolvePythonTorchWheelDependencyIdentity(consumer)
		if err != nil || record.DependencyID != localEnvironmentPythonTorchWheelDependencyID(wheel) ||
			record.EnvironmentKey != localEnvironmentPythonTorchWheelKey(wheel, parts[7], dataRoot) ||
			record.Version != wheel.TorchVersion || record.Hashes["wheel_lock_hash"] != wheel.WheelLockHash {
			continue
		}
		profile, err := engine.ResolvePythonDependencyProfileIdentity(pythonTorchWheelPrerequisiteConsumer(consumer), parts[7], wheel.AcceleratorPlane)
		if err != nil || profile != manifest.Identity || profile.TorchWheelLockHash != wheel.WheelLockHash || profile.TorchVersion != wheel.TorchVersion || profile.CUDAABI != wheel.CUDAABI {
			continue
		}
		markers := []string{"wheel_index=" + strings.TrimPrefix(profile.PackageSource, "pypi=https://pypi.org/simple;pytorch="),
			"accelerator_plane=" + wheel.AcceleratorPlane, "cuda_abi=" + wheel.CUDAABI, "torch_version=" + wheel.TorchVersion}
		for _, probe := range wheel.ImportProbes {
			markers = append(markers, "import_probe="+probe)
		}
		complete := true
		for _, marker := range markers {
			complete = complete && stringSliceContains(record.CompatibilityEvidence, marker)
		}
		locator := filepath.ToSlash(filepath.Join("environments", "python-profiles", profile.ProfileDigest))
		if complete && match("python_profile", profile.ProfileDigest, locator, "PYTHON_PROFILE_OWNER_MATERIAL_VERIFIED_SELECTION_REQUIRED", false) {
			return true
		}
	}
	return false
}

func productControlCheckSyncFixedMaterialSupportsRecord(record localEnvironmentSelectedSourceRecordState, material []engine.ManagedEnvironmentCheckResult, dataRoot string, match checkSyncMaterialMatch) bool {
	if record.SourceKind != localEnvironmentSourceManaged {
		return false
	}
	for _, row := range material {
		switch record.DependencyFamily {
		case localEnvironmentFamilyMediaCodec:
			status := row.MediaCodec
			if status == nil || record.DependencyID != engine.MediaCodecDependencyID || status.Version != record.Version ||
				!productControlPathsEqual(record.CanonicalRoot, status.CanonicalRoot) ||
				!reflect.DeepEqual(record.Hashes, status.Hashes) ||
				!checkSyncArtifactSetsEqual(record.VerifiedArtifacts, status.VerifiedArtifacts) {
				continue
			}
			locator, ok := localEnvironmentOwnerRelativeLocator(dataRoot, status.CanonicalRoot)
			if ok && match("media_codec", record.DependencyID+"/"+record.Version, locator, "MEDIA_CODEC_OWNER_MATERIAL_VERIFIED_SELECTION_REQUIRED", false) {
				return true
			}
		case localEnvironmentFamilyESpeakNG:
			status := row.ESpeakNG
			if status == nil || record.DependencyID != engine.ESpeakNGDependencyID || status.Version != record.Version ||
				!productControlPathsEqual(record.CanonicalRoot, status.CanonicalRoot) ||
				!checkSyncArtifactSetsEqual(record.VerifiedArtifacts, status.VerifiedArtifacts) {
				continue
			}
			expectedHashes := make(map[string]string, len(status.Hashes)+1)
			expectedHashes["archive_sha256"] = status.SourceSHA256
			for path, hash := range status.Hashes {
				expectedHashes[path] = hash
			}
			if !reflect.DeepEqual(record.Hashes, expectedHashes) {
				continue
			}
			locator, ok := localEnvironmentOwnerRelativeLocator(dataRoot, status.CanonicalRoot)
			if ok && match("espeak_ng", record.DependencyID+"/"+record.Version, locator, "ESPEAK_NG_OWNER_MATERIAL_VERIFIED_SELECTION_REQUIRED", false) {
				return true
			}
		case localEnvironmentFamilyNativeSDCPP:
			status := row.ImageBackend
			if status == nil || record.DependencyID != "stable-diffusion.cpp.package" || status.BackendName != "stablediffusion-ggml" || status.ReleaseTag != record.Version ||
				!productControlPathsEqual(record.CanonicalRoot, status.CanonicalRoot) || record.Hashes["archive_sha256"] != status.ArchiveSHA256 ||
				!checkSyncArtifactSetsEqual(record.VerifiedArtifacts, status.VerifiedArtifacts) {
				continue
			}
			for _, consumer := range record.SelectedConsumers {
				contract, ok := nativeSDCPPPackageContractForEnvironment(record.EnvironmentKey, consumer)
				if ok && nativeSDCPPPackageStatusMatchesContract(*status, contract) &&
					match("managed_image_package", status.BackendName+"/"+status.ReleaseTag, row.Locator, "MANAGED_IMAGE_PACKAGE_OWNER_MATERIAL_VERIFIED_SELECTION_REQUIRED", false) {
					return true
				}
			}
		}
	}
	return false
}

func checkSyncArtifactSetsEqual(left, right []string) bool {
	left = normalizeStringSlice(left)
	right = normalizeStringSlice(right)
	sort.Strings(left)
	sort.Strings(right)
	return reflect.DeepEqual(left, right)
}

type checkSyncJobScope struct{ key, family, id, consumer string }
type checkSyncJobSuccesses map[checkSyncJobScope]time.Time

// An old successful job is evidence only while its selected runtime material
// is still verified. Do not let another platform, profile or consumer hide a failure.
func verifiedEnvironmentJobSuccesses(jobs []localEnvironmentDependencyJobState, verified map[string]localEnvironmentSelectedSourceRecordState) checkSyncJobSuccesses {
	successes := make(checkSyncJobSuccesses)
	for _, job := range jobs {
		if job.State != localEnvironmentStateReadyManaged && job.State != localEnvironmentStateReadySystem {
			continue
		}
		source, ok := verified[job.SelectedSourceRecordID]
		if !ok || job.EnvironmentKey != source.EnvironmentKey || job.DependencyID != source.DependencyID || job.DependencyFamily != source.DependencyFamily ||
			job.SourceKind != source.SourceKind || job.CanonicalRoot == "" || !productControlPathsEqual(job.CanonicalRoot, source.CanonicalRoot) {
			continue
		}
		start, err := time.Parse(time.RFC3339Nano, job.CreatedAt)
		if err != nil {
			continue
		}
		for _, consumer := range checkSyncJobConsumers(job) {
			scope := checkSyncJobScope{job.EnvironmentKey, job.DependencyFamily, job.DependencyID, consumer}
			if start.After(successes[scope]) {
				successes[scope] = start
			}
		}
	}
	return successes
}

func checkSyncJobConsumers(job localEnvironmentDependencyJobState) []string {
	if job.DependencyFamily == localEnvironmentFamilyCUDA {
		return normalizeStringSlice(append([]string{job.ConsumerScope}, job.SharedConsumers...))
	}
	return normalizeStringSlice([]string{job.ConsumerScope})
}

func (s checkSyncJobSuccesses) supersede(job localEnvironmentDependencyJobState) bool {
	end, err := time.Parse(time.RFC3339Nano, job.UpdatedAt)
	consumers := checkSyncJobConsumers(job)
	if err != nil || len(consumers) == 0 {
		return false
	}
	for _, c := range consumers {
		if !s[checkSyncJobScope{job.EnvironmentKey, job.DependencyFamily, job.DependencyID, c}].After(end) {
			return false
		}
	}
	return true
}

func checkSyncLlamaSelectionSuperseded(old localEnvironmentSelectedSourceRecordState, activeVersion string, verified map[string]localEnvironmentSelectedSourceRecordState) bool {
	parts := strings.Split(old.EnvironmentKey, "|")
	if old.DependencyFamily != localEnvironmentFamilyNativeLlama || old.SourceKind != localEnvironmentSourceManaged || len(parts) != 4 || !localEnvironmentPlatformKeyPart(parts[3]) ||
		activeVersion == "" || old.Version == activeVersion || old.EnvironmentKey != localEnvironmentNativeLlamaKey(old.Version, parts[3]) || len(old.SelectedConsumers) == 0 {
		return false
	}
	older, err := time.Parse(time.RFC3339Nano, old.SelectedAt)
	if err != nil {
		return false
	}
	currentKey := localEnvironmentNativeLlamaKey(activeVersion, parts[3])
	for _, active := range verified {
		if active.EnvironmentKey != currentKey || active.Version != activeVersion || active.DependencyFamily != old.DependencyFamily || active.DependencyID != old.DependencyID || active.SourceKind != localEnvironmentSourceManaged {
			continue
		}
		newer, err := time.Parse(time.RFC3339Nano, active.SelectedAt)
		if err != nil || !newer.After(older) {
			continue
		}
		covers := true
		for _, consumer := range old.SelectedConsumers {
			if !stringSliceContains(active.SelectedConsumers, consumer) {
				covers = false
				break
			}
		}
		if covers {
			return true
		}
	}
	return false
}
