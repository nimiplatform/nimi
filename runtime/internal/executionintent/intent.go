// Package executionintent carries caller-owned AIConfig execution intent
// between in-process Runtime owners. It is not a public wire or persistence
// contract.
package executionintent

import (
	"context"
	"fmt"
	"strings"
	"unicode"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/runtimeidentity"
	"google.golang.org/protobuf/proto"
	"google.golang.org/protobuf/types/known/structpb"
)

// @nimi-authority: definition.nimi.runtime.rpc-foundations.target-identity-plane
// @nimi-authority: rule.nimi.runtime.rpc-foundations.r015
// Intent is one immutable capability-scoped AIConfig snapshot. Local is
// route-only until admission captures machine-selected execution inputs.
// LocalLoadoutRef is reserved for Runtime-private already-captured callers and
// is never populated by AIConfig conversion. Cloud keeps implementation and
// Driver-owned target intent; Runtime opens custody later for the separately
// committed exact Connector reference.
type Intent struct {
	// ConfigOwner is the owner that supplied the snapshot, independent of
	// the execution App used for VoiceAsset lookup and Job attribution.
	ConfigOwner        *runtimev1.AIConfigOwner
	AppConfigRef       string
	AppConfigRevision  string
	CapabilityContract string
	RequiredFeatures   []string
	Defaults           *structpb.Struct
	Route              runtimev1.RoutePolicy
	LocalLoadoutRef    string
	ConnectorRef       string
	CloudModelTarget   *runtimev1.CloudModelTarget
	// CloudTarget remains for Runtime-private non-AIConfig callers that already
	// captured a connector/model binding. AIConfig conversion never writes it.
	CloudTarget *runtimeidentity.CloudTarget
	// External executor and target references for ROUTE_POLICY_EXTERNAL.
	ExternalExecutorRef string
	ExternalTargetRef   string
}

func (i Intent) IsLocal() bool {
	return i.Route == runtimev1.RoutePolicy_ROUTE_POLICY_LOCAL && i.CloudTarget == nil
}

func (i Intent) IsCloud() bool {
	if i.Route != runtimev1.RoutePolicy_ROUTE_POLICY_CLOUD {
		return false
	}
	if i.IsAIConfigCloud() {
		return true
	}
	return i.CloudTarget != nil && i.CloudTarget.Valid()
}

func (i Intent) IsAIConfigCloud() bool {
	return i.Route == runtimev1.RoutePolicy_ROUTE_POLICY_CLOUD &&
		exactCanonicalText(i.ConnectorRef) &&
		validCloudModelTarget(i.CloudModelTarget)
}

func (i Intent) IsExternal() bool {
	return i.Route == runtimev1.RoutePolicy_ROUTE_POLICY_EXTERNAL &&
		exactCanonicalText(i.ExternalExecutorRef) &&
		exactCanonicalText(i.ExternalTargetRef)
}

func (i Intent) ModelID() string {
	if i.CloudModelTarget != nil && exactCanonicalText(i.CloudModelTarget.GetModelId()) {
		return i.CloudModelTarget.GetModelId()
	}
	if i.CloudTarget == nil {
		return ""
	}
	return strings.TrimSpace(i.CloudTarget.ProviderModelID)
}

func (i Intent) Provider() string {
	if i.CloudModelTarget != nil && exactCanonicalText(i.CloudModelTarget.GetProvider()) {
		return i.CloudModelTarget.GetProvider()
	}
	if i.CloudTarget == nil {
		return ""
	}
	return strings.TrimSpace(i.CloudTarget.Provider)
}

func (i Intent) WireDialect() string {
	if i.CloudModelTarget != nil && exactCanonicalText(i.CloudModelTarget.GetWireDialect()) {
		return i.CloudModelTarget.GetWireDialect()
	}
	if i.CloudTarget == nil {
		return ""
	}
	return strings.TrimSpace(i.CloudTarget.WireDialect)
}

func (i Intent) ProviderBindingID() string {
	if i.CloudModelTarget != nil {
		return strings.TrimSpace(i.CloudModelTarget.GetProviderBindingId())
	}
	if i.CloudTarget == nil {
		return ""
	}
	return strings.TrimSpace(i.CloudTarget.ProviderBindingID)
}

func (i Intent) ConnectorID() string {
	if ref := strings.TrimSpace(i.ConnectorRef); ref != "" {
		return ref
	}
	if i.CloudTarget == nil {
		return ""
	}
	return strings.TrimSpace(i.CloudTarget.ConnectorID)
}

func Clone(input Intent) Intent {
	out := Intent{
		AppConfigRef:        input.AppConfigRef,
		AppConfigRevision:   input.AppConfigRevision,
		CapabilityContract:  strings.TrimSpace(input.CapabilityContract),
		RequiredFeatures:    append([]string(nil), input.RequiredFeatures...),
		Route:               input.Route,
		LocalLoadoutRef:     strings.TrimSpace(input.LocalLoadoutRef),
		ConnectorRef:        strings.TrimSpace(input.ConnectorRef),
		CloudTarget:         input.CloudTarget.Clone(),
		ExternalExecutorRef: strings.TrimSpace(input.ExternalExecutorRef),
		ExternalTargetRef:   strings.TrimSpace(input.ExternalTargetRef),
	}
	if input.ConfigOwner != nil {
		out.ConfigOwner = proto.CloneOf(input.ConfigOwner)
	}
	if input.Defaults != nil {
		out.Defaults, _ = proto.Clone(input.Defaults).(*structpb.Struct)
	}
	if input.CloudModelTarget != nil {
		out.CloudModelTarget, _ = proto.Clone(input.CloudModelTarget).(*runtimev1.CloudModelTarget)
	}
	return out
}

