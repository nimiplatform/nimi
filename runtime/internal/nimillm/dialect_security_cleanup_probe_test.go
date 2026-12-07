package nimillm

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/gorilla/websocket"
	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/aicapabilities"
	"github.com/nimiplatform/nimi/runtime/internal/aidiagnostic"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
	"github.com/nimiplatform/nimi/runtime/internal/mediacustody"
)

const testRunwayTaskUUID = "17f20503-6c24-4c16-946b-35dbbce2af2f"

// ---------------------------------------------------------------------------
// Restored Security, Receipt, Cleanup, Cancel & Probe Unit Tests (R2-P1-07)
// + Phase 2 Regression Tests
// ---------------------------------------------------------------------------

func TestDialectsRejectMissingAPIKeyPreSend(t *testing.T) {
	reg := NewDialectRegistry()
	if err := RegisterCloudDialects(reg); err != nil {
		t.Fatal(err)
	}
	engine := NewAsyncTaskEngine(reg)
	var hits atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		hits.Add(1)
		w.WriteHeader(http.StatusInternalServerError)
	}))
	defer srv.Close()

	baseTarget := func(auth AuthKind) DialectTarget {
		return DialectTarget{
			Provider:      "test",
			ModelID:       "model-1",
			Endpoint:      srv.URL,
			AuthKind:      auth,
			APIKey:        "",
			AllowLoopback: true,
		}
	}

	cases := []struct {
		name      string
		dialectID string
		cap       string
		taskID    string
		queryTmpl string
		auth      AuthKind
		extra     map[string]string
	}{
		{"luma observe", DialectLumaAgents, aicapabilities.VideoGenerate, "task-1", lumaAgentsQueryPathTemplate, AuthKindBearer, nil},
		{"kling observe", DialectKlingAsync, aicapabilities.VideoGenerate, "task-1", klingAsyncVideoQueryPathTemplate, AuthKindBearer, nil},
		{"pika observe", DialectPikaVideo, aicapabilities.VideoGenerate, "task-1", pikaVideoQueryPathTemplate, AuthKindBearer, nil},
		{"runway observe", DialectRunwayVideo, aicapabilities.VideoGenerate, testRunwayTaskUUID, runwayVideoQueryPathTemplate, AuthKindBearer, nil},
		{"xai video observe", DialectXAIVideo, aicapabilities.VideoGenerate, "task-1", xaiVideoQueryPathTemplate, AuthKindBearer, nil},
		{"minimax observe", DialectMiniMaxVideo, aicapabilities.VideoGenerate, "task-1", miniMaxV2QueryPathTemplate, AuthKindBearer, nil},
		{"spaitial observe", DialectSpAItialWorlds, aicapabilities.WorldGenerate, "req_1", spaitialQueryPathTemplate, AuthKindBearer, nil},
		{"stability observe", DialectStabilityAudioAsync, aicapabilities.MusicGenerate, strings.Repeat("a", 64), stabilityAudioQueryPath, AuthKindBearer, nil},
		{"mubert observe", DialectMubertMusic, aicapabilities.MusicGenerate, "track-1", "/public/tracks/{task_id}", AuthKindNone, map[string]string{"generation_id": "gen-1"}},
		{"soundverse observe", DialectSoundverseMusic, aicapabilities.MusicGenerate, "job-1", "/v7/status?job_id={task_id}", AuthKindBearer, nil},
		{"openrouter video observe", DialectOpenRouterVideo, aicapabilities.VideoGenerate, "task-1", openRouterVideoQueryTemplate, AuthKindBearer, nil},
		{"together video observe", DialectTogetherVideo, aicapabilities.VideoGenerate, "task-1", togetherVideoQueryTemplate, AuthKindBearer, nil},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			receipt := &AsyncTaskReceipt{
				Version:           AsyncTaskReceiptVersion,
				DialectID:         tc.dialectID,
				Capability:        tc.cap,
				TaskID:            tc.taskID,
				QueryPathTemplate: tc.queryTmpl,
				EndpointOrigin:    srv.URL,
				BindingOwner:      "test",
				Extra:             tc.extra,
			}
			_, _, err := engine.ObserveTask(context.Background(), baseTarget(tc.auth), receipt)
			if reason, ok := grpcerr.ExtractReasonCode(err); !ok || reason != runtimev1.ReasonCode_AI_PROVIDER_AUTH_FAILED {
				t.Fatalf("expected AI_PROVIDER_AUTH_FAILED, got ok=%v reason=%v err=%v", ok, reason, err)
			}
		})
	}
	if hits.Load() != 0 {
		t.Fatalf("missing API key must fail pre-send without dialing server; hits=%d", hits.Load())
	}
}

func TestGLMVideoSubmitYieldsOriginalReceiptBeforeObservation(t *testing.T) {
	var submits, polls atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		if r.Method == http.MethodPost && strings.HasSuffix(r.URL.Path, "/videos/generations") {
			submits.Add(1)
			_ = json.NewEncoder(w).Encode(map[string]any{"id": "glm-task-42"})
			return
		}
		polls.Add(1)
		http.NotFound(w, r)
	}))
	defer srv.Close()

	receipt, err := NewGLMAsyncVideoDialect().SubmitVideo(context.Background(), DialectTarget{
		Provider:      "glm",
		ModelID:       "cogvideox-3",
		Endpoint:      srv.URL + "/api/paas/v4",
		AuthKind:      AuthKindBearer,
		APIKey:        "glm-key",
		AllowLoopback: true,
	}, &VideoRequest{Prompt: "aurora over mountains"}, nil)
	if err != nil {
		t.Fatalf("SubmitVideo: %v", err)
	}
	if receipt.TaskID != "glm-task-42" || receipt.QueryPathTemplate != "/api/paas/v4/async-result/{task_id}" || submits.Load() != 1 || polls.Load() != 0 {
		t.Fatalf("unexpected glm submit: receipt=%+v submits=%d polls=%d", receipt, submits.Load(), polls.Load())
	}
}

func TestMiniMaxVideoSubmitFirstFrameAndOriginalQueryParam(t *testing.T) {
	var captured map[string]any
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_ = json.NewDecoder(r.Body).Decode(&captured)
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]any{"task_id": "mm-task-7"})
	}))
	defer srv.Close()

	media := newCloudAudioMemMedia(struct {
		input mediacustody.CapturedInput
		raw   []byte
	}{
		input: mediacustody.CapturedInput{
			Role:       mediacustody.RoleFirstFrame,
			MediaKind:  mediacustody.MediaKindImage,
			SourceKind: mediacustody.SourceKindHTTPSURL,
			RemoteURL:  "https://assets.example.com/frame.png",
		},
	})
	receipt, err := NewMiniMaxVideoDialect().SubmitVideo(context.Background(), DialectTarget{
		Provider:      "minimax",
		ModelID:       "MiniMax-Hailuo-02",
		Endpoint:      srv.URL + "/v1",
		AuthKind:      AuthKindBearer,
		APIKey:        "mm-key",
		AllowLoopback: true,
	}, &VideoRequest{Prompt: "ocean wave"}, media)
	if err != nil {
		t.Fatalf("SubmitVideo: %v", err)
	}
	if captured["first_frame_image"] != "https://assets.example.com/frame.png" {
		t.Fatalf("expected provider-native first_frame_image, got %+v", captured)
	}
	if receipt.TaskID != "mm-task-7" || receipt.QueryPathTemplate != miniMaxV1QueryPathTemplate {
		t.Fatalf("unexpected minimax receipt: %+v", receipt)
	}
}

