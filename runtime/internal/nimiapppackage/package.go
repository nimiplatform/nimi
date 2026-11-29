package nimiapppackage

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/binary"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"hash"
	"io"
	"io/fs"
	"math"
	"os"
	"path"
	"path/filepath"
	"runtime"
	"sort"
	"strings"
	"unicode/utf8"

	"github.com/nimiplatform/nimi/runtime/internal/appaccess"
	"github.com/nimiplatform/nimi/runtime/internal/jsonstrict"
	"golang.org/x/text/cases"
	"golang.org/x/text/unicode/norm"
	"gopkg.in/yaml.v3"
)

const (
	packageFormat                    = "nimi.app-package/v2"
	windowsExecutionProfileRef       = "windows-user-mode-as-invoker-v1"
	canonicalZipFlags                = uint16(0x0800)
	canonicalZipCreatorVersion       = uint16(0x0314)
	canonicalZipReaderVersion        = uint16(20)
	maxZip32Entries                  = 65_535
	maxControlDocumentBytes    int64 = 1024 * 1024
	payloadDigestDomain              = "nimi.app-installed-root.v1\x00"
)

var (
	ErrInvalidPackage    = errors.New("invalid nimiapp package")
	ErrPackageIntegrity  = errors.New("nimiapp package integrity mismatch")
	ErrUnsupportedTarget = errors.New("unsupported nimiapp target")
	ErrDestinationExists = errors.New("nimiapp staging destination already exists")
)

// @nimi-authority: rule.nimi.platform.app-ecosystem.p-napp-014a
// @nimi-authority: definition.nimi.platform.app-ecosystem.immutable-package-seam

type ExpectedNativeTrust struct {
	WindowsCodeSigning      string
	SigningSubject          *string
	ObservedSubject         *string
	MacOSNotarization       string
	MacOSDeveloperIDSubject *string
}

type Expected struct {
	AppInfo             *AppInfoExpectation
	ArchiveSize         int64
	ArchiveSHA256       string
	AppID               string
	Version             string
	TargetID            string
	OS                  string
	Arch                string
	RuntimeEntry        string
	AppAccess           []string
	ExecutionProfileRef string
	NativeTrust         ExpectedNativeTrust
}

type ManifestNativeTrust struct {
	Posture             string          `json:"posture"`
	WindowsAuthenticode string          `json:"windows_authenticode,omitempty"`
	MacOSDeveloperID    string          `json:"macos_developer_id,omitempty"`
	MacOSNotarization   string          `json:"macos_notarization,omitempty"`
	CertificateSubject  json.RawMessage `json:"certificate_subject"`
}

type ManifestExecutionProfile struct {
	RequestedExecutionLevel string `json:"requested_execution_level,omitempty"`
	UIAccess                *bool  `json:"ui_access,omitempty"`
	LaunchMode              string `json:"launch_mode,omitempty"`
}

type Manifest struct {
	Format           string                    `json:"format"`
	AppID            string                    `json:"app_id"`
	Version          string                    `json:"version"`
	TargetID         string                    `json:"target_id"`
	OS               string                    `json:"os"`
	Arch             string                    `json:"arch"`
	RuntimeEntry     string                    `json:"runtime_entry"`
	NativeTrust      ManifestNativeTrust       `json:"native_trust"`
	ExecutionProfile *ManifestExecutionProfile `json:"execution_profile"`
}

type Inspection struct {
	AppInfo           AppInfo
	AppInfoJSON       []byte
	Manifest          Manifest
	Declaration       Declaration
	Files             int
	UncompressedBytes uint64
}

type Declaration struct {
	AppID     string
	Version   string
	AppAccess []string
}

type Materialized struct {
	AppInfoJSON          []byte
	Root                 string
	ManifestPath         string
	DeclarationPath      string
	RuntimeEntryPath     string
	RawDeclaration       []string
	HostExecutableSHA256 [sha256.Size]byte
	PayloadRootSHA256    [sha256.Size]byte
	Files                int
	Bytes                uint64
}

type RuntimeEntryVerifier interface {
	Verify(ctx context.Context, executablePath string, executableSHA256 [sha256.Size]byte) error
}

type RuntimeEntryProbe struct {
	HostExecutableSHA256 [sha256.Size]byte
}

func PayloadRootDigestRef(value [sha256.Size]byte) string {
	if value == ([sha256.Size]byte{}) {
		return ""
	}
	return "sha256:" + hex.EncodeToString(value[:])
}

type inspectedArchive struct {
	file        *os.File
	preFileStat os.FileInfo
	readerAt    io.ReaderAt
	canonical   *canonicalZipArchive
	inspection  Inspection
	names       []string
}

func (archive *inspectedArchive) verifyFileUnchanged() error {
	if archive == nil || archive.preFileStat == nil || archive.file == nil {
		return nil
	}
	postStat, err := archive.file.Stat()
	if err != nil || !os.SameFile(archive.preFileStat, postStat) ||
		postStat.Size() != archive.preFileStat.Size() ||
		!postStat.ModTime().Equal(archive.preFileStat.ModTime()) {
		return fmt.Errorf("verify nimiapp archive stability: %w", errors.Join(ErrPackageIntegrity, err))
	}
	return nil
}

// Inspect verifies whole-archive integrity, the closed ZIP entry profile, and
// the package manifest without creating a staging directory.
func Inspect(ctx context.Context, archivePath string, expected Expected) (Inspection, error) {
	archive, err := openAndInspect(ctx, archivePath, expected, true)
	if err != nil {
		return Inspection{}, err
	}
	defer func() { _ = archive.file.Close() }()
	if err := archive.verifyFileUnchanged(); err != nil {
		return Inspection{}, err
	}
	return archive.inspection, nil
}

