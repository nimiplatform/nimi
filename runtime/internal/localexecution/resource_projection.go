package localexecution

import (
	"strings"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/capabilitydriver"
	"google.golang.org/protobuf/proto"
)

// ProjectLocalResource projects a resolved Local Loadout option into the shared
// AIConfigLocalResourceProjection using the caller-injected capability driver
// registry. It never fabricates a fallback registry.
func ProjectLocalResource(drivers *capabilitydriver.Registry, option LoadoutOption) *runtimev1.AIConfigLocalResourceProjection {
	implementation, _ := proto.Clone(option.Implementation).(*runtimev1.CapabilityImplementationIdentity)
	state := runtimev1.AIConfigEffectiveState_AI_CONFIG_EFFECTIVE_STATE_BLOCKED
	if option.ValidationState == runtimev1.LoadoutValidationState_LOADOUT_VALIDATION_STATE_CONFIGURED {
		state = runtimev1.AIConfigEffectiveState_AI_CONFIG_EFFECTIVE_STATE_READY
	}
	reasons := make([]string, 0, len(option.Reasons))
	for _, reason := range option.Reasons {
		reasons = append(reasons, reason.String())
	}
	verificationState := runtimev1.VerificationState_VERIFICATION_STATE_UNVERIFIED
	var profile *runtimev1.CapabilityProfile
	if drivers != nil && option.Implementation != nil {
		driver, _ := drivers.Resolve(option.CapabilityContract, capabilitydriver.IdentityFromProto(option.Implementation))
		if projector, ok := driver.(capabilitydriver.CapabilityProfileProjector); ok {
			pctx := capabilitydriver.ProfileContext{
				CapabilityContract: option.CapabilityContract,
				RecipeID:           strings.TrimSpace(option.RecipeID),
				PortableConfig:     option.PortableConfig,
				ConfiguredFeatures: append([]string(nil), option.ConfiguredFeatures...),
				PlatformTuple:      strings.TrimSpace(option.PlatformTuple),
				Bindings:           append([]capabilitydriver.ProfileBindingFacts(nil), option.Bindings...),
			}
			if pctx.PortableConfig == nil && option.TextBehaviorIdentity != nil {
				pctx.PortableConfig = option.TextBehaviorIdentity.PortableConfig
			}
			if pctx.RecipeID == "" && option.TextBehaviorIdentity != nil {
				pctx.RecipeID = strings.TrimSpace(option.TextBehaviorIdentity.Match.RecipeID)
			}
			if len(pctx.Bindings) == 0 && option.TextBehaviorIdentity != nil && strings.TrimSpace(option.TextBehaviorIdentity.Match.ModelAssetID) != "" {
				m := option.TextBehaviorIdentity.Match
				pctx.Bindings = []capabilitydriver.ProfileBindingFacts{{
					RequirementID:            capabilitydriver.MainGGUFRequirementID,
					ModelAssetID:             m.ModelAssetID,
					VerifiedContentID:        m.VerifiedContentID,
					EntrySHA256:              m.EntrySHA256,
					ModelContextWindowTokens: capabilitydriver.OptionalContextWindowTokens(option.ContextWindowTokens),
					TemplateIdentity:         m.TemplateIdentity,
					Architecture:             m.Architecture,
					TokenizerFacts:           capabilitydriver.CloneLlamaTokenizerFacts(m.TokenizerFacts),
				}}
			}
			if spec, vState, _ := projector.ProjectCapabilityProfile(pctx); spec != nil {
				profile = spec.ToProto()
				if converted := vState.ToProto(); converted != runtimev1.VerificationState_VERIFICATION_STATE_UNSPECIFIED {
					verificationState = converted
				}
			}
		}
	}
	if profile == nil {
		profile = &runtimev1.CapabilityProfile{}
	}
	if profile.ContextWindowTokens == nil && option.ContextWindowTokens > 0 {
		v := option.ContextWindowTokens
		profile.ContextWindowTokens = &v
	}
	return &runtimev1.AIConfigLocalResourceProjection{
		LoadoutRef:                      option.LoadoutID,
		Label:                           option.DisplayName,
		CapabilityContract:              option.CapabilityContract,
		Implementation:                  implementation,
		ImplementationSupportedFeatures: append([]string(nil), option.ImplementationSupportedFeatures...),
		ConfiguredFeatures:              append([]string(nil), option.ConfiguredFeatures...),
		State:                           state,
		Reasons:                         reasons,
		VerificationState:               verificationState,
		CapabilityProfile:               profile,
	}
}
