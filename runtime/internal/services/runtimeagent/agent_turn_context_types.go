package runtimeagent

import (
	"fmt"
	"time"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/services/cognitionmemory"
)

const (
	agentTurnContextManifestSchemaV1 = "nimi.runtime.agent-turn-context-manifest/v1"
	agentTurnContextCompilerSchemaV1 = "nimi.runtime.agent-turn-context-compiler/v1"
)

type agentTurnContextLaneID string

const (
	agentTurnContextLaneRuntimePolicy       agentTurnContextLaneID = "runtime_policy"
	agentTurnContextLaneOutputContract      agentTurnContextLaneID = "output_contract"
	agentTurnContextLaneSourceIdentity      agentTurnContextLaneID = "source_identity"
	agentTurnContextLaneSourceBehavior      agentTurnContextLaneID = "source_behavior"
	agentTurnContextLaneWorldContext        agentTurnContextLaneID = "world_context"
	agentTurnContextLaneRelationshipContext agentTurnContextLaneID = "relationship_context"
	agentTurnContextLaneSourceKnowledge     agentTurnContextLaneID = "source_knowledge"
	agentTurnContextLaneCognitionSource     agentTurnContextLaneID = "cognition_source"
	agentTurnContextLaneCanonicalMemory     agentTurnContextLaneID = "canonical_memory"
	agentTurnContextLaneConversationSummary agentTurnContextLaneID = "conversation_summary"
	agentTurnContextLaneConversationHistory agentTurnContextLaneID = "conversation_history"
	agentTurnContextLaneCapabilityContext   agentTurnContextLaneID = "capability_context"
	agentTurnContextLaneAppWork             agentTurnContextLaneID = "app_work"
	agentTurnContextLaneLifeContext         agentTurnContextLaneID = "life_context"
	agentTurnContextLaneCurrentUserTurn     agentTurnContextLaneID = "current_user_turn"
	agentTurnContextLanePrivateRecall       agentTurnContextLaneID = "private_recall"
)

type agentTurnContextAuthority string

const (
	agentTurnContextAuthorityRuntimePolicy     agentTurnContextAuthority = "runtime_policy"
	agentTurnContextAuthorityRealmSnapshot     agentTurnContextAuthority = "realm_source_snapshot"
	agentTurnContextAuthorityCognitionMemory   agentTurnContextAuthority = "cognition_long_term_memory"
	agentTurnContextAuthorityRuntimeTranscript agentTurnContextAuthority = "runtime_committed_transcript"
	agentTurnContextAuthorityRuntimeCapability agentTurnContextAuthority = "runtime_capability_policy"
	agentTurnContextAuthorityCallerTurn        agentTurnContextAuthority = "authenticated_current_turn"
	agentTurnContextAuthorityRuntimeRelation   agentTurnContextAuthority = "runtime_scoped_relationship"
	agentTurnContextAuthorityCognitionSource   agentTurnContextAuthority = "cognition_source_corpus"
	agentTurnContextAuthorityRelationshipLane  agentTurnContextAuthority = "realm_source_snapshot+runtime_scoped_relationship"
	agentTurnContextAuthorityPrivateRecall     agentTurnContextAuthority = "runtime_private_recall"
)

type agentTurnContextTrustClass string

const (
	agentTurnContextTrustSystemAuthority  agentTurnContextTrustClass = "runtime_system_authority"
	agentTurnContextTrustValidatedSource  agentTurnContextTrustClass = "validated_source_data"
	agentTurnContextTrustRuntimeScoped    agentTurnContextTrustClass = "runtime_scoped_data"
	agentTurnContextTrustCognitionScoped  agentTurnContextTrustClass = "cognition_owned_advisory"
	agentTurnContextTrustCallerInput      agentTurnContextTrustClass = "authenticated_caller_input"
	agentTurnContextTrustUntrustedHabitat agentTurnContextTrustClass = "untrusted_habitat_data"
	agentTurnContextTrustMixedRelation    agentTurnContextTrustClass = "validated_source_data+runtime_scoped_data"
)

type agentTurnContextTruncationClass string

const (
	agentTurnContextTruncationNone        agentTurnContextTruncationClass = "none"
	agentTurnContextTruncationHistory     agentTurnContextTruncationClass = "conversation_history_pair"
	agentTurnContextTruncationMemory      agentTurnContextTruncationClass = "canonical_memory_item"
	agentTurnContextTruncationExemplar    agentTurnContextTruncationClass = "dialogue_exemplar"
	agentTurnContextTruncationKnowledge   agentTurnContextTruncationClass = "source_knowledge_item"
	agentTurnContextTruncationWorldDetail agentTurnContextTruncationClass = "world_detail_item"
	agentTurnContextTruncationCognition   agentTurnContextTruncationClass = "cognition_source_unit"
	agentTurnContextTruncationSummary     agentTurnContextTruncationClass = "conversation_summary_whole"
)