// ProbeRuntimeEntry copies only the exact archive Runtime entry into an
// ephemeral owner-root child for native observation. The probe is removed
// before this function returns and never becomes release staging or state.
func ProbeRuntimeEntry(
	ctx context.Context,
	archivePath string,
	ownerRoot *os.Root,
	probeChild string,
	expected Expected,
	verifier RuntimeEntryVerifier,
) (result RuntimeEntryProbe, err error) {
	if verifier == nil {
		return RuntimeEntryProbe{}, fmt.Errorf("probe nimiapp Runtime entry: verifier is required: %w", ErrInvalidPackage)
	}
	if expected.OS == "macos" {
		// macOS signatures seal Info.plist, resources and framework links. The
		// existing ephemeral native probe must therefore contain the bundle.
		materialized, probeErr := materialize(ctx, archivePath, ownerRoot, probeChild, expected, false)
		if probeErr != nil {
			return RuntimeEntryProbe{}, probeErr
		}
		defer func() { err = errors.Join(err, ownerRoot.RemoveAll(probeChild)) }()
		if probeErr = verifier.Verify(ctx, materialized.RuntimeEntryPath, materialized.HostExecutableSHA256); probeErr != nil {
			return RuntimeEntryProbe{}, fmt.Errorf("verify macOS bundle probe: %w", probeErr)
		}
		if _, probeErr = VerifyMaterialized(ctx, materialized.Root, expected, PayloadRootDigestRef(materialized.PayloadRootSHA256), materialized.HostExecutableSHA256); probeErr != nil {
			return RuntimeEntryProbe{}, probeErr
		}
		return RuntimeEntryProbe{HostExecutableSHA256: materialized.HostExecutableSHA256}, nil
	}
	// On Windows, verify full archive SHA-256, canonical ZIP32 layout, control
	// files, budgets, and RuntimeEntry stream integrity without decompressing
	// unrelated payload entries twice.
	archive, err := openAndInspect(ctx, archivePath, expected, false)
	if err != nil {
		return RuntimeEntryProbe{}, err
	}
	defer func() { _ = archive.file.Close() }()
	if _, err := validateStagingDestination(ownerRoot, probeChild); err != nil {
		return RuntimeEntryProbe{}, err
	}
	if err := ctx.Err(); err != nil {
		return RuntimeEntryProbe{}, err
	}
	if err := ownerRoot.Mkdir(probeChild, 0o700); err != nil {
		if errors.Is(err, fs.ErrExist) {
			return RuntimeEntryProbe{}, ErrDestinationExists
		}
		return RuntimeEntryProbe{}, fmt.Errorf("create nimiapp Runtime-entry probe root: %w", err)
	}
	created := true
	defer func() {
		if !created {
			return
		}
		if cleanupErr := ownerRoot.RemoveAll(probeChild); cleanupErr != nil {
			err = errors.Join(err, fmt.Errorf("remove nimiapp Runtime-entry probe root: %w", cleanupErr))
		}
	}()
	entry, found := archive.canonical.find(expected.RuntimeEntry)
	if !found || entry.Mode&os.ModeSymlink != 0 {
		return RuntimeEntryProbe{}, fmt.Errorf("locate nimiapp Runtime entry: %w", ErrPackageIntegrity)
	}
	probeRoot, err := ownerRoot.OpenRoot(probeChild)
	if err != nil {
		return RuntimeEntryProbe{}, fmt.Errorf("open nimiapp Runtime-entry probe root: %w", err)
	}
	probeName := filepath.Base(filepath.FromSlash(expected.RuntimeEntry))
	output, err := probeRoot.OpenFile(probeName, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o600)
	if err != nil {
		_ = probeRoot.Close()
		return RuntimeEntryProbe{}, fmt.Errorf("create nimiapp Runtime-entry probe: %w", err)
	}
	digest := sha256.New()
	copyErr := copyCanonicalEntry(ctx, archive.readerAt, entry, io.MultiWriter(output, digest), nil)
	syncErr := output.Sync()
	closeOutputErr := output.Close()
	closeRootErr := probeRoot.Close()
	if copyErr != nil || syncErr != nil || closeOutputErr != nil || closeRootErr != nil {
		return RuntimeEntryProbe{}, fmt.Errorf("write nimiapp Runtime-entry probe: %w",
			errors.Join(copyErr, syncErr, closeOutputErr, closeRootErr))
	}
	if err := archive.verifyFileUnchanged(); err != nil {
		return RuntimeEntryProbe{}, err
	}
	var executableDigest [sha256.Size]byte
	copy(executableDigest[:], digest.Sum(nil))
	probePath := filepath.Join(ownerRoot.Name(), probeChild, probeName)
	if err := verifier.Verify(ctx, probePath, executableDigest); err != nil {
		return RuntimeEntryProbe{}, fmt.Errorf("verify nimiapp Runtime-entry probe: %w", err)
	}
	observedDigest, err := digestOwnerRootFile(ctx, ownerRoot, filepath.Join(probeChild, probeName), entry.UncompressedSize)
	if err != nil || observedDigest != executableDigest {
		return RuntimeEntryProbe{}, fmt.Errorf("reverify nimiapp Runtime-entry probe: %w", errors.Join(ErrPackageIntegrity, err))
	}
	return RuntimeEntryProbe{HostExecutableSHA256: executableDigest}, nil
}

// Materialize performs the same complete preflight before it creates a fresh
// destination. It writes only regular files below that root with create-new
// semantics, then re-reads the staged tree to produce Runtime-owned digests.
func Materialize(ctx context.Context, archivePath string, ownerRoot *os.Root, stagingChild string, expected Expected) (result Materialized, err error) {
	return materialize(ctx, archivePath, ownerRoot, stagingChild, expected, true)
}

