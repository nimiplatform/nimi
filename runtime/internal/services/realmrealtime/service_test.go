package realmrealtime

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/realtimecore"
	accountservice "github.com/nimiplatform/nimi/runtime/internal/services/account"
	"golang.org/x/net/websocket"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/metadata"
	"google.golang.org/grpc/status"
)

type chatReplayStream struct {
	runtimev1.RuntimeRealmRealtimeService_SubscribeRealmRealtimeEventsServer
	ctx    context.Context
	events chan *runtimev1.SubscribeRealmRealtimeEventsResponse
}

func (s *chatReplayStream) Context() context.Context { return s.ctx }
func (s *chatReplayStream) Send(event *runtimev1.SubscribeRealmRealtimeEventsResponse) error {
	select {
	case s.events <- event:
		return nil
	case <-s.ctx.Done():
		return s.ctx.Err()
	}
}

func sendChatRecall(conn *websocket.Conn, chatID, sessionID string, i int) error {
	frame := fmt.Sprintf(`42["chat:event",{"subscriptionId":%q,"streamId":"stream","seq":%d,"eventId":"e%d","chatId":%q,"kind":"message.recalled","actorId":"user","occurredAt":"2026-01-01T00:00:00Z","payload":{"chatId":%q,"messageId":"m%d","recalledAt":"2026-01-01T00:00:00Z"}}]`, sessionID, i, i, chatID, chatID, i)
	return websocket.Message.Send(conn, frame)
}

func sendChatReplay(conn *websocket.Conn, chatID, sessionID string, count int) error {
	for i := 1; i <= count; i++ {
		if err := sendChatRecall(conn, chatID, sessionID, i); err != nil {
			return err
		}
	}
	return websocket.Message.Send(conn, fmt.Sprintf(`42["chat:session.ready",{"chatId":%q,"sessionId":%q,"resumeToken":"token","lastAckSeq":0,"highWatermarkSeq":%d,"replayWindowStartSeq":1}]`, chatID, sessionID, count))
}

func TestChatReplayBeforeOpenAck(t *testing.T) {
	for _, replay := range []struct {
		count   int
		session string
	}{{127, "session-1"}, {128, "session-1"}, {129, "session-1"}, {200, "session-1"}, {1, "other-session"}} {
		count := replay.count
		t.Run(fmt.Sprintf("%d/%s", count, replay.session), func(t *testing.T) {
			ctx, cancel := context.WithTimeout(realmOpenContext(t.Context()), 4*time.Second)
			defer cancel()
			sent, acknowledge := make(chan struct{}), make(chan struct{})
			server := newSocketIOServer(t, func(conn *websocket.Conn, _ string) {
				var frame string
				if websocket.Message.Receive(conn, &frame) != nil || !strings.Contains(frame, "chat:session.open") {
					t.Error("expected chat open")
					return
				}
				if err := sendChatReplay(conn, "chat-1", "session-1", count); err != nil {
					t.Error(err)
					return
				}
				close(sent)
				select {
				case <-ctx.Done():
					return
				case <-acknowledge:
				}
				_ = websocket.Message.Send(conn, fmt.Sprintf(`431[{"status":"opened","sessionId":%q}]`, replay.session))
				if websocket.Message.Receive(conn, &frame) == nil {
					_ = websocket.Message.Send(conn, `432[{"status":"ok"}]`)
				}
			})
			service := New(nil, newInitialRealmAccount(server.URL))
			defer service.Close()
			channel, err := service.OpenRealmRealtimeChannel(ctx, &runtimev1.OpenRealmRealtimeChannelRequest{})
			if err != nil {
				t.Fatal(err)
			}
			stream := &chatReplayStream{ctx: ctx, events: make(chan *runtimev1.SubscribeRealmRealtimeEventsResponse, count+1)}
			done := make(chan error, 1)
			go func() {
				done <- service.SubscribeRealmRealtimeEvents(&runtimev1.SubscribeRealmRealtimeEventsRequest{
					ChannelId: channel.ChannelId, Target: &runtimev1.SubscribeRealmRealtimeEventsRequest_Chat{Chat: &runtimev1.RealmChatSubscriptionTarget{ChatId: "chat-1"}},
				}, stream)
			}()
			select {
			case <-sent:
			case <-ctx.Done():
				t.Fatal("replay not received")
			}
			service.mu.Lock()
			remote := service.remote
			service.mu.Unlock()
			for {
				if remote == nil || ctx.Err() != nil {
					t.Fatal("connection failed before open acknowledgement")
				}
				bindings := service.remoteSubscriptions(remote)
				if len(bindings) != 1 {
					t.Fatal("chat subscription lost during replay")
				}
				state := bindings[0].subscription.stream.Snapshot()
				if state.TerminalReason != realtimecore.TerminalNone {
					t.Fatalf("normal replay failed before open acknowledgement: %v", state.TerminalReason)
				}
				if state.BufferedItems == count+1 {
					break
				}
				time.Sleep(time.Millisecond)
			}
			if len(stream.events) != 0 {
				t.Fatal("delivered before open succeeded")
			}
			close(acknowledge)
			if replay.session != "session-1" {
				select {
				case err := <-done:
					if status.Code(err) != codes.DataLoss || len(stream.events) != 0 {
						t.Fatalf("opened a different session: %v, delivered %d events", err, len(stream.events))
					}
				case <-ctx.Done():
					t.Fatal("mismatched session was not rejected")
				}
				return
			}
			for i := 1; i <= count+1; i++ {
				select {
				case event := <-stream.events:
					if i <= count && event.GetChat().GetCursor() != uint64(i) || i == count+1 && event.GetControl().GetLifecycle() != runtimev1.RealtimeLifecycle_REALTIME_LIFECYCLE_READY {
						t.Fatalf("unexpected event %d: %v", i, event)
					}
				case err := <-done:
					t.Fatalf("stream ended during replay: %v", err)
				case <-ctx.Done():
					t.Fatal("missing replay or ready")
				}
			}
			cancel()
			if err := <-done; !errors.Is(err, context.Canceled) {
				t.Fatalf("expected subscription cancellation after replay, got %v", err)
			}
		})
	}
}

