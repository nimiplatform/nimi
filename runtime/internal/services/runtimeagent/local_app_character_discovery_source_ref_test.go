package runtimeagent

import (
	"context"
	"errors"
	"testing"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/localappop"
	accountservice "github.com/nimiplatform/nimi/runtime/internal/services/account"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"
	"google.golang.org/protobuf/proto"
)

type stubRealmCharacterDiscoveryReader struct {
	listCalls int
	getCalls  int
	gotAcct   string
	gotRef    accountservice.RealmSourceMaterializationSourceRefV3
	item      accountservice.RealmCharacterDiscoveryItem
	getErr    error
}

func (r *stubRealmCharacterDiscoveryReader) ListRealmCharacterSources(context.Context, string, string, string, uint32) (accountservice.RealmCharacterDiscoveryPage, error) {
	r.listCalls++
	return accountservice.RealmCharacterDiscoveryPage{}, nil
}

func (r *stubRealmCharacterDiscoveryReader) GetRealmCharacterSource(_ context.Context, accountID string, ref accountservice.RealmSourceMaterializationSourceRefV3) (accountservice.RealmCharacterDiscoveryItem, error) {
	r.getCalls++
	r.gotAcct = accountID
	r.gotRef = ref
	if r.getErr != nil {
		return accountservice.RealmCharacterDiscoveryItem{}, r.getErr
	}
	return r.item, nil
}

func TestListLocalAppCharacterSourcesWithSourceRefReadsExactSource(t *testing.T) {
	svc, _, closeService := openRealmSourceMaterializationServiceTest(t, "world-character")
	defer closeService()
	_, source := realmSourceMaterializationServiceTestRequest(t, "world-character", "source")
	decision := localAppReferenceDecision(0x31, source.Context.OwnerUserId)
	decision.AccountGeneration = 1
	fence := discoveryFence{decision: decision}
	svc.localAppIngressRevalidator = fence

	parsedRef, err := sourceMaterializationRefFromProtoV3(source.SourceRef)
	if err != nil {
		t.Fatal(err)
	}
	accountRef := accountRealmCharacterPublicAvatarSourceRef(parsedRef)
	avatar := "https://cdn.example.test/exact-avatar.webp"
	reader := &stubRealmCharacterDiscoveryReader{
		item: accountservice.RealmCharacterDiscoveryItem{
			SourceRef:   accountRef,
			DisplayName: "Exact Character",
			Summary:     "Exact public handoff",
			WorldName:   "Exact World",
			Disposition: "Calm",
			Traits:      []string{"Observant"},
			Topics:      []string{"History"},
			AvatarURL:   &avatar,
			Connectable: true,
		},
	}
	svc.SetRealmCharacterDiscoveryReader(reader)

	listCtx, err := fence.AuthorizeLocalAppIngress(context.Background(), localappop.IngressCharacterSourceList)
	if err != nil {
		t.Fatal(err)
	}
	resp, err := svc.ListLocalAppCharacterSources(listCtx, &runtimev1.ListLocalAppCharacterSourcesRequest{
		SourceRef: source.SourceRef,
	})
	if err != nil {
		t.Fatalf("ListLocalAppCharacterSources(source_ref) failed: %v", err)
	}
	if reader.getCalls != 1 || reader.listCalls != 0 || reader.gotAcct != decision.AccountID || reader.gotRef.ID != accountRef.ID || reader.gotRef.SourceHash != accountRef.SourceHash {
		t.Fatalf("unexpected reader calls: get=%d list=%d acct=%q ref=%+v", reader.getCalls, reader.listCalls, reader.gotAcct, reader.gotRef)
	}
	if resp.GetNextCursor() != "" || len(resp.GetItems()) != 1 {
		t.Fatalf("unexpected exact lookup response: %+v", resp)
	}
	item := resp.GetItems()[0]
	if !proto.Equal(item.GetSourceRef(), source.SourceRef) ||
		item.GetDisplayName() != "Exact Character" ||
		item.GetSummary() != "Exact public handoff" ||
		item.GetWorldName() != "Exact World" ||
		item.GetDisposition() != "Calm" ||
		item.GetAvatarUrl() != avatar ||
		len(item.GetTraits()) != 1 || item.GetTraits()[0] != "Observant" ||
		len(item.GetTopics()) != 1 || item.GetTopics()[0] != "History" ||
		!item.GetConnectable() ||
		item.GetExistingPartner() != nil {
		t.Fatalf("unexpected projected item: %+v", item)
	}

	// Connecting the exact character exposes ExistingPartner on subsequent exact lookup.
	connectCtx, err := fence.AuthorizeLocalAppIngress(context.Background(), localappop.IngressCharacterSourceConnect)
	if err != nil {
		t.Fatal(err)
	}
	connected, err := svc.ConnectLocalAppCharacterSource(connectCtx, &runtimev1.ConnectLocalAppCharacterSourceRequest{
		SourceRef: source.SourceRef,
		RequestId: "connect-exact-1",
	})
	if err != nil || connected.GetPartner() == nil {
		t.Fatalf("ConnectLocalAppCharacterSource failed: %+v %v", connected, err)
	}
	afterConnect, err := svc.ListLocalAppCharacterSources(listCtx, &runtimev1.ListLocalAppCharacterSourcesRequest{
		SourceRef: source.SourceRef,
	})
	if err != nil || len(afterConnect.GetItems()) != 1 || afterConnect.GetItems()[0].GetExistingPartner() == nil {
		t.Fatalf("expected existing partner on exact lookup after connect, got %+v %v", afterConnect, err)
	}
	if !proto.Equal(afterConnect.GetItems()[0].GetExistingPartner(), connected.GetPartner()) {
		t.Fatalf("existing partner mismatch: got %+v want %+v", afterConnect.GetItems()[0].GetExistingPartner(), connected.GetPartner())
	}

	// Exact reader failure fails closed as Unavailable.
	reader.getErr = errors.New("realm unavailable")
	if _, err := svc.ListLocalAppCharacterSources(listCtx, &runtimev1.ListLocalAppCharacterSourcesRequest{
		SourceRef: source.SourceRef,
	}); status.Code(err) != codes.Unavailable {
		t.Fatalf("expected Unavailable on exact reader error, got %v", err)
	}
}