// Native probes are transient and removed before returning; they need complete
// validation and visibility to the verifier, but no crash-durable file flushes.
// Installation staging retains durable writes through Materialize above.
func materialize(ctx context.Context, archivePath string, ownerRoot *os.Root, stagingChild string, expected Expected, durable bool) (result Materialized, err error) {
	// Skip redundant pre-decompression of payload/*: the single UTF-8 sorted
	// materialization loop below verifies CRC32, exact stream consumption, and
	// tree/host SHA-256 directly on the exact verified bytes written to staging.
	archive, err := openAndInspect(ctx, archivePath, expected, false)
	if err != nil {
		return Materialized{}, err
	}
	defer func() { _ = archive.file.Close() }()
	destination, err := validateStagingDestination(ownerRoot, stagingChild)
	if err != nil {
		return Materialized{}, err
	}
	if err := ctx.Err(); err != nil {
		return Materialized{}, err
	}
	directoryMode := os.FileMode(0o700)
	if expected.OS == "macos" || runtime.GOOS == "darwin" {
		directoryMode = 0o755
	}
	if err := ownerRoot.Mkdir(stagingChild, 0o700); err != nil {
		if errors.Is(err, fs.ErrExist) {
			return Materialized{}, ErrDestinationExists
		}
		return Materialized{}, fmt.Errorf("create nimiapp staging root: %w", err)
	}
	created := true
	defer func() {
		if err != nil && created {
			_ = ownerRoot.RemoveAll(stagingChild)
		}
	}()
	root, err := ownerRoot.OpenRoot(stagingChild)
	if err != nil {
		return Materialized{}, fmt.Errorf("open nimiapp staging root: %w", err)
	}
	tree := sha256.New()
	_, _ = tree.Write([]byte(payloadDigestDomain))
	if expected.OS == "macos" {
		_, _ = tree.Write([]byte("macos\x00"))
	}
	var archiveHostDigest [sha256.Size]byte
	hostHasher := sha256.New()
	buffer := make([]byte, 128*1024)
	for _, entry := range archive.canonical.entries {
		if err := ctx.Err(); err != nil {
			_ = root.Close()
			return Materialized{}, err
		}
		if expected.OS == "macos" {
			kind := byte(0)
			if entry.Mode&os.ModeSymlink != 0 {
				kind = 1
			}
			_, _ = tree.Write([]byte{kind})
			var modeBytes [4]byte
			permissions := uint32(entry.Mode.Perm())
			if kind == 1 {
				permissions = 0o777
			}
			binary.LittleEndian.PutUint32(modeBytes[:], permissions)
			_, _ = tree.Write(modeBytes[:])
		}
		if entry.UncompressedSize > uint64(math.MaxInt64) {
			_ = root.Close()
			return Materialized{}, ErrPackageIntegrity
		}
		writeDigestHeader(tree, entry.Name, int64(entry.UncompressedSize))
		name := filepath.FromSlash(entry.Name)
		parent := filepath.Dir(name)
		if parent != "." {
			if err := makeStagingParents(root, parent, directoryMode); err != nil {
				_ = root.Close()
				return Materialized{}, fmt.Errorf("create nimiapp staging directory: %w", err)
			}
		}
		if entry.Mode&os.ModeSymlink != 0 {
			target, linkErr := readCanonicalSymlinkTarget(ctx, archive.readerAt, entry)
			if linkErr == nil {
				_, _ = tree.Write([]byte(target))
				linkErr = materializeBundleLink(root, target, name)
			}
			if linkErr != nil {
				_ = root.Close()
				return Materialized{}, fmt.Errorf("materialize nimiapp bundle link: %w", linkErr)
			}
			continue
		}
		output, err := root.OpenFile(name, os.O_WRONLY|os.O_CREATE|os.O_EXCL, entry.Mode.Perm())
		if err != nil {
			_ = root.Close()
			return Materialized{}, fmt.Errorf("create nimiapp entry %s: %w", entry.Name, err)
		}
		var sink io.Writer
		if entry.Name == expected.RuntimeEntry {
			sink = io.MultiWriter(output, tree, hostHasher)
		} else {
			sink = io.MultiWriter(output, tree)
		}
		copyErr := copyCanonicalEntry(ctx, archive.readerAt, entry, sink, buffer)
		if (expected.OS == "macos" || runtime.GOOS == "darwin") && copyErr == nil {
			copyErr = output.Chmod(entry.Mode.Perm())
		}
		var syncErr error
		if durable {
			syncErr = output.Sync()
		}
		closeOutputErr := output.Close()
		if copyErr != nil || syncErr != nil || closeOutputErr != nil {
			_ = root.Close()
			return Materialized{}, fmt.Errorf("materialize nimiapp entry %s: %w", entry.Name,
				errors.Join(copyErr, syncErr, closeOutputErr))
		}
		if entry.Name == expected.RuntimeEntry {
			copy(archiveHostDigest[:], hostHasher.Sum(nil))
		}
	}
	if err := root.Close(); err != nil {
		return Materialized{}, fmt.Errorf("close nimiapp staging root: %w", err)
	}
	if err := archive.verifyFileUnchanged(); err != nil {
		return Materialized{}, err
	}
	if archiveHostDigest == ([sha256.Size]byte{}) {
		return Materialized{}, fmt.Errorf("digest nimiapp Runtime entry: %w", ErrPackageIntegrity)
	}
	var archiveTreeDigest [sha256.Size]byte
	copy(archiveTreeDigest[:], tree.Sum(nil))
	digest, hostDigest, names, bytesTotal, err := digestMaterializedRoot(ctx, destination, expected.OS, expected.RuntimeEntry)
	if err != nil {
		return Materialized{}, err
	}
	if !equalStrings(names, archive.names) || bytesTotal != archive.inspection.UncompressedBytes ||
		digest != archiveTreeDigest || hostDigest != archiveHostDigest {
		return Materialized{}, fmt.Errorf("verify nimiapp staged tree: %w", ErrPackageIntegrity)
	}
	created = false
	return Materialized{
		Root: destination, ManifestPath: filepath.Join(destination, "manifest.json"),
		DeclarationPath:      filepath.Join(destination, "nimi.app.yaml"),
		RuntimeEntryPath:     filepath.Join(destination, filepath.FromSlash(expected.RuntimeEntry)),
		RawDeclaration:       append([]string(nil), archive.inspection.Declaration.AppAccess...),
		AppInfoJSON:          append([]byte(nil), archive.inspection.AppInfoJSON...),
		HostExecutableSHA256: hostDigest, PayloadRootSHA256: digest,
		Files: archive.inspection.Files, Bytes: archive.inspection.UncompressedBytes,
	}, nil
}

// VerifyMaterialized compares the current files with both committed digests.
// @nimi-authority: rule.nimi.platform.app-ecosystem.p-napp-014a
func VerifyMaterialized(ctx context.Context, rootPath string, expected Expected, payloadDigest string, hostDigest [sha256.Size]byte) (Materialized, error) {
	if hostDigest == ([sha256.Size]byte{}) {
		return Materialized{}, ErrPackageIntegrity
	}
	result, err := verifyExpandedTree(ctx, rootPath, expected, payloadDigest)
	if err != nil || result.HostExecutableSHA256 != hostDigest {
		return Materialized{}, errors.Join(ErrPackageIntegrity, err)
	}
	return result, nil
}

// ReadApprovedMaterialized opens a shared, already published tree using the
// independently verified Registry target's expanded content digest.
// @nimi-authority: rule.nimi.platform.app-ecosystem.p-napp-014a
func ReadApprovedMaterialized(ctx context.Context, rootPath string, expected Expected, approvedDigest string) (Materialized, error) {
	result, err := verifyExpandedTree(ctx, rootPath, expected, approvedDigest)
	if err != nil {
		return Materialized{}, err
	}
	root, err := os.OpenRoot(rootPath)
	if err != nil {
		return Materialized{}, err
	}
	defer func() { _ = root.Close() }()
	file, err := root.Open("app-info.json")
	if err != nil {
		return Materialized{}, err
	}
	defer func() { _ = file.Close() }()
	info, err := io.ReadAll(io.LimitReader(file, MaxAppInfoBytes+1))
	if err != nil {
		return Materialized{}, err
	}
	parsed, err := ParseAppInfo(info)
	if err != nil {
		return Materialized{}, err
	}
	if err := ValidateAppInfoSelection(parsed, info, expected); err != nil {
		return Materialized{}, err
	}
	result.AppInfoJSON = info
	return result, nil
}

// VerifyUnclaimedProgram recognizes a previously published package for storage cleanup.
func VerifyUnclaimedProgram(ctx context.Context, directory, digest string) error {
	root, err := os.OpenRoot(directory)
	if err != nil {
		return err
	}
	defer func() { _ = root.Close() }()
	file, err := root.Open("manifest.json")
	if err != nil {
		return err
	}
	defer func() { _ = file.Close() }()
	var manifest Manifest
	if err := json.NewDecoder(io.LimitReader(file, MaxAppInfoBytes)).Decode(&manifest); err != nil {
		return err
	}
	if manifest.Format != packageFormat || manifest.RuntimeEntry == "" {
		return ErrInvalidPackage
	}
	actual, _, _, _, err := digestMaterializedRoot(ctx, directory, manifest.OS, manifest.RuntimeEntry)
	if err != nil || PayloadRootDigestRef(actual) != digest {
		return errors.Join(ErrPackageIntegrity, err)
	}
	return nil
}

