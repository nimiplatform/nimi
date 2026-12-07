package capabilitydriver

import (
	"bytes"
	_ "embed"
	"fmt"
	"sort"
	"strings"
	"sync"

	"gopkg.in/yaml.v3"
)

//go:embed descriptors/llama_verified_cohorts.yaml
var embeddedLlamaVerifiedCohortsYAML []byte

const (
	llamaCohortScopeStandard = "standard"
	llamaCohortScopeUnified  = "unified"

	llamaToolUseProfileFull               = "full"
	llamaToolUseProfileSingleCallAutoSync = "single_call_auto_sync"
)

// LlamaTokenizerProtocolSpec declares the exact BOS/EOS and control/user-defined
// special tokens required for one audited llama.cpp chat/PEG parser protocol.
type LlamaTokenizerProtocolSpec struct {
	ID               string   `yaml:"id"`
	RequiredBOS      string   `yaml:"required_bos,omitempty"`
	RequiredEOS      string   `yaml:"required_eos,omitempty"`
	RequiredSpecials []string `yaml:"required_specials"`
}

// Clone returns a deep copy of s.
func (s LlamaTokenizerProtocolSpec) Clone() LlamaTokenizerProtocolSpec {
	s.RequiredSpecials = append([]string(nil), s.RequiredSpecials...)
	return s
}

// LlamaVerifiedCohort describes one audited llama.cpp chat-template cohort
// loaded from descriptors/llama_verified_cohorts.yaml. Matching derives
// VerificationStateVerified vs VerificationStateUnverified (D-14) and NEVER
// acts as an execution admission wall for unknown non-empty templates.
type LlamaVerifiedCohort struct {
	ID                           string   `yaml:"id"`
	Scope                        string   `yaml:"scope"`
	TemplateIdentity             string   `yaml:"template_identity"`
	Architectures                []string `yaml:"architectures"`
	TokenizerProtocol            string   `yaml:"tokenizer_protocol"`
	ToolUseProfile               string   `yaml:"tool_use_profile,omitempty"`
	SupportsToolUse              bool     `yaml:"supports_tool_use"`
	SupportsReasoning            bool     `yaml:"supports_reasoning"`
	ReasoningEfforts             []string `yaml:"reasoning_efforts,omitempty"`
	SupportsStructuredOutput     bool     `yaml:"supports_structured_output"`
	SupportsStreaming            bool     `yaml:"supports_streaming"`
	SupportsOrderedSystemMessage bool     `yaml:"supports_ordered_system_messages,omitempty"`
}

// Clone returns a deep copy of c.
func (c LlamaVerifiedCohort) Clone() LlamaVerifiedCohort {
	c.Architectures = append([]string(nil), c.Architectures...)
	c.ReasoningEfforts = append([]string(nil), c.ReasoningEfforts...)
	return c
}

type llamaVerifiedCohortsDocument struct {
	SchemaVersion      int                          `yaml:"schema_version"`
	TokenizerProtocols []LlamaTokenizerProtocolSpec `yaml:"tokenizer_protocols"`
	Cohorts            []LlamaVerifiedCohort        `yaml:"cohorts"`
}

type llamaVerifiedCohortsTable struct {
	protocolsByID map[string]LlamaTokenizerProtocolSpec
	cohorts       []LlamaVerifiedCohort
	cohortsByID   map[string]LlamaVerifiedCohort
}

var (
	llamaVerifiedCohortsOnce   sync.Once
	llamaVerifiedCohortsCached llamaVerifiedCohortsTable
	llamaVerifiedCohortsErr    error
)

func loadLlamaVerifiedCohortsTable() llamaVerifiedCohortsTable {
	llamaVerifiedCohortsOnce.Do(func() {
		llamaVerifiedCohortsCached, llamaVerifiedCohortsErr = parseLlamaVerifiedCohortsYAML(embeddedLlamaVerifiedCohortsYAML)
	})
	if llamaVerifiedCohortsErr != nil {
		panic(fmt.Sprintf("load embedded descriptors/llama_verified_cohorts.yaml: %v", llamaVerifiedCohortsErr))
	}
	return llamaVerifiedCohortsCached
}

