package nimillm

import (
	"bytes"
	"context"
	"errors"
	"io"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/aicapabilities"
	"github.com/nimiplatform/nimi/runtime/internal/aidiagnostic"
)

func TestValidateReceiptBaseAcceptsUnlistedDay0Model(t *testing.T) {
	now := time.Date(2026, 12, 5, 12, 0, 0, 0, time.UTC)

	target := DialectTarget{
		Provider: "runway",
		// Arbitrary brand-new Day-0 model ID never listed in any catalog or allowlist.
		ModelID:     "runway-gen99-unlisted-day0-preview",
		Endpoint:    "https://api.dev.runwayml.com/v1",
		AuthKind:    AuthKindBearer,
		ConnectorID: "conn-runway-1",
	}

	receipt := &AsyncTaskReceipt{
		Version:           AsyncTaskReceiptVersion,
		DialectID:         "runway.video",
		Capability:        aicapabilities.VideoGenerate,
		TaskID:            "task_2026_abc-123",
		QueryPathTemplate: "/v1/tasks/{task_id}",
		EndpointOrigin:    "https://api.dev.runwayml.com",
		BindingOwner:      "conn-runway-1",
		ExpectedMIME:      "video/mp4",
		MaxArtifactBytes:  256 << 20,
		ExpiresAt:         now.Add(15 * time.Minute),
		Extra: map[string]string{
			ReceiptExtraConnectorID: "conn-runway-1",
		},
	}

	if err := ValidateReceiptBaseAt(target, receipt, now); err != nil {
		t.Fatalf("ValidateReceiptBaseAt unexpected error for Day-0 model: %v", err)
	}
	resolved, err := receipt.ResolveQueryPath()
	if err != nil {
		t.Fatalf("ResolveQueryPath unexpected error: %v", err)
	}
	if resolved != "/v1/tasks/task_2026_abc-123" {
		t.Fatalf("ResolveQueryPath = %q, want /v1/tasks/task_2026_abc-123", resolved)
	}

	// Query-parameter placeholder template (e.g. MiniMax / Flux style).
	queryReceipt := receipt.Clone()
	queryReceipt.QueryPathTemplate = "/v1/query/video_generation?task_id={task_id}&mode=poll"
	queryReceipt.TaskID = "id:42-abc"
	if err := ValidateReceiptBaseAt(target, queryReceipt, now); err != nil {
		t.Fatalf("ValidateReceiptBaseAt query template unexpected error: %v", err)
	}
	resolvedQuery, err := queryReceipt.ResolveQueryPath()
	if err != nil {
		t.Fatalf("ResolveQueryPath query unexpected error: %v", err)
	}
	if resolvedQuery != "/v1/query/video_generation?task_id=id%3A42-abc&mode=poll" {
		t.Fatalf("ResolveQueryPath query = %q", resolvedQuery)
	}

	// Default HTTPS port :443 canonicalizes to bare host.
	targetWithDefaultPort := target
	targetWithDefaultPort.Endpoint = "https://API.DEV.RUNWAYML.COM:443/v1"
	if err := ValidateReceiptBaseAt(targetWithDefaultPort, receipt, now); err != nil {
		t.Fatalf("expected case/default-port origin equivalence, got: %v", err)
	}
}