func TestChatBudgetRecoveryStartsBeforeOpenAck(t *testing.T) {
	ctx, cancel := context.WithTimeout(t.Context(), 4*time.Second)
	defer cancel()
	snapshots := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = w.Write([]byte(`{"mode":"full","highWatermarkSeq":201,"events":[],"snapshot":{"chat":{"id":"chat-1","otherUser":{"id":"user-2","handle":"friend","displayName":"Friend","createdAt":"2026-01-01T00:00:00Z"}},"messages":[]}}`))
	}))
	defer snapshots.Close()
	server := newSocketIOServer(t, func(conn *websocket.Conn, _ string) {
		var frame string
		if websocket.Message.Receive(conn, &frame) != nil || !strings.Contains(frame, "chat:session.sync_applied") ||
			!strings.Contains(frame, `"sessionId":"session-1"`) || !strings.Contains(frame, `"throughSeq":201`) {
			t.Errorf("invalid snapshot confirmation: %s", frame)
		}
		_ = websocket.Message.Send(conn, `431[{"status":"ok"}]`)
		_ = websocket.Message.Send(conn, `42["chat:session.ready",{"chatId":"chat-1","sessionId":"session-1","resumeToken":"token","lastAckSeq":201,"highWatermarkSeq":201,"replayWindowStartSeq":1}]`)
		<-ctx.Done()
	})
	driver, err := dialSocketIO(ctx, server.URL, "test-token")
	if err != nil {
		t.Fatal(err)
	}
	defer driver.Close()
	service, channel, sub := newRealmSubscriptionFixture(t, 3)
	sub.kind, sub.chatID, sub.remoteOpening = realmSubscriptionChat, "chat-1", true
	remote := &realmConnection{ctx: ctx, driver: driver, lease: accountservice.RealmRealtimeAccountLease{AccountID: channel.accountID, Generation: channel.accountGeneration, RealmBaseURL: snapshots.URL}}
	syncRequired := socketEvent{name: "chat:session.sync_required", payload: []byte(`{"chatId":"chat-1","sessionId":"session-1","resumeToken":"token","requestedAfterSeq":0,"replayWindowStartSeq":1,"reasonCode":"CHAT_REPLAY_BUDGET_EXCEEDED","actionHint":"full-sync"}`)}
	if err := service.handleRemoteEvent(remote, syncRequired); err != nil {
		t.Fatal(err)
	}
	select {
	case ready := <-driver.Events():
		if err := service.handleRemoteEvent(remote, ready); err != nil || sub.lastCursor != 201 || sub.stream.Snapshot().Lifecycle != realtimecore.LifecycleReady {
			t.Fatalf("recovery failed: %v", err)
		}
	case <-ctx.Done():
		t.Fatal("snapshot recovery stalled")
	}
}

