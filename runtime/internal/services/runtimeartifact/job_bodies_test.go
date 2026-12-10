package runtimeartifact

import (
	"bytes"
	"context"
	"encoding/binary"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"testing"
	"time"
)

func TestDiskJobBodyCandidatesKeepCompleteResultsAcrossReopen(t *testing.T) {
	root := t.TempDir()
	store, err := NewDiskStore(root)
	if err != nil {
		t.Fatal(err)
	}
	owner := &ArtifactOwner{SubjectUserID: "account", RegisteredAppSubject: "subject", AppID: "app"}
	slots := []JobBodySlot{{ArtifactID: "first", MaxBytes: 1 << 20}, {ArtifactID: "second", MaxBytes: 1 << 20}}
	if err := store.PrepareJobBodies("job", owner, slots); err != nil {
		t.Fatal(err)
	}
	for _, slot := range slots {
		file, err := os.Open(filepath.Join(store.payloadsDir, diskArtifactKey(slot.ArtifactID)+".bin"))
		if err != nil {
			t.Fatal(err)
		}
		info, err := file.Stat()
		_ = file.Close()
		if err != nil || info.Size() != 0 {
			t.Fatalf("unfilled candidate preallocated future bytes: %s %v", slot.ArtifactID, err)
		}
		if _, visible := store.Stat(slot.ArtifactID); visible {
			t.Fatal("unfilled candidate was public")
		}
	}
	record := ArtifactRecord{ProducerJobID: "job", Owner: owner, MimeType: "application/octet-stream"}
	if err := store.StageJobBody(context.Background(), "first", record, io.NopCloser(bytes.NewBufferString("complete first body"))); err != nil {
		t.Fatal(err)
	}
	first, complete := store.JobBodyStat("job", "first")
	if !complete {
		t.Fatal("complete body not retained")
	}
	if _, visible := store.Open(context.Background(), "first"); visible {
		t.Fatal("one complete candidate escaped before full result")
	}
	failed := errors.New("second body interrupted")
	if err := store.StageJobBody(context.Background(), "second", record, io.NopCloser(&failAfterBody{bytes.NewBufferString("partial"), failed})); !errors.Is(err, failed) {
		t.Fatalf("partial body: %v", err)
	}
	store, err = NewDiskStore(root)
	if err != nil {
		t.Fatal(err)
	}
	if err := store.PrepareJobBodies("job", owner, slots); err != nil {
		t.Fatal(err)
	}
	reused, complete := store.JobBodyStat("job", "first")
	if !complete || reused.ContentSHA256 != first.ContentSHA256 {
		t.Fatal("restart lost complete candidate")
	}
	if _, complete := store.JobBodyStat("job", "second"); complete {
		t.Fatal("partial body masqueraded as complete")
	}
	if err := store.StageJobBody(context.Background(), "second", record, io.NopCloser(bytes.NewBufferString("complete second body"))); err != nil {
		t.Fatal(err)
	}
	reject := errors.New("Job commit failed")
	if err := store.PublishJobBodies("job", []string{"first", "second"}, func() error { return reject }); !errors.Is(err, reject) {
		t.Fatalf("failed Job commit: %v", err)
	}
	if _, visible := store.Stat("first"); visible {
		t.Fatal("failed Job commit published a body")
	}
	if err := store.PublishJobBodies("job", []string{"first", "second"}, func() error { return nil }); err != nil {
		t.Fatal(err)
	}
	store, err = NewDiskStore(root)
	if err != nil {
		t.Fatal(err)
	}
	for _, id := range []string{"first", "second"} {
		source, ok := store.Open(context.Background(), id)
		if !ok {
			t.Fatalf("committed body missing after reopen: %s", id)
		}
		data, err := io.ReadAll(source.Body)
		_ = source.Body.Close()
		if err != nil || string(data) != "complete "+id+" body" {
			t.Fatalf("committed bytes=%q err=%v", data, err)
		}
	}
	if err := store.DeleteJobBody("another-job", "first"); err == nil {
		t.Fatal("foreign cleanup removed published body")
	}
}

type failAfterBody struct {
	*bytes.Buffer
	cause error
}

func (r *failAfterBody) Read(p []byte) (int, error) {
	n, err := r.Buffer.Read(p)
	if err == io.EOF {
		return n, r.cause
	}
	return n, err
}