func TestAsyncCreateRequiresReceiptIdentityBeforeBodyAcquisition(t *testing.T) {
	var downloads atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method == http.MethodGet {
			downloads.Add(1)
		}
		w.Header().Set("Content-Type", "application/json")
		// Missing task id on submit must fail without downloading anything.
		_ = json.NewEncoder(w).Encode(map[string]any{"status": "succeeded", "video_url": "https://cdn.example.com/v.mp4"})
	}))
	defer srv.Close()

	_, err := NewVolcengineArkVideoDialect().SubmitVideo(context.Background(), DialectTarget{
		Provider:      "volcengine",
		ModelID:       "doubao-seedance-2.0",
		Endpoint:      srv.URL,
		AuthKind:      AuthKindBearer,
		APIKey:        "ark-key",
		AllowLoopback: true,
	}, &VideoRequest{Prompt: "sunrise"}, nil)
	if err == nil || downloads.Load() != 0 {
		t.Fatalf("missing task id must fail without body acquisition: err=%v downloads=%d", err, downloads.Load())
	}
}

func TestAsyncReceiptRejectsForeignQueryBeforeCredentialedIO(t *testing.T) {
	reg := NewDialectRegistry()
	if err := RegisterCloudDialects(reg); err != nil {
		t.Fatal(err)
	}
	engine := NewAsyncTaskEngine(reg)
	var calls atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		calls.Add(1)
		w.WriteHeader(http.StatusInternalServerError)
	}))
	defer srv.Close()

	target := DialectTarget{
		Provider:      "volcengine",
		ModelID:       "seedance-2.0",
		Endpoint:      srv.URL,
		AuthKind:      AuthKindBearer,
		APIKey:        "original-secret",
		AllowLoopback: true,
	}
	for _, path := range []string{
		srv.URL + "/foreign/{task_id}",
		"//foreign.invalid/{task_id}",
		"/other-provider/{task_id}",
		"/contents/generations/tasks/{task_id}?forward=foreign",
	} {
		receipt := &AsyncTaskReceipt{
			Version:           AsyncTaskReceiptVersion,
			DialectID:         DialectVolcengineArkVideo,
			Capability:        aicapabilities.VideoGenerate,
			TaskID:            "original",
			QueryPathTemplate: path,
			EndpointOrigin:    srv.URL,
			BindingOwner:      "volcengine",
		}
		if _, _, err := engine.ObserveTask(context.Background(), target, receipt); err == nil {
			t.Fatalf("foreign query template accepted: %q", path)
		}
	}
	if calls.Load() != 0 {
		t.Fatalf("foreign query template made credentialed IO: calls=%d", calls.Load())
	}
}

func TestFluxPollingURLCannotRetargetCredentialAndUsesNativeAuth(t *testing.T) {
	reg := NewDialectRegistry()
	if err := RegisterCloudDialects(reg); err != nil {
		t.Fatal(err)
	}
	engine := NewAsyncTaskEngine(reg)
	var queries, bodies atomic.Int32
	var endpoint string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/v1/get_result":
			if r.Header.Get("x-key") != "original-key" || r.Header.Get("Authorization") != "" {
				t.Errorf("incorrect BFL native authentication: x-key=%q auth=%q", r.Header.Get("x-key"), r.Header.Get("Authorization"))
			}
			queries.Add(1)
			w.Header().Set("Content-Type", "application/json")
			_ = json.NewEncoder(w).Encode(map[string]any{
				"id":     "original",
				"status": "Ready",
				"result": map[string]any{"sample": endpoint + "/asset.png"},
			})
		case "/asset.png":
			if r.Header.Get("x-key") != "" || r.Header.Get("Authorization") != "" {
				t.Errorf("asset download leaked credentials")
			}
			bodies.Add(1)
			w.Header().Set("Content-Type", "image/png")
			_, _ = w.Write(cloudTestMP4()) // just verify header isolation on download
		default:
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()
	endpoint = srv.URL

	target := DialectTarget{
		Provider:      "bfl",
		ModelID:       "flux-pro-1.1",
		Endpoint:      srv.URL,
		AuthKind:      AuthKindAPIKeyHeader,
		APIKey:        "original-key",
		AllowLoopback: true,
		Quirks:        &DialectQuirks{APIKeyHeader: "x-key"},
	}

	// Cross-origin polling URL in receipt extra must fail BEFORE credentialed IO.
	for _, badPolling := range []string{
		"https://evil.test/v1/get_result?id=original",
		"https://api.bfl.ai.evil.test/v1/get_result?id=original",
		"https://user@api.bfl.ai/v1/get_result?id=original",
		"http://api.bfl.ai/v1/get_result?id=original",
	} {
		badReceipt := &AsyncTaskReceipt{
			Version:           AsyncTaskReceiptVersion,
			DialectID:         DialectFluxAsync,
			Capability:        aicapabilities.ImageGenerate,
			TaskID:            "original",
			QueryPathTemplate: fluxAsyncQueryPathTemplate,
			EndpointOrigin:    srv.URL,
			BindingOwner:      "bfl",
			Extra:             map[string]string{ReceiptExtraPollingURL: badPolling},
		}
		if _, _, err := engine.ObserveTask(context.Background(), target, badReceipt); err == nil {
			t.Fatalf("cross-origin polling URL accepted: %s", badPolling)
		}
	}
	if queries.Load() != 0 {
		t.Fatalf("rejected polling URLs must not dial server: queries=%d", queries.Load())
	}

	// Valid same-origin receipt uses x-key native auth and observes without acquiring body.
	goodReceipt := &AsyncTaskReceipt{
		Version:           AsyncTaskReceiptVersion,
		DialectID:         DialectFluxAsync,
		Capability:        aicapabilities.ImageGenerate,
		TaskID:            "original",
		QueryPathTemplate: fluxAsyncQueryPathTemplate,
		EndpointOrigin:    srv.URL,
		BindingOwner:      "bfl",
	}
	state, obs, err := engine.ObserveTask(context.Background(), target, goodReceipt)
	if err != nil || state != AsyncTaskStateSucceeded || len(obs.Artifacts) != 1 || queries.Load() != 1 || bodies.Load() != 0 {
		t.Fatalf("flux observe failed: state=%v obs=%+v err=%v queries=%d bodies=%d", state, obs, err, queries.Load(), bodies.Load())
	}
}

