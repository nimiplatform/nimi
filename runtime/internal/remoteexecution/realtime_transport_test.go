package remoteexecution

import (
	"bufio"
	"context"
	"crypto/sha1"
	"encoding/base64"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"strings"
	"testing"
	"time"

	"github.com/gorilla/websocket"
	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/endpointsec"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
	"github.com/nimiplatform/nimi/runtime/internal/nimillm"
)

func TestRealtimeHandshakeKeepsProviderStatus(t *testing.T) {
	for status, want := range map[int]runtimev1.ReasonCode{
		http.StatusUnauthorized:    runtimev1.ReasonCode_AI_PROVIDER_AUTH_FAILED,
		http.StatusForbidden:       runtimev1.ReasonCode_AI_PROVIDER_AUTH_FAILED,
		http.StatusTooManyRequests: runtimev1.ReasonCode_AI_PROVIDER_RATE_LIMITED,
		http.StatusNotFound:        runtimev1.ReasonCode_AI_MODEL_NOT_FOUND,
	} {
		err := normalizeRealtimeDialError(&endpointsec.WebSocketHandshakeError{StatusCode: status})
		if reason, ok := grpcerr.ExtractReasonCode(err); !ok || reason != want {
			t.Errorf("handshake HTTP %d: got %v; want %v", status, reason, want)
		}
	}
}