func verifyExpandedTree(ctx context.Context, rootPath string, expected Expected, payloadDigest string) (Materialized, error) {
	if ctx == nil || !filepath.IsAbs(rootPath) || payloadDigest == "" {
		return Materialized{}, ErrPackageIntegrity
	}
	if err := validateExpectedTarget(expected); err != nil {
		return Materialized{}, err
	}
	info, err := os.Lstat(rootPath)
	if err != nil || !info.IsDir() || info.Mode()&os.ModeSymlink != 0 {
		return Materialized{}, errors.Join(ErrPackageIntegrity, err)
	}
	digest, observedHost, names, total, err := digestMaterializedRoot(ctx, rootPath, expected.OS, expected.RuntimeEntry)
	if err != nil || PayloadRootDigestRef(digest) != payloadDigest {
		return Materialized{}, errors.Join(ErrPackageIntegrity, err)
	}
	return Materialized{
		Root: rootPath, ManifestPath: filepath.Join(rootPath, "manifest.json"),
		DeclarationPath:      filepath.Join(rootPath, "nimi.app.yaml"),
		RuntimeEntryPath:     filepath.Join(rootPath, filepath.FromSlash(expected.RuntimeEntry)),
		RawDeclaration:       append([]string(nil), expected.AppAccess...),
		HostExecutableSHA256: observedHost, PayloadRootSHA256: digest, Files: len(names), Bytes: total,
	}, nil
}

func openAndInspect(ctx context.Context, archivePath string, expected Expected, verifyPayloadBytes bool) (*inspectedArchive, error) {
	if ctx == nil {
		return nil, fmt.Errorf("inspect nimiapp archive: %w", ErrInvalidPackage)
	}
	if err := validateExpected(expected); err != nil {
		return nil, err
	}
	file, archiveSize, err := OpenArchiveReadOnly(archivePath)
	if err != nil {
		return nil, err
	}
	closeOnError := true
	defer func() {
		if closeOnError {
			_ = file.Close()
		}
	}()
	if archiveSize != expected.ArchiveSize {
		return nil, fmt.Errorf("verify nimiapp archive size: %w", ErrPackageIntegrity)
	}
	managedWeb := IsManagedWebTarget(expected)
	if managedWeb {
		if archiveSize <= 0 || archiveSize > ManagedWebMaxArchiveBytes {
			return nil, fmt.Errorf("verify managed-web nimiapp archive size budget: %w", ErrInvalidPackage)
		}
	} else if archiveSize <= 0 || archiveSize > NativeMaxArchiveBytes {
		return nil, fmt.Errorf("verify native nimiapp archive size budget: %w", ErrInvalidPackage)
	}
	var (
		ra          io.ReaderAt
		preFileStat os.FileInfo
	)
	if managedWeb || archiveSize <= ManagedWebMaxArchiveBytes {
		// Read bounded archives (<= 72 MiB) once into immutable RAM so
		// archive SHA-256 verification, ZIP inspection, staging extraction, and
		// digestArchiveRoot all consume the exact same bytes.
		var buf bytes.Buffer
		buf.Grow(int(archiveSize))
		if err := copyWithContext(ctx, &buf, io.LimitReader(file, archiveSize+1), uint64(archiveSize)); err != nil {
			return nil, fmt.Errorf("read nimiapp archive: %w", err)
		}
		raw := buf.Bytes()
		if int64(len(raw)) != archiveSize {
			return nil, fmt.Errorf("verify nimiapp archive length: %w", ErrPackageIntegrity)
		}
		sum := sha256.Sum256(raw)
		if hex.EncodeToString(sum[:]) != expected.ArchiveSHA256 {
			return nil, fmt.Errorf("verify nimiapp archive SHA-256: %w", ErrPackageIntegrity)
		}
		ra = bytes.NewReader(raw)
	} else {
		preFileStat, err = file.Stat()
		if err != nil || !preFileStat.Mode().IsRegular() || preFileStat.Size() != archiveSize {
			return nil, fmt.Errorf("stat nimiapp archive: %w", errors.Join(ErrPackageIntegrity, err))
		}
		digest := sha256.New()
		if err := copyWithContext(ctx, digest, io.LimitReader(file, archiveSize+1), uint64(archiveSize)); err != nil {
			return nil, fmt.Errorf("hash nimiapp archive: %w", err)
		}
		if hex.EncodeToString(digest.Sum(nil)) != expected.ArchiveSHA256 {
			return nil, fmt.Errorf("verify nimiapp archive SHA-256: %w", ErrPackageIntegrity)
		}
		ra = file
	}
	canonical, err := parseCanonicalZip(ra, archiveSize)
	if err != nil {
		return nil, err
	}
	inspection, names, err := inspectCanonicalArchive(ctx, canonical, expected, verifyPayloadBytes)
	if err != nil {
		return nil, err
	}
	closeOnError = false
	return &inspectedArchive{file: file, preFileStat: preFileStat, readerAt: ra, canonical: canonical, inspection: inspection, names: names}, nil
}