func TestGeminiOmniRejectsIncompleteOutputAndCleanupContinuesAfterFailure(t *testing.T) {
	// 1. Cleanup records each resource and continues after individual failure.
	for _, fileStatus := range []int{http.StatusOK, http.StatusNotFound, http.StatusInternalServerError} {
		t.Run(http.StatusText(fileStatus), func(t *testing.T) {
			var paths []string
			srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				paths = append(paths, r.URL.Path)
				if r.Method != http.MethodDelete || r.Header.Get("x-goog-api-key") != "test-key" {
					t.Errorf("unexpected cleanup request: %s %s", r.Method, r.URL.Path)
				}
				if r.URL.Path == "/v1beta/files/video123" {
					w.WriteHeader(fileStatus)
					return
				}
				w.WriteHeader(http.StatusOK)
			}))
			defer srv.Close()
			cfg := MediaAdapterConfig{BaseURL: srv.URL + "/v1beta/openai", APIKey: "test-key", AllowLoopbackEndpoint: true}
			receipt := &AsyncTaskReceipt{
				Version:           AsyncTaskReceiptVersion,
				DialectID:         DialectGeminiOmniVideo,
				Capability:        aicapabilities.VideoGenerate,
				TaskID:            "video123",
				QueryPathTemplate: geminiOmniVideoQueryPathTemplate,
				EndpointOrigin:    srv.URL,
				BindingOwner:      "gemini",
				Extra:             map[string]string{ReceiptExtraInteractionID: "inter_1"},
			}
			res := CleanupGeminiOmniResources(context.Background(), cfg, receipt)
			if len(paths) != 2 {
				t.Fatalf("expected both file and interaction cleanup attempts, got %v", paths)
			}
			if fileStatus == http.StatusInternalServerError && (res.Complete() || res.FileState != "failed" || res.InteractionState != "deleted" || res.Outcome() != ProviderTaskCleanupFailed) {
				t.Fatalf("500 on file delete must record failed file and deleted interaction: %+v", res)
			}
			if fileStatus != http.StatusInternalServerError && !res.Complete() {
				t.Fatalf("expected complete cleanup for status %d, got %+v", fileStatus, res)
			}
		})
	}

	// 2. Incomplete/foreign Gemini Omni observation fails closed.
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]any{
			"id":     "inter_1",
			"status": "completed",
			"steps":  []any{}, // missing video output
		})
	}))
	defer srv.Close()
	receipt := &AsyncTaskReceipt{
		Version:           AsyncTaskReceiptVersion,
		DialectID:         DialectGeminiOmniVideo,
		Capability:        aicapabilities.VideoGenerate,
		TaskID:            "inter_1",
		QueryPathTemplate: geminiOmniVideoQueryPathTemplate,
		EndpointOrigin:    srv.URL,
		BindingOwner:      "gemini",
	}
	_, _, err := NewGeminiOmniVideoDialect().ObserveTask(context.Background(), DialectTarget{
		Provider:      "gemini",
		ModelID:       "gemini-3.8-pro",
		Endpoint:      srv.URL + "/v1beta/openai",
		AuthKind:      AuthKindAPIKeyHeader,
		APIKey:        "test-key",
		AllowLoopback: true,
		Quirks:        &DialectQuirks{APIKeyHeader: "x-goog-api-key"},
	}, receipt)
	if err == nil {
		t.Fatal("expected incomplete gemini.omni_video output to fail closed")
	}
}

func TestLumaObservationRejectsMismatchAndCancelIsNotCancelable(t *testing.T) {
	var deletes atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method == http.MethodDelete {
			deletes.Add(1)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]any{
			"id":    "luma-other-id", // mismatched id
			"state": "completed",
			"type":  "video",
		})
	}))
	defer srv.Close()

	reg := NewDialectRegistry()
	if err := RegisterCloudDialects(reg); err != nil {
		t.Fatal(err)
	}
	engine := NewAsyncTaskEngine(reg)
	target := DialectTarget{
		Provider:      "luma",
		ModelID:       "ray-3.2",
		Endpoint:      srv.URL,
		AuthKind:      AuthKindBearer,
		APIKey:        "key",
		AllowLoopback: true,
	}
	receipt := &AsyncTaskReceipt{
		Version:           AsyncTaskReceiptVersion,
		DialectID:         DialectLumaAgents,
		Capability:        aicapabilities.VideoGenerate,
		TaskID:            "luma-1",
		QueryPathTemplate: lumaAgentsQueryPathTemplate,
		EndpointOrigin:    srv.URL,
		BindingOwner:      "luma",
	}
	if _, _, err := engine.ObserveTask(context.Background(), target, receipt); err == nil {
		t.Fatal("expected mismatched luma task id to fail closed")
	}
	outcome, err := engine.CancelTask(context.Background(), target, receipt)
	if err != nil || outcome != ProviderTaskCleanupNotCancelable || deletes.Load() != 0 {
		t.Fatalf("luma cancel = (%s, %v) deletes=%d, want not_cancelable with 0 DELETEs", outcome, err, deletes.Load())
	}
}

func TestMiniMaxH3CancellationDeletionAndUsageHonesty(t *testing.T) {
	// 1. Usage validation rejects invalid/inconsistent token counts.
	if u, err := miniMaxH3Usage(map[string]any{"prompt_tokens": 10, "completion_tokens": 20, "total_tokens": 30}); err != nil || u == nil || u.InputTokens != 10 || u.OutputTokens != 20 {
		t.Fatalf("valid usage failed: u=%+v err=%v", u, err)
	}
	for _, bad := range []map[string]any{
		{"prompt_tokens": -1, "completion_tokens": 20, "total_tokens": 19},
		{"prompt_tokens": 10, "completion_tokens": 20, "total_tokens": 99},
		{"completion_tokens": 20, "total_tokens": 10},
	} {
		if _, err := miniMaxH3Usage(bad); err == nil {
			t.Fatalf("invalid MiniMax H3 usage accepted: %+v", bad)
		}
	}

	// 2. Cancellation vs deletion outcomes via AsyncTaskEngine.CancelTask.
	reg := NewDialectRegistry()
	if err := RegisterCloudDialects(reg); err != nil {
		t.Fatal(err)
	}
	engine := NewAsyncTaskEngine(reg)
	for _, tc := range []struct {
		name    string
		status  string
		action  string
		want    ProviderTaskCleanupOutcome
		deletes int32
	}{
		{"queued_canceled", "queued", "cancelled", ProviderTaskCleanupCanceled, 1},
		{"running_not_cancelable", "running", "", ProviderTaskCleanupNotCancelable, 0},
		{"completed_resources_deleted", "succeeded", "deleted", ProviderTaskCleanupResourcesDeleted, 1},
	} {
		t.Run(tc.name, func(t *testing.T) {
			var deletes atomic.Int32
			srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				w.Header().Set("Content-Type", "application/json")
				if r.Method == http.MethodGet {
					_ = json.NewEncoder(w).Encode(map[string]any{
						"task": map[string]any{"id": "mm-h3-1", "model": "MiniMax-H3", "status": tc.status},
					})
					return
				}
				deletes.Add(1)
				_ = json.NewEncoder(w).Encode(map[string]any{"task_id": "mm-h3-1", "action": tc.action, "status": tc.action})
			}))
			defer srv.Close()
			target := DialectTarget{Provider: "minimax", ModelID: "MiniMax-H3", Endpoint: srv.URL, AuthKind: AuthKindBearer, APIKey: "k", AllowLoopback: true}
			receipt := &AsyncTaskReceipt{
				Version:           AsyncTaskReceiptVersion,
				DialectID:         DialectMiniMaxVideo,
				Capability:        aicapabilities.VideoGenerate,
				TaskID:            "mm-h3-1",
				QueryPathTemplate: miniMaxV2QueryPathTemplate,
				EndpointOrigin:    srv.URL,
				BindingOwner:      "minimax",
			}
			got, err := engine.CancelTask(context.Background(), target, receipt)
			if err != nil || got != tc.want || deletes.Load() != tc.deletes {
				t.Fatalf("got=(%s,%v) deletes=%d want=(%s, deletes=%d)", got, err, deletes.Load(), tc.want, tc.deletes)
			}
		})
	}
}