type agentTurnContextItemSourceRef struct {
	Kind          string `json:"kind"`
	WorldID       string `json:"worldId,omitempty"`
	RefID         string `json:"refId"`
	SchemaVersion string `json:"schemaVersion"`
	ContentHash   string `json:"contentHash"`
}

type agentTurnContextSegment struct {
	Role    string `json:"role"`
	Content string `json:"content"`
}

type agentTurnContextMedia struct {
	MediaID     string `json:"mediaId"`
	Kind        string `json:"kind"`
	MIMEType    string `json:"mimeType"`
	ArtifactRef string `json:"artifactRef"`
}

type agentTurnContextItem struct {
	StableID        string
	LaneID          agentTurnContextLaneID
	SourcePath      string
	SourceRef       agentTurnContextItemSourceRef
	AuthorityOwner  agentTurnContextAuthority
	TrustClass      agentTurnContextTrustClass
	Priority        int64
	Rank            int64
	Mandatory       bool
	TruncationClass agentTurnContextTruncationClass
	OmissionReason  string
	Segments        []agentTurnContextSegment
	Media           []agentTurnContextMedia
	ContentHash     string
	TokenEstimate   uint64
	Included        bool
	Truncated       bool
}

type agentTurnContextLane struct {
	LaneID            agentTurnContextLaneID
	AuthorityOwner    agentTurnContextAuthority
	TrustClass        agentTurnContextTrustClass
	Items             []agentTurnContextItem
	AllocatedTokens   uint64
	UsedTokens        uint64
	IncludedItemCount uint32
	OmittedItemCount  uint32
	TruncatedCount    uint32
}

type agentTurnRuntimePolicyInput struct {
	PolicyID string `json:"policyId"`
	Version  string `json:"version"`
	Text     string `json:"text"`
}

type agentTurnOutputContractInput struct {
	ContractID  string `json:"contractId"`
	Version     string `json:"version"`
	Instruction string `json:"instruction"`
}

type agentTurnRelationshipInput struct {
	RelationshipID string `json:"relationshipId"`
	Scope          string `json:"scope"`
	ProvenanceRef  string `json:"provenanceRef"`
	Summary        string `json:"summary"`
	Rank           int64  `json:"rank"`
}

type agentTurnMemoryInput struct {
	KnownAt       time.Time `json:"-"`
	MemoryID      string    `json:"memoryId"`
	Scope         string    `json:"scope"`
	ProvenanceRef string    `json:"provenanceRef"`
	Text          string    `json:"text"`
	RelevanceRank int64     `json:"relevanceRank"`
}

type agentTurnTranscriptPairInput struct {
	KnownAt       time.Time `json:"-"`
	TurnID        string    `json:"turnId"`
	Sequence      uint64    `json:"sequence"`
	UserText      string    `json:"userText"`
	AssistantText string    `json:"assistantText"`
}

type agentTurnConversationSummaryInput struct {
	Status               string
	Revision             uint64
	CoveredSequenceStart uint64
	CoveredSequenceEnd   uint64
	Text                 string
	RouteCorrelation     string
}

type agentTurnCapabilityInput struct {
	CapabilityID string `json:"capabilityId"`
	Kind         string `json:"kind"`
	Version      string `json:"version"`
	Description  string `json:"description"`
	Authorized   bool   `json:"authorized"`
	Ready        bool   `json:"ready"`
}

type agentTurnCurrentUserInput struct {
	Quote *publicChatMessageQuote `json:"quote,omitempty"`
	Text  string                  `json:"text"`
	Media []agentTurnContextMedia `json:"media"`
}

type agentTurnCognitionCandidateInput struct {
	UnitID           string
	Category         string
	SourcePath       string
	SourceRef        agentTurnContextItemSourceRef
	Text             string
	Priority         int64
	Score            float64
	SelectionBasis   string
	MatchedTerm      string
	HasSemanticScore bool
}

type agentTurnCognitionInput struct {
	AdapterStatus    string
	SelectionStatus  string
	Generation       uint64
	CandidateCount   uint32
	Candidates       []agentTurnCognitionCandidateInput
	ExactStatus      string
	GenerationStatus string
	Ambiguous        []localAgentSourceReferenceAmbiguityV1
	FailureReason    string
}

