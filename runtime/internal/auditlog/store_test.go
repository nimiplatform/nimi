package auditlog

import (
	"strconv"
	"testing"
	"time"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"google.golang.org/protobuf/types/known/structpb"
	"google.golang.org/protobuf/types/known/timestamppb"
)

func TestStoreListEvents(t *testing.T) {
	store := New(128)
	now := time.Now().UTC().Truncate(time.Minute).Add(5 * time.Second)

	store.AppendEvent(&runtimev1.AuditEventRecord{
		AppId:         "nimi.desktop",
		SubjectUserId: "user-001",
		Domain:        "runtime.ai",
		Operation:     "generate",
		ReasonCode:    runtimev1.ReasonCode_ACTION_EXECUTED,
		Timestamp:     timestamppb.New(now),
	})
	store.AppendEvent(&runtimev1.AuditEventRecord{
		AppId:         "nimi.desktop",
		SubjectUserId: "user-001",
		Domain:        "runtime.ai",
		Operation:     "embed",
		ReasonCode:    runtimev1.ReasonCode_AI_PROVIDER_TIMEOUT,
		Timestamp:     timestamppb.New(now.Add(time.Second)),
	})

	eventResp, err := store.ListEvents(&runtimev1.ListAuditEventsRequest{
		AppId:    "nimi.desktop",
		Domain:   "runtime.ai",
		PageSize: 10,
	})
	if err != nil {
		t.Fatalf("ListEvents: %v", err)
	}
	if got := len(eventResp.GetEvents()); got != 2 {
		t.Fatalf("expected 2 events, got %d", got)
	}

}

func TestListEventsPageSizeDefault50(t *testing.T) {
	store := New(500)
	for i := 0; i < 60; i++ {
		payload, _ := structpb.NewStruct(map[string]any{"i": float64(i)})
		store.AppendEvent(&runtimev1.AuditEventRecord{
			Domain:    "test",
			Operation: "op",
			Payload:   payload,
		})
	}

	resp, err := store.ListEvents(&runtimev1.ListAuditEventsRequest{})
	if err != nil {
		t.Fatalf("ListEvents: %v", err)
	}
	if len(resp.Events) != 50 {
		t.Fatalf("default page size should be 50, got %d", len(resp.Events))
	}
	if resp.NextPageToken == "" {
		t.Fatal("expected next page token")
	}
}

func TestListEventsPageSizeMaxCap200(t *testing.T) {
	store := New(500)
	for i := 0; i < 300; i++ {
		payload, _ := structpb.NewStruct(map[string]any{"i": float64(i)})
		store.AppendEvent(&runtimev1.AuditEventRecord{
			Domain:    "test",
			Operation: "op",
			Payload:   payload,
		})
	}

	// Request 500 — should be capped to 200 (K-PAGE-005).
	resp, err := store.ListEvents(&runtimev1.ListAuditEventsRequest{
		PageSize: 500,
	})
	if err != nil {
		t.Fatalf("ListEvents: %v", err)
	}
	if len(resp.Events) != 200 {
		t.Fatalf("page size should be capped at 200, got %d", len(resp.Events))
	}
}

func TestListEventsPageSizeExact200(t *testing.T) {
	store := New(500)
	for i := 0; i < 300; i++ {
		payload, _ := structpb.NewStruct(map[string]any{"i": float64(i)})
		store.AppendEvent(&runtimev1.AuditEventRecord{
			Domain:    "test",
			Operation: "op",
			Payload:   payload,
		})
	}

	resp, err := store.ListEvents(&runtimev1.ListAuditEventsRequest{
		PageSize: 200,
	})
	if err != nil {
		t.Fatalf("ListEvents: %v", err)
	}
	if len(resp.Events) != 200 {
		t.Fatalf("page size 200 should be allowed, got %d", len(resp.Events))
	}
}

// TestAuditRetentionPolicyEnforced verifies K-AUDIT-020: the event ring
// buffer enforces capacity limits, evicting the oldest events when full.
func TestAuditRetentionPolicyEnforced(t *testing.T) {
	const bufSize = 5
	const totalEvents = 10
	store := New(bufSize)

	// Insert 10 events with sequential operation names so we can identify them.
	now := time.Now().UTC()
	for i := 0; i < totalEvents; i++ {
		payload, _ := structpb.NewStruct(map[string]any{"seq": float64(i)})
		store.AppendEvent(&runtimev1.AuditEventRecord{
			Domain:    "retention",
			Operation: "op-" + strconv.Itoa(i),
			Timestamp: timestamppb.New(now.Add(time.Duration(i) * time.Second)),
			Payload:   payload,
		})
	}

	// Query all retained events (page size larger than buffer).
	resp, err := store.ListEvents(&runtimev1.ListAuditEventsRequest{
		Domain:   "retention",
		PageSize: 200,
	})
	if err != nil {
		t.Fatalf("ListEvents: %v", err)
	}
	if got := len(resp.Events); got != bufSize {
		t.Fatalf("expected %d retained events, got %d", bufSize, got)
	}

	// ListEvents returns newest-first; collect operations in insertion order.
	retained := make([]string, len(resp.Events))
	for i, event := range resp.Events {
		retained[len(resp.Events)-1-i] = event.GetOperation()
	}

	// Only the last 5 events (op-5 through op-9) should survive.
	for i, op := range retained {
		expected := "op-" + strconv.Itoa(bufSize+i)
		if op != expected {
			t.Errorf("retained[%d] = %q, want %q", i, op, expected)
		}
	}

	// Verify the oldest events (op-0 through op-4) are gone.
	for _, event := range resp.Events {
		seq := event.Payload.GetFields()["seq"].GetNumberValue()
		if seq < float64(bufSize) {
			t.Errorf("evicted event seq=%.0f should not be present", seq)
		}
	}
}

func TestAppendEventRingBufferWrapPreservesNewestEvents(t *testing.T) {
	store := New(3)
	now := time.Now().UTC()
	for i := 0; i < 6; i++ {
		store.AppendEvent(&runtimev1.AuditEventRecord{
			Domain:    "wrap",
			Operation: "op-" + strconv.Itoa(i),
			Timestamp: timestamppb.New(now.Add(time.Duration(i) * time.Second)),
		})
	}

	resp, err := store.ListEvents(&runtimev1.ListAuditEventsRequest{
		Domain:   "wrap",
		PageSize: 10,
	})
	if err != nil {
		t.Fatalf("ListEvents: %v", err)
	}
	if len(resp.GetEvents()) != 3 {
		t.Fatalf("expected 3 retained events, got %d", len(resp.GetEvents()))
	}

	want := []string{"op-5", "op-4", "op-3"}
	for i, event := range resp.GetEvents() {
		if event.GetOperation() != want[i] {
			t.Fatalf("event[%d] = %q, want %q", i, event.GetOperation(), want[i])
		}
	}
}
