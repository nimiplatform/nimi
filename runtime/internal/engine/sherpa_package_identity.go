package engine

import (
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"strings"
)

// @nimi-authority: rule.nimi.runtime.local-compute.supervised-inference-engines

const (
	SherpaPackageVersion               = "1.13.8"
	SherpaPackagePairedORTVersion      = "1.31.0"
	SherpaPackageABI                   = "sherpa-onnx-c-api/1.13.8+ort-1.31.0.1008"
	SherpaPackageSelectedSourceVersion = "release-" + SherpaPackageVersion + "+ort-" + SherpaPackagePairedORTVersion

	// Windows amd64 pinned upstream archives and extracted artifacts.
	SherpaPackageAssetName     = "sherpa-onnx-v1.13.8-win-x64-shared-MD-Release-no-tts-lib.tar.bz2"
	SherpaPackageArchiveURL    = "https://github.com/k2-fsa/sherpa-onnx/releases/download/v1.13.8/sherpa-onnx-v1.13.8-win-x64-shared-MD-Release-no-tts-lib.tar.bz2"
	SherpaPackageArchiveSHA256 = "b90992b888710715d613a4fedcd75d5b4db294ef64f3194e4f77ea0a8b387441" // pragma: allowlist secret -- public archive checksum
	SherpaPackageArchiveBytes  = int64(6907798)

	SherpaPairedORTAssetName     = "onnxruntime-1.31.0-cp312-cp312-win_amd64.whl"
	SherpaPairedORTArchiveURL    = "https://files.pythonhosted.org/packages/be/ed/b12cea136ccd7b03d924f46b8393faf7ceac21115c0c50e729faa248cf23/onnxruntime-1.31.0-cp312-cp312-win_amd64.whl"
	SherpaPairedORTArchiveSHA256 = "09d56445c1753e66e0912de69d3f0184016ad9a191dcd6925bf5dd570d2bfbe5" // pragma: allowlist secret -- public archive checksum
	SherpaPairedORTArchiveBytes  = int64(14888841)

	SherpaPackagePrimaryLibraryName   = "sherpa-onnx-c-api.dll"
	SherpaPackagePairedORTLibraryName = "onnxruntime.dll"

	SherpaPrimaryLibrarySHA256       = "5616605dc07ffbcf1cd6a001c2c76e826b9e1710e0fe17dfc3412de3a28df6a5" // pragma: allowlist secret -- public binary checksum
	SherpaPrimaryLibraryBytes        = int64(2882048)
	SherpaPairedORTLibrarySHA256     = "aa7737cc5c987286f09f6f12304fa786ea697b11b4ca7ab59a027ff4ce343a9c" // pragma: allowlist secret -- public binary checksum
	SherpaPairedORTLibraryBytes      = int64(19288928)
	SherpaUpstreamLicenseSHA256      = "cfc7749b96f63bd31c3c42b5c471bf756814053e847c10f3eb003417bc523d30" // pragma: allowlist secret -- public license checksum
	SherpaUpstreamLicenseBytes       = int64(11358)
	SherpaORTLicenseSHA256           = "c250d6278f0b47a6439fb7592b08b58a55eb9f535aa49a1db63211c3f982b674" // pragma: allowlist secret -- public license checksum
	SherpaORTLicenseBytes            = int64(1094)
	SherpaORTThirdPartyNoticesSHA256 = "c53a76501ef60db6f865f20599f220761201ac4057683acefdab37d861b86622" // pragma: allowlist secret -- public notices checksum
	SherpaORTThirdPartyNoticesBytes  = int64(344457)

	// macOS Apple Silicon (darwin/arm64) pinned upstream archives and extracted artifacts.
	SherpaDarwinPackageAssetName     = "sherpa-onnx-v1.13.8-osx-arm64-shared-no-tts-lib.tar.bz2"
	SherpaDarwinPackageArchiveURL    = "https://github.com/k2-fsa/sherpa-onnx/releases/download/v1.13.8/sherpa-onnx-v1.13.8-osx-arm64-shared-no-tts-lib.tar.bz2"
	SherpaDarwinPackageArchiveSHA256 = "f3e0cbd86cc3f38dad30c97921b40e9a8bcc6f2c943777eb76ad77176993e417" // pragma: allowlist secret -- public archive checksum
	SherpaDarwinPackageArchiveBytes  = int64(8292111)

	SherpaDarwinPairedORTAssetName     = ONNXRuntimeDarwinAssetName
	SherpaDarwinPairedORTArchiveURL    = ONNXRuntimeDarwinArchiveURL
	SherpaDarwinPairedORTArchiveSHA256 = ONNXRuntimeDarwinArchiveSHA256
	SherpaDarwinPairedORTArchiveBytes  = ONNXRuntimeDarwinArchiveBytes

	SherpaDarwinPrimaryLibraryName   = "libsherpa-onnx-c-api.dylib"
	SherpaDarwinPairedORTLibraryName = "libonnxruntime.dylib"

	SherpaDarwinPrimaryLibrarySHA256       = "ae729669633008692c670d4e4c942db7ea5bdc38abc2f479516062d48849e9d1" // pragma: allowlist secret -- public binary checksum
	SherpaDarwinPrimaryLibraryBytes        = int64(2999920)
	SherpaDarwinPairedORTLibrarySHA256     = ONNXRuntimeDarwinLibrarySHA256
	SherpaDarwinPairedORTLibraryBytes      = int64(33037336)
	SherpaDarwinORTLicenseSHA256           = ONNXRuntimeDarwinLicenseSHA256
	SherpaDarwinORTLicenseBytes            = int64(1073)
	SherpaDarwinORTThirdPartyNoticesSHA256 = ONNXRuntimeDarwinNoticesSHA256
	SherpaDarwinORTThirdPartyNoticesBytes  = int64(338088)
)