func TestListLocalAppCharacterSourcesRejectsCombinedSourceRefAndCatalogParams(t *testing.T) {
	svc, _, closeService := openRealmSourceMaterializationServiceTest(t, "world-character")
	defer closeService()
	_, source := realmSourceMaterializationServiceTestRequest(t, "world-character", "source")
	decision := localAppReferenceDecision(0x31, source.Context.OwnerUserId)
	decision.AccountGeneration = 1
	fence := discoveryFence{decision: decision}
	svc.localAppIngressRevalidator = fence

	reader := &stubRealmCharacterDiscoveryReader{}
	svc.SetRealmCharacterDiscoveryReader(reader)

	ctx, err := fence.AuthorizeLocalAppIngress(context.Background(), localappop.IngressCharacterSourceList)
	if err != nil {
		t.Fatal(err)
	}

	cases := []struct {
		name string
		req  *runtimev1.ListLocalAppCharacterSourcesRequest
	}{
		{
			name: "source_ref with query",
			req: &runtimev1.ListLocalAppCharacterSourcesRequest{
				SourceRef: source.SourceRef,
				Query:     "alice",
			},
		},
		{
			name: "source_ref with cursor",
			req: &runtimev1.ListLocalAppCharacterSourcesRequest{
				SourceRef: source.SourceRef,
				Cursor:    "cursor-1",
			},
		},
		{
			name: "source_ref with page_size",
			req: &runtimev1.ListLocalAppCharacterSourcesRequest{
				SourceRef: source.SourceRef,
				PageSize:  10,
			},
		},
		{
			name: "source_ref with all catalog params",
			req: &runtimev1.ListLocalAppCharacterSourcesRequest{
				SourceRef: source.SourceRef,
				Query:     "alice",
				Cursor:    "cursor-1",
				PageSize:  10,
			},
		},
		{
			name: "malformed empty source_ref",
			req: &runtimev1.ListLocalAppCharacterSourcesRequest{
				SourceRef: &runtimev1.CharacterSourceRefV3{},
			},
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if _, err := svc.ListLocalAppCharacterSources(ctx, tc.req); status.Code(err) != codes.InvalidArgument {
				t.Fatalf("expected InvalidArgument for %s, got %v", tc.name, err)
			}
		})
	}
	if reader.getCalls != 0 || reader.listCalls != 0 {
		t.Fatalf("rejected exact queries invoked reader: get=%d list=%d", reader.getCalls, reader.listCalls)
	}
}
