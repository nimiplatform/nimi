package app

import (
	"context"
	"strings"
	"testing"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/appstorage"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
	"github.com/nimiplatform/nimi/runtime/internal/localappop"
	accountservice "github.com/nimiplatform/nimi/runtime/internal/services/account"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"
)

type personaTestOwner struct {
	runtimeAccountProjectionProvider
	personaPublicationOwner
	reviewed  []int32
	submitted [][]byte
}

func (o *personaTestOwner) StoreOwnedPersonaMedia(_ context.Context, d accountservice.LocalAppCallerDecision, req *runtimev1.StoreLocalAppPersonaMediaRequest, data []byte, current func() error) (*runtimev1.LocalAppPersonaMediaReceipt, error) {
	if err := current(); err != nil {
		return nil, err
	}
	if d.AccountID != "account-1" || !d.HasActivatedDomain("realm.data") {
		return nil, status.Error(codes.PermissionDenied, "foreign selection")
	}
	o.submitted = append(o.submitted, data)
	return &runtimev1.LocalAppPersonaMediaReceipt{ResourceId: "resource-1", Sha256: req.Sha256, Role: req.Role,
		UploadState: "PREPARED", DeliveryState: "PROCESSING", DeliveryAccess: "SIGNED"}, nil
}

func TestStudioPersonaMediaRequiresItsOwnManagedFileAndCurrentAccount(t *testing.T) {
	f, admit := newLocalAppAssetFixture(t, "realm.data")
	svc := f.service
	owner := &personaTestOwner{runtimeAccountProjectionProvider: svc.accountProjection}
	path := "identity/own/picture.png"
	raw := []byte("approved bytes")
	stream := &localAppAssetWriteTestStream{
		ctx: admit(localappop.IngressStorageAssetWrite),
		requests: []*runtimev1.WriteLocalAppAssetRequest{
			{Frame: &runtimev1.WriteLocalAppAssetRequest_Metadata{Metadata: &runtimev1.WriteLocalAppAssetMetadata{RelativePath: path, MediaType: "image/png"}}},
			{Frame: &runtimev1.WriteLocalAppAssetRequest_BodyChunk{BodyChunk: raw}}},
	}
	if err := svc.WriteLocalAppAsset(stream); err != nil {
		t.Fatal(err)
	}
	req := &runtimev1.StoreLocalAppPersonaMediaRequest{Action: "prepare", RequestId: "one", PersonaCharacterId: "persona", BaseContentHash: strings.Repeat("a", 64), Role: "portrait", MediaType: "image/png", SizeBytes: uint32(len(raw)), RelativePath: path, Sha256: stream.response.GetAsset().GetSha256()}
	if _, err := svc.StoreLocalAppPersonaMedia(admit(localappop.IngressStorageAssetStat), req); status.Code(err) != codes.PermissionDenied {
		t.Fatalf("storage read allowed transfer: %v", err)
	}
	ctx := admit(localappop.IngressPersonaMediaStore)
	svc.accountProjection = struct {
		runtimeAccountProjectionProvider
	}{owner.runtimeAccountProjectionProvider}
	_, err := svc.StoreLocalAppPersonaMedia(ctx, req)
	if reason, _ := grpcerr.ExtractReasonCode(err); status.Code(err) != codes.Unavailable || reason != runtimev1.ReasonCode_LOCAL_APP_OWNER_UNAVAILABLE {
		t.Fatalf("missing Persona owner: %v", err)
	}
	svc.accountProjection = owner
	resp, err := svc.StoreLocalAppPersonaMedia(ctx, req)
	if err != nil || resp.GetReceipt().GetUploadState() != "PREPARED" || resp.GetReceipt().PublicationGeneration != nil || len(owner.submitted) != 1 || string(owner.submitted[0]) != string(raw) {
		t.Fatalf("transfer = %v err=%v", resp, err)
	}
	req.Action = "status"
	req.ResourceId = "resource-1"
	if _, err := svc.StoreLocalAppPersonaMedia(ctx, req); err != nil || len(owner.submitted) != 2 || owner.submitted[1] != nil {
		t.Fatalf("receipt resubmitted bytes: %v", err)
	}
	req.ResourceId = ""
	req.Action = "prepare"
	req.Role = "voiceSample"
	if _, err := svc.StoreLocalAppPersonaMedia(ctx, req); status.Code(err) != codes.InvalidArgument {
		t.Fatalf("invalid role/media: %v", err)
	}
	req.Role = "portrait"
	req.RelativePath = "../outside"
	if _, err := svc.StoreLocalAppPersonaMedia(ctx, req); status.Code(err) != codes.InvalidArgument {
		t.Fatalf("invalid asset path: %v", err)
	}
	req.RelativePath = path
	req.Sha256 = "sha256:" + strings.Repeat("b", 64)
	_, err = svc.StoreLocalAppPersonaMedia(ctx, req)
	if reason, _ := grpcerr.ExtractReasonCode(err); status.Code(err) != codes.Aborted || reason != runtimev1.ReasonCode_APP_STORAGE_CONTENT_CONFLICT || len(owner.submitted) != 2 {
		t.Fatalf("mutated content: %v", err)
	}
}

