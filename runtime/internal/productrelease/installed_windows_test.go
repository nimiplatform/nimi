//go:build windows

package productrelease

import (
	"crypto/ed25519"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"testing"
)

func TestManualBetaTransitionRequiresExactSignedPredecessorAndIntactTree(t *testing.T) {
	root, source, previous, _, _ := preparationFixture(t)
	restageFixture(t, root, source, previous)
	service := filepath.Join(root, "runtime", "nimi.exe")
	candidate := previous
	candidate.Version, candidate.ReleaseID = "0.4.0", "nimi/v0.4.0"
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
	payload, err := json.Marshal(prior)
	if err != nil {
		t.Fatal(err)
	}
	trust := serviceTrust{key, fmt.Sprintf("%x", sha256.Sum256(payload)), retentionTestBoundary(root)}
	writeIdentity := func(dir string, envelope []byte) {
		t.Helper()
		if err := os.WriteFile(filepath.Join(dir, IdentityFile), envelope, 0600); err != nil {
			t.Fatal(err)
		}
	}
	writeIdentity(root, raw)
	if done, err := trust.checkService(root, service, candidate, true); err != nil || done {
		t.Fatalf("manual replacement refused or treated as complete: %v %v", done, err)
	}
	if _, err := VerifyIdentity(raw, key); err == nil {
		t.Fatal("ordinary caller or candidate admission accepted v1")
	}
	if _, err := trust.checkService(root, service, candidate, false); err == nil {
		t.Fatal("automatic update accepted v1")
	}
	for _, version := range []string{"0.2.9", "0.3.0", "0.4.0-rc.1", "0.4.1"} {
		other := candidate
		other.Version, other.ReleaseID = version, "nimi/v"+version
		if _, err := trust.checkService(root, service, other, true); err == nil {
			t.Fatalf("unexpected transition to %s", version)
		}
	}
	if _, err := trust.checkService(root, filepath.Join(root, "Nimi.exe"), candidate, true); err == nil {
		t.Fatal("wrong service role accepted")
	}
	otherRoot := filepath.Join(filepath.Dir(root), "0.3.1")
	restageFixture(t, otherRoot, source, previous)
	writeIdentity(otherRoot, raw)
	otherTrust := trust
	otherTrust.validatePath = retentionTestBoundary(otherRoot)
	if _, err := otherTrust.checkService(otherRoot, filepath.Join(otherRoot, "runtime", "nimi.exe"), candidate, true); err == nil {
		t.Fatal("identity in a different version directory accepted")
	}
	otherTrust = trust
	_, otherTrust.publicKey = signed(t, prior)
	if _, err := otherTrust.checkService(root, service, candidate, true); err == nil {
		t.Fatal("exact payload accepted with invalid signature for the configured key")
	}
	forged, err := json.Marshal(Envelope{
		Payload:   base64.StdEncoding.EncodeToString(payload),
		Signature: base64.StdEncoding.EncodeToString(make([]byte, ed25519.SignatureSize)),
	})
	if err != nil {
		t.Fatal(err)
	}
	writeIdentity(root, forged)
	if _, err := trust.checkService(root, service, candidate, true); err == nil {
		t.Fatal("forged publisher signature accepted")
	}
	prior.SourceRevision = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"
	otherRaw, otherKey := signed(t, prior)
	writeIdentity(root, otherRaw)
	otherTrust.publicKey = otherKey
	if _, err := otherTrust.checkService(root, service, candidate, true); err == nil {
		t.Fatal("another correctly signed 0.3.0 build accepted")
	}
	writeIdentity(root, raw)
	otherTrust = trust
	otherTrust.validatePath = func(path string) error {
		if path == service {
			return fmt.Errorf("writable service file")
		}
		return nil
	}
	if _, err := otherTrust.checkService(root, service, candidate, true); err == nil {
		t.Fatal("unprotected service file accepted")
	}
	for _, name := range []string{"runtime/nimi.exe", "resources/app.asar.unpacked/native.node", "extra.dll"} {
		restageFixture(t, root, source, previous)
		if err := os.WriteFile(filepath.Join(root, name), []byte("changed"), 0600); err != nil {
			t.Fatal(err)
		}
		if _, err := trust.checkService(root, service, candidate, true); err == nil {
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
	trust := serviceTrust{key, beta030PayloadSHA256, retentionTestBoundary(root)}
	for _, standalone := range []bool{true, false} {
		if done, err := trust.checkService(root, service, previous, standalone); err != nil || !done {
			t.Fatalf("matching v2 service definition: %v %v", done, err)
		}
		candidate := previous
		candidate.Version, candidate.ReleaseID = "0.4.0", "nimi/v0.4.0"
		if done, err := trust.checkService(root, service, candidate, standalone); err != nil || done {
			t.Fatalf("v2 forward repair: %v %v", done, err)
		}
		candidate.Version, candidate.ReleaseID = "0.2.0", "nimi/v0.2.0"
		if _, err := trust.checkService(root, service, candidate, standalone); err == nil {
			t.Fatal("v2 downgrade accepted")
		}
	}
}
