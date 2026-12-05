// @nimi-authority: rule.nimi.runtime.local-compute.supervised-inference-engines
package engine

import (
	"fmt"

	"github.com/nimiplatform/nimi/runtime/internal/capabilitydriver"
	"github.com/nimiplatform/nimi/runtime/internal/ortworker"
)

const (
	ONNXRuntimePackageVersion        = "1.31.0"
	ONNXRuntimeAPIVersion            = 31
	ONNXRuntimeDependencyID          = "onnxruntime.package"
	ONNXRuntimeCPUConsumerID         = "onnxruntime.cpu"
	ONNXRuntimeImageConsumerID       = "onnxruntime.image"
	ONNXRuntimeDocumentConsumerID    = capabilitydriver.DocumentLayoutORTConsumerID
	ONNXRuntimeSelectedSourceVersion = "release-" + ONNXRuntimePackageVersion + "@ort-api-31"

	ONNXRuntimeWinAssetName     = "onnxruntime-1.31.0-cp312-cp312-win_amd64.whl"
	ONNXRuntimeWinArchiveURL    = "https://files.pythonhosted.org/packages/be/ed/b12cea136ccd7b03d924f46b8393faf7ceac21115c0c50e729faa248cf23/onnxruntime-1.31.0-cp312-cp312-win_amd64.whl"
	ONNXRuntimeWinArchiveSHA256 = "09d56445c1753e66e0912de69d3f0184016ad9a191dcd6925bf5dd570d2bfbe5" // pragma: allowlist secret -- public PyPI wheel checksum
	ONNXRuntimeWinArchiveBytes  = int64(14888841)
	ONNXRuntimeWinLibraryName   = "onnxruntime.dll"
	ONNXRuntimeWinLibrarySHA256 = "aa7737cc5c987286f09f6f12304fa786ea697b11b4ca7ab59a027ff4ce343a9c" // pragma: allowlist secret -- public ORT 1.31.0 win_amd64 DLL checksum
	ONNXRuntimeWinLicenseSHA256 = "c250d6278f0b47a6439fb7592b08b58a55eb9f535aa49a1db63211c3f982b674" // pragma: allowlist secret -- public ORT 1.31.0 win_amd64 LICENSE checksum
	ONNXRuntimeWinNoticesSHA256 = "c53a76501ef60db6f865f20599f220761201ac4057683acefdab37d861b86622" // pragma: allowlist secret -- public ORT 1.31.0 win_amd64 ThirdPartyNotices checksum

	ONNXRuntimeDarwinAssetName     = "onnxruntime-1.31.0-cp312-cp312-macosx_14_0_arm64.whl"
	ONNXRuntimeDarwinArchiveURL    = "https://files.pythonhosted.org/packages/b3/bd/2ac094311163b803e3626c3937461d6900934bd56cca7601f6150ff860c3/onnxruntime-1.31.0-cp312-cp312-macosx_14_0_arm64.whl"
	ONNXRuntimeDarwinArchiveSHA256 = ortworker.DarwinArchiveSHA256 // pragma: allowlist secret -- public PyPI wheel checksum
	ONNXRuntimeDarwinArchiveBytes  = int64(20882054)
	ONNXRuntimeDarwinLibraryName   = "libonnxruntime.1.31.0.dylib"
	ONNXRuntimeDarwinLibrarySHA256 = ortworker.DarwinRawLibrarySHA256                                   // pragma: allowlist secret -- public ORT 1.31.0 macosx_14_0_arm64 dylib checksum
	ONNXRuntimeDarwinLicenseSHA256 = "2f07c72751aed99790b8a4869cf2311df85a860b22ded05fa22803587a48922c" // pragma: allowlist secret -- public ORT 1.31.0 macosx_14_0_arm64 LICENSE checksum
	ONNXRuntimeDarwinNoticesSHA256 = "143764b952fdb1a7c69ce653bfba74a7744d6a8a573bfb73e235fba356c83de3" // pragma: allowlist secret -- public ORT 1.31.0 macosx_14_0_arm64 ThirdPartyNotices checksum
)