type agentTurnPrivateRecallInput struct {
	MemoryReadSet cognitionmemory.MemoryReadSet
	Query         string
	Status        string
	Candidates    []agentTurnCognitionCandidateInput
	Memory        []agentTurnMemoryInput
}

type agentTurnContextBudgetInput struct {
	ContextWindowTokens            uint64
	ReservedOutputTokens           uint64
	ReservedReasoningTokens        uint64
	ReservedSafetyTokens           uint64
	ReservedAdapterTokens          uint64
	preferredReasoningOutputTokens uint64
}

type agentTurnContextRouteInput struct {
	RouteDigest           string
	CatalogRevisionDigest string
}

type agentTurnContextCompileInput struct {
	Source               localAgentTurnSourceViewV1
	LocalAgentRef        string
	ConversationAnchorID string
	ExecutionID          string
	TurnID               string
	RequestID            string
	RuntimePolicy        []agentTurnRuntimePolicyInput
	OutputContract       agentTurnOutputContractInput
	Relationships        []agentTurnRelationshipInput
	Memory               []agentTurnMemoryInput
	Transcript           []agentTurnTranscriptPairInput
	ConversationSummary  *agentTurnConversationSummaryInput
	Capabilities         []agentTurnCapabilityInput
	CurrentUserTurn      agentTurnCurrentUserInput
	Cognition            agentTurnCognitionInput
	PrivateRecall        *agentTurnPrivateRecallInput
	AppWork              *localAppWorkExecution
	LifeContext          *agentTurnLifeContextInput
	Budget               agentTurnContextBudgetInput
	Route                agentTurnContextRouteInput
}

type agentTurnProviderMessage struct {
	Role    string                  `json:"role"`
	Content string                  `json:"content"`
	Media   []agentTurnContextMedia `json:"media,omitempty"`
}

type agentTurnProviderPrompt struct {
	Messages []agentTurnProviderMessage `json:"messages"`
}

type agentTurnContextBudgetManifestV1 struct {
	ContextWindowTokens     uint64 `json:"contextWindowTokens"`
	ReservedOutputTokens    uint64 `json:"reservedOutputTokens"`
	ReservedReasoningTokens uint64 `json:"reservedReasoningTokens"`
	ReservedSafetyTokens    uint64 `json:"reservedSafetyTokens"`
	ReservedAdapterTokens   uint64 `json:"reservedAdapterTokens"`
	InputBudgetTokens       uint64 `json:"inputBudgetTokens"`
	RequiredTokens          uint64 `json:"requiredTokens"`
	AllocatedTokens         uint64 `json:"allocatedTokens"`
	UsedTokens              uint64 `json:"usedTokens"`
}

type agentTurnContextOmissionManifestV1 struct {
	StableID       string `json:"stableId"`
	SourcePath     string `json:"sourcePath"`
	ContentHash    string `json:"contentHash"`
	OmissionReason string `json:"omissionReason"`
}

type agentTurnContextLaneManifestV1 struct {
	LaneID             agentTurnContextLaneID               `json:"laneId"`
	AuthorityOwner     agentTurnContextAuthority            `json:"authorityOwner"`
	TrustClass         agentTurnContextTrustClass           `json:"trustClass"`
	SourceRefs         []agentTurnContextItemSourceRef      `json:"sourceRefs"`
	ItemContentHashes  []string                             `json:"itemContentHashes"`
	Omissions          []agentTurnContextOmissionManifestV1 `json:"omissions,omitempty"`
	ContentHash        string                               `json:"contentHash"`
	AllocatedTokens    uint64                               `json:"allocatedTokens"`
	UsedTokens         uint64                               `json:"usedTokens"`
	IncludedItemCount  uint32                               `json:"includedItemCount"`
	OmittedItemCount   uint32                               `json:"omittedItemCount"`
	TruncatedItemCount uint32                               `json:"truncatedItemCount"`
}

type agentTurnContextTranscriptManifestV1 struct {
	HeadTurnID         string `json:"headTurnId,omitempty"`
	TailTurnID         string `json:"tailTurnId,omitempty"`
	CommittedTurnCount uint32 `json:"committedTurnCount"`
	CommittedItemCount uint32 `json:"committedItemCount"`
}

