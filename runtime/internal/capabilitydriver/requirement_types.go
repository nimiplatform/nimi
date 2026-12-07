package capabilitydriver

import (
	"slices"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"google.golang.org/protobuf/proto"
	"google.golang.org/protobuf/types/known/structpb"
)

// LocalCapabilityRequirementPolicy is the internal Driver requirement binding
// policy. It is never transported on public gRPC wire messages.
type LocalCapabilityRequirementPolicy int32

const (
	LocalCapabilityRequirementPolicyUnspecified   LocalCapabilityRequirementPolicy = 0
	LocalCapabilityRequirementPolicyStrict        LocalCapabilityRequirementPolicy = 1
	LocalCapabilityRequirementPolicySubstitutable LocalCapabilityRequirementPolicy = 2
)

func (p LocalCapabilityRequirementPolicy) String() string {
	switch p {
	case LocalCapabilityRequirementPolicyStrict:
		return "LOCAL_CAPABILITY_REQUIREMENT_POLICY_STRICT"
	case LocalCapabilityRequirementPolicySubstitutable:
		return "LOCAL_CAPABILITY_REQUIREMENT_POLICY_SUBSTITUTABLE"
	default:
		return "LOCAL_CAPABILITY_REQUIREMENT_POLICY_UNSPECIFIED"
	}
}

// LocalCapabilityRequirementRole classifies a Driver slot as main or companion.
// It is internal to Runtime Drivers, LocalService, and LocalExecution.
type LocalCapabilityRequirementRole int32

const (
	LocalCapabilityRequirementRoleUnspecified LocalCapabilityRequirementRole = 0
	LocalCapabilityRequirementRoleMain        LocalCapabilityRequirementRole = 1
	LocalCapabilityRequirementRoleCompanion   LocalCapabilityRequirementRole = 2
)

func (r LocalCapabilityRequirementRole) String() string {
	switch r {
	case LocalCapabilityRequirementRoleMain:
		return "LOCAL_CAPABILITY_REQUIREMENT_ROLE_MAIN"
	case LocalCapabilityRequirementRoleCompanion:
		return "LOCAL_CAPABILITY_REQUIREMENT_ROLE_COMPANION"
	default:
		return "LOCAL_CAPABILITY_REQUIREMENT_ROLE_UNSPECIFIED"
	}
}

// LocalCapabilityRequirement is one internal Driver-projected asset slot
// requirement used across Drivers, LocalService, LocalExecution, and Agents.
type LocalCapabilityRequirement struct {
	RequirementId              string
	Role                       LocalCapabilityRequirementRole
	ResourceKind               string
	Policy                     LocalCapabilityRequirementPolicy
	PreferredVerifiedContentId string
	CompatibilityConstraints   *structpb.Struct
	OccurrenceOrdinal          uint32
	DisplayLabel               string
	Presence                   runtimev1.LocalCapabilityRequirementPresence
	ConditionalFeatures        []string
}

func (r *LocalCapabilityRequirement) GetRequirementId() string {
	if r == nil {
		return ""
	}
	return r.RequirementId
}

func (r *LocalCapabilityRequirement) GetRole() LocalCapabilityRequirementRole {
	if r == nil {
		return LocalCapabilityRequirementRoleUnspecified
	}
	return r.Role
}

func (r *LocalCapabilityRequirement) GetResourceKind() string {
	if r == nil {
		return ""
	}
	return r.ResourceKind
}

func (r *LocalCapabilityRequirement) GetPolicy() LocalCapabilityRequirementPolicy {
	if r == nil {
		return LocalCapabilityRequirementPolicyUnspecified
	}
	return r.Policy
}

func (r *LocalCapabilityRequirement) GetPreferredVerifiedContentId() string {
	if r == nil {
		return ""
	}
	return r.PreferredVerifiedContentId
}

func (r *LocalCapabilityRequirement) GetCompatibilityConstraints() *structpb.Struct {
	if r == nil {
		return nil
	}
	return r.CompatibilityConstraints
}

func (r *LocalCapabilityRequirement) GetOccurrenceOrdinal() uint32 {
	if r == nil {
		return 0
	}
	return r.OccurrenceOrdinal
}

