//go:build darwin && cgo

package localservice

import (
	"context"
	"os"
	"os/exec"
	"os/user"
	"path/filepath"
	"strconv"
	"strings"
	"testing"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
)

// The selected root may permit creating layout directories without granting
// permission to delete other people's top-level entries. Assets are published
// inside their own directories.
func TestDataRootMutationCheckUsesManagedDirectories(t *testing.T) {
	if os.Geteuid() == 0 {
		t.Skip("requires an unprivileged Runtime identity")
	}
	root, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	account, err := user.Current()
	if err != nil {
		t.Fatal(err)
	}
	denyChildDeletion := func(path string) {
		t.Helper()
		entry := "user:" + account.Username + " deny delete_child"
		if out, err := exec.Command("/bin/chmod", "+a", entry, path).CombinedOutput(); err != nil {
			t.Fatalf("apply fixture ACL: %s: %v", out, err)
		}
		t.Cleanup(func() {
			if out, err := exec.Command("/bin/chmod", "-a", entry, path).CombinedOutput(); err != nil {
				t.Errorf("restore fixture ACL: %s: %v", out, err)
			}
		})
	}
	denyChildDeletion(root)
	apps := filepath.Join(root, "apps")
	if err := os.Mkdir(apps, 0o755); err != nil {
		t.Fatal(err)
	}
	denyChildDeletion(apps)
	if err := ensureNimiDataRootLayout(root, ProductControlDataRootSecurityBinding{}); err != nil {
		t.Fatalf("usable asset directories under a creation-only root: %v", err)
	}
	packages := filepath.Join(apps, "packages")
	denyChildDeletion(packages)
	if err := verifyNimiDataRootMutationAccess(root); err == nil || !strings.Contains(err.Error(), packages) {
		t.Fatalf("unusable package directory must fail with its own location: %v", err)
	}
	models := filepath.Join(root, "models")
	denyChildDeletion(models)
	if err := verifyNimiDataRootMutationAccess(root); err == nil || !strings.Contains(err.Error(), models) {
		t.Fatalf("unusable model directory must still fail with its own location: %v", err)
	}
}

func TestDataRootMutationCheckRejectsLinkedPackageDirectory(t *testing.T) {
	root := t.TempDir()
	apps := filepath.Join(root, "apps")
	if err := os.Mkdir(apps, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(t.TempDir(), filepath.Join(apps, "packages")); err != nil {
		t.Fatal(err)
	}
	if err := ensureNimiDataRootLayout(root, ProductControlDataRootSecurityBinding{}); err == nil {
		t.Fatal("package probe accepted a symlink")
	}
}

func TestMacOSSourceFirstRunCanSelectInstalledDataRoot(t *testing.T) {
	uid := uint32(os.Geteuid())
	if uid == 0 {
		t.Skip("source Runtime requires a non-root current user")
	}
	security := ProductControlDataRootSecurityBinding{InteractiveUserUID: uid, RuntimeServiceUID: uid, PerUserRuntime: true}
	_, dataRoot := createProductControlBindingLayoutForTest(t)
	stateDir := filepath.Join(dataRoot, "core")
	if err := os.Mkdir(stateDir, 0o000); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.Chmod(stateDir, 0o700) })
	controlRoot := filepath.Join(t.TempDir(), "RuntimeLocalDevelopment", "official", ".nimi")
	if err := os.MkdirAll(controlRoot, 0o700); err != nil {
		t.Fatal(err)
	}
	service := newTestService(t)
	if err := service.SetProductControlRoot(controlRoot); err != nil {
		t.Fatal(err)
	}
	if err := service.SetProductControlDataRootSecurityBinding(security); err != nil {
		t.Fatal(err)
	}
	var writtenRoot string
	service.SetProductControlDataRootConfigWriter(func(root string) (bool, error) {
		writtenRoot = root
		return true, nil
	})
	ctx := context.Background()
	response, err := service.SelectProductControlDataRoot(ctx, &runtimev1.SelectProductControlDataRootRequest{DataRoot: dataRoot})
	projection := decodeProductControlProjectionForTest(t, mustProductControlForTest(t, response, err))
	if projection.State != productControlStateDataRootSelected || writtenRoot != dataRoot {
		t.Fatalf("selection state = %q, committed root = %q", projection.State, writtenRoot)
	}
	binding, err := LoadProductControlDataRootBinding(controlRoot, security)
	if err != nil || !binding.RecordExists || binding.DataRoot != dataRoot {
		t.Fatalf("source startup binding = %+v, err = %v", binding, err)
	}
}