func TestStaleSnapshotConfirmationEndsRecoveryWithOwnerHint(t *testing.T) {
	ctx, cancel := context.WithTimeout(t.Context(), 3*time.Second)
	defer cancel()
	snapshots := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = w.Write([]byte(`{"mode":"full","highWatermarkSeq":201,"events":[],"snapshot":{"chat":{"id":"chat-1","otherUser":{"id":"user-2","handle":"friend","displayName":"Friend","createdAt":"2026-01-01T00:00:00Z"}},"messages":[]}}`))
	}))
	defer snapshots.Close()
	server := newSocketIOServer(t, func(conn *websocket.Conn, _ string) {
		var frame string
		if websocket.Message.Receive(conn, &frame) != nil || !strings.Contains(frame, "chat:session.sync_applied") {
			t.Errorf("expected snapshot confirmation: %s", frame)
			return
		}
		_ = websocket.Message.Send(conn, `431[{"status":"error","reasonCode":"CHAT_SYNC_STALE","actionHint":"request-authoritative-snapshot"}]`)
		if websocket.Message.Receive(conn, &frame) != nil || !strings.Contains(frame, "chat:session.close") {
			t.Errorf("expected only the rejected session to close: %s", frame)
			return
		}
		_ = websocket.Message.Send(conn, `432[{"status":"ok"}]`)
		<-ctx.Done()
	})
	driver, err := dialSocketIO(ctx, server.URL, "test-token")
	if err != nil {
		t.Fatal(err)
	}
	defer driver.Close()
	service, channel, sub := newRealmSubscriptionFixture(t, 3)
	sub.kind, sub.chatID, sub.remoteSessionID = realmSubscriptionChat, "chat-1", "session-1"
	service.remote = &realmConnection{ctx: ctx, driver: driver, lease: accountservice.RealmRealtimeAccountLease{RealmBaseURL: snapshots.URL}}
	reader, release, err := sub.stream.ClaimReader()
	if err != nil {
		t.Fatal(err)
	}
	defer release()
	service.recoverChatSubscription(service.remote, subscriptionBinding{channel: channel, subscription: sub}, "runtime-gap-detected")
	for {
		select {
		case event, ok := <-reader:
			if !ok {
				t.Fatal("missing terminal control")
			}
			if realmSubscriptionEventTerminal(event) {
				if event.GetControl().GetTerminalReason() != runtimev1.RealtimeTerminalReason_REALTIME_TERMINAL_REASON_UNAVAILABLE ||
					event.GetControl().GetActionHint() != "request-authoritative-snapshot" {
					t.Fatalf("stale snapshot rejection = %v", event.GetControl())
				}
				return
			}
		case <-ctx.Done():
			t.Fatal("stale snapshot did not terminate")
		}
	}
}

func TestChatReplayReadyCannotSkipMissingMessages(t *testing.T) {
	ctx, cancel := context.WithTimeout(t.Context(), 5*time.Second)
	defer cancel()
	requested, release := make(chan struct{}), make(chan struct{})
	snapshots := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		close(requested)
		select {
		case <-release:
			_, _ = w.Write([]byte(`{"mode":"full","highWatermarkSeq":3,"snapshot":{"chat":{"id":"chat-1","otherUser":{"id":"user-2","handle":"friend","displayName":"Friend","createdAt":"2026-01-01T00:00:00Z"}},"messages":[]}}`))
		case <-r.Context().Done():
		case <-ctx.Done():
		}
	}))
	defer snapshots.Close()
	socket := newSocketIOServer(t, func(conn *websocket.Conn, _ string) {
		var frame string
		if websocket.Message.Receive(conn, &frame) != nil {
			return
		}
		if !strings.Contains(frame, "chat:session.sync_applied") || !strings.Contains(frame, `"throughSeq":3`) {
			t.Errorf("unexpected snapshot confirmation: %s", frame)
		}
		_ = websocket.Message.Send(conn, `42["chat:session.ready",{"chatId":"chat-1","sessionId":"session-1","lastAckSeq":3,"highWatermarkSeq":3}]`)
		<-ctx.Done()
	})
	driver, err := dialSocketIO(ctx, socket.URL, "test-token")
	if err != nil {
		t.Fatal(err)
	}
	defer driver.Close()
	service, channel, sub := newRealmSubscriptionFixture(t, 3)
	sub.kind, sub.chatID, sub.remoteSessionID, sub.lastCursor = realmSubscriptionChat, "chat-1", "session-1", 1
	remote := &realmConnection{ctx: ctx, driver: driver, lease: accountservice.RealmRealtimeAccountLease{
		AccountID: channel.accountID, Generation: channel.accountGeneration, RealmBaseURL: snapshots.URL,
	}}
	gap := socketEvent{name: "chat:event", payload: []byte(`{"subscriptionId":"session-1","streamId":"stream","seq":3,"eventId":"e3","chatId":"chat-1","kind":"message.recalled","actorId":"user","occurredAt":"2026-01-01T00:00:00Z","payload":{"chatId":"chat-1","messageId":"m3","recalledAt":"2026-01-01T00:00:00Z"}}`)}
	if err := service.handleRemoteEvent(remote, gap); err != nil {
		t.Fatal(err)
	}
	select {
	case <-requested:
	case <-ctx.Done():
		t.Fatal("missing snapshot request")
	}
	ready := socketEvent{name: "chat:session.ready", payload: []byte(`{"chatId":"chat-1","sessionId":"session-1","lastAckSeq":1,"highWatermarkSeq":3}`)}
	if err := service.handleRemoteEvent(remote, ready); err != nil {
		t.Fatal(err)
	}
	if sub.stream.Snapshot().Lifecycle != realtimecore.LifecycleDegraded {
		t.Error("replay ready announced completion before the gap was filled")
	}
	close(release)
	select {
	case event := <-driver.Events():
		if err := service.handleRemoteEvent(remote, event); err != nil || sub.lastCursor != 3 || sub.stream.Snapshot().Lifecycle != realtimecore.LifecycleReady {
			t.Fatalf("recovery did not apply the snapshot: %v", err)
		}
	case <-ctx.Done():
		t.Fatal("replay ready canceled snapshot recovery")
	}
}

