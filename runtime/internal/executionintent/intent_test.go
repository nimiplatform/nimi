package executionintent

import (
	"context"
	"testing"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"google.golang.org/protobuf/encoding/protowire"
)

func TestFromCapabilityExternalIntent(t *testing.T) {
	capability := &runtimev1.AIConfigCapabilityIntent{
		CapabilityContract: "image.generate",
		RequiredFeatures:   []string{"input.image"},
		Route: &runtimev1.AIConfigCapabilityIntent_External{
			External: &runtimev1.AIConfigExternalIntent{
				ExecutorRef: "exec-comfy-1",
				TargetRef:   "target-sdxl-1",
			},
		},
	}

	intent, err := FromCapability(capability)
	if err != nil {
		t.Fatalf("FromCapability: %v", err)
	}
	if intent.Route != runtimev1.RoutePolicy_ROUTE_POLICY_EXTERNAL {
		t.Fatalf("Route = %v, want ROUTE_POLICY_EXTERNAL", intent.Route)
	}
	if !intent.IsExternal() {
		t.Fatal("IsExternal() = false, want true")
	}
	if intent.IsLocal() || intent.IsCloud() || intent.IsAIConfigCloud() {
		t.Fatal("External intent must not report Local or Cloud")
	}
	if intent.ExternalExecutorRef != "exec-comfy-1" || intent.ExternalTargetRef != "target-sdxl-1" {
		t.Fatalf("unexpected refs: executor=%q target=%q", intent.ExternalExecutorRef, intent.ExternalTargetRef)
	}
	if intent.ConnectorID() != "" || intent.ModelID() != "" {
		t.Fatalf("External intent must not populate Cloud ConnectorID/ModelID: connector=%q model=%q", intent.ConnectorID(), intent.ModelID())
	}

	ctx := WithIntent(context.Background(), intent)
	roundTripped, ok := FromContext(ctx)
	if !ok {
		t.Fatal("FromContext returned ok=false")
	}
	if !roundTripped.IsExternal() || roundTripped.ExternalExecutorRef != "exec-comfy-1" || roundTripped.ExternalTargetRef != "target-sdxl-1" {
		t.Fatalf("unexpected context round-trip: %+v", roundTripped)
	}
}

func TestFromCapabilityRejectsInvalidExternalIntent(t *testing.T) {
	withUnknown := &runtimev1.AIConfigExternalIntent{ExecutorRef: "exec-1", TargetRef: "target-1"}
	unknown := protowire.AppendTag(nil, 3, protowire.BytesType)
	unknown = protowire.AppendString(unknown, "extra")
	withUnknown.ProtoReflect().SetUnknown(unknown)

	cases := []*runtimev1.AIConfigCapabilityIntent{
		{
			CapabilityContract: "image.generate",
			Route:              &runtimev1.AIConfigCapabilityIntent_External{External: nil},
		},
		{
			CapabilityContract: "image.generate",
			Route: &runtimev1.AIConfigCapabilityIntent_External{
				External: &runtimev1.AIConfigExternalIntent{ExecutorRef: "", TargetRef: "target-1"},
			},
		},
		{
			CapabilityContract: "image.generate",
			Route: &runtimev1.AIConfigCapabilityIntent_External{
				External: &runtimev1.AIConfigExternalIntent{ExecutorRef: " exec-1", TargetRef: "target-1"},
			},
		},
		{
			CapabilityContract: "image.generate",
			Route: &runtimev1.AIConfigCapabilityIntent_External{
				External: &runtimev1.AIConfigExternalIntent{ExecutorRef: "exec-1", TargetRef: ""},
			},
		},
		{
			CapabilityContract: "image.generate",
			Route: &runtimev1.AIConfigCapabilityIntent_External{
				External: &runtimev1.AIConfigExternalIntent{ExecutorRef: "exec-1", TargetRef: "target-1\n"},
			},
		},
		{
			CapabilityContract: "image.generate",
			Route:              &runtimev1.AIConfigCapabilityIntent_External{External: withUnknown},
		},
	}

	for i, tc := range cases {
		if _, err := FromCapability(tc); err == nil {
			t.Fatalf("case %d: expected error for invalid External capability intent", i)
		}
	}
}
