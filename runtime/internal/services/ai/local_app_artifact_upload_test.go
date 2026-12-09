package ai

import (
	"context"
	"testing"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/localappop"
	accountservice "github.com/nimiplatform/nimi/runtime/internal/services/account"
	"github.com/nimiplatform/nimi/runtime/internal/services/runtimeartifact"
	"google.golang.org/grpc/codes"
)

func localAppArtifactUploadContext() context.Context {
	return localAppScenarioDecisionContext(accountservice.LocalAppOperationArtifactUpload, localappop.AppOperationIDArtifactUpload)
}

func TestUploadLocalAppArtifactStoresSessionOwnerCustody(t *testing.T) {
	svc := newTestService(nil)
	payload := l1CarrierPNGBytes(t)
	response, err := svc.UploadLocalAppArtifact(localAppArtifactUploadContext(), &runtimev1.UploadLocalAppArtifactRequest{
		Bytes: payload, MimeType: " IMAGE/PNG ",
	})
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

func TestUploadLocalAppArtifactRejectsDecisionMimeAndSizeViolations(t *testing.T) {
	svc := newTestService(nil)
	_, err := svc.UploadLocalAppArtifact(context.Background(), &runtimev1.UploadLocalAppArtifactRequest{Bytes: []byte{1}, MimeType: "image/png"})
	assertLocalAppTextCandidateError(t, err, codes.PermissionDenied, runtimev1.ReasonCode_LOCAL_APP_OPERATION_UNAVAILABLE)

	_, err = svc.UploadLocalAppArtifact(localAppArtifactUploadContext(), &runtimev1.UploadLocalAppArtifactRequest{Bytes: []byte{1}, MimeType: "video/mp4"})
	assertLocalAppTextCandidateError(t, err, codes.InvalidArgument, runtimev1.ReasonCode_AI_ARTIFACT_UPLOAD_INVALID)
	_, err = svc.UploadLocalAppArtifact(localAppArtifactUploadContext(), &runtimev1.UploadLocalAppArtifactRequest{Bytes: []byte{1}, MimeType: "video/webm"})
	assertLocalAppTextCandidateError(t, err, codes.InvalidArgument, runtimev1.ReasonCode_ARTIFACT_UPLOAD_MIME_UNSUPPORTED)

	_, err = svc.UploadLocalAppArtifact(localAppArtifactUploadContext(), &runtimev1.UploadLocalAppArtifactRequest{Bytes: make([]byte, runtimeartifact.MaxInlineBytes+1), MimeType: "image/png"})
	assertLocalAppTextCandidateError(t, err, codes.ResourceExhausted, runtimev1.ReasonCode_AI_ARTIFACT_UPLOAD_TOO_LARGE)

	_, err = svc.UploadLocalAppArtifact(localAppArtifactUploadContext(), &runtimev1.UploadLocalAppArtifactRequest{MimeType: "image/png"})
	assertLocalAppTextCandidateError(t, err, codes.InvalidArgument, runtimev1.ReasonCode_AI_ARTIFACT_UPLOAD_INVALID)
}

func TestUploadLocalAppAudioArtifactUsesExistingOwnerCustody(t *testing.T) {
	for _, mime := range []string{"audio/wav", "audio/mpeg"} {
		t.Run(mime, func(t *testing.T) {
			svc := newTestService(nil)
			payload := mediaBudgetTestWAV()
			if mime == "audio/mpeg" {
				payload = []byte{0xff, 0xfb, 0x90, 0x64}
			}
			response, err := svc.UploadLocalAppArtifact(localAppArtifactUploadContext(), &runtimev1.UploadLocalAppArtifactRequest{
				Bytes: payload, MimeType: mime,
			})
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
	for _, mime := range []string{"audio/ogg", "application/octet-stream"} {
		svc := newTestService(nil)
		_, err := svc.UploadLocalAppArtifact(localAppArtifactUploadContext(), &runtimev1.UploadLocalAppArtifactRequest{Bytes: []byte{1}, MimeType: mime})
		assertLocalAppTextCandidateError(t, err, codes.InvalidArgument, runtimev1.ReasonCode_ARTIFACT_UPLOAD_MIME_UNSUPPORTED)
	}
}