func TestValidateReceiptBaseRejectsTamperingAndInvalidInputs(t *testing.T) {
	now := time.Date(2026, 12, 5, 12, 0, 0, 0, time.UTC)

	baseTarget := DialectTarget{
		Provider:    "kling",
		ModelID:     "kling-v99-day0",
		Endpoint:    "https://api.kling.example/v1",
		AuthKind:    AuthKindBearer,
		ConnectorID: "conn-1",
	}

	validReceipt := func() *AsyncTaskReceipt {
		return &AsyncTaskReceipt{
			Version:           AsyncTaskReceiptVersion,
			DialectID:         "kling.async",
			Capability:        aicapabilities.VideoGenerate,
			TaskID:            "kling-task-001",
			QueryPathTemplate: "/v1/videos/text2video/{task_id}",
			EndpointOrigin:    "https://api.kling.example",
			BindingOwner:      "conn-1",
			ExpectedMIME:      "video/mp4",
			MaxArtifactBytes:  100 << 20,
			ExpiresAt:         now.Add(10 * time.Minute),
		}
	}

	cases := []struct {
		name    string
		mutate  func(t *DialectTarget, r *AsyncTaskReceipt)
		wantErr error
	}{
		{
			name:    "unsupported version 0",
			mutate:  func(_ *DialectTarget, r *AsyncTaskReceipt) { r.Version = 0 },
			wantErr: ErrReceiptVersionInvalid,
		},
		{
			name:    "unsupported version 2",
			mutate:  func(_ *DialectTarget, r *AsyncTaskReceipt) { r.Version = 2 },
			wantErr: ErrReceiptVersionInvalid,
		},
		{
			name:    "empty dialect id",
			mutate:  func(_ *DialectTarget, r *AsyncTaskReceipt) { r.DialectID = "" },
			wantErr: ErrReceiptDialectMismatch,
		},
		{
			name:    "malformed dialect id",
			mutate:  func(_ *DialectTarget, r *AsyncTaskReceipt) { r.DialectID = "Kling/Async" },
			wantErr: ErrReceiptDialectMismatch,
		},
		{
			name:    "non-canonical capability",
			mutate:  func(_ *DialectTarget, r *AsyncTaskReceipt) { r.Capability = "VIDEO.GENERATE" },
			wantErr: ErrInvalidDialectCapability,
		},
		{
			name:    "path traversal in query template",
			mutate:  func(_ *DialectTarget, r *AsyncTaskReceipt) { r.QueryPathTemplate = "/v1/../admin/{task_id}" },
			wantErr: ErrReceiptPathInvalid,
		},
		{
			name:    "percent-encoded traversal in query template",
			mutate:  func(_ *DialectTarget, r *AsyncTaskReceipt) { r.QueryPathTemplate = "/v1/%2e%2e/admin/{task_id}" },
			wantErr: ErrReceiptPathInvalid,
		},
		{
			name:    "scheme injection in query template",
			mutate:  func(_ *DialectTarget, r *AsyncTaskReceipt) { r.QueryPathTemplate = "https://evil.example/v1/{task_id}" },
			wantErr: ErrReceiptPathInvalid,
		},
		{
			name:    "protocol-relative host injection in query template",
			mutate:  func(_ *DialectTarget, r *AsyncTaskReceipt) { r.QueryPathTemplate = "//evil.example/v1/{task_id}" },
			wantErr: ErrReceiptPathInvalid,
		},
		{
			name:    "missing task_id placeholder",
			mutate:  func(_ *DialectTarget, r *AsyncTaskReceipt) { r.QueryPathTemplate = "/v1/videos/static" },
			wantErr: ErrReceiptPathInvalid,
		},
		{
			name:    "unknown placeholder in query template",
			mutate:  func(_ *DialectTarget, r *AsyncTaskReceipt) { r.QueryPathTemplate = "/v1/{host}/{task_id}" },
			wantErr: ErrReceiptPathInvalid,
		},
		{
			name:    "fragment in query template",
			mutate:  func(_ *DialectTarget, r *AsyncTaskReceipt) { r.QueryPathTemplate = "/v1/videos/{task_id}#frag" },
			wantErr: ErrReceiptPathInvalid,
		},
		{
			name:    "backslash in query template",
			mutate:  func(_ *DialectTarget, r *AsyncTaskReceipt) { r.QueryPathTemplate = `/v1\videos/{task_id}` },
			wantErr: ErrReceiptPathInvalid,
		},
		{
			name:    "task id path traversal",
			mutate:  func(_ *DialectTarget, r *AsyncTaskReceipt) { r.TaskID = "../secret" },
			wantErr: ErrReceiptTaskIDInvalid,
		},
		{
			name:    "task id slash injection",
			mutate:  func(_ *DialectTarget, r *AsyncTaskReceipt) { r.TaskID = "id/subpath" },
			wantErr: ErrReceiptTaskIDInvalid,
		},
		{
			name:    "task id query smuggling",
			mutate:  func(_ *DialectTarget, r *AsyncTaskReceipt) { r.TaskID = "id?admin=1" },
			wantErr: ErrReceiptTaskIDInvalid,
		},
		{
			name:    "host mismatch",
			mutate:  func(_ *DialectTarget, r *AsyncTaskReceipt) { r.EndpointOrigin = "https://evil.example" },
			wantErr: ErrReceiptEndpointMismatch,
		},
		{
			name:    "port mismatch",
			mutate:  func(_ *DialectTarget, r *AsyncTaskReceipt) { r.EndpointOrigin = "https://api.kling.example:8443" },
			wantErr: ErrReceiptEndpointMismatch,
		},
		{
			name:    "scheme downgrade mismatch",
			mutate:  func(_ *DialectTarget, r *AsyncTaskReceipt) { r.EndpointOrigin = "http://api.kling.example" },
			wantErr: ErrReceiptEndpointMismatch,
		},
		{
			name:    "path present in endpoint_origin",
			mutate:  func(_ *DialectTarget, r *AsyncTaskReceipt) { r.EndpointOrigin = "https://api.kling.example/v1" },
			wantErr: ErrReceiptEndpointMismatch,
		},
		{
			name:    "userinfo in endpoint_origin",
			mutate:  func(_ *DialectTarget, r *AsyncTaskReceipt) { r.EndpointOrigin = "https://user:pass@api.kling.example" },
			wantErr: ErrReceiptEndpointMismatch,
		},
		{
			name: "http loopback disallowed when AllowLoopback is false",
			mutate: func(tgt *DialectTarget, r *AsyncTaskReceipt) {
				tgt.Endpoint = "http://127.0.0.1:8080/v1"
				tgt.AllowLoopback = false
				r.EndpointOrigin = "http://127.0.0.1:8080"
			},
			wantErr: ErrReceiptEndpointMismatch,
		},
		{
			name:    "missing binding owner",
			mutate:  func(_ *DialectTarget, r *AsyncTaskReceipt) { r.BindingOwner = "" },
			wantErr: ErrReceiptOwnerMissing,
		},
		{
			name:    "whitespace-only binding owner",
			mutate:  func(_ *DialectTarget, r *AsyncTaskReceipt) { r.BindingOwner = "   " },
			wantErr: ErrReceiptOwnerMissing,
		},
		{
			name: "connector id mismatch in extra",
			mutate: func(_ *DialectTarget, r *AsyncTaskReceipt) {
				r.Extra = map[string]string{ReceiptExtraConnectorID: "conn-other"}
			},
			wantErr: ErrReceiptOwnerMissing,
		},
		{
			name:    "expired receipt",
			mutate:  func(_ *DialectTarget, r *AsyncTaskReceipt) { r.ExpiresAt = now.Add(-time.Second) },
			wantErr: ErrReceiptExpired,
		},
		{
			name:    "expired receipt at exact boundary",
			mutate:  func(_ *DialectTarget, r *AsyncTaskReceipt) { r.ExpiresAt = now },
			wantErr: ErrReceiptExpired,
		},
		{
			name:    "invalid expected mime",
			mutate:  func(_ *DialectTarget, r *AsyncTaskReceipt) { r.ExpectedMIME = "not-a-mime" },
			wantErr: ErrInvalidReceipt,
		},
		{
			name:    "negative max_artifact_bytes",
			mutate:  func(_ *DialectTarget, r *AsyncTaskReceipt) { r.MaxArtifactBytes = -1 },
			wantErr: ErrInvalidReceipt,
		},
		{
			name: "hardcoded external polling_url mismatch",
			mutate: func(_ *DialectTarget, r *AsyncTaskReceipt) {
				r.Extra = map[string]string{ReceiptExtraPollingURL: "https://evil.example/v1/get_result?id=1"}
			},
			wantErr: ErrReceiptExternalURL,
		},
		{
			name:    "binding_owner mismatch against target connector_id",
			mutate:  func(_ *DialectTarget, r *AsyncTaskReceipt) { r.BindingOwner = "conn-other" },
			wantErr: ErrReceiptOwnerMissing,
		},
		{
			name: "hardcoded external file_url mismatch",
			mutate: func(_ *DialectTarget, r *AsyncTaskReceipt) {
				r.Extra = map[string]string{ReceiptExtraFileURL: "https://generativelanguage.googleapis.com/v1beta/files/vid1:download?alt=media"}
			},
			wantErr: ErrReceiptExternalURL,
		},
	}

	if err := ValidateReceiptBaseAt(baseTarget, nil, now); !errors.Is(err, ErrInvalidReceipt) {
		t.Fatalf("nil receipt error = %v, want ErrInvalidReceipt", err)
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			tgt := baseTarget
			rec := validReceipt()
			tc.mutate(&tgt, rec)
			err := ValidateReceiptBaseAt(tgt, rec, now)
			if err == nil {
				t.Fatalf("expected error %v, got nil", tc.wantErr)
			}
			if !errors.Is(err, tc.wantErr) {
				t.Fatalf("got error %v, want %v", err, tc.wantErr)
			}
		})
	}

	// Verify AllowLoopback=true accepts http://127.0.0.1 loopback origin.
	loopTarget := baseTarget
	loopTarget.Endpoint = "http://127.0.0.1:8080/v1"
	loopTarget.AllowLoopback = true
	loopRec := validReceipt()
	loopRec.EndpointOrigin = "http://127.0.0.1:8080"
	if err := ValidateReceiptBaseAt(loopTarget, loopRec, now); err != nil {
		t.Fatalf("expected loopback target to pass when AllowLoopback=true, got: %v", err)
	}
}