func TestMacOSProductControlDataRootSecurityValidatesExactRuntimeACL(t *testing.T) {
	root := filepath.Join(t.TempDir(), "nimi-data")
	if err := os.Mkdir(root, 0o700); err != nil {
		t.Fatal(err)
	}
	serviceName, serviceUID := macOSTestRuntimeServiceIdentity(t)
	entries := []macOSACLEntry{{
		identifier:     serviceUID,
		identifierType: macOSACLIdentityUser,
		tagType:        macOSACLAllow,
		permissions:    macOSProductControlModifyPermissions,
		flags:          macOSACLFileInherit | macOSACLDirectoryInherit,
	}}
	if err := validateMacOSRuntimeACLEntryState(
		entries,
		serviceUID,
		macOSProductControlModifyPermissions,
		macOSACLFileInherit|macOSACLDirectoryInherit,
	); err != nil {
		t.Fatalf("exact Runtime ACL state rejected: %v", err)
	}
	entries[0].flags |= macOSACLInherited
	if err := validateMacOSRuntimeACLEntryState(
		entries,
		serviceUID,
		macOSProductControlModifyPermissions,
		macOSACLFileInherit|macOSACLDirectoryInherit,
	); err != nil {
		t.Fatalf("semantically exact inherited Runtime ACL state rejected: %v", err)
	}

	binding := ProductControlDataRootSecurityBinding{
		InteractiveUserUID: uint32(os.Getuid()) + 1,
		RuntimeServiceUID:  serviceUID,
	}
	installMacOSTestACLEntry(t, root, "user:"+serviceName+" allow "+macOSTestModifyPermissions+",file_inherit,directory_inherit")
	actualEntries, err := readMacOSACLEntries(root)
	if err != nil {
		t.Fatalf("read installed ACL: %v", err)
	}
	// chmod(1) cannot spell ACL_SYNCHRONIZE. The production Desktop native
	// writer uses acl_set_permset_mask_np and includes it, while this fixture is
	// limited to validating the Runtime parser's identity, rights, and flags.
	if err := validateMacOSRuntimeACLEntryState(
		actualEntries,
		binding.RuntimeServiceUID,
		macOSProductControlModifyPermissions&^macOSACLSynchronize,
		macOSACLFileInherit|macOSACLDirectoryInherit,
	); err != nil {
		t.Fatalf("chmod ACL fixture was parsed incorrectly: %v", err)
	}
}