func TestWorldLabsEnvelopesManifestAndGetFailureNoFallback(t *testing.T) {
	// Bare vs wrapped GetWorld normalization.
	bare, _, err := normalizeWorldLabsGetResponse(map[string]any{"world_id": "w-1", "display_name": "Forest"}, "w-1")
	if err != nil || bare["world_id"] != "w-1" {
		t.Fatalf("bare normalize failed: %+v %v", bare, err)
	}
	wrapped, _, err := normalizeWorldLabsGetResponse(map[string]any{"world": map[string]any{"id": "w-1", "display_name": "Forest"}}, "w-1")
	if err != nil || wrapped["world_id"] != "w-1" {
		t.Fatalf("wrapped normalize failed: %+v %v", wrapped, err)
	}
	if _, _, err := normalizeWorldLabsGetResponse(map[string]any{"world_id": "w-other"}, "w-1"); err == nil {
		t.Fatal("mismatched world_id must fail")
	}

	// BuildWorldLabsManifest excludes execution provenance (operation_id).
	manifestRaw, _, err := buildWorldLabsManifest(map[string]any{"world_id": "w-1", "display_name": "Forest"}, "op-secret-99")
	if err != nil || strings.Contains(string(manifestRaw), "op-secret-99") {
		t.Fatalf("manifest leaked execution provenance: %s err=%v", string(manifestRaw), err)
	}

	// GetWorld failure must NOT fall back to operation snapshot.
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if strings.Contains(r.URL.Path, "/operations/") {
			w.Header().Set("Content-Type", "application/json")
			_ = json.NewEncoder(w).Encode(map[string]any{
				"done":     true,
				"metadata": map[string]any{"world_id": "w-1"},
				"response": map[string]any{"world_id": "w-1"},
			})
			return
		}
		w.WriteHeader(http.StatusServiceUnavailable)
	}))
	defer srv.Close()
	receipt := &AsyncTaskReceipt{
		Version:           AsyncTaskReceiptVersion,
		DialectID:         DialectWorldLabsWorlds,
		Capability:        aicapabilities.WorldGenerate,
		TaskID:            "op-1",
		QueryPathTemplate: worldLabsQueryPathTemplate,
		EndpointOrigin:    srv.URL,
		BindingOwner:      "worldlabs",
	}
	_, _, err = NewWorldLabsWorldsDialect().ObserveTask(context.Background(), DialectTarget{
		Provider:      "worldlabs",
		ModelID:       "marble-1",
		Endpoint:      srv.URL,
		AuthKind:      AuthKindAPIKeyHeader,
		APIKey:        "wlt-key",
		AllowLoopback: true,
		Quirks:        &DialectQuirks{APIKeyHeader: "WLT-Api-Key"},
	}, receipt)
	if err == nil {
		t.Fatal("worldlabs GetWorld 503 must fail instead of falling back to operation snapshot")
	}
}

func TestXAIImageCustodyRejectsHTMLAndVideoQueryRejectsInvalidResults(t *testing.T) {
	// 1. xAI image rejects disguised HTML output.
	htmlSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if strings.HasSuffix(r.URL.Path, "/images/generations") {
			w.Header().Set("Content-Type", "application/json")
			_ = json.NewEncoder(w).Encode(map[string]any{
				"data": []map[string]any{{"url": "http://" + r.Host + "/fake.png"}},
			})
			return
		}
		w.Header().Set("Content-Type", "text/html")
		_, _ = io.WriteString(w, "<html><body>error page</body></html>")
	}))
	defer htmlSrv.Close()
	_, err := NewXAIImagesDialect().GenerateImage(context.Background(), DialectTarget{
		Provider:      "xai",
		ModelID:       "grok-2-image",
		Endpoint:      htmlSrv.URL,
		AuthKind:      AuthKindBearer,
		APIKey:        "xai-key",
		AllowLoopback: true,
	}, &ImageRequest{Prompt: "cat"}, nil)
	if err == nil {
		t.Fatal("xai.images accepted disguised HTML bytes as image")
	}

	// 2. xAI video rejects moderated/invalid output.
	modSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]any{
			"status": "done",
			"video":  map[string]any{"url": "https://cdn.example.com/v.mp4", "respect_moderation": false},
		})
	}))
	defer modSrv.Close()
	receipt := &AsyncTaskReceipt{
		Version:           AsyncTaskReceiptVersion,
		DialectID:         DialectXAIVideo,
		Capability:        aicapabilities.VideoGenerate,
		TaskID:            "xai-1",
		QueryPathTemplate: xaiVideoQueryPathTemplate,
		EndpointOrigin:    modSrv.URL,
		BindingOwner:      "xai",
	}
	state, obs, err := NewXAIVideoDialect().ObserveTask(context.Background(), DialectTarget{
		Provider:      "xai",
		ModelID:       "grok-imagine-video",
		Endpoint:      modSrv.URL,
		AuthKind:      AuthKindBearer,
		APIKey:        "xai-key",
		AllowLoopback: true,
	}, receipt)
	if err != nil || state != AsyncTaskStateFailed || obs == nil || obs.Diagnostic == nil || obs.Diagnostic.UpstreamCode != "respect_moderation_false" {
		t.Fatalf("xai moderated video mismatch: state=%v obs=%+v err=%v", state, obs, err)
	}
}