func TestDeriveGeminiFilePrefixAndReceiptValidation(t *testing.T) {
	now := time.Date(2026, 12, 5, 12, 0, 0, 0, time.UTC)

	prefixCases := []struct {
		name          string
		endpoint      string
		allowLoopback bool
		wantPrefix    string
		wantErr       bool
	}{
		{
			name:       "official openai-compat endpoint strips /openai",
			endpoint:   "https://generativelanguage.googleapis.com/v1beta/openai",
			wantPrefix: "https://generativelanguage.googleapis.com/v1beta/files/",
		},
		{
			name:       "official native endpoint preserves /v1beta",
			endpoint:   "https://generativelanguage.googleapis.com/v1beta/",
			wantPrefix: "https://generativelanguage.googleapis.com/v1beta/files/",
		},
		{
			name:       "bare origin defaults to /v1beta/files/",
			endpoint:   "https://generativelanguage.googleapis.com",
			wantPrefix: "https://generativelanguage.googleapis.com/v1beta/files/",
		},
		{
			name:       "custom enterprise gateway with port and tenant prefix",
			endpoint:   "https://gemini-proxy.corp.example:8443/tenant-a/v1beta/openai",
			wantPrefix: "https://gemini-proxy.corp.example:8443/tenant-a/v1beta/files/",
		},
		{
			name:       "custom gateway v1 path",
			endpoint:   "https://gemini-proxy.corp.example/gateway/v1",
			wantPrefix: "https://gemini-proxy.corp.example/gateway/v1/files/",
		},
		{
			name:          "loopback endpoint allowed when AllowLoopback=true",
			endpoint:      "http://127.0.0.1:9000/v1beta",
			allowLoopback: true,
			wantPrefix:    "http://127.0.0.1:9000/v1beta/files/",
		},
		{
			name:          "loopback http rejected when AllowLoopback=false",
			endpoint:      "http://127.0.0.1:9000/v1beta",
			allowLoopback: false,
			wantErr:       true,
		},
		{
			name:     "traversal in endpoint path rejected",
			endpoint: "https://gemini-proxy.corp.example/tenant/../v1beta",
			wantErr:  true,
		},
		{
			name:     "query in endpoint rejected",
			endpoint: "https://gemini-proxy.corp.example/v1beta?key=secret",
			wantErr:  true,
		},
	}

	for _, tc := range prefixCases {
		t.Run(tc.name, func(t *testing.T) {
			target := DialectTarget{
				Provider:      "gemini",
				ModelID:       "gemini-veo-99-unlisted",
				Endpoint:      tc.endpoint,
				AllowLoopback: tc.allowLoopback,
			}
			got, err := DeriveGeminiFilePrefix(target)
			if tc.wantErr {
				if err == nil {
					t.Fatalf("DeriveGeminiFilePrefix(%q) = %q, want error", tc.endpoint, got)
				}
				return
			}
			if err != nil {
				t.Fatalf("DeriveGeminiFilePrefix(%q) unexpected error: %v", tc.endpoint, err)
			}
			if got != tc.wantPrefix {
				t.Fatalf("DeriveGeminiFilePrefix(%q) = %q, want %q", tc.endpoint, got, tc.wantPrefix)
			}
		})
	}

	// Dynamic Gemini proxy target: accepts custom gateway file URL and rejects hardcoded googleapis URL!
	proxyTarget := DialectTarget{
		Provider: "gemini",
		ModelID:  "gemini-veo-day0-unlisted-2027",
		Endpoint: "https://gemini-proxy.corp.example:8443/tenant-a/v1beta/openai",
		AuthKind: AuthKindAPIKeyHeader,
	}

	derivedURL := "https://gemini-proxy.corp.example:8443/tenant-a/v1beta/files/video_abc123:download?alt=media"
	fileID, err := ValidateGeminiArtifactDownloadURL(proxyTarget, derivedURL)
	if err != nil || fileID != "video_abc123" {
		t.Fatalf("ValidateGeminiArtifactDownloadURL(derived) = (%q, %v), want (video_abc123, nil)", fileID, err)
	}

	// Hardcoded generativelanguage.googleapis.com URL MUST be rejected when target is custom gateway!
	hardcodedGoogleURL := "https://generativelanguage.googleapis.com/v1beta/files/video_abc123:download?alt=media"
	if _, err := ValidateGeminiArtifactDownloadURL(proxyTarget, hardcodedGoogleURL); !errors.Is(err, ErrReceiptExternalURL) {
		t.Fatalf("ValidateGeminiArtifactDownloadURL(hardcoded googleapis) = %v, want ErrReceiptExternalURL", err)
	}

	// Wrong query param / missing :download / userinfo rejected.
	for _, badURL := range []string{
		"https://gemini-proxy.corp.example:8443/tenant-a/v1beta/files/video_abc123:download?alt=json",
		"https://gemini-proxy.corp.example:8443/tenant-a/v1beta/files/video_abc123?alt=media",
		"https://user:pass@gemini-proxy.corp.example:8443/tenant-a/v1beta/files/video_abc123:download?alt=media", // pragma: allowlist secret -- synthetic userinfo rejection fixture
		"https://gemini-proxy.corp.example:8443/other-tenant/v1beta/files/video_abc123:download?alt=media",
		"https://gemini-proxy.corp.example:8443/tenant-a/v1beta/files/bad/id:download?alt=media",
	} {
		if _, err := ValidateGeminiArtifactDownloadURL(proxyTarget, badURL); !errors.Is(err, ErrReceiptExternalURL) {
			t.Fatalf("ValidateGeminiArtifactDownloadURL(%q) = %v, want ErrReceiptExternalURL", badURL, err)
		}
	}

	// Full ValidateReceiptBase for gemini.omni_video on custom gateway.
	geminiReceipt := &AsyncTaskReceipt{
		Version:           AsyncTaskReceiptVersion,
		DialectID:         DialectGeminiOmniVideo,
		Capability:        aicapabilities.VideoGenerate,
		TaskID:            "video_abc123",
		QueryPathTemplate: "/files/{task_id}",
		EndpointOrigin:    "https://gemini-proxy.corp.example:8443",
		BindingOwner:      "acct-1:conn-gemini",
		ExpectedMIME:      "video/mp4",
		ExpiresAt:         now.Add(30 * time.Minute),
		Extra: map[string]string{
			ReceiptExtraFilePrefix: "https://gemini-proxy.corp.example:8443/tenant-a/v1beta/files/",
			ReceiptExtraFileURL:    derivedURL,
		},
	}
	if err := ValidateReceiptBaseAt(proxyTarget, geminiReceipt, now); err != nil {
		t.Fatalf("ValidateReceiptBaseAt(gemini custom gateway) unexpected error: %v", err)
	}

	// Hardcoded external googleapis file URL in receipt Extra MUST fail validation.
	tamperedURLReceipt := geminiReceipt.Clone()
	tamperedURLReceipt.Extra[ReceiptExtraFileURL] = hardcodedGoogleURL
	if err := ValidateReceiptBaseAt(proxyTarget, tamperedURLReceipt, now); !errors.Is(err, ErrReceiptExternalURL) {
		t.Fatalf("tampered hardcoded googleapis file_url = %v, want ErrReceiptExternalURL", err)
	}

	// Mismatched file ID in file_url vs TaskID MUST fail validation.
	mismatchIDReceipt := geminiReceipt.Clone()
	mismatchIDReceipt.Extra[ReceiptExtraFileURL] = "https://gemini-proxy.corp.example:8443/tenant-a/v1beta/files/other_video:download?alt=media"
	if err := ValidateReceiptBaseAt(proxyTarget, mismatchIDReceipt, now); !errors.Is(err, ErrReceiptExternalURL) {
		t.Fatalf("mismatched file_url task id = %v, want ErrReceiptExternalURL", err)
	}
}

