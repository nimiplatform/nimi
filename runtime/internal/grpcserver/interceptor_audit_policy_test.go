package grpcserver

import (
	"context"
	"strings"
	"testing"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"google.golang.org/grpc"
	"google.golang.org/grpc/metadata"
	"google.golang.org/protobuf/encoding/protojson"
)

type sensitiveAuditTestServerStream struct {
	grpc.ServerStream
	ctx     context.Context
	reqMsg  any
	sentMsg []any
}

func (s *sensitiveAuditTestServerStream) Context() context.Context {
	return s.ctx
}

func (s *sensitiveAuditTestServerStream) RecvMsg(m any) error {
	return nil
}

func (s *sensitiveAuditTestServerStream) SendMsg(m any) error {
	s.sentMsg = append(s.sentMsg, m)
	return nil
}

func TestScenarioJobSubscriptionsAreSensitiveAuditReadsWithoutTranscriptBody(t *testing.T) {
	methods := []struct {
		fullMethod string
		eventMsg   any
	}{
		{
			fullMethod: "/nimi.runtime.v1.RuntimeAiService/SubscribeScenarioJobEvents",
			eventMsg: &runtimev1.ScenarioJobEvent{
				Job: &runtimev1.ScenarioJob{
					JobId:        "job-sensitive-1",
					ReasonDetail: "private-transcript-sentinel-should-not-persist",
					Artifacts: []*runtimev1.ScenarioArtifact{{
						ArtifactId: "art-1",
						MimeType:   "text/plain",
						Bytes:      []byte("SECRET_TRANSCRIPT_BODY_NEVER_AUDIT_PERSIST"),
					}},
				},
			},
		},
		{
			fullMethod: "/nimi.runtime.v1.RuntimeAiService/SubscribeLocalAppScenarioJobEvents",
			eventMsg: &runtimev1.LocalAppScenarioJobEvent{
				Job: &runtimev1.LocalAppScenarioJob{
					JobId:        "job-sensitive-local-app-1",
					ReasonDetail: "private-local-app-transcript-sentinel",
				},
			},
		},
	}

	for _, tc := range methods {
		t.Run(tc.fullMethod, func(t *testing.T) {
			if _, ordinary := ordinaryAuditStreamReads[tc.fullMethod]; ordinary {
				t.Fatalf("%s must NOT be in ordinaryAuditStreamReads", tc.fullMethod)
			}
			if _, sensitive := sensitiveAuditReads[tc.fullMethod]; !sensitive {
				t.Fatalf("%s MUST be in sensitiveAuditReads", tc.fullMethod)
			}
			if !requiresDurableAudit(tc.fullMethod, true, ordinaryAuditStreamReads) {
				t.Fatalf("requiresDurableAudit(%s, success=true) = false, want true", tc.fullMethod)
			}

			backend, store := openCountingDurableAuditStore(t, 64, 64)
			interceptor := newStreamAuditInterceptor(store)
			ctx := metadata.NewIncomingContext(context.Background(), metadata.Pairs(
				"x-nimi-app-id", "app.sensitive-audit",
				"x-nimi-caller-kind", "desktop-core",
				"x-nimi-caller-id", "desktop-main",
				"x-nimi-trace-id", "trace-sensitive-sub",
			))
			stream := &sensitiveAuditTestServerStream{ctx: ctx}
			err := interceptor(nil, stream, &grpc.StreamServerInfo{
				FullMethod:     tc.fullMethod,
				IsServerStream: true,
			}, func(_ any, ss grpc.ServerStream) error {
				return ss.SendMsg(tc.eventMsg)
			})
			if err != nil {
				t.Fatalf("stream interceptor(%s) returned error: %v", tc.fullMethod, err)
			}

			if gotRows := countDurableAuditRows(t, backend.DB()); gotRows != 1 {
				t.Fatalf("durable audit row count for successful %s = %d, want 1", tc.fullMethod, gotRows)
			}
			if writes := backend.writeTx.Load(); writes != 1 {
				t.Fatalf("durable WriteTx count for successful %s = %d, want 1", tc.fullMethod, writes)
			}

			eventsResp, err := store.ListEvents(&runtimev1.ListAuditEventsRequest{PageSize: 10})
			if err != nil {
				t.Fatalf("ListEvents: %v", err)
			}
			if len(eventsResp.GetEvents()) != 1 {
				t.Fatalf("listed audit events = %d, want 1", len(eventsResp.GetEvents()))
			}
			rawEvent, err := protojson.Marshal(eventsResp.GetEvents()[0])
			if err != nil {
				t.Fatalf("marshal audit event: %v", err)
			}
			text := string(rawEvent)
			if !strings.Contains(text, tc.fullMethod) {
				t.Fatalf("audit record missing grpc_method %q: %s", tc.fullMethod, text)
			}
			for _, forbidden := range []string{
				"SECRET_TRANSCRIPT_BODY_NEVER_AUDIT_PERSIST",
				"private-transcript-sentinel-should-not-persist",
				"private-local-app-transcript-sentinel",
			} {
				if strings.Contains(text, forbidden) {
					t.Fatalf("audit record persisted transcript/job body %q: %s", forbidden, text)
				}
			}
		})
	}
}
