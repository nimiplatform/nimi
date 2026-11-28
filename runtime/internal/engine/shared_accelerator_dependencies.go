package engine

import (
	"context"
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"strings"
)

const (
	NVIDIACUDAUserSpaceRuntimeDependencyID   = "nvidia-cuda-user-space-runtime"
	NVIDIACUDA13UserSpaceRuntimeDependencyID = "nvidia-cuda13-user-space-runtime"
	NVIDIACUDAUserSpaceRuntimeVersion        = "cuda_major=12;cuda_minor=8;source=sd-master-995-fd21ecf"
	NVIDIACUDA13UserSpaceRuntimeVersion      = "cuda_major=13;audio.cpp=v0.9.6;cuda_minor=3"
)

type SharedAcceleratorDependencyState string

const (
	SharedAcceleratorDependencyReadySystem                        SharedAcceleratorDependencyState = "ready_system"
	SharedAcceleratorDependencyReadyManaged                       SharedAcceleratorDependencyState = "ready_managed"
	SharedAcceleratorDependencyMaterializableRequiresConfirmation SharedAcceleratorDependencyState = "materializable_requires_confirmation"
	SharedAcceleratorDependencyRepairRequired                     SharedAcceleratorDependencyState = "repair_required"
	SharedAcceleratorDependencyFailed                             SharedAcceleratorDependencyState = "failed"
	SharedAcceleratorDependencyUnsupported                        SharedAcceleratorDependencyState = "unsupported"
)

type SharedAcceleratorDependencyStatus struct {
	DependencyID           string
	Version                string
	HostProfileID          string
	ConsumerID             string
	State                  SharedAcceleratorDependencyState
	Source                 string
	CanonicalRoot          string
	SelectedSourceRecordID string
	Detail                 string
	RequiredArtifacts      []string
}

type sharedAcceleratorDependencyManagedSource struct {
	SourceID       string
	ArchiveURL     string
	ArchiveSHA256  string
	ReleaseVersion string
	ReleaseAsset   string
	InstallDirName string
}

var nvidiaCUDAUserSpaceRuntimeRequiredArtifacts = []string{
	"cudart64_12.dll",
	"cublas64_12.dll",
	"cublasLt64_12.dll",
}

var nvidiaCUDAUserSpaceRuntimeManagedSource = sharedAcceleratorDependencyManagedSource{
	SourceID:       "sdcpp-master-995-fd21ecf-cuda12.8-win-x64-runtime",
	ArchiveURL:     "https://github.com/leejet/stable-diffusion.cpp/releases/download/master-995-fd21ecf/cudart-sd-bin-win-cu12-x64.zip",
	ArchiveSHA256:  "fe20366827d357c00797eebb58244dddab7fd9a348d70090c3871004c320f38d", // pragma: allowlist secret -- public archive checksum
	ReleaseVersion: "master-995-fd21ecf",
	ReleaseAsset:   "cudart-sd-bin-win-cu12-x64.zip",
	InstallDirName: "nvidia-cuda12.8-sdcpp-fd21ecf",
}

var nvidiaCUDA13UserSpaceRuntimeRequiredArtifacts = []string{
	"cublas64_13.dll",
	"cublasLt64_13.dll",
	"cufft64_12.dll",
	"cudart64_13.dll",
}

var nvidiaCUDA13UserSpaceRuntimeManagedSource = sharedAcceleratorDependencyManagedSource{
	SourceID:       "audiocpp-0.9.6-cuda13.3-win-x64-runtime",
	ArchiveURL:     "https://github.com/0xShug0/audio.cpp/releases/download/v0.9.6/audio-v0.9.6-cudart-windows-x64-cuda13.3.zip",
	ArchiveSHA256:  "79cb17e005b0f614b2938dc3294c98e80ee9aafd696492ccefb0247faef4aac2", // pragma: allowlist secret -- public archive checksum
	ReleaseVersion: "v0.9.6",
	ReleaseAsset:   "audio-v0.9.6-cudart-windows-x64-cuda13.3.zip",
	InstallDirName: "nvidia-cuda13.3-audiocpp-0.9.6",
}

type sharedAcceleratorDependencySpec struct {
	DependencyID      string
	Version           string
	RequiredArtifacts []string
	ManagedSource     sharedAcceleratorDependencyManagedSource
}

func NormalizeSharedAcceleratorDependencyID(raw string) string {
	trimmed := strings.ToLower(strings.TrimSpace(raw))
	switch trimmed {
	case "", "cuda-user-space-runtime", NVIDIACUDAUserSpaceRuntimeDependencyID:
		return NVIDIACUDAUserSpaceRuntimeDependencyID
	case NVIDIACUDA13UserSpaceRuntimeDependencyID:
		return NVIDIACUDA13UserSpaceRuntimeDependencyID
	default:
		return trimmed
	}
}