func TestMacOSProductControlDataRootSecurityRejectsSymlinkAndMissingAccess(t *testing.T) {
	serviceName, serviceUID := macOSTestRuntimeServiceIdentity(t)
	binding := ProductControlDataRootSecurityBinding{
		InteractiveUserUID: uint32(os.Getuid()),
		RuntimeServiceUID:  serviceUID,
	}

	t.Run("symlink ancestor", func(t *testing.T) {
		target := filepath.Join(t.TempDir(), "target")
		if err := os.MkdirAll(filepath.Join(target, "nested"), 0o700); err != nil {
			t.Fatal(err)
		}
		link := filepath.Join(t.TempDir(), "linked")
		if err := os.Symlink(target, link); err != nil {
			t.Fatal(err)
		}
		if err := validateProductControlDataRootPlatform(filepath.Join(link, "nested"), binding); err == nil ||
			!strings.Contains(err.Error(), "direct directory") {
			t.Fatalf("symlink ancestor error = %v", err)
		}
	})

	t.Run("read-only service grant", func(t *testing.T) {
		root := filepath.Join(t.TempDir(), "nimi-data")
		if err := os.Mkdir(root, 0o700); err != nil {
			t.Fatal(err)
		}
		installMacOSTestACLEntry(t, root, "user:"+serviceName+" allow readattr,file_inherit,directory_inherit")
		if err := validateProductControlDataRootPlatform(root, binding); err == nil ||
			!strings.Contains(err.Error(), "lacks required fixed Runtime service UID access") {
			t.Fatalf("selected root without modify access: %v", err)
		}
	})

	t.Run("selected root accepts additional inheritance", func(t *testing.T) {
		root := t.TempDir()
		installMacOSTestACLEntry(t, root, "user:"+serviceName+" allow "+macOSTestModifyPermissions+",file_inherit")
		// chmod cannot set ACL_SYNCHRONIZE. Test the grant and root inheritance
		// against every modify permission the actual fixture can set.
		if err := validateMacOSDataRootRuntimeACL(root, serviceUID, macOSProductControlModifyPermissions&^macOSACLSynchronize, 0); err != nil {
			t.Fatalf("selected root with service modify access: %v", err)
		}
	})
}

func TestMacOSProductControlDataRootSecurityAllowsUserSelectedBroadWritablePrincipal(t *testing.T) {
	_, serviceUID := macOSTestRuntimeServiceIdentity(t)
	entries := []macOSACLEntry{
		{
			identifier:     serviceUID,
			identifierType: macOSACLIdentityUser,
			tagType:        macOSACLAllow,
			permissions:    macOSProductControlModifyPermissions,
			flags:          macOSACLFileInherit | macOSACLDirectoryInherit,
		},
		{
			identifier:     12,
			identifierType: macOSACLIdentityGroup,
			tagType:        macOSACLAllow,
			permissions:    macOSProductControlBroadMutationPermissions,
		},
	}
	if err := validateMacOSRuntimeACLEntryState(entries, serviceUID, macOSProductControlModifyPermissions, macOSACLFileInherit|macOSACLDirectoryInherit); err != nil {
		t.Fatalf("user-selected sharing ACL was rejected: %v", err)
	}
}

func TestMacOSProductControlRootSecurityLimitsRuntimeToHomeSearchAndImmediateFiles(t *testing.T) {
	home := t.TempDir()
	root := filepath.Join(home, ".nimi")
	if err := os.Mkdir(root, 0o700); err != nil {
		t.Fatal(err)
	}
	_, serviceUID := macOSTestRuntimeServiceIdentity(t)
	homeEntries := []macOSACLEntry{{
		identifier:     serviceUID,
		identifierType: macOSACLIdentityUser,
		tagType:        macOSACLAllow,
		permissions:    macOSProductControlHomeSearchPermissions,
	}}
	rootEntries := []macOSACLEntry{{
		identifier:     serviceUID,
		identifierType: macOSACLIdentityUser,
		tagType:        macOSACLAllow,
		permissions:    macOSProductControlModifyPermissions,
		flags:          macOSACLFileInherit,
	}}
	if err := validateMacOSDirectoryACLState(
		0o700,
		homeEntries,
		serviceUID,
		macOSProductControlHomeSearchPermissions,
		0,
	); err != nil {
		t.Fatalf("exact home search ACL rejected: %v", err)
	}
	if err := validateMacOSDirectoryACLState(
		0o700,
		rootEntries,
		serviceUID,
		macOSProductControlModifyPermissions,
		macOSACLFileInherit,
	); err != nil {
		t.Fatalf("exact Product Control immediate-file ACL rejected: %v", err)
	}

	rootEntries[0].flags |= macOSACLDirectoryInherit
	if err := validateMacOSDirectoryACLState(
		0o700,
		rootEntries,
		serviceUID,
		macOSProductControlModifyPermissions,
		macOSACLFileInherit,
	); err == nil || !strings.Contains(err.Error(), "one exact fixed Runtime service UID") {
		t.Fatalf("Product Control directory inheritance error = %v", err)
	}

	if err := os.WriteFile(filepath.Join(root, "nimi.json"), []byte("{"), 0o600); err != nil {
		t.Fatal(err)
	}
	_, err := LoadProductControlDataRootBinding(root, ProductControlDataRootSecurityBinding{
		InteractiveUserUID: uint32(os.Getuid()),
		RuntimeServiceUID:  serviceUID,
	})
	if err == nil || !strings.Contains(err.Error(), "security validation") {
		t.Fatalf("Product Control record was read before root security validation: %v", err)
	}
}