func inspectCanonicalArchive(ctx context.Context, canonical *canonicalZipArchive, expected Expected, verifyPayloadBytes bool) (Inspection, []string, error) {
	if canonical == nil || len(canonical.entries) == 0 || len(canonical.entries) > maxZip32Entries {
		return Inspection{}, nil, fmt.Errorf("inspect nimiapp ZIP: %w", ErrInvalidPackage)
	}
	managedWeb := IsManagedWebTarget(expected)
	if managedWeb {
		if len(canonical.entries) > ManagedWebMaxReleaseEntries {
			return Inspection{}, nil, fmt.Errorf("inspect managed-web nimiapp entry budget: %w", ErrInvalidPackage)
		}
		if canonical.totalUncompressed > ManagedWebMaxReleaseBytes {
			return Inspection{}, nil, fmt.Errorf("inspect managed-web nimiapp release size budget: %w", ErrInvalidPackage)
		}
	}
	seen := make(map[string]struct{}, len(canonical.entries))
	collisions := make(map[string]string, len(canonical.entries))
	pathRoles := make(map[string]entryPathRole, len(canonical.entries)*2)
	names := make([]string, 0, len(canonical.entries))
	var manifestEntry, licenseEntry, declarationEntry, infoEntry *canonicalZipEntry
	payloadFiles := 0
	runtimeFound := false
	for index := range canonical.entries {
		entry := &canonical.entries[index]
		if err := validateCanonicalEntry(*entry, expected.OS); err != nil {
			return Inspection{}, nil, err
		}
		if _, duplicate := seen[entry.Name]; duplicate {
			return Inspection{}, nil, fmt.Errorf("inspect duplicate nimiapp entry %s: %w", entry.Name, ErrInvalidPackage)
		}
		collisionKey := targetPathCollisionKey(entry.Name, expected.OS)
		if previous, collision := collisions[collisionKey]; collision {
			return Inspection{}, nil, fmt.Errorf("inspect colliding nimiapp entries %s and %s: %w", previous, entry.Name, ErrInvalidPackage)
		}
		seen[entry.Name] = struct{}{}
		collisions[collisionKey] = entry.Name
		if err := recordEntryPathRoles(pathRoles, entry.Name, expected.OS); err != nil {
			return Inspection{}, nil, err
		}
		directoryCount := len(pathRoles) - len(seen)
		if managedWeb && directoryCount > ManagedWebMaxReleaseEntries {
			return Inspection{}, nil, fmt.Errorf("inspect managed-web directory count: %w", ErrInvalidPackage)
		}
		if !managedWeb && directoryCount > NativeMaxDirectories {
			return Inspection{}, nil, fmt.Errorf("inspect native directory count: %w", ErrInvalidPackage)
		}
		names = append(names, entry.Name)
		switch entry.Name {
		case "app-info.json":
			infoEntry = entry
		case "manifest.json":
			manifestEntry = entry
		case "LICENSE":
			licenseEntry = entry
		case "nimi.app.yaml":
			declarationEntry = entry
		default:
			payloadFiles++
		}
		if entry.Name == expected.RuntimeEntry {
			requiredMode := os.FileMode(0o755)
			if managedWeb {
				requiredMode = 0o644
			}
			if !entry.Mode.IsRegular() || entry.Mode.Perm() != requiredMode {
				return Inspection{}, nil, fmt.Errorf("inspect nimiapp Runtime entry mode: %w", ErrInvalidPackage)
			}
			runtimeFound = true
		}
	}
	if infoEntry == nil || manifestEntry == nil || licenseEntry == nil || declarationEntry == nil || payloadFiles == 0 || !runtimeFound {
		return Inspection{}, nil, fmt.Errorf("inspect nimiapp required entries: %w", ErrInvalidPackage)
	}
	infoRaw, err := readCanonicalControlEntry(ctx, canonical.ra, *infoEntry, MaxAppInfoBytes)
	if err != nil {
		return Inspection{}, nil, fmt.Errorf("verify nimiapp entry app-info.json: %w", err)
	}
	licenseRaw, err := readCanonicalControlEntry(ctx, canonical.ra, *licenseEntry, MaxLicenseBytes)
	if err != nil {
		return Inspection{}, nil, fmt.Errorf("verify nimiapp entry LICENSE: %w", err)
	}
	manifestRaw, err := readCanonicalControlEntry(ctx, canonical.ra, *manifestEntry, maxControlDocumentBytes)
	if err != nil {
		return Inspection{}, nil, fmt.Errorf("verify nimiapp entry manifest.json: %w", err)
	}
	declarationRaw, err := readCanonicalControlEntry(ctx, canonical.ra, *declarationEntry, maxControlDocumentBytes)
	if err != nil {
		return Inspection{}, nil, fmt.Errorf("verify nimiapp entry nimi.app.yaml: %w", err)
	}
	if verifyPayloadBytes {
		buffer := make([]byte, 128*1024)
		for _, entry := range canonical.entries {
			switch entry.Name {
			case "app-info.json", "LICENSE", "manifest.json", "nimi.app.yaml":
				continue
			}
			if err := copyCanonicalEntry(ctx, canonical.ra, entry, nil, buffer); err != nil {
				return Inspection{}, nil, fmt.Errorf("verify nimiapp entry %s: %w", entry.Name, errors.Join(ErrInvalidPackage, err))
			}
		}
	}
	var manifest Manifest
	if err := validatePlatformManifestShape(manifestRaw, expected.OS); err != nil {
		return Inspection{}, nil, err
	}
	if err := jsonstrict.Decode(manifestRaw, &manifest); err != nil {
		return Inspection{}, nil, fmt.Errorf("decode nimiapp manifest: %w", errors.Join(ErrInvalidPackage, err))
	}
	if err := validateManifest(manifest, expected); err != nil {
		return Inspection{}, nil, err
	}
	if err := validateCanonicalArchiveLinks(ctx, canonical, expected.OS); err != nil {
		return Inspection{}, nil, err
	}
	declaration, err := validateDeclaration(declarationRaw, expected)
	if err != nil {
		return Inspection{}, nil, err
	}
	info, err := ParseAppInfo(infoRaw)
	if err != nil {
		return Inspection{}, nil, err
	}
	if managedWeb && info.StoragePolicy.Kind != "nimi-mediated-default" {
		return Inspection{}, nil, fmt.Errorf("inspect managed-web storage policy: %w", ErrInvalidPackage)
	}
	if err := ValidateAppInfoSelection(info, infoRaw, expected); err != nil {
		return Inspection{}, nil, err
	}
	if err := validateAppInfoDeclaration(info, declarationRaw, licenseRaw); err != nil {
		return Inspection{}, nil, err
	}
	return Inspection{AppInfo: info, AppInfoJSON: infoRaw, Manifest: manifest, Declaration: declaration, Files: len(names), UncompressedBytes: canonical.totalUncompressed}, names, nil
}

type entryPathRole struct {
	spelling string
	file     bool
}

func recordEntryPathRoles(roles map[string]entryPathRole, name, targetOS string) error {
	segments := strings.Split(name, "/")
	if len(segments)-1 > MaxArchiveDirectoryDepth {
		return fmt.Errorf("inspect nimiapp directory depth: %w", ErrInvalidPackage)
	}
	for index := range segments {
		prefix := strings.Join(segments[:index+1], "/")
		key := targetPathCollisionKey(prefix, targetOS)
		isFile := index == len(segments)-1
		if previous, ok := roles[key]; ok {
			if previous.spelling != prefix || previous.file || isFile {
				return fmt.Errorf("inspect colliding nimiapp path roles %s and %s: %w", previous.spelling, prefix, ErrInvalidPackage)
			}
			continue
		}
		roles[key] = entryPathRole{spelling: prefix, file: isFile}
	}
	return nil
}

