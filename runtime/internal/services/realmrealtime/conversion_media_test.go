package realmrealtime

import (
	"encoding/json"
	"fmt"
	"strings"
	"testing"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"google.golang.org/protobuf/reflect/protoreflect"
)

func TestChatReplySummariesDoNotNeedABody(t *testing.T) {
	const now = "2026-01-01T00:00:00Z"
	for _, kind := range []string{"TEXT", "LINK_REF", "USER_REF", "FRIEND_REQUEST", "SYSTEM", "RECALL"} {
		text := "quoted"
		if kind == "RECALL" {
			text = ""
		}
		raw := fmt.Sprintf(`{"id":"answer","chatId":"chat-1","senderId":"peer","type":"TEXT","text":"answer","payload":{"content":"answer"},"replyTo":{"id":"original","senderId":"owner","type":"%s","text":"%s","payload":null},"isRead":false,"createdAt":"%s","editedAt":null}`, kind, text, now)
		chat := `{"id":"chat-1","otherUser":{"id":"peer","handle":"friend","displayName":"Friend","createdAt":"` + now + `"},"createdAt":"` + now + `","updatedAt":"` + now + `","lastMessage":` + raw + `}`
		var page wireChatListResult
		if err := decodeStrictJSON(json.RawMessage(`{"items":[`+chat+`]}`), &page); err != nil {
			t.Fatal(err)
		}
		list, err := convertWireChatList(page)
		if err != nil {
			t.Fatalf("%s list: %v", kind, err)
		}
		var full wireChatSnapshotResult
		if err := decodeStrictJSON(json.RawMessage(`{"mode":"full","highWatermarkSeq":4,"snapshot":{"chat":`+chat+`,"messages":[`+raw+`]}}`), &full); err != nil {
			t.Fatal(err)
		}
		snapshot, err := convertWireSnapshot(full, "chat-1")
		if err != nil {
			t.Fatal(err)
		}
		event, err := convertWireChatEvent(wireChatEvent{StreamID: "stream", Seq: 4, EventID: "id", ChatID: "chat-1", ActorID: "peer", OccurredAt: now, Kind: "message.edited", Payload: json.RawMessage(`{"message":` + raw + `}`)})
		if err != nil {
			t.Fatal(err)
		}
		for _, message := range []*runtimev1.RealmChatMessage{list.Items[0].LastMessage, snapshot.Messages[0], event.GetMessageEdited().GetMessage()} {
			reply := message.GetReplyTo()
			if message.GetPayload().GetText().GetContent() != "answer" || reply.GetText() != text || reply.GetId() != "original" || reply.GetPayload() != nil || reply.GetType().String() != "REALM_CHAT_MESSAGE_TYPE_"+kind {
				t.Fatalf("lost %s reply summary: %v", kind, message)
			}
		}
	}
	message := wireChatMessage{ID: "answer", ChatID: "chat-1", SenderID: "peer", CreatedAt: now, Type: "TEXT", Payload: json.RawMessage("null")}
	if _, err := convertWireMessage(message); err == nil {
		t.Fatal("accepted missing message body")
	}
	message.Payload = json.RawMessage(`{"content":"answer"}`)
	message.ReplyTo = &wireChatReply{ID: "original", SenderID: "owner", Type: "ATTACHMENT", Payload: json.RawMessage("null")}
	if _, err := convertWireMessage(message); err == nil {
		t.Fatal("accepted missing attachment reference")
	}
}

func TestChatSnapshotRequiresAnExplicitMessageArray(t *testing.T) {
	for _, field := range []string{"", `,"messages":null`, `,"messages":[]`} {
		body := `{"mode":"full","highWatermarkSeq":8,"events":[],"snapshot":{"chat":{"id":"chat-1","otherUser":{"id":"user-2","handle":"friend","displayName":"Friend","createdAt":"2026-01-01T00:00:00Z"}}` + field + `}}`
		var full wireChatSnapshotResult
		if err := decodeStrictJSON([]byte(body), &full); err != nil {
			t.Fatal(err)
		}
		snapshot, err := convertWireSnapshot(full, "chat-1")
		if field == `,"messages":[]` {
			if err != nil || snapshot.GetThroughCursor() != 8 {
				t.Fatalf("empty snapshot rejected: %v", err)
			}
		} else if err == nil || snapshot != nil {
			t.Errorf("incomplete snapshot advanced the cursor: %v", snapshot)
		}
	}
}