const macOSTestModifyPermissions = "list,add_file,search,delete,add_subdirectory,readattr,writeattr,readextattr,writeextattr,readsecurity"

func macOSTestRuntimeServiceIdentity(t *testing.T) (string, uint32) {
	t.Helper()
	for _, name := range []string{"_softwareupdate", "_guest"} {
		account, err := user.Lookup(name)
		if err != nil || account == nil {
			continue
		}
		identifier, err := strconv.ParseUint(account.Uid, 10, 32)
		if err == nil && identifier != 0 && uint32(identifier) != uint32(os.Getuid()) {
			return name, uint32(identifier)
		}
	}
	t.Fatal("a fixed built-in non-login macOS test identity is required")
	return "", 0
}

func installMacOSTestACLEntry(t *testing.T, path string, entry string) {
	t.Helper()
	output, err := exec.Command("/bin/chmod", "+a", entry, path).CombinedOutput()
	if err != nil {
		t.Fatalf("install macOS ACL entry %q: %v: %s", entry, err, strings.TrimSpace(string(output)))
	}
}

func TestEnvironmentStateDoesNotInheritSharedDirectoryAccess(t *testing.T) {
	root := t.TempDir()
	name, _ := macOSTestRuntimeServiceIdentity(t)
	installMacOSTestACLEntry(t, root, "user:"+name+" allow list,search,file_inherit,directory_inherit")
	uid := uint32(os.Geteuid())
	security := ProductControlDataRootSecurityBinding{InteractiveUserUID: uid, RuntimeServiceUID: uid, PerUserRuntime: true}
	devContainer := filepath.Join(root, "dev")
	state := filepath.Join(devContainer, "local")
	if err := PrepareEnvironmentStateDirectory(root, state, security); err != nil {
		t.Fatal(err)
	}
	devInfo, err := os.Lstat(devContainer)
	if err != nil {
		t.Fatal(err)
	}
	if got := devInfo.Mode().Perm(); got != 0o755 {
		t.Fatalf("intermediate dev container mode = %04o, want 0755", got)
	}
	stateInfo, err := os.Lstat(state)
	if err != nil {
		t.Fatal(err)
	}
	if got := stateInfo.Mode().Perm(); got != 0o700 {
		t.Fatalf("leaf private slot mode = %04o, want 0700", got)
	}
	if acl, err := readMacOSACLEntries(state); err != nil || len(acl) != 0 {
		t.Fatalf("private state inherited shared access: %v, %v", acl, err)
	}
	if err := PrepareEnvironmentStateDirectory(root, state, security); err != nil {
		t.Fatal("reopen private state:", err)
	}
	// Legacy 0700 <dataRoot>/dev container from prior runs must be relaxed to 0755
	// while preserving leaf slot 0700 privacy.
	if err := os.Chmod(devContainer, 0o700); err != nil {
		t.Fatal(err)
	}
	if err := PrepareEnvironmentStateDirectory(root, state, security); err != nil {
		t.Fatal("reconcile legacy 0700 dev container:", err)
	}
	devInfo, err = os.Lstat(devContainer)
	if err != nil {
		t.Fatal(err)
	}
	if got := devInfo.Mode().Perm(); got != 0o755 {
		t.Fatalf("reconciled dev container mode = %04o, want 0755", got)
	}
}
