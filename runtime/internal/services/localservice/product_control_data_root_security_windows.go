//go:build windows

package localservice

import (
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"unsafe"

	"golang.org/x/sys/windows"
)

const windowsFileAllAccess = windows.STANDARD_RIGHTS_REQUIRED | windows.SYNCHRONIZE | 0x1ff
const windowsProductControlFileModifyAccess = windows.FILE_GENERIC_READ |
	windows.FILE_GENERIC_WRITE |
	windows.FILE_GENERIC_EXECUTE |
	windows.DELETE
const windowsProductControlBroadMutationAccess = windows.FILE_WRITE_DATA |
	windows.FILE_APPEND_DATA |
	windows.FILE_WRITE_EA |
	windows.FILE_WRITE_ATTRIBUTES |
	0x00000040 | // FILE_DELETE_CHILD
	windows.DELETE |
	windows.WRITE_DAC |
	windows.WRITE_OWNER |
	windows.GENERIC_WRITE |
	windows.GENERIC_ALL

const windowsContainerTraverseReadAccess = windows.FILE_GENERIC_READ | windows.FILE_GENERIC_EXECUTE

// prepareTraversableEnvironmentContainer ensures an intermediate slot container
// such as <dataRoot>/dev exists as a direct directory and grants non-inheriting
// read/traverse access to both the interactive user and the fixed production
// Runtime service SID so cross-slot Lstat checks succeed without exposing leaf
// slot contents.
func prepareTraversableEnvironmentContainer(path string, security ProductControlDataRootSecurityBinding) error {
	info, err := os.Lstat(path)
	if errors.Is(err, os.ErrNotExist) {
		if err := os.Mkdir(path, 0o755); err != nil {
			return err
		}
		info, err = os.Lstat(path)
	}
	if err != nil {
		return err
	}
	if !info.IsDir() || info.Mode()&(os.ModeSymlink|os.ModeIrregular) != 0 {
		return fmt.Errorf("Runtime state container %q must be a direct directory", path)
	}
	if strings.TrimSpace(security.RuntimeServiceSID) == "" &&
		strings.TrimSpace(security.InteractiveUserSID) == "" &&
		strings.TrimSpace(security.ProductionServiceSID) == "" {
		return nil
	}
	if err := validateWindowsDirectDirectoryChain(path); err != nil {
		return err
	}
	return grantWindowsContainerTraverseAccess(
		path,
		security.InteractiveUserSID,
		security.RuntimeServiceSID,
		security.ProductionServiceSID,
	)
}

