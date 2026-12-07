package engine

import (
	"context"
	"os"
	"path/filepath"

	"github.com/nimiplatform/nimi/runtime/internal/videomedia"
)

func checkSyncMediaCodec(ctx context.Context, dataRoot, depsScope string, spec mediaCodecSpec, verifyRuns func(context.Context, string, string) error) ManagedEnvironmentCheckResult {
	return checkSyncMediaCodecWithCache(ctx, dataRoot, depsScope, spec, verifyRuns, nil)
}

func checkSyncMediaCodecWithCache(ctx context.Context, dataRoot, depsScope string, spec mediaCodecSpec, verifyRuns func(context.Context, string, string) error, cache *mediaCodecHotCache) ManagedEnvironmentCheckResult {
	locator := filepath.ToSlash(filepath.Join(depsScope, "media-codec", spec.directory))
	root := filepath.Join(dataRoot, filepath.FromSlash(locator))
	result := ManagedEnvironmentCheckResult{Kind: "media_codec", Reference: MediaCodecDependencyID + "/" + spec.version, Locator: locator,
		Status: "unavailable", Reason: "MEDIA_CODEC_OWNER_MATERIAL_UNAVAILABLE"}
	status, err := mediaCodecStatus(root, spec, cache)
	if err == nil && verifyRuns == nil {
		result.Reason = "MEDIA_CODEC_PRIVATE_PREPARATION_REQUIRED"
		return result
	}
	if err == nil {
		err = verifyRuns(ctx, filepath.Join(root, "bin", "ffmpeg"+spec.suffix), filepath.Join(root, "bin", "ffprobe"+spec.suffix))
	}
	if err == nil {
		result.Reason = "MEDIA_CODEC_OWNER_MATERIAL_VERIFIED_SELECTION_REQUIRED"
		result.MediaCodec = &status
	}
	return result
}

func checkSyncESpeakNG(dataRoot, depsScope string) ManagedEnvironmentCheckResult {
	locator := filepath.ToSlash(filepath.Join(depsScope, "espeak-ng", ESpeakNGDependencyVersion))
	root := filepath.Join(dataRoot, filepath.FromSlash(locator))
	result := ManagedEnvironmentCheckResult{
		Kind:      "espeak_ng",
		Reference: ESpeakNGDependencyID + "/" + ESpeakNGDependencyVersion,
		Locator:   locator,
		Status:    "unavailable",
		Reason:    "ESPEAK_NG_OWNER_MATERIAL_UNAVAILABLE",
	}
	if status, err := espeakNGStatus(root); err == nil {
		result.Reason = "ESPEAK_NG_OWNER_MATERIAL_VERIFIED_SELECTION_REQUIRED"
		result.ESpeakNG = &status
	}
	return result
}

func checkSyncManagedImagePackage(dataRoot, baseScope string, spec managedImageBackendPackageSpec) ManagedEnvironmentCheckResult {
	backendsPath := filepath.Join(dataRoot, baseScope, "managed-image-backends")
	result := ManagedEnvironmentCheckResult{Kind: "managed_image_package", Reference: spec.BackendName + "/" + spec.ReleaseTag,
		Locator: filepath.ToSlash(filepath.Join(baseScope, "managed-image-backends", spec.InstallDirName)),
		Status:  "unavailable", Reason: "MANAGED_IMAGE_PACKAGE_OWNER_MATERIAL_UNAVAILABLE"}
	executable, workingDir, err := verifyManagedImageBackendPackage(backendsPath, spec.BackendName, spec)
	if err == nil {
		status := managedImageBackendDependencyStatusFromConfig(&ManagedImageBackendConfig{
			BackendName: spec.BackendName, WorkingDir: workingDir,
			Args: []string{"--backend-executable", executable},
		}, spec)
		result.Reason = "MANAGED_IMAGE_PACKAGE_OWNER_MATERIAL_VERIFIED_SELECTION_REQUIRED"
		result.ImageBackend = &status
	}
	return result
}

// @nimi-authority: rule.nimi.runtime.local-compute.r077
func checkSyncFixedDependencies(ctx context.Context, dataRoot, baseScope, depsScope string, execute bool, mediaCodecCache *mediaCodecHotCache) []ManagedEnvironmentCheckResult {
	var results []ManagedEnvironmentCheckResult
	codecRoot := filepath.Join(dataRoot, depsScope, "media-codec")
	knownCodecs := map[string]struct{}{}
	if spec, err := mediaCodecSpecFor(currentGOOS(), currentGOARCH()); err == nil {
		knownCodecs[spec.directory] = struct{}{}
		if _, err := os.Lstat(filepath.Join(codecRoot, spec.directory)); !os.IsNotExist(err) {
			probe := videomedia.VerifyCodecRuns
			if !execute {
				probe = nil
			}
			results = append(results, checkSyncMediaCodecWithCache(ctx, dataRoot, depsScope, spec, probe, mediaCodecCache))
		}
	}
	results = append(results, unclaimedManagedRootEntries(codecRoot, filepath.ToSlash(filepath.Join(depsScope, "media-codec")), knownCodecs)...)
	espeakRoot := filepath.Join(dataRoot, depsScope, "espeak-ng")
	knownESpeak := map[string]struct{}{}
	if currentGOOS() == "windows" && currentGOARCH() == "amd64" {
		knownESpeak[ESpeakNGDependencyVersion] = struct{}{}
		if _, err := os.Lstat(filepath.Join(espeakRoot, ESpeakNGDependencyVersion)); !os.IsNotExist(err) {
			results = append(results, checkSyncESpeakNG(dataRoot, depsScope))
		}
	}
	results = append(results, unclaimedManagedRootEntries(espeakRoot, filepath.ToSlash(filepath.Join(depsScope, "espeak-ng")), knownESpeak)...)
	imageRoot := filepath.Join(dataRoot, baseScope, "managed-image-backends")
	knownPackages := map[string]struct{}{}
	if spec, ok := resolveManagedImageBackendPackageSpecForCurrentHost("stablediffusion-ggml"); ok && spec.Supported && spec.PackageFormat == managedImageBackendPackageFormatDirectArchive && spec.LaunchMode == managedImageBackendLaunchModeRuntimeWrapper {
		knownPackages[spec.InstallDirName] = struct{}{}
		if _, err := os.Lstat(filepath.Join(imageRoot, spec.InstallDirName)); !os.IsNotExist(err) {
			results = append(results, checkSyncManagedImagePackage(dataRoot, baseScope, spec))
		}
	}
	results = append(results, unclaimedManagedRootEntries(imageRoot, filepath.ToSlash(filepath.Join(baseScope, "managed-image-backends")), knownPackages)...)
	return results
}