func TestJobBodyLimitsApplyToActiveImportsNotFutureSlots(t *testing.T) {
	store := NewMemoryStore()
	owner := &ArtifactOwner{SubjectUserID: "account", RegisteredAppSubject: "subject", AppID: "app"}
	var slots []JobBodySlot
	for i := 0; i < 16; i++ {
		slots = append(slots, JobBodySlot{ArtifactID: string(rune('a' + i)), MaxBytes: MaxCustodyBytes})
	}
	if err := store.PrepareJobBodies("job", owner, slots); err != nil {
		t.Fatal(err)
	}
	if err := store.PrepareJobBodies("other", owner, []JobBodySlot{{ArtifactID: "extra", MaxBytes: 1}}); err != nil {
		t.Fatalf("future slots consumed whole-body promises: %v", err)
	}
	var writers []*io.PipeWriter
	done := make(chan error, len(slots))
	defer func() {
		for _, w := range writers {
			_ = w.CloseWithError(context.Canceled)
		}
	}()
	for _, slot := range slots {
		reader, writer := io.Pipe()
		writers = append(writers, writer)
		go func(id string) {
			done <- store.StageJobBody(context.Background(), id, ArtifactRecord{ProducerJobID: "job", Owner: owner, MimeType: "application/octet-stream"}, reader)
		}(slot.ArtifactID)
		deadline := time.Now().Add(3 * time.Second)
		for {
			store.mu.RLock()
			active := store.activeJobBodies[slot.ArtifactID]
			store.mu.RUnlock()
			if active {
				break
			}
			if time.Now().After(deadline) {
				t.Fatal("current import did not start")
			}
			time.Sleep(time.Millisecond)
		}
	}
	record := ArtifactRecord{ProducerJobID: "other", Owner: owner, MimeType: "application/octet-stream"}
	if err := store.StageJobBody(context.Background(), "extra", record, io.NopCloser(bytes.NewBufferString("x"))); !errors.Is(err, ErrJobBodyCapacity) {
		t.Fatalf("active imports did not bound current work: %v", err)
	}
	for _, w := range writers {
		_ = w.CloseWithError(context.Canceled)
	}
	for range slots {
		if err := <-done; !errors.Is(err, context.Canceled) {
			t.Fatalf("interrupted import: %v", err)
		}
	}
	if err := store.StageJobBody(context.Background(), "extra", record, io.NopCloser(bytes.NewBufferString("x"))); err != nil {
		t.Fatalf("finished imports retained future byte promises: %v", err)
	}
}