func TestSoundverseMubertKlingPikaRunwayProbesAndCancels(t *testing.T) {
	p := NewCloudProvider(CloudConfig{AllowLoopbackEndpoint: true})

	t.Run("soundverse_probe_and_incomplete_observe_and_file_mint", func(t *testing.T) {
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			w.Header().Set("Content-Type", "application/json")
			switch r.URL.Path {
			case "/v1/account/balance":
				_ = json.NewEncoder(w).Encode(map[string]any{"total_effective": 100, "base_effective": 50, "extra_tokens": 50})
			case "/v7/status":
				_ = json.NewEncoder(w).Encode(map[string]any{"job_id": "wrong-id", "status": "completed"})
			case "/v1/files/file-1/url":
				_ = json.NewEncoder(w).Encode(map[string]any{"file_id": "other-file", "url": "https://cdn.example.com/a.mp3"})
			default:
				http.NotFound(w, r)
			}
		}))
		defer srv.Close()
		if err := p.ProbeConnector(context.Background(), "soundverse", srv.URL, "sv-key", nil); err != nil {
			t.Fatalf("soundverse probe failed: %v", err)
		}
		target := DialectTarget{Provider: "soundverse", ModelID: "v7", Endpoint: srv.URL, AuthKind: AuthKindBearer, APIKey: "sv-key", AllowLoopback: true}
		receipt := &AsyncTaskReceipt{
			Version:           AsyncTaskReceiptVersion,
			DialectID:         DialectSoundverseMusic,
			Capability:        aicapabilities.MusicGenerate,
			TaskID:            "job-1",
			QueryPathTemplate: "/v7/status?job_id={task_id}",
			EndpointOrigin:    srv.URL,
			BindingOwner:      "soundverse",
		}
		d := NewSoundverseMusicDialect()
		if _, _, err := d.ObserveTask(context.Background(), target, receipt); err == nil {
			t.Fatal("mismatched soundverse job_id must fail closed")
		}
		art := BinaryArtifact("audio/mpeg", nil, nil)
		if _, err := d.OpenArtifacts(context.Background(), target, receipt, &AsyncTaskObservation{
			State:     AsyncTaskStateSucceeded,
			Artifacts: []*runtimev1.ScenarioArtifact{art},
			Extra:     map[string]string{"file_id": "file-1"},
		}); err == nil {
			t.Fatal("mismatched soundverse file_id in file mint must fail closed")
		}
	})

	t.Run("mubert_credential_pair_and_probe", func(t *testing.T) {
		if err := ValidateAPIKeyEncoding("mubert", "single-token-no-separator"); err == nil {
			t.Fatal("incomplete mubert credential pair must fail validation")
		}
		if err := ValidateAPIKeyEncoding("mubert", "cust-1::tok-1"); err != nil {
			t.Fatalf("valid mubert pair rejected: %v", err)
		}
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if r.Header.Get("customer-id") != "cust-1" || r.Header.Get("access-token") != "tok-1" {
				w.WriteHeader(http.StatusUnauthorized)
				return
			}
			w.Header().Set("Content-Type", "application/json")
			_ = json.NewEncoder(w).Encode(map[string]any{"data": []any{}})
		}))
		defer srv.Close()
		if err := p.ProbeConnector(context.Background(), "mubert", srv.URL, "cust-1::tok-1", nil); err != nil {
			t.Fatalf("mubert probe failed: %v", err)
		}
	})

	t.Run("kling_probe_and_receipt_identity", func(t *testing.T) {
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			w.Header().Set("Content-Type", "application/json")
			if strings.Contains(r.URL.Path, "/account/costs") {
				_ = json.NewEncoder(w).Encode(map[string]any{"code": 0, "data": map[string]any{"code": 0, "resource_pack_subscribe_infos": []any{}}})
				return
			}
			_ = json.NewEncoder(w).Encode(map[string]any{"code": 0, "data": map[string]any{"task_id": "other-id", "task_status": "succeed"}})
		}))
		defer srv.Close()
		if err := p.ProbeConnector(context.Background(), "kling", srv.URL, "ak::sk", nil); err != nil {
			t.Fatalf("kling probe failed: %v", err)
		}
		receipt := &AsyncTaskReceipt{
			Version:           AsyncTaskReceiptVersion,
			DialectID:         DialectKlingAsync,
			Capability:        aicapabilities.VideoGenerate,
			TaskID:            "original",
			QueryPathTemplate: klingAsyncV1T2VQueryPathTemplate,
			EndpointOrigin:    srv.URL,
			BindingOwner:      "kling",
		}
		if _, _, err := NewKlingAsyncVideoDialect().ObserveTask(context.Background(), DialectTarget{
			Provider: "kling", ModelID: "kling-v2", Endpoint: srv.URL, AuthKind: AuthKindBearer, APIKey: "tok", AllowLoopback: true,
		}, receipt); err == nil {
			t.Fatal("mismatched kling task_id must fail closed")
		}
	})

	t.Run("pika_probe_cancel_and_pending_billing", func(t *testing.T) {
		for _, tc := range []struct {
			name              string
			status            int
			id, state, cancel string
			want              ProviderTaskCleanupOutcome
		}{
			{"confirmed", 200, "original", "cancelled", "cancelled", ProviderTaskCleanupCanceled},
			{"pending", 202, "original", "queued", "pending", ProviderTaskCleanupUnconfirmed},
			{"202_not_proof", 202, "original", "cancelled", "cancelled", ProviderTaskCleanupUnconfirmed},
			{"wrong_job", 200, "other", "cancelled", "cancelled", ProviderTaskCleanupUnconfirmed},
			{"too_late", 409, "original", "running", "", ProviderTaskCleanupNotCancelable},
		} {
			srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				w.Header().Set("Content-Type", "application/json")
				if strings.HasSuffix(r.URL.Path, "/billing/balance") {
					_ = json.NewEncoder(w).Encode(map[string]any{"unit": "micro_usd", "currency": "usd", "org_id": "org-1", "balance_micro_usd": 0})
					return
				}
				if strings.HasSuffix(r.URL.Path, "/cancel") {
					w.WriteHeader(tc.status)
					_ = json.NewEncoder(w).Encode(map[string]any{"id": tc.id, "status": tc.state, "cancellation_status": tc.cancel})
					return
				}
				_ = json.NewEncoder(w).Encode(map[string]any{
					"id":      "original",
					"status":  "completed",
					"usage":   map[string]any{"output_seconds": 5},
					"billing": map[string]any{"state": "pending", "charge_micro_usd": 999},
					"output":  map[string]any{"media_type": "video", "video": map[string]any{"url": "https://cdn.example.com/r.mp4"}},
				})
			}))
			defer srv.Close()
			if err := p.ProbeConnector(context.Background(), "pika", srv.URL, "pika-key", nil); err != nil {
				t.Fatalf("%s pika probe failed: %v", tc.name, err)
			}
			got, _ := DeleteProviderAsyncTask(context.Background(), DialectPikaVideo, "original", MediaAdapterConfig{
				BaseURL: srv.URL, APIKey: "pika-key", AllowLoopbackEndpoint: true,
			})
			if got != tc.want {
				t.Fatalf("%s pika cancel = %s, want %s", tc.name, got, tc.want)
			}
			if tc.name == "confirmed" {
				receipt := &AsyncTaskReceipt{
					Version: AsyncTaskReceiptVersion, DialectID: DialectPikaVideo, Capability: aicapabilities.VideoGenerate,
					TaskID: "original", QueryPathTemplate: pikaVideoQueryPathTemplate, EndpointOrigin: srv.URL, BindingOwner: "pika",
				}
				state, obs, err := NewPikaVideoDialect().ObserveTask(context.Background(), DialectTarget{
					Provider: "pika", ModelID: "pika-h3", Endpoint: srv.URL, AuthKind: AuthKindBearer, APIKey: "pika-key", AllowLoopback: true,
				}, receipt)
				if err != nil || state != AsyncTaskStateSucceeded || len(obs.Artifacts) != 1 {
					t.Fatalf("pika observe failed: %v %+v %v", state, obs, err)
				}
				if obs.Artifacts[0].GetMetadata().GetFields()["provider_charge_micro_usd"] != nil {
					t.Fatalf("pending billing must not emit settled charge: %+v", obs.Artifacts[0].GetMetadata())
				}
			}
		}
	})

	t.Run("runway_probe_cancel_version_and_observation", func(t *testing.T) {
		for _, deleteStatus := range []int{http.StatusNoContent, http.StatusNotFound} {
			srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if r.Header.Get("X-Runway-Version") != runwayAPIVersion {
					t.Errorf("missing required X-Runway-Version on %s %s", r.Method, r.URL.Path)
					w.WriteHeader(http.StatusBadRequest)
					return
				}
				w.Header().Set("Content-Type", "application/json")
				switch {
				case r.Method == http.MethodGet && strings.HasSuffix(r.URL.Path, "/v1/organization"):
					_ = json.NewEncoder(w).Encode(map[string]any{"creditBalance": 0, "tier": map[string]any{"maxMonthlyCreditSpend": 1000, "models": map[string]any{}}, "usage": map[string]any{"models": map[string]any{}}})
				case r.Method == http.MethodDelete:
					w.WriteHeader(deleteStatus)
				case r.Method == http.MethodGet && strings.Contains(r.URL.Path, "/v1/tasks/"):
					_ = json.NewEncoder(w).Encode(map[string]any{"id": testRunwayTaskUUID, "status": "THROTTLED"})
				default:
					http.NotFound(w, r)
				}
			}))
			defer srv.Close()
			if err := p.ProbeConnector(context.Background(), "runway", srv.URL, "rw-key", nil); err != nil {
				t.Fatalf("runway probe failed: %v", err)
			}
			outcome, err := DeleteProviderAsyncTask(context.Background(), DialectRunwayVideo, testRunwayTaskUUID, MediaAdapterConfig{
				BaseURL: srv.URL, APIKey: "rw-key", AllowLoopbackEndpoint: true,
			})
			if err != nil || outcome != ProviderTaskCleanupUnconfirmed {
				t.Fatalf("runway cancel(%d) = (%s,%v), want unconfirmed", deleteStatus, outcome, err)
			}
			receipt := &AsyncTaskReceipt{
				Version: AsyncTaskReceiptVersion, DialectID: DialectRunwayVideo, Capability: aicapabilities.VideoGenerate,
				TaskID: testRunwayTaskUUID, QueryPathTemplate: runwayVideoQueryPathTemplate, EndpointOrigin: srv.URL, BindingOwner: "runway",
			}
			state, _, err := NewRunwayVideoDialect().ObserveTask(context.Background(), DialectTarget{
				Provider: "runway", ModelID: "gen4.5", Endpoint: srv.URL, AuthKind: AuthKindBearer, APIKey: "rw-key", AllowLoopback: true,
			}, receipt)
			if err != nil || state != AsyncTaskStatePending {
				t.Fatalf("runway observe throttled = (%v,%v), want pending", state, err)
			}
		}
	})
}