func TestReconnectReplaysTwoChatsWithoutExhaustingSharedDriver(t *testing.T) {
	ctx, cancel := context.WithTimeout(t.Context(), 4*time.Second)
	defer cancel()
	server := newSocketIOServer(t, func(conn *websocket.Conn, _ string) {
		for i := 1; i <= 2; i++ {
			var frame string
			if websocket.Message.Receive(conn, &frame) != nil || !strings.Contains(frame, `"resumeToken":"token"`) {
				t.Error("expected resume")
				return
			}
			chatID := "chat-1"
			if strings.Contains(frame, "chat-2") {
				chatID = "chat-2"
			}
			if sendChatReplay(conn, chatID, chatID, 200) != nil {
				return
			}
			_ = websocket.Message.Send(conn, fmt.Sprintf(`43%d[{"status":"opened","sessionId":%q}]`, i, chatID))
		}
		<-ctx.Done()
	})
	driver, err := dialSocketIO(ctx, server.URL, "test-token")
	if err != nil {
		t.Fatal(err)
	}
	defer driver.Close()
	service, channel, first := newRealmSubscriptionFixture(t, 201)
	_, _, second := newRealmSubscriptionFixture(t, 201)
	second.id = "subscription-2"
	channel.subscriptions[second.id] = second
	for i, sub := range []*realmSubscription{first, second} {
		sub.kind, sub.chatID, sub.resumeToken = realmSubscriptionChat, fmt.Sprintf("chat-%d", i+1), "token"
	}
	remote := &realmConnection{ctx: ctx, driver: driver, lease: accountservice.RealmRealtimeAccountLease{AccountID: channel.accountID, Generation: channel.accountGeneration}}
	if err := service.restoreRemoteSubscriptions(remote); err != nil {
		t.Fatal(err)
	}
	for _, sub := range []*realmSubscription{first, second} {
		if sub.stream.Snapshot().Lifecycle != realtimecore.LifecycleReady || sub.lastCursor != 200 {
			t.Fatalf("incomplete replay for %s: %d", sub.chatID, sub.lastCursor)
		}
	}
}

func TestRestoreChatRejectionPreservesOwnerReasonAndSiblingInbox(t *testing.T) {
	for _, test := range []struct {
		reason   string
		terminal runtimev1.RealtimeTerminalReason
	}{
		{"CHAT_AUTH_REQUIRED", runtimev1.RealtimeTerminalReason_REALTIME_TERMINAL_REASON_UNAUTHENTICATED},
		{"CHAT_TARGET_NOT_FOUND", runtimev1.RealtimeTerminalReason_REALTIME_TERMINAL_REASON_NOT_FOUND},
		{"CHAT_FORBIDDEN", runtimev1.RealtimeTerminalReason_REALTIME_TERMINAL_REASON_PERMISSION_DENIED},
		{"CHAT_TARGET_RESTRICTED", runtimev1.RealtimeTerminalReason_REALTIME_TERMINAL_REASON_PERMISSION_DENIED},
		{"CHAT_CONTRACT_INVALID", runtimev1.RealtimeTerminalReason_REALTIME_TERMINAL_REASON_PROTOCOL_FAILURE},
		{"CHAT_STATE_UNAVAILABLE", runtimev1.RealtimeTerminalReason_REALTIME_TERMINAL_REASON_UNAVAILABLE},
	} {
		t.Run(test.reason, func(t *testing.T) {
			ctx, cancel := context.WithTimeout(t.Context(), 3*time.Second)
			defer cancel()
			server := newSocketIOServer(t, func(conn *websocket.Conn, _ string) {
				for i := 1; i <= 2; i++ {
					var frame string
					if err := websocket.Message.Receive(conn, &frame); err != nil {
						t.Error(err)
						return
					}
					switch {
					case strings.Contains(frame, "chat:session.open"):
						_ = websocket.Message.Send(conn, fmt.Sprintf(`43%d[{"status":"error","reasonCode":%q}]`, i, test.reason))
					case strings.Contains(frame, "chat:inbox.open"):
						_ = websocket.Message.Send(conn, fmt.Sprintf(`43%d[{"status":"opened","sessionId":"new-inbox"}]`, i))
					default:
						t.Errorf("unexpected operation after restore: %s", frame)
						return
					}
				}
				<-ctx.Done()
			})
			driver, err := dialSocketIO(ctx, server.URL, "test-token")
			if err != nil {
				t.Fatal(err)
			}
			defer driver.Close()
			service, channel, chat := newRealmSubscriptionFixture(t, 4)
			chat.kind, chat.chatID, chat.remoteSessionID = realmSubscriptionChat, "chat-1", "old-session"
			_, _, inbox := newRealmSubscriptionFixture(t, 4)
			inbox.id, inbox.kind = "inbox-1", realmSubscriptionInbox
			channel.subscriptions[inbox.id] = inbox
			remote := &realmConnection{ctx: ctx, driver: driver, lease: accountservice.RealmRealtimeAccountLease{AccountID: channel.accountID, Generation: channel.accountGeneration}}
			service.remote = remote
			if err := service.restoreRemoteSubscriptions(remote); err != nil {
				t.Fatal(err)
			}
			reader, release, err := chat.stream.ClaimReader()
			if err != nil {
				t.Fatal(err)
			}
			defer release()
			select {
			case event := <-reader:
				if got := event.GetControl().GetTerminalReason(); got != test.terminal {
					t.Fatalf("restored terminal = %v, want %v", got, test.terminal)
				}
			case <-ctx.Done():
				t.Fatal("rejected restore did not terminate")
			}
			if len(channel.subscriptions) != 1 || channel.subscriptions[inbox.id] != inbox ||
				inbox.remoteSessionID != "new-inbox" || inbox.stream.Snapshot().Lifecycle != realtimecore.LifecycleReady {
				t.Fatal("chat rejection interrupted its sibling inbox")
			}
		})
	}
}