// SherpaPackageIdentity defines the pinned Sherpa-ONNX supervised package and
// its isolated paired ONNX Runtime shared library for one target platform.
type SherpaPackageIdentity struct {
	Platform               string
	Version                string
	PairedORTVersion       string
	ABI                    string
	AssetName              string
	ArchiveURL             string
	ArchiveSHA256          string
	ArchiveBytes           int64
	TarPrimaryLibraryEntry string
	ORTAssetName           string
	ORTArchiveURL          string
	ORTArchiveSHA256       string
	ORTArchiveBytes        int64
	ORTWheelLibraryEntry   string
	PrimaryLibraryName     string
	PairedORTName          string
	AcceleratorPlane       string
	AdmittedFiles          []string
	PinnedFileSHA256       map[string]string
	PinnedFileBytes        map[string]int64
}

var sherpaWin64AdmittedFiles = []string{
	SherpaPackagePrimaryLibraryName,
	SherpaPackagePairedORTLibraryName,
	"LICENSE",
	"NOTICE.txt",
	"ORT-LICENSE",
	"ORT-ThirdPartyNotices.txt",
}

var sherpaDarwinArm64AdmittedFiles = []string{
	SherpaDarwinPrimaryLibraryName,
	SherpaDarwinPairedORTLibraryName,
	"LICENSE",
	"NOTICE.txt",
	"ORT-LICENSE",
	"ORT-ThirdPartyNotices.txt",
}