func TestAsyncTaskEngineDelegationAndPreIOValidation(t *testing.T) {
	now := time.Date(2026, 12, 5, 12, 0, 0, 0, time.UTC)
	reg := NewDialectRegistry()

	var (
		validateCalls atomic.Int32
		observeCalls  atomic.Int32
		openCalls     atomic.Int32
	)

	dialect := stubVideoDialect{
		stubAsyncBase: stubAsyncBase{
			stubBaseDialect: stubBaseDialect{
				id:         "runway.video",
				capability: aicapabilities.VideoGenerate,
			},
			validateFn: func(_ DialectTarget, receipt *AsyncTaskReceipt) error {
				validateCalls.Add(1)
				if receipt.QueryPathTemplate != "/v1/tasks/{task_id}" {
					return ErrReceiptPathInvalid
				}
				return nil
			},
			observeFn: func(_ context.Context, _ DialectTarget, receipt *AsyncTaskReceipt) (AsyncTaskState, *AsyncTaskObservation, error) {
				observeCalls.Add(1)
				return AsyncTaskStateSucceeded, &AsyncTaskObservation{
					State:          AsyncTaskStateSucceeded,
					ProviderStatus: "SUCCEEDED",
					Artifacts: []*runtimev1.ScenarioArtifact{
						{ArtifactId: "out-1", MimeType: "video/mp4"},
					},
				}, nil
			},
			openFn: func(_ context.Context, _ DialectTarget, _ *AsyncTaskReceipt, _ *AsyncTaskObservation) (map[string]*MediaArtifactBody, error) {
				openCalls.Add(1)
				return map[string]*MediaArtifactBody{
					"out-1": {Bytes: []byte("0123456789")},
				}, nil
			},
		},
	}
	if err := reg.Register(dialect); err != nil {
		t.Fatalf("Register failed: %v", err)
	}

	engine := NewAsyncTaskEngineWithClock(reg, func() time.Time { return now })
	target := DialectTarget{
		Provider: "runway",
		ModelID:  "unlisted-day0-gen99",
		Endpoint: "https://api.dev.runwayml.com/v1",
		AuthKind: AuthKindBearer,
	}
	receipt := &AsyncTaskReceipt{
		Version:           AsyncTaskReceiptVersion,
		DialectID:         "runway.video",
		Capability:        aicapabilities.VideoGenerate,
		TaskID:            "task-123",
		QueryPathTemplate: "/v1/tasks/{task_id}",
		EndpointOrigin:    "https://api.dev.runwayml.com",
		BindingOwner:      "owner-1",
		ExpectedMIME:      "video/mp4",
		MaxArtifactBytes:  16,
		ExpiresAt:         now.Add(5 * time.Minute),
	}

	// 1. Tampered receipts NEVER invoke ObserveTask or OpenArtifacts (zero credentialed I/O).
	tamperedHost := receipt.Clone()
	tamperedHost.EndpointOrigin = "https://evil.example"
	if _, _, err := engine.ObserveTask(context.Background(), target, tamperedHost); !errors.Is(err, ErrReceiptEndpointMismatch) {
		t.Fatalf("ObserveTask(tampered host) = %v, want ErrReceiptEndpointMismatch", err)
	}
	tamperedExpired := receipt.Clone()
	tamperedExpired.ExpiresAt = now.Add(-time.Minute)
	if _, _, err := engine.ObserveTask(context.Background(), target, tamperedExpired); !errors.Is(err, ErrReceiptExpired) {
		t.Fatalf("ObserveTask(expired) = %v, want ErrReceiptExpired", err)
	}
	if observeCalls.Load() != 0 || validateCalls.Load() != 0 {
		t.Fatalf("tampered receipts invoked dialect (validate=%d observe=%d)", validateCalls.Load(), observeCalls.Load())
	}

	// 2. Dialect-level ValidateReceipt failure also blocks ObserveTask.
	wrongPath := receipt.Clone()
	wrongPath.QueryPathTemplate = "/v1/other/{task_id}"
	if _, _, err := engine.ObserveTask(context.Background(), target, wrongPath); !errors.Is(err, ErrReceiptPathInvalid) {
		t.Fatalf("ObserveTask(dialect-rejected path) = %v, want ErrReceiptPathInvalid", err)
	}
	if observeCalls.Load() != 0 || validateCalls.Load() != 1 {
		t.Fatalf("expected validate=1 observe=0, got validate=%d observe=%d", validateCalls.Load(), observeCalls.Load())
	}

	// 3. Valid receipt observes and opens artifacts cleanly.
	state, obs, err := engine.ObserveTask(context.Background(), target, receipt)
	if err != nil {
		t.Fatalf("ObserveTask unexpected error: %v", err)
	}
	if state != AsyncTaskStateSucceeded || !state.IsTerminal() || obs == nil || len(obs.Artifacts) != 1 {
		t.Fatalf("unexpected observation: state=%q obs=%+v", state, obs)
	}

	// Pending observation cannot open artifacts.
	if _, err := engine.OpenArtifacts(context.Background(), target, receipt, &AsyncTaskObservation{State: AsyncTaskStatePending}); !errors.Is(err, ErrAsyncObservationInvalid) {
		t.Fatalf("OpenArtifacts(pending) = %v, want ErrAsyncObservationInvalid", err)
	}

	bodies, err := engine.OpenArtifacts(context.Background(), target, receipt, obs)
	if err != nil {
		t.Fatalf("OpenArtifacts unexpected error: %v", err)
	}
	if string(bodies["out-1"].Bytes) != "0123456789" {
		t.Fatalf("unexpected opened bytes: %q", bodies["out-1"].Bytes)
	}
	if err := CloseMediaArtifactBodies(bodies); err != nil {
		t.Fatalf("CloseMediaArtifactBodies: %v", err)
	}

	// 4. Artifact exceeding MaxArtifactBytes is rejected and streams are closed.
	tightReceipt := receipt.Clone()
	tightReceipt.MaxArtifactBytes = 4
	_, err = engine.OpenArtifacts(context.Background(), target, tightReceipt, obs)
	if err == nil {
		t.Fatal("expected MaxArtifactBytes violation error")
	}
	diagErr, ok := aidiagnostic.FromError(err)
	if !ok || diagErr.ReasonCode != runtimev1.ReasonCode_ARTIFACT_TOO_LARGE {
		t.Fatalf("expected ARTIFACT_TOO_LARGE diagnostic, got %v", err)
	}

	// 5. Canceled context fails fast before invoking dialect.
	canceledCtx, cancel := context.WithCancel(context.Background())
	cancel()
	prevObserve := observeCalls.Load()
	if _, _, err := engine.ObserveTask(canceledCtx, target, receipt); !errors.Is(err, context.Canceled) {
		t.Fatalf("ObserveTask(canceled) = %v, want context.Canceled", err)
	}
	if observeCalls.Load() != prevObserve {
		t.Fatal("canceled context should not invoke ObserveTask")
	}
}