// FromCapability converts canonical AIConfig intent into the closed private
// execution carrier. The exact Connector reference is retained while
// credential custody stays outside this value.
func FromCapability(capability *runtimev1.AIConfigCapabilityIntent) (Intent, error) {
	if capability == nil || strings.TrimSpace(capability.GetCapabilityContract()) == "" {
		return Intent{}, fmt.Errorf("AIConfig capability intent is required")
	}
	out := Intent{
		CapabilityContract: strings.TrimSpace(capability.GetCapabilityContract()),
		RequiredFeatures:   append([]string(nil), capability.GetRequiredFeatures()...),
	}
	if capability.GetDefaults() != nil {
		out.Defaults, _ = proto.Clone(capability.GetDefaults()).(*structpb.Struct)
	}
	switch route := capability.GetRoute().(type) {
	case *runtimev1.AIConfigCapabilityIntent_Local:
		if route.Local == nil || len(route.Local.ProtoReflect().GetUnknown()) != 0 {
			return Intent{}, fmt.Errorf("AIConfig Local route marker is invalid")
		}
		out.Route = runtimev1.RoutePolicy_ROUTE_POLICY_LOCAL
		return out, nil
	case *runtimev1.AIConfigCapabilityIntent_Cloud:
		if route.Cloud == nil || len(route.Cloud.ProtoReflect().GetUnknown()) != 0 ||
			!exactCanonicalText(route.Cloud.GetConnectorRef()) ||
			!validCloudModelTarget(route.Cloud.GetTarget()) {
			return Intent{}, fmt.Errorf("AIConfig Cloud connector and target are required")
		}
		out.Route = runtimev1.RoutePolicy_ROUTE_POLICY_CLOUD
		out.ConnectorRef = route.Cloud.GetConnectorRef()
		out.CloudModelTarget, _ = proto.Clone(route.Cloud.GetTarget()).(*runtimev1.CloudModelTarget)
		return out, nil
	case *runtimev1.AIConfigCapabilityIntent_External:
		if route.External == nil || len(route.External.ProtoReflect().GetUnknown()) != 0 ||
			!exactCanonicalText(route.External.GetExecutorRef()) ||
			!exactCanonicalText(route.External.GetTargetRef()) {
			return Intent{}, fmt.Errorf("AIConfig External executor_ref and target_ref are required")
		}
		out.Route = runtimev1.RoutePolicy_ROUTE_POLICY_EXTERNAL
		out.ExternalExecutorRef = route.External.GetExecutorRef()
		out.ExternalTargetRef = route.External.GetTargetRef()
		return out, nil
	default:
		return Intent{}, fmt.Errorf("AIConfig capability route is required")
	}
}

func exactCanonicalText(value string) bool {
	if value == "" || strings.TrimSpace(value) != value {
		return false
	}
	for _, r := range value {
		if unicode.IsControl(r) {
			return false
		}
	}
	return true
}

func validCloudModelTarget(value *runtimev1.CloudModelTarget) bool {
	if value == nil || len(value.ProtoReflect().GetUnknown()) != 0 {
		return false
	}
	if !exactCanonicalText(value.GetProvider()) || !exactCanonicalText(value.GetModelId()) {
		return false
	}
	if dialect := value.GetWireDialect(); dialect != "" && !exactCanonicalText(dialect) {
		return false
	}
	if bindingID := value.GetProviderBindingId(); bindingID != "" && !exactCanonicalText(bindingID) {
		return false
	}
	switch value.GetTargetSource() {
	case runtimev1.CloudModelTargetSource_CLOUD_MODEL_TARGET_SOURCE_CATALOG,
		runtimev1.CloudModelTargetSource_CLOUD_MODEL_TARGET_SOURCE_DISCOVERED,
		runtimev1.CloudModelTargetSource_CLOUD_MODEL_TARGET_SOURCE_DIRECT:
		return true
	default:
		return false
	}
}

type contextKey struct{}
type runtimeAccountSubjectContextKey struct{}

func WithIntent(ctx context.Context, intent Intent) context.Context {
	if ctx == nil {
		ctx = context.Background()
	}
	return context.WithValue(ctx, contextKey{}, Clone(intent))
}

func FromContext(ctx context.Context) (Intent, bool) {
	if ctx == nil {
		return Intent{}, false
	}
	intent, ok := ctx.Value(contextKey{}).(Intent)
	if !ok {
		return Intent{}, false
	}
	return Clone(intent), true
}

func WithRuntimeAccountSubject(ctx context.Context, accountID string) context.Context {
	if ctx == nil {
		ctx = context.Background()
	}
	return context.WithValue(ctx, runtimeAccountSubjectContextKey{}, strings.TrimSpace(accountID))
}

func RuntimeAccountSubjectFromContext(ctx context.Context) (string, bool) {
	if ctx == nil {
		return "", false
	}
	accountID, ok := ctx.Value(runtimeAccountSubjectContextKey{}).(string)
	return accountID, ok && accountID != "" && strings.TrimSpace(accountID) == accountID
}