// SherpaPackageForPlatform returns the pinned Sherpa-ONNX supervised package identity for platform.
func SherpaPackageForPlatform(platform string) (SherpaPackageIdentity, error) {
	switch strings.ToLower(strings.TrimSpace(platform)) {
	case "windows/amd64":
		identity := SherpaPackageIdentity{
			Platform:               "windows/amd64",
			Version:                SherpaPackageVersion,
			PairedORTVersion:       SherpaPackagePairedORTVersion,
			ABI:                    SherpaPackageABI,
			AssetName:              SherpaPackageAssetName,
			ArchiveURL:             SherpaPackageArchiveURL,
			ArchiveSHA256:          SherpaPackageArchiveSHA256,
			ArchiveBytes:           SherpaPackageArchiveBytes,
			TarPrimaryLibraryEntry: "sherpa-onnx-v1.13.8-win-x64-shared-MD-Release-no-tts-lib/lib/sherpa-onnx-c-api.dll",
			ORTAssetName:           SherpaPairedORTAssetName,
			ORTArchiveURL:          SherpaPairedORTArchiveURL,
			ORTArchiveSHA256:       SherpaPairedORTArchiveSHA256,
			ORTArchiveBytes:        SherpaPairedORTArchiveBytes,
			ORTWheelLibraryEntry:   "onnxruntime/capi/onnxruntime.dll",
			PrimaryLibraryName:     SherpaPackagePrimaryLibraryName,
			PairedORTName:          SherpaPackagePairedORTLibraryName,
			AcceleratorPlane:       "cpu",
			AdmittedFiles:          append([]string(nil), sherpaWin64AdmittedFiles...),
			PinnedFileSHA256: map[string]string{
				SherpaPackagePrimaryLibraryName:   SherpaPrimaryLibrarySHA256,
				SherpaPackagePairedORTLibraryName: SherpaPairedORTLibrarySHA256,
				"LICENSE":                         SherpaUpstreamLicenseSHA256,
				"ORT-LICENSE":                     SherpaORTLicenseSHA256,
				"ORT-ThirdPartyNotices.txt":       SherpaORTThirdPartyNoticesSHA256,
			},
			PinnedFileBytes: map[string]int64{
				SherpaPackagePrimaryLibraryName:   SherpaPrimaryLibraryBytes,
				SherpaPackagePairedORTLibraryName: SherpaPairedORTLibraryBytes,
				"LICENSE":                         SherpaUpstreamLicenseBytes,
				"ORT-LICENSE":                     SherpaORTLicenseBytes,
				"ORT-ThirdPartyNotices.txt":       SherpaORTThirdPartyNoticesBytes,
			},
		}
		notice := sherpaPackageNoticeBytes(identity)
		identity.PinnedFileSHA256["NOTICE.txt"] = sherpaSHA256Hex(notice)
		identity.PinnedFileBytes["NOTICE.txt"] = int64(len(notice))
		return identity, nil
	case "darwin/arm64":
		identity := SherpaPackageIdentity{
			Platform:               "darwin/arm64",
			Version:                SherpaPackageVersion,
			PairedORTVersion:       SherpaPackagePairedORTVersion,
			ABI:                    SherpaPackageABI,
			AssetName:              SherpaDarwinPackageAssetName,
			ArchiveURL:             SherpaDarwinPackageArchiveURL,
			ArchiveSHA256:          SherpaDarwinPackageArchiveSHA256,
			ArchiveBytes:           SherpaDarwinPackageArchiveBytes,
			TarPrimaryLibraryEntry: "sherpa-onnx-v1.13.8-osx-arm64-shared-no-tts-lib/lib/libsherpa-onnx-c-api.dylib",
			ORTAssetName:           SherpaDarwinPairedORTAssetName,
			ORTArchiveURL:          SherpaDarwinPairedORTArchiveURL,
			ORTArchiveSHA256:       SherpaDarwinPairedORTArchiveSHA256,
			ORTArchiveBytes:        SherpaDarwinPairedORTArchiveBytes,
			ORTWheelLibraryEntry:   "onnxruntime/capi/libonnxruntime.1.31.0.dylib",
			PrimaryLibraryName:     SherpaDarwinPrimaryLibraryName,
			PairedORTName:          SherpaDarwinPairedORTLibraryName,
			AcceleratorPlane:       "cpu",
			AdmittedFiles:          append([]string(nil), sherpaDarwinArm64AdmittedFiles...),
			PinnedFileSHA256: map[string]string{
				SherpaDarwinPrimaryLibraryName:   SherpaDarwinPrimaryLibrarySHA256,
				SherpaDarwinPairedORTLibraryName: SherpaDarwinPairedORTLibrarySHA256,
				"LICENSE":                        SherpaUpstreamLicenseSHA256,
				"ORT-LICENSE":                    SherpaDarwinORTLicenseSHA256,
				"ORT-ThirdPartyNotices.txt":      SherpaDarwinORTThirdPartyNoticesSHA256,
			},
			PinnedFileBytes: map[string]int64{
				SherpaDarwinPrimaryLibraryName:   SherpaDarwinPrimaryLibraryBytes,
				SherpaDarwinPairedORTLibraryName: SherpaDarwinPairedORTLibraryBytes,
				"LICENSE":                        SherpaUpstreamLicenseBytes,
				"ORT-LICENSE":                    SherpaDarwinORTLicenseBytes,
				"ORT-ThirdPartyNotices.txt":      SherpaDarwinORTThirdPartyNoticesBytes,
			},
		}
		notice := sherpaPackageNoticeBytes(identity)
		identity.PinnedFileSHA256["NOTICE.txt"] = sherpaSHA256Hex(notice)
		identity.PinnedFileBytes["NOTICE.txt"] = int64(len(notice))
		return identity, nil
	default:
		return SherpaPackageIdentity{}, fmt.Errorf("sherpa-onnx package is unsupported on %s", platform)
	}
}

