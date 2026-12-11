package nimillm

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"
	"time"

	"github.com/gorilla/websocket"
	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
)

func TestViduPortraitControlLifecycle(t *testing.T) {
	var ended atomic.Bool
	var initialized atomic.Int32
	frames := make(chan int, 8)
	mux := http.NewServeMux()
	mux.HandleFunc("POST /live/v1/avatars", func(w http.ResponseWriter, r *http.Request) {
		var body struct {
			ImageURI string `json:"image_uri"`
		}
		if json.NewDecoder(r.Body).Decode(&body) != nil || body.ImageURI != "data:image/png;base64,AA==" {
			t.Error("missing captured portrait input")
		}
		w.Write([]byte(`{"id":"portrait","status":"success"}`))
	})
	mux.HandleFunc("DELETE /live/v1/avatars/portrait", func(w http.ResponseWriter, r *http.Request) {
		w.Write([]byte(`{}`))
	})
	mux.HandleFunc("POST /live/s_avatar/component", func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Token example-fixture" {
			t.Error("invalid HTTP authentication")
		}
		var req struct {
			Model    string
			AvatarID string `json:"avatar_id"`
		}
		if json.NewDecoder(r.Body).Decode(&req) != nil || req.Model != "vidu-s3" || req.AvatarID != "portrait" {
			t.Error("invalid create")
		}
		json.NewEncoder(w).Encode(map[string]any{"live": map[string]string{"id": "1234", "model": "vidu-s3", "status": "waiting"}, "managed_rtc": map[string]any{"provider": "artc", "user_id": "viewer", "channel_id": "room", "app_id": "app", "token": "only-for-test", "token_expire_at": time.Now().Add(time.Hour).Unix()}})
	})
	mux.HandleFunc("GET /live/v1/external-lives/1234/stream", func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Token example-fixture" || r.URL.Query().Get("conn_id") != "1" {
			t.Error("invalid control handshake")
		}
		up := websocket.Upgrader{}
		c, err := up.Upgrade(w, r, nil)
		if err != nil {
			return
		}
		defer c.Close()
		for {
			kind, body, err := c.ReadMessage()
			if err != nil {
				return
			}
			if kind == websocket.BinaryMessage {
				if len(body) != 960 {
					t.Error("wrong PCM frame size")
				}
				frames <- 0
				continue
			}
			var frame struct {
				Type    int
				Payload json.RawMessage
			}
			if json.Unmarshal(body, &frame) != nil {
				return
			}
			if frame.Type == 1 {
				ok := initialized.Add(1) > 1
				c.WriteJSON(map[string]any{"type": 2, "payload": map[string]any{"conn_init_ack": map[string]any{"success": ok, "error_code": "NOT_READY"}}})
				continue
			}
			if frame.Type == 5 {
				ended.Store(true)
				return
			}
			frames <- frame.Type
		}
	})
	mux.HandleFunc("GET /live/v1/lives/1234", func(w http.ResponseWriter, r *http.Request) {
		if ended.Load() {
			w.Write([]byte(`{"live":{"id":"1234","status":"ended","billed_seconds":"3","credits_cost":3}}`))
			return
		}
		w.Write([]byte(`{"live":{"id":"1234","status":"on_live"}}`))
	})
	srv := httptest.NewServer(mux)
	defer srv.Close()
	d := NewViduPortraitDialect()
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	session, presentation, err := d.OpenVisual(ctx, DialectTarget{Endpoint: srv.URL, ModelID: "vidu-s3", APIKey: "example-fixture", AllowLoopback: true}, VisualSessionInput{
		Request:     &runtimev1.OpenVisualSessionRequest{Source: &runtimev1.OpenVisualSessionRequest_Portrait{Portrait: &runtimev1.PortraitSessionInput{Resolution: "720p"}}},
		PortraitURI: "data:image/png;base64,AA==",
	})
	if err != nil {
		t.Fatal(err)
	}
	defer session.Close()
	if presentation.JoinToken != "only-for-test" || presentation.ChannelId != "room" {
		t.Fatal("incorrect presentation material")
	}
	input := &runtimev1.AppendVisualSessionInputRequest{Generation: 1, Sequence: 1, Input: &runtimev1.AppendVisualSessionInputRequest_PcmAudio{PcmAudio: make([]byte, 960)}}
	if err := session.Append(ctx, input); err != nil {
		t.Fatal(err)
	}
	next, err := session.Interrupt(ctx, 1)
	if err != nil || next != 2 {
		t.Fatal("interrupt failed", err)
	}
	input.Sequence++
	if err := session.Append(ctx, input); err == nil {
		t.Fatal("old PCM accepted")
	}
	input.Generation, input.Sequence = next, 1
	if err := session.Append(ctx, input); err != nil {
		t.Fatal(err)
	}
	for _, want := range []int{0, 7, 0} {
		select {
		case got := <-frames:
			if got != want {
				t.Fatalf("frame %d, want %d", got, want)
			}
		case <-ctx.Done():
			t.Fatal(ctx.Err())
		}
	}
	bill, err := session.Close()
	if err != nil || !bill.GetEnded() || bill.GetBilledSeconds() != 3 || bill.GetCreditsCost() != 3 {
		t.Fatal("unconfirmed closure", err)
	}
}