func TestRealtimeAndReplayPreserveAuthorizedAttachmentView(t *testing.T) {
	for _, grant := range []string{"live", "replay"} {
		raw := fmt.Sprintf(`{"id":"message-1","chatId":"chat-1","senderId":"user-1","type":"ATTACHMENT","payload":{"attachment":{"targetType":"RESOURCE","targetId":"resource-1","displayKind":"IMAGE","unavailable":false,"delivery":{"resourceId":"resource-1","contentVersion":"%s","publicationGeneration":2,"policyVersion":"v1","expiresAt":"2099-01-01T00:00:00Z","images":[{"purpose":"chat","families":[{"mimeType":"image/webp","sources":[{"url":"https://media.example/%s.webp","width":320,"height":180,"mimeType":"image/webp"}]}]}]}}},"isRead":false,"createdAt":"2026-11-17T01:00:00Z"}`, strings.Repeat("a", 64), grant)
		var message wireChatMessage
		if err := json.Unmarshal([]byte(raw), &message); err != nil {
			t.Fatal(err)
		}
		history, err := convertWireMessage(message)
		if err != nil {
			t.Fatal(err)
		}
		event, err := convertWireChatEvent(wireChatEvent{StreamID: "chat-1", Seq: 1, EventID: "event-1", ChatID: "chat-1", ActorID: "user-1", OccurredAt: "2026-11-17T01:00:00Z", Kind: "message.created", Payload: json.RawMessage(`{"message":` + raw + `}`)})
		if err != nil {
			t.Fatal(err)
		}
		for _, converted := range []*runtimev1.RealmChatMessage{history, event.GetMessageCreated().GetMessage()} {
			attachment := converted.GetPayload().GetAttachment()
			if attachment.GetTargetId() != "resource-1" || attachment.GetTargetType() != runtimev1.RealmAttachmentTargetType_REALM_ATTACHMENT_TARGET_TYPE_RESOURCE ||
				attachment.GetDisplayKind() != runtimev1.RealmAttachmentDisplayKind_REALM_ATTACHMENT_DISPLAY_KIND_IMAGE || attachment.GetExternalUrl() != "" ||
				attachment.GetDelivery().GetResourceId() != "resource-1" || attachment.GetDelivery().GetImages()[0].GetFamilies()[0].GetSources()[0].GetUrl() != "https://media.example/"+grant+".webp" {
				t.Fatalf("attachment lost its authorized view: %+v", attachment)
			}
		}
	}
	attachment, err := convertAttachment(wireAttachment{TargetType: "RESOURCE", TargetID: "resource-1", DisplayKind: "IMAGE", Unavailable: true})
	if err != nil || !attachment.GetUnavailable() || attachment.GetDelivery() != nil {
		t.Fatalf("unavailable resource became deliverable: %+v %v", attachment, err)
	}
}

func TestAttachmentResourceKindsReachReplayAndReply(t *testing.T) {
	delivery := `{"resourceId":"r","contentVersion":"` + strings.Repeat("b", 64) + `","publicationGeneration":2,"policyVersion":"v1",`
	for _, tc := range []struct {
		name    string
		fields  string
		display int32
	}{
		{"image", `"displayKind":"IMAGE","delivery":` + delivery + `"images":[{"purpose":"card","families":[{"mimeType":"image/webp","sources":[{"url":"https://media.example/card","width":1,"height":1,"mimeType":"image/webp"}]}]}]}`, 1},
		{"video", `"displayKind":"VIDEO","externalUrl":"https://video.example/external"`, 2},
		{"audio", `"displayKind":"AUDIO","delivery":` + delivery + `"previewUrl":"https://media.example/audio"}`, 3},
		{"text", `"displayKind":"TEXT"`, 4},
		{"unavailable", `"unavailable":true,"delivery":null,"externalUrl":null`, 0},
	} {
		t.Run(tc.name, func(t *testing.T) {
			body := `{"attachment":{"targetType":"RESOURCE","targetId":"r",` + tc.fields + `}}`
			raw := `{"message":{"id":"m","chatId":"chat","senderId":"user","type":"ATTACHMENT","payload":` + body + `,"replyTo":{"id":"q","senderId":"peer","type":"ATTACHMENT","payload":` + body + `},"createdAt":"2026-01-01T00:00:00Z"}}`
			event, err := convertWireChatEvent(wireChatEvent{StreamID: "stream", Seq: 7, EventID: "id", ChatID: "chat", ActorID: "user", OccurredAt: "2026-01-01T00:00:00Z", Kind: "message.edited", Payload: json.RawMessage(raw)})
			if err != nil || event.GetCursor() != 7 {
				t.Fatalf("replay failed: %v / %v", event, err)
			}
			message := event.GetMessageEdited().GetMessage()
			for _, payload := range []*runtimev1.RealmChatMessagePayload{message.GetPayload(), message.GetReplyTo().GetPayload()} {
				a := payload.GetAttachment()
				if a.GetTargetId() != "r" || a.GetTargetType() != 1 || int32(a.GetDisplayKind()) != tc.display || a.GetUnavailable() != (tc.name == "unavailable") {
					t.Fatalf("wrong projection: %v", a)
				}
				switch tc.name {
				case "image":
					if a.GetDelivery().GetImages()[0].GetPurpose() != "card" {
						t.Fatal("lost card rendition")
					}
				case "audio":
					if a.GetDelivery().GetPreviewUrl() != "https://media.example/audio" {
						t.Fatal("lost audio preview")
					}
				case "video":
					if a.GetExternalUrl() != "https://video.example/external" {
						t.Fatal("lost external video")
					}
				}
			}
		})
	}
}

