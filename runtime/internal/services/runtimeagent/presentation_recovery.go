package runtimeagent

import (
	"bytes"
	"encoding/json"
	"fmt"
	"unicode/utf8"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"google.golang.org/protobuf/encoding/protojson"
	"google.golang.org/protobuf/proto"
)

// A failed profile remains in the owner's row but is never exposed as an
// available work. Immutable strings survive copies made by ordinary updates.
type presentationRecovery struct {
	currentRaw, previousRaw string
	damageCurrent           bool
}

func (s *Service) isDisplayWorkDamaged(ref string) bool {
	s.mu.RLock()
	defer s.mu.RUnlock()
	e := s.agents[ref]
	return e != nil && e.presentation.damageCurrent
}

// Keep protojson strict for identity, reserved metadata and all non-display
// data. Strip only the two known profile members and only on a parsing or
// validation failure. A duplicate key must not be collapsed by a map decode.
func decodeStoredAgent(data []byte) (*agentEntry, error) {
	agent := &runtimev1.LocalAgentRecord{}
	if err := protojson.Unmarshal(data, agent); err == nil && validatePersistedAgentPresentationProfile(agent) == nil {
		return &agentEntry{Agent: agent}, nil
	}
	fields, err := uniqueJSONObject(data)
	if err != nil {
		return nil, err
	}
	current, previous := fields["presentationProfile"], fields["previousPresentationProfile"]
	delete(fields, "presentationProfile")
	delete(fields, "previousPresentationProfile")
	core, err := json.Marshal(fields)
	if err != nil {
		return nil, err
	}
	if err := protojson.Unmarshal(core, agent); err != nil {
		return nil, err
	}
	if agent.PresentationProfile != nil || agent.PreviousPresentationProfile != nil {
		return nil, invalidAgentPresentationProfile()
	}
	if err := validatePersistedAgentPresentationProfile(agent); err != nil {
		return nil, err
	}
	entry := &agentEntry{Agent: agent}
	if len(current) > 0 {
		p := &runtimev1.AgentPresentationProfile{}
		agent.PresentationProfile = p
		if protojson.Unmarshal(current, p) != nil || validatePersistedAgentPresentationProfile(agent) != nil {
			entry.presentation.currentRaw = string(current)
			entry.presentation.damageCurrent = true
			agent.PresentationProfile = independentSettings(current, agent.PresentationProfileRevision)
		}
	}
	if len(previous) > 0 {
		p := &runtimev1.AgentPresentationProfile{}
		agent.PreviousPresentationProfile = p
		if protojson.Unmarshal(previous, p) != nil || validatePersistedAgentPresentationProfile(agent) != nil {
			entry.presentation.previousRaw = string(previous)
			agent.PreviousPresentationProfile = nil
		}
	}
	if err := validatePersistedAgentPresentationProfile(agent); err != nil {
		return nil, err
	}
	return entry, nil
}

func uniqueJSONObject(data []byte) (map[string]json.RawMessage, error) {
	if !json.Valid(data) || !utf8.Valid(data) {
		return nil, fmt.Errorf("invalid persisted Agent JSON")
	}
	dec := json.NewDecoder(bytes.NewReader(data))
	if token, err := dec.Token(); err != nil || token != json.Delim('{') {
		return nil, fmt.Errorf("expected persisted JSON object")
	}
	fields := make(map[string]json.RawMessage)
	for dec.More() {
		token, err := dec.Token()
		if err != nil {
			return nil, err
		}
		key, ok := token.(string)
		if !ok || fields[key] != nil {
			return nil, fmt.Errorf("ambiguous persisted Agent field")
		}
		var raw json.RawMessage
		if err := dec.Decode(&raw); err != nil {
			return nil, err
		}
		fields[key] = raw
	}
	return fields, nil
}

