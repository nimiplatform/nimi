package ai

import (
	"bytes"
	"context"
	"github.com/nimiplatform/nimi/runtime/internal/appstorage"
	"google.golang.org/grpc"
	"google.golang.org/grpc/credentials/insecure"
	"google.golang.org/grpc/test/bufconn"
	"io"
	"net"
	"os"
	"path/filepath"
	"testing"
	"time"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/localappop"
	accountservice "github.com/nimiplatform/nimi/runtime/internal/services/account"
	"github.com/nimiplatform/nimi/runtime/internal/services/runtimeartifact"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"
)

func localAppArtifactUploadContext() context.Context {
	ctx := localAppScenarioDecisionContext(accountservice.LocalAppOperationArtifactUpload, localappop.AppOperationIDArtifactUpload)
	return runtimeartifact.WithAppUploadCommit(ctx, func(_ context.Context, publish func() error) error { return publish() })
}

func localAppMediaUploadContext() context.Context {
	return localAppScenarioDecisionContext(localappop.OperationArtifactUploadStream, localappop.AppOperationIDArtifactUploadStream)
}

type testMediaUpload struct {
	artifactUploadTestServerStream
	frames   []*runtimev1.UploadLocalAppArtifactStreamRequest
	response *runtimev1.UploadLocalAppArtifactStreamResponse
	inputErr error
}

func (s *testMediaUpload) Recv() (*runtimev1.UploadLocalAppArtifactStreamRequest, error) {
	if len(s.frames) == 0 {
		if s.inputErr != nil {
			return nil, s.inputErr
		}
		return nil, io.EOF
	}
	frame := s.frames[0]
	s.frames = s.frames[1:]
	return frame, nil
}

func (s *testMediaUpload) SendAndClose(response *runtimev1.UploadLocalAppArtifactStreamResponse) error {
	s.response = response
	return nil
}

func streamTestMedia(svc *Service, ctx context.Context, mime string, data []byte) (*runtimev1.UploadLocalAppArtifactStreamResponse, error) {
	if !runtimeartifact.HasAppUploadCommit(ctx) {
		ctx = runtimeartifact.WithAppUploadCommit(ctx, func(_ context.Context, publish func() error) error { return publish() })
	}
	stream := &testMediaUpload{artifactUploadTestServerStream: artifactUploadTestServerStream{ctx: ctx}}
	stream.frames = append(stream.frames, &runtimev1.UploadLocalAppArtifactStreamRequest{Payload: &runtimev1.UploadLocalAppArtifactStreamRequest_Metadata{
		Metadata: &runtimev1.UploadLocalAppArtifactStreamMetadata{MimeType: mime},
	}})
	for seq := uint64(0); len(data) > 0; seq++ {
		n := min(len(data), 1<<20)
		stream.frames = append(stream.frames, &runtimev1.UploadLocalAppArtifactStreamRequest{Payload: &runtimev1.UploadLocalAppArtifactStreamRequest_Chunk{
			Chunk: &runtimev1.UploadArtifactChunk{Sequence: seq, Bytes: data[:n]},
		}})
		data = data[n:]
	}
	err := svc.UploadLocalAppArtifactStream(stream)
	return stream.response, err
}