func TestRealmHTTPAndSocketUseRuntimeProxy(t *testing.T) {
	connects := make(chan string, 4)
	proxy := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodConnect || r.Header.Get("Authorization") != "" {
			t.Error("expected an unauthenticated CONNECT to the Realm")
		}
		connects <- r.Host
		w.WriteHeader(http.StatusForbidden)
	}))
	defer proxy.Close()
	t.Setenv("NIMI_RUNTIME_HTTPS_PROXY", proxy.URL)
	t.Setenv("NIMI_RUNTIME_NO_PROXY", "localhost")
	t.Setenv("NO_PROXY", "localhost")
	t.Setenv("no_proxy", "localhost")
	const origin = "https://realm.example.invalid"
	client := New(nil, nil).httpClient
	if res, err := client.Get(origin); err == nil {
		_ = res.Body.Close()
		t.Fatal("HTTP request did not fail at the proxy")
	}
	if _, err := dialSocketIO(t.Context(), origin, "test-token"); err == nil {
		t.Fatal("Socket.IO request did not fail at the proxy")
	}
	if len(connects) != 2 || <-connects != "realm.example.invalid:443" || <-connects != "realm.example.invalid:443" {
		t.Fatal("HTTP and Socket.IO must both use the configured proxy")
	}
}

func TestRealmChatSyncRequiresAnExplicitWatermarkIncludingZero(t *testing.T) {
	for _, test := range []struct {
		name   string
		field  string
		valid  bool
		cursor uint64
	}{
		{name: "zero", field: `"highWatermarkSeq":0,`, valid: true},
		{name: "positive", field: `"highWatermarkSeq":23,`, valid: true, cursor: 23},
		{name: "missing"},
		{name: "null", field: `"highWatermarkSeq":null,`},
	} {
		t.Run(test.name, func(t *testing.T) {
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if r.URL.Path != "/api/human/chats/chat-1/sync" || r.URL.Query().Get("mode") != "full" {
					t.Errorf("unexpected snapshot request: %s", r.URL)
				}
				_, _ = w.Write([]byte(`{` + test.field + `"mode":"full","events":[],"snapshot":{"chat":{"id":"chat-1","otherUser":{"id":"user-2","handle":"friend","displayName":"Friend","createdAt":"2026-01-01T00:00:00Z"}},"messages":[]}}`))
			}))
			defer server.Close()
			service := New(nil, nil)
			lease := accountservice.RealmRealtimeAccountLease{RealmBaseURL: server.URL}
			snapshot, err := service.fetchChatSnapshot(t.Context(), lease, "chat-1")
			if test.valid {
				if err != nil || snapshot.GetChatId() != "chat-1" || snapshot.GetThroughCursor() != test.cursor {
					t.Fatalf("snapshot = %v, error = %v", snapshot, err)
				}
			} else if err == nil || snapshot != nil {
				t.Fatalf("invalid snapshot accepted: %v", snapshot)
			}
			ready := socketEvent{name: "chat:session.ready", payload: []byte(`{` + test.field + `"chatId":"chat-1","sessionId":"session-1","resumeToken":"token","lastAckSeq":0,"replayWindowStartSeq":0}`)}
			err = service.handleRemoteEvent(&realmConnection{lease: lease}, ready)
			if (err == nil) != test.valid {
				t.Fatalf("ready error = %v", err)
			}
		})
	}
}