func realtimeTransportPipe(t *testing.T) (*providerRealtimeSession, net.Conn) {
	t.Helper()
	client, peer := net.Pipe()
	t.Cleanup(func() { _ = client.Close(); _ = peer.Close() })
	ready := make(chan error, 1)
	go func() {
		req, err := http.ReadRequest(bufio.NewReader(peer))
		if err != nil {
			ready <- err
			return
		}
		digest := sha1.Sum([]byte(req.Header.Get("Sec-WebSocket-Key") + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11"))
		_, err = fmt.Fprintf(peer, "HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: %s\r\n\r\n", base64.StdEncoding.EncodeToString(digest[:]))
		ready <- err
	}()
	dialer := websocket.Dialer{NetDialContext: func(context.Context, string, string) (net.Conn, error) { return client, nil }}
	conn, _, err := dialer.DialContext(context.Background(), "ws://fixture.invalid/realtime", nil)
	if err != nil {
		t.Fatal(err)
	}
	if err := <-ready; err != nil {
		t.Fatal(err)
	}
	return &providerRealtimeSession{conn: conn, transport: client, events: make(chan []byte, 1), errors: make(chan error, 1), done: make(chan struct{})}, peer
}

func TestRealtimePeerCloseAvailableBeforeOpeningWriteReturns(t *testing.T) {
	session, peer := realtimeTransportPipe(t)
	if err := peer.SetDeadline(time.Now().Add(3 * time.Second)); err != nil {
		t.Fatal(err)
	}
	// Pause after the native close acknowledgement. The writer has already
	// seen ErrCloseSent but ReadMessage has not returned to the loop yet.
	ack := session.conn.CloseHandler()
	acknowledged, release := make(chan struct{}), make(chan struct{})
	defer func() {
		select {
		case <-release:
		default:
			close(release)
		}
	}()
	session.conn.SetCloseHandler(func(code int, text string) error {
		err := ack(code, text)
		close(acknowledged)
		<-release
		return err
	})
	go session.readLoop()
	rejected := []byte(`{"type":"error","error":{"code":"insufficient_quota"}}`)
	closing := websocket.FormatCloseMessage(websocket.ClosePolicyViolation, "private-close-text")
	for _, frame := range []struct {
		kind byte
		data []byte
	}{{websocket.TextMessage, rejected}, {websocket.CloseMessage, closing}} {
		if _, err := peer.Write(append([]byte{0x80 | frame.kind, byte(len(frame.data))}, frame.data...)); err != nil {
			t.Fatal(err)
		}
	}
	var reply [128]byte
	if _, err := peer.Read(reply[:]); err != nil || reply[0]&0x0f != websocket.CloseMessage {
		t.Fatalf("missing close acknowledgement: %v", err)
	}
	<-acknowledged
	ctx, cancel := context.WithTimeout(t.Context(), time.Second)
	defer cancel()
	err := session.Send(ctx, []byte(`{"type":"session.update"}`))
	if !errors.Is(err, websocket.ErrCloseSent) {
		t.Fatalf("unexpected opening write: %v", err)
	}
	select {
	case raw := <-session.Events():
		if string(raw) != string(rejected) {
			t.Fatal("lost earlier rejection")
		}
	default:
		t.Fatal("missing buffered rejection")
	}
	select {
	case cause := <-session.Errors():
		var closed *websocket.CloseError
		if !errors.As(cause, &closed) || closed.Code != websocket.ClosePolicyViolation || closed.Text != "" {
			t.Fatal("missing or unsafe peer close")
		}
	default:
		t.Fatal("close code unavailable when opening write failed")
	}
	close(release)
	select {
	case _, ok := <-session.Errors():
		if ok {
			t.Fatal("duplicate close error")
		}
	case <-ctx.Done():
		t.Fatal("reader did not terminate")
	}
}

func TestRealtimeOpeningWriteFailureClasses(t *testing.T) {
	for cause, want := range map[error]string{websocket.ErrCloseSent: "websocket-close-sent", net.ErrClosed: "network-closed", io.ErrClosedPipe: "closed-pipe"} {
		if class := RealtimeTransportFailureClass(fmt.Errorf("private-value: %w", cause)); class != want {
			t.Errorf("class=%q, want %q", class, want)
		}
	}
}

func TestRealtimeUsesCapturedConnectionOriginAndProxyPrefix(t *testing.T) {
	transport := nimillm.RealtimeTransport{BasePaths: []string{"/v1"}, Path: "/v1/realtime", ModelQuery: true}
	for _, base := range []string{"https://api.openai.com/v1", "https://proxy.example/gateway/v1", "https://proxy.example/gateway"} {
		got, err := materializeRealtimeEndpoint(base, transport, "captured-model")
		u, _ := url.Parse(got)
		original, _ := url.Parse(base)
		if err != nil || u.Host != original.Host || u.Scheme != "wss" || u.Query().Get("model") != "captured-model" {
			t.Fatalf("materialize: %s %v", got, err)
		}
		if original.Host == "proxy.example" && u.Path != "/gateway/v1/realtime" {
			t.Fatalf("proxy prefix lost: %s", got)
		}
	}
	if _, err := materializeRealtimeEndpoint("", transport, "model"); err == nil {
		t.Fatal("empty capture used an ambient endpoint")
	}
	dash := nimillm.RealtimeTransport{BasePaths: []string{"/compatible-mode/v1"}, Path: "/api-ws/v1/realtime", ModelQuery: true}
	got, err := materializeRealtimeEndpoint("https://ws-example.cn-beijing.maas.aliyuncs.com/compatible-mode/v1", dash, "captured")
	if err != nil || !strings.HasPrefix(got, "wss://ws-example.cn-beijing.maas.aliyuncs.com/api-ws/v1/realtime?") {
		t.Fatalf("workspace changed: %s %v", got, err)
	}
}

func TestRealtimePreservesEscapedProxyPrefix(t *testing.T) {
	transport := nimillm.RealtimeTransport{BasePaths: []string{"/v1"}, Path: "/v1/realtime", ModelQuery: true}
	for _, path := range []string{"/gateway%2Ftenant", "/gateway%2ftenant", "/percent%25tenant", "/ordinary"} {
		for _, suffix := range []string{"/v1", "/v1/", ""} {
			got, err := materializeRealtimeEndpoint("https://proxy.example"+path+suffix+"?scope=a%2Fb", transport, "model")
			if err != nil {
				t.Fatal(err)
			}
			u, err := url.Parse(got)
			if err != nil || u.RequestURI() != path+"/v1/realtime?model=model&scope=a%2Fb" {
				t.Fatalf("proxy request-target changed: %s (%v)", got, err)
			}
		}
	}
}

func TestGeminiLiveUsesBothCurrentAPIBaseFormsWithoutChangingOrigin(t *testing.T) {
	transport := nimillm.RealtimeTransport{BasePaths: []string{"/v1beta/openai", "/v1beta"}, Path: "/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent", APIKeyHeader: "x-goog-api-key"}
	for _, suffix := range []string{"", "/v1beta", "/v1beta/openai", "/v1beta/openai/"} {
		actual, err := materializeRealtimeEndpoint("https://gateway.example/tenant%2Froute"+suffix, transport, "gemini-4-live")
		if err != nil || actual != "wss://gateway.example/tenant%2Froute/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent" {
			t.Fatal(actual, err)
		}
	}
}

func TestRealtimeStalledWriterIsReleasedByCancelOrClose(t *testing.T) {
	for _, action := range []string{"cancel", "close"} {
		t.Run(action, func(t *testing.T) {
			session, _ := realtimeTransportPipe(t)
			ctx, cancel := context.WithCancel(context.Background())
			defer cancel()
			sent := make(chan error, 1)
			go func() { sent <- session.Send(ctx, []byte(`{"type":"input_audio_buffer.append","audio":"AAAA"}`)) }()
			select {
			case err := <-sent:
				t.Fatalf("peer did not stall: %v", err)
			case <-time.After(30 * time.Millisecond):
			}
			closed := make(chan struct{})
			if action == "cancel" {
				cancel()
			} else {
				go func() { _ = session.Close(); close(closed) }()
			}
			select {
			case err := <-sent:
				if err == nil || action == "cancel" && !errors.Is(err, context.Canceled) {
					t.Fatalf("send outcome: %v", err)
				}
			case <-time.After(time.Second):
				t.Fatal("stalled Send did not terminate")
			}
			if action == "cancel" {
				go func() { _ = session.Close(); close(closed) }()
			}
			select {
			case <-closed:
			case <-time.After(time.Second):
				t.Fatal("Close waited for stalled writer")
			}
			if err := session.Send(context.Background(), []byte("late")); err == nil {
				t.Fatal("closed session accepted late send")
			}
		})
	}
}

func TestRealtimeTransportKeepsGeminiModelOutOfURL(t *testing.T) {
	endpoint := "wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent"
	got, err := realtimeProviderURL(endpoint, "gemini-4-live", false)
	if err != nil || got != endpoint {
		t.Fatalf("native endpoint=%q err=%v", got, err)
	}
	got, err = realtimeProviderURL("wss://api.openai.com/v1/realtime", "gpt-realtime-2.1", true)
	u, _ := url.Parse(got)
	if err != nil || u.Query().Get("model") != "gpt-realtime-2.1" {
		t.Fatalf("existing endpoint=%q err=%v", got, err)
	}
	for _, bad := range []string{"http://host/ws", "wss://secret@host/ws", "wss://host/ws#fragment"} {
		if _, err := realtimeProviderURL(bad, "model", false); err == nil {
			t.Fatalf("unsafe endpoint accepted: %s", bad)
		}
	}
}
