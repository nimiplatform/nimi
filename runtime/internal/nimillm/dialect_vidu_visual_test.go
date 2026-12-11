package nimillm

import (
	"context"
	"encoding/json"
	"fmt"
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
		_, _ = w.Write([]byte(`{"id":"portrait","status":"success"}`))
	})
	mux.HandleFunc("DELETE /live/v1/avatars/portrait", func(w http.ResponseWriter, r *http.Request) {
		_, _ = w.Write([]byte(`{}`))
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
		_ = json.NewEncoder(w).Encode(map[string]any{"live": map[string]string{"id": "1234", "model": "vidu-s3", "status": "waiting"}, "managed_rtc": map[string]any{"provider": "artc", "user_id": "viewer", "channel_id": "room", "app_id": "app", "token": "only-for-test", "token_expire_at": time.Now().Add(time.Hour).Unix()}})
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
		defer func() { _ = c.Close() }()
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
				if err := c.WriteJSON(map[string]any{"type": 2, "payload": map[string]any{"conn_init_ack": map[string]any{"success": ok, "error_code": "NOT_READY"}}}); err != nil {
					t.Errorf("write control acknowledgment: %v", err)
					return
				}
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
			_, _ = w.Write([]byte(`{"live":{"id":"1234","status":"ended","billed_seconds":"3","credits_cost":3}}`))
			return
		}
		_, _ = w.Write([]byte(`{"live":{"id":"1234","status":"on_live"}}`))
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
	defer func() { _, _ = session.Close(context.Background()) }()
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
	bill, err := session.Close(context.Background())
	if err != nil || !bill.Ended || bill.BilledSeconds == nil || *bill.BilledSeconds != 3 || bill.CreditsCost == nil || *bill.CreditsCost != 3 {
		t.Fatal("unconfirmed closure", err)
	}
}

func TestViduVisualDisconnectSignalsBeforeRemoteAccountingAndAllowsAnotherSession(t *testing.T) {
	var nextID atomic.Int32
	disconnect := make(chan struct{})
	accounting := make(chan struct{})
	allowAccounting := make(chan struct{})
	var pollAttempt atomic.Int32
	mux := http.NewServeMux()
	mux.HandleFunc("POST /component", func(w http.ResponseWriter, r *http.Request) {
		id := fmt.Sprint(nextID.Add(1))
		_ = json.NewEncoder(w).Encode(map[string]any{
			"live":        map[string]string{"id": id, "model": "visual-model", "status": "waiting"},
			"managed_rtc": map[string]any{"provider": "artc", "user_id": "viewer", "channel_id": "room", "app_id": "app", "token": "fixture", "token_expire_at": time.Now().Add(time.Hour).Unix()},
		})
	})
	mux.HandleFunc("GET /live/v1/external-lives/{id}/stream", func(w http.ResponseWriter, r *http.Request) {
		upgrader := websocket.Upgrader{}
		conn, err := upgrader.Upgrade(w, r, nil)
		if err != nil {
			return
		}
		defer func() { _ = conn.Close() }()
		if _, _, err := conn.ReadMessage(); err != nil {
			return
		}
		if err := conn.WriteJSON(map[string]any{"type": 2, "payload": map[string]any{"conn_init_ack": map[string]any{"success": true}}}); err != nil {
			return
		}
		if r.PathValue("id") == "1" {
			<-disconnect
		} else {
			_, _, _ = conn.ReadMessage()
		}
	})
	mux.HandleFunc("GET /live/v1/lives/{id}", func(w http.ResponseWriter, r *http.Request) {
		if r.PathValue("id") == "1" {
			if pollAttempt.Add(1) == 1 {
				close(accounting)
				http.Error(w, "billing temporarily unavailable", http.StatusServiceUnavailable)
				return
			}
			select {
			case <-allowAccounting:
			case <-r.Context().Done():
				return
			}
		}
		_, _ = w.Write([]byte(`{"live":{"status":"ended","billed_seconds":"3","credits_cost":2}}`))
	})
	server := httptest.NewServer(mux)
	defer server.Close()
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	target := DialectTarget{Endpoint: server.URL, ModelID: "visual-model", APIKey: "fixture", AllowLoopback: true}
	open := func() (VisualControl, *runtimev1.VisualPresentation, error) {
		return openViduLive(ctx, NewViduPortraitDialect(), target, "/component", "component", nil, "")
	}
	first, grant, err := open()
	if err != nil {
		t.Fatal(err)
	}
	if grant.Transport != "artc" || first.InputAudio().GetMaximumFrameBytes() == 0 {
		t.Fatal("opening did not expose transport and negotiated audio")
	}
	close(disconnect)
	defer close(allowAccounting)
	select {
	case <-first.Done():
		if first.EndReason() != runtimev1.VisualSessionEndReason_VISUAL_SESSION_END_REASON_REMOTE_DISCONNECTED {
			t.Fatal(first.EndReason())
		}
	case <-time.After(time.Second):
		t.Fatal("local termination waited for accounting")
	}
	select {
	case <-accounting:
	case <-ctx.Done():
		t.Fatal("first provider accounting request did not run")
	}
	second, _, err := open()
	if err != nil {
		t.Fatal(err)
	}
	if result, err := second.Close(context.Background()); err != nil || !result.Ended {
		t.Fatalf("replacement session did not close: %+v %v", result, err)
	}
	t.Log("terminal event arrived immediately and another session opened while first provider accounting was unavailable")
}

func TestViduVisualHandshakeUsesTargetAuthKind(t *testing.T) {
	for _, tc := range []struct {
		kind AuthKind
		want string
	}{{AuthKindRawKey, "fixture"}, {AuthKindToken, "Token fixture"}} {
		t.Run(string(tc.kind), func(t *testing.T) {
			seen := make(chan string, 1)
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				seen <- r.Header.Get("Authorization")
				w.WriteHeader(http.StatusUnauthorized)
			}))
			defer server.Close()
			session := &ViduVisualSession{liveID: "fixture", target: DialectTarget{AuthKind: tc.kind, APIKey: "fixture", Endpoint: server.URL, AllowLoopback: true}}
			if err := session.connect(t.Context()); err == nil {
				t.Fatal("expected fixture to reject handshake")
			}
			select {
			case header := <-seen:
				if header != tc.want {
					t.Errorf("got %q, want %q", header, tc.want)
				}
			default:
				t.Fatal("handshake never reached endpoint")
			}
		})
	}
}
