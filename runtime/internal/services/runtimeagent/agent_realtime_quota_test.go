package runtimeagent

import (
	"context"
	"io"
	"log/slog"
	"net/http"
	"path/filepath"
	"sync/atomic"
	"testing"
	"time"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/aicapabilities"
	"github.com/nimiplatform/nimi/runtime/internal/aiconfig"
	"github.com/nimiplatform/nimi/runtime/internal/aidiagnostic"
	"github.com/nimiplatform/nimi/runtime/internal/config"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
	"github.com/nimiplatform/nimi/runtime/internal/nimillm"
	"github.com/nimiplatform/nimi/runtime/internal/remoteexecution"
	accountservice "github.com/nimiplatform/nimi/runtime/internal/services/account"
	"github.com/nimiplatform/nimi/runtime/internal/services/ai"
	"github.com/nimiplatform/nimi/runtime/internal/services/connector"
)

type agentRealtimeFixtureSocket struct {
	events   chan []byte
	sent     chan []byte
	writeErr error
	closed   atomic.Int32
}

func (p *agentRealtimeFixtureSocket) Events() <-chan []byte { return p.events }
func (p *agentRealtimeFixtureSocket) Errors() <-chan error  { return nil }
func (p *agentRealtimeFixtureSocket) Send(ctx context.Context, frame []byte) error {
	if p.sent != nil {
		select {
		case p.sent <- frame:
		case <-ctx.Done():
			return ctx.Err()
		}
	}
	return p.writeErr
}
func (p *agentRealtimeFixtureSocket) Close() error { p.closed.Add(1); return nil }

type agentRealtimeFixture struct {
	ctx            context.Context
	svc            *Service
	decision       accountservice.LocalAppCallerDecision
	handle, anchor string
	dials          atomic.Int32
}

// Use the production protected AI service with a fixture Connector and an in-memory media transport.
func newAgentRealtimeFixture(t *testing.T, socket *agentRealtimeFixtureSocket) *agentRealtimeFixture {
	t.Helper()
	svc := newRuntimeAgentServiceForPublicChatTest(t)
	decision := localAppConversationDecision(accountservice.LocalAppOperationAgentRealtimeOpen, 0x61, "user-1")
	ctx, cancel := context.WithTimeout(accountservice.ContextWithAuthorizedLocalAppDecision(t.Context(), decision), 10*time.Second)
	t.Cleanup(cancel)
	agent := testRuntimeAgentLocalRef("agent-alpha")
	handle := mintLocalAppAgentHandle(decision, agent)
	anchor := openPublicChatTestAnchor(t, svc, "agent-alpha", decision.AppID, decision.AccountID)
	connectors := connector.NewConnectorStoreWithMemorySecrets(t.TempDir())
	rec, err := connectors.Create(connector.ConnectorRecord{
		ConnectorID: "fixture-realtime", Kind: runtimev1.ConnectorKind_CONNECTOR_KIND_REMOTE_MANAGED,
		OwnerType: runtimev1.ConnectorOwnerType_CONNECTOR_OWNER_TYPE_REALM_USER, OwnerID: decision.AccountID,
		Provider: "openai", Endpoint: "https://api.openai.com/v1", Label: "Test", Status: runtimev1.ConnectorStatus_CONNECTOR_STATUS_ACTIVE,
	}, "fixture-key")
	if err != nil {
		t.Fatal(err)
	}
	executor, err := ai.NewProtected(slog.New(slog.NewTextHandler(io.Discard, nil)), nil, connectors, config.Config{LocalStatePath: filepath.Join(t.TempDir(), "state.json")})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		drainCtx, stop := context.WithTimeout(context.Background(), 5*time.Second)
		defer stop()
		if err := executor.DrainRuntimeJobs(drainCtx); err != nil {
			t.Error(err)
		}
	})
	store := aiconfig.NewMemoryStore()
	owner := aiconfig.LocalAgentSubsystemOwner()
	_, revision, _, err := store.Get(ctx, decision.AccountID, owner)
	if err != nil {
		t.Fatal(err)
	}
	_, _, committed, err := store.Overwrite(ctx, decision.AccountID, revision, &runtimev1.AIConfig{
		Owner: owner, Capabilities: []*runtimev1.AIConfigCapabilityIntent{{
			CapabilityContract: aicapabilities.RealtimeInteract,
			Route: &runtimev1.AIConfigCapabilityIntent_Cloud{Cloud: &runtimev1.AIConfigCloudIntent{
				ConnectorRef: rec.ConnectorID, Target: &runtimev1.CloudModelTarget{
					Provider: "openai", ModelId: "gpt-realtime-2.1-mini", WireDialect: nimillm.DialectOpenAIRealtimeWS,
					TargetSource: runtimev1.CloudModelTargetSource_CLOUD_MODEL_TARGET_SOURCE_CATALOG,
				},
			}},
		}},
	})
	if err != nil || !committed {
		t.Fatalf("fixture configuration: %v", err)
	}
	executor.SetAIConfigStore(store)
	svc.SetAIConfigStore(store)
	svc.SetAgentRealtimeAIExecutor(executor)

	call := &agentRealtimeFixture{ctx: ctx, svc: svc, decision: decision, handle: handle, anchor: anchor}
	executor.SetRemoteRealtimeDial(func(context.Context, string, http.Header) (remoteexecution.RealtimeSession, error) {
		call.dials.Add(1)
		return socket, nil
	})
	return call
}

