package agentsession

import (
	"bytes"
	"context"
	"errors"
	"io"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
	"github.com/nimiplatform/nimi/runtime/internal/localappop"
	accountservice "github.com/nimiplatform/nimi/runtime/internal/services/account"
	"github.com/nimiplatform/nimi/runtime/internal/services/runtimeartifact"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"
	"google.golang.org/protobuf/proto"
)

func uploadTestWorkFile(t *testing.T, svc *Service) string {
	t.Helper()
	caller, _ := accountservice.AuthorizedLocalAppDecisionFromContext(personalWeb(localappop.OperationAgentSessionAttachmentUpload))
	caller.ExpiresAt = svc.now().Add(time.Hour)
	ctx := runtimeartifact.WithAppUploadCommit(accountservice.ContextWithAuthorizedLocalAppDecision(t.Context(), caller),
		func(_ context.Context, commit func() error) error { return commit() })
	result, err := svc.UploadWorkAttachment(ctx, &runtimev1.UploadWorkAttachmentRequest{
		DisplayName: "plan.txt", MimeType: "text/plain", Content: []byte("PC trip"),
	})
	if err != nil {
		t.Fatal(err)
	}
	return result.Attachment.ArtifactId
}

func TestWorkAttachmentAccountDeletionRemovesOnlyItsStaging(t *testing.T) {
	svc := newPersonalWorkService(t)
	svc.workArtifacts = runtimeartifact.NewMemoryStore()
	bound := uploadTestWorkFile(t, svc)
	req := personalWorkInput("web", "queued", "read the plan")
	req.WorkArtifactIds = []string{bound}
	submitPersonalWork(t, svc, req)
	pending, other := uploadTestWorkFile(t, svc), uploadTestWorkFile(t, svc)
	if _, err := svc.store.writeDB.Exec("UPDATE runtime_work_attachment SET account_id='other' WHERE artifact_id=?", other); err != nil {
		t.Fatal(err)
	}
	if err := svc.PurgeAccountWorkUploads(t.Context(), "acct-1"); err != nil {
		t.Fatal(err)
	}
	for id, keep := range map[string]bool{bound: true, pending: false, other: true} {
		var exists bool
		if err := svc.store.readDB.QueryRow("SELECT EXISTS(SELECT 1 FROM runtime_work_attachment WHERE artifact_id=?)", id).Scan(&exists); err != nil {
			t.Fatal(err)
		}
		if _, ok := svc.workArtifacts.Stat(id); ok != keep || exists != keep {
			t.Errorf("unexpected account cleanup for %s: body=%v row=%v", id, ok, exists)
		}
	}
}

