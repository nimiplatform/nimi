package realmrealtime

import (
	"context"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"golang.org/x/net/websocket"
)

type reconnectFixture struct {
	t         *testing.T
	ctx       context.Context
	service   *Service
	accounts  *initialRealmAccount
	channelID string
	peers     chan *websocket.Conn
}

func newReconnectFixture(t *testing.T, snapshotURL string) *reconnectFixture {
	t.Helper()
	ctx, cancel := context.WithTimeout(realmOpenContext(t.Context()), 4*time.Second)
	t.Cleanup(cancel)
	peers := make(chan *websocket.Conn, 1)
	server := newSocketIOServer(t, func(conn *websocket.Conn, _ string) {
		select {
		case peers <- conn:
		case <-ctx.Done():
			return
		}
		<-ctx.Done()
	})
	accounts := newInitialRealmAccount(server.URL)
	accounts.lease.RealmBaseURL = snapshotURL
	service := New(nil, accounts)
	t.Cleanup(service.Close)
	channel, err := service.OpenRealmRealtimeChannel(ctx, &runtimev1.OpenRealmRealtimeChannelRequest{})
	if err != nil {
		t.Fatal(err)
	}
	return &reconnectFixture{t: t, ctx: ctx, service: service, accounts: accounts, channelID: channel.ChannelId, peers: peers}
}

func (f *reconnectFixture) peer() *websocket.Conn {
	f.t.Helper()
	select {
	case peer := <-f.peers:
		return peer
	case <-f.ctx.Done():
		f.t.Fatal("no replacement connection")
		return nil
	}
}

func (f *reconnectFixture) subscribe(chat string) *chatReplayStream {
	stream := &chatReplayStream{ctx: f.ctx, events: make(chan *runtimev1.SubscribeRealmRealtimeEventsResponse, 210)}
	req := &runtimev1.SubscribeRealmRealtimeEventsRequest{ChannelId: f.channelID}
	if chat == "" {
		req.Target = &runtimev1.SubscribeRealmRealtimeEventsRequest_Inbox{Inbox: &runtimev1.RealmChatInboxSubscriptionTarget{}}
	} else {
		req.Target = &runtimev1.SubscribeRealmRealtimeEventsRequest_Chat{Chat: &runtimev1.RealmChatSubscriptionTarget{ChatId: chat}}
	}
	go func() {
		defer close(stream.events)
		_ = f.service.SubscribeRealmRealtimeEvents(req, stream)
	}()
	return stream
}

func (f *reconnectFixture) next(stream *chatReplayStream) *runtimev1.SubscribeRealmRealtimeEventsResponse {
	f.t.Helper()
	select {
	case event, ok := <-stream.events:
		if !ok {
			f.t.Fatal("subscription lost")
		}
		return event
	case <-f.ctx.Done():
		f.t.Fatal("timed out waiting for subscription event")
		return nil
	}
}

func (f *reconnectFixture) control(stream *chatReplayStream, lifecycle runtimev1.RealtimeLifecycle) string {
	f.t.Helper()
	event := f.next(stream)
	if event.GetControl().GetLifecycle() != lifecycle {
		f.t.Fatalf("want %s, got %v", lifecycle, event)
	}
	return event.SubscriptionId
}

func (f *reconnectFixture) remove(id string) {
	f.t.Helper()
	if _, err := f.service.CloseRealmRealtimeSubscription(f.ctx, &runtimev1.CloseRealmRealtimeSubscriptionRequest{ChannelId: f.channelID, SubscriptionId: id}); err != nil {
		f.t.Fatal(err)
	}
}

func (f *reconnectFixture) operation(peer *websocket.Conn, wants ...string) string {
	f.t.Helper()
	var frame string
	if err := websocket.Message.Receive(peer, &frame); err != nil {
		f.t.Fatalf("waiting for %v: %v", wants, err)
	}
	for _, want := range wants {
		if !strings.Contains(frame, want) {
			f.t.Fatalf("want %s in %s", want, frame)
		}
	}
	return "43" + frame[2:strings.IndexByte(frame, '[')]
}

func (f *reconnectFixture) send(peer *websocket.Conn, frame string) {
	f.t.Helper()
	if err := websocket.Message.Send(peer, frame); err != nil {
		f.t.Fatal(err)
	}
}