func TestUploadLocalAppArtifactStoresSessionOwnerCustody(t *testing.T) {
	svc := newTestService(nil)
	payload := l1CarrierPNGBytes(t)
	response, err := streamTestMedia(svc, localAppMediaUploadContext(), " IMAGE/PNG ", payload)
	if err != nil {
		t.Fatalf("UploadLocalAppArtifact: %v", err)
	}
	if response.GetArtifactId() == "" || response.GetMimeType() != "image/png" || response.GetSizeBytes() != int64(len(payload)) {
		t.Fatalf("upload response = %+v", response)
	}
	record, ok := svc.runtimeArtifacts.Get(response.GetArtifactId())
	if !ok || record.Owner == nil || record.Owner.AppID != "nimi.realm-persona-studio" || record.Owner.SubjectUserID != "account-1" || record.Owner.RegisteredAppSubject != "principal-1" {
		t.Fatalf("stored owner = %+v, present=%v", record.Owner, ok)
	}
	read, err := svc.ReadLocalAppArtifact(localAppArtifactReadContext(), &runtimev1.ReadLocalAppArtifactRequest{ArtifactId: response.GetArtifactId()})
	if err != nil || string(read.GetBytes()) != string(payload) {
		t.Fatalf("owner read = %+v, error=%v", read, err)
	}
	wrongOwner := accountservice.ContextWithAuthorizedLocalAppDecision(context.Background(), accountservice.LocalAppCallerDecision{
		AccountID: "account-1", AppID: "nimi.realm-persona-studio", RegisteredAppSubject: "principal-2",
		Operation: accountservice.LocalAppOperationArtifactRead, AuthorityClass: localappop.AuthorityClassAppAccess,
		OperationCapability: localappop.AppOperationIDArtifactRead,
	})
	_, err = svc.ReadLocalAppArtifact(wrongOwner, &runtimev1.ReadLocalAppArtifactRequest{ArtifactId: response.GetArtifactId()})
	assertLocalAppTextCandidateError(t, err, codes.PermissionDenied, runtimev1.ReasonCode_ARTIFACT_FORBIDDEN)
}