func grantWindowsContainerTraverseAccess(path string, rawSIDs ...string) error {
	descriptor, err := windows.GetNamedSecurityInfo(path, windows.SE_FILE_OBJECT, windows.DACL_SECURITY_INFORMATION)
	if err != nil {
		return err
	}
	if descriptor == nil {
		return fmt.Errorf("read container security descriptor: unavailable")
	}
	currentDACL, _, err := descriptor.DACL()
	if err != nil {
		return err
	}
	if currentDACL == nil {
		return nil
	}
	seen := make(map[string]struct{}, len(rawSIDs))
	var additions []windows.EXPLICIT_ACCESS
	for _, raw := range rawSIDs {
		trimmed := strings.TrimSpace(raw)
		if trimmed == "" {
			continue
		}
		key := strings.ToUpper(trimmed)
		if _, dup := seen[key]; dup {
			continue
		}
		seen[key] = struct{}{}
		sid, err := windows.StringToSid(trimmed)
		if err != nil {
			return fmt.Errorf("parse container SID %q: %w", trimmed, err)
		}
		var allowed, denied uint32
		for index := uint32(0); index < uint32(currentDACL.AceCount); index++ {
			var ace *windows.ACCESS_ALLOWED_ACE
			if err := windows.GetAce(currentDACL, index, &ace); err != nil || ace == nil {
				return fmt.Errorf("read container DACL entry %d: %w", index, err)
			}
			if ace.Header.AceFlags&windows.INHERIT_ONLY_ACE != 0 ||
				(ace.Header.AceType != windows.ACCESS_ALLOWED_ACE_TYPE && ace.Header.AceType != windows.ACCESS_DENIED_ACE_TYPE) {
				continue
			}
			entrySID := (*windows.SID)(unsafe.Pointer(&ace.SidStart))
			if !windows.EqualSid(entrySID, sid) {
				continue
			}
			if ace.Header.AceType == windows.ACCESS_DENIED_ACE_TYPE {
				denied |= uint32(ace.Mask)
			} else {
				allowed |= uint32(ace.Mask)
			}
		}
		if denied&windowsContainerTraverseReadAccess != 0 {
			return fmt.Errorf("container DACL denies traversal to %s", trimmed)
		}
		if allowed&windowsContainerTraverseReadAccess == windowsContainerTraverseReadAccess {
			continue
		}
		additions = append(additions, windows.EXPLICIT_ACCESS{
			AccessPermissions: windows.ACCESS_MASK(windowsContainerTraverseReadAccess),
			AccessMode:        windows.GRANT_ACCESS,
			Inheritance:       windows.NO_INHERITANCE,
			Trustee: windows.TRUSTEE{
				TrusteeForm:  windows.TRUSTEE_IS_SID,
				TrusteeType:  windows.TRUSTEE_IS_UNKNOWN,
				TrusteeValue: windows.TrusteeValueFromSID(sid),
			},
		})
	}
	if len(additions) == 0 {
		return nil
	}
	nextDACL, err := windows.ACLFromEntries(additions, currentDACL)
	if err != nil {
		return fmt.Errorf("update container DACL: %w", err)
	}
	return windows.SetNamedSecurityInfo(path, windows.SE_FILE_OBJECT, windows.DACL_SECURITY_INFORMATION, nil, nil, nextDACL, nil)
}

func createPrivateEnvironmentDirectory(path string, security ProductControlDataRootSecurityBinding) error {
	if security.RuntimeServiceSID == "" {
		return os.Mkdir(path, 0o700)
	}
	sid, err := windows.StringToSid(security.RuntimeServiceSID)
	if err != nil {
		return err
	}
	descriptor, err := windows.SecurityDescriptorFromString("O:" + sid.String() + "D:P(A;OICI;FA;;;" + sid.String() + ")")
	if err != nil {
		return err
	}
	name, err := windows.UTF16PtrFromString(path)
	if err != nil {
		return err
	}
	attributes := windows.SecurityAttributes{
		Length:             uint32(unsafe.Sizeof(windows.SecurityAttributes{})),
		SecurityDescriptor: descriptor,
	}
	return windows.CreateDirectory(name, &attributes)
}

func validatePrivateEnvironmentDirectory(path string, _ os.FileInfo, security ProductControlDataRootSecurityBinding) error {
	if security.RuntimeServiceSID == "" {
		return nil
	}
	if err := validateWindowsDirectDirectoryChain(path); err != nil {
		return err
	}
	expected, err := windows.StringToSid(security.RuntimeServiceSID)
	if err != nil {
		return err
	}
	descriptor, err := windows.GetNamedSecurityInfo(path, windows.SE_FILE_OBJECT, windows.OWNER_SECURITY_INFORMATION|windows.DACL_SECURITY_INFORMATION)
	if err != nil {
		return err
	}
	owner, _, err := descriptor.Owner()
	if err != nil || owner == nil || !windows.EqualSid(owner, expected) {
		return fmt.Errorf("private directory owner must be the Runtime identity")
	}
	control, _, err := descriptor.Control()
	if err != nil || control&windows.SE_DACL_PROTECTED == 0 {
		return fmt.Errorf("private directory DACL must be protected")
	}
	dacl, _, err := descriptor.DACL()
	if err != nil || dacl == nil || dacl.AceCount != 1 {
		return fmt.Errorf("private directory requires one Runtime DACL entry")
	}
	var ace *windows.ACCESS_ALLOWED_ACE
	if err := windows.GetAce(dacl, 0, &ace); err != nil || ace == nil ||
		ace.Header.AceType != windows.ACCESS_ALLOWED_ACE_TYPE || ace.Mask != windowsFileAllAccess ||
		ace.Header.AceFlags != windows.OBJECT_INHERIT_ACE|windows.CONTAINER_INHERIT_ACE ||
		!windows.EqualSid((*windows.SID)(unsafe.Pointer(&ace.SidStart)), expected) {
		return fmt.Errorf("private directory DACL must grant only the Runtime identity")
	}
	return nil
}

