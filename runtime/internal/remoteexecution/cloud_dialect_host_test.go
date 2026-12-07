package remoteexecution

import (
	"context"
	"net/http"
	"net/http/httptest"
	"testing"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/aicapabilities"
	"github.com/nimiplatform/nimi/runtime/internal/nimillm"
	"github.com/nimiplatform/nimi/runtime/internal/services/connector"
)

func TestBuildDialectTargetAuthPrecedenceAndDefaultHeaderFallback(t *testing.T) {
	t.Run("anthropic oauth managed beats quirks api key header", func(t *testing.T) {
		var gotAuth, gotAPIKey string
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			gotAuth = r.Header.Get("Authorization")
			gotAPIKey = r.Header.Get("x-api-key")
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(`{"id":"msg_1","type":"message","role":"assistant","model":"claude-sonnet-5-5","content":[{"type":"text","text":"ok"}],"stop_reason":"end_turn","usage":{"input_tokens":1,"output_tokens":1}}`))
		}))
		defer srv.Close()

		dt := buildDialectTarget(
			connector.ConnectorRecord{
				Provider: "anthropic",
				AuthKind: runtimev1.ConnectorAuthKind_CONNECTOR_AUTH_KIND_OAUTH_MANAGED,
			},
			CloudDialectTarget{
				ProviderID: "anthropic",
				ModelID:    "claude-sonnet-5-5",
				Dialect:    nimillm.DialectAnthropicMessages,
				Capability: aicapabilities.TextGenerate,
				Quirks:     connector.DialectQuirksForTarget("anthropic", nimillm.DialectAnthropicMessages, "claude-sonnet-5-5"),
			},
			&nimillm.RemoteTarget{
				Endpoint:      srv.URL,
				APIKey:        "oauth-access-token",
				AllowLoopback: true,
			},
		)
		if dt.AuthKind != nimillm.AuthKindOAuthBearer {
			t.Fatalf("AuthKind = %q, want %q", dt.AuthKind, nimillm.AuthKindOAuthBearer)
		}
		d := nimillm.NewAnthropicMessagesDialect()
		if _, err := d.GenerateSync(context.Background(), dt, &nimillm.TextRequest{
			Messages: []nimillm.TextMessage{{Role: "user", Parts: []nimillm.TextContentPart{{Kind: nimillm.TextContentPartKindText, Text: "hi"}}}},
		}, nil); err != nil {
			t.Fatalf("GenerateSync: %v", err)
		}
		if gotAuth != "Bearer oauth-access-token" || gotAPIKey != "" {
			t.Fatalf("headers auth=%q x-api-key=%q, want Bearer and empty x-api-key", gotAuth, gotAPIKey)
		}
	})

	t.Run("anthropic oauth token prefix beats quirks api key header even with api key auth kind", func(t *testing.T) {
		dt := buildDialectTarget(
			connector.ConnectorRecord{
				Provider: "anthropic",
				AuthKind: runtimev1.ConnectorAuthKind_CONNECTOR_AUTH_KIND_API_KEY,
			},
			CloudDialectTarget{
				ProviderID: "anthropic",
				ModelID:    "claude-sonnet-5-5",
				Dialect:    nimillm.DialectAnthropicMessages,
				Capability: aicapabilities.TextGenerate,
				Quirks:     connector.DialectQuirksForTarget("anthropic", nimillm.DialectAnthropicMessages, "claude-sonnet-5-5"),
			},
			&nimillm.RemoteTarget{
				Endpoint: "https://api.anthropic.com",
				APIKey:   "sk-ant-oat01-secret",
			},
		)
		if dt.AuthKind != nimillm.AuthKindOAuthBearer {
			t.Fatalf("AuthKind = %q, want %q", dt.AuthKind, nimillm.AuthKindOAuthBearer)
		}
	})

	t.Run("anthropic standard api key uses x-api-key header", func(t *testing.T) {
		dt := buildDialectTarget(
			connector.ConnectorRecord{
				Provider: "anthropic",
				AuthKind: runtimev1.ConnectorAuthKind_CONNECTOR_AUTH_KIND_API_KEY,
			},
			CloudDialectTarget{
				ProviderID: "anthropic",
				ModelID:    "claude-sonnet-5-5",
				Dialect:    nimillm.DialectAnthropicMessages,
				Capability: aicapabilities.TextGenerate,
				Quirks:     connector.DialectQuirksForTarget("anthropic", nimillm.DialectAnthropicMessages, "claude-sonnet-5-5"),
			},
			&nimillm.RemoteTarget{
				Endpoint: "https://api.anthropic.com",
				APIKey:   "sk-ant-api03-secret",
			},
		)
		if dt.AuthKind != nimillm.AuthKindAPIKeyHeader {
			t.Fatalf("AuthKind = %q, want %q", dt.AuthKind, nimillm.AuthKindAPIKeyHeader)
		}
	})

	t.Run("dialect default api key headers respected when quirks leave header unspecified", func(t *testing.T) {
		for _, tc := range []struct {
			provider   string
			dialect    string
			capability string
			headerName string
			exec       func(ctx context.Context, dt nimillm.DialectTarget) error
		}{
			{
				provider:   "azure_speech",
				dialect:    nimillm.DialectAzureSpeechTTS,
				capability: aicapabilities.AudioSynthesize,
				headerName: "Ocp-Apim-Subscription-Key",
				exec: func(ctx context.Context, dt nimillm.DialectTarget) error {
					_, err := nimillm.NewAzureSpeechTTSDialect().Synthesize(ctx, dt, &nimillm.SpeechRequest{
						Text:        "hello",
						VoiceRef:    "en-US-JennyNeural",
						AudioFormat: "pcm",
					}, nil)
					return err
				},
			},
			{
				provider:   "loudly",
				dialect:    nimillm.DialectLoudlyMusic,
				capability: aicapabilities.MusicGenerate,
				headerName: "API-KEY",
				exec: func(ctx context.Context, dt nimillm.DialectTarget) error {
					_, err := nimillm.NewLoudlyMusicDialect().GenerateMusic(ctx, dt, &nimillm.MusicRequest{
						Prompt: "ambient synth",
					}, nil)
					return err
				},
			},
			{
				provider:   "worldlabs",
				dialect:    nimillm.DialectWorldLabsWorlds,
				capability: aicapabilities.WorldGenerate,
				headerName: "WLT-Api-Key",
				exec: func(ctx context.Context, dt nimillm.DialectTarget) error {
					_, err := nimillm.NewWorldLabsWorldsDialect().SubmitWorld(ctx, dt, &nimillm.WorldRequest{
						Prompt: "cozy room",
					}, nil)
					return err
				},
			},
		} {
			t.Run(tc.provider, func(t *testing.T) {
				var gotCustom, gotAuth string
				srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
					gotCustom = r.Header.Get(tc.headerName)
					gotAuth = r.Header.Get("Authorization")
					w.WriteHeader(http.StatusBadRequest)
					_, _ = w.Write([]byte(`{"error":{"message":"stop after header inspection"}}`))
				}))
				defer srv.Close()

				dt := buildDialectTarget(
					connector.ConnectorRecord{
						Provider: tc.provider,
						AuthKind: runtimev1.ConnectorAuthKind_CONNECTOR_AUTH_KIND_API_KEY,
					},
					CloudDialectTarget{
						ProviderID: tc.provider,
						ModelID:    "test-model",
						Dialect:    tc.dialect,
						Capability: tc.capability,
					},
					&nimillm.RemoteTarget{
						Endpoint:      srv.URL,
						APIKey:        "secret-" + tc.provider,
						AllowLoopback: true,
					},
				)
				if dt.AuthKind != nimillm.AuthKindUnspecified {
					t.Fatalf("%s AuthKind = %q, want unspecified", tc.provider, dt.AuthKind)
				}
				_ = tc.exec(context.Background(), dt)
				if gotCustom != "secret-"+tc.provider || gotAuth != "" {
					t.Fatalf("%s headers %s=%q Authorization=%q, want secret in %s and empty Authorization", tc.provider, tc.headerName, gotCustom, gotAuth, tc.headerName)
				}
			})
		}
	})
}

