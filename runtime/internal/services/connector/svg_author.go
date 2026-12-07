package connector

import (
	"strings"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/aicapabilities"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
	"github.com/nimiplatform/nimi/runtime/internal/nimillm"
	"google.golang.org/grpc/codes"
)

type SVGAuthorConfig struct {
	ProviderModelID string `json:"provider_model_id"`
	WireDialect     string `json:"wire_dialect,omitempty"`
}

func CloneSVGAuthor(value *SVGAuthorConfig) *SVGAuthorConfig {
	if value == nil {
		return nil
	}
	copy := *value
	return &copy
}

func ValidSVGAuthor(value *SVGAuthorConfig) bool {
	if value == nil {
		return false
	}
	if !ValidateCloudModelIDSyntax(value.ProviderModelID) {
		return false
	}
	if wd := strings.TrimSpace(value.WireDialect); wd != "" {
		if err := nimillm.ValidateDialectID(wd); err != nil {
			return false
		}
	}
	return true
}

func svgAuthorProjection(value *SVGAuthorConfig) *runtimev1.ConnectorSVGAuthor {
	if value == nil {
		return nil
	}
	return &runtimev1.ConnectorSVGAuthor{
		ProviderModelId: value.ProviderModelID,
		WireDialect:     value.WireDialect,
	}
}

// @nimi-authority: rule.nimi.runtime.ai-provider.openai-svg-author
func (s *Service) resolveSVGAuthor(_ string, record ConnectorRecord, value *runtimev1.ConnectorSVGAuthor) (*SVGAuthorConfig, error) {
	invalid := grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_CONNECTOR_INVALID)
	policy, _ := ProviderDialectPolicyFor(record.Provider)
	if !policy.ConnectorFeatures.SVGAuthor || normalizeAuthKind(record.AuthKind) != runtimev1.ConnectorAuthKind_CONNECTOR_AUTH_KIND_API_KEY {
		return nil, invalid
	}
	modelID := strings.TrimSpace(value.GetProviderModelId())
	if !ValidateCloudModelIDSyntax(modelID) {
		return nil, invalid
	}
	resolvedDialect, ok := ResolveProviderWireDialect(record.Provider, aicapabilities.TextGenerate, value.GetWireDialect())
	if !ok {
		return nil, invalid
	}
	author := &SVGAuthorConfig{
		ProviderModelID: modelID,
		WireDialect:     resolvedDialect,
	}
	if !ValidSVGAuthor(author) {
		return nil, invalid
	}
	return author, nil
}
