package nimillm

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"

	"github.com/nimiplatform/nimi/runtime/internal/aicapabilities"
)

func TestPikaInputUploadValidationAndCleanupStates(t *testing.T) {
	valid := PikaInputUpload{ContentIndex: 0, URL: "https://example.com/owned.png", PutComplete: true}
	if err := ValidatePikaInputUpload(valid); err != nil {
		t.Fatalf("valid upload rejected: %v", err)
	}
	for name, bad := range map[string]PikaInputUpload{
		"negative index": {ContentIndex: -1, URL: "https://example.com/owned.png", PutComplete: true},
		"empty url":      {ContentIndex: 0, URL: "", PutComplete: true},
		"oversized url":  {ContentIndex: 0, URL: "https://example.com/" + strings.Repeat("a", 8200), PutComplete: true},
		"file scheme":    {ContentIndex: 0, URL: "file:///etc/passwd", PutComplete: true},
		"userinfo url":   {ContentIndex: 0, URL: "https://secret@example.com/owned.png", PutComplete: true},
	} {
		t.Run("validate/"+name, func(t *testing.T) {
			if err := ValidatePikaInputUpload(bad); err == nil {
				t.Fatalf("invalid upload %+v admitted", bad)
			}
		})
	}

	if res := CleanupPikaInputs(context.Background(), MediaAdapterConfig{}, nil); res.State != "not_required" {
		t.Fatalf("empty cleanup state=%+v", res)
	}

	var deletes atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		deletes.Add(1)
		if r.Method != http.MethodDelete || r.URL.Path != "/v1/media/uploads" || r.Header.Get("Authorization") != "Bearer test-key" {
			t.Errorf("unexpected cleanup request: %s %s", r.Method, r.URL.String())
		}
		switch r.URL.Query().Get("url") {
		case "https://example.com/owned":
			w.WriteHeader(http.StatusNoContent)
		case "https://example.com/already-gone":
			w.WriteHeader(http.StatusNotFound)
		default:
			w.WriteHeader(http.StatusServiceUnavailable)
		}
	}))
	defer server.Close()
	cfg := MediaAdapterConfig{BaseURL: server.URL, APIKey: "test-key", AllowLoopbackEndpoint: true}

	// Unconfirmed PUT must never issue DELETE.
	res := CleanupPikaInputs(context.Background(), cfg, []PikaInputUpload{{ContentIndex: 0, URL: "https://example.com/owned", PutComplete: false}})
	if res.State != "unconfirmed" || res.Unconfirmed != 1 || deletes.Load() != 0 {
		t.Fatalf("unconfirmed PUT triggered DELETE: res=%+v deletes=%d", res, deletes.Load())
	}

	// Confirmed PUTs record deleted and absent cleanly.
	res = CleanupPikaInputs(context.Background(), cfg, []PikaInputUpload{
		{ContentIndex: 0, URL: "https://example.com/owned", PutComplete: true},
		{ContentIndex: 1, URL: "https://example.com/already-gone", PutComplete: true},
	})
	if res.State != "deleted" || res.Deleted != 1 || res.Absent != 1 || deletes.Load() != 2 {
		t.Fatalf("confirmed cleanup mismatch: res=%+v deletes=%d", res, deletes.Load())
	}

	// Missing API key fails closed as unconfirmed without network IO.
	before := deletes.Load()
	res = CleanupPikaInputs(context.Background(), MediaAdapterConfig{BaseURL: server.URL, AllowLoopbackEndpoint: true}, []PikaInputUpload{valid})
	if res.State != "unconfirmed" || res.Unconfirmed != 1 || deletes.Load() != before {
		t.Fatalf("missing key cleanup mismatch: res=%+v", res)
	}
}

func TestPikaOriginalTaskTerminalValidatesReceiptAndStatus(t *testing.T) {
	status := "completed"
	jobID := "original"
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet || r.URL.Path != "/v1/media/jobs/original" {
			t.Errorf("unexpected query: %s %s", r.Method, r.URL.Path)
		}
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]any{"id": jobID, "status": status})
	}))
	defer server.Close()

	cfg := MediaAdapterConfig{BaseURL: server.URL, APIKey: "test-key", AllowLoopbackEndpoint: true}
	receipt := &AsyncTaskReceipt{
		Version:           AsyncTaskReceiptVersion,
		DialectID:         DialectPikaVideo,
		Capability:        aicapabilities.VideoGenerate,
		TaskID:            "original",
		QueryPathTemplate: pikaQueryPath,
		EndpointOrigin:    server.URL,
		BindingOwner:      "pika",
		ExpectedMIME:      "video/mp4",
	}

	for _, tc := range []struct {
		state    string
		id       string
		terminal bool
		wantErr  bool
	}{
		{"queued", "original", false, false},
		{"running", "original", false, false},
		{"completed", "original", true, false},
		{"failed", "original", true, false},
		{"cancelled", "original", true, false},
		{"completed", "other", false, true},
		{"unknown", "original", false, true},
	} {
		t.Run(tc.state+"/"+tc.id, func(t *testing.T) {
			status, jobID = tc.state, tc.id
			got, err := PikaOriginalTaskTerminal(context.Background(), cfg, receipt)
			if (err != nil) != tc.wantErr || got != tc.terminal {
				t.Fatalf("terminal=%v err=%v want terminal=%v wantErr=%v", got, err, tc.terminal, tc.wantErr)
			}
		})
	}
}

func TestPikaInputCleanupContinuesAfterOneFailureWithoutClaimingAllDeleted(t *testing.T) {
	var calls atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls.Add(1)
		if r.Method != "DELETE" {
			t.Error("cleanup created work")
		}
		if strings.HasSuffix(r.URL.Query().Get("url"), "/a") {
			w.WriteHeader(503)
		} else {
			w.WriteHeader(204)
		}
	}))
	defer server.Close()
	result := CleanupPikaInputs(context.Background(), MediaAdapterConfig{BaseURL: server.URL, APIKey: "test-key", AllowLoopbackEndpoint: true}, []PikaInputUpload{{ContentIndex: 0, URL: "https://example.com/a", PutComplete: true}, {ContentIndex: 1, URL: "https://example.com/b", PutComplete: true}})
	if result.State != "failed" || result.Failed != 1 || result.Deleted != 1 || calls.Load() != 2 {
		t.Fatal(result, calls.Load())
	}
}