func sharedAcceleratorDependencySpecForID(raw string) (sharedAcceleratorDependencySpec, bool) {
	switch NormalizeSharedAcceleratorDependencyID(raw) {
	case NVIDIACUDAUserSpaceRuntimeDependencyID:
		return sharedAcceleratorDependencySpec{
			DependencyID:      NVIDIACUDAUserSpaceRuntimeDependencyID,
			Version:           NVIDIACUDAUserSpaceRuntimeVersion,
			RequiredArtifacts: append([]string(nil), nvidiaCUDAUserSpaceRuntimeRequiredArtifacts...),
			ManagedSource:     nvidiaCUDAUserSpaceRuntimeManagedSource,
		}, true
	case NVIDIACUDA13UserSpaceRuntimeDependencyID:
		return sharedAcceleratorDependencySpec{
			DependencyID:      NVIDIACUDA13UserSpaceRuntimeDependencyID,
			Version:           NVIDIACUDA13UserSpaceRuntimeVersion,
			RequiredArtifacts: append([]string(nil), nvidiaCUDA13UserSpaceRuntimeRequiredArtifacts...),
			ManagedSource:     nvidiaCUDA13UserSpaceRuntimeManagedSource,
		}, true
	default:
		return sharedAcceleratorDependencySpec{}, false
	}
}

func (m *Manager) ResolveSharedAcceleratorDependency(dependencyID string, consumerID string) SharedAcceleratorDependencyStatus {
	m.mu.RLock()
	dependenciesPath := strings.TrimSpace(m.sharedAcceleratorDependenciesPath)
	m.mu.RUnlock()
	return resolveAcceleratorAt(dependenciesPath, dependencyID, consumerID)
}

func resolveAcceleratorAt(dependenciesPath, dependencyID, consumerID string) SharedAcceleratorDependencyStatus {
	normalizedID := NormalizeSharedAcceleratorDependencyID(dependencyID)
	spec, supported := sharedAcceleratorDependencySpecForID(normalizedID)
	// Identity, eligibility and system-source diagnostics use one current
	// observation. The next resolver call probes independently again.
	var gpuVendor string
	var driverVisible bool
	if currentGOOS() == "windows" && currentGOARCH() == "amd64" {
		gpuVendor, driverVisible = detectHostGPU()
	}
	status := SharedAcceleratorDependencyStatus{
		DependencyID:      normalizedID,
		Version:           spec.Version,
		HostProfileID:     currentHostAcceleratorProfileID(gpuVendor),
		ConsumerID:        strings.TrimSpace(consumerID),
		RequiredArtifacts: append([]string(nil), spec.RequiredArtifacts...),
	}
	if !supported {
		status.State = SharedAcceleratorDependencyUnsupported
		status.Source = "unavailable"
		status.Detail = "unsupported shared accelerator dependency"
		return status
	}
	if currentGOOS() != "windows" || currentGOARCH() != "amd64" || !strings.EqualFold(gpuVendor, "nvidia") {
		status.State = SharedAcceleratorDependencyUnsupported
		status.Source = "unavailable"
		status.Detail = "host accelerator profile does not admit Windows NVIDIA CUDA dependency"
		return status
	}
	if systemRoot, ok, detail := verifiedSystemNVIDIACUDARuntimeRootForSpec(spec, func() (string, bool) { return gpuVendor, driverVisible }); ok {
		status.State = SharedAcceleratorDependencyReadySystem
		status.Source = "compatible_system"
		status.CanonicalRoot = systemRoot
		status.SelectedSourceRecordID = selectedAcceleratorDependencySourceRecordID(status.DependencyID, status.HostProfileID, status.Source, systemRoot)
		status.Detail = "nvidia_cuda_user_space_runtime state=ready_system source=compatible_system"
		return status
	} else if strings.TrimSpace(detail) != "" {
		status.Detail = detail
	}
	canonicalRoot, ready, repairDetail := verifiedManagedNVIDIACUDARuntimeRootForSpec(dependenciesPath, spec)
	if ready {
		status.State = SharedAcceleratorDependencyReadyManaged
		status.Source = "runtime_managed"
		status.CanonicalRoot = canonicalRoot
		status.SelectedSourceRecordID = selectedAcceleratorDependencySourceRecordID(status.DependencyID, status.HostProfileID, status.Source, canonicalRoot)
		status.Detail = "nvidia_cuda_user_space_runtime state=ready_managed source=runtime_managed"
		return status
	}
	if strings.TrimSpace(repairDetail) != "" {
		status.State = SharedAcceleratorDependencyRepairRequired
		status.Source = "runtime_managed"
		status.CanonicalRoot = canonicalRoot
		status.Detail = repairDetail
		return status
	}
	status.State = SharedAcceleratorDependencyMaterializableRequiresConfirmation
	status.Source = "runtime_managed"
	status.Detail = strings.Join([]string{
		"nvidia_cuda_user_space_runtime state=materializable_requires_confirmation",
		"source=runtime_managed",
		"first_network_materialization_requires_confirmation=true",
		"install_location=nimi_data_runtime_dependency_directory",
		"system_path_mutation=false",
	}, "; ")
	return status
}

