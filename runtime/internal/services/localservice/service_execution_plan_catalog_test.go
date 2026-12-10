package localservice

import (
	"context"
	"testing"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"google.golang.org/protobuf/types/known/structpb"
)

func TestLocalAuditFilterByTargetID(t *testing.T) {
	svc := newTestService(t)

	for _, event := range []*runtimev1.LocalAuditEvent{
		{EventType: "inference_invoked", Payload: toStruct(map[string]any{"targetId": "world.nimi.user-math-quiz"})},
		{EventType: "runtime_model_ready_after_install"},
	} {
		if err := svc.appendRuntimeAuditLocked(event); err != nil {
			t.Fatal(err)
		}
	}
	filtered, err := svc.ListLocalAudits(context.Background(), &runtimev1.ListLocalAuditsRequest{
		TargetId: "world.nimi.user-math-quiz",
		PageSize: 10,
	})
	if err != nil {
		t.Fatalf("list local audits by target id: %v", err)
	}
	if len(filtered.GetEvents()) != 1 {
		t.Fatalf("filtered events mismatch: got=%d want=1", len(filtered.GetEvents()))
	}
	if filtered.GetEvents()[0].GetEventType() != "inference_invoked" {
		t.Fatalf("unexpected filtered event type: %s", filtered.GetEvents()[0].GetEventType())
	}
}

func TestLocalAuditFilters(t *testing.T) {
	svc := newTestService(t)

	if err := svc.appendRuntimeAuditLocked(&runtimev1.LocalAuditEvent{EventType: "ctx_audit", TraceId: "trace-local-audit-ctx", AppId: "app.ctx", SubjectUserId: "subject-ctx", Domain: "runtime.local_runtime", Operation: "ctx_audit"}); err != nil {
		t.Fatal(err)
	}
	filtered, err := svc.ListLocalAudits(context.Background(), &runtimev1.ListLocalAuditsRequest{
		EventType:     "ctx_audit",
		AppId:         "app.ctx",
		SubjectUserId: "subject-ctx",
		PageSize:      10,
	})
	if err != nil {
		t.Fatalf("list local audits with app/subject filter: %v", err)
	}
	if len(filtered.GetEvents()) != 1 {
		t.Fatalf("expected exactly one filtered event, got %d", len(filtered.GetEvents()))
	}
	event := filtered.GetEvents()[0]
	if event.GetTraceId() != "trace-local-audit-ctx" {
		t.Fatalf("unexpected trace_id: %s", event.GetTraceId())
	}
	if event.GetAppId() != "app.ctx" {
		t.Fatalf("unexpected app_id: %s", event.GetAppId())
	}
	if event.GetDomain() != "runtime.local_runtime" {
		t.Fatalf("unexpected domain: %s", event.GetDomain())
	}
	if event.GetOperation() != "ctx_audit" {
		t.Fatalf("unexpected operation: %s", event.GetOperation())
	}
	if event.GetSubjectUserId() != "subject-ctx" {
		t.Fatalf("unexpected subject_user_id: %s", event.GetSubjectUserId())
	}
}

func localAuditReasonPayload(reason runtimev1.ReasonCode) *structpb.Struct {
	payload, _ := structpb.NewStruct(map[string]any{"reason_code": reason.String()})
	return payload
}

func TestLocalCollectDeviceProfileUsesRealProbe(t *testing.T) {
	svc := newTestService(t)
	resp, err := svc.CollectDeviceProfile(context.Background(), &runtimev1.CollectDeviceProfileRequest{})
	if err != nil {
		t.Fatalf("collect device profile: %v", err)
	}
	profile := resp.GetProfile()
	if profile.GetOs() == "" || profile.GetArch() == "" {
		t.Fatalf("device profile must include os/arch: %#v", profile)
	}
	if len(profile.GetPorts()) == 0 {
		t.Fatalf("device profile must include port probe results")
	}
}