func TestPersonaMediaReadsOnlyBoundedManagedFiles(t *testing.T) {
	f, admit := newLocalAppAssetFixture(t, "realm.data")
	owner := &personaTestOwner{runtimeAccountProjectionProvider: f.service.accountProjection}
	f.service.accountProjection = owner
	const limit = 32 << 20
	const path = "audio/review.wav"
	stream := &localAppAssetWriteTestStream{
		ctx: admit(localappop.IngressStorageAssetWrite),
		requests: []*runtimev1.WriteLocalAppAssetRequest{
			{Frame: &runtimev1.WriteLocalAppAssetRequest_Metadata{Metadata: &runtimev1.WriteLocalAppAssetMetadata{RelativePath: path, MediaType: "audio/wav"}}},
		},
	}
	chunk := make([]byte, appstorage.AssetChunkBytes)
	for range limit / appstorage.AssetChunkBytes {
		stream.requests = append(stream.requests, &runtimev1.WriteLocalAppAssetRequest{
			Frame: &runtimev1.WriteLocalAppAssetRequest_BodyChunk{BodyChunk: chunk},
		})
	}
	if err := f.service.WriteLocalAppAsset(stream); err != nil {
		t.Fatal(err)
	}
	req := &runtimev1.StoreLocalAppPersonaMediaRequest{
		Action: "prepare", RequestId: "boundary", PersonaCharacterId: "persona", BaseContentHash: strings.Repeat("a", 64),
		Role: "voiceSample", MediaType: "audio/wav", SizeBytes: limit, RelativePath: path, Sha256: stream.response.GetAsset().GetSha256(),
	}
	ctx := admit(localappop.IngressPersonaMediaStore)
	if _, err := f.service.StoreLocalAppPersonaMedia(ctx, req); err != nil || len(owner.submitted) != 1 || len(owner.submitted[0]) != limit {
		t.Fatalf("32 MiB managed file failed: %v", err)
	}
	req.SizeBytes++
	if _, err := f.service.StoreLocalAppPersonaMedia(ctx, req); status.Code(err) != codes.InvalidArgument || len(owner.submitted) != 1 {
		t.Fatalf("oversize request reached the owner: %v", err)
	}
}

func TestPersonaMediaAdmissionRequiresRealmData(t *testing.T) {
	f, _ := newLocalAppAssetFixture(t, "runtime.consume")
	if _, err := f.service.AuthorizeLocalAppIngress(f.context, localappop.IngressPersonaMediaStore); err == nil {
		t.Fatal("unrelated domain enabled signed media transfer")
	}
}

