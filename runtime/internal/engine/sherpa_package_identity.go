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
	SherpaPairedORTLibrarySHA256     = "aa7737cc5c987286f09f6f12304fa786ea697b11b4ca7ab59a027ff4ce343a9c" // pragma: allowlist secret -- public binary checksum
	SherpaUpstreamLicenseSHA256      = "cfc7749b96f63bd31c3c42b5c471bf756814053e847c10f3eb003417bc523d30" // pragma: allowlist secret -- public license checksum
	SherpaORTLicenseSHA256           = "c250d6278f0b47a6439fb7592b08b58a55eb9f535aa49a1db63211c3f982b674" // pragma: allowlist secret -- public license checksum
	SherpaORTThirdPartyNoticesSHA256 = "c53a76501ef60db6f865f20599f220761201ac4057683acefdab37d861b86622" // pragma: allowlist secret -- public notices checksum
)

// SherpaPackageIdentity defines the pinned Sherpa-ONNX supervised package and
// its isolated paired ONNX Runtime shared library for one target platform.
type SherpaPackageIdentity struct {
	Platform           string
	Version            string
	PairedORTVersion   string
	ABI                string
	AssetName          string
	ArchiveURL         string
	ArchiveSHA256      string
	ArchiveBytes       int64
	ORTAssetName       string
	ORTArchiveURL      string
	ORTArchiveSHA256   string
	ORTArchiveBytes    int64
	PrimaryLibraryName string
	PairedORTName      string
	AcceleratorPlane   string
	AdmittedFiles      []string
	PinnedFileSHA256   map[string]string
}

var sherpaWin64AdmittedFiles = []string{
	SherpaPackagePrimaryLibraryName,
	SherpaPackagePairedORTLibraryName,
	"LICENSE",
	"NOTICE.txt",
	"ORT-LICENSE",
	"ORT-ThirdPartyNotices.txt",
}

// SherpaPackageForPlatform returns the pinned Sherpa-ONNX supervised package identity for platform.
func SherpaPackageForPlatform(platform string) (SherpaPackageIdentity, error) {
	switch strings.ToLower(strings.TrimSpace(platform)) {
	case "windows/amd64":
		return SherpaPackageIdentity{
			Platform:           "windows/amd64",
			Version:            SherpaPackageVersion,
			PairedORTVersion:   SherpaPackagePairedORTVersion,
			ABI:                SherpaPackageABI,
			AssetName:          SherpaPackageAssetName,
			ArchiveURL:         SherpaPackageArchiveURL,
			ArchiveSHA256:      SherpaPackageArchiveSHA256,
			ArchiveBytes:       SherpaPackageArchiveBytes,
			ORTAssetName:       SherpaPairedORTAssetName,
			ORTArchiveURL:      SherpaPairedORTArchiveURL,
			ORTArchiveSHA256:   SherpaPairedORTArchiveSHA256,
			ORTArchiveBytes:    SherpaPairedORTArchiveBytes,
			PrimaryLibraryName: SherpaPackagePrimaryLibraryName,
			PairedORTName:      SherpaPackagePairedORTLibraryName,
			AcceleratorPlane:   "cpu",
			AdmittedFiles:      append([]string(nil), sherpaWin64AdmittedFiles...),
			PinnedFileSHA256: map[string]string{
				SherpaPackagePrimaryLibraryName:   SherpaPrimaryLibrarySHA256,
				SherpaPackagePairedORTLibraryName: SherpaPairedORTLibrarySHA256,
				"LICENSE":                         SherpaUpstreamLicenseSHA256,
				"ORT-LICENSE":                     SherpaORTLicenseSHA256,
				"ORT-ThirdPartyNotices.txt":       SherpaORTThirdPartyNoticesSHA256,
				"NOTICE.txt":                      sherpaPackageNoticeSHA256(),
			},
		}, nil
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

func sherpaPackageNoticeBytes() []byte {
	return []byte(strings.Join([]string{
		"Nimi Managed Sherpa-ONNX Supervised Engine Package",
		"==================================================",
		"",
		"This directory contains Runtime-verified native libraries isolated for Nimi's",
		"supervised Sherpa-ONNX worker:",
		"",
		"1. sherpa-onnx v" + SherpaPackageVersion + " (Apache License 2.0, see LICENSE)",
		"   Archive: " + SherpaPackageAssetName,
		"   SHA-256: " + SherpaPackageArchiveSHA256,
		"   Binary:  " + SherpaPackagePrimaryLibraryName + " (SHA-256 " + SherpaPrimaryLibrarySHA256 + ")",
		"   Upstream tag LICENSE: https://raw.githubusercontent.com/k2-fsa/sherpa-onnx/v1.13.8/LICENSE",
		"",
		"2. ONNX Runtime v" + SherpaPackagePairedORTVersion + " isolated paired CPU runtime (MIT License, see ORT-LICENSE and ORT-ThirdPartyNotices.txt)",
		"   Archive: " + SherpaPairedORTAssetName,
		"   SHA-256: " + SherpaPairedORTArchiveSHA256,
		"   Binary:  " + SherpaPackagePairedORTLibraryName + " (SHA-256 " + SherpaPairedORTLibrarySHA256 + ")",
		"   Isolated exclusively inside this Sherpa package directory; verified for ORT C API v28+.",
		"",
	}, "\n"))
}

func sherpaPackageNoticeSHA256() string {
	sum := sha256.Sum256(sherpaPackageNoticeBytes())
	return hex.EncodeToString(sum[:])
}
