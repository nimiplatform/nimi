package app

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/base64"
	"fmt"
	"os"
	"path/filepath"
	"strings"

	"github.com/nimiplatform/nimi/runtime/internal/appidentity"
	"github.com/nimiplatform/nimi/runtime/internal/nimiapppackage"
	"github.com/nimiplatform/nimi/runtime/internal/protectedlocal"
	"github.com/nimiplatform/nimi/runtime/internal/protocol/envelope"
)

const formalAppManifestMaxBytes = 1 << 20

type manifestFormalAppReleaseResolver struct {
	release           FormalAppRelease
	sourceDevelopment bool
}

// NewManifestFormalAppReleaseResolver reads Home's declaration from the
// fixed Desktop directory. Other installed or source Apps cannot supply
// declarations for the Desktop process.
func NewManifestFormalAppReleaseResolver(root string, desktopDigest protectedlocal.Identifier) (FormalAppReleaseResolver, error) {
	return newManifestFormalAppResolver(root, false, desktopDigest)
}

// @nimi-authority: rule.nimi.platform.app-ecosystem.p-appacc-001
// NewSourceDevelopmentAppResolver reads only canonical manifest inputs. A
// mutable workspace is not an immutable package and contributes no payload
// fingerprint, lineage, attestation, or execution-profile evidence.
func NewSourceDevelopmentAppResolver(root string) (FormalAppReleaseResolver, error) {
	return newManifestFormalAppResolver(root, true, protectedlocal.Identifier{})
}

func newManifestFormalAppResolver(root string, sourceDevelopment bool, desktopDigest protectedlocal.Identifier) (FormalAppReleaseResolver, error) {
	canonicalRoot, err := canonicalFormalAppReleaseRoot(root)
	if err != nil {
		return nil, err
	}
	releaseRoot := filepath.Join(canonicalRoot, "desktop")
	info, err := os.Lstat(releaseRoot)
	if err != nil || !info.IsDir() || info.Mode()&os.ModeSymlink != 0 {
		return nil, errFormalAppReleaseUnavailable
	}
	manifest := filepath.Join(releaseRoot, "nimi.app.yaml")
	var release FormalAppRelease
	if sourceDevelopment {
		release, _, err = readFormalAppManifest(releaseRoot, manifest)
	} else {
		release, err = loadManifestFormalAppRelease(releaseRoot, manifest, desktopDigest)
	}
	if err != nil {
		return nil, err
	}
	if release.AppID != envelope.ProtectedDesktopAppID {
		return nil, errFormalAppReleaseUnavailable
	}
	return &manifestFormalAppReleaseResolver{release: release, sourceDevelopment: sourceDevelopment}, nil
}

func (resolver *manifestFormalAppReleaseResolver) ResolveFormalAppRelease(_ context.Context, appID string) (FormalAppRelease, error) {
	if resolver == nil || appID != envelope.ProtectedDesktopAppID {
		return FormalAppRelease{}, errFormalAppReleaseUnavailable
	}
	release := resolver.release
	if resolver.sourceDevelopment {
		current, _, err := readFormalAppManifest(release.InstallRoot, release.ManifestRef)
		if err != nil {
			return FormalAppRelease{}, err
		}
		if current.AppID != appID {
			return FormalAppRelease{}, errFormalAppReleaseUnavailable
		}
		return current, nil
	}
	release.Declaration = append([]string(nil), release.Declaration...)
	return release, nil
}

func canonicalFormalAppReleaseRoot(root string) (string, error) {
	root = strings.TrimSpace(root)
	if root == "" || !filepath.IsAbs(root) {
		return "", errFormalAppReleaseUnavailable
	}
	canonical, err := filepath.EvalSymlinks(filepath.Clean(root))
	if err != nil {
		return "", fmt.Errorf("canonicalize formal App release root: %w", err)
	}
	info, err := os.Stat(canonical)
	if err != nil || !info.IsDir() {
		return "", errFormalAppReleaseUnavailable
	}
	return filepath.Clean(canonical), nil
}

