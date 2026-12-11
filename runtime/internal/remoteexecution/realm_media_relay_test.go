package remoteexecution

import (
	"bytes"
	"context"
	"crypto/sha256"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"testing"

	realmv1 "github.com/nimiplatform/nimi/runtime/gen/realm/v1"
	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
	"github.com/nimiplatform/nimi/runtime/internal/mediacustody"
	"github.com/nimiplatform/nimi/runtime/internal/nimillm"
)

type relayTestMedia struct {
	mediacustody.ResolvedMedia
	item mediacustody.CapturedInput
	body []byte
}

func (m relayTestMedia) ByRole(role mediacustody.Role) []mediacustody.CapturedInput {
	if role == m.item.Role {
		return []mediacustody.CapturedInput{m.item}
	}
	return nil
}
func (m relayTestMedia) Open(context.Context, mediacustody.CapturedInput) (io.ReadCloser, error) {
	return io.NopCloser(bytes.NewReader(m.body)), nil
}

type relayTestAccount struct {
	url   string
	calls []string
}

func (a *relayTestAccount) PrepareAIInputStaging(_ context.Context, _ string, in realmv1.PrepareAiInputStagingDto) (realmv1.PreparedAiInputsDto, error) {
	a.calls = append(a.calls, "prepare")
	return realmv1.PreparedAiInputsDto{Items: []realmv1.PreparedAiInputDto{{ContentIndex: in.Items[0].ContentIndex, LeaseId: "lease", UploadUrl: a.url}}}, nil
}
func (a *relayTestAccount) FinalizeAIInputStaging(context.Context, string, realmv1.AiInputLeaseSetDto) (realmv1.ReadyAiInputsDto, error) {
	a.calls = append(a.calls, "finalize")
	return realmv1.ReadyAiInputsDto{Items: []realmv1.ReadyAiInputDto{{LeaseId: "lease", DownloadUrl: "https://relay.example/ready"}}}, nil
}
func (a *relayTestAccount) ReleaseAIInputStaging(context.Context, string, realmv1.AiInputLeaseSetDto) (realmv1.ReleasedAiInputsDto, error) {
	a.calls = append(a.calls, "release")
	return realmv1.ReleasedAiInputsDto{Items: []realmv1.ReleasedAiInputDto{{LeaseId: "lease", State: "deleted"}}}, nil
}

func TestRelayOnlyUsesCloudAndRecordsLeaseBeforePUT(t *testing.T) {
	body := []byte("owned bytes")
	media := relayTestMedia{body: body, item: mediacustody.CapturedInput{Role: mediacustody.RoleReference, MediaKind: mediacustody.MediaKindVideo, SourceKind: mediacustody.SourceKindArtifact, SizeBytes: int64(len(body)), MIMEType: "video/mp4", SHA256: fmt.Sprintf("%x", sha256.Sum256(body))}}
	journal := make(chan nimillm.StagedInputRecord, 3)
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		select {
		case first := <-journal:
			if first.PutComplete || first.StagingID != "lease" {
				t.Error("unexpected initial lease receipt")
			}
		default:
			t.Error("PUT preceded receipt")
		}
		got, err := io.ReadAll(r.Body)
		if err != nil || !bytes.Equal(got, body) || r.ContentLength != int64(len(body)) || r.Header.Get("Authorization") != "" {
			t.Error("unexpected R2 transfer")
		}
		w.WriteHeader(200)
	}))
	defer server.Close()
	client := &relayTestAccount{url: server.URL}
	host := &ProviderMediaHost{relay: client}
	audit := MediaDispatchAudit{AccountID: "account", AppID: "app", JobID: "job", Route: runtimev1.RoutePolicy_ROUTE_POLICY_CLOUD, RoutePolicy: runtimev1.RoutePolicyConstraint_ROUTE_POLICY_CONSTRAINT_LOCAL_ONLY}
	surface := nimillm.NewDashScopeVideoDialect().Surface(nil)
	record := func(r nimillm.StagedInputRecord) error { journal <- r; return nil }
	_, _, err := host.prepareRelayInputs(context.Background(), audit, surface, media, record)
	if reason, ok := grpcerr.ExtractReasonCode(err); !ok || reason != runtimev1.ReasonCode_AI_ROUTE_UNSUPPORTED || len(client.calls) != 0 {
		t.Fatalf("LOCAL_ONLY escaped: %v %v", err, client.calls)
	}
	audit.RoutePolicy = runtimev1.RoutePolicyConstraint_ROUTE_POLICY_CONSTRAINT_UNSPECIFIED
	urls, records, err := host.prepareRelayInputs(context.Background(), audit, surface, media, record)
	if err != nil || urls[0] != "https://relay.example/ready" || len(records) != 1 || !records[0].PutComplete {
		t.Fatalf("prepare failed: %v", err)
	}
	if res := host.CleanupRelayInputs(context.Background(), audit, records); res.State != "deleted" || res.Scope != "realm_relay" {
		t.Fatalf("release: %+v", res)
	}
}