func TestWorkAttachmentCleanupKeepsReservationOnUnreadableRecord(t *testing.T) {
	svc := newPersonalWorkService(t)
	root := t.TempDir()
	store, err := runtimeartifact.NewDiskStore(root)
	if err != nil {
		t.Fatal(err)
	}
	svc.workArtifacts = store
	id := uploadTestWorkFile(t, svc)
	files, err := filepath.Glob(filepath.Join(root, "records", "*.json"))
	if err != nil || len(files) != 1 {
		t.Fatalf("expected one record: %v %v", files, err)
	}
	record, err := os.ReadFile(files[0])
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(files[0], []byte("{"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := svc.PurgeAccountWorkUploads(t.Context(), "acct-1"); !errors.Is(err, runtimeartifact.ErrInvalidArtifactRecord) {
		t.Fatalf("cleanup lost the storage failure: %v", err)
	}
	if err := os.WriteFile(files[0], record, 0o600); err != nil {
		t.Fatal(err)
	}
	if err := svc.PurgeAccountWorkUploads(t.Context(), "acct-1"); err != nil {
		t.Fatal(err)
	}
	if _, present := store.Stat(id); present {
		t.Fatal("retry did not reclaim the upload")
	}
	if err := store.Delete(id); err != nil {
		t.Fatalf("missing record must be idempotent: %v", err)
	}
}

func TestWorkAttachmentSweepAfterRestart(t *testing.T) {
	svc := newPersonalWorkService(t)
	root := t.TempDir()
	disk, err := runtimeartifact.NewDiskStore(root)
	if err != nil {
		t.Fatal(err)
	}
	svc.workArtifacts = disk
	queued := uploadTestWorkFile(t, svc)
	req := personalWorkInput("web", "queued", "read the plan")
	req.WorkArtifactIds = []string{queued}
	task := submitPersonalWork(t, svc, req)
	abandoned := uploadTestWorkFile(t, svc)
	record, ok := disk.Stat(abandoned)
	if !ok {
		t.Fatal("upload missing")
	}

	// Recover the deadline entirely from the existing disk store and SQLite rows.
	reopened, err := runtimeartifact.NewDiskStore(root)
	if err != nil {
		t.Fatal(err)
	}
	now := record.CreatedAt.Add(24*time.Hour - time.Nanosecond)
	maintenance := newStage2Service(t, Options{DBPath: svc.store.path, WorkArtifacts: reopened, Now: func() time.Time { return now }})
	if err := maintenance.runBackgroundSweep(t.Context(), true); err != nil {
		t.Fatal(err)
	}
	if _, ok := reopened.Stat(abandoned); !ok {
		t.Fatal("upload removed before the grace period")
	}
	now = now.Add(time.Nanosecond)
	if err := maintenance.runBackgroundSweep(t.Context(), false); err != nil {
		t.Fatal(err)
	}
	if _, ok := reopened.Stat(abandoned); ok {
		t.Fatal("expired upload retained")
	}
	var count int
	if err := svc.store.readDB.QueryRow("SELECT count(*) FROM runtime_work_attachment WHERE artifact_id=?", abandoned).Scan(&count); err != nil || count != 0 {
		t.Fatalf("expired metadata: %d %v", count, err)
	}
	read, err := svc.ReadWorkAttachment(personalWeb(localappop.OperationAgentSessionAttachmentRead),
		&runtimev1.ReadWorkAttachmentRequest{WorkSessionRef: task.ResolvedWorkSessionRef, ArtifactId: queued})
	if err != nil || string(read.Content) != "PC trip" {
		t.Fatalf("queued task attachment: %v %v", read, err)
	}
}

func TestWorkAttachmentWakesIdleRecoveryLoop(t *testing.T) {
	svc := newPersonalWorkService(t)
	svc.workArtifacts = runtimeartifact.NewMemoryStore()
	svc.now = func() time.Time { return time.Now().Add(24*time.Hour - 200*time.Millisecond) }
	svc.StartRecoveryLoop(t.Context(), 10*time.Second)
	waitForCondition(t, 2*time.Second, "startup sweep", func() bool { return svc.bgSweeps.Load() == 1 })
	id := uploadTestWorkFile(t, svc)
	waitForCondition(t, 2*time.Second, "upload expiry", func() bool {
		_, ok := svc.workArtifacts.Stat(id)
		return !ok
	})
}

func TestWorkAttachmentMissingAfterInterruptedSweep(t *testing.T) {
	svc := newPersonalWorkService(t)
	svc.workArtifacts = runtimeartifact.NewMemoryStore()
	id := uploadTestWorkFile(t, svc)
	// Simulate a process exit before committing the removal of the SQLite row.
	if err := svc.workArtifacts.Delete(id); err != nil {
		t.Fatal(err)
	}
	input := personalWorkInput("web", "interrupted", "read the plan")
	input.WorkArtifactIds = []string{id}
	_, err := svc.RouteAndSubmitInput(personalWeb(localappop.OperationAgentSessionRouteSubmit), input)
	if reason, _ := grpcerr.ExtractReasonCode(err); reason != runtimev1.ReasonCode_ARTIFACT_NOT_FOUND {
		t.Fatalf("missing file accepted or misreported: %v", err)
	}
	if err := svc.sweepWorkUploads(t.Context(), true); err != nil {
		t.Fatal(err)
	}
	var count int
	if err := svc.store.readDB.QueryRow("SELECT count(*) FROM runtime_work_attachment WHERE artifact_id=?", id).Scan(&count); err != nil || count != 0 {
		t.Fatalf("missing file metadata retained: %d %v", count, err)
	}
}

func TestWorkAttachmentConcurrentReplayReturnsReceipt(t *testing.T) {
	svc := newPersonalWorkService(t)
	svc.workArtifacts = runtimeartifact.NewMemoryStore()
	input := personalWorkInput("web", "same", "Read the plan")
	input.WorkArtifactIds = []string{uploadTestWorkFile(t, svc)}
	// Pause after the read-only submission lookup. A matching submission
	// commits before this request reaches the attachment metadata read.
	receivers := svc.pcWorkReceivers
	var first *runtimev1.RouteAndSubmitInputResponse
	svc.pcWorkReceivers = func(ctx context.Context, accountID, subject string) ([]InstalledPCWorkReceiver, error) {
		svc.pcWorkReceivers = receivers
		first = submitPersonalWork(t, svc, input)
		return receivers(ctx, accountID, subject)
	}
	replay := submitPersonalWork(t, svc, input)
	if !replay.Deduplicated || replay.OutboxId != first.OutboxId || len(workDetail(t, svc, first.ResolvedWorkSessionRef).Instructions) != 1 {
		t.Fatalf("duplicate work submission: %v %v", first, replay)
	}
}

func TestWorkAttachmentUnavailablePayloadIsNotQueued(t *testing.T) {
	svc := newPersonalWorkService(t)
	root := t.TempDir()
	store, err := runtimeartifact.NewDiskStore(root)
	if err != nil {
		t.Fatal(err)
	}
	svc.workArtifacts = store
	id := uploadTestWorkFile(t, svc)
	// The disk store removes the body before the metadata on deletion.
	files, err := filepath.Glob(filepath.Join(root, "payloads", "*.bin"))
	if err != nil || len(files) != 1 {
		t.Fatalf("expected one test payload: %v %v", files, err)
	}
	if err := os.Remove(files[0]); err != nil {
		t.Fatal(err)
	}
	req := personalWorkInput("web", "lost-payload", "Use the plan")
	req.WorkArtifactIds = []string{id}
	if _, err := svc.RouteAndSubmitInput(personalWeb(localappop.OperationAgentSessionRouteSubmit), req); status.Code(err) != codes.Unavailable {
		t.Fatalf("missing body accepted or misreported: %v", err)
	}
	if receipt, err := svc.store.LookupSubmission(t.Context(), "acct-1", "web", req.RequestId, ""); err != nil || receipt != nil {
		t.Fatalf("accepted unreadable file: %v %v", receipt, err)
	}
}

func TestWorkAttachmentReadsHonorTaskDeviceAndStorageErrors(t *testing.T) {
	svc := newPersonalWorkService(t)
	svc.workArtifacts = runtimeartifact.NewMemoryStore()
	lease := registerWorkCarrier(t, svc)
	req := personalWorkInput("web", "bound", "Use the plan")
	req.WorkArtifactIds = []string{uploadTestWorkFile(t, svc)}
	task := submitPersonalWork(t, svc, req)
	if _, err := svc.UnregisterBodyCarrier(workCarrier(localappop.OperationAgentBodyPCUnregister), &runtimev1.UnregisterBodyCarrierRequest{
		DeviceId: "pc", CapabilityNamespace: DefaultPCNamespace, LeaseEpoch: lease.LeaseEpoch,
	}); err != nil {
		t.Fatal(err)
	}
	next, err := svc.RegisterBodyCarrier(workCarrier(localappop.OperationAgentBodyPCRegister), &runtimev1.RegisterBodyCarrierRequest{
		DeviceId: "other", InstanceId: "worker", CapabilityNamespace: DefaultPCNamespace,
	})
	if err != nil {
		t.Fatal(err)
	}
	read := &runtimev1.ReadWorkAttachmentRequest{
		WorkSessionRef: task.ResolvedWorkSessionRef, ArtifactId: req.WorkArtifactIds[0],
		DeviceId: "other", CapabilityNamespace: DefaultPCNamespace, LeaseEpoch: next.LeaseEpoch,
	}
	if _, err := svc.ReadWorkAttachment(workCarrier(localappop.OperationAgentBodyPCAttachmentRead), read); status.Code(err) != codes.PermissionDenied {
		t.Errorf("other device read task attachment: %v", err)
	}
	if err := svc.store.readDB.Close(); err != nil {
		t.Fatal(err)
	}
	_, err = svc.ReadWorkAttachment(personalWeb(localappop.OperationAgentSessionAttachmentRead), read)
	if reason, _ := grpcerr.ExtractReasonCode(err); reason != runtimev1.ReasonCode_APP_STORAGE_UNAVAILABLE {
		t.Errorf("storage error reported as missing attachment: %v", err)
	}
}

func TestWorkAttachmentSweepRacingSubmission(t *testing.T) {
	for _, first := range []string{"submit", "sweep"} {
		t.Run(first+" first", func(t *testing.T) {
			svc := newPersonalWorkService(t)
			svc.workArtifacts = runtimeartifact.NewMemoryStore()
			id := uploadTestWorkFile(t, svc)
			input := personalWorkInput("web", "race", "read the plan")
			input.WorkArtifactIds = []string{id}
			maintenance := newStage2Service(t, Options{
				DBPath: svc.store.path, WorkArtifacts: svc.workArtifacts,
				Now: func() time.Time { return time.Now().Add(25 * time.Hour) },
			})
			// Reserve just one pool's writer. Its reader can still select the
			// candidate, then the other service commits before the recheck.
			blocked := svc.store.writeDB
			if first == "submit" {
				blocked = maintenance.store.writeDB
			}
			conn, err := blocked.Conn(t.Context())
			if err != nil {
				t.Fatal(err)
			}
			defer func() { _ = conn.Close() }()
			waits := blocked.Stats().WaitCount
			submit := func() (*runtimev1.RouteAndSubmitInputResponse, error) {
				return svc.RouteAndSubmitInput(personalWeb(localappop.OperationAgentSessionRouteSubmit), input)
			}
			sweep := func() error { return maintenance.runBackgroundSweep(t.Context(), true) }
			done := make(chan error, 1)
			if first == "submit" {
				go func() { done <- sweep() }()
			} else {
				go func() { _, err := submit(); done <- err }()
			}
			waitForCondition(t, 2*time.Second, "second writer waiting", func() bool { return blocked.Stats().WaitCount > waits })
			if first == "submit" {
				task, err := submit()
				if err != nil {
					t.Fatal(err)
				}
				if err := conn.Close(); err != nil {
					t.Fatal(err)
				}
				if err := <-done; err != nil {
					t.Fatal(err)
				}
				read, err := svc.ReadWorkAttachment(personalWeb(localappop.OperationAgentSessionAttachmentRead),
					&runtimev1.ReadWorkAttachmentRequest{WorkSessionRef: task.ResolvedWorkSessionRef, ArtifactId: id})
				if err != nil || string(read.Content) != "PC trip" {
					t.Fatalf("adopted file lost: %v %v", read, err)
				}
			} else {
				if err := sweep(); err != nil {
					t.Fatal(err)
				}
				if err := conn.Close(); err != nil {
					t.Fatal(err)
				}
				err := <-done
				if reason, _ := grpcerr.ExtractReasonCode(err); reason != runtimev1.ReasonCode_ARTIFACT_NOT_FOUND {
					t.Fatalf("stale upload accepted or misreported: %v", err)
				}
				var count int
				if err := svc.store.readDB.QueryRow("SELECT count(*) FROM runtime_body_outbox").Scan(&count); err != nil || count != 0 {
					t.Fatalf("failed submission queued: %d %v", count, err)
				}
			}
		})
	}
}

func TestWorkAttachmentFollowsTaskAndBoundReceiver(t *testing.T) {
	svc := newPersonalWorkService(t)
	root := t.TempDir()
	store, err := runtimeartifact.NewDiskStore(root)
	if err != nil {
		t.Fatal(err)
	}
	svc.workArtifacts = store
	published := false
	upload := runtimeartifact.WithAppUploadCommit(personalWeb(localappop.OperationAgentSessionAttachmentUpload),
		func(_ context.Context, commit func() error) error { published = true; return commit() })
	file := &runtimev1.UploadWorkAttachmentRequest{DisplayName: "plan.txt", MimeType: "text/plain", Content: []byte("PC trip")}
	result, err := svc.UploadWorkAttachment(upload, file)
	if err != nil || !published {
		t.Fatalf("upload: %v %v", result, err)
	}
	id := result.Attachment.ArtifactId
	if record, ok := store.Stat(id); !ok || record.Owner != nil {
		t.Fatal("task file received a generic read grant")
	}
	wrong := personalWorkInput("desktop", "wrong", "wrong uploader")
	wrong.WorkArtifactIds = []string{id}
	if _, err := svc.RouteAndSubmitInput(personalDesktop(localappop.OperationAgentSessionRouteSubmit), wrong); status.Code(err) != codes.NotFound {
		t.Fatalf("other publisher adopted upload: %v", err)
	}
	input := personalWorkInput("web", "work", "read the plan")
	input.WorkArtifactIds = []string{id}
	first := submitPersonalWork(t, svc, input)
	ref := first.ResolvedWorkSessionRef
	if first.Outcome != runtimev1.RouteAndSubmitOutcome_ROUTE_AND_SUBMIT_OUTCOME_DEFERRED_BODY_OFFLINE {
		t.Fatalf("not queued: %v", first)
	}
	if retry := submitPersonalWork(t, svc, input); !retry.Deduplicated || retry.OutboxId != first.OutboxId {
		t.Fatal("lost receipt submitted twice")
	}
	input.RequestId = "second"
	if _, err := svc.RouteAndSubmitInput(personalWeb(localappop.OperationAgentSessionRouteSubmit), input); status.Code(err) != codes.NotFound {
		t.Fatalf("adopted twice: %v", err)
	}
	instructions := workDetail(t, svc, ref).Instructions
	if len(instructions) != 1 || len(instructions[0].Attachments) != 1 || !proto.Equal(instructions[0].Attachments[0], result.Attachment) {
		t.Fatalf("task files: %v", instructions)
	}
	// Reopen the disk store, change the preference and bring the original receiver online.
	svc.workArtifacts, err = runtimeartifact.NewDiskStore(root)
	if err != nil {
		t.Fatal(err)
	}
	selectWorkReceiver(t, svc, "two")
	read := &runtimev1.ReadWorkAttachmentRequest{WorkSessionRef: ref, ArtifactId: id}
	check := func(ctx context.Context, code codes.Code) {
		t.Helper()
		got, err := svc.ReadWorkAttachment(ctx, read)
		if status.Code(err) != code || (err == nil && (string(got.Content) != "PC trip" || !proto.Equal(got.Attachment, result.Attachment))) {
			t.Fatalf("read: %v %v, want %v", got, err, code)
		}
	}
	check(personalDesktop(localappop.OperationAgentSessionAttachmentRead), codes.OK)
	check(testCallerCtx("example.client", "reader", DomainAgentLocal, localappop.OperationAgentSessionAttachmentRead), codes.PermissionDenied)
	other := personalWorkInput("web", "other", "different task")
	other.ConfirmedHandoffReceiverRef = proto.String("src_two")
	read.WorkSessionRef = submitPersonalWork(t, svc, other).ResolvedWorkSessionRef
	check(personalWeb(localappop.OperationAgentSessionAttachmentRead), codes.NotFound)
	read.WorkSessionRef = ref
	lease := registerWorkCarrier(t, svc)
	read.DeviceId, read.CapabilityNamespace, read.LeaseEpoch = "pc", DefaultPCNamespace, lease.LeaseEpoch
	check(testCallerCtx("example.worker", "worker-two", DomainAgentBodyPC, localappop.OperationAgentBodyPCAttachmentRead), codes.PermissionDenied)
	check(workCarrier(localappop.OperationAgentBodyPCAttachmentRead), codes.OK)
	read.LeaseEpoch++
	check(workCarrier(localappop.OperationAgentBodyPCAttachmentRead), codes.FailedPrecondition)
	read.LeaseEpoch--
	if _, err := svc.DeleteSession(personalDesktop(localappop.OperationAgentSessionDelete), &runtimev1.DeleteSessionRequest{WorkSessionRef: ref, Confirmed: true}); err != nil {
		t.Fatal(err)
	}
	check(workCarrier(localappop.OperationAgentBodyPCAttachmentRead), codes.NotFound)
	if _, ok := svc.workArtifacts.Stat(id); ok {
		t.Fatal("deleted task retained file")
	}
}

func TestWorkAttachmentRequiresAuthorizedPublication(t *testing.T) {
	svc := newPersonalWorkService(t)
	svc.workArtifacts = runtimeartifact.NewMemoryStore()
	input := &runtimev1.UploadWorkAttachmentRequest{DisplayName: "a.pdf", MimeType: "application/pdf", Content: []byte("doc")}
	ctx := personalWeb(localappop.OperationAgentSessionAttachmentUpload)
	if _, err := svc.UploadWorkAttachment(ctx, input); status.Code(err) != codes.FailedPrecondition {
		t.Fatal(err)
	}
	ctx = runtimeartifact.WithAppUploadCommit(ctx, func(context.Context, func() error) error {
		var count int
		if err := svc.store.readDB.QueryRow("SELECT count(*) FROM runtime_work_attachment WHERE work_session_ref=''").Scan(&count); err != nil || count != 1 {
			t.Fatalf("missing reservation at publication: %d %v", count, err)
		}
		return status.Error(codes.PermissionDenied, "revoked")
	})
	if _, err := svc.UploadWorkAttachment(ctx, input); status.Code(err) != codes.PermissionDenied {
		t.Fatal(err)
	}
	broken := runtimeartifact.WithAppUploadCommit(ctx, func(context.Context, func() error) error {
		return &os.PathError{Op: "create", Path: "private-volume/temporary-marker", Err: os.ErrPermission}
	})
	_, err := svc.UploadWorkAttachment(broken, input)
	if reason, _ := grpcerr.ExtractReasonCode(err); reason != runtimev1.ReasonCode_APP_STORAGE_UNAVAILABLE || status.Code(err) != codes.Internal || strings.Contains(err.Error(), "temporary-marker") {
		t.Fatalf("unexpected public storage error: %v", err)
	}
	upload, cancel := context.WithCancel(personalWeb(localappop.OperationAgentSessionAttachmentUpload))
	defer cancel()
	upload = runtimeartifact.WithAppUploadCommit(upload, func(ctx context.Context, _ func() error) error {
		cancel()
		return ctx.Err()
	})
	if _, err := svc.UploadWorkAttachment(upload, input); !errors.Is(err, context.Canceled) {
		t.Errorf("canceled publication returned %v", err)
	}
	for _, name := range []string{"../a.pdf", "note\u202etxt.pdf", "report\u2067.pdf", "report.pdf."} {
		input.DisplayName = name
		if _, err := svc.UploadWorkAttachment(ctx, input); status.Code(err) != codes.InvalidArgument {
			t.Errorf("unsafe attachment name %q: %v", name, err)
		}
	}
	var count int
	if err := svc.store.readDB.QueryRow("SELECT count(*) FROM runtime_work_attachment").Scan(&count); err != nil || count != 0 {
		t.Fatalf("failed upload retained: %d %v", count, err)
	}
}

func TestWorkAttachmentDeliveryAndStagingLimits(t *testing.T) {
	svc := newPersonalWorkService(t)
	svc.workArtifacts = runtimeartifact.NewMemoryStore()
	ids := make([]string, 64)
	for i := range ids {
		ids[i] = uploadTestWorkFile(t, svc)
	}
	upload := runtimeartifact.WithAppUploadCommit(personalDesktop(localappop.OperationAgentSessionAttachmentUpload),
		func(_ context.Context, commit func() error) error { return commit() })
	file := &runtimev1.UploadWorkAttachmentRequest{DisplayName: "plan.txt", MimeType: "text/plain", Content: []byte("notes")}
	assertLimit := func(err error, want runtimev1.ReasonCode) {
		t.Helper()
		if reason, _ := grpcerr.ExtractReasonCode(err); reason != want || status.Code(err) != codes.ResourceExhausted {
			t.Fatalf("expected %v, got %v", want, err)
		}
	}
	_, err := svc.UploadWorkAttachment(upload, file)
	assertLimit(err, runtimev1.ReasonCode_APP_STORAGE_QUOTA_EXCEEDED)
	if svc.workArtifacts.Len() != len(ids) {
		t.Fatal("over-quota upload was published")
	}
	req := personalWorkInput("web", "first", "Review these notes")
	req.WorkArtifactIds = ids[:9]
	_, err = svc.RouteAndSubmitInput(personalWeb(localappop.OperationAgentSessionRouteSubmit), req)
	assertLimit(err, runtimev1.ReasonCode_ARTIFACT_TOO_LARGE)
	req.WorkArtifactIds = ids[:8]
	task := submitPersonalWork(t, svc, req)
	_, err = svc.SplitOrRedirectInput(personalWeb(localappop.OperationAgentSessionSplitRedirect), &runtimev1.SplitOrRedirectInputRequest{
		SourceWorkSessionRef: task.ResolvedWorkSessionRef, SourceOutboxId: proto.String(task.OutboxId), RequestId: "split",
		PersonalOnly: proto.Bool(true), AgentHandle: req.AgentHandle, ConfirmedHandoffReceiverRef: req.ConfirmedHandoffReceiverRef, WorkArtifactIds: ids[8:17],
	})
	assertLimit(err, runtimev1.ReasonCode_ARTIFACT_TOO_LARGE)
	if _, err := svc.UploadWorkAttachment(upload, file); err != nil {
		t.Fatalf("binding files did not release staging quota: %v", err)
	}
	// Only metadata is needed to account for these pending reservations.
	if _, err := svc.store.writeDB.Exec("UPDATE runtime_work_attachment SET size_bytes=? WHERE work_session_ref=''", 5<<20); err != nil {
		t.Fatal(err)
	}
	_, err = svc.UploadWorkAttachment(upload, file)
	assertLimit(err, runtimev1.ReasonCode_APP_STORAGE_QUOTA_EXCEEDED)
}

func TestWorkAttachmentRejectsOversizedStoredContent(t *testing.T) {
	svc := newPersonalWorkService(t)
	disk, err := runtimeartifact.NewDiskStore(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	svc.workArtifacts = disk
	id := uploadTestWorkFile(t, svc)
	req := personalWorkInput("web", "stored-content", "Read the notes")
	req.WorkArtifactIds = []string{id}
	task := submitPersonalWork(t, svc, req)
	if err := disk.Delete(id); err != nil {
		t.Fatal(err)
	}
	payload := bytes.NewReader(make([]byte, runtimeartifact.MaxInlineBytes+1))
	if err := disk.PutStream(t.Context(), id, runtimeartifact.ArtifactRecord{MimeType: "text/plain"}, io.NopCloser(payload)); err != nil {
		t.Fatal(err)
	}
	_, err = svc.ReadWorkAttachment(personalWeb(localappop.OperationAgentSessionAttachmentRead),
		&runtimev1.ReadWorkAttachmentRequest{WorkSessionRef: task.ResolvedWorkSessionRef, ArtifactId: id})
	if reason, _ := grpcerr.ExtractReasonCode(err); reason != runtimev1.ReasonCode_ARTIFACT_TOO_LARGE {
		t.Fatalf("oversized attachment read: %v", err)
	}
}