// @nimi-authority: rule.nimi.runtime.local-compute.r051
func (m *Manager) EnsureSharedAcceleratorDependency(ctx context.Context, dependencyID string) (SharedAcceleratorDependencyStatus, error) {
	if err := m.verifyExecutionState(); err != nil {
		return SharedAcceleratorDependencyStatus{}, err
	}
	// Recheck readiness under the physical install lock. Different consumers
	// and a canceled Job's replacement must not race rename/backup/promotion.
	m.mu.Lock()
	installLock := &m.cuda12Install
	if NormalizeSharedAcceleratorDependencyID(dependencyID) == NVIDIACUDA13UserSpaceRuntimeDependencyID {
		installLock = &m.cuda13Install
	}
	if *installLock == nil {
		*installLock = make(chan struct{}, 1)
	}
	gate := *installLock
	m.mu.Unlock()
	select {
	case gate <- struct{}{}:
		defer func() { <-gate }()
	case <-ctx.Done():
		return SharedAcceleratorDependencyStatus{}, ctx.Err()
	}
	if err := ctx.Err(); err != nil {
		return SharedAcceleratorDependencyStatus{}, err
	}
	status := m.ResolveSharedAcceleratorDependency(dependencyID, "")
	switch status.State {
	case SharedAcceleratorDependencyReadySystem, SharedAcceleratorDependencyReadyManaged:
		return status, nil
	case SharedAcceleratorDependencyUnsupported:
		return status, fmt.Errorf("%s", strings.TrimSpace(status.Detail))
	}
	normalizedID := NormalizeSharedAcceleratorDependencyID(dependencyID)
	spec, supported := sharedAcceleratorDependencySpecForID(normalizedID)
	if !supported {
		return status, fmt.Errorf("unsupported shared accelerator dependency %q", dependencyID)
	}
	m.mu.RLock()
	dependenciesPath := strings.TrimSpace(m.sharedAcceleratorDependenciesPath)
	m.mu.RUnlock()
	if strings.TrimSpace(dependenciesPath) == "" {
		return status, fmt.Errorf("shared accelerator dependency root is required")
	}
	if err := installManagedNVIDIACUDAUserSpaceRuntime(m.archiveContext(ctx), dependenciesPath, spec, m.fixedService); err != nil {
		status.State = SharedAcceleratorDependencyFailed
		status.Detail = err.Error()
		return status, err
	}
	return m.ResolveSharedAcceleratorDependency(normalizedID, ""), nil
}

func (m *Manager) SharedAcceleratorDependencyProcessEnv(dependencyID string) (map[string]string, error) {
	status := m.ResolveSharedAcceleratorDependency(dependencyID, "")
	if status.State != SharedAcceleratorDependencyReadySystem && status.State != SharedAcceleratorDependencyReadyManaged {
		return nil, fmt.Errorf("shared accelerator dependency %s is not ready: %s", status.DependencyID, status.State)
	}
	if strings.TrimSpace(status.CanonicalRoot) == "" {
		return nil, fmt.Errorf("shared accelerator dependency %s has no canonical root", status.DependencyID)
	}
	return map[string]string{
		"PATH": status.CanonicalRoot + string(os.PathListSeparator) + os.Getenv("PATH"),
	}, nil
}

func currentHostAcceleratorProfileID(gpuVendor string) string {
	if currentGOOS() == "windows" && currentGOARCH() == "amd64" && strings.EqualFold(gpuVendor, "nvidia") {
		return "windows-amd64-nvidia-cuda"
	}
	if currentGOOS() == "darwin" && currentGOARCH() == "arm64" {
		return "darwin-arm64-apple-metal"
	}
	return currentGOOS() + "-" + currentGOARCH() + "-cpu"
}