// ONNXRuntimePackageIdentity pins the exact official upstream wheel, native
// library ABI, and admitted file digests for one supported host tuple.
type ONNXRuntimePackageIdentity struct {
	Platform           string
	AssetName          string
	ArchiveURL         string
	ArchiveSHA256      string
	ArchiveBytes       int64
	LibraryName        string
	AcceleratorPlane   string
	APIVersion         int
	WheelEntries       map[string]string
	AdmittedFiles      []string
	ExpectedFileSHA256 map[string]string
}

func ONNXRuntimePackageForPlatform(platform string) (ONNXRuntimePackageIdentity, error) {
	switch platform {
	case "windows/amd64":
		return ONNXRuntimePackageIdentity{
			Platform:         platform,
			AssetName:        ONNXRuntimeWinAssetName,
			ArchiveURL:       ONNXRuntimeWinArchiveURL,
			ArchiveSHA256:    ONNXRuntimeWinArchiveSHA256,
			ArchiveBytes:     ONNXRuntimeWinArchiveBytes,
			LibraryName:      ONNXRuntimeWinLibraryName,
			AcceleratorPlane: "cpu",
			APIVersion:       ONNXRuntimeAPIVersion,
			WheelEntries: map[string]string{
				"onnxruntime/capi/onnxruntime.dll":  "onnxruntime.dll",
				"onnxruntime/LICENSE":               "LICENSE",
				"onnxruntime/ThirdPartyNotices.txt": "ThirdPartyNotices.txt",
			},
			AdmittedFiles: []string{ONNXRuntimeWinLibraryName, "LICENSE", "ThirdPartyNotices.txt"},
			ExpectedFileSHA256: map[string]string{
				ONNXRuntimeWinLibraryName: ONNXRuntimeWinLibrarySHA256,
				"LICENSE":                 ONNXRuntimeWinLicenseSHA256,
				"ThirdPartyNotices.txt":   ONNXRuntimeWinNoticesSHA256,
			},
		}, nil
	case "darwin/arm64":
		return ONNXRuntimePackageIdentity{
			Platform:         platform,
			AssetName:        ONNXRuntimeDarwinAssetName,
			ArchiveURL:       ONNXRuntimeDarwinArchiveURL,
			ArchiveSHA256:    ONNXRuntimeDarwinArchiveSHA256,
			ArchiveBytes:     ONNXRuntimeDarwinArchiveBytes,
			LibraryName:      ONNXRuntimeDarwinLibraryName,
			AcceleratorPlane: "cpu",
			APIVersion:       ONNXRuntimeAPIVersion,
			WheelEntries: map[string]string{
				"onnxruntime/capi/libonnxruntime.1.31.0.dylib": "libonnxruntime.1.31.0.dylib",
				"onnxruntime/LICENSE":                          "LICENSE",
				"onnxruntime/ThirdPartyNotices.txt":            "ThirdPartyNotices.txt",
			},
			AdmittedFiles: []string{ONNXRuntimeDarwinLibraryName, "LICENSE", "ThirdPartyNotices.txt"},
			ExpectedFileSHA256: map[string]string{
				ONNXRuntimeDarwinLibraryName: ONNXRuntimeDarwinLibrarySHA256,
				"LICENSE":                    ONNXRuntimeDarwinLicenseSHA256,
				"ThirdPartyNotices.txt":      ONNXRuntimeDarwinNoticesSHA256,
			},
		}, nil
	default:
		return ONNXRuntimePackageIdentity{}, fmt.Errorf("ONNX Runtime package is unsupported on %s", platform)
	}
}

func ONNXRuntimeLibraryForPlatform(platform string) string {
	identity, err := ONNXRuntimePackageForPlatform(platform)
	if err != nil {
		return ""
	}
	return identity.LibraryName
}
