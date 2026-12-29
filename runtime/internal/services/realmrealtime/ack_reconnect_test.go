package realmrealtime

import (
	"context"
	"fmt"
	"strings"
	"testing"
	"time"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"golang.org/x/net/websocket"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"
)

// Hold the two peers independently so an old ACK can finish after a new
// connection has already restored a chat with the very same session ID.
func TestChatAckFollowsOnlyItsReadySession(t *testing.T) {
	for _, oldResult := range []string{`{"status":"ok"}`, `{"status":"error","reasonCode":"CHAT_FORBIDDEN"}`} {
		t.Run(oldResult, func(t *testing.T) {
			ctx, cancel := context.WithTimeout(realmOpenContext(t.Context()), 4*time.Second)
			defer cancel()
			peers := make(chan *websocket.Conn, 1)
			server := newSocketIOServer(t, func(conn *websocket.Conn, _ string) {
				peers <- conn
				<-ctx.Done()
			})
			receive := func(peer *websocket.Conn) string {
				t.Helper()
				var frame string
				if err := websocket.Message.Receive(peer, &frame); err != nil {
					t.Fatal(err)
				}
				return frame
			}
			send := func(peer *websocket.Conn, frame string) {
				t.Helper()
				if err := websocket.Message.Send(peer, frame); err != nil {
					t.Fatal(err)
				}
			}
			accounts := newInitialRealmAccount(server.URL)
			driver, err := dialSocketIO(ctx, server.URL, accounts.lease.AccessToken)
			if err != nil {
				t.Fatal(err)
			}
			defer driver.Close()
			oldPeer := <-peers
			service, channel, first := newRealmSubscriptionFixture(t, 8)
			service.accounts = accounts
			channel.appID, channel.appSessionID = "app.test", "session-1"
			remote := &realmConnection{ctx: ctx, cancel: cancel, driver: driver, lease: accounts.lease}
			service.remote = remote
			_, _, second := newRealmSubscriptionFixture(t, 8)
			second.id = "subscription-2"
			channel.subscriptions[second.id] = second
			ready := func(chatID, sessionID string) {
				t.Helper()
				payload := fmt.Sprintf(`{"chatId":%q,"sessionId":%q,"lastAckSeq":1,"highWatermarkSeq":2}`, chatID, sessionID)
				if err := service.handleRemoteEvent(remote, socketEvent{name: "chat:session.ready", payload: []byte(payload)}); err != nil {
					t.Fatal(err)
				}
			}
			for i, sub := range []*realmSubscription{first, second} {
				sub.kind, sub.chatID, sub.lastCursor = realmSubscriptionChat, fmt.Sprintf("chat-%d", i+1), 2
				sub.remoteSessionID = sub.chatID
				ready(sub.chatID, sub.remoteSessionID)
			}
			ack := func(sub *realmSubscription, cursor uint64) <-chan error {
				done := make(chan error, 1)
				go func() {
					response, err := service.AckRealmRealtimeEvents(ctx, &runtimev1.AckRealmRealtimeEventsRequest{
						ChannelId: channel.channelID, SubscriptionId: sub.id, Cursor: cursor,
					})
					if (err == nil) != response.GetAck().GetOk() {
						t.Errorf("inconsistent acknowledgement: %v, %v", response, err)
					}
					done <- err
				}()
				return done
			}
			unavailable := func(result <-chan error) {
				t.Helper()
				select {
				case err := <-result:
					if status.Code(err) != codes.Unavailable {
						t.Fatalf("ACK for an unready session returned %v", err)
					}
				case <-time.After(time.Second):
					t.Fatal("ACK blocked on an unrelated or unready session")
				}
			}
			oldACK := ack(first, 2)
			if frame := receive(oldPeer); !strings.Contains(frame, "chat:event.ack") {
				t.Fatalf("expected initial ACK, got %s", frame)
			}
			restored := make(chan error, 1)
			go func() { restored <- service.reconnect(remote, errSocketClosed) }()
			var peer *websocket.Conn
			select {
			case peer = <-peers:
			case <-ctx.Done():
				t.Fatal("reconnect did not start")
			}
			for i := 1; i <= 2; i++ {
				frame := receive(peer)
				if !strings.Contains(frame, "chat:session.open") {
					t.Fatalf("unexpected frame while restoring: %s", frame)
				}
				if i == 1 {
					// One session is opening, the sibling has not started restoring.
					unavailable(ack(first, 2))
					unavailable(ack(second, 2))
				}
				id := "chat-1"
				if strings.Contains(frame, "chat-2") {
					id = "replacement-2"
				}
				send(peer, fmt.Sprintf(`43%d[{"status":"opened","sessionId":%q}]`, i, id))
			}
			if err := <-restored; err != nil {
				t.Fatal(err)
			}
			defer remote.driver.Close()
			unavailable(ack(first, 2))
			unavailable(ack(first, 1))
			ready("chat-1", "chat-1")
			unavailable(ack(second, 2))
			send(oldPeer, "431["+oldResult+"]")
			unavailable(oldACK)
			if first.lastAckCursor != 1 {
				t.Fatalf("old response advanced restored cursor to %d", first.lastAckCursor)
			}
			current := ack(first, 2)
			if frame := receive(peer); !strings.Contains(frame, `"sessionId":"chat-1"`) || !strings.Contains(frame, `"ackSeq":2`) {
				t.Fatalf("wrong restored ACK target: %s", frame)
			}
			send(peer, `433[{"status":"ok"}]`)
			if err := <-current; err != nil || first.lastAckCursor != 2 {
				t.Fatalf("restored progress = %d, error = %v", first.lastAckCursor, err)
			}
			ready("chat-2", "replacement-2")
			rejected := ack(second, 2)
			if frame := receive(peer); !strings.Contains(frame, `"sessionId":"replacement-2"`) {
				t.Fatalf("wrong second ACK target: %s", frame)
			}
			send(peer, `434[{"status":"error","reasonCode":"CHAT_FORBIDDEN"}]`)
			if err := <-rejected; status.Code(err) != codes.PermissionDenied || second.lastAckCursor != 1 {
				t.Fatalf("current denial = %v, cursor = %d", err, second.lastAckCursor)
			}
		})
	}
}