func selectedAcceleratorDependencySourceRecordID(dependencyID string, hostProfileID string, source string, canonicalRoot string) string {
	seed := strings.Join([]string{
		strings.TrimSpace(dependencyID),
		strings.TrimSpace(hostProfileID),
		strings.TrimSpace(source),
		filepath.Clean(strings.TrimSpace(canonicalRoot)),
	}, "|")
	replacer := strings.NewReplacer("\\", "-", "/", "-", ":", "-", " ", "-", "|", "-")
	return strings.ToLower(replacer.Replace(seed))
}

func verifiedManagedNVIDIACUDARuntimeRoot(dependenciesPath string) (string, bool, string) {
	spec, _ := sharedAcceleratorDependencySpecForID(NVIDIACUDAUserSpaceRuntimeDependencyID)
	return verifiedManagedNVIDIACUDARuntimeRootForSpec(dependenciesPath, spec)
}

func verifiedManagedNVIDIACUDARuntimeRootForSpec(dependenciesPath string, spec sharedAcceleratorDependencySpec) (string, bool, string) {
	if strings.TrimSpace(dependenciesPath) == "" {
		return "", false, ""
	}
	root, err := filepath.Abs(filepath.Clean(filepath.Join(dependenciesPath, spec.ManagedSource.InstallDirName)))
	if err != nil {
		return "", false, fmt.Sprintf("canonicalize managed CUDA dependency root: %v", err)
	}
	if _, err := os.Stat(root); err != nil {
		if os.IsNotExist(err) {
			return root, false, ""
		}
		return root, false, fmt.Sprintf("stat managed CUDA dependency root: %v", err)
	}
	for _, artifact := range spec.RequiredArtifacts {
		if ok, err := artifactExistsCaseInsensitive(root, artifact); err != nil {
			return root, false, fmt.Sprintf("verify managed CUDA artifact %s: %v", artifact, err)
		} else if !ok {
			return root, false, "managed CUDA dependency artifact missing: " + artifact
		}
	}
	return root, true, ""
}

func verifiedSystemNVIDIACUDARuntimeRoot() (string, bool, string) {
	spec, _ := sharedAcceleratorDependencySpecForID(NVIDIACUDAUserSpaceRuntimeDependencyID)
	return verifiedSystemNVIDIACUDARuntimeRootForSpec(spec, detectHostGPU)
}

func verifiedSystemNVIDIACUDARuntimeRootForSpec(spec sharedAcceleratorDependencySpec, probeGPU func() (string, bool)) (string, bool, string) {
	if currentGOOS() != "windows" {
		return "", false, ""
	}
	for _, root := range systemNVIDIACUDARuntimeCandidates() {
		if canonicalRoot, ok := verifiedNVIDIACUDARuntimeRootForArtifacts(root, spec.RequiredArtifacts); ok {
			return canonicalRoot, false, "system CUDA user-space runtime candidates exist but runtime lacks admitted version, driver compatibility, and source identity proof"
		}
	}
	if vendor, driverVisible := probeGPU(); driverVisible && strings.EqualFold(vendor, "nvidia") {
		return "", false, "NVIDIA driver is visible but runtime lacks admitted CUDA user-space source identity proof"
	}
	return "", false, ""
}

func systemNVIDIACUDARuntimeCandidates() []string {
	var candidates []string
	seen := make(map[string]struct{})
	add := func(root string) {
		trimmed := strings.TrimSpace(root)
		if trimmed == "" {
			return
		}
		for _, candidate := range []string{trimmed, filepath.Join(trimmed, "bin")} {
			cleaned, err := filepath.Abs(filepath.Clean(candidate))
			if err != nil {
				continue
			}
			key := strings.ToLower(cleaned)
			if _, ok := seen[key]; ok {
				continue
			}
			seen[key] = struct{}{}
			candidates = append(candidates, cleaned)
		}
	}
	for _, key := range []string{"CUDA_PATH", "CUDA_HOME"} {
		add(os.Getenv(key))
	}
	programFiles := strings.TrimSpace(os.Getenv("ProgramFiles"))
	if programFiles == "" {
		programFiles = `C:\Program Files`
	}
	cudaRoot := filepath.Join(programFiles, "NVIDIA GPU Computing Toolkit", "CUDA")
	if entries, err := os.ReadDir(cudaRoot); err == nil {
		var versionRoots []string
		for _, entry := range entries {
			if entry.IsDir() {
				versionRoots = append(versionRoots, filepath.Join(cudaRoot, entry.Name()))
			}
		}
		sort.Sort(sort.Reverse(sort.StringSlice(versionRoots)))
		for _, root := range versionRoots {
			add(root)
		}
	}
	return candidates
}