func TestMiniMaxVideoV1FileRetrieveAndLostCreateEvidenceScope(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		switch r.URL.Path {
		case "/v1/query/video_generation":
			_ = json.NewEncoder(w).Encode(map[string]any{"task_id": "mm-1", "status": "Success", "file_id": "12345"})
		case "/v1/files/retrieve":
			// Mismatched integer file_id must fail closed.
			_ = json.NewEncoder(w).Encode(map[string]any{
				"base_resp": map[string]any{"status_code": 0},
				"file":      map[string]any{"file_id": 99999, "download_url": "https://cdn.example.com/v.mp4"},
			})
		default:
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()
	receipt := &AsyncTaskReceipt{
		Version: AsyncTaskReceiptVersion, DialectID: DialectMiniMaxVideo, Capability: aicapabilities.VideoGenerate,
		TaskID: "mm-1", QueryPathTemplate: miniMaxV1QueryPathTemplate, EndpointOrigin: srv.URL, BindingOwner: "minimax",
	}
	if _, _, err := NewMiniMaxVideoDialect().ObserveTask(context.Background(), DialectTarget{
		Provider: "minimax", ModelID: "MiniMax-Hailuo-02", Endpoint: srv.URL, AuthKind: AuthKindBearer, APIKey: "k", AllowLoopback: true,
	}, receipt); err == nil {
		t.Fatal("mismatched file_id in MiniMax retrieve must fail closed")
	}

	// Lost response evidence is scoped strictly to nativeCreateRequest contexts.
	dropSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = io.Copy(io.Discard, r.Body)
		if h, ok := w.(http.Hijacker); ok {
			if c, _, err := h.Hijack(); err == nil {
				_ = c.Close()
			}
		}
	}))
	defer dropSrv.Close()
	for _, create := range []bool{false, true} {
		ctx := mediaAdapterEndpointPolicyContext(context.Background(), MediaAdapterConfig{AllowLoopbackEndpoint: true})
		if create {
			ctx = nativeCreateRequest(ctx)
		}
		var out map[string]any
		err := DoJSONRequest(ctx, http.MethodPost, dropSrv.URL, "", map[string]any{"x": 1}, &out)
		if err == nil || IsNativeCreateResponseUnavailable(err) != create {
			t.Fatalf("create=%v misclassified unavailable response: %v", create, err)
		}
	}
}

func TestSpAItialCancelSupportsCustomEndpointViaAsyncTaskEngine(t *testing.T) {
	reg := NewDialectRegistry()
	if err := RegisterCloudDialects(reg); err != nil {
		t.Fatal(err)
	}
	engine := NewAsyncTaskEngine(reg)

	var canceled atomic.Bool
	srv := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		switch r.URL.Path {
		case "/v1/worlds/requests/req_custom/cancel":
			canceled.Store(true)
			_ = json.NewEncoder(w).Encode(map[string]any{"accepted": true})
		case "/v1/worlds/requests/req_custom/status":
			status := "PROCESSING"
			if canceled.Load() {
				status = "CANCELLED"
			}
			_ = json.NewEncoder(w).Encode(map[string]any{"request_id": "req_custom", "status": status})
		default:
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()

	// Use loopback HTTP custom host via AsyncTaskEngine to prove custom non-api.spaitial.ai endpoints work.
	httpSrv := httptest.NewServer(srv.Config.Handler)
	defer httpSrv.Close()

	target := DialectTarget{
		Provider:      "spaitial",
		ModelID:       "echo-2",
		Endpoint:      httpSrv.URL,
		AuthKind:      AuthKindBearer,
		APIKey:        "sp-key",
		AllowLoopback: true,
	}
	receipt := &AsyncTaskReceipt{
		Version:           AsyncTaskReceiptVersion,
		DialectID:         DialectSpAItialWorlds,
		Capability:        aicapabilities.WorldGenerate,
		TaskID:            "req_custom",
		QueryPathTemplate: spaitialQueryPathTemplate,
		EndpointOrigin:    httpSrv.URL,
		BindingOwner:      "spaitial",
	}
	outcome, err := engine.CancelTask(context.Background(), target, receipt)
	if err != nil || outcome != ProviderTaskCleanupCanceled {
		t.Fatalf("SpAItial custom-endpoint CancelTask = (%s, %v), want confirmed_canceled", outcome, err)
	}
}

func TestDashScopeTTSWSValidatesAudioContainerAndRejectsCorruptOutput(t *testing.T) {
	upgrader := websocket.Upgrader{}
	wsSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		conn, err := upgrader.Upgrade(w, r, nil)
		if err != nil {
			return
		}
		defer func() { _ = conn.Close() }()
		_, msg, err := conn.ReadMessage()
		if err != nil {
			return
		}
		var start struct {
			Header struct {
				TaskID string `json:"task_id"`
			} `json:"header"`
		}
		_ = json.Unmarshal(msg, &start)
		_ = conn.WriteJSON(map[string]any{"header": map[string]any{"event": "task-started", "task_id": start.Header.TaskID}})
		// Drain continue-task + finish-task.
		_, _, _ = conn.ReadMessage()
		_, _, _ = conn.ReadMessage()
		// Emit corrupt non-MP3 binary frame.
		_ = conn.WriteMessage(websocket.BinaryMessage, []byte("definitely-not-an-mp3-frame"))
		_ = conn.WriteJSON(map[string]any{"header": map[string]any{"event": "task-finished", "task_id": start.Header.TaskID}})
	}))
	defer wsSrv.Close()

	_, err := NewDashScopeTTSWSDialect().Synthesize(context.Background(), DialectTarget{
		Provider:      "dashscope",
		ModelID:       "cosyvoice-v2",
		Endpoint:      wsSrv.URL,
		AuthKind:      AuthKindBearer,
		APIKey:        "ds-key",
		AllowLoopback: true,
	}, &SpeechRequest{
		Text:         "Hello",
		VoiceRef:     "longxiaochun",
		AudioFormat:  "mp3",
		SampleRateHz: 24000,
	}, nil)
	if err == nil {
		t.Fatal("expected DashScopeTTSWSDialect.Synthesize to reject corrupt MP3 output")
	}
	if diag, ok := aidiagnostic.FromError(err); !ok || diag.Diagnostic.Layer != aidiagnostic.WireDecode {
		t.Fatalf("expected WireDecode diagnostic for corrupt WS TTS audio, got %v", err)
	}
}

