package ai

import (
	"context"
	"io"
	"log/slog"
	"testing"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/authn"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
	accountservice "github.com/nimiplatform/nimi/runtime/internal/services/account"
	runtimeartifact "github.com/nimiplatform/nimi/runtime/internal/services/runtimeartifact"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/metadata"
	"google.golang.org/grpc/status"
)

func TestUploadArtifactStoresArtifact(t *testing.T) {
	svc := newTestService(slog.New(slog.NewTextHandler(io.Discard, nil)))
	artifactStore := runtimeartifact.NewMemoryStore()
	svc.SetRuntimeArtifactStore(artifactStore)
	stream := &mockUploadArtifactStream{ctx: context.Background(), reqs: []*runtimev1.UploadArtifactRequest{
		{Payload: &runtimev1.UploadArtifactRequest_Metadata{Metadata: &runtimev1.UploadArtifactMetadata{
			AppId: "nimi.desktop", SubjectUserId: "user-001", MimeType: "audio/wav", DisplayName: "prompt.wav",
		}}},
		{Payload: &runtimev1.UploadArtifactRequest_Chunk{Chunk: &runtimev1.UploadArtifactChunk{Sequence: 0, Bytes: mediaBudgetTestWAV()}}},
	}}
	if err := svc.UploadArtifact(stream); err != nil {
		t.Fatalf("upload artifact: %v", err)
	}
	if stream.resp == nil || stream.resp.GetArtifact() == nil {
		t.Fatal("expected upload response artifact")
	}
	artifact := stream.resp.GetArtifact()
	if artifact.GetArtifactId() == "" || len(artifact.GetBytes()) != 0 || artifact.GetSizeBytes() != int64(len(mediaBudgetTestWAV())) {
		t.Fatalf("unexpected artifact projection: %+v", artifact)
	}
	record, ok := artifactStore.Get(artifact.GetArtifactId())
	if !ok || string(record.Bytes) != string(mediaBudgetTestWAV()) || record.MimeType != "audio/wav" || record.Owner == nil ||
		record.Owner.SubjectUserID != "user-001" || record.Owner.AppID != "nimi.desktop" {
		t.Fatalf("unexpected runtime artifact record: %+v found=%v", record, ok)
	}
}

func TestProtectedConversationRecordingHasItsVerifiedRegistrationOwner(t *testing.T) {
	svc := newTestService(slog.New(slog.NewTextHandler(io.Discard, nil)))
	svc.SetRuntimeArtifactStore(runtimeartifact.NewMemoryStore())
	decision := accountservice.LocalAppCallerDecision{AccountID: "user", AppID: "nimi.stage", RegisteredAppSubject: "stage-registration", Operation: accountservice.LocalAppOperationConversationVoiceTranscribe}
	ctx := accountservice.ContextWithAuthorizedLocalAppDecision(context.Background(), decision)
	stream := &mockUploadArtifactStream{ctx: ctx, reqs: []*runtimev1.UploadArtifactRequest{
		{Payload: &runtimev1.UploadArtifactRequest_Metadata{Metadata: &runtimev1.UploadArtifactMetadata{AppId: decision.AppID, SubjectUserId: decision.AccountID, MimeType: "audio/wav"}}},
		{Payload: &runtimev1.UploadArtifactRequest_Chunk{Chunk: &runtimev1.UploadArtifactChunk{Bytes: mediaBudgetTestWAV()}}},
	}}
	if err := svc.UploadArtifact(stream); err != nil {
		t.Fatal(err)
	}
	id := stream.resp.GetArtifact().GetArtifactId()
	source, err := svc.openAuthorizedLocalAppArtifact(ctx, decision, id, localAppArtifactOperationInput)
	if err != nil {
		t.Fatal(err)
	}
	_ = source.Body.Close()
	other := decision
	other.RegisteredAppSubject = "other-registration"
	if _, err := svc.openAuthorizedLocalAppArtifact(ctx, other, id, localAppArtifactOperationInput); status.Code(err) != codes.PermissionDenied {
		t.Fatalf("unexpected result for another registration: %v", err)
	}
}

func TestUploadArtifactRejectsInvalidMime(t *testing.T) {
	svc := newTestService(slog.New(slog.NewTextHandler(io.Discard, nil)))
	stream := &mockUploadArtifactStream{ctx: context.Background(), reqs: []*runtimev1.UploadArtifactRequest{
		{Payload: &runtimev1.UploadArtifactRequest_Metadata{Metadata: &runtimev1.UploadArtifactMetadata{AppId: "nimi.desktop", SubjectUserId: "user-001", MimeType: "text/plain"}}},
		{Payload: &runtimev1.UploadArtifactRequest_Chunk{Chunk: &runtimev1.UploadArtifactChunk{Sequence: 0, Bytes: []byte("bad")}}},
	}}
	if err := svc.UploadArtifact(stream); status.Code(err) != codes.InvalidArgument {
		t.Fatalf("status code mismatch: got=%s want=%s err=%v", status.Code(err), codes.InvalidArgument, err)
	}
}