func TestAppArtifactStreamNeedsCompleteInputAndPublicationAuthority(t *testing.T) {
	svc := newTestService(nil)
	store, err := runtimeartifact.NewDiskStore(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	svc.SetRuntimeArtifactStore(store)
	body := l1CarrierPNGBytes(t)
	metadata := &runtimev1.UploadLocalAppArtifactStreamRequest{Payload: &runtimev1.UploadLocalAppArtifactStreamRequest_Metadata{
		Metadata: &runtimev1.UploadLocalAppArtifactStreamMetadata{MimeType: "image/png"},
	}}
	data := &runtimev1.UploadLocalAppArtifactStreamRequest{Payload: &runtimev1.UploadLocalAppArtifactStreamRequest_Chunk{
		Chunk: &runtimev1.UploadArtifactChunk{Bytes: body},
	}}
	attempts := 0
	ctx := runtimeartifact.WithAppUploadCommit(localAppMediaUploadContext(), func(context.Context, func() error) error {
		attempts++
		return status.Error(codes.PermissionDenied, "session ended")
	})
	for _, test := range []struct {
		ctx       context.Context
		interrupt error
		extra     bool
		want      codes.Code
	}{
		{localAppMediaUploadContext(), nil, false, codes.PermissionDenied},
		{ctx, io.ErrUnexpectedEOF, false, codes.Unknown},
		{ctx, nil, true, codes.InvalidArgument},
		{ctx, nil, false, codes.PermissionDenied},
	} {
		stream := &testMediaUpload{artifactUploadTestServerStream: artifactUploadTestServerStream{ctx: test.ctx},
			frames: []*runtimev1.UploadLocalAppArtifactStreamRequest{metadata, data}, inputErr: test.interrupt}
		if test.extra {
			stream.frames = append(stream.frames, metadata)
		}
		if err := svc.UploadLocalAppArtifactStream(stream); status.Code(err) != test.want || stream.response != nil || store.Len() != 0 {
			t.Fatalf("rejected upload published data or changed the rejection: %v", err)
		}
	}
	if attempts != 1 {
		t.Fatalf("final publication attempted %d times", attempts)
	}
}

func TestUnaryAppImportsRequireFinalPublicationAuthority(t *testing.T) {
	svc := canonicalCopyTestService(t)
	root := t.TempDir()
	store, err := runtimeartifact.NewDiskStore(filepath.Join(root, "runtime-artifacts"))
	if err != nil {
		t.Fatal(err)
	}
	svc.SetRuntimeArtifactStore(store)
	assets, err := appstorage.NewAssetStore(root, appstorage.AssetPolicy{})
	if err != nil {
		t.Fatal(err)
	}
	svc.SetLocalAppAssetSource(assets.Open)
	owner := appstorage.ManagedOwner{AccountID: "account-1", RegisteredAppSubject: "principal-1"}
	if _, err := assets.Write(t.Context(), owner, "selected/image.png", "image/png", false, io.NopCloser(bytes.NewReader(l1CarrierPNGBytes(t)))); err != nil {
		t.Fatal(err)
	}
	audio := stageTestAudio(t, svc, canonicalUploadFixture(t), "audio/wav")
	for name, req := range map[string]*runtimev1.UploadLocalAppArtifactRequest{
		"asset": {AppAssetRelativePath: "selected/image.png", MimeType: "image/png"},
		"audio": {SourceArtifactId: audio, MimeType: "audio/wav", AudioPreparation: &runtimev1.LocalAppCanonicalAudioPreparation{}},
		"score": {MimeType: "text/vnd.abc", Bytes: []byte("X:1\nM:4/4\nL:1/4\nK:C\nC D E F|\n")},
	} {
		t.Run(name, func(t *testing.T) {
			ctx := localAppScenarioDecisionContext(accountservice.LocalAppOperationArtifactUpload, localappop.AppOperationIDArtifactUpload)
			if result, err := svc.UploadLocalAppArtifact(ctx, req); status.Code(err) != codes.PermissionDenied || result != nil {
				t.Fatalf("missing publication gate: result=%v err=%v", result, err)
			}
			attempts := 0
			ctx = runtimeartifact.WithAppUploadCommit(ctx, func(context.Context, func() error) error {
				attempts++
				return status.Error(codes.PermissionDenied, "session ended")
			})
			result, err := svc.UploadLocalAppArtifact(ctx, req)
			if status.Code(err) != codes.PermissionDenied || result != nil || attempts != 1 || store.Len() != 1 {
				t.Fatalf("revoked upload: result=%v err=%v attempts=%d stored=%d", result, err, attempts, store.Len())
			}
			if _, ok := store.Stat(audio); !ok {
				t.Fatal("rejection removed the original audio")
			}
		})
	}
}

func TestUnaryUploadRejectsOrdinaryMedia(t *testing.T) {
	svc := newTestService(nil)
	req := &runtimev1.UploadLocalAppArtifactRequest{Bytes: l1CarrierPNGBytes(t), MimeType: "image/png"}
	_, err := svc.UploadLocalAppArtifact(context.Background(), req)
	assertLocalAppTextCandidateError(t, err, codes.PermissionDenied, runtimev1.ReasonCode_LOCAL_APP_OPERATION_UNAVAILABLE)
	_, err = svc.UploadLocalAppArtifact(localAppArtifactUploadContext(), req)
	assertLocalAppTextCandidateError(t, err, codes.InvalidArgument, runtimev1.ReasonCode_AI_ARTIFACT_UPLOAD_INVALID)
}

func TestUploadLocalAppAudioArtifactUsesExistingOwnerCustody(t *testing.T) {
	for _, mime := range []string{"audio/wav", "audio/mpeg", "audio/flac"} {
		t.Run(mime, func(t *testing.T) {
			svc := newTestService(nil)
			payload := mediaBudgetTestWAV()
			if mime == "audio/mpeg" {
				payload = []byte{0xff, 0xfb, 0x90, 0x64}
			} else if mime == "audio/flac" {
				payload = []byte("fLaC\x00\x00\x00\x22\x10\x00")
			}
			response, err := streamTestMedia(svc, localAppMediaUploadContext(), mime, payload)
			if err != nil {
				t.Fatal(err)
			}
			record, ok := svc.runtimeArtifacts.Get(response.GetArtifactId())
			if !ok || record.Owner == nil || record.Owner.SubjectUserID != "account-1" || record.Owner.RegisteredAppSubject != "principal-1" {
				t.Fatalf("owner custody missing: %+v", record)
			}
			read, err := svc.ReadLocalAppArtifact(localAppArtifactReadContext(), &runtimev1.ReadLocalAppArtifactRequest{ArtifactId: response.GetArtifactId()})
			if err != nil || string(read.GetBytes()) != string(payload) || read.GetMimeType() != mime {
				t.Fatalf("audio read = %+v, error=%v", read, err)
			}
		})
	}
	svc := newTestService(nil)
	if _, err := streamTestMedia(svc, localAppMediaUploadContext(), "audio/ogg", []byte("OggS\x00")); err != nil {
		t.Fatal(err)
	}
	_, err := streamTestMedia(svc, localAppMediaUploadContext(), "audio/ogg", []byte{1})
	assertLocalAppTextCandidateError(t, err, codes.InvalidArgument, runtimev1.ReasonCode_AI_ARTIFACT_UPLOAD_INVALID)
	for _, mime := range []string{"audio/unknown", "application/octet-stream"} {
		svc := newTestService(nil)
		_, err := streamTestMedia(svc, localAppMediaUploadContext(), mime, []byte{1})
		assertLocalAppTextCandidateError(t, err, codes.InvalidArgument, runtimev1.ReasonCode_ARTIFACT_UPLOAD_MIME_UNSUPPORTED)
	}
}

type artifactUploadTestServerStream struct {
	grpc.ServerStream
	ctx context.Context
}

func (s artifactUploadTestServerStream) Context() context.Context { return s.ctx }

func TestProtectedPDFStreamsAndImportsFromAppAssets(t *testing.T) {
	payload := []byte("%PDF-1.7\n%" + string(bytes.Repeat([]byte("body"), 1024)) + "\n%%EOF\n")
	svc := newTestService(nil)
	root := t.TempDir()
	svc.mediaStagingRoot = filepath.Join(root, "staging")
	store, err := runtimeartifact.NewDiskStore(filepath.Join(root, "runtime-artifacts"))
	if err != nil {
		t.Fatal(err)
	}
	svc.SetRuntimeArtifactStore(store)
	assets, err := appstorage.NewAssetStore(root, appstorage.AssetPolicy{})
	if err != nil {
		t.Fatal(err)
	}
	svc.SetLocalAppAssetSource(assets.Open)
	owner := appstorage.ManagedOwner{AccountID: "account-1", RegisteredAppSubject: "principal-1"}
	if _, err := assets.Write(context.Background(), owner, "selected/file.pdf", "application/pdf", false, io.NopCloser(bytes.NewReader(payload))); err != nil {
		t.Fatal(err)
	}
	listener := bufconn.Listen(64 << 10)
	server := grpc.NewServer(grpc.StreamInterceptor(func(srv any, stream grpc.ServerStream, info *grpc.StreamServerInfo, handler grpc.StreamHandler) error {
		decision, _ := accountservice.AuthorizedLocalAppDecisionFromContext(localAppScenarioDecisionContext(localappop.OperationArtifactUploadStream, localappop.AppOperationIDArtifactUploadStream))
		ctx := accountservice.ContextWithAuthorizedLocalAppDecision(stream.Context(), decision)
		ctx = runtimeartifact.WithAppUploadCommit(ctx, func(_ context.Context, publish func() error) error { return publish() })
		return handler(srv, artifactUploadTestServerStream{ServerStream: stream, ctx: ctx})
	}))
	runtimev1.RegisterRuntimeAiServiceServer(server, svc)
	go func() {
		if err := server.Serve(listener); err != nil && err != grpc.ErrServerStopped {
			t.Errorf("serve artifact upload fixture: %v", err)
		}
	}()
	defer server.Stop()
	conn, err := grpc.NewClient("passthrough:///local", grpc.WithTransportCredentials(insecure.NewCredentials()),
		grpc.WithContextDialer(func(context.Context, string) (net.Conn, error) { return listener.Dial() }))
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = conn.Close() }()
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	send := func(payload []byte, secondSequence uint64) (*runtimev1.UploadLocalAppArtifactStreamResponse, error) {
		stream, err := runtimev1.NewRuntimeAiServiceClient(conn).UploadLocalAppArtifactStream(ctx)
		if err != nil {
			t.Fatal(err)
		}
		if err := stream.Send(&runtimev1.UploadLocalAppArtifactStreamRequest{Payload: &runtimev1.UploadLocalAppArtifactStreamRequest_Metadata{
			Metadata: &runtimev1.UploadLocalAppArtifactStreamMetadata{MimeType: "application/pdf"},
		}}); err != nil {
			t.Fatal(err)
		}
		sequences := [2]uint64{0, secondSequence}
		for i, chunk := range [][]byte{payload[:1024], payload[1024:]} {
			if err := stream.Send(&runtimev1.UploadLocalAppArtifactStreamRequest{Payload: &runtimev1.UploadLocalAppArtifactStreamRequest_Chunk{
				Chunk: &runtimev1.UploadArtifactChunk{Sequence: sequences[i], Bytes: chunk},
			}}); err != nil {
				t.Fatal(err)
			}
		}
		if secondSequence != 1 {
			// Read the early status while the send side is still open.
			return nil, stream.RecvMsg(new(runtimev1.UploadLocalAppArtifactStreamResponse))
		}
		return stream.CloseAndRecv()
	}
	_, err = send(payload, 2)
	assertLocalAppTextCandidateError(t, err, codes.InvalidArgument, runtimev1.ReasonCode_AI_ARTIFACT_UPLOAD_INVALID)
	streamed, err := send(payload, 1)
	if err != nil {
		t.Fatal(err)
	}
	imported, err := svc.UploadLocalAppArtifact(localAppArtifactUploadContext(), &runtimev1.UploadLocalAppArtifactRequest{
		AppAssetRelativePath: "selected/file.pdf", MimeType: "application/pdf",
	})
	if err != nil {
		t.Fatal(err)
	}
	for _, id := range []string{streamed.GetArtifactId(), imported.GetArtifactId()} {
		result, err := svc.ReadLocalAppArtifact(localAppArtifactReadContext(), &runtimev1.ReadLocalAppArtifactRequest{ArtifactId: id})
		if err != nil || !bytes.Equal(result.GetBytes(), payload) {
			t.Fatalf("owned PDF round trip for %s: %v", id, err)
		}
	}
	_, err = send(bytes.TrimSuffix(payload, []byte("%%EOF\n")), 1)
	assertLocalAppTextCandidateError(t, err, codes.InvalidArgument, runtimev1.ReasonCode_AI_ARTIFACT_UPLOAD_INVALID)
	t.Logf("%d-byte PDF preserved over client streaming and App asset import", len(payload))
}