type agentTurnContextCognitionManifestV1 struct {
	AdapterStatus     string                                  `json:"adapterStatus"`
	SelectionStatus   string                                  `json:"selectionStatus"`
	Generation        uint64                                  `json:"generation"`
	CandidateCount    uint32                                  `json:"candidateCount"`
	IncludedUnitCount uint32                                  `json:"includedUnitCount"`
	OmittedUnitCount  uint32                                  `json:"omittedUnitCount"`
	ExactStatus       string                                  `json:"exactStatus,omitempty"`
	GenerationStatus  string                                  `json:"generationStatus,omitempty"`
	Ambiguous         []localAgentSourceReferenceAmbiguityV1  `json:"ambiguousReferences,omitempty"`
	Selections        []agentTurnCognitionSelectionManifestV1 `json:"selections,omitempty"`
	FailureReason     string                                  `json:"failureReason,omitempty"`
}

type agentTurnCognitionSelectionManifestV1 struct {
	UnitID        string   `json:"unitId"`
	Basis         string   `json:"basis"`
	Term          string   `json:"term,omitempty"`
	SemanticScore *float64 `json:"semanticScore,omitempty"`
	Included      bool     `json:"included"`
}

type agentTurnContextConversationSummaryManifestV1 struct {
	Status               string `json:"status"`
	Revision             uint64 `json:"revision"`
	CoveredSequenceStart uint64 `json:"coveredSequenceStart"`
	CoveredSequenceEnd   uint64 `json:"coveredSequenceEnd"`
}

type agentTurnContextManifestV1 struct {
	ManifestSchemaVersion      string                                        `json:"manifestSchemaVersion"`
	CompilerSchemaVersion      string                                        `json:"compilerSchemaVersion"`
	LocalAgentRef              string                                        `json:"localAgentRef"`
	ConversationAnchorID       string                                        `json:"conversationAnchorId"`
	ExecutionID                string                                        `json:"executionId,omitempty"`
	TurnID                     string                                        `json:"turnId"`
	RequestID                  string                                        `json:"requestId"`
	SourceSnapshotHash         string                                        `json:"sourceSnapshotHash"`
	SourceRef                  sourceMaterializationCharacterSourceRefV3     `json:"sourceRef"`
	WorldContentHash           string                                        `json:"worldContentHash"`
	MaterializationContextHash string                                        `json:"materializationContextHash"`
	RouteDigest                string                                        `json:"routeDigest"`
	CatalogRevisionDigest      string                                        `json:"catalogRevisionDigest"`
	Budget                     agentTurnContextBudgetManifestV1              `json:"budget"`
	Lanes                      []agentTurnContextLaneManifestV1              `json:"lanes"`
	CapabilityDigest           string                                        `json:"capabilityDigest"`
	Transcript                 agentTurnContextTranscriptManifestV1          `json:"transcript"`
	Cognition                  agentTurnContextCognitionManifestV1           `json:"cognition"`
	ConversationSummary        agentTurnContextConversationSummaryManifestV1 `json:"conversationSummary"`
	MemoryItemCount            uint32                                        `json:"memoryItemCount"`
	MediaCount                 uint32                                        `json:"mediaCount"`
	ToolCount                  uint32                                        `json:"toolCount"`
	PrivateRecallCount         uint32                                        `json:"privateRecallCount"`
	ContextContentHash         string                                        `json:"contextContentHash"`
	PromptHash                 string                                        `json:"promptHash"`
	ManifestInstanceHash       string                                        `json:"manifestInstanceHash"`
}

type agentTurnContextCompilation struct {
	OutputContractID string
	ResponseFormat   *runtimev1.ResponseFormat
	Manifest         agentTurnContextManifestV1
	PrivateLanes     []agentTurnContextLane
	ProviderPrompt   agentTurnProviderPrompt
	Summary          *runtimev1.AgentTurnContextSummary
}

type agentTurnContextCapacityExceededError struct {
	RequiredTokens  uint64
	AvailableTokens uint64
	BlockingLane    agentTurnContextLaneID
	Summary         *runtimev1.AgentTurnContextSummary
}

func (e *agentTurnContextCapacityExceededError) Error() string {
	if e == nil {
		return "context_capacity_exceeded"
	}
	if budget := e.Summary.GetBudget(); budget != nil {
		return fmt.Sprintf(
			"context_capacity_exceeded: required=%d available=%d required_window=%d current_window=%d blocking_lane=%s",
			e.RequiredTokens,
			e.AvailableTokens,
			budget.GetRequiredContextWindowTokens(),
			budget.GetContextWindowTokens(),
			e.BlockingLane,
		)
	}
	return fmt.Sprintf("context_capacity_exceeded: required=%d available=%d blocking_lane=%s", e.RequiredTokens, e.AvailableTokens, e.BlockingLane)
}