func (o *personaTestOwner) ChangeOwnedPersonaMediaAccess(_ context.Context, _ accountservice.LocalAppCallerDecision,
	req *runtimev1.SetLocalAppPersonaMediaAccessRequest, current func() error) (*runtimev1.LocalAppPersonaMediaReceipt, error) {
	if err := current(); err != nil {
		return nil, err
	}
	o.reviewed = append(o.reviewed, req.ExpectedPublicationGeneration)
	return &runtimev1.LocalAppPersonaMediaReceipt{ResourceId: req.ResourceId, Role: req.Role, DeliveryState: "PUBLISHING", DeliveryAccess: req.DeliveryAccess, Sha256: req.Sha256}, nil
}

func TestPersonaMediaAccessForwardsOnlyTheConfirmedPositiveGeneration(t *testing.T) {
	f, admit := newLocalAppAssetFixture(t, "realm.data")
	owner := &personaTestOwner{runtimeAccountProjectionProvider: f.service.accountProjection}
	f.service.accountProjection = owner
	r := &runtimev1.SetLocalAppPersonaMediaAccessRequest{
		PersonaCharacterId: "persona", BaseContentHash: strings.Repeat("a", 64), BaseContentRevision: 0, Role: "avatar", ResourceId: "resource-1",
		Sha256: "sha256:" + strings.Repeat("b", 64), ExpectedAccess: "SIGNED", DeliveryAccess: "PUBLIC", Confirmed: true,
	}
	ctx := admit(localappop.IngressPersonaMediaAccess)
	for _, v := range []int32{-1, 0} {
		r.ExpectedPublicationGeneration = v
		if _, err := f.service.SetLocalAppPersonaMediaAccess(ctx, r); status.Code(err) != codes.InvalidArgument {
			t.Fatalf("bad condition %d: %v", v, err)
		}
	}
	r.ExpectedPublicationGeneration = 19
	r.BaseContentRevision = 1 << 31
	if _, err := f.service.SetLocalAppPersonaMediaAccess(ctx, r); status.Code(err) != codes.InvalidArgument || len(owner.reviewed) != 0 {
		t.Fatal("out-of-range revision reached the account owner")
	}
	if _, err := f.service.InspectLocalAppPersonaMedia(admit(localappop.IngressPersonaMediaInspect), &runtimev1.InspectLocalAppPersonaMediaRequest{
		PersonaCharacterId: r.PersonaCharacterId, BaseContentHash: r.BaseContentHash, BaseContentRevision: r.BaseContentRevision,
		Role: r.Role, ResourceId: r.ResourceId,
	}); status.Code(err) != codes.InvalidArgument {
		t.Fatalf("out-of-range inspection revision: %v", err)
	}
	r.BaseContentRevision = 0
	r.Confirmed = false
	if _, err := f.service.SetLocalAppPersonaMediaAccess(ctx, r); status.Code(err) != codes.InvalidArgument || len(owner.reviewed) != 0 {
		t.Fatal("unconfirmed condition reached the account owner")
	}
	r.Confirmed = true
	if _, err := f.service.SetLocalAppPersonaMediaAccess(admit(localappop.IngressPersonaMediaInspect), r); status.Code(err) != codes.PermissionDenied {
		t.Fatal("inspection granted write authority")
	}
	for _, generation := range []int32{19, 2147483647} {
		r.ExpectedPublicationGeneration = generation
		response, err := f.service.SetLocalAppPersonaMediaAccess(ctx, r)
		if err != nil || response.GetReceipt().GetReady() || response.GetReceipt().PublicationGeneration != nil || response.GetReceipt().GetDeliveryState() != "PUBLISHING" {
			t.Fatalf("incorrect pending receipt %v %v", response, err)
		}
		r.DeliveryAccess, r.ExpectedAccess = r.ExpectedAccess, r.DeliveryAccess
	}
	if len(owner.reviewed) != 2 || owner.reviewed[0] != 19 || owner.reviewed[1] != 2147483647 {
		t.Fatalf("wrong generations %v", owner.reviewed)
	}
}