func validateCanonicalEntry(entry canonicalZipEntry, targetOS string) error {
	if !validEntryMode(entry.Mode, targetOS) {
		return fmt.Errorf("inspect nimiapp entry mode %q: %w", entry.Name, ErrInvalidPackage)
	}
	if err := validateEntryName(entry.Name, targetOS); err != nil {
		return err
	}
	switch entry.Name {
	case "LICENSE":
		if !entry.Mode.IsRegular() || entry.Mode.Perm() != 0o644 || entry.UncompressedSize == 0 || entry.UncompressedSize > uint64(MaxLicenseBytes) {
			return fmt.Errorf("inspect nimiapp LICENSE entry: %w", ErrInvalidPackage)
		}
		return nil
	case "app-info.json":
		if !entry.Mode.IsRegular() || entry.Mode.Perm() != 0o644 || entry.UncompressedSize == 0 || entry.UncompressedSize > uint64(MaxAppInfoBytes) {
			return fmt.Errorf("inspect nimiapp app-info.json entry: %w", ErrInvalidPackage)
		}
		return nil
	case "manifest.json", "nimi.app.yaml":
		if !entry.Mode.IsRegular() || entry.Mode.Perm() != 0o644 || entry.UncompressedSize == 0 || entry.UncompressedSize > uint64(maxControlDocumentBytes) {
			return fmt.Errorf("inspect nimiapp control entry %q: %w", entry.Name, ErrInvalidPackage)
		}
		return nil
	}
	if !strings.HasPrefix(entry.Name, "payload/") {
		return fmt.Errorf("inspect unexpected nimiapp root entry %q: %w", entry.Name, ErrInvalidPackage)
	}
	return nil
}

func validateEntryName(name, targetOS string) error {
	if name == "" || !utf8.ValidString(name) || len([]byte(name)) > MaxArchiveEntryNameBytes || strings.HasPrefix(name, "/") ||
		strings.ContainsAny(name, "\\\x00") || path.Clean(name) != name {
		return fmt.Errorf("inspect nimiapp entry path %q: %w", name, ErrInvalidPackage)
	}
	segments := strings.Split(name, "/")
	if len(segments)-1 > MaxArchiveDirectoryDepth {
		return fmt.Errorf("inspect nimiapp entry depth %q: %w", name, ErrInvalidPackage)
	}
	for _, segment := range segments {
		if segment == "" || segment == "." || segment == ".." {
			return fmt.Errorf("inspect nimiapp entry path %q: %w", name, ErrInvalidPackage)
		}
		for _, character := range segment {
			if character < 0x20 || character == 0x7f {
				return fmt.Errorf("inspect nimiapp entry path %q: %w", name, ErrInvalidPackage)
			}
		}
		if (targetOS == "windows" || targetOS == "any") && !validWindowsSegment(segment) {
			return fmt.Errorf("inspect Windows nimiapp entry path %q: %w", name, ErrInvalidPackage)
		}
	}
	return nil
}

func validWindowsSegment(segment string) bool {
	if strings.ContainsAny(segment, `<>:"|?*`) || strings.HasSuffix(segment, ".") || strings.HasSuffix(segment, " ") {
		return false
	}
	base := strings.ToUpper(strings.TrimRight(strings.SplitN(segment, ".", 2)[0], " "))
	switch base {
	case "CON", "PRN", "AUX", "NUL", "CLOCK$", "CONIN$", "CONOUT$":
		return false
	}
	if (strings.HasPrefix(base, "COM") || strings.HasPrefix(base, "LPT")) && windowsDeviceNumber(base[3:]) {
		return false
	}
	return true
}

func windowsDeviceNumber(value string) bool {
	return len(value) == 1 && value[0] >= '1' && value[0] <= '9' || value == "¹" || value == "²" || value == "³"
}

func targetPathCollisionKey(name, targetOS string) string {
	normalized := norm.NFC.String(name)
	if targetOS == "windows" || targetOS == "any" {
		return cases.Fold().String(normalized)
	}
	return normalized
}

func validateExpected(expected Expected) error {
	if expected.ArchiveSize <= 0 || !sha256Text(expected.ArchiveSHA256) {
		return fmt.Errorf("validate expected nimiapp archive: %w", ErrUnsupportedTarget)
	}
	return validateExpectedTarget(expected)
}

func validateExpectedTarget(expected Expected) error {
	if !exactText(expected.AppID) || !exactText(expected.Version) || !exactText(expected.TargetID) || !exactText(expected.RuntimeEntry) {
		return fmt.Errorf("validate expected nimiapp target: %w", ErrUnsupportedTarget)
	}
	if err := validateEntryName(expected.RuntimeEntry, expected.OS); err != nil || !strings.HasPrefix(expected.RuntimeEntry, "payload/") {
		return fmt.Errorf("validate expected nimiapp Runtime entry: %w", ErrUnsupportedTarget)
	}
	declaration, _, err := appaccess.ResolveDeclaration(expected.AppAccess)
	if err != nil || !equalStrings(declaration, expected.AppAccess) {
		return fmt.Errorf("validate expected nimiapp App Access: %w", errors.Join(ErrUnsupportedTarget, err))
	}
	if expected.OS == "macos" {
		return validateMacOSExpected(expected)
	}
	if expected.OS == "any" {
		return validateManagedWebExpected(expected)
	}
	if expected.OS != "windows" || expected.Arch != "x86_64" || expected.ExecutionProfileRef != windowsExecutionProfileRef {
		return ErrUnsupportedTarget
	}
	switch expected.NativeTrust.WindowsCodeSigning {
	case "unsigned":
		if expected.NativeTrust.SigningSubject != nil || expected.NativeTrust.ObservedSubject != nil {
			return fmt.Errorf("validate expected unsigned nimiapp target: %w", ErrUnsupportedTarget)
		}
	case "signed":
		if expected.NativeTrust.SigningSubject == nil || *expected.NativeTrust.SigningSubject != "publisher" ||
			expected.NativeTrust.ObservedSubject == nil || !exactText(*expected.NativeTrust.ObservedSubject) {
			return fmt.Errorf("validate expected signed nimiapp target: %w", ErrUnsupportedTarget)
		}
	default:
		return fmt.Errorf("validate expected nimiapp native posture: %w", ErrUnsupportedTarget)
	}
	return nil
}

func validateManifest(manifest Manifest, expected Expected) error {
	if manifest.Format != packageFormat || manifest.AppID != expected.AppID || manifest.Version != expected.Version ||
		manifest.TargetID != expected.TargetID || manifest.OS != expected.OS || manifest.Arch != expected.Arch ||
		manifest.RuntimeEntry != expected.RuntimeEntry || manifest.ExecutionProfile == nil {
		return fmt.Errorf("validate nimiapp manifest identity: %w", ErrPackageIntegrity)
	}
	if expected.OS == "macos" {
		return validateMacOSManifest(manifest, expected)
	}
	if expected.OS == "any" {
		return validateManagedWebManifest(manifest)
	}
	if manifest.ExecutionProfile.RequestedExecutionLevel != "asInvoker" || manifest.ExecutionProfile.UIAccess == nil || *manifest.ExecutionProfile.UIAccess {
		return ErrPackageIntegrity
	}
	switch expected.NativeTrust.WindowsCodeSigning {
	case "unsigned":
		if manifest.NativeTrust.Posture != "production-unsigned" || manifest.NativeTrust.WindowsAuthenticode != "unsigned" ||
			!bytes.Equal(bytes.TrimSpace(manifest.NativeTrust.CertificateSubject), []byte("null")) {
			return fmt.Errorf("validate nimiapp unsigned posture: %w", ErrPackageIntegrity)
		}
	case "signed":
		var subject string
		if err := json.Unmarshal(manifest.NativeTrust.CertificateSubject, &subject); err != nil || !exactText(subject) {
			return fmt.Errorf("validate nimiapp signed subject: %w", errors.Join(ErrPackageIntegrity, err))
		}
		if manifest.NativeTrust.Posture != "observed-valid-native-signature" || manifest.NativeTrust.WindowsAuthenticode != "valid" ||
			expected.NativeTrust.ObservedSubject == nil || subject != *expected.NativeTrust.ObservedSubject {
			return fmt.Errorf("validate nimiapp signed posture: %w", ErrPackageIntegrity)
		}
	default:
		return fmt.Errorf("validate nimiapp native posture: %w", ErrPackageIntegrity)
	}
	return nil
}