func verifiedNVIDIACUDARuntimeRoot(root string) (string, bool) {
	return verifiedNVIDIACUDARuntimeRootForArtifacts(root, nvidiaCUDAUserSpaceRuntimeRequiredArtifacts)
}

func verifiedNVIDIACUDARuntimeRootForArtifacts(root string, requiredArtifacts []string) (string, bool) {
	canonicalRoot, err := filepath.Abs(filepath.Clean(strings.TrimSpace(root)))
	if err != nil || canonicalRoot == "" {
		return "", false
	}
	for _, artifact := range requiredArtifacts {
		if ok, err := artifactExistsCaseInsensitive(canonicalRoot, artifact); err != nil || !ok {
			return canonicalRoot, false
		}
	}
	return canonicalRoot, true
}

func artifactExistsCaseInsensitive(root string, artifactName string) (bool, error) {
	entries, err := os.ReadDir(root)
	if err != nil {
		return false, err
	}
	for _, entry := range entries {
		if entry.IsDir() {
			continue
		}
		if strings.EqualFold(strings.TrimSpace(entry.Name()), strings.TrimSpace(artifactName)) {
			return true, nil
		}
	}
	return false, nil
}

func installManagedNVIDIACUDAUserSpaceRuntime(ctx context.Context, dependenciesPath string, spec sharedAcceleratorDependencySpec, private bool) error {
	source, requiredArtifacts := spec.ManagedSource, spec.RequiredArtifacts
	if err := ctx.Err(); err != nil {
		return err
	}
	if strings.TrimSpace(source.InstallDirName) == "" {
		return fmt.Errorf("managed CUDA dependency install dir name is required")
	}
	if err := os.MkdirAll(dependenciesPath, 0o755); err != nil {
		return fmt.Errorf("create shared accelerator dependency root: %w", err)
	}
	tmpDir, err := os.MkdirTemp(filepath.Dir(dependenciesPath), ".accelerator-dependency-*")
	if err != nil {
		return fmt.Errorf("create managed CUDA dependency temp dir: %w", err)
	}
	defer func() { _ = os.RemoveAll(tmpDir) }()
	archiveURL := strings.TrimSpace(source.ArchiveURL)
	archiveSHA256 := strings.TrimSpace(source.ArchiveSHA256)
	if archiveURL == "" {
		return fmt.Errorf("managed CUDA dependency archive URL is required")
	}
	if err := ctx.Err(); err != nil {
		return err
	}
	archiveName := filepath.Base(archiveURL)
	if archiveName == "." || archiveName == "" {
		archiveName = "payload.zip"
	}
	archivePath := filepath.Join(tmpDir, archiveName)
	archiveHash, err := acquireReleaseArchive(ctx, archiveURL, archiveSHA256, archivePath, downloadProgressFromContext(ctx))
	if err != nil {
		return fmt.Errorf("download managed CUDA dependency: %w", err)
	}
	if expected := archiveSHA256; expected != "" && !strings.EqualFold(expected, archiveHash) {
		return fmt.Errorf("%w: expected=%s actual=%s", ErrEngineBinaryHashMismatch, strings.ToLower(expected), archiveHash)
	}
	if err := ctx.Err(); err != nil {
		return err
	}
	stagedDir := filepath.Join(tmpDir, "payload")
	if err := os.MkdirAll(stagedDir, 0o755); err != nil {
		return fmt.Errorf("create managed CUDA dependency staged dir: %w", err)
	}
	if err := extractManagedPayload(archivePath, stagedDir); err != nil {
		return fmt.Errorf("extract managed CUDA dependency: %w", err)
	}
	if err := ctx.Err(); err != nil {
		return err
	}
	for _, artifact := range requiredArtifacts {
		if ok, err := artifactExistsCaseInsensitive(stagedDir, artifact); err != nil {
			return fmt.Errorf("verify managed CUDA artifact %s: %w", artifact, err)
		} else if !ok {
			return fmt.Errorf("managed CUDA dependency artifact missing: %s", artifact)
		}
	}
	if err := ctx.Err(); err != nil {
		return err
	}
	if private {
		if err := os.WriteFile(filepath.Join(stagedDir, ".nimi-accelerator-family"), []byte(spec.DependencyID), 0600); err != nil {
			return err
		}
	}
	targetDir := filepath.Join(dependenciesPath, source.InstallDirName)
	if err := installManagedBinaryPayload(targetDir, stagedDir); err != nil {
		return fmt.Errorf("promote managed CUDA dependency: %w", err)
	}
	return ctx.Err()
}