func (r *LocalCapabilityRequirement) GetDisplayLabel() string {
	if r == nil {
		return ""
	}
	return r.DisplayLabel
}

func (r *LocalCapabilityRequirement) GetPresence() runtimev1.LocalCapabilityRequirementPresence {
	if r == nil {
		return runtimev1.LocalCapabilityRequirementPresence_LOCAL_CAPABILITY_REQUIREMENT_PRESENCE_UNSPECIFIED
	}
	return r.Presence
}

func (r *LocalCapabilityRequirement) GetConditionalFeatures() []string {
	if r == nil {
		return nil
	}
	return r.ConditionalFeatures
}

// Clone returns a deep copy of r.
func (r *LocalCapabilityRequirement) Clone() *LocalCapabilityRequirement {
	if r == nil {
		return nil
	}
	cloned := &LocalCapabilityRequirement{
		RequirementId:              r.RequirementId,
		Role:                       r.Role,
		ResourceKind:               r.ResourceKind,
		Policy:                     r.Policy,
		PreferredVerifiedContentId: r.PreferredVerifiedContentId,
		OccurrenceOrdinal:          r.OccurrenceOrdinal,
		DisplayLabel:               r.DisplayLabel,
		Presence:                   r.Presence,
		ConditionalFeatures:        append([]string(nil), r.ConditionalFeatures...),
	}
	if r.CompatibilityConstraints != nil {
		cloned.CompatibilityConstraints, _ = proto.Clone(r.CompatibilityConstraints).(*structpb.Struct)
	}
	return cloned
}

// Equal reports whether r and other have identical field values.
func (r *LocalCapabilityRequirement) Equal(other *LocalCapabilityRequirement) bool {
	if r == nil || other == nil {
		return r == other
	}
	return r.RequirementId == other.RequirementId &&
		r.Role == other.Role &&
		r.ResourceKind == other.ResourceKind &&
		r.Policy == other.Policy &&
		r.PreferredVerifiedContentId == other.PreferredVerifiedContentId &&
		r.OccurrenceOrdinal == other.OccurrenceOrdinal &&
		r.DisplayLabel == other.DisplayLabel &&
		r.Presence == other.Presence &&
		slices.Equal(r.ConditionalFeatures, other.ConditionalFeatures) &&
		proto.Equal(r.CompatibilityConstraints, other.CompatibilityConstraints)
}

// CloneLocalCapabilityRequirements deep-copies a slice of requirements.
func CloneLocalCapabilityRequirements(inputs []*LocalCapabilityRequirement) []*LocalCapabilityRequirement {
	if inputs == nil {
		return nil
	}
	out := make([]*LocalCapabilityRequirement, 0, len(inputs))
	for _, input := range inputs {
		if input == nil {
			continue
		}
		out = append(out, input.Clone())
	}
	return out
}

// ModelAssetExactBinding pairs one Driver requirement slot with a content-verified
// installed local ModelAsset. It is internal to Runtime.
type ModelAssetExactBinding struct {
	RequirementId     string
	ModelAssetId      string
	VerifiedContentId string
	EntrySha256       string
}

func (b *ModelAssetExactBinding) GetRequirementId() string {
	if b == nil {
		return ""
	}
	return b.RequirementId
}

func (b *ModelAssetExactBinding) GetModelAssetId() string {
	if b == nil {
		return ""
	}
	return b.ModelAssetId
}

func (b *ModelAssetExactBinding) GetVerifiedContentId() string {
	if b == nil {
		return ""
	}
	return b.VerifiedContentId
}

func (b *ModelAssetExactBinding) GetEntrySha256() string {
	if b == nil {
		return ""
	}
	return b.EntrySha256
}

// Clone returns a copy of b.
func (b *ModelAssetExactBinding) Clone() *ModelAssetExactBinding {
	if b == nil {
		return nil
	}
	cp := *b
	return &cp
}

// CloneModelAssetExactBindings deep-copies a slice of exact bindings.
func CloneModelAssetExactBindings(inputs []*ModelAssetExactBinding) []*ModelAssetExactBinding {
	if inputs == nil {
		return nil
	}
	out := make([]*ModelAssetExactBinding, 0, len(inputs))
	for _, input := range inputs {
		if input == nil {
			continue
		}
		out = append(out, input.Clone())
	}
	return out
}