func TestAsyncTaskEngineInvalidDialectStateAndStreamCleanup(t *testing.T) {
	now := time.Date(2026, 12, 5, 12, 0, 0, 0, time.UTC)
	reg := NewDialectRegistry()

	var streamClosed atomic.Bool
	badStateDialect := stubVideoDialect{
		stubAsyncBase: stubAsyncBase{
			stubBaseDialect: stubBaseDialect{
				id:         "pika.video",
				capability: aicapabilities.VideoGenerate,
			},
			observeFn: func(_ context.Context, _ DialectTarget, _ *AsyncTaskReceipt) (AsyncTaskState, *AsyncTaskObservation, error) {
				return AsyncTaskState("bogus_state"), &AsyncTaskObservation{}, nil
			},
			openFn: func(_ context.Context, _ DialectTarget, _ *AsyncTaskReceipt, _ *AsyncTaskObservation) (map[string]*MediaArtifactBody, error) {
				return map[string]*MediaArtifactBody{
					"stream-1": {Stream: &closeTrackingReadCloser{Reader: bytes.NewReader([]byte("abc")), onClose: func() { streamClosed.Store(true) }}},
					"too-big":  {Bytes: []byte("0123456789")},
				}, nil
			},
		},
	}
	if err := reg.Register(badStateDialect); err != nil {
		t.Fatalf("Register: %v", err)
	}

	engine := NewAsyncTaskEngineWithClock(reg, func() time.Time { return now })
	target := DialectTarget{
		Provider: "pika",
		ModelID:  "pika-v99-day0",
		Endpoint: "https://api.pika.example/v1",
	}
	receipt := &AsyncTaskReceipt{
		Version:           AsyncTaskReceiptVersion,
		DialectID:         "pika.video",
		Capability:        aicapabilities.VideoGenerate,
		TaskID:            "pika-1",
		QueryPathTemplate: "/v1/jobs/{task_id}",
		EndpointOrigin:    "https://api.pika.example",
		BindingOwner:      "owner-1",
		MaxArtifactBytes:  4,
	}

	_, _, err := engine.ObserveTask(context.Background(), target, receipt)
	if !errors.Is(err, ErrAsyncObservationInvalid) {
		t.Fatalf("ObserveTask(bogus state) = %v, want ErrAsyncObservationInvalid", err)
	}
	if diagErr, ok := aidiagnostic.FromError(err); !ok || diagErr.Diagnostic.Layer != aidiagnostic.WireDecode {
		t.Fatalf("expected WireDecode diagnostic for bogus state, got %v", err)
	}

	// OpenArtifacts enforces MaxArtifactBytes and closes sibling streams cleanly.
	_, err = engine.OpenArtifacts(context.Background(), target, receipt, &AsyncTaskObservation{State: AsyncTaskStateSucceeded})
	if err == nil {
		t.Fatal("expected MaxArtifactBytes error")
	}
	if !streamClosed.Load() {
		t.Fatal("expected sibling MediaArtifactBody stream to be closed on MaxArtifactBytes failure")
	}
}