func TestRealtimeQwen38AndStrictReadyFixes(t *testing.T) {
	pcm24k := &runtimev1.AiRealtimeAudioFormat{
		Codec:             runtimev1.AiRealtimeAudioCodec_AI_REALTIME_AUDIO_CODEC_PCM_S16LE,
		SampleRateHz:      24000,
		ChannelCount:      1,
		FrameDurationMs:   20,
		MaximumFrameBytes: 960,
	}
	pcm16k := &runtimev1.AiRealtimeAudioFormat{
		Codec:             runtimev1.AiRealtimeAudioCodec_AI_REALTIME_AUDIO_CODEC_PCM_S16LE,
		SampleRateHz:      16000,
		ChannelCount:      1,
		FrameDurationMs:   20,
		MaximumFrameBytes: 640,
	}

	t.Run("dashscope_38_explicit_dialect", func(t *testing.T) {
		d := NewDashScopeRealtime38WSDialect()
		target := DialectTarget{Provider: "dashscope", ModelID: "qwen3.8-omni-flash-realtime", Endpoint: "https://dashscope.aliyuncs.com/compatible-mode/v1", APIKey: "k"}
		neg, err := NegotiateRealtimeInputAudio(DialectDashScopeRealtime38WS, target, pcm16k)
		if err != nil || neg.GetSampleRateHz() != 16000 {
			t.Fatalf("NegotiateRealtimeInputAudio(3.8) = %+v %v", neg, err)
		}
		codec, err := d.NewSessionCodec(target, &RealtimeSessionRequest{
			InputAudio:         pcm16k,
			SystemInstructions: "Be concise",
			VoiceRef:           "Tina",
			TurnDetection:      runtimev1.AiRealtimeTurnDetectionMode_AI_REALTIME_TURN_DETECTION_MODE_SERVER_VAD,
		})
		if err != nil {
			t.Fatalf("NewSessionCodec: %v", err)
		}
		defer codec.Close()
		frames, err := codec.OpenFrames("ev-1")
		if err != nil || len(frames) != 1 || !strings.Contains(string(frames[0]), `"enable_search":false`) || !strings.Contains(string(frames[0]), `"interrupt_response":false`) {
			t.Fatalf("dashscope 3.8 open frame mismatch: %s err=%v", string(frames[0]), err)
		}
		readyEcho := `{"type":"session.updated","session":{"model":"qwen3.8-omni-flash-realtime","modalities":["text","audio"],"audio":{"input":{"format":{"type":"pcm","sample_rate":16000,"sample_format":"s16le","channels":1,"packing":"interleaved","channel_layout":"mono"}},"output":{"format":{"type":"pcm","sample_rate":24000},"voice":"Tina"}},"input_audio_transcription":{"model":"qwen3-asr-flash-realtime"},"turn_detection":{"type":"server_vad","create_response":false,"interrupt_response":false},"enable_search":false,"tools":[]}}`
		evs, err := codec.DecodeFrame([]byte(readyEcho))
		if err != nil || len(evs) != 1 || evs[0].Kind != RealtimeEventSessionOpened {
			t.Fatalf("dashscope 3.8 strict ready echo failed: evs=%+v err=%v", evs, err)
		}
	})

	t.Run("openai_live_custom_voice_strict_ready", func(t *testing.T) {
		target := DialectTarget{Provider: "openai", ModelID: "gpt-live-1", Endpoint: "https://api.openai.com/v1", APIKey: "k"}
		codec, err := NewOpenAILiveWSDialect().NewSessionCodec(target, &RealtimeSessionRequest{
			InputAudio:      pcm24k,
			VoiceRef:        "cedar",
			InteractionMode: runtimev1.AiRealtimeInteractionMode_AI_REALTIME_INTERACTION_MODE_CONTINUOUS,
		})
		if err != nil {
			t.Fatalf("NewSessionCodec: %v", err)
		}
		defer codec.Close()
		if _, err := codec.OpenFrames("start-1"); err != nil {
			t.Fatalf("OpenFrames: %v", err)
		}
		exp := time.Now().Add(time.Hour).Unix()
		started := fmt.Sprintf(`{"type":"session.started","client_event_id":"start-1","session":{"id":"live_1","model":"gpt-live-1","status":"active","expires_at":%d,"store":false,"audio":{"format":{"type":"audio/pcm","rate":24000},"output":{"voice":"cedar"}},"delegation":{"type":"client"}}}`, exp)
		evs, err := codec.DecodeFrame([]byte(started))
		if err != nil || len(evs) != 1 || evs[0].Kind != RealtimeEventSessionOpened {
			t.Fatalf("openai.live_ws custom voice strict-ready rejected: evs=%+v err=%v", evs, err)
		}
	})

	t.Run("xai_custom_voice_strict_ready", func(t *testing.T) {
		target := DialectTarget{Provider: "xai", ModelID: "grok-voice-3", Endpoint: "https://api.x.ai/v1", APIKey: "k"}
		codec, err := NewOpenAIRealtimeWSDialect().NewSessionCodec(target, &RealtimeSessionRequest{
			InputAudio:         pcm24k,
			VoiceRef:           "ara",
			SystemInstructions: "Hi",
			TurnDetection:      runtimev1.AiRealtimeTurnDetectionMode_AI_REALTIME_TURN_DETECTION_MODE_MANUAL,
		})
		if err != nil {
			t.Fatalf("NewSessionCodec: %v", err)
		}
		defer codec.Close()
		updated := `{"type":"session.updated","session":{"model":"grok-voice-3","voice":"ara","instructions":"Hi","turn_detection":{"type":null},"tools":[],"audio":{"input":{"format":{"type":"audio/pcm","rate":24000},"transport":"json"},"output":{"format":{"type":"audio/pcm","rate":24000},"transport":"json"}}}}`
		evs, err := codec.DecodeFrame([]byte(updated))
		if err != nil || len(evs) != 1 || evs[0].Kind != RealtimeEventSessionOpened {
			t.Fatalf("xai custom voice strict-ready rejected: evs=%+v err=%v", evs, err)
		}
	})

	t.Run("openai_custom_tools_strict_ready", func(t *testing.T) {
		target := DialectTarget{Provider: "openai", ModelID: "gpt-realtime-2", Endpoint: "https://api.openai.com/v1", APIKey: "k"}
		codec, err := NewOpenAIRealtimeWSDialect().NewSessionCodec(target, &RealtimeSessionRequest{
			InputAudio:    pcm24k,
			TurnDetection: runtimev1.AiRealtimeTurnDetectionMode_AI_REALTIME_TURN_DETECTION_MODE_MANUAL,
			Tools:         []TextToolDefinition{{Name: "lookup_time", Description: "Time"}},
		})
		if err != nil {
			t.Fatalf("NewSessionCodec: %v", err)
		}
		defer codec.Close()
		updated := `{"type":"session.updated","session":{"type":"realtime","model":"gpt-realtime-2","truncation":"disabled","output_modalities":["audio"],"tools":[{"type":"function","name":"lookup_time"}],"audio":{"input":{"format":{"type":"audio/pcm","rate":24000},"turn_detection":null},"output":{"format":{"type":"audio/pcm","rate":24000}}}}}`
		evs, err := codec.DecodeFrame([]byte(updated))
		if err != nil || len(evs) != 1 || evs[0].Kind != RealtimeEventSessionOpened {
			t.Fatalf("openai custom tools strict-ready rejected: evs=%+v err=%v", evs, err)
		}
	})
}