func loadManifestFormalAppRelease(releaseRoot string, manifestPath string, desktopDigest protectedlocal.Identifier) (FormalAppRelease, error) {
	release, raw, err := readFormalAppManifest(releaseRoot, manifestPath)
	if err != nil {
		return FormalAppRelease{}, err
	}
	payloadDigest, err := formalAppImmutablePayloadDigest(release.InstallRoot)
	if err != nil {
		return FormalAppRelease{}, fmt.Errorf("observe formal App release payload: %w", err)
	}
	after, err := os.ReadFile(release.ManifestRef)
	if err != nil || !bytes.Equal(raw, after) {
		return FormalAppRelease{}, fmt.Errorf("formal App release changed while observed")
	}
	manifestDigest := sha256.Sum256(raw)
	sourceHash := sha256.New()
	_, _ = sourceHash.Write([]byte("nimi.formal-app-release.v1\x00"))
	_, _ = sourceHash.Write([]byte(release.AppID))
	_, _ = sourceHash.Write([]byte{0})
	_, _ = sourceHash.Write(manifestDigest[:])
	_, _ = sourceHash.Write(payloadDigest[:])
	// Windows ships the signed Home executable outside the declaration
	// directory. A new executable is a new source even with the same manifest.
	if desktopDigest != (protectedlocal.Identifier{}) {
		_, _ = sourceHash.Write(desktopDigest[:])
		release.DesktopExecutableDigest = desktopDigest
	}
	executionProfileDigest := sha256.Sum256([]byte("nimi.formal-app-execution-profile.v1\x00runtime-kind:native"))
	release.ImmutableLineageID = "ail_v1_" + base64.RawURLEncoding.EncodeToString(sourceHash.Sum(nil))
	release.ProvenanceAttestationRefs = []string{"paa_v1_" + base64.RawURLEncoding.EncodeToString(manifestDigest[:])}
	release.ProvenanceRevision = 1
	release.ExecutionProfileRef = "aep_v1_" + base64.RawURLEncoding.EncodeToString(executionProfileDigest[:])
	release.PayloadRootDigest = localDevelopmentDigestRef("payload", payloadDigest)
	return release, nil
}

// ReadDevelopmentAppRelease resolves the declaration of one registered project.
func ReadDevelopmentAppRelease(root, manifest string) (FormalAppRelease, error) {
	release, _, err := readFormalAppManifest(root, manifest)
	return release, err
}

// ReadDevelopmentDisplayRelease observes the project identity around the
// declaration read. Discovery must work before any receiver process exists.
func ReadDevelopmentDisplayRelease(root, manifest string) (FormalAppRelease, error) {
	source, err := localDevelopmentCanonicalProjectFileID(root)
	if err != nil {
		return FormalAppRelease{}, err
	}
	release, err := ReadDevelopmentAppRelease(root, manifest)
	if err != nil {
		return FormalAppRelease{}, err
	}
	if after, err := localDevelopmentCanonicalProjectFileID(root); err != nil || after != source {
		return FormalAppRelease{}, errLocalDevelopmentProjectChanged
	}
	release.SourceRef = source
	return release, nil
}

func readFormalAppManifest(releaseRoot string, manifestPath string) (FormalAppRelease, []byte, error) {
	canonicalRoot, err := filepath.EvalSymlinks(filepath.Clean(releaseRoot))
	if err != nil {
		return FormalAppRelease{}, nil, fmt.Errorf("canonicalize formal App release: %w", err)
	}
	canonicalManifest, err := filepath.EvalSymlinks(filepath.Clean(manifestPath))
	if err != nil || canonicalManifest != filepath.Join(canonicalRoot, "nimi.app.yaml") {
		return FormalAppRelease{}, nil, errFormalAppReleaseUnavailable
	}
	info, err := os.Lstat(manifestPath)
	if err != nil || !info.Mode().IsRegular() || info.Mode()&os.ModeSymlink != 0 || info.Size() > formalAppManifestMaxBytes {
		return FormalAppRelease{}, nil, errFormalAppReleaseUnavailable
	}
	raw, err := os.ReadFile(canonicalManifest)
	if err != nil || len(raw) == 0 || len(raw) > formalAppManifestMaxBytes {
		return FormalAppRelease{}, nil, errFormalAppReleaseUnavailable
	}
	parsed, _, err := nimiapppackage.ParseDeclarationDocument(raw)
	if err != nil {
		return FormalAppRelease{}, nil, errFormalAppReleaseUnavailable
	}
	appID := parsed.AppID
	displayName := parsed.EffectiveDisplayName()
	if !appidentity.Valid(appID) || displayName == "" || displayName != strings.TrimSpace(displayName) {
		return FormalAppRelease{}, nil, errFormalAppReleaseUnavailable
	}
	return FormalAppRelease{
		DeclaredAISlotIDs:    nimiapppackage.DeclaredAISlotIDs(parsed.AISlots),
		EmbodimentFormats:    parsed.EmbodimentFormats,
		AcceptsPCWorkHandoff: parsed.AcceptsPCWorkHandoff,
		AcceptsPartnerChat:   parsed.AcceptsPartnerChat,
		AppID:                appID,
		DisplayName:          displayName,
		SourceRef:            "platform-app:" + appID,
		InstallRoot:          canonicalRoot,
		ManifestRef:          canonicalManifest,
		Declaration:          append([]string(nil), (*parsed.AppAccess)...),
	}, raw, nil
}