func (f *reconnectFixture) open(peer *websocket.Conn, chat, session string) {
	f.t.Helper()
	var ack string
	if chat == "" {
		ack = f.operation(peer, "chat:inbox.open")
	} else {
		ack = f.operation(peer, "chat:session.open", `"chatId":"`+chat+`"`)
		if err := sendChatReplay(peer, chat, session, 0); err != nil {
			f.t.Fatal(err)
		}
	}
	f.send(peer, ack+`[{"status":"opened","sessionId":"`+session+`"}]`)
}

func (f *reconnectFixture) recall(peer *websocket.Conn, stream *chatReplayStream, chat, session string, cursor int) {
	f.t.Helper()
	if err := sendChatRecall(peer, chat, session, cursor); err != nil {
		f.t.Fatal(err)
	}
	if event := f.next(stream); event.GetChat().GetMessageRecalled().GetMessageId() != fmt.Sprintf("m%d", cursor) {
		f.t.Fatalf("lost recall %d: %v", cursor, event)
	}
}

func TestSubscriptionSwitchDuringBackoff(t *testing.T) {
	f := newReconnectFixture(t, "")
	peer := f.peer()
	a := f.subscribe("a")
	f.open(peer, "a", "old-a")
	id := f.control(a, runtimev1.RealtimeLifecycle_REALTIME_LIFECYCLE_READY)
	failed := make(chan struct{}, 1)
	offline := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusServiceUnavailable)
		select {
		case failed <- struct{}{}:
		default:
		}
	}))
	defer offline.Close()
	f.accounts.mu.Lock()
	origin := f.accounts.lease.RealmRealtimeURL
	f.accounts.lease.RealmRealtimeURL = offline.URL
	f.accounts.mu.Unlock()
	_ = peer.Close()
	f.control(a, runtimev1.RealtimeLifecycle_REALTIME_LIFECYCLE_RECONNECTING)
	select {
	case <-failed:
	case <-f.ctx.Done():
		t.Fatal("no failed reconnect attempt")
	}
	f.remove(id)
	b := f.subscribe("b")
	f.remove(f.control(b, runtimev1.RealtimeLifecycle_REALTIME_LIFECYCLE_RECONNECTING))
	c := f.subscribe("c")
	f.control(c, runtimev1.RealtimeLifecycle_REALTIME_LIFECYCLE_RECONNECTING)
	f.accounts.mu.Lock()
	f.accounts.lease.RealmRealtimeURL = origin
	f.accounts.mu.Unlock()
	peer = f.peer()
	f.open(peer, "c", "new-c")
	f.control(c, runtimev1.RealtimeLifecycle_REALTIME_LIFECYCLE_READY)
	f.recall(peer, c, "c", "new-c", 1)
}

func TestCloseDuringRestoreReleasesLateSessionOnOpeningSocket(t *testing.T) {
	f := newReconnectFixture(t, "")
	peer := f.peer()
	a := f.subscribe("a")
	f.open(peer, "a", "old-a")
	id := f.control(a, runtimev1.RealtimeLifecycle_REALTIME_LIFECYCLE_READY)
	_ = peer.Close()
	f.control(a, runtimev1.RealtimeLifecycle_REALTIME_LIFECYCLE_RECONNECTING)
	peer = f.peer()
	ack := f.operation(peer, "chat:session.open", `"chatId":"a"`)
	f.remove(id)
	c := f.subscribe("c")
	f.send(peer, ack+`[{"status":"opened","sessionId":"new-a"}]`)
	closeACK := f.operation(peer, "chat:session.close", `"sessionId":"new-a"`, `"chatId":"a"`)
	f.send(peer, closeACK+`[{"status":"ok"}]`)
	f.open(peer, "c", "new-c")
	f.control(c, runtimev1.RealtimeLifecycle_REALTIME_LIFECYCLE_READY)
	f.recall(peer, c, "c", "new-c", 1)
}

