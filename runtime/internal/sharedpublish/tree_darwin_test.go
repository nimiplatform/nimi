//go:build darwin && cgo

package sharedpublish

import (
	"os"
	"os/exec"
	"os/user"
	"path/filepath"
	"strings"
	"testing"
)

func TestPrepareTreePublishesLinkReadAccessWithoutFollowingIt(t *testing.T) {
	root := t.TempDir()
	destination := filepath.Join(root, "shared")
	if err := os.Mkdir(destination, 0o700); err != nil {
		t.Fatal(err)
	}
	account, err := user.Current()
	if err != nil {
		t.Fatal(err)
	}
	ace := "user:" + account.Username + " allow read,readattr,file_inherit,directory_inherit"
	if out, err := exec.Command("/bin/chmod", "+a", ace, destination).CombinedOutput(); err != nil {
		t.Fatalf("set shared directory ACL: %s: %v", out, err)
	}
	private := filepath.Join(root, "private")
	if err := os.WriteFile(private, []byte("private"), 0o600); err != nil {
		t.Fatal(err)
	}
	link := filepath.Join(root, "interpreter")
	if err := os.Symlink(private, link); err != nil {
		t.Fatal(err)
	}
	if err := PrepareTree(link, destination); err != nil {
		t.Fatal(err)
	}
	list := func(path string) string {
		out, err := exec.Command("/bin/ls", "-led", path).CombinedOutput()
		if err != nil {
			t.Fatal(err)
		}
		return string(out)
	}
	if !strings.Contains(list(link), "user:"+account.Username+" allow read") {
		t.Fatal("shared read permission missing on link")
	}
	if got := list(private); strings.Contains(got, " allow ") || !strings.HasPrefix(got, "-rw-------") {
		t.Fatalf("changed link target: %s", got)
	}
}