func TestCleanupMediaStagingAtStartupRemovesAbandonedFilesOnly(t *testing.T) {
	stateDir := t.TempDir()
	stagingDir := filepath.Join(stateDir, "media-staging")
	if err := os.MkdirAll(stagingDir, 0700); err != nil {
		t.Fatal(err)
	}
	abandoned := []string{"upload-123456", "cloud-input-789012"}
	for _, name := range abandoned {
		if err := os.WriteFile(filepath.Join(stagingDir, name), []byte("temp"), 0600); err != nil {
			t.Fatal(err)
		}
	}
	keepFile := filepath.Join(stagingDir, "unrelated.txt")
	if err := os.WriteFile(keepFile, []byte("keep"), 0600); err != nil {
		t.Fatal(err)
	}
	if err := cleanupMediaStagingAtStartup(stateDir); err != nil {
		t.Fatal(err)
	}
	for _, name := range abandoned {
		if _, err := os.Stat(filepath.Join(stagingDir, name)); !os.IsNotExist(err) {
			t.Fatalf("abandoned staging file %s remained: %v", name, err)
		}
	}
	if _, err := os.Stat(keepFile); err != nil {
		t.Fatalf("unrelated file was removed: %v", err)
	}
}

func TestCleanupMediaStagingAtStartupRejectsLinkedRoot(t *testing.T) {
	stateDir := t.TempDir()
	outside := t.TempDir()
	file := filepath.Join(outside, "upload-123456")
	if err := os.WriteFile(file, []byte("outside Runtime state"), 0600); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(outside, filepath.Join(stateDir, "media-staging")); err != nil {
		t.Skipf("cannot create a staging symlink: %v", err)
	}
	if err := cleanupMediaStagingAtStartup(stateDir); err == nil {
		t.Fatal("linked staging root was accepted")
	}
	if _, err := os.Stat(file); err != nil {
		t.Fatalf("file outside staging was removed: %v", err)
	}
}