func validateProductControlRootPlatform(root string, security ProductControlDataRootSecurityBinding) error {
	if !security.PerUserRuntime {
		return nil
	}
	interactiveUserSID := strings.TrimSpace(security.InteractiveUserSID)
	if interactiveUserSID == "" || !strings.EqualFold(interactiveUserSID, strings.TrimSpace(security.RuntimeServiceSID)) {
		return fmt.Errorf("per-user Product Control requires one current-user SID")
	}
	if err := validateWindowsDirectDirectoryChain(root); err != nil {
		return err
	}
	return validateWindowsPerUserDirectoryACL(root, interactiveUserSID)
}

// @nimi-authority: rule.nimi.platform.product-lifecycle.p-cold-013b
// validateProductControlDataRootPlatform rejects reparse traversal before a
// Product Control-selected path is admitted as Runtime data storage. Existing
// owner and sharing ACLs remain user-controlled. Fixed-service topology only
// checks the service grant needed to use the selected tree.
func validateProductControlDataRootPlatform(root string, security ProductControlDataRootSecurityBinding) error {
	volumeRoot := filepath.VolumeName(root) + string(filepath.Separator)
	if volumeRoot == string(filepath.Separator) || !strings.HasPrefix(root, volumeRoot) {
		return fmt.Errorf("data root volume is invalid")
	}
	components := []string{volumeRoot}
	current := volumeRoot
	for _, component := range strings.Split(strings.TrimPrefix(root, volumeRoot), string(filepath.Separator)) {
		if component == "" {
			continue
		}
		current = filepath.Join(current, component)
		components = append(components, current)
	}
	for _, component := range components {
		encoded, err := windows.UTF16PtrFromString(component)
		if err != nil {
			return err
		}
		attributes, err := windows.GetFileAttributes(encoded)
		if err != nil {
			return err
		}
		if attributes&windows.FILE_ATTRIBUTE_DIRECTORY == 0 ||
			attributes&windows.FILE_ATTRIBUTE_REPARSE_POINT != 0 {
			return fmt.Errorf("data root component is not a direct directory")
		}
	}
	interactiveUserSID := strings.TrimSpace(security.InteractiveUserSID)
	runtimeServiceSID := strings.TrimSpace(security.RuntimeServiceSID)
	if security.PerUserRuntime {
		if interactiveUserSID == "" || !strings.EqualFold(interactiveUserSID, runtimeServiceSID) {
			return fmt.Errorf("per-user data root requires one current-user SID")
		}
		return nil
	}
	if interactiveUserSID == "" && runtimeServiceSID == "" {
		return nil
	}
	if interactiveUserSID == "" || runtimeServiceSID == "" {
		return fmt.Errorf("data root security validation requires both interactive-user and Runtime service SIDs")
	}
	return validateWindowsProductControlDataRootACL(root, runtimeServiceSID)
}