func TestSurfaceHonestyEmbedMusicAndGeminiDisableTaskType(t *testing.T) {
	// 1. Gemini Embedding 2 with DisableTaskType=true omits taskType on wire.
	var captured map[string]any
	gemSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_ = json.NewDecoder(r.Body).Decode(&captured)
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]any{"embedding": map[string]any{"values": []float64{0.1, 0.2}}})
	}))
	defer gemSrv.Close()
	_, err := NewGeminiEmbedDialect().Embed(context.Background(), DialectTarget{
		Provider:      "gemini",
		ModelID:       "gemini-embedding-2",
		Endpoint:      gemSrv.URL + "/v1beta/openai",
		AuthKind:      AuthKindAPIKeyHeader,
		APIKey:        "gem-key",
		AllowLoopback: true,
		Quirks:        &DialectQuirks{DisableTaskType: true},
	}, &EmbedRequest{Texts: []string{"hello"}, Purpose: "query"}, nil)
	if err != nil {
		t.Fatalf("GeminiEmbed(DisableTaskType): %v", err)
	}
	if _, hasTaskType := captured["taskType"]; hasTaskType {
		t.Fatalf("DisableTaskType=true must omit taskType on wire: %+v", captured)
	}

	// 2. Embed dialects reject unsupported/unreviewed Purpose pre-send per EmbedPurposeMode.
	target := DialectTarget{Provider: "test", ModelID: "m", Endpoint: "https://example.invalid", APIKey: "k"}
	unsupportedTarget := target
	unsupportedTarget.Quirks = &DialectQuirks{EmbedPurposeMode: EmbedPurposeModeUnsupported}
	if _, err := NewOpenAIEmbeddingsDialect().Embed(context.Background(), unsupportedTarget, &EmbedRequest{Texts: []string{"a"}, Purpose: "retrieval_query"}, nil); err == nil {
		t.Fatal("openai.embeddings with EmbedPurposeModeUnsupported must reject purpose")
	}
	if _, err := NewOpenAIEmbeddingsDialect().Embed(context.Background(), target, &EmbedRequest{Texts: []string{"a"}, Purpose: "unreviewed_custom_purpose"}, nil); err == nil {
		t.Fatal("openai.embeddings with EmbedPurposeModeNeutral must reject unreviewed purpose")
	}
	if _, err := NewVolcengineMultimodalEmbedDialect().Embed(context.Background(), target, &EmbedRequest{Texts: []string{"a"}, Purpose: "query"}, nil); err == nil {
		t.Fatal("volcengine.multimodal_embed must reject unsupported purpose")
	}
	if _, err := NewQianfanEmbedV2Dialect().Embed(context.Background(), target, &EmbedRequest{Texts: []string{"a"}, Purpose: "query"}, nil); err == nil {
		t.Fatal("qianfan.embed_v2 must reject unsupported purpose")
	}

	// 3. Music dialects reject unsupported Instrumental / OutputFormat pre-send.
	if _, err := NewStabilityAudioDialect().GenerateMusic(context.Background(), target, &MusicRequest{Prompt: "beat", Instrumental: true}, nil); err == nil {
		t.Fatal("stability.audio must reject unsupported instrumental")
	}
	if _, err := NewLoudlyMusicDialect().GenerateMusic(context.Background(), target, &MusicRequest{Prompt: "beat", Instrumental: true}, nil); err == nil {
		t.Fatal("loudly.music must reject unsupported instrumental")
	}
	if _, err := NewGeminiLyriaDialect().GenerateMusic(context.Background(), target, &MusicRequest{Prompt: "beat", OutputFormat: "wav"}, nil); err == nil {
		t.Fatal("gemini.lyria must reject unsupported wav output_format")
	}

	// 4. pollAsyncMusicToResult preserves obs.Diagnostic on failure.
	failSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]any{
			"data": map[string]any{
				"id":          "trk-fail",
				"generations": []map[string]any{{"session_id": "gen-1", "format": "mp3", "status": "failed"}},
			},
		})
	}))
	defer failSrv.Close()
	mubertTarget := DialectTarget{Provider: "mubert", ModelID: "mubert-track", Endpoint: failSrv.URL, APIKey: "cid::tok", AllowLoopback: true}
	receipt := &AsyncTaskReceipt{
		Version: AsyncTaskReceiptVersion, DialectID: DialectMubertMusic, Capability: aicapabilities.MusicGenerate,
		TaskID: "trk-fail", QueryPathTemplate: "/public/tracks/{task_id}", EndpointOrigin: failSrv.URL, BindingOwner: "mubert",
		Extra: map[string]string{"generation_id": "gen-1"},
	}
	_, err = pollAsyncMusicToResult(WithProviderPollWait(context.Background(), immediateProviderPollWait), NewMubertMusicDialect(), mubertTarget, receipt)
	diagErr, ok := aidiagnostic.FromError(err)
	if !ok || diagErr.Diagnostic.Layer != aidiagnostic.UpstreamOrEngine || diagErr.Diagnostic.UpstreamCode != "failed" {
		t.Fatalf("pollAsyncMusicToResult lost diagnostic: err=%v", err)
	}
	if errors.Is(err, context.Canceled) {
		t.Fatal("failed music task must not report context.Canceled")
	}
}
