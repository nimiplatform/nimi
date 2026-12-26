package nimiapppackage

import (
	"context"
	"fmt"
	"os"
	"path/filepath"
	"testing"
	"time"

	"golang.org/x/sys/unix"
)

func TestMacOSMaterializeNestedBundleResources(t *testing.T) {
	const resources = "payload/Example.app/Contents/Resources/app/node_modules"
	var entries []archiveFixtureEntry
	for i := range 256 {
		name := fmt.Sprintf("%s/module-%02d/lib/file-%03d.js", resources, i/16, i)
		entries = append(entries, canonicalFixtureEntry(name, []byte("export default 1"), 0o644))
	}
	// Sort after every regular file, including payload/resources/index.html.
	link := canonicalFixtureEntry("payload/z-last", []byte("Example.app/Contents/Resources/app/node_modules/module-00/lib"), 0o777)
	link.mode = 0o120777
	archive, expected := macOSArchiveFixture(t, "A", append(entries, link)...)
	owner, _ := openOwnerRoot(t)
	start := time.Now()
	result, err := Materialize(t.Context(), archive, owner, "stage", expected)
	if err != nil {
		t.Fatal(err)
	}
	t.Logf("staged %d entries in %v", result.Files, time.Since(start))
	data, err := os.ReadFile(filepath.Join(result.Root, "payload/z-last/file-015.js"))
	if err != nil || string(data) != "export default 1" {
		t.Fatalf("read staged resource via trailing link: %q, %v", data, err)
	}
	if _, err := VerifyMaterialized(t.Context(), result.Root, expected, PayloadRootDigestRef(result.PayloadRootSHA256), result.HostExecutableSHA256); err != nil {
		t.Fatal(err)
	}
}

func TestMacOSFrameworkLinkPublishedUnderServiceUmask(t *testing.T) {
	archive, expected := macOSArchiveFixture(t, "A")
	owner, _ := openOwnerRoot(t)
	// The fixed service runs with a private umask. Keep this test sequential.
	previous := unix.Umask(0o077)
	t.Cleanup(func() { unix.Umask(previous) })
	materialized, err := Materialize(context.Background(), archive, owner, "stage", expected)
	if err != nil {
		t.Fatal(err)
	}
	versions := filepath.Join(materialized.Root, "payload/Example.app/Contents/Frameworks/F.framework/Versions")
	link, err := os.Lstat(filepath.Join(versions, "Current"))
	if err != nil {
		t.Fatal(err)
	}
	if link.Mode() != os.ModeSymlink|0o777 {
		t.Fatalf("published framework link mode = %v, want Lrwxrwxrwx", link.Mode())
	}
	target, err := os.Stat(filepath.Join(versions, "A"))
	if err != nil {
		t.Fatal(err)
	}
	if target.Mode().Perm() != 0o755 {
		t.Fatalf("framework target permissions = %o, want 755", target.Mode().Perm())
	}
}