func (c *agentRealtimeFixture) client(t *testing.T, op accountservice.LocalAppOperation) runtimev1.RuntimeAgentServiceClient {
	t.Helper()
	d := c.decision
	d.Operation = op
	return authorizedAgentFixtureClient(t, c.svc, accountservice.ContextWithAuthorizedLocalAppDecision(c.ctx, d))
}

func (c *agentRealtimeFixture) open(t *testing.T) (*runtimev1.OpenLocalAppAgentRealtimeResponse, error) {
	t.Helper()
	return c.client(t, accountservice.LocalAppOperationAgentRealtimeOpen).OpenLocalAppAgentRealtime(c.ctx, &runtimev1.OpenLocalAppAgentRealtimeRequest{
		AgentHandle: c.handle, ConversationAnchorId: &c.anchor, TurnDetection: runtimev1.AiRealtimeTurnDetectionMode_AI_REALTIME_TURN_DETECTION_MODE_MANUAL,
		InputAudio: &runtimev1.AiRealtimeAudioFormat{Codec: runtimev1.AiRealtimeAudioCodec_AI_REALTIME_AUDIO_CODEC_PCM_S16LE,
			SampleRateHz: 16000, ChannelCount: 1, FrameDurationMs: 20, MaximumFrameBytes: 640},
	})

}
func TestAgentRealtimeOpenQuotaHintReachesClient(t *testing.T) {
	const hint = "replenish_provider_balance_or_adjust_quota"
	for _, tc := range []struct {
		name, frame, upstreamCode string
		writeErr                  error
		quota                     bool
	}{
		{"write_open", `{"type":"error","error":{"type":"insufficient_quota","code":"credit_balance_exhausted"}}`, "credit_balance_exhausted", io.ErrClosedPipe, true},
		{"wait_ready", `{"type":"error","error":{"code":"credit_balance_exhausted"}}`, "credit_balance_exhausted", nil, true},
		{"quota_code", `{"type":"error","error":{"code":"insufficient_quota"}}`, "insufficient_quota", nil, true},
		{"quota_type", `{"type":"error","error":{"type":"insufficient_quota"}}`, "insufficient_quota", nil, true},
		{"code_precedes_type", `{"type":"error","error":{"type":"insufficient_quota","code":"rate_limit_exceeded"}}`, "rate_limit_exceeded", nil, false},
		{"rate_limit", `{"type":"error","error":{"code":"rate_limit_exceeded","message":"credit_balance_exhausted"}}`, "rate_limit_exceeded", nil, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			socket := &agentRealtimeFixtureSocket{events: make(chan []byte, 1), writeErr: tc.writeErr}
			socket.events <- []byte(tc.frame)
			call := newAgentRealtimeFixture(t, socket)
			reply, err := call.open(t)
			reason, _ := grpcerr.ExtractReasonCode(err)
			meta, _ := grpcerr.ExtractReasonMetadata(err)
			diag, _ := aidiagnostic.Extract(err)
			wantRetryable := "true"
			if tc.quota {
				wantRetryable = "false"
			}
			if reply != nil || call.dials.Load() != 1 || socket.closed.Load() != 1 || reason != runtimev1.ReasonCode_AI_PROVIDER_RATE_LIMITED ||
				(meta["action_hint"] == hint) != tc.quota || meta["retryable"] != wantRetryable || diag.Retryable == tc.quota || diag.UpstreamCode != tc.upstreamCode {
				t.Fatalf("reason=%v action=%q retryable=%q diagRetryable=%v code=%q dials=%d closes=%d", reason, meta["action_hint"], meta["retryable"], diag.Retryable, diag.UpstreamCode, call.dials.Load(), socket.closed.Load())
			}
		})
	}
}