func validateDeclaration(raw []byte, expected Expected) (Declaration, error) {
	var document yaml.Node
	if err := yaml.Unmarshal(raw, &document); err != nil || len(document.Content) != 1 || document.Content[0].Kind != yaml.MappingNode {
		return Declaration{}, fmt.Errorf("decode nimiapp declaration: %w", errors.Join(ErrInvalidPackage, err))
	}
	root := document.Content[0]
	keys := make(map[string]struct{}, len(root.Content)/2)
	for index := 0; index < len(root.Content); index += 2 {
		key := root.Content[index]
		if key.Kind != yaml.ScalarNode || key.Tag != "!!str" || key.Value == "" {
			return Declaration{}, fmt.Errorf("decode nimiapp declaration keys: %w", ErrInvalidPackage)
		}
		if _, duplicate := keys[key.Value]; duplicate {
			return Declaration{}, fmt.Errorf("decode duplicate nimiapp declaration key %s: %w", key.Value, ErrInvalidPackage)
		}
		keys[key.Value] = struct{}{}
		if key.Value == "permissions" {
			return Declaration{}, fmt.Errorf("decode legacy nimiapp permissions: %w", ErrInvalidPackage)
		}
		if key.Value == "local_development" && mappingContainsKey(root.Content[index+1], "runtime_scoped_binding_requests") {
			return Declaration{}, fmt.Errorf("decode legacy nimiapp Runtime bindings: %w", ErrInvalidPackage)
		}
	}
	if err := validateDeclarationDesktopWindow(root); err != nil {
		return Declaration{}, err
	}
	type declarationDocument struct {
		AppID     *string   `yaml:"app_id"`
		Version   *string   `yaml:"version"`
		AppAccess *[]string `yaml:"app_access"`
	}
	var parsed declarationDocument
	if err := yaml.Unmarshal(raw, &parsed); err != nil || parsed.AppID == nil || parsed.Version == nil || parsed.AppAccess == nil {
		return Declaration{}, fmt.Errorf("decode nimiapp declaration fields: %w", errors.Join(ErrInvalidPackage, err))
	}
	appAccess, _, err := appaccess.ResolveDeclaration(*parsed.AppAccess)
	if err != nil || *parsed.AppID != expected.AppID || *parsed.Version != expected.Version || !equalStrings(appAccess, expected.AppAccess) {
		return Declaration{}, fmt.Errorf("validate nimiapp declaration: %w", errors.Join(ErrPackageIntegrity, err))
	}
	return Declaration{AppID: *parsed.AppID, Version: *parsed.Version, AppAccess: appAccess}, nil
}

func mappingContainsKey(node *yaml.Node, target string) bool {
	if node == nil || node.Kind != yaml.MappingNode {
		return false
	}
	for index := 0; index < len(node.Content); index += 2 {
		if node.Content[index].Kind == yaml.ScalarNode && node.Content[index].Value == target {
			return true
		}
	}
	return false
}

func copyWithContext(ctx context.Context, destination io.Writer, source io.Reader, expected uint64) error {
	buffer := make([]byte, 128*1024)
	return copyWithContextBuffer(ctx, destination, source, expected, buffer)
}

func copyWithContextBuffer(ctx context.Context, destination io.Writer, source io.Reader, expected uint64, buffer []byte) error {
	var written uint64
	for {
		if err := ctx.Err(); err != nil {
			return err
		}
		count, readErr := source.Read(buffer)
		if count > 0 {
			if math.MaxUint64-written < uint64(count) || written+uint64(count) > expected {
				return ErrPackageIntegrity
			}
			written += uint64(count)
			if _, err := destination.Write(buffer[:count]); err != nil {
				return err
			}
		}
		if errors.Is(readErr, io.EOF) {
			break
		}
		if readErr != nil {
			return readErr
		}
	}
	if written != expected {
		return ErrPackageIntegrity
	}
	return nil
}