func TestJobBodyCandidateDoesNotDeleteCollidingPayload(t *testing.T) {
	store, err := NewDiskStore(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(store.payloadsDir, diskArtifactKey("collision")+".bin")
	if err := os.WriteFile(path, []byte("preexisting payload"), 0600); err != nil {
		t.Fatal(err)
	}
	owner := &ArtifactOwner{SubjectUserID: "account", AppID: "app"}
	if err := store.PrepareJobBodies("job", owner, []JobBodySlot{{ArtifactID: "collision", MaxBytes: 1024}}); err == nil {
		t.Fatal("payload collision admitted")
	}
	if data, err := os.ReadFile(path); err != nil || string(data) != "preexisting payload" {
		t.Fatalf("collision cleanup destroyed existing work: %q %v", data, err)
	}
}

func TestPrivateMusicBodyRetainsCanonicalFactsAndCannotExpireBeforePublication(t *testing.T) {
	store, err := NewDiskStore(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	owner := &ArtifactOwner{SubjectUserID: "account", AppID: "app"}
	if err := store.PrepareJobBodies("job", owner, []JobBodySlot{{ArtifactID: "mix", MaxBytes: 1 << 20}}); err != nil {
		t.Fatal(err)
	}
	wav := make([]byte, 76)
	copy(wav, "RIFF")
	binary.LittleEndian.PutUint32(wav[4:], 68)
	copy(wav[8:], "WAVEfmt ")
	binary.LittleEndian.PutUint32(wav[16:], 16)
	binary.LittleEndian.PutUint16(wav[20:], 3)
	binary.LittleEndian.PutUint16(wav[22:], 1)
	binary.LittleEndian.PutUint32(wav[24:], 16000)
	binary.LittleEndian.PutUint32(wav[28:], 64000)
	binary.LittleEndian.PutUint16(wav[32:], 4)
	binary.LittleEndian.PutUint16(wav[34:], 32)
	copy(wav[36:], "data")
	binary.LittleEndian.PutUint32(wav[40:], 32)
	until := time.Now().Add(-time.Hour)
	if err := store.StageJobBody(context.Background(), "mix", ArtifactRecord{ProducerJobID: "job", Owner: owner, MimeType: "audio/wav", CanonicalAudio: &CanonicalAudioInfo{SampleRateHz: 16000, Channels: 1, FrameCount: 8, DataOffset: 44}, MusicRecoveryUntil: until}, io.NopCloser(bytes.NewReader(wav))); err != nil {
		t.Fatal(err)
	}
	records, _, err := store.MusicRecoverySnapshot(time.Now())
	if err != nil || len(records) != 1 {
		t.Fatalf("private candidate expired: %v %v", records, err)
	}
	record, complete := store.JobBodyStat("job", "mix")
	if !complete || record.CanonicalAudio == nil || record.CanonicalAudio.FrameCount != 8 || !record.MusicRecoveryUntil.Equal(until) {
		t.Fatal("staging lost canonical facts or retention ownership")
	}
	if err := store.PublishJobBodies("job", []string{"mix"}, func() error { return nil }); err != nil {
		t.Fatal(err)
	}
	_, release, err := store.BorrowJobBodyFile(context.Background(), "job", "mix")
	if err != nil {
		t.Fatal(err)
	}
	records, _, err = store.MusicRecoverySnapshot(time.Now())
	if err != nil || len(records) != 1 {
		t.Fatal("expiry deleted active file borrow")
	}
	release()
	records, _, err = store.MusicRecoverySnapshot(time.Now())
	if err != nil || len(records) != 0 {
		t.Fatalf("released expired body remained: %v %v", records, err)
	}
}

func TestJobBodyBorrowReleaseCannotReleaseLaterBorrow(t *testing.T) {
	store, err := NewDiskStore(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	owner := &ArtifactOwner{SubjectUserID: "account", AppID: "app"}
	if err := store.PrepareJobBodies("job", owner, []JobBodySlot{{ArtifactID: "body", MaxBytes: 4096}}); err != nil {
		t.Fatal(err)
	}
	if err := store.StageJobBody(context.Background(), "body", ArtifactRecord{ProducerJobID: "job", Owner: owner, MimeType: "application/octet-stream"}, io.NopCloser(bytes.NewBufferString("body"))); err != nil {
		t.Fatal(err)
	}
	_, first, err := store.BorrowJobBodyFile(context.Background(), "job", "body")
	if err != nil {
		t.Fatal(err)
	}
	first()
	_, second, err := store.BorrowJobBodyFile(context.Background(), "job", "body")
	if err != nil {
		t.Fatal(err)
	}
	defer second()
	first()
	if err := store.DeleteJobBody("job", "body"); !errors.Is(err, ErrJobBodyInUse) {
		t.Fatalf("old release removed new pin: %v", err)
	}
}

func TestDiskJobBodyReaderAllowsOtherBodiesAndAppPublication(t *testing.T) {
	store, err := NewDiskStore(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	ownerA := &ArtifactOwner{SubjectUserID: "account", RegisteredAppSubject: "subject-a", AppID: "app-a"}
	ownerB := &ArtifactOwner{SubjectUserID: "account", RegisteredAppSubject: "subject-b", AppID: "app-b"}
	stage := func(job string, owner *ArtifactOwner, ids ...string) {
		t.Helper()
		slots := make([]JobBodySlot, 0, len(ids))
		for _, id := range ids {
			slots = append(slots, JobBodySlot{ArtifactID: id, MaxBytes: 1024})
		}
		if err := store.PrepareJobBodies(job, owner, slots); err != nil {
			t.Fatal(err)
		}
		for _, id := range ids {
			if err := store.StageJobBody(t.Context(), id, ArtifactRecord{ProducerJobID: job, Owner: owner}, io.NopCloser(bytes.NewBufferString(id))); err != nil {
				t.Fatal(err)
			}
		}
	}
	stage("job-a", ownerA, "first", "second")
	stage("job-b", ownerB, "independent")
	first, ok := store.OpenJobBody(t.Context(), "job-a", "first")
	if !ok {
		t.Fatal("first result did not open")
	}
	defer func() { _ = first.Body.Close() }()

	committing, finishCommit := make(chan struct{}), make(chan struct{})
	defer func() {
		select {
		case <-finishCommit:
		default:
			close(finishCommit)
		}
	}()
	published := make(chan error, 1)
	go func() {
		published <- store.PublishJobBodies("job-b", []string{"independent"}, func() error {
			close(committing)
			<-finishCommit
			return nil
		})
	}()
	select {
	case <-committing:
	case <-time.After(time.Second):
		t.Fatal("App B could not enter its commit while A held the first result")
	}
	opened := make(chan bool, 1)
	go func() {
		second, ok := store.OpenJobBody(t.Context(), "job-a", "second")
		if ok {
			_ = second.Body.Close()
		}
		opened <- ok
	}()
	close(finishCommit)
	select {
	case err := <-published:
		if err != nil {
			t.Fatal(err)
		}
	case <-time.After(time.Second):
		t.Fatal("App B could not complete its commit")
	}
	select {
	case ok := <-opened:
		if !ok {
			t.Fatal("second result did not open")
		}
	case <-time.After(time.Second):
		t.Fatal("the second result waited for the first to close")
	}
	record, ok := store.Get("independent")
	if !ok || !artifactOwnersEqual(record.Owner, ownerB) || string(record.Bytes) != "independent" {
		t.Fatalf("App B's independent result was unavailable: %+v", record)
	}

	// Each close belongs to one handle, even across reuse of the same ID.
	other, ok := store.OpenJobBody(t.Context(), "job-a", "first")
	if !ok {
		t.Fatal("second reader of the first result did not open")
	}
	defer func() { _ = other.Body.Close() }()
	_ = first.Body.Close()
	_ = first.Body.Close()
	if err := store.DeleteJobBody("job-a", "first"); !errors.Is(err, ErrJobBodyInUse) {
		t.Fatalf("deletion while another reader holds the payload: %v", err)
	}
	_ = other.Body.Close()
	if err := store.DeleteJobBody("job-a", "first"); err != nil {
		t.Fatal(err)
	}
	stage("job-a", ownerA, "first")
	newReader, ok := store.OpenJobBody(t.Context(), "job-a", "first")
	if !ok {
		t.Fatal("new payload did not open")
	}
	defer func() { _ = newReader.Body.Close() }()
	_ = other.Body.Close()
	if err := store.DeleteJobBody("job-a", "first"); !errors.Is(err, ErrJobBodyInUse) {
		t.Fatalf("old close released a reader of the replacement: %v", err)
	}
}

func TestValidateJobBodySlotsAllows64Rejects65(t *testing.T) {
	owner := &ArtifactOwner{SubjectUserID: "account", RegisteredAppSubject: "subject", AppID: "app"}
	makeSlots := func(prefix string, n int) []JobBodySlot {
		slots := make([]JobBodySlot, n)
		for i := range slots {
			slots[i] = JobBodySlot{ArtifactID: fmt.Sprintf("%s-%02d", prefix, i), MaxBytes: 1024}
		}
		return slots
	}

	diskStore, err := NewDiskStore(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	slots64 := makeSlots("disk-in", 64)
	if err := diskStore.PrepareJobBodies("job-64", owner, slots64); err != nil {
		t.Fatalf("DiskStore rejected 64 slots: %v", err)
	}
	if err := diskStore.PrepareJobBodies("job-65", owner, makeSlots("disk-over", 65)); !errors.Is(err, ErrInvalidArtifactRecord) {
		t.Fatalf("DiskStore admitted 65 slots: err=%v", err)
	}
	for _, slot := range slots64 {
		if err := diskStore.StageJobBody(context.Background(), slot.ArtifactID, ArtifactRecord{ProducerJobID: "job-64", Owner: owner, MimeType: "image/png"}, io.NopCloser(bytes.NewBufferString(slot.ArtifactID))); err != nil {
			t.Fatalf("stage %s: %v", slot.ArtifactID, err)
		}
	}
	for _, slot := range slots64 {
		if err := diskStore.DeleteJobBody("job-64", slot.ArtifactID); err != nil {
			t.Fatalf("delete %s: %v", slot.ArtifactID, err)
		}
	}

	memStore := NewMemoryStore()
	if err := memStore.PrepareJobBodies("mem-64", owner, makeSlots("mem-in", 64)); err != nil {
		t.Fatalf("MemoryStore rejected 64 slots: %v", err)
	}
	if err := memStore.PrepareJobBodies("mem-65", owner, makeSlots("mem-over", 65)); !errors.Is(err, ErrInvalidArtifactRecord) {
		t.Fatalf("MemoryStore admitted 65 slots: err=%v", err)
	}
}

func TestBorrowJobBodyFileReadOnlyNoHardlinksAndIndependentOfSourceDeletion(t *testing.T) {
	store, err := NewDiskStore(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	stagingRoot := t.TempDir()
	store.SetJobStagingRoots([]string{stagingRoot})
	owner := &ArtifactOwner{SubjectUserID: "account", RegisteredAppSubject: "subject", AppID: "app"}
	pngBytes := []byte{0x89, 'P', 'N', 'G', '\r', '\n', 0x1a, '\n', 0, 0, 0, 13, 'I', 'H', 'D', 'R'}

	// Store caller's source artifact first.
	if err := store.Put("source-art-1", ArtifactRecord{
		MimeType: "image/png",
		Owner:    owner,
		Bytes:    pngBytes,
	}); err != nil {
		t.Fatal(err)
	}

	// Stage private job input body from the source artifact.
	if err := store.PrepareJobBodies("job-img", owner, []JobBodySlot{{ArtifactID: "job-img-in-0", MaxBytes: int64(len(pngBytes))}}); err != nil {
		t.Fatal(err)
	}
	src, ok := store.Open(context.Background(), "source-art-1")
	if !ok {
		t.Fatal("source artifact unavailable")
	}
	if err := store.StageJobBody(context.Background(), "job-img-in-0", ArtifactRecord{
		ProducerJobID: "job-img",
		Owner:         owner,
		MimeType:      "image/png",
	}, src.Body); err != nil {
		t.Fatal(err)
	}

	// Delete the caller's source artifact after staging.
	if err := store.Delete("source-art-1"); err != nil {
		t.Fatalf("failed to delete source artifact: %v", err)
	}
	if _, visible := store.Stat("source-art-1"); visible {
		t.Fatal("deleted source artifact remained visible")
	}
	if _, visible := store.Stat("job-img-in-0"); visible {
		t.Fatal("private input body leaked to public Stat")
	}

	// WAV-dedicated LinkJobBodyFile contract rejects non-WAV bodies.
	linkDir := filepath.Join(stagingRoot, "sub")
	if err := os.MkdirAll(linkDir, 0o700); err != nil {
		t.Fatal(err)
	}
	if err := store.LinkJobBodyFile(context.Background(), "job-img", "job-img-in-0", filepath.Join(linkDir, "source.wav")); !errors.Is(err, ErrInvalidArtifactRecord) {
		t.Fatalf("LinkJobBodyFile accepted non-WAV body: %v", err)
	}

	// OpenJobBody succeeds after source deletion.
	opened, ok := store.OpenJobBody(context.Background(), "job-img", "job-img-in-0")
	if !ok {
		t.Fatal("OpenJobBody failed after source artifact deletion")
	}
	openData, err := io.ReadAll(opened.Body)
	_ = opened.Body.Close()
	if err != nil || !bytes.Equal(openData, pngBytes) {
		t.Fatalf("OpenJobBody bytes=%x err=%v", openData, err)
	}

	// BorrowJobBodyFile rejects nil context or wrong jobID.
	if _, _, err := store.BorrowJobBodyFile(nil, "job-img", "job-img-in-0"); !errors.Is(err, ErrInvalidArtifactRecord) {
		t.Fatalf("BorrowJobBodyFile accepted nil ctx: %v", err)
	}
	if _, _, err := store.BorrowJobBodyFile(context.Background(), "other-job", "job-img-in-0"); !errors.Is(err, ErrInvalidArtifactRecord) {
		t.Fatalf("BorrowJobBodyFile accepted foreign jobID: %v", err)
	}

	// BorrowJobBodyFile returns verified immutable payload path without creating hardlinks.
	borrowedPath, release, err := store.BorrowJobBodyFile(context.Background(), "job-img", "job-img-in-0")
	if err != nil {
		t.Fatalf("BorrowJobBodyFile failed after source deletion: %v", err)
	}
	wantPath := filepath.Join(store.payloadsDir, diskArtifactKey("job-img-in-0")+".bin")
	if borrowedPath != wantPath {
		t.Fatalf("borrowed path = %q, want direct payload path %q", borrowedPath, wantPath)
	}
	borrowedBytes, err := os.ReadFile(borrowedPath)
	if err != nil || !bytes.Equal(borrowedBytes, pngBytes) {
		t.Fatalf("borrowed bytes=%x err=%v", borrowedBytes, err)
	}
	store.mu.RLock()
	diskRec, exists := store.readDiskRecordLocked("job-img-in-0")
	store.mu.RUnlock()
	if !exists || diskRec.JobCandidate == nil || len(diskRec.JobCandidate.StagingLinks) != 0 {
		t.Fatalf("BorrowJobBodyFile unexpectedly created staging links: %+v", diskRec.JobCandidate)
	}
	if entries, err := os.ReadDir(linkDir); err != nil || len(entries) != 0 {
		t.Fatalf("BorrowJobBodyFile created extra files in staging dir: %v %v", entries, err)
	}

	// Deletion is blocked while borrowed, then succeeds cleanly after release.
	if err := store.DeleteJobBody("job-img", "job-img-in-0"); !errors.Is(err, ErrJobBodyInUse) {
		t.Fatalf("DeleteJobBody succeeded while borrowed: %v", err)
	}
	release()
	if err := store.DeleteJobBody("job-img", "job-img-in-0"); err != nil {
		t.Fatalf("DeleteJobBody after release: %v", err)
	}
}

func TestDamagedArtifactDoesNotBlockIndependentBodyImportOrMusicRecovery(t *testing.T) {
	root := t.TempDir()
	store, err := NewDiskStore(root)
	if err != nil {
		t.Fatal(err)
	}
	owner := &ArtifactOwner{AppID: "app", SubjectUserID: "user"}
	if err := store.Put("broken", ArtifactRecord{Owner: owner, Bytes: []byte("damage"), MimeType: "audio/wav"}); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(store.recordsDir, diskArtifactKey("broken")+".json"), []byte("{"), 0600); err != nil {
		t.Fatal(err)
	}
	store, err = NewDiskStore(root)
	if err != nil {
		t.Fatal(err)
	}
	if _, ok := store.Get("broken"); ok {
		t.Fatal("malformed artifact became readable")
	}
	if err := store.PrepareJobBodies("job", owner, []JobBodySlot{{ArtifactID: "new", MaxBytes: 64}}); err != nil {
		t.Fatal(err)
	}
	until := time.Now().Add(time.Hour)
	record := ArtifactRecord{Owner: owner, ProducerJobID: "job", MimeType: "audio/wav", MusicRecoveryUntil: until}
	if err := store.StageJobBody(t.Context(), "new", record, io.NopCloser(bytes.NewReader([]byte("new body")))); err != nil {
		t.Fatal(err)
	}
	items, _, err := store.MusicRecoverySnapshot(time.Now())
	if err != nil || len(items) != 1 || items["new"].SizeBytes != 8 {
		t.Fatalf("independent recovery = %v, err=%v", items, err)
	}
}

func TestInvalidArtifactIsIsolatedWithoutConsultingOwnersOfPublishedArtifacts(t *testing.T) {
	store, err := NewDiskStore(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	owner := &ArtifactOwner{SubjectUserID: "account", RegisteredAppSubject: "subject", AppID: "app"}
	if err := store.PrepareJobBodies("done", owner, []JobBodySlot{{ArtifactID: "published", MaxBytes: 32}}); err != nil {
		t.Fatal(err)
	}
	record := ArtifactRecord{ProducerJobID: "done", Owner: owner, MimeType: "application/octet-stream"}
	if err := store.StageJobBody(t.Context(), "published", record, io.NopCloser(bytes.NewReader([]byte("done")))); err != nil {
		t.Fatal(err)
	}
	if err := store.PublishJobBodies("done", []string{"published"}, func() error { return nil }); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(store.recordsDir, "damaged.json"), []byte("{"), 0600); err != nil {
		t.Fatal(err)
	}
	if err := store.ReconcileJobBodyPublications(func(string, string) bool { return false }, func(string) bool { t.Fatal("queried a published owner"); return false }); err != nil {
		t.Fatal(err)
	}
	if _, ok := store.Stat("published"); !ok {
		t.Fatal("lost healthy published artifact")
	}
}