func TestChatReadyPermitsAnotherRecoveryBeforeThePreviousAck(t *testing.T) {
	ctx, cancel := context.WithTimeout(t.Context(), 5*time.Second)
	defer cancel()
	watermarks := make(chan string, 2)
	watermarks <- "0"
	watermarks <- "5"
	snapshots := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		select {
		case seq := <-watermarks:
			_, _ = w.Write([]byte(`{"mode":"full","highWatermarkSeq":` + seq + `,"events":[],"snapshot":{"chat":{"id":"chat-1","otherUser":{"id":"user-2","handle":"friend","displayName":"Friend","createdAt":"2026-01-01T00:00:00Z"}},"messages":[]}}`))
		case <-ctx.Done():
			t.Error("unexpected snapshot request")
		}
	}))
	defer snapshots.Close()
	socket := newSocketIOServer(t, func(conn *websocket.Conn, _ string) {
		for _, seq := range []string{"0", "5"} {
			var frame string
			if err := websocket.Message.Receive(conn, &frame); err != nil {
				return
			}
			if !strings.Contains(frame, `["chat:session.sync_applied",`) || !strings.Contains(frame, `"throughSeq":`+seq) {
				t.Errorf("unexpected snapshot confirmation: %s", frame)
				return
			}
			// Delay ACK 1 until recovery 2 has sent its own confirmation. Both
			// acknowledgements arrive before the second ready event is handled.
			if seq == "5" {
				_ = websocket.Message.Send(conn, `431[{"status":"ok"}]`)
				_ = websocket.Message.Send(conn, `432[{"status":"ok"}]`)
			}
			_ = websocket.Message.Send(conn, `42["chat:session.ready",{"chatId":"chat-1","sessionId":"remote-1","resumeToken":"token","lastAckSeq":`+seq+`,"highWatermarkSeq":`+seq+`,"replayWindowStartSeq":0}]`)
		}
		<-ctx.Done()
	})
	driver, err := dialSocketIO(ctx, socket.URL, "test-token")
	if err != nil {
		t.Fatal(err)
	}
	defer driver.Close()
	service, channel, subscription := newRealmSubscriptionFixture(t, 12)
	subscription.kind, subscription.chatID, subscription.remoteSessionID = realmSubscriptionChat, "chat-1", "remote-1"
	binding := subscriptionBinding{channel: channel, subscription: subscription}
	remote := &realmConnection{ctx: ctx, driver: driver, lease: accountservice.RealmRealtimeAccountLease{
		AccountID: channel.accountID, Generation: channel.accountGeneration, RealmBaseURL: snapshots.URL,
	}}
	reader, release, err := subscription.stream.ClaimReader()
	if err != nil {
		t.Fatal(err)
	}
	defer release()
	receiveReady := func() socketEvent {
		t.Helper()
		select {
		case event := <-driver.Events():
			return event
		case <-ctx.Done():
			t.Fatal("ready event not received")
			return socketEvent{}
		}
	}
	checkCycle := func(seq uint64) {
		t.Helper()
		if len(reader) != 3 {
			t.Fatalf("expected exactly degraded, snapshot, ready for cursor %d, got %d events", seq, len(reader))
		}
		degraded, snapshot, ready := <-reader, <-reader, <-reader
		if degraded.GetControl().GetLifecycle() != runtimev1.RealtimeLifecycle_REALTIME_LIFECYCLE_DEGRADED ||
			snapshot.GetSnapshot() == nil || snapshot.GetSnapshot().GetThroughCursor() != seq ||
			ready.GetControl().GetLifecycle() != runtimev1.RealtimeLifecycle_REALTIME_LIFECYCLE_READY {
			t.Fatalf("unexpected recovery events: %v, %v, %v", degraded, snapshot, ready)
		}
	}
	service.recoverChatSubscription(remote, binding, "first-gap")
	if err := service.handleRemoteEvent(remote, receiveReady()); err != nil {
		t.Fatal(err)
	}
	checkCycle(0)
	service.recoverChatSubscription(remote, binding, "second-gap")
	secondReady := receiveReady()
	if len(reader) != 2 || subscription.stream.Snapshot().Lifecycle != realtimecore.LifecycleDegraded {
		t.Fatalf("second recovery did not wait for server ready: %+v", subscription.stream.Snapshot())
	}
	if err := service.handleRemoteEvent(remote, secondReady); err != nil {
		t.Fatal(err)
	}
	checkCycle(5)
}