func validateWindowsProductControlDataRootACL(root string, runtimeServiceSID string) error {
	expectedService, err := windows.StringToSid(runtimeServiceSID)
	if err != nil {
		return fmt.Errorf("parse verified Runtime service SID: %w", err)
	}
	descriptor, err := windows.GetNamedSecurityInfo(
		root,
		windows.SE_FILE_OBJECT,
		windows.DACL_SECURITY_INFORMATION,
	)
	if err != nil {
		return fmt.Errorf("read data root ACL: %w", err)
	}
	if descriptor == nil {
		return fmt.Errorf("read data root ACL: security descriptor is unavailable")
	}
	dacl, _, err := descriptor.DACL()
	if err != nil {
		return fmt.Errorf("read data root DACL: %w", err)
	}
	if dacl == nil {
		return nil // An existing null data-plane DACL already grants access.
	}
	var granted uint32
	for index := uint32(0); index < uint32(dacl.AceCount); index++ {
		var ace *windows.ACCESS_ALLOWED_ACE
		if err := windows.GetAce(dacl, index, &ace); err != nil || ace == nil {
			return fmt.Errorf("read data root DACL entry %d: %w", index, err)
		}
		if ace.Header.AceFlags&windows.INHERIT_ONLY_ACE != 0 || (ace.Header.AceType != windows.ACCESS_ALLOWED_ACE_TYPE && ace.Header.AceType != windows.ACCESS_DENIED_ACE_TYPE) {
			continue
		}
		entrySID := (*windows.SID)(unsafe.Pointer(&ace.SidStart))
		if !windows.EqualSid(entrySID, expectedService) {
			continue
		}
		if ace.Header.AceType == windows.ACCESS_DENIED_ACE_TYPE && uint32(ace.Mask)&windowsProductControlFileModifyAccess != 0 {
			return fmt.Errorf("data root denies fixed Runtime service SID access")
		}
		granted |= uint32(ace.Mask)
	}
	if granted&windowsProductControlFileModifyAccess != windowsProductControlFileModifyAccess {
		return fmt.Errorf("data root lacks required fixed Runtime service SID access")
	}
	return nil
}

func validateWindowsDirectDirectoryChain(root string) error {
	volumeRoot := filepath.VolumeName(root) + string(filepath.Separator)
	if volumeRoot == string(filepath.Separator) || !strings.HasPrefix(root, volumeRoot) {
		return fmt.Errorf("directory volume is invalid")
	}
	current := volumeRoot
	for _, component := range strings.Split(strings.TrimPrefix(root, volumeRoot), string(filepath.Separator)) {
		if component != "" {
			current = filepath.Join(current, component)
		}
		encoded, err := windows.UTF16PtrFromString(current)
		if err != nil {
			return err
		}
		attributes, err := windows.GetFileAttributes(encoded)
		if err != nil || attributes&windows.FILE_ATTRIBUTE_DIRECTORY == 0 || attributes&windows.FILE_ATTRIBUTE_REPARSE_POINT != 0 {
			return fmt.Errorf("directory component is not direct")
		}
	}
	return nil
}

func validateWindowsPerUserDirectoryACL(root string, currentUserSID string) error {
	expectedOwner, err := windows.StringToSid(currentUserSID)
	if err != nil {
		return fmt.Errorf("parse current-user SID: %w", err)
	}
	descriptor, err := windows.GetNamedSecurityInfo(root, windows.SE_FILE_OBJECT, windows.OWNER_SECURITY_INFORMATION|windows.DACL_SECURITY_INFORMATION)
	if err != nil || descriptor == nil {
		return fmt.Errorf("read per-user directory security: %w", err)
	}
	owner, _, err := descriptor.Owner()
	if err != nil || owner == nil || !windows.EqualSid(owner, expectedOwner) {
		return fmt.Errorf("per-user directory owner mismatch")
	}
	dacl, _, err := descriptor.DACL()
	if err != nil || dacl == nil {
		return fmt.Errorf("read per-user directory DACL: %w", err)
	}
	for index := uint32(0); index < uint32(dacl.AceCount); index++ {
		var ace *windows.ACCESS_ALLOWED_ACE
		if err := windows.GetAce(dacl, index, &ace); err != nil || ace == nil {
			return fmt.Errorf("read per-user directory DACL entry %d: %w", index, err)
		}
		if ace.Header.AceType != windows.ACCESS_ALLOWED_ACE_TYPE {
			continue
		}
		entrySID := (*windows.SID)(unsafe.Pointer(&ace.SidStart))
		if isWindowsProductControlBroadPrincipal(entrySID) && uint32(ace.Mask)&windowsProductControlBroadMutationAccess != 0 {
			return fmt.Errorf("per-user directory grants write authority to a broad principal")
		}
	}
	return nil
}

func isWindowsProductControlBroadPrincipal(sid *windows.SID) bool {
	switch sid.String() {
	case "S-1-1-0", // Everyone
		"S-1-5-11",     // Authenticated Users
		"S-1-5-32-545": // BUILTIN\Users
		return true
	default:
		return false
	}
}
