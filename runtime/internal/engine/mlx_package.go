package engine

import (
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"os"
	"path/filepath"

	"github.com/nimiplatform/nimi/runtime/internal/capabilitydriver"
	"github.com/nimiplatform/nimi/runtime/internal/ortworker"
	"github.com/nimiplatform/nimi/runtime/internal/sherpaworker"
)

// @nimi-authority: rule.nimi.runtime.local-compute.supervised-inference-engines
const (
	MLXDependencyID          = capabilitydriver.VoxCPMMLXDependencyID
	MLXSelectedSourceVersion = capabilitydriver.VoxCPMMLXPackageVersion
)

// The source supervisor supplies the workspace explicitly. A sealed Runtime
// resolves exclusively from its installed application, even with this variable set.
func RuntimeMLXBundleTrustConfig() (MLXBundleTrustConfig, error) {
	cfg, err := DefaultMLXBundleTrustConfig("", "")
	if err != nil || cfg.TeamID != "" || cfg.ExpectedMetallibSHA256 != "" {
		return cfg, err
	}
	root := os.Getenv("NIMI_SOURCE_RUNTIME_REPO_ROOT")
	if !filepath.IsAbs(root) || filepath.Clean(root) != root {
		return MLXBundleTrustConfig{}, fmt.Errorf("source MLX package requires the source supervisor workspace")
	}
	stage := filepath.Join(root, ".nimi", "local", "mlx-runner-arm64")
	cfg.DevRunnerPath = filepath.Join(stage, MLXRunnerExecutableName)
	cfg.DevMetallibPath = filepath.Join(stage, MLXMetallibFilename)
	return cfg, nil
}

func currentMLXBundle() (MLXResolvedBundle, error) {
	cfg, err := RuntimeMLXBundleTrustConfig()
	if err != nil {
		return MLXResolvedBundle{}, err
	}
	return ResolveMLXRunnerBundle(cfg)
}

func (bundle MLXResolvedBundle) packageDigest() string {
	sum := sha256.Sum256([]byte(bundle.RunnerSHA256 + "\n" + bundle.MetallibSHA256))
	return hex.EncodeToString(sum[:])
}

// BundledInferencePaths names the installed product artifacts, or the explicitly
// staged source runner. These paths are derived by the owner, never from PATH.
type InferencePackagePaths struct {
	Root      string
	Binary    string
	Metallib  string
	PairedORT string
}

func BundledInferencePaths(kind EngineKind) (InferencePackagePaths, bool) {
	switch kind {
	case EngineONNXRuntime:
		if path := ortworker.BundledORTLibraryPath(); path != "" {
			return InferencePackagePaths{Root: filepath.Dir(path), Binary: path}, true
		}
	case EngineSherpaONNX:
		if dir := sherpaworker.BundledSherpaPackageDir(); dir != "" {
			if identity, err := SherpaPackageForPlatform("darwin/arm64"); err == nil {
				return InferencePackagePaths{
					Root:      dir,
					Binary:    filepath.Join(dir, identity.PrimaryLibraryName),
					PairedORT: filepath.Join(dir, identity.PairedORTName),
				}, true
			}
		}
	case EngineMLX:
		cfg, err := RuntimeMLXBundleTrustConfig()
		if err != nil {
			break
		}
		if cfg.TeamID == "" {
			stage, err := filepath.EvalSymlinks(filepath.Dir(cfg.DevRunnerPath))
			if err != nil {
				break
			}
			return InferencePackagePaths{Root: stage, Binary: filepath.Join(stage, MLXRunnerExecutableName), Metallib: filepath.Join(stage, MLXMetallibFilename)}, true
		}
		app, err := macOSAppBundleRootFromRuntimeExecutable(cfg.InstalledRuntimeExecutablePath)
		if err == nil {
			return InferencePackagePaths{Root: filepath.Join(app, "Contents"), Binary: filepath.Join(app, MLXBundledExecutableRelPath), Metallib: filepath.Join(app, MLXBundledMetallibRelPath)}, true
		}
	}
	return InferencePackagePaths{}, false
}

// InspectBundledInferencePackage runs during Prepare, receipt restoration and
// explicit checks. Normal Job admission retains the prepared source identity.
func InspectBundledInferencePackage(kind EngineKind) (EngineBinaryDependencyStatus, error) {
	paths, ok := BundledInferencePaths(kind)
	if !ok {
		return EngineBinaryDependencyStatus{}, fmt.Errorf("no bundled %s package on this host", kind)
	}
	status := EngineBinaryDependencyStatus{Engine: string(kind), Platform: "darwin/arm64", BinaryPath: paths.Binary, AssetName: filepath.Base(paths.Binary)}
	switch kind {
	case EngineMLX:
		b, err := currentMLXBundle()
		if err != nil {
			return status, err
		}
		status.Version, status.AcceleratorPlane, status.SHA256 = MLXPackageVersion, "metal", b.packageDigest()
		status.PackageFileSHA256 = map[string]string{MLXRunnerExecutableName: b.RunnerSHA256, MLXMetallibFilename: b.MetallibSHA256}
		status.Detail = "Bundled MLX runner and Metal library verified"
	case EngineSherpaONNX:
		return inspectBundledSherpaPackage(paths.Root, sherpaworker.VerifyBundledSherpaLibraries)
	default:
		identity, err := ONNXRuntimePackageForPlatform(status.Platform)
		if err != nil {
			return status, err
		}
		if err := ortworker.VerifyBundledORTLibrary(); err != nil {
			return status, err
		}
		status.Version, status.AcceleratorPlane, status.SHA256 = ONNXRuntimePackageVersion, identity.AcceleratorPlane, identity.ArchiveSHA256
		status.Detail = "Bundled ONNX Runtime CPU library verified"
	}
	info, err := os.Stat(paths.Binary)
	if err != nil {
		return status, err
	}
	status.BinarySizeBytes = info.Size()
	return status, nil
}