type closeTrackingReadCloser struct {
	io.Reader
	onClose func()
}

func (c *closeTrackingReadCloser) Close() error {
	if c.onClose != nil {
		c.onClose()
	}
	return nil
}

func TestAsyncTaskReceiptAndObservationClone(t *testing.T) {
	origRec := &AsyncTaskReceipt{
		Version:           AsyncTaskReceiptVersion,
		DialectID:         "kling.async",
		Capability:        aicapabilities.VideoGenerate,
		TaskID:            "t1",
		QueryPathTemplate: "/v1/tasks/{task_id}",
		EndpointOrigin:    "https://api.kling.example",
		BindingOwner:      "owner-1",
		Extra:             map[string]string{"k": "v"},
	}
	clonedRec := origRec.Clone()
	clonedRec.Extra["k"] = "mutated"
	if origRec.Extra["k"] != "v" {
		t.Fatal("AsyncTaskReceipt.Clone aliased Extra map")
	}

	statusCode := int32(503)
	origObs := &AsyncTaskObservation{
		State:          AsyncTaskStateFailed,
		ProviderStatus: "error",
		Artifacts:      []*runtimev1.ScenarioArtifact{{ArtifactId: "a1"}},
		ArtifactURIs:   map[string]string{"a1": "https://api.kling.example/out.mp4"},
		Usage:          &runtimev1.UsageStats{InputTokens: 10},
		Diagnostic:     &aidiagnostic.ExecutionDiagnostic{Layer: aidiagnostic.UpstreamOrEngine, UpstreamStatus: &statusCode},
		Extra:          map[string]string{"e": "1"},
	}
	clonedObs := origObs.Clone()
	clonedObs.Artifacts[0].ArtifactId = "mutated"
	clonedObs.ArtifactURIs["a1"] = "mutated"
	clonedObs.Usage.InputTokens = 99
	*clonedObs.Diagnostic.UpstreamStatus = 500
	clonedObs.Extra["e"] = "2"

	if origObs.Artifacts[0].ArtifactId != "a1" ||
		origObs.ArtifactURIs["a1"] != "https://api.kling.example/out.mp4" ||
		origObs.Usage.InputTokens != 10 ||
		*origObs.Diagnostic.UpstreamStatus != 503 ||
		origObs.Extra["e"] != "1" {
		t.Fatalf("AsyncTaskObservation.Clone aliased fields: %+v", origObs)
	}
	if strings.TrimSpace(string(AsyncTaskStateRunning)) != "running" || AsyncTaskStateRunning.IsTerminal() {
		t.Fatal("unexpected AsyncTaskStateRunning properties")
	}
}
