package ai

import (
	"context"
	"encoding/base64"
	"encoding/binary"
	"os"
	"testing"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/services/runtimeartifact"
	"github.com/nimiplatform/nimi/runtime/internal/textbehavior"
)

func mediaBudgetTestWAV() []byte {
	body := make([]byte, 76)
	copy(body, "RIFF")
	binary.LittleEndian.PutUint32(body[4:], 68)
	copy(body[8:], "WAVEfmt ")
	binary.LittleEndian.PutUint32(body[16:], 16)
	binary.LittleEndian.PutUint16(body[20:], 1)
	binary.LittleEndian.PutUint16(body[22:], 1)
	binary.LittleEndian.PutUint32(body[24:], 16000)
	binary.LittleEndian.PutUint32(body[28:], 32000)
	binary.LittleEndian.PutUint16(body[32:], 2)
	binary.LittleEndian.PutUint16(body[34:], 16)
	copy(body[36:], "data")
	binary.LittleEndian.PutUint32(body[40:], 32)
	return body
}

type trackedBudgetArtifactStore struct {
	runtimeartifact.Store
	opened []string
}

func (s *trackedBudgetArtifactStore) Open(ctx context.Context, id string) (*runtimeartifact.ArtifactSource, bool) {
	s.opened = append(s.opened, id)
	return s.Store.Open(ctx, id)
}

func (s *trackedBudgetArtifactStore) OpenChecked(ctx context.Context, id string, check func(runtimeartifact.ArtifactRecord) error) (*runtimeartifact.ArtifactSource, error) {
	src, err := s.Store.OpenChecked(ctx, id, check)
	if err == nil && src != nil {
		s.opened = append(s.opened, id)
	}
	return src, err
}

func TestOwnedMediaBudgetStopsBeforeNextBodyOpenAndCleansMaterializedFiles(t *testing.T) {
	dir := t.TempDir()
	t.Setenv("TMP", dir)
	t.Setenv("TEMP", dir)
	t.Setenv("TMPDIR", dir)
	svc := newTestService(nil)
	store := &trackedBudgetArtifactStore{Store: runtimeartifact.NewMemoryStore()}
	svc.runtimeArtifacts = store
	owner := &runtimeartifact.ArtifactOwner{AppID: "nimi.lab", SubjectUserID: "account-1", RegisteredAppSubject: "principal-1"}
	for _, id := range []string{"first", "second", "third"} {
		if err := store.Put(id, runtimeartifact.ArtifactRecord{Bytes: mediaBudgetTestWAV(), MimeType: "audio/wav", Owner: owner}); err != nil {
			t.Fatal(err)
		}
	}
	budget, err := textbehavior.NewOwnedMediaInputBudget(200, 96)
	if err != nil {
		t.Fatal(err)
	}
	ctx := textbehavior.WithOwnedMediaInputBudget(localAppArtifactContextForOwner("nimi.lab", "principal-1"), budget)
	parts := []*runtimev1.ChatContentPart{}
	for _, id := range []string{"first", "second", "third"} {
		parts = append(parts, artifactRefPart(&runtimev1.ChatContentArtifactRef{ArtifactId: id, MimeType: "audio/wav"}))
	}
	_, err = svc.resolveSelectedLocalTextGenerateScenario(ctx, &runtimev1.ScenarioRequestHead{AppId: "nimi.lab", SubjectUserId: "account-1"}, &runtimev1.TextGenerateScenarioSpec{Input: []*runtimev1.ChatMessage{{Role: "user", Parts: parts}}})
	if err == nil || len(store.opened) != 1 || store.opened[0] != "first" {
		t.Fatalf("budget did not stop body materialization: opened=%v err=%v", store.opened, err)
	}
	files, readErr := os.ReadDir(dir)
	if readErr != nil || len(files) != 0 {
		t.Fatalf("temporary input survived failed budget: %v %v", files, readErr)
	}
}

func TestOwnedMediaBudgetBase64Boundary(t *testing.T) {
	for _, size := range []int64{1, 2, 3, 4, 76} {
		encoded := int64(base64.StdEncoding.EncodedLen(int(size)))
		b, err := textbehavior.NewOwnedMediaInputBudget(encoded, 0)
		if err != nil || b.Reserve(size) != nil {
			t.Fatalf("exact encoding boundary rejected size=%d", size)
		}
		if b.Reserve(1) == nil {
			t.Fatal("exhausted budget kept accepting inputs")
		}
	}
}