// SherpaPrimaryLibraryForPlatform returns the primary shared library filename for platform.
func SherpaPrimaryLibraryForPlatform(platform string) string {
	identity, err := SherpaPackageForPlatform(platform)
	if err != nil {
		return ""
	}
	return identity.PrimaryLibraryName
}

// SherpaPackageCompositeDigest returns a deterministic provenance digest covering
// both pinned upstream archives and the exact ABI contract.
func SherpaPackageCompositeDigest(identity SherpaPackageIdentity) string {
	sum := sha256.Sum256([]byte(strings.Join([]string{
		"sherpa-onnx",
		identity.Version,
		identity.PairedORTVersion,
		identity.ABI,
		strings.ToLower(strings.TrimSpace(identity.ArchiveSHA256)),
		strings.ToLower(strings.TrimSpace(identity.ORTArchiveSHA256)),
	}, "|")))
	return hex.EncodeToString(sum[:])
}

func sherpaPackageNoticeBytes(identity SherpaPackageIdentity) []byte {
	return []byte(strings.Join([]string{
		"Nimi Managed Sherpa-ONNX Supervised Engine Package",
		"==================================================",
		"",
		"This directory contains Runtime-verified native libraries isolated for Nimi's",
		"supervised Sherpa-ONNX worker:",
		"",
		"1. sherpa-onnx v" + identity.Version + " (Apache License 2.0, see LICENSE)",
		"   Archive: " + identity.AssetName,
		"   SHA-256: " + identity.ArchiveSHA256,
		"   Binary:  " + identity.PrimaryLibraryName + " (SHA-256 " + identity.PinnedFileSHA256[identity.PrimaryLibraryName] + ")",
		"   Upstream tag LICENSE: https://raw.githubusercontent.com/k2-fsa/sherpa-onnx/v1.13.8/LICENSE",
		"",
		"2. ONNX Runtime v" + identity.PairedORTVersion + " isolated paired CPU runtime (MIT License, see ORT-LICENSE and ORT-ThirdPartyNotices.txt)",
		"   Archive: " + identity.ORTAssetName,
		"   SHA-256: " + identity.ORTArchiveSHA256,
		"   Binary:  " + identity.PairedORTName + " (SHA-256 " + identity.PinnedFileSHA256[identity.PairedORTName] + ")",
		"   Isolated exclusively inside this Sherpa package directory; verified for ORT C API v28+.",
		"",
	}, "\n"))
}

func sherpaSHA256Hex(data []byte) string {
	sum := sha256.Sum256(data)
	return hex.EncodeToString(sum[:])
}
