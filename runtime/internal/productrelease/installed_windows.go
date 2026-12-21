//go:build windows

package productrelease

import (
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"unsafe"

	"golang.org/x/sys/windows"
)

func ProductRoot() (string, error) {
	programFiles, err := windows.KnownFolderPath(windows.FOLDERID_ProgramFiles, windows.KF_FLAG_DEFAULT)
	if err != nil {
		return "", fmt.Errorf("resolve product root: %w", err)
	}
	return filepath.Join(programFiles, "Nimi", "Product"), nil
}

// ValidateProductPath requires an actual administrative, read-only product
// tree, not an arbitrary unsigned file with matching basename or PE resource.
func ValidateProductPath(file string) (string, error) {
	root, err := ProductRoot()
	if err != nil {
		return "", err
	}
	releaseRoot, paths, err := productPathChain(root, file)
	if err != nil {
		return "", err
	}
	for _, current := range paths {
		if err := ValidateAdministrativePath(current); err != nil {
			return "", err
		}
	}
	return releaseRoot, nil
}

func ValidateAdministrativePath(file string) error {
	encoded, err := windows.UTF16PtrFromString(file)
	if err != nil {
		return err
	}
	attributes, err := windows.GetFileAttributes(encoded)
	if err != nil || attributes&windows.FILE_ATTRIBUTE_REPARSE_POINT != 0 {
		return fmt.Errorf("untrusted product path")
	}
	descriptor, err := windows.GetNamedSecurityInfo(file, windows.SE_FILE_OBJECT, windows.OWNER_SECURITY_INFORMATION|windows.DACL_SECURITY_INFORMATION)
	if err != nil {
		return fmt.Errorf("read product ACL: %w", err)
	}
	owner, _, err := descriptor.Owner()
	if err != nil || owner == nil || (owner.String() != "S-1-5-18" && owner.String() != "S-1-5-32-544") {
		return fmt.Errorf("non-administrative product owner")
	}
	dacl, _, err := descriptor.DACL()
	if err != nil || dacl == nil || dacl.AceCount == 0 {
		return fmt.Errorf("product DACL unavailable")
	}
	for index := uint32(0); index < uint32(dacl.AceCount); index++ {
		var ace *windows.ACCESS_ALLOWED_ACE
		if err := windows.GetAce(dacl, index, &ace); err != nil {
			return fmt.Errorf("read product ACE: %w", err)
		}
		if ace.Header.AceType == windows.ACCESS_DENIED_ACE_TYPE {
			continue
		}
		if ace.Header.AceType != windows.ACCESS_ALLOWED_ACE_TYPE {
			return fmt.Errorf("unsupported product ACE")
		}
		sid := (*windows.SID)(unsafe.Pointer(&ace.SidStart)).String()
		if sid == "S-1-5-18" || sid == "S-1-5-32-544" {
			continue
		}
		const mutable = windows.GENERIC_ALL | windows.GENERIC_WRITE | windows.DELETE | windows.WRITE_DAC | windows.WRITE_OWNER | windows.FILE_WRITE_DATA | windows.FILE_APPEND_DATA | windows.FILE_WRITE_EA | windows.FILE_WRITE_ATTRIBUTES | 0x40
		if ace.Mask&mutable != 0 {
			return fmt.Errorf("non-administrative product write authority")
		}
	}
	return nil
}

func VerifyInstalledExecutable(file, lockedDigest, role string, publicKey string) (Identity, error) {
	root, err := ValidateProductPath(file)
	if err != nil {
		return Identity{}, err
	}
	identityFile := filepath.Join(root, IdentityFile)
	if err := ValidateAdministrativePath(identityFile); err != nil {
		return Identity{}, err
	}
	raw, err := os.ReadFile(identityFile)
	if err != nil {
		return Identity{}, fmt.Errorf("read installed identity: %w", err)
	}
	identity, err := VerifyIdentity(raw, publicKey)
	if err != nil {
		return Identity{}, err
	}
	if filepath.Base(root) != identity.Version || !strings.EqualFold(filepath.Clean(file), filepath.Join(root, filepath.FromSlash(role))) || identity.Files[role] != lockedDigest {
		return Identity{}, fmt.Errorf("installed role identity mismatch")
	}
	if err := verifyInstalledFiles(root, identity.Files, ValidateAdministrativePath); err != nil {
		return Identity{}, err
	}
	return identity, nil
}

func verifyInstalledFiles(root string, files map[string]string, validatePath func(string) error) error {
	if err := filepath.WalkDir(root, func(file string, entry os.DirEntry, err error) error {
		if err != nil {
			return err
		}
		return validatePath(file)
	}); err != nil {
		return err
	}
	return verifyInventoryFiles(root, files)
}

// SHA-256 of the base64-decoded, Ed25519-signed payload in the immutable
// https://github.com/nimiplatform/nimi/releases/download/nimi/v0.3.0/nimi-installed-windows-amd64.json
// This pins the entire v1 identity, including source, target, Avatar and all 87 files.
const beta030PayloadSHA256 = "8a5e3980bc8cb7ae780905fe52f1f09d6467a685fb2559560529aafde68daa3c"

type serviceTrust struct {
	publicKey, beta030Digest string
	validatePath             func(string) error
}

// CheckServiceForInstall returns true only for completion of the same v2
// candidate. An old service can be replaced, but never becomes a caller identity.
func CheckServiceForInstall(file string, candidate Identity, allowBetaTransition bool) (bool, error) {
	root, err := ValidateProductPath(filepath.Join(filepath.Dir(filepath.Dir(file)), IdentityFile))
	if err != nil {
		return false, fmt.Errorf("unadmitted prior service root: %w", err)
	}
	trust := serviceTrust{PublicKey, beta030PayloadSHA256, ValidateAdministrativePath}
	return trust.checkService(root, file, candidate, allowBetaTransition)
}

func (trust serviceTrust) checkService(root, file string, candidate Identity, allowBetaTransition bool) (bool, error) {
	if !strings.EqualFold(file, filepath.Join(root, "runtime", "nimi.exe")) {
		return false, fmt.Errorf("unadmitted prior service role")
	}
	raw, err := os.ReadFile(filepath.Join(root, IdentityFile))
	if err != nil {
		return false, err
	}
	payload, err := verifyIdentityPayload(raw, trust.publicKey)
	if err != nil {
		return false, err
	}
	if allowBetaTransition && candidate.Version == "0.4.0" && filepath.Base(root) == "0.3.0" &&
		fmt.Sprintf("%x", sha256.Sum256(payload)) == trust.beta030Digest {
		// Only this exact signed inventory may cross the schema boundary.
		var prior struct {
			Files map[string]string `json:"files"`
		}
		if err := json.Unmarshal(payload, &prior); err != nil {
			return false, fmt.Errorf("read 0.3.0 inventory: %w", err)
		}
		return false, verifyInstalledFiles(root, prior.Files, trust.validatePath)
	}
	// Ordinary v2 forward repair can replace damaged or missing old bytes.
	identity, err := decodeIdentity(payload)
	if err != nil {
		return false, err
	}
	if filepath.Base(root) != identity.Version {
		return false, fmt.Errorf("prior service identity mismatch")
	}
	return CompleteExistingService(candidate, identity, identity.Version == candidate.Version)
}
