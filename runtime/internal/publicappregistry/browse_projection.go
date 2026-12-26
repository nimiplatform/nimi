package publicappregistry

import (
	"encoding/json"

	"github.com/nimiplatform/nimi/runtime/internal/appidentity"
	"github.com/nimiplatform/nimi/runtime/internal/jsonstrict"
)

// BrowseProjection contains display-only facts. It can never issue a selector.
type BrowseProjection struct {
	SchemaVersion int            `json:"schema_version"`
	Targets       []BrowseTarget `json:"targets"`
}
type BrowseTarget struct {
	ObservedRegistryRevision string           `json:"observed_registry_revision"`
	DescriptorID             string           `json:"descriptor_id"`
	AppID                    string           `json:"app_id"`
	Version                  string           `json:"version"`
	Origin                   string           `json:"origin"`
	Upstream                 *ProductUpstream `json:"upstream,omitempty"`
	KillSwitch               KillSwitch       `json:"kill_switch"`
	TargetID                 string           `json:"target_id"`
	OS                       string           `json:"os"`
	Arch                     string           `json:"arch"`
}

func Summary(t ResolvedApprovedTarget) BrowseTarget {
	return BrowseTarget{ObservedRegistryRevision: t.RegistryRevision, DescriptorID: t.DescriptorID,
		AppID: t.AppID, Version: t.Version, Origin: t.Origin, Upstream: cloneProductUpstream(t.Upstream),
		KillSwitch: cloneKillSwitch(t.KillSwitch), TargetID: t.Target.TargetID, OS: t.Target.OS, Arch: t.Target.Arch}
}
func EncodeBrowseProjection(targets []BrowseTarget, os, arch string) ([]byte, string, error) {
	if targets == nil {
		targets = []BrowseTarget{}
	}
	b := BrowseProjection{SchemaVersion: 2, Targets: targets}
	var revision string
	for _, item := range targets {
		if !item.valid(os, arch) || revision != "" && revision != item.ObservedRegistryRevision {
			return nil, "", ErrInvalidRegistrySnapshot
		}
		revision = item.ObservedRegistryRevision
	}
	data, err := json.Marshal(b)
	return data, revision, err
}
func DecodeBrowseProjection(raw []byte, os, arch string) (BrowseProjection, error) {
	var b BrowseProjection
	if jsonstrict.Decode(raw, &b) != nil || b.SchemaVersion != 2 || b.Targets == nil {
		return BrowseProjection{}, ErrInvalidRegistrySnapshot
	}
	seen := make(map[string]bool, len(b.Targets))
	for _, item := range b.Targets {
		if seen[item.AppID] || !item.valid(os, arch) || item.ObservedRegistryRevision != b.Targets[0].ObservedRegistryRevision {
			return BrowseProjection{}, ErrInvalidRegistrySnapshot
		}
		seen[item.AppID] = true
	}
	return b, nil
}
func (t BrowseTarget) valid(os, arch string) bool {
	if !appidentity.Valid(t.AppID) || !commitSHAPattern.MatchString(t.ObservedRegistryRevision) ||
		!targetIDPattern.MatchString(t.TargetID) || validateProductOriginAndUpstream(t.Origin, t.Upstream) != nil {
		return false
	}
	if t.KillSwitch.Active != (t.KillSwitch.Reason != nil) {
		return false
	}
	if t.Version == "" && t.KillSwitch.Active {
		return t.DescriptorID == ""
	}
	return t.DescriptorID == t.AppID+"@"+t.Version && validDescriptorID(t.DescriptorID) &&
		(t.OS == os && t.Arch == arch || t.TargetID == ManagedWebTargetID && t.OS == "any" && t.Arch == "any")
}
