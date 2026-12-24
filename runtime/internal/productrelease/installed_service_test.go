package productrelease

import (
	"crypto/ed25519"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"testing"
)

func TestInstallRejectsSignedV1AndChecksCurrentServiceIdentity(t *testing.T) {
	root, source, previous, _, _ := preparationFixture(t)
	restageFixture(t, root, source, previous)
	service := filepath.Join(root, "runtime", "nimi.exe")
	candidate := previous
	candidate.Version, candidate.ReleaseID = "0.4.1", "nimi/v0.4.1"
	previous.Schema = "nimi-windows-product-identity/v1"
	prior := struct {
		Identity
		Components struct {
			Components
			Avatar Component `json:"avatar"`
		} `json:"components"`
	}{Identity: previous}
	prior.Components.Components = previous.Components
	prior.Components.Avatar = Component{Version: "0.1.0", SHA256: previous.Files["resources/app.asar"]}
	raw, key := signed(t, prior)
	writeIdentity := func(dir string, envelope []byte) {
		t.Helper()
		if err := os.WriteFile(filepath.Join(dir, IdentityFile), envelope, 0600); err != nil {
			t.Fatal(err)
		}
	}
	writeIdentity(root, raw)
	if _, err := VerifyIdentity(raw, key); err == nil {
		t.Fatal("ordinary caller or candidate admission accepted v1")
	}
	if _, err := checkServiceIdentity(root, service, candidate, key); err == nil {
		t.Fatal("installer accepted signed v1 service identity")
	}
	previous.Schema = "nimi-windows-product-identity/v2"
	raw, key = signed(t, previous)
	writeIdentity(root, raw)
	if done, err := checkServiceIdentity(root, service, candidate, key); err != nil || done {
		t.Fatalf("valid v2 predecessor rejected or treated as complete: %v %v", done, err)
	}
	if _, err := checkServiceIdentity(root, filepath.Join(root, "Nimi.exe"), candidate, key); err == nil {
		t.Fatal("wrong service role accepted")
	}
	otherRoot := filepath.Join(filepath.Dir(root), "0.4.1")
	restageFixture(t, otherRoot, source, previous)
	writeIdentity(otherRoot, raw)
	if _, err := checkServiceIdentity(otherRoot, filepath.Join(otherRoot, "runtime", "nimi.exe"), candidate, key); err == nil {
		t.Fatal("identity in a different version directory accepted")
	}
	_, wrong := signed(t, previous)
	if _, err := checkServiceIdentity(root, service, candidate, wrong); err == nil {
		t.Fatal("exact payload accepted with invalid signature for the configured key")
	}
	payload, err := json.Marshal(previous)
	if err != nil {
		t.Fatal(err)
	}
	forged, err := json.Marshal(Envelope{
		Payload:   base64.StdEncoding.EncodeToString(payload),
		Signature: base64.StdEncoding.EncodeToString(make([]byte, ed25519.SignatureSize)),
	})
	if err != nil {
		t.Fatal(err)
	}
	writeIdentity(root, forged)
	if _, err := checkServiceIdentity(root, service, candidate, key); err == nil {
		t.Fatal("forged publisher signature accepted")
	}
	writeIdentity(root, raw)
	validatePath := func(path string) error {
		if path == service {
			return fmt.Errorf("writable service file")
		}
		return nil
	}
	if err := verifyInstalledFiles(root, previous.Files, validatePath); err == nil {
		t.Fatal("unprotected service file accepted")
	}
	if err := verifyInstalledFiles(root, previous.Files, func(string) error { return nil }); err != nil {
		t.Fatal(err)
	}
	for _, name := range []string{"runtime/nimi.exe", "resources/app.asar.unpacked/native.node", "extra.dll"} {
		restageFixture(t, root, source, previous)
		if err := os.WriteFile(filepath.Join(root, name), []byte("changed"), 0600); err != nil {
			t.Fatal(err)
		}
		if err := verifyInstalledFiles(root, previous.Files, func(string) error { return nil }); err == nil {
			t.Fatalf("modified or unlisted bytes accepted: %s", name)
		}
	}
}

func TestV2ServiceRepairStillAcceptsMissingOldCodeAndRejectsDowngrades(t *testing.T) {
	root, _, previous, raw, key := preparationFixture(t)
	if err := os.Mkdir(root, 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(root, IdentityFile), raw, 0600); err != nil {
		t.Fatal(err)
	}
	service := filepath.Join(root, "runtime", "nimi.exe")
	if done, err := checkServiceIdentity(root, service, previous, key); err != nil || !done {
		t.Fatalf("matching v2 service definition: %v %v", done, err)
	}
	candidate := previous
	candidate.Version, candidate.ReleaseID = "0.4.1", "nimi/v0.4.1"
	if done, err := checkServiceIdentity(root, service, candidate, key); err != nil || done {
		t.Fatalf("v2 forward repair: %v %v", done, err)
	}
	candidate.Version, candidate.ReleaseID = "0.2.0", "nimi/v0.2.0"
	if _, err := checkServiceIdentity(root, service, candidate, key); err == nil {
		t.Fatal("v2 downgrade accepted")
	}
}