func TestDisconnectDuringRestoreRetiresAlreadyReadySubscriptions(t *testing.T) {
	f := newReconnectFixture(t, "")
	peer := f.peer()
	inbox := f.subscribe("")
	f.open(peer, "", "old-inbox")
	f.control(inbox, runtimev1.RealtimeLifecycle_REALTIME_LIFECYCLE_READY)
	chat := f.subscribe("chat-1")
	f.open(peer, "chat-1", "old-chat")
	f.control(chat, runtimev1.RealtimeLifecycle_REALTIME_LIFECYCLE_READY)
	_ = peer.Close()
	for _, stream := range []*chatReplayStream{inbox, chat} {
		f.control(stream, runtimev1.RealtimeLifecycle_REALTIME_LIFECYCLE_RECONNECTING)
	}
	peer = f.peer()
	f.open(peer, "", "intermediate-inbox")
	f.control(inbox, runtimev1.RealtimeLifecycle_REALTIME_LIFECYCLE_READY)
	f.operation(peer, "chat:session.open")
	if err := sendChatReplay(peer, "chat-1", "intermediate-chat", 0); err != nil {
		t.Fatal(err)
	}
	f.control(chat, runtimev1.RealtimeLifecycle_REALTIME_LIFECYCLE_READY)
	// Lose the socket after ready, before the open ACK finishes restoration.
	_ = peer.Close()
	peer = f.peer()
	f.open(peer, "", "new-inbox")
	f.open(peer, "chat-1", "new-chat")
	for _, stream := range []*chatReplayStream{inbox, chat} {
		f.control(stream, runtimev1.RealtimeLifecycle_REALTIME_LIFECYCLE_RECONNECTING)
		f.control(stream, runtimev1.RealtimeLifecycle_REALTIME_LIFECYCLE_READY)
	}
	f.recall(peer, chat, "chat-1", "new-chat", 1)
}

func TestRestoreDrainsMixedInboxAndChatBeforeOpenAck(t *testing.T) {
	for _, count := range []int{55, 56, 57} {
		t.Run(fmt.Sprint(count), func(t *testing.T) {
			f := newReconnectFixture(t, "")
			peer := f.peer()
			inbox := f.subscribe("")
			f.open(peer, "", "old-inbox")
			f.control(inbox, runtimev1.RealtimeLifecycle_REALTIME_LIFECYCLE_READY)
			chat := f.subscribe("chat-1")
			f.open(peer, "chat-1", "old-1")
			f.control(chat, runtimev1.RealtimeLifecycle_REALTIME_LIFECYCLE_READY)
			_ = peer.Close()
			for _, stream := range []*chatReplayStream{inbox, chat} {
				f.control(stream, runtimev1.RealtimeLifecycle_REALTIME_LIFECYCLE_RECONNECTING)
			}
			peer = f.peer()
			f.open(peer, "", "new-inbox")
			f.control(inbox, runtimev1.RealtimeLifecycle_REALTIME_LIFECYCLE_READY)
			ack := f.operation(peer, "chat:session.open")
			for i := 1; i <= count; i++ {
				f.send(peer, fmt.Sprintf(`42["chat:inbox",{"subscriptionId":"new-inbox","chatId":"other-%d","highWatermarkSeq":%d,"occurredAt":"2026-01-01T00:00:00Z"}]`, i, i))
			}
			if err := sendChatReplay(peer, "chat-1", "new-1", 200); err != nil {
				t.Fatal(err)
			}
			f.send(peer, ack+`[{"status":"opened","sessionId":"new-1"}]`)
			for i := 1; i <= count; i++ {
				if event := f.next(inbox); event.GetInbox().GetHighWatermarkSeq() != uint64(i) {
					t.Fatalf("inbox %d: %v", i, event)
				}
			}
			for i := 1; i <= 200; i++ {
				if event := f.next(chat); event.GetChat().GetCursor() != uint64(i) {
					t.Fatalf("replay %d: %v", i, event)
				}
			}
			f.control(chat, runtimev1.RealtimeLifecycle_REALTIME_LIFECYCLE_READY)
			f.recall(peer, chat, "chat-1", "new-1", 201)
		})
	}
}

func (f *reconnectFixture) startSnapshot(peer *websocket.Conn) *chatReplayStream {
	f.t.Helper()
	chat := f.subscribe("chat-1")
	f.open(peer, "chat-1", "old-1")
	f.control(chat, runtimev1.RealtimeLifecycle_REALTIME_LIFECYCLE_READY)
	f.send(peer, `42["chat:session.sync_required",{"chatId":"chat-1","sessionId":"old-1","requestedAfterSeq":0,"replayWindowStartSeq":1,"reasonCode":"CHAT_REPLAY_BUDGET_EXCEEDED","actionHint":"full-sync"}]`)
	f.control(chat, runtimev1.RealtimeLifecycle_REALTIME_LIFECYCLE_DEGRADED)
	return chat
}