func validateStagingDestination(ownerRoot *os.Root, stagingChild string) (string, error) {
	if ownerRoot == nil || !exactText(stagingChild) || filepath.Base(stagingChild) != stagingChild ||
		strings.ContainsAny(stagingChild, `/\`) || !validWindowsSegment(stagingChild) {
		return "", fmt.Errorf("validate nimiapp staging child: %w", ErrInvalidPackage)
	}
	ownerPath := filepath.Clean(ownerRoot.Name())
	if !filepath.IsAbs(ownerPath) || ownerPath != ownerRoot.Name() {
		return "", fmt.Errorf("validate nimiapp staging owner root: %w", ErrInvalidPackage)
	}
	info, err := ownerRoot.Stat(".")
	if err != nil || !info.IsDir() {
		return "", fmt.Errorf("validate nimiapp staging owner root: %w", errors.Join(ErrInvalidPackage, err))
	}
	return filepath.Join(ownerPath, stagingChild), nil
}

func digestMaterializedRoot(ctx context.Context, rootPath, targetOS, runtimeEntry string) ([sha256.Size]byte, [sha256.Size]byte, []string, uint64, error) {
	type stagedFile struct {
		name string
		path string
		size int64
		mode os.FileMode
		link string
	}
	files := make([]stagedFile, 0)
	linkEntries := make(map[string]payloadLinkEntry)
	var total uint64
	err := filepath.WalkDir(rootPath, func(current string, entry fs.DirEntry, walkErr error) error {
		if walkErr != nil {
			return walkErr
		}
		if err := ctx.Err(); err != nil {
			return err
		}
		if current == rootPath {
			return nil
		}
		if entry.Type()&os.ModeSymlink != 0 && targetOS != "macos" {
			return ErrPackageIntegrity
		}
		if entry.IsDir() {
			return nil
		}
		info, err := entry.Info()
		if err != nil || (!info.Mode().IsRegular() && info.Mode()&os.ModeSymlink == 0) || (targetOS == "macos" && info.Mode().IsRegular() && !validEntryMode(info.Mode(), targetOS)) {
			return fmt.Errorf("staged entry %s mode %v: %w", current, entry.Type(), ErrPackageIntegrity)
		}
		relative, err := filepath.Rel(rootPath, current)
		if err != nil {
			return err
		}
		name := filepath.ToSlash(relative)
		if err := validateEntryName(name, targetOS); err != nil {
			return err
		}
		if info.Size() < 0 || math.MaxUint64-total < uint64(info.Size()) {
			return ErrPackageIntegrity
		}
		total += uint64(info.Size())
		file := stagedFile{name: name, path: current, size: info.Size(), mode: info.Mode()}
		link := payloadLinkEntry{symbolic: info.Mode()&os.ModeSymlink != 0}
		if link.symbolic {
			if name == runtimeEntry {
				return ErrPackageIntegrity
			}
			file.link, err = os.Readlink(current)
			if err != nil || int64(len([]byte(file.link))) != info.Size() {
				return ErrPackageIntegrity
			}
			link.target = file.link
		}
		linkEntries[name] = link
		files = append(files, file)
		return nil
	})
	if err != nil {
		return [sha256.Size]byte{}, [sha256.Size]byte{}, nil, 0, fmt.Errorf("walk nimiapp staged tree: %w", err)
	}
	if err := validatePayloadLinkTree(linkEntries, targetOS); err != nil {
		return [sha256.Size]byte{}, [sha256.Size]byte{}, nil, 0, err
	}
	sort.Slice(files, func(left, right int) bool { return files[left].name < files[right].name })
	tree := sha256.New()
	_, _ = tree.Write([]byte(payloadDigestDomain))
	if targetOS == "macos" {
		_, _ = tree.Write([]byte("macos\x00"))
	}
	var hostDigest [sha256.Size]byte
	buffer := make([]byte, 128*1024)
	host := sha256.New()
	names := make([]string, 0, len(files))
	for _, file := range files {
		if targetOS == "macos" {
			kind := byte(0)
			if file.mode&os.ModeSymlink != 0 {
				kind = 1
			}
			_, _ = tree.Write([]byte{kind})
			var mode [4]byte
			permissions := uint32(file.mode.Perm())
			// Darwin can apply the creation umask to link inode permissions;
			// the portable archive seals the link type and target instead.
			if kind == 1 {
				permissions = 0o777
			}
			binary.LittleEndian.PutUint32(mode[:], permissions)
			_, _ = tree.Write(mode[:])
		}
		var writeErr error
		if file.mode&os.ModeSymlink != 0 {
			writeDigestHeader(tree, file.name, file.size)
			_, writeErr = tree.Write([]byte(file.link))
		} else {
			writeDigestHeader(tree, file.name, file.size)
			var destination io.Writer = tree
			if file.name == runtimeEntry {
				destination = io.MultiWriter(tree, host)
			}
			writeErr = writeDigestFile(ctx, destination, file.name, file.path, file.size, buffer)
		}
		if writeErr != nil {
			return [sha256.Size]byte{}, [sha256.Size]byte{}, nil, 0, writeErr
		}
		names = append(names, file.name)
		if file.name == runtimeEntry {
			copy(hostDigest[:], host.Sum(nil))
		}
	}
	if hostDigest == ([sha256.Size]byte{}) {
		return [sha256.Size]byte{}, [sha256.Size]byte{}, nil, 0, fmt.Errorf("digest nimiapp Runtime entry: %w", ErrPackageIntegrity)
	}
	var treeDigest [sha256.Size]byte
	copy(treeDigest[:], tree.Sum(nil))
	return treeDigest, hostDigest, names, total, nil
}

func writeDigestHeader(destination hash.Hash, name string, size int64) {
	var length [8]byte
	binary.LittleEndian.PutUint64(length[:], uint64(len([]byte(name))))
	_, _ = destination.Write(length[:])
	_, _ = destination.Write([]byte(name))
	binary.LittleEndian.PutUint64(length[:], uint64(size))
	_, _ = destination.Write(length[:])
}

func writeDigestFile(ctx context.Context, destination io.Writer, name, filePath string, size int64, buffer []byte) error {
	file, err := os.Open(filePath)
	if err != nil {
		return fmt.Errorf("open staged nimiapp file %s: %w", name, err)
	}
	defer func() { _ = file.Close() }()
	if err := copyWithContextBuffer(ctx, destination, file, uint64(size), buffer); err != nil {
		return fmt.Errorf("digest staged nimiapp file %s: %w", name, err)
	}
	return nil
}

func digestFile(ctx context.Context, filePath string) ([sha256.Size]byte, error) {
	file, err := os.Open(filePath)
	if err != nil {
		return [sha256.Size]byte{}, err
	}
	defer func() { _ = file.Close() }()
	digest := sha256.New()
	buffer := make([]byte, 128*1024)
	for {
		if err := ctx.Err(); err != nil {
			return [sha256.Size]byte{}, err
		}
		count, readErr := file.Read(buffer)
		if count > 0 {
			_, _ = digest.Write(buffer[:count])
		}
		if errors.Is(readErr, io.EOF) {
			break
		}
		if readErr != nil {
			return [sha256.Size]byte{}, readErr
		}
	}
	var result [sha256.Size]byte
	copy(result[:], digest.Sum(nil))
	return result, nil
}

func digestOwnerRootFile(ctx context.Context, ownerRoot *os.Root, name string, expectedSize uint64) ([sha256.Size]byte, error) {
	if ownerRoot == nil {
		return [sha256.Size]byte{}, ErrPackageIntegrity
	}
	info, err := ownerRoot.Lstat(name)
	if err != nil || !info.Mode().IsRegular() || info.Mode()&os.ModeSymlink != 0 || info.Size() < 0 || uint64(info.Size()) != expectedSize {
		return [sha256.Size]byte{}, errors.Join(ErrPackageIntegrity, err)
	}
	file, err := ownerRoot.Open(name)
	if err != nil {
		return [sha256.Size]byte{}, err
	}
	digest := sha256.New()
	copyErr := copyWithContext(ctx, digest, file, expectedSize)
	closeErr := file.Close()
	if copyErr != nil || closeErr != nil {
		return [sha256.Size]byte{}, errors.Join(copyErr, closeErr)
	}
	var result [sha256.Size]byte
	copy(result[:], digest.Sum(nil))
	return result, nil
}

func equalStrings(left, right []string) bool {
	if len(left) != len(right) {
		return false
	}
	for index := range left {
		if left[index] != right[index] {
			return false
		}
	}
	return true
}

func exactText(value string) bool {
	return value != "" && value == strings.TrimSpace(value) && utf8.ValidString(value) && !strings.ContainsAny(value, "\x00\r\n")
}

func sha256Text(value string) bool {
	if len(value) != sha256.Size*2 {
		return false
	}
	for _, character := range value {
		if (character < '0' || character > '9') && (character < 'a' || character > 'f') {
			return false
		}
	}
	return true
}
