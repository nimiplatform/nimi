package remoteexecution

import (
	"strings"
	"sync"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/nimillm"
	"github.com/nimiplatform/nimi/runtime/internal/services/connector"
)

var (
	cloudDialectRegistryOnce sync.Once
	cloudDialectRegistryVal  *nimillm.DialectRegistry
)

// defaultCloudDialectRegistry returns the shared read-only Cloud DialectRegistry.
func defaultCloudDialectRegistry() *nimillm.DialectRegistry {
	cloudDialectRegistryOnce.Do(func() {
		reg := nimillm.NewDialectRegistry()
		_ = nimillm.RegisterCloudDialects(reg)
		cloudDialectRegistryVal = reg
	})
	return cloudDialectRegistryVal
}

// CloudDialectRegistry returns the shared read-only Cloud DialectRegistry
// populated with all Cloud wire dialects.
func CloudDialectRegistry() *nimillm.DialectRegistry {
	return defaultCloudDialectRegistry()
}

// CloudDialectTarget identifies a frozen L2 dialect execution destination.
type CloudDialectTarget struct {
	ProviderID       string
	ModelID          string
	Dialect          string
	BindingID        string
	Capability       string
	RegionValue      string
	SynthesisModelID string
	Quirks           *nimillm.DialectQuirks
}

func (t CloudDialectTarget) Provider() string           { return strings.TrimSpace(t.ProviderID) }
func (t CloudDialectTarget) ProviderModelID() string    { return strings.TrimSpace(t.ModelID) }
func (t CloudDialectTarget) WireDialect() string        { return strings.TrimSpace(t.Dialect) }
func (t CloudDialectTarget) ProviderBindingID() string  { return strings.TrimSpace(t.BindingID) }
func (t CloudDialectTarget) CapabilityContract() string { return strings.TrimSpace(t.Capability) }
func (t CloudDialectTarget) Region() string             { return strings.TrimSpace(t.RegionValue) }

func buildDialectTarget(
	connectorRecord connector.ConnectorRecord,
	target CloudDialectTarget,
	remoteTarget *nimillm.RemoteTarget,
) nimillm.DialectTarget {
	bindingID := strings.TrimSpace(target.BindingID)
	authKind := nimillm.AuthKindUnspecified
	quirks := target.Quirks.Clone()
	if connectorRecord.AuthKind == runtimev1.ConnectorAuthKind_CONNECTOR_AUTH_KIND_OAUTH_MANAGED ||
		(strings.EqualFold(target.Provider(), "anthropic") && connector.IsAnthropicOAuthToken(remoteTarget.APIKey)) {
		authKind = nimillm.AuthKindOAuthBearer
	} else if quirks != nil && strings.TrimSpace(quirks.APIKeyHeader) != "" {
		authKind = nimillm.AuthKindAPIKeyHeader
	}
	return nimillm.DialectTarget{
		Provider:               target.Provider(),
		ModelID:                target.ProviderModelID(),
		ProviderBindingID:      bindingID,
		Endpoint:               remoteTarget.Endpoint,
		AuthKind:               authKind,
		APIKey:                 remoteTarget.APIKey,
		Headers:                cloneRemoteHeaders(remoteTarget.Headers),
		AllowLoopback:          remoteTarget.AllowLoopback,
		ConnectorID:            remoteTarget.ConnectorID,
		TargetSynthesisModelID: strings.TrimSpace(target.SynthesisModelID),
		SVGAuthorModelID:       strings.TrimSpace(remoteTarget.SVGAuthorModelID),
		Quirks:                 quirks,
	}
}

func clearDialectTarget(target *nimillm.DialectTarget) {
	if target == nil {
		return
	}
	target.APIKey = ""
	for k := range target.Headers {
		target.Headers[k] = ""
		delete(target.Headers, k)
	}
	target.Headers = nil
}

type usageCapturingTextStreamEmitter struct {
	inner nimillm.TextStreamEmitter
	usage *runtimev1.UsageStats
}

func (e *usageCapturingTextStreamEmitter) Emit(delta nimillm.TextStreamDelta) error {
	if delta.Usage != nil {
		e.usage = delta.Usage
	}
	return e.inner.Emit(delta)
}