func TestRealmChatsDoesNotFollowRedirect(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/api/human/chats" {
			t.Error("forwarded authenticated request to a redirected path")
		}
		http.Redirect(w, r, "/unrelated", http.StatusFound)
	}))
	defer server.Close()
	service := New(nil, realmListAccountProvider{lease: accountservice.RealmRealtimeAccountLease{
		AccountID: "account-1", Generation: 1, Invalidated: make(chan struct{}),
		AccessToken: "test-token", RealmBaseURL: server.URL, RealmRealtimeURL: server.URL,
	}})
	ctx := metadata.NewIncomingContext(context.Background(), metadata.Pairs("x-nimi-app-id", "app.test", "x-nimi-session-id", "session-1"))
	if _, err := service.ListRealmChats(ctx, &runtimev1.ListRealmChatsRequest{Limit: 1}); err == nil {
		t.Fatal("redirect was accepted as a chat list")
	}
}

func TestListRealmChatsUsesCurrentCredentialAndProjectsBoundedOwnerRows(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(response http.ResponseWriter, request *http.Request) {
		if request.URL.Path != "/api/human/chats" || request.URL.Query().Get("cursor") != "chat-before" || request.URL.Query().Get("limit") != "7" {
			t.Errorf("Realm Chat list request = %s", request.URL.String())
		}
		if request.Header.Get("authorization") != "Bearer access-token" {
			t.Errorf("Realm Chat list authorization = %q", request.Header.Get("authorization"))
		}
		response.Header().Set("content-type", "application/json")
		_, _ = response.Write([]byte(`{"items":[{"id":"chat-1","createdAt":"2026-08-26T01:00:00Z","updatedAt":"2026-08-26T02:00:00Z","lastMessageAt":"2026-08-26T02:00:00Z","unreadCount":3,"otherUser":{"id":"user-2","handle":"friend","displayName":"Friend","avatarUrl":"https://cdn.example/friend.png","status":"ACTIVE","createdAt":"2026-01-01T00:00:00Z"},"lastMessage":null},{"id":"chat-2","createdAt":"2026-08-26T01:00:00Z","updatedAt":"2026-08-26T02:00:00Z","lastMessageAt":"2026-08-26T02:00:00Z","unreadCount":0,"otherUser":{"id":"gone","handle":"","displayName":"Deleted account","status":"SUSPENDED","createdAt":"2026-01-01T00:00:00Z"},"lastMessage":null}],"nextCursor":"chat-next"}`))
	}))
	defer server.Close()
	invalidated := make(chan struct{})
	service := New(nil, realmListAccountProvider{lease: accountservice.RealmRealtimeAccountLease{
		AccountID: "account-1", Generation: 1, Invalidated: invalidated,
		AccessToken: "access-token", RealmBaseURL: server.URL, RealmRealtimeURL: "http://127.0.0.1:3003",
	}})
	ctx := metadata.NewIncomingContext(context.Background(), metadata.Pairs("x-nimi-app-id", "app.test", "x-nimi-session-id", "session-1"))
	result, err := service.ListRealmChats(ctx, &runtimev1.ListRealmChatsRequest{Cursor: "chat-before", Limit: 7})
	if err != nil {
		t.Fatal(err)
	}
	if len(result.GetItems()) != 2 || result.GetItems()[1].GetOtherUser().GetId() != "gone" || result.GetItems()[0].GetChatId() != "chat-1" ||
		result.GetItems()[0].GetOtherUser().GetCreatedAt() == nil || result.GetItems()[0].GetUnreadCount() != 3 || result.GetNextCursor() != "chat-next" {
		t.Fatalf("Realm Chat list projection = %+v", result)
	}
}

func TestListRealmChatsRejectsOutOfContractLimitBeforeOwnerCall(t *testing.T) {
	service := New(nil, realmListAccountProvider{})
	ctx := metadata.NewIncomingContext(context.Background(), metadata.Pairs("x-nimi-app-id", "app.test"))
	_, err := service.ListRealmChats(ctx, &runtimev1.ListRealmChatsRequest{Limit: 51})
	if status.Code(err) != codes.InvalidArgument {
		t.Fatalf("limit 51 error = %v", err)
	}
}

func TestRealmControlSlowConsumerPreservesCauseAndTerminalizesExactSubscription(t *testing.T) {
	service, channel, subscription := newRealmSubscriptionFixture(t, 2)
	for index := 0; index < 2; index++ {
		if _, err := subscription.stream.Publish(channel.generation, subscriptionEvent(channel, subscription)); err != nil {
			t.Fatal(err)
		}
	}
	err := service.publishControl(channel, subscription, runtimev1.RealtimeLifecycle_REALTIME_LIFECYCLE_READY, "")
	if !errors.Is(err, realtimecore.ErrSlowConsumer) || status.Code(err) != codes.ResourceExhausted {
		t.Fatalf("control overflow error = %v", err)
	}
	service.terminalizeSubscription(channel, subscription, realtimecore.TerminalSlowConsumer)
	if _, err := channelSubscription(channel, subscription.id); status.Code(err) != codes.NotFound {
		t.Fatalf("terminalized subscription remained bound: %v", err)
	}
	reader, release, err := subscription.stream.ClaimReader()
	if err != nil {
		t.Fatal(err)
	}
	defer release()
	count := 0
	for event := range reader {
		count++
		if !realmSubscriptionEventTerminal(event) || event.GetControl().GetTerminalReason() != runtimev1.RealtimeTerminalReason_REALTIME_TERMINAL_REASON_SLOW_CONSUMER {
			t.Fatalf("slow-consumer terminal = %+v", event)
		}
	}
	if count != 1 {
		t.Fatalf("terminal event count = %d", count)
	}
}