func parseLlamaVerifiedCohortsYAML(raw []byte) (llamaVerifiedCohortsTable, error) {
	if len(bytes.TrimSpace(raw)) == 0 {
		return llamaVerifiedCohortsTable{}, fmt.Errorf("llama verified cohorts YAML is empty")
	}
	var doc llamaVerifiedCohortsDocument
	decoder := yaml.NewDecoder(bytes.NewReader(raw))
	decoder.KnownFields(true)
	if err := decoder.Decode(&doc); err != nil {
		return llamaVerifiedCohortsTable{}, fmt.Errorf("decode llama verified cohorts YAML: %w", err)
	}
	if doc.SchemaVersion != 1 {
		return llamaVerifiedCohortsTable{}, fmt.Errorf("unsupported llama verified cohorts schema_version %d", doc.SchemaVersion)
	}
	if len(doc.TokenizerProtocols) == 0 {
		return llamaVerifiedCohortsTable{}, fmt.Errorf("llama verified cohorts requires at least one tokenizer protocol")
	}
	protocolsByID := make(map[string]LlamaTokenizerProtocolSpec, len(doc.TokenizerProtocols))
	for _, rawProtocol := range doc.TokenizerProtocols {
		protocol := LlamaTokenizerProtocolSpec{
			ID:               strings.TrimSpace(rawProtocol.ID),
			RequiredBOS:      rawProtocol.RequiredBOS,
			RequiredEOS:      rawProtocol.RequiredEOS,
			RequiredSpecials: append([]string(nil), rawProtocol.RequiredSpecials...),
		}
		if protocol.ID == "" {
			return llamaVerifiedCohortsTable{}, fmt.Errorf("tokenizer protocol id is required")
		}
		if _, dup := protocolsByID[protocol.ID]; dup {
			return llamaVerifiedCohortsTable{}, fmt.Errorf("duplicate tokenizer protocol %q", protocol.ID)
		}
		if len(protocol.RequiredSpecials) == 0 {
			return llamaVerifiedCohortsTable{}, fmt.Errorf("tokenizer protocol %q requires special tokens", protocol.ID)
		}
		sort.Strings(protocol.RequiredSpecials)
		protocolsByID[protocol.ID] = protocol
	}
	if len(doc.Cohorts) == 0 {
		return llamaVerifiedCohortsTable{}, fmt.Errorf("llama verified cohorts requires at least one cohort")
	}
	cohorts := make([]LlamaVerifiedCohort, 0, len(doc.Cohorts))
	cohortsByID := make(map[string]LlamaVerifiedCohort, len(doc.Cohorts))
	seenIdentities := make(map[string]struct{}, len(doc.Cohorts))
	for _, rawCohort := range doc.Cohorts {
		cohort := rawCohort.Clone()
		cohort.ID = strings.TrimSpace(cohort.ID)
		cohort.Scope = strings.TrimSpace(cohort.Scope)
		cohort.TemplateIdentity = strings.TrimSpace(cohort.TemplateIdentity)
		cohort.TokenizerProtocol = strings.TrimSpace(cohort.TokenizerProtocol)
		cohort.ToolUseProfile = strings.TrimSpace(cohort.ToolUseProfile)
		if cohort.ToolUseProfile == "" {
			cohort.ToolUseProfile = llamaToolUseProfileFull
		}
		if cohort.ID == "" {
			return llamaVerifiedCohortsTable{}, fmt.Errorf("cohort id is required")
		}
		if _, dup := cohortsByID[cohort.ID]; dup {
			return llamaVerifiedCohortsTable{}, fmt.Errorf("duplicate cohort id %q", cohort.ID)
		}
		if cohort.Scope != llamaCohortScopeStandard && cohort.Scope != llamaCohortScopeUnified {
			return llamaVerifiedCohortsTable{}, fmt.Errorf("cohort %q has invalid scope %q", cohort.ID, cohort.Scope)
		}
		if !canonicalSHA256Identity(cohort.TemplateIdentity) {
			return llamaVerifiedCohortsTable{}, fmt.Errorf("cohort %q has non-canonical template_identity %q", cohort.ID, cohort.TemplateIdentity)
		}
		if _, dup := seenIdentities[cohort.TemplateIdentity]; dup {
			return llamaVerifiedCohortsTable{}, fmt.Errorf("duplicate cohort template_identity %q", cohort.TemplateIdentity)
		}
		seenIdentities[cohort.TemplateIdentity] = struct{}{}
		if len(cohort.Architectures) == 0 {
			return llamaVerifiedCohortsTable{}, fmt.Errorf("cohort %q requires at least one architecture", cohort.ID)
		}
		for i, arch := range cohort.Architectures {
			arch = strings.TrimSpace(arch)
			if arch == "" {
				return llamaVerifiedCohortsTable{}, fmt.Errorf("cohort %q contains empty architecture", cohort.ID)
			}
			cohort.Architectures[i] = arch
		}
		if cohort.TokenizerProtocol == "" {
			return llamaVerifiedCohortsTable{}, fmt.Errorf("cohort %q requires tokenizer_protocol", cohort.ID)
		}
		if _, ok := protocolsByID[cohort.TokenizerProtocol]; !ok {
			return llamaVerifiedCohortsTable{}, fmt.Errorf("cohort %q references unknown tokenizer_protocol %q", cohort.ID, cohort.TokenizerProtocol)
		}
		if cohort.ToolUseProfile != llamaToolUseProfileFull && cohort.ToolUseProfile != llamaToolUseProfileSingleCallAutoSync {
			return llamaVerifiedCohortsTable{}, fmt.Errorf("cohort %q has invalid tool_use_profile %q", cohort.ID, cohort.ToolUseProfile)
		}
		for i, effort := range cohort.ReasoningEfforts {
			effort = strings.ToLower(strings.TrimSpace(effort))
			if !isCanonicalLlamaReasoningEffort(effort) {
				return llamaVerifiedCohortsTable{}, fmt.Errorf("cohort %q has invalid reasoning effort %q", cohort.ID, effort)
			}
			cohort.ReasoningEfforts[i] = effort
		}
		cohorts = append(cohorts, cohort)
		cohortsByID[cohort.ID] = cohort
	}
	return llamaVerifiedCohortsTable{
		protocolsByID: protocolsByID,
		cohorts:       cohorts,
		cohortsByID:   cohortsByID,
	}, nil
}