func TestUploadArtifactStoresNormalizedMimeType(t *testing.T) {
	svc := newTestService(slog.New(slog.NewTextHandler(io.Discard, nil)))
	stream := &mockUploadArtifactStream{ctx: context.Background(), reqs: []*runtimev1.UploadArtifactRequest{
		{Payload: &runtimev1.UploadArtifactRequest_Metadata{Metadata: &runtimev1.UploadArtifactMetadata{AppId: "nimi.desktop", SubjectUserId: "user-001", MimeType: "Audio/WAV"}}},
		{Payload: &runtimev1.UploadArtifactRequest_Chunk{Chunk: &runtimev1.UploadArtifactChunk{Sequence: 0, Bytes: mediaBudgetTestWAV()}}},
	}}
	if err := svc.UploadArtifact(stream); err != nil {
		t.Fatalf("upload artifact: %v", err)
	}
	if stream.resp == nil || stream.resp.GetArtifact() == nil || stream.resp.GetArtifact().GetMimeType() != "audio/wav" {
		t.Fatalf("unexpected normalized response: %+v", stream.resp)
	}
}

func TestUploadArtifactRejectsOversizedChunk(t *testing.T) {
	svc := newTestService(slog.New(slog.NewTextHandler(io.Discard, nil)))
	stream := &mockUploadArtifactStream{ctx: context.Background(), reqs: []*runtimev1.UploadArtifactRequest{
		{Payload: &runtimev1.UploadArtifactRequest_Metadata{Metadata: &runtimev1.UploadArtifactMetadata{AppId: "nimi.desktop", SubjectUserId: "user-001", MimeType: "audio/wav"}}},
		{Payload: &runtimev1.UploadArtifactRequest_Chunk{Chunk: &runtimev1.UploadArtifactChunk{Sequence: 0, Bytes: make([]byte, maxUploadedArtifactChunkBytes+1)}}},
	}}
	err := svc.UploadArtifact(stream)
	if status.Code(err) != codes.ResourceExhausted {
		t.Fatalf("status code mismatch: got=%s want=%s err=%v", status.Code(err), codes.ResourceExhausted, err)
	}
	if reason, ok := grpcerr.ExtractReasonCode(err); !ok || reason != runtimev1.ReasonCode_AI_ARTIFACT_UPLOAD_TOO_LARGE {
		t.Fatalf("unexpected reason: got=%v ok=%v", reason, ok)
	}
}

func TestUploadArtifactEnforcesBoundIdentitySubject(t *testing.T) {
	svc := newTestService(slog.New(slog.NewTextHandler(io.Discard, nil)))
	artifactStore := runtimeartifact.NewMemoryStore()
	svc.SetRuntimeArtifactStore(artifactStore)

	boundCtx := authn.WithIdentity(context.Background(), &authn.Identity{SubjectUserID: "user-owner"})
	spoofed := &mockUploadArtifactStream{ctx: boundCtx, reqs: []*runtimev1.UploadArtifactRequest{
		{Payload: &runtimev1.UploadArtifactRequest_Metadata{Metadata: &runtimev1.UploadArtifactMetadata{AppId: "nimi.desktop", SubjectUserId: "user-other", MimeType: "audio/wav"}}},
		{Payload: &runtimev1.UploadArtifactRequest_Chunk{Chunk: &runtimev1.UploadArtifactChunk{Sequence: 0, Bytes: mediaBudgetTestWAV()}}},
	}}
	err := svc.UploadArtifact(spoofed)
	if status.Code(err) != codes.PermissionDenied {
		t.Fatalf("spoofed UploadArtifact code = %v, want PermissionDenied (err=%v)", status.Code(err), err)
	}
	if reason, ok := grpcerr.ExtractReasonCode(err); !ok || reason != runtimev1.ReasonCode_PRINCIPAL_UNAUTHORIZED {
		t.Fatalf("spoofed UploadArtifact reason = (%v, ok=%v), want PRINCIPAL_UNAUTHORIZED", reason, ok)
	}

	matching := &mockUploadArtifactStream{ctx: boundCtx, reqs: []*runtimev1.UploadArtifactRequest{
		{Payload: &runtimev1.UploadArtifactRequest_Metadata{Metadata: &runtimev1.UploadArtifactMetadata{AppId: "nimi.desktop", SubjectUserId: "user-owner", MimeType: "audio/wav"}}},
		{Payload: &runtimev1.UploadArtifactRequest_Chunk{Chunk: &runtimev1.UploadArtifactChunk{Sequence: 0, Bytes: mediaBudgetTestWAV()}}},
	}}
	if err := svc.UploadArtifact(matching); err != nil {
		t.Fatalf("matching UploadArtifact failed: %v", err)
	}
}

type mockUploadArtifactStream struct {
	ctx   context.Context
	reqs  []*runtimev1.UploadArtifactRequest
	resp  *runtimev1.UploadArtifactResponse
	index int
}

func (m *mockUploadArtifactStream) Recv() (*runtimev1.UploadArtifactRequest, error) {
	if m.index >= len(m.reqs) {
		return nil, io.EOF
	}
	req := m.reqs[m.index]
	m.index++
	return req, nil
}

func (m *mockUploadArtifactStream) SendAndClose(resp *runtimev1.UploadArtifactResponse) error {
	m.resp = resp
	return nil
}
func (m *mockUploadArtifactStream) Context() context.Context       { return m.ctx }
func (m *mockUploadArtifactStream) SendHeader(_ metadata.MD) error { return nil }
func (m *mockUploadArtifactStream) SetHeader(_ metadata.MD) error  { return nil }
func (m *mockUploadArtifactStream) SetTrailer(_ metadata.MD)       {}
func (m *mockUploadArtifactStream) SendMsg(any) error              { return nil }
func (m *mockUploadArtifactStream) RecvMsg(any) error              { return nil }