func TestRealmOpeningFallbackFailsClosedWhenSameChatHasTwoCandidates(t *testing.T) {
	service := New(nil, nil)
	remote := &realmConnection{lease: accountservice.RealmRealtimeAccountLease{AccountID: "account-1", Generation: 1}}
	for index, channelID := range []string{"channel-1", "channel-2"} {
		channel := &realmChannel{
			realtimeSessionID: "realtime-" + channelID,
			channelID:         channelID, accountID: "account-1", accountGeneration: 1, generation: uint64(index + 1),
			subscriptions: make(map[string]*realmSubscription),
		}
		subscription := &realmSubscription{id: "subscription-" + channelID, kind: realmSubscriptionChat, chatID: "chat-1", remoteOpening: true}
		channel.subscriptions[subscription.id] = subscription
		service.channels[channel.channelID] = channel
	}
	if binding := service.findChatSubscription(remote, "early-session", "chat-1"); binding != nil {
		t.Fatalf("ambiguous same-Chat opening selected %s", binding.subscription.id)
	}
	service.channels["channel-1"].subscriptions["subscription-channel-1"].remoteSessionID = "remote-1"
	service.channels["channel-1"].subscriptions["subscription-channel-1"].remoteOpening = false
	if binding := service.findChatSubscription(remote, "remote-1", "chat-1"); binding == nil || binding.subscription.id != "subscription-channel-1" {
		t.Fatalf("exact remote-session binding = %+v", binding)
	}
}

func TestRealmOperationReasonMappingCoversBackendOwnerUnion(t *testing.T) {
	for _, test := range []struct {
		reason string
		code   codes.Code
	}{
		{reason: "CHAT_TARGET_NOT_FOUND", code: codes.NotFound},
		{reason: "CHAT_FORBIDDEN", code: codes.PermissionDenied},
	} {
		if code := status.Code(realmOperationError(wireOperationResult{Status: "error", ReasonCode: test.reason})); code != test.code {
			t.Fatalf("%s code = %v", test.reason, code)
		}
	}
}

func newRealmSubscriptionFixture(t testing.TB, capacity int) (*Service, *realmChannel, *realmSubscription) {
	t.Helper()
	service := New(nil, nil)
	channel := &realmChannel{
		realtimeSessionID: "realtime-session-1", channelID: "channel-1", appID: "app-1", appSessionID: "app-session-1",
		accountID: "account-1", accountGeneration: 1, generation: 1, subscriptions: make(map[string]*realmSubscription),
	}
	stream, err := realtimecore.NewStream[*runtimev1.SubscribeRealmRealtimeEventsResponse](realtimecore.Config{
		RealtimeSessionID: channel.realtimeSessionID, ChannelID: channel.channelID, SubscriptionID: "subscription-1",
		AdapterKind: "realm", Generation: channel.generation, Capacity: capacity, PressureAt: max(1, capacity-1),
	})
	if err != nil {
		t.Fatal(err)
	}
	subscription := &realmSubscription{id: "subscription-1", kind: realmSubscriptionPresence, stream: stream}
	channel.subscriptions[subscription.id] = subscription
	service.channels[channel.channelID] = channel
	return service, channel, subscription
}

type realmListAccountProvider struct {
	lease accountservice.RealmRealtimeAccountLease
}

func (provider realmListAccountProvider) BindRealmRealtimeAccount(context.Context) (accountservice.RealmRealtimeAccountLease, error) {
	return provider.lease, nil
}

func (provider realmListAccountProvider) RefreshRealmRealtimeAccount(context.Context, uint64, string) (accountservice.RealmRealtimeAccountLease, error) {
	return provider.lease, nil
}

func (provider realmListAccountProvider) CommitAuthenticatedRuntimeGeneration(ctx context.Context, accountID, realmID string, generation uint64, commit func() error) (bool, error) {
	if err := ctx.Err(); err != nil {
		return false, err
	}
	if provider.lease.AccountID != accountID || provider.lease.RealmEnvironmentID != realmID || provider.lease.Generation != generation {
		return false, nil
	}
	return true, commit()
}