func isCanonicalLlamaReasoningEffort(effort string) bool {
	switch effort {
	case "minimal", "low", "medium", "high", "xhigh", "maximum":
		return true
	default:
		return false
	}
}

func mustLlamaVerifiedCohortIdentity(id string) string {
	table := loadLlamaVerifiedCohortsTable()
	cohort, ok := table.cohortsByID[strings.TrimSpace(id)]
	if !ok {
		panic(fmt.Sprintf("embedded llama verified cohort %q not found", id))
	}
	return cohort.TemplateIdentity
}

// LlamaVerifiedCohortIdentity returns the template identity digest for a named
// audited cohort in descriptors/llama_verified_cohorts.yaml, or "" if unknown.
func LlamaVerifiedCohortIdentity(id string) string {
	table := loadLlamaVerifiedCohortsTable()
	cohort, ok := table.cohortsByID[strings.TrimSpace(id)]
	if !ok {
		return ""
	}
	return cohort.TemplateIdentity
}

// LlamaVerifiedCohorts returns a deep copy of all audited cohorts embedded in
// descriptors/llama_verified_cohorts.yaml.
func LlamaVerifiedCohorts() []LlamaVerifiedCohort {
	table := loadLlamaVerifiedCohortsTable()
	out := make([]LlamaVerifiedCohort, len(table.cohorts))
	for i, cohort := range table.cohorts {
		out[i] = cohort.Clone()
	}
	return out
}

// LookupLlamaVerifiedCohort matches (templateID, architecture, tokenizer)
// against all audited cohorts in descriptors/llama_verified_cohorts.yaml.
func LookupLlamaVerifiedCohort(templateID, architecture string, tokenizer LlamaTokenizerFacts) (LlamaVerifiedCohort, bool) {
	return LookupLlamaVerifiedCohortForScope("", templateID, architecture, tokenizer)
}

// LookupLlamaVerifiedCohortForScope matches (templateID, architecture, tokenizer)
// against audited cohorts in descriptors/llama_verified_cohorts.yaml, optionally
// filtered by scope ("standard" or "unified"). Empty scope searches all cohorts.
func LookupLlamaVerifiedCohortForScope(scope, templateID, architecture string, tokenizer LlamaTokenizerFacts) (LlamaVerifiedCohort, bool) {
	scope = strings.TrimSpace(scope)
	templateID = strings.TrimSpace(templateID)
	architecture = strings.TrimSpace(architecture)
	if templateID == "" || architecture == "" {
		return LlamaVerifiedCohort{}, false
	}
	table := loadLlamaVerifiedCohortsTable()
	for _, cohort := range table.cohorts {
		if scope != "" && cohort.Scope != scope {
			continue
		}
		if llamaVerifiedCohortMatches(cohort, templateID, architecture, tokenizer) {
			return cohort.Clone(), true
		}
	}
	return LlamaVerifiedCohort{}, false
}

func llamaVerifiedCohortMatches(cohort LlamaVerifiedCohort, templateID, architecture string, tokenizer LlamaTokenizerFacts) bool {
	if cohort.TemplateIdentity == "" || templateID != cohort.TemplateIdentity {
		return false
	}
	if len(cohort.Architectures) > 0 && !contains(cohort.Architectures, architecture) {
		return false
	}
	if cohort.TokenizerProtocol != "" && !LlamaTokenizerProtocolSatisfied(tokenizer, cohort.TokenizerProtocol) {
		return false
	}
	return true
}

// LlamaTemplateVerificationState derives the 2-state VerificationState (D-14)
// strictly from descriptors/llama_verified_cohorts.yaml. Unknown non-empty
// templates yield VerificationStateUnverified and remain fully executable
// through llama-server --jinja.
func LlamaTemplateVerificationState(templateID, architecture string, tokenizer LlamaTokenizerFacts) VerificationState {
	if _, matched := LookupLlamaVerifiedCohort(templateID, architecture, tokenizer); matched {
		return VerificationStateVerified
	}
	return VerificationStateUnverified
}