func TestChatAttachmentRetiredFieldsAndMisdirectedDeliveryAreRejected(t *testing.T) {
	for _, invalid := range []string{
		`"displayKind":"CARD"`, `"title":null`, `"subtitle":""`, `"preview":{}`,
		`"unavailable":true,"externalUrl":"https://media.example/stale"`,
		`"delivery":{"resourceId":"other","contentVersion":"` + strings.Repeat("a", 64) + `","publicationGeneration":1,"policyVersion":"v1"}`,
		`"externalUrl":"https://media.example/stale","delivery":{"resourceId":"r","contentVersion":"` + strings.Repeat("a", 64) + `","publicationGeneration":1,"policyVersion":"v1"}`,
	} {
		raw := json.RawMessage(`{"attachment":{"targetType":"RESOURCE","targetId":"r",` + invalid + `}}`)
		if _, err := convertMessagePayload(runtimev1.RealmChatMessageType_REALM_CHAT_MESSAGE_TYPE_ATTACHMENT, raw); err == nil {
			t.Fatalf("accepted %s", invalid)
		}
	}
	fields := (&runtimev1.RealmChatAttachmentPayload{}).ProtoReflect().Descriptor()
	for number, name := range map[protoreflect.FieldNumber]protoreflect.Name{4: "title", 5: "subtitle", 6: "url", 7: "thumbnail", 11: "preview"} {
		if !fields.ReservedRanges().Has(number) || !fields.ReservedNames().Has(name) {
			t.Fatalf("missing reservation %v %s", number, name)
		}
	}
	kinds := runtimev1.RealmAttachmentDisplayKind(0).Descriptor()
	if !kinds.ReservedRanges().Has(5) || !kinds.ReservedNames().Has("REALM_ATTACHMENT_DISPLAY_KIND_CARD") {
		t.Fatal("retired display kind must remain reserved")
	}
}

func TestChatEventAndFullSnapshotStayWithinRequestedChat(t *testing.T) {
	raw := `{"id":"m","chatId":"other","senderId":"user","type":"TEXT","payload":{"content":"private"},"createdAt":"2026-01-01T00:00:00Z"}`
	if _, err := convertWireChatEvent(wireChatEvent{StreamID: "stream", Seq: 1, EventID: "id", ChatID: "chat", ActorID: "user", OccurredAt: "2026-01-01T00:00:00Z", Kind: "message.created", Payload: json.RawMessage(`{"message":` + raw + `}`)}); err == nil {
		t.Fatal("wrong chat in event accepted")
	}
	var snapshot wireChatSnapshotResult
	if err := decodeStrictJSON(json.RawMessage(`{"mode":"full","highWatermarkSeq":1,"snapshot":{"chat":{"id":"other","otherUser":{"id":"peer","handle":"peer","displayName":"Peer","createdAt":"2026-01-01T00:00:00Z"}},"messages":[`+raw+`]}}`), &snapshot); err != nil {
		t.Fatal(err)
	}
	if _, err := convertWireSnapshot(snapshot, "other"); err != nil {
		t.Fatal(err)
	}
	if _, err := convertWireSnapshot(snapshot, "chat"); err == nil {
		t.Fatal("snapshot for another chat accepted")
	}
	snapshot.Snapshot.Chat.ID = "chat"
	if _, err := convertWireSnapshot(snapshot, "chat"); err == nil {
		t.Fatal("message for another chat accepted inside snapshot")
	}
}