func TestSnapshotHTTPRejectionOnlyTerminatesAffectedSubscription(t *testing.T) {
	for _, test := range []struct {
		code     int
		terminal runtimev1.RealtimeTerminalReason
	}{
		{401, runtimev1.RealtimeTerminalReason_REALTIME_TERMINAL_REASON_UNAUTHENTICATED},
		{403, runtimev1.RealtimeTerminalReason_REALTIME_TERMINAL_REASON_PERMISSION_DENIED},
		{404, runtimev1.RealtimeTerminalReason_REALTIME_TERMINAL_REASON_NOT_FOUND},
		{503, runtimev1.RealtimeTerminalReason_REALTIME_TERMINAL_REASON_UNAVAILABLE},
	} {
		t.Run(fmt.Sprint(test.code), func(t *testing.T) {
			snapshots := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(test.code) }))
			defer snapshots.Close()
			f := newReconnectFixture(t, snapshots.URL)
			peer := f.peer()
			other := f.subscribe("other")
			f.open(peer, "other", "other-1")
			f.control(other, runtimev1.RealtimeLifecycle_REALTIME_LIFECYCLE_READY)
			chat := f.startSnapshot(peer)
			ack := f.operation(peer, "chat:session.close", `"sessionId":"old-1"`)
			f.send(peer, ack+`[{"status":"ok"}]`)
			if event := f.next(chat); event.GetControl().GetTerminalReason() != test.terminal {
				t.Fatalf("HTTP %d: %v", test.code, event)
			}
			f.recall(peer, other, "other", "other-1", 1)
		})
	}
}

func TestSnapshotDisconnectDefersToReconnect(t *testing.T) {
	for _, stage := range []string{"fetch", "sync_applied"} {
		t.Run(stage, func(t *testing.T) {
			requested := make(chan struct{})
			snapshots := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				close(requested)
				if stage == "fetch" {
					select {
					case <-r.Context().Done():
					case <-time.After(3 * time.Second):
					}
					return
				}
				_, _ = w.Write([]byte(`{"mode":"full","highWatermarkSeq":0,"events":[],"snapshot":{"chat":{"id":"chat-1","otherUser":{"id":"user-2","handle":"friend","displayName":"Friend","createdAt":"2026-01-01T00:00:00Z"}},"messages":[]}}`))
			}))
			defer snapshots.Close()
			f := newReconnectFixture(t, snapshots.URL)
			peer := f.peer()
			chat := f.startSnapshot(peer)
			select {
			case <-requested:
			case <-f.ctx.Done():
				t.Fatal("no snapshot request")
			}
			if stage == "sync_applied" {
				f.operation(peer, "chat:session.sync_applied", `"sessionId":"old-1"`)
				if event := f.next(chat); event.GetSnapshot() == nil {
					t.Fatalf("expected snapshot: %v", event)
				}
			}
			_ = peer.Close()
			f.control(chat, runtimev1.RealtimeLifecycle_REALTIME_LIFECYCLE_RECONNECTING)
			peer = f.peer()
			f.open(peer, "chat-1", "new-1")
			f.control(chat, runtimev1.RealtimeLifecycle_REALTIME_LIFECYCLE_READY)
			f.recall(peer, chat, "chat-1", "new-1", 1)
		})
	}
}

func TestCloseWhileRestoringInboxSkipsRemovedChat(t *testing.T) {
	f := newReconnectFixture(t, "")
	peer := f.peer()
	inbox := f.subscribe("")
	f.open(peer, "", "old-inbox")
	f.control(inbox, runtimev1.RealtimeLifecycle_REALTIME_LIFECYCLE_READY)
	a := f.subscribe("a")
	f.open(peer, "a", "old-a")
	id := f.control(a, runtimev1.RealtimeLifecycle_REALTIME_LIFECYCLE_READY)
	_ = peer.Close()
	f.control(a, runtimev1.RealtimeLifecycle_REALTIME_LIFECYCLE_RECONNECTING)
	f.control(inbox, runtimev1.RealtimeLifecycle_REALTIME_LIFECYCLE_RECONNECTING)
	peer = f.peer()
	ack := f.operation(peer, "chat:inbox.open")
	f.remove(id)
	c := f.subscribe("c")
	f.send(peer, ack+`[{"status":"opened","sessionId":"new-inbox"}]`)
	f.control(inbox, runtimev1.RealtimeLifecycle_REALTIME_LIFECYCLE_READY)
	f.open(peer, "c", "new-c")
	f.control(c, runtimev1.RealtimeLifecycle_REALTIME_LIFECYCLE_READY)
	f.send(peer, `42["chat:inbox",{"subscriptionId":"new-inbox","chatId":"other","highWatermarkSeq":1,"occurredAt":"2026-01-01T00:00:00Z"}]`)
	if event := f.next(inbox); event.GetInbox().GetChatId() != "other" {
		t.Fatalf("sibling inbox lost: %v", event)
	}
	f.recall(peer, c, "c", "new-c", 1)
}