func independentSettings(raw []byte, revision uint64) *runtimev1.AgentPresentationProfile {
	fields, err := uniqueJSONObject(raw)
	if err != nil || revision == 0 {
		return nil
	}
	safe := &runtimev1.AgentPresentationProfile{Revision: revision}
	var voice, background string
	if json.Unmarshal(fields["defaultVoiceReference"], &voice) == nil {
		if ref, err := normalizeDefaultVoiceReference(voice); err == nil && ref == voice {
			safe.DefaultVoiceReference = voice
		}
	}
	if json.Unmarshal(fields["backgroundAssetRef"], &background) == nil && validateAgentPresentationOpaqueRef(background) == nil {
		safe.BackgroundAssetRef = background
	}
	var auto bool
	if json.Unmarshal(fields["avatarAutoplay"], &auto) == nil {
		safe.AvatarAutoplay = auto
	}
	if !agentPresentationProfileHasFields(safe) {
		return nil
	}
	return safe
}

func marshalStoredAgent(entry *agentEntry) ([]byte, error) {
	recovery := entry.presentation
	if recovery.currentRaw == "" && recovery.previousRaw == "" {
		return protojson.Marshal(entry.Agent)
	}
	agent := proto.Clone(entry.Agent).(*runtimev1.LocalAgentRecord)
	if recovery.currentRaw != "" {
		agent.PresentationProfile = nil
	}
	if recovery.previousRaw != "" {
		agent.PreviousPresentationProfile = nil
	}
	body, err := protojson.Marshal(agent)
	if err != nil {
		return nil, err
	}
	// Owner records always contain the validated identity. Append raw members
	// without reparsing or normalizing the original damaged value.
	body = body[:len(body)-1]
	if recovery.currentRaw != "" {
		body = append(body, `,"presentationProfile":`...)
		body = append(body, recovery.currentRaw...)
	}
	if recovery.previousRaw != "" {
		body = append(body, `,"previousPresentationProfile":`...)
		body = append(body, recovery.previousRaw...)
	}
	return append(body, '}'), nil
}

// Independent settings can change while the damaged work is awaiting repair.
// Do not let a resource-pack commit or a voice change erase the bad fields.
func (r *presentationRecovery) afterCommit(m agentPresentationMutation, current, candidate *runtimev1.AgentPresentationProfile) error {
	explicitClear := r.damageCurrent && m.patch != nil && ((m.patch.AvatarAssetRef != nil && *m.patch.AvatarAssetRef == "") ||
		(m.patch.ContentFormat != nil && *m.patch.ContentFormat == runtimev1.AgentPresentationFormat_AGENT_PRESENTATION_FORMAT_UNSPECIFIED))
	replaced := m.clear || explicitClear || m.profile != nil || !sameWork(current, candidate) || m.importedAssets[bodyRole] != nil || m.importedAssets[motionRole] != nil
	if replaced {
		if m.clear || explicitClear || (r.damageCurrent && candidate.GetAvatarAssetRef() != "") || (current.GetAvatarAssetRef() != "" && !r.damageCurrent && !sameWork(current, candidate)) {
			r.previousRaw = ""
		}
		r.currentRaw = ""
		r.damageCurrent = false
		return nil
	}
	if r.currentRaw == "" || m.patch == nil {
		return nil
	}
	fields, err := uniqueJSONObject([]byte(r.currentRaw))
	if err != nil {
		// Damaged profile was non-object JSON (e.g. array/primitive). Wrap its raw payload
		// so independent settings remain editable while keeping damageCurrent quarantined.
		fields = map[string]json.RawMessage{"_damagedRaw": json.RawMessage(r.currentRaw)}
	}
	// Imported backgrounds receive their validated reference while resolving
	// the candidate. The original patch does not carry that reference.
	background := m.patch.BackgroundAssetRef
	if m.importedAssets[backgroundRole] != nil {
		background = proto.String(candidate.GetBackgroundAssetRef())
	}
	for name, value := range map[string]any{
		"defaultVoiceReference": m.patch.DefaultVoiceReference,
		"avatarAutoplay":        m.patch.AvatarAutoplay,
		"backgroundAssetRef":    background,
	} {
		encoded, err := json.Marshal(value)
		if err != nil {
			return err
		}
		if string(encoded) != "null" {
			fields[name] = encoded
		}
	}
	updated, err := json.Marshal(fields)
	if err != nil {
		return err
	}
	r.currentRaw = string(updated)
	return nil
}