func TestBuildDialectTargetUsesFrozenQuirksAndNeverRebuildsEmptyBinding(t *testing.T) {
	t.Run("uses frozen target quirks without re-querying live catalog", func(t *testing.T) {
		// Use a real dashscope.voice CosyVoice model where live catalog returns
		// voice_contract=cosyvoice, and pass distinct frozen quirks to prove
		// buildDialectTarget consumes ONLY target.Quirks and never queries live catalog.
		liveQuirks := connector.DialectQuirksForTarget("dashscope", nimillm.DialectDashScopeVoice, "cosyvoice-v3.5-plus")
		if liveQuirks == nil || liveQuirks.Values["voice_contract"] != "cosyvoice" {
			t.Fatalf("expected live catalog quirks for cosyvoice-v3.5-plus to include voice_contract=cosyvoice, got %+v", liveQuirks)
		}
		frozenQuirks := &nimillm.DialectQuirks{
			Values: map[string]string{"voice_contract": "frozen-snapshot-contract"},
		}
		dt := buildDialectTarget(
			connector.ConnectorRecord{
				Provider: "dashscope",
				AuthKind: runtimev1.ConnectorAuthKind_CONNECTOR_AUTH_KIND_API_KEY,
			},
			CloudDialectTarget{
				ProviderID: "dashscope",
				ModelID:    "cosyvoice-v3.5-plus",
				Dialect:    nimillm.DialectDashScopeVoice,
				Capability: aicapabilities.VoiceCreate,
				Quirks:     frozenQuirks,
			},
			&nimillm.RemoteTarget{
				Endpoint: "https://dashscope.aliyuncs.com/compatible-mode/v1",
				APIKey:   "ds-secret",
			},
		)
		if dt.Quirks == nil || dt.Quirks.Values["voice_contract"] != "frozen-snapshot-contract" {
			t.Fatalf("buildDialectTarget Quirks = %+v, want frozen-snapshot-contract", dt.Quirks)
		}
		// Mutating original frozenQuirks after buildDialectTarget must not alias dt.Quirks.
		frozenQuirks.Values["voice_contract"] = "mutated"
		if dt.Quirks.Values["voice_contract"] != "frozen-snapshot-contract" {
			t.Fatalf("buildDialectTarget aliased target.Quirks: got %+v", dt.Quirks)
		}

		// Passing nil target.Quirks must NOT fall back to querying live catalog either.
		dtNil := buildDialectTarget(
			connector.ConnectorRecord{
				Provider: "dashscope",
				AuthKind: runtimev1.ConnectorAuthKind_CONNECTOR_AUTH_KIND_API_KEY,
			},
			CloudDialectTarget{
				ProviderID: "dashscope",
				ModelID:    "cosyvoice-v3.5-plus",
				Dialect:    nimillm.DialectDashScopeVoice,
				Capability: aicapabilities.VoiceCreate,
				Quirks:     nil,
			},
			&nimillm.RemoteTarget{
				Endpoint: "https://dashscope.aliyuncs.com/compatible-mode/v1",
				APIKey:   "ds-secret",
			},
		)
		if dtNil.Quirks != nil {
			t.Fatalf("buildDialectTarget with nil target.Quirks re-queried live catalog: got %+v", dtNil.Quirks)
		}
	})

	t.Run("empty target BindingID is not rebuilt from remoteTarget Azure or Bedrock fields", func(t *testing.T) {
		azureDT := buildDialectTarget(
			connector.ConnectorRecord{Provider: "azure"},
			CloudDialectTarget{
				ProviderID: "azure",
				ModelID:    "gpt-6.1-sol",
				Dialect:    nimillm.DialectOpenAIResponses,
				BindingID:  "",
			},
			&nimillm.RemoteTarget{
				Endpoint:            "https://example.openai.azure.com/openai/v1",
				APIKey:              "az-key",
				AzureDeploymentName: "fallback-deployment-must-not-be-used",
			},
		)
		if azureDT.ProviderBindingID != "" {
			t.Fatalf("azure ProviderBindingID = %q, want empty (no fallback rebuild)", azureDT.ProviderBindingID)
		}

		bedrockDT := buildDialectTarget(
			connector.ConnectorRecord{Provider: "bedrock"},
			CloudDialectTarget{
				ProviderID: "bedrock",
				ModelID:    "amazon.nova-pro-v1:0",
				Dialect:    nimillm.DialectBedrockConverse,
				BindingID:  "",
			},
			&nimillm.RemoteTarget{
				Endpoint:                 "https://bedrock-runtime.us-east-1.amazonaws.com",
				APIKey:                   "br-key",
				BedrockInvocationModelID: "us.amazon.nova-pro-v1:0",
			},
		)
		if bedrockDT.ProviderBindingID != "" {
			t.Fatalf("bedrock ProviderBindingID = %q, want empty (no fallback rebuild)", bedrockDT.ProviderBindingID)
		}
	})
}
