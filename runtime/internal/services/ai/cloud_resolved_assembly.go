// @nimi-authority: rule.nimi.runtime.ai-provider.r006

package ai

import (
	"bytes"
	"encoding/json"
	"fmt"
	"strconv"
	"strings"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/aicapabilities"
	catalog "github.com/nimiplatform/nimi/runtime/internal/aicatalog"
	"github.com/nimiplatform/nimi/runtime/internal/capabilitydriver"
	"github.com/nimiplatform/nimi/runtime/internal/mediacustody"
	"github.com/nimiplatform/nimi/runtime/internal/nimillm"
	"github.com/nimiplatform/nimi/runtime/internal/services/connector"
	"google.golang.org/protobuf/encoding/protojson"
	"google.golang.org/protobuf/proto"
	"google.golang.org/protobuf/types/known/structpb"
)

const cloudResolvedAssemblyVersion = 4

const (
	cloudSlotRetrievalImage        = "retrieval_image"
	cloudSlotImageReference        = "image_reference"
	cloudSlotOrderedImageReference = "ordered_image_reference"
	cloudSlotImageMask             = "image_mask"
	cloudSlotImageMarkup           = "image_markup"
	cloudSlotVideoMediaReference   = "video_media_reference"
	cloudSlotMusicReference        = "music_reference"
	cloudSlotMusicVideoReference   = "music_video_reference"
	cloudSlotSpeechAudio           = "speech_audio"
	cloudSlotVoiceReferenceAudio   = "voice_reference_audio"
)

const (
	cloudMediaStreamNone      = ""
	cloudMediaStreamNative    = "native"
	cloudMediaStreamSimulated = "simulated"
)

const (
	cloudResolvedRequestText          = "text.generate"
	cloudResolvedRequestEmbed         = "text.embed"
	cloudSlotDecisionSource           = "decision-source"
	cloudResolvedRequestDecide        = "text.decide"
	cloudResolvedRequestRerank        = "text.rerank"
	cloudResolvedRequestMedia         = "media"
	cloudResolvedRequestVoiceWorkflow = "voice.create"
)

// cloudResolvedAssembly is the secret-free, zero-raw-media-bytes durable Cloud
// counterpart of the Local ResolvedAssembly. Frozen media inputs are staged in
// JobBodyStore and referenced via Inputs ([]mediacustody.CapturedInput);
// credential material stays in the request-scoped Remote ExecutionHost opening
// point.
type cloudResolvedAssembly struct {
	VerificationState      runtimev1.VerificationState  `json:"verification_state,omitempty"`
	ContextWindowTokens    uint64                       `json:"context_window_tokens,omitempty"`
	TargetSynthesisModelID string                       `json:"target_synthesis_model_id,omitempty"`
	Inputs                 []mediacustody.CapturedInput `json:"inputs,omitempty"`
	EmbeddingDimension     int                          `json:"embedding_dimension,omitempty"`
	EmbeddingProtocol      string                       `json:"embedding_protocol,omitempty"`
	AIConfigRevision       uint64                       `json:"ai_config_revision,omitempty"`
	Version                int                          `json:"version"`
	RequestKind            string                       `json:"request_kind"`
	CapabilityContract     string                       `json:"capability_contract"`
	Implementation         json.RawMessage              `json:"implementation"`
	CloudTarget            json.RawMessage              `json:"cloud_target"`
	Connector              connector.ConnectorRecord    `json:"connector"`
	CredentialCustodyRef   string                       `json:"credential_custody_ref"`
	Defaults               json.RawMessage              `json:"defaults,omitempty"`
	Request                json.RawMessage              `json:"request"`
	ExecutionMode          runtimev1.ExecutionMode      `json:"execution_mode"`
	MediaStreamMode        string                       `json:"media_stream_mode,omitempty"`
	TraceID                string                       `json:"trace_id"`
	AppID                  string                       `json:"app_id"`
	AccountID              string                       `json:"account_id"`
	Quirks                 *nimillm.DialectQuirks       `json:"quirks,omitempty"`
	VoiceWorkflow          *cloudVoiceWorkflowCapture   `json:"voice_workflow,omitempty"`
}

type cloudVoiceWorkflowCapture struct {
	Provider                       string          `json:"provider"`
	ModelID                        string          `json:"model_id"`
	APIModelID                     string          `json:"api_model_id"`
	WorkflowType                   string          `json:"workflow_type"`
	WorkflowModelID                string          `json:"workflow_model_id"`
	WorkflowFamily                 string          `json:"workflow_family,omitempty"`
	OutputPersistence              string          `json:"output_persistence"`
	HandlePolicyID                 string          `json:"handle_policy_id,omitempty"`
	HandlePolicyPersistence        string          `json:"handle_policy_persistence,omitempty"`
	HandlePolicyScope              string          `json:"handle_policy_scope,omitempty"`
	HandlePolicyDefaultTTL         string          `json:"handle_policy_default_ttl,omitempty"`
	HandlePolicyDeleteSemantics    string          `json:"handle_policy_delete_semantics,omitempty"`
	RuntimeReconciliationRequired  bool            `json:"runtime_reconciliation_required,omitempty"`
	RequiresTargetSynthesisBinding bool            `json:"requires_target_synthesis_binding,omitempty"`
	Extensions                     json.RawMessage `json:"extensions,omitempty"`
}

func newCloudResolvedAssembly(
	requestKind string,
	capabilityContract string,
	implementation *runtimev1.CapabilityImplementationIdentity,
	cloudTarget *runtimev1.CloudModelTarget,
	connectorRecord connector.ConnectorRecord,
	defaults *structpb.Struct,
	request proto.Message,
	mode runtimev1.ExecutionMode,
	mediaStreamMode string,
	traceID string,
	appID string,
	accountID string,
	voice *cloudVoiceWorkflowCapture,
) (*cloudResolvedAssembly, error) {
	marshal := func(name string, message proto.Message, optional bool) (json.RawMessage, error) {
		if message == nil {
			if optional {
				return nil, nil
			}
			return nil, fmt.Errorf("Cloud ResolvedAssembly %s is required", name)
		}
		raw, err := (protojson.MarshalOptions{UseProtoNames: true}).Marshal(message)
		if err != nil {
			return nil, fmt.Errorf("marshal Cloud ResolvedAssembly %s: %w", name, err)
		}
		var compact bytes.Buffer
		if err := json.Compact(&compact, raw); err != nil {
			return nil, fmt.Errorf("compact Cloud ResolvedAssembly %s: %w", name, err)
		}
		return append(json.RawMessage(nil), compact.Bytes()...), nil
	}
	implementationRaw, err := marshal("implementation", implementation, false)
	if err != nil {
		return nil, err
	}
	targetRaw, err := marshal("cloud target", cloudTarget, false)
	if err != nil {
		return nil, err
	}
	defaultsRaw, err := marshal("defaults", defaults, true)
	if err != nil {
		return nil, err
	}
	requestRaw, err := marshal("request", request, false)
	if err != nil {
		return nil, err
	}
	assembly := &cloudResolvedAssembly{
		Version:            cloudResolvedAssemblyVersion,
		VerificationState:  runtimev1.VerificationState_VERIFICATION_STATE_UNVERIFIED,
		RequestKind:        strings.TrimSpace(requestKind),
		CapabilityContract: strings.TrimSpace(capabilityContract),
		Implementation:     implementationRaw,
		CloudTarget:        targetRaw,
		Connector:          connectorRecord,
		Defaults:           defaultsRaw,
		Request:            requestRaw,
		ExecutionMode:      mode,
		MediaStreamMode:    mediaStreamMode,
		TraceID:            strings.TrimSpace(traceID),
		AppID:              strings.TrimSpace(appID),
		AccountID:          strings.TrimSpace(accountID),
		Quirks:             connector.DialectQuirksForTarget(strings.TrimSpace(cloudTarget.GetProvider()), strings.TrimSpace(cloudTarget.GetWireDialect()), strings.TrimSpace(cloudTarget.GetModelId())),
		VoiceWorkflow:      voice,
	}
	if err := validateCloudResolvedAssemblyDraft(assembly); err != nil {
		return nil, err
	}
	return assembly, nil
}

// newImmediateCloudTextAssembly constructs the lightweight in-memory assembly
// metadata needed by immediate (zero-write SYNC/STREAM) Cloud text execution,
// credential custody, and observation without marshaling the full request spec
// or running durable draft round-trip validation.
func newImmediateCloudTextAssembly(
	cloudTarget *runtimev1.CloudModelTarget,
	connectorRecord connector.ConnectorRecord,
	verificationState runtimev1.VerificationState,
	contextWindowTokens uint64,
	mode runtimev1.ExecutionMode,
	traceID string,
	appID string,
	accountID string,
) (*cloudResolvedAssembly, error) {
	if cloudTarget == nil ||
		strings.TrimSpace(cloudTarget.GetProvider()) == "" ||
		strings.TrimSpace(cloudTarget.GetModelId()) == "" ||
		strings.TrimSpace(cloudTarget.GetWireDialect()) == "" {
		return nil, fmt.Errorf("Cloud immediate assembly cloud target is required")
	}
	rawTarget, err := (protojson.MarshalOptions{UseProtoNames: true}).Marshal(cloudTarget)
	if err != nil {
		return nil, fmt.Errorf("marshal Cloud immediate cloud target: %w", err)
	}
	var compact bytes.Buffer
	if err := json.Compact(&compact, rawTarget); err != nil {
		return nil, fmt.Errorf("compact Cloud immediate cloud target: %w", err)
	}
	switch verificationState {
	case runtimev1.VerificationState_VERIFICATION_STATE_VERIFIED,
		runtimev1.VerificationState_VERIFICATION_STATE_UNVERIFIED:
	default:
		return nil, fmt.Errorf("Cloud immediate assembly verification state is invalid")
	}
	if verificationState != runtimev1.VerificationState_VERIFICATION_STATE_VERIFIED {
		contextWindowTokens = 0
	}
	return &cloudResolvedAssembly{
		Version:             cloudResolvedAssemblyVersion,
		RequestKind:         cloudResolvedRequestText,
		CapabilityContract:  aicapabilities.TextGenerate,
		VerificationState:   verificationState,
		ContextWindowTokens: contextWindowTokens,
		CloudTarget:         append(json.RawMessage(nil), compact.Bytes()...),
		Connector:           cloneConnectorRecord(connectorRecord),
		ExecutionMode:       mode,
		TraceID:             strings.TrimSpace(traceID),
		AppID:               strings.TrimSpace(appID),
		AccountID:           strings.TrimSpace(accountID),
		Quirks:              connector.DialectQuirksForTarget(strings.TrimSpace(cloudTarget.GetProvider()), strings.TrimSpace(cloudTarget.GetWireDialect()), strings.TrimSpace(cloudTarget.GetModelId())),
	}, nil
}

// validateImmediateCloudAssembly verifies in-memory identity and custody
// invariants for immediate SYNC/STREAM Cloud calls without forcing full durable
// request JSON round-trips.
func validateImmediateCloudAssembly(assembly *cloudResolvedAssembly) error {
	if assembly == nil || assembly.Version != cloudResolvedAssemblyVersion {
		return fmt.Errorf("Cloud immediate assembly version is invalid")
	}
	if assembly.ExecutionMode != runtimev1.ExecutionMode_EXECUTION_MODE_SYNC &&
		assembly.ExecutionMode != runtimev1.ExecutionMode_EXECUTION_MODE_STREAM {
		return fmt.Errorf("Cloud immediate assembly execution mode is invalid")
	}
	if strings.TrimSpace(assembly.CapabilityContract) == "" ||
		strings.TrimSpace(assembly.TraceID) == "" ||
		strings.TrimSpace(assembly.AppID) == "" ||
		strings.TrimSpace(assembly.AccountID) == "" ||
		strings.TrimSpace(assembly.Connector.ConnectorID) == "" ||
		assembly.Connector.OwnerID != strings.TrimSpace(assembly.AccountID) ||
		assembly.Connector.OwnerType != runtimev1.ConnectorOwnerType_CONNECTOR_OWNER_TYPE_REALM_USER ||
		assembly.Connector.Kind != runtimev1.ConnectorKind_CONNECTOR_KIND_REMOTE_MANAGED ||
		assembly.Connector.Status != runtimev1.ConnectorStatus_CONNECTOR_STATUS_ACTIVE ||
		!assembly.Connector.HasCredential ||
		!json.Valid(assembly.CloudTarget) {
		return fmt.Errorf("Cloud immediate assembly identity or connector state is incomplete")
	}
	target, err := assembly.cloudTargetProto()
	if err != nil ||
		strings.TrimSpace(target.GetProvider()) == "" ||
		strings.TrimSpace(target.GetModelId()) == "" ||
		strings.TrimSpace(target.GetWireDialect()) == "" ||
		strings.TrimSpace(target.GetProvider()) != assembly.Connector.Provider {
		return fmt.Errorf("Cloud immediate assembly cloud target is invalid")
	}
	switch assembly.VerificationState {
	case runtimev1.VerificationState_VERIFICATION_STATE_VERIFIED,
		runtimev1.VerificationState_VERIFICATION_STATE_UNVERIFIED:
	default:
		return fmt.Errorf("Cloud immediate assembly verification state is invalid")
	}
	if assembly.ContextWindowTokens > 0 && assembly.VerificationState != runtimev1.VerificationState_VERIFICATION_STATE_VERIFIED {
		return fmt.Errorf("unverified Cloud immediate assembly cannot claim official catalog context window")
	}
	provider := strings.TrimSpace(target.GetProvider())
	if (provider == "azure" || provider == "bedrock") && strings.TrimSpace(target.GetProviderBindingId()) == "" {
		return fmt.Errorf("Cloud immediate assembly requires a frozen provider binding")
	}
	if strings.TrimSpace(assembly.CredentialCustodyRef) == "" {
		return fmt.Errorf("Cloud immediate assembly credential custody reference is incomplete")
	}
	return nil
}

func cloneCloudResolvedAssembly(input *cloudResolvedAssembly) (*cloudResolvedAssembly, error) {
	if input == nil {
		return nil, nil
	}
	raw, err := json.Marshal(input)
	if err != nil {
		return nil, err
	}
	var out cloudResolvedAssembly
	if err := decodeScenarioJobStrictJSON(raw, &out); err != nil {
		return nil, err
	}
	return &out, nil
}

func isValidCloudEmbedProtocol(protocol string) bool {
	trimmed := strings.TrimSpace(protocol)
	if trimmed == "" {
		return false
	}
	return connector.IsCloudDialect(aicapabilities.TextEmbed, trimmed)
}

func validateCloudResolvedAssembly(assembly *cloudResolvedAssembly) error {
	if assembly != nil && assembly.RequestKind == cloudResolvedRequestEmbed && assembly.EmbeddingDimension < 0 {
		return fmt.Errorf("Cloud embedding output contract is invalid")
	}
	if assembly != nil && assembly.RequestKind == cloudResolvedRequestEmbed &&
		!isValidCloudEmbedProtocol(assembly.EmbeddingProtocol) {
		return fmt.Errorf("Cloud embedding protocol capture is missing or unsupported")
	}
	if assembly != nil && assembly.RequestKind != cloudResolvedRequestEmbed && assembly.EmbeddingProtocol != "" {
		return fmt.Errorf("Cloud embedding protocol belongs only to an embedding request")
	}
	if assembly != nil && assembly.RequestKind == cloudResolvedRequestDecide {
		var req runtimev1.TextDecideScenarioSpec
		if err := protojson.Unmarshal(assembly.Request, &req); err != nil {
			return err
		}
		if len(req.Inputs) != len(assembly.Inputs) {
			return fmt.Errorf("decision media capture count mismatch")
		}
		for i, item := range assembly.Inputs {
			kind, ok := mediacustody.MediaKindFromProto(req.Inputs[i].GetMediaKind())
			if !ok || item.MediaKind != kind || item.Ordinal != i || item.Role != mediacustody.RoleSource || item.ArtifactID != req.Inputs[i].GetRef().GetArtifactId() || item.SHA256 == "" || item.SizeBytes <= 0 {
				return fmt.Errorf("decision input does not match capture")
			}
		}
	}
	if err := validateCapturedRetrievalImages(assembly); err != nil {
		return err
	}
	if err := validateCloudResolvedAssemblyDraft(assembly); err != nil {
		return err
	}
	if strings.TrimSpace(assembly.CredentialCustodyRef) == "" {
		return fmt.Errorf("Cloud ResolvedAssembly credential custody reference is incomplete")
	}
	return nil
}

func validateCloudResolvedAssemblyDraft(assembly *cloudResolvedAssembly) error {
	if assembly == nil || assembly.Version != cloudResolvedAssemblyVersion {
		return fmt.Errorf("Cloud ResolvedAssembly version is invalid")
	}
	switch assembly.RequestKind {
	case cloudResolvedRequestText, cloudResolvedRequestEmbed, cloudResolvedRequestDecide, cloudResolvedRequestRerank, cloudResolvedRequestMedia, cloudResolvedRequestVoiceWorkflow:
	default:
		return fmt.Errorf("Cloud ResolvedAssembly request kind is invalid")
	}
	switch assembly.ExecutionMode {
	case runtimev1.ExecutionMode_EXECUTION_MODE_SYNC,
		runtimev1.ExecutionMode_EXECUTION_MODE_STREAM,
		runtimev1.ExecutionMode_EXECUTION_MODE_ASYNC_JOB:
	default:
		return fmt.Errorf("Cloud ResolvedAssembly execution mode is invalid")
	}
	if assembly.RequestKind == cloudResolvedRequestEmbed && assembly.ExecutionMode != runtimev1.ExecutionMode_EXECUTION_MODE_SYNC {
		return fmt.Errorf("Cloud embedding ResolvedAssembly execution mode is invalid")
	}
	if (assembly.RequestKind == cloudResolvedRequestDecide || assembly.RequestKind == cloudResolvedRequestRerank) && assembly.ExecutionMode != runtimev1.ExecutionMode_EXECUTION_MODE_SYNC {
		return fmt.Errorf("Cloud decision ResolvedAssembly execution mode is invalid")
	}
	if assembly.RequestKind == cloudResolvedRequestVoiceWorkflow && assembly.ExecutionMode != runtimev1.ExecutionMode_EXECUTION_MODE_ASYNC_JOB {
		return fmt.Errorf("Cloud voice ResolvedAssembly execution mode is invalid")
	}
	if assembly.RequestKind != cloudResolvedRequestVoiceWorkflow && len(cloudInputsForSlot(assembly, cloudSlotVoiceReferenceAudio)) > 0 {
		return fmt.Errorf("non-voice Cloud assembly contains voice reference audio inputs")
	}
	if assembly.RequestKind != cloudResolvedRequestMedia {
		if len(cloudInputsForSlot(assembly, cloudSlotVideoMediaReference)) > 0 ||
			len(cloudInputsForSlot(assembly, cloudSlotImageMask)) > 0 ||
			len(cloudInputsForSlot(assembly, cloudSlotImageMarkup)) > 0 ||
			len(cloudInputsForSlot(assembly, cloudSlotImageReference)) > 0 ||
			len(cloudInputsForSlot(assembly, cloudSlotOrderedImageReference)) > 0 ||
			len(cloudInputsForSlot(assembly, cloudSlotMusicReference)) > 0 ||
			len(cloudInputsForSlot(assembly, cloudSlotMusicVideoReference)) > 0 ||
			len(cloudInputsForSlot(assembly, cloudSlotSpeechAudio)) > 0 {
			return fmt.Errorf("non-media Cloud assembly contains media inputs")
		}
		if assembly.MediaStreamMode != cloudMediaStreamNone {
			return fmt.Errorf("non-media Cloud ResolvedAssembly cannot contain media stream behavior")
		}
	} else if assembly.ExecutionMode == runtimev1.ExecutionMode_EXECUTION_MODE_STREAM {
		if assembly.CapabilityContract != aicapabilities.AudioSynthesize ||
			(assembly.MediaStreamMode != cloudMediaStreamNative &&
				assembly.MediaStreamMode != cloudMediaStreamSimulated) {
			return fmt.Errorf("streaming Cloud media ResolvedAssembly has invalid stream behavior")
		}
	} else if assembly.MediaStreamMode != cloudMediaStreamNone {
		return fmt.Errorf("non-streaming Cloud media ResolvedAssembly cannot contain stream behavior")
	}
	expectedRequestKind := cloudResolvedRequestMedia
	switch assembly.CapabilityContract {
	case capabilitydriver.LlamaCapabilityContract:
		expectedRequestKind = cloudResolvedRequestText
	case capabilitydriver.TextEmbedCapabilityContract:
		expectedRequestKind = cloudResolvedRequestEmbed
	case aicapabilities.TextDecide:
		expectedRequestKind = cloudResolvedRequestDecide
	case aicapabilities.TextRerank:
		expectedRequestKind = cloudResolvedRequestRerank
	case capabilitydriver.VoiceCreateContract:
		expectedRequestKind = cloudResolvedRequestVoiceWorkflow
	}
	if assembly.RequestKind != expectedRequestKind {
		return fmt.Errorf("Cloud ResolvedAssembly request kind and capability are mismatched")
	}
	if strings.TrimSpace(assembly.CapabilityContract) == "" || strings.TrimSpace(assembly.TraceID) == "" ||
		strings.TrimSpace(assembly.AppID) == "" || strings.TrimSpace(assembly.AccountID) == "" ||
		strings.TrimSpace(assembly.Connector.ConnectorID) == "" || assembly.Connector.OwnerID != strings.TrimSpace(assembly.AccountID) ||
		assembly.Connector.OwnerType != runtimev1.ConnectorOwnerType_CONNECTOR_OWNER_TYPE_REALM_USER ||
		assembly.Connector.Kind != runtimev1.ConnectorKind_CONNECTOR_KIND_REMOTE_MANAGED ||
		assembly.Connector.Status != runtimev1.ConnectorStatus_CONNECTOR_STATUS_ACTIVE || !assembly.Connector.HasCredential ||
		!json.Valid(assembly.Implementation) || !json.Valid(assembly.CloudTarget) || !json.Valid(assembly.Request) {
		return fmt.Errorf("Cloud ResolvedAssembly identity or payload is incomplete")
	}
	implementation := &runtimev1.CapabilityImplementationIdentity{}
	if err := (protojson.UnmarshalOptions{DiscardUnknown: false}).Unmarshal(assembly.Implementation, implementation); err != nil ||
		strings.TrimSpace(implementation.GetImplementationId()) == "" || strings.TrimSpace(implementation.GetDriverId()) == "" ||
		strings.TrimSpace(implementation.GetDriverDialect()) == "" {
		return fmt.Errorf("Cloud ResolvedAssembly implementation is invalid")
	}
	target := &runtimev1.CloudModelTarget{}
	if err := (protojson.UnmarshalOptions{DiscardUnknown: false}).Unmarshal(assembly.CloudTarget, target); err != nil {
		return fmt.Errorf("Cloud ResolvedAssembly cloud target is invalid")
	}
	provider := strings.TrimSpace(target.GetProvider())
	providerModelID := strings.TrimSpace(target.GetModelId())
	wireDialect := strings.TrimSpace(target.GetWireDialect())
	if provider == "" || providerModelID == "" || wireDialect == "" || provider != assembly.Connector.Provider {
		return fmt.Errorf("Cloud ResolvedAssembly cloud target or Connector provider is invalid")
	}
	switch assembly.VerificationState {
	case runtimev1.VerificationState_VERIFICATION_STATE_VERIFIED,
		runtimev1.VerificationState_VERIFICATION_STATE_UNVERIFIED:
	default:
		return fmt.Errorf("Cloud ResolvedAssembly verification state is invalid")
	}
	if assembly.ContextWindowTokens > 0 && assembly.VerificationState != runtimev1.VerificationState_VERIFICATION_STATE_VERIFIED {
		return fmt.Errorf("unverified Cloud ResolvedAssembly cannot claim official catalog context window")
	}
	effectiveBinding := strings.TrimSpace(target.GetProviderBindingId())
	if provider == "azure" && effectiveBinding == "" {
		return fmt.Errorf("Cloud Azure target has no captured provider binding")
	}
	if provider == "bedrock" && effectiveBinding == "" {
		return fmt.Errorf("Cloud Bedrock target has no captured provider binding")
	}
	if len(assembly.Defaults) > 0 {
		defaults := &structpb.Struct{}
		if err := (protojson.UnmarshalOptions{DiscardUnknown: false}).Unmarshal(assembly.Defaults, defaults); err != nil {
			return fmt.Errorf("Cloud ResolvedAssembly defaults are invalid")
		}
	}
	if assembly.RequestKind != cloudResolvedRequestVoiceWorkflow && assembly.VoiceWorkflow != nil {
		return fmt.Errorf("non-voice Cloud ResolvedAssembly cannot contain a voice workflow capture")
	}
	if assembly.RequestKind == cloudResolvedRequestVoiceWorkflow {
		voice := assembly.VoiceWorkflow
		if voice == nil {
			return fmt.Errorf("Cloud voice ResolvedAssembly workflow capture is required")
		}
		workflowType := strings.TrimSpace(voice.WorkflowType)
		outputPersistence := strings.TrimSpace(voice.OutputPersistence)
		if strings.TrimSpace(voice.Provider) != provider || strings.TrimSpace(voice.ModelID) != providerModelID ||
			strings.TrimSpace(voice.WorkflowModelID) == "" ||
			(workflowType != "reference_audio" && workflowType != "text_description") ||
			(outputPersistence != "provider_persistent" && outputPersistence != "session_ephemeral") {
			return fmt.Errorf("Cloud voice ResolvedAssembly workflow identity is invalid")
		}
		if len(voice.Extensions) > 0 {
			extensions := &structpb.Struct{}
			if err := (protojson.UnmarshalOptions{DiscardUnknown: false}).Unmarshal(voice.Extensions, extensions); err != nil {
				return fmt.Errorf("Cloud voice ResolvedAssembly workflow extensions are invalid")
			}
		}
	}
	requireCustodyID := assembly.ExecutionMode == runtimev1.ExecutionMode_EXECUTION_MODE_ASYNC_JOB &&
		strings.TrimSpace(assembly.CredentialCustodyRef) != ""
	if err := validateCapturedInputsMetadata(assembly.Inputs, requireCustodyID); err != nil {
		return fmt.Errorf("Cloud ResolvedAssembly captured inputs invalid: %w", err)
	}
	if err := validateCloudResolvedAssemblyRequest(assembly, provider, providerModelID); err != nil {
		return err
	}
	return nil
}

func cloudInputsForSlot(assembly *cloudResolvedAssembly, slot string) []mediacustody.CapturedInput {
	if assembly == nil || len(assembly.Inputs) == 0 {
		return nil
	}
	var out []mediacustody.CapturedInput
	for _, in := range assembly.Inputs {
		if in.Attributes["cloud_slot"] == slot {
			out = append(out, in)
		}
	}
	return out
}

func cloudVideoMediaMetadataRefs(assembly *cloudResolvedAssembly) []nimillm.CloudVideoMediaReference {
	items := cloudInputsForSlot(assembly, cloudSlotVideoMediaReference)
	if len(items) == 0 {
		return nil
	}
	out := make([]nimillm.CloudVideoMediaReference, 0, len(items))
	for _, in := range items {
		contentIndex := in.Ordinal
		if rawIdx, ok := in.Attributes["content_index"]; ok {
			if parsed, err := strconv.Atoi(rawIdx); err == nil {
				contentIndex = parsed
			}
		}
		out = append(out, nimillm.CloudVideoMediaReference{
			ContentIndex: contentIndex,
			Reference: nimillm.CapturedMediaReference{
				ArtifactID: in.ArtifactID,
				MIMEType:   in.MIMEType,
				SHA256:     in.SHA256,
			},
		})
	}
	return out
}

func validateCloudResolvedAssemblyRequest(assembly *cloudResolvedAssembly, provider, providerModelID string) error {
	unmarshal := protojson.UnmarshalOptions{DiscardUnknown: false}
	for _, in := range assembly.Inputs {
		slot := in.Attributes["cloud_slot"]
		switch slot {
		case cloudSlotDecisionSource:
			if assembly.RequestKind != cloudResolvedRequestDecide {
				return fmt.Errorf("decision media capture belongs to another capability")
			}
		case cloudSlotRetrievalImage:
			if assembly.RequestKind != cloudResolvedRequestEmbed && assembly.RequestKind != cloudResolvedRequestRerank {
				return fmt.Errorf("retrieval image capture belongs to another capability")
			}
		case cloudSlotVideoMediaReference:
			if assembly.RequestKind != cloudResolvedRequestMedia || assembly.CapabilityContract != "video.generate" {
				return fmt.Errorf("Cloud video media capture is outside its contract")
			}
		case cloudSlotImageReference:
			if assembly.RequestKind != cloudResolvedRequestMedia || (assembly.CapabilityContract != "image.generate" && assembly.CapabilityContract != "world.generate") {
				return fmt.Errorf("Cloud image capture is outside its contract")
			}
		case cloudSlotOrderedImageReference, cloudSlotImageMask, cloudSlotImageMarkup:
			if assembly.RequestKind != cloudResolvedRequestMedia || assembly.CapabilityContract != "image.generate" {
				return fmt.Errorf("Cloud image capture is outside its contract")
			}
		case cloudSlotMusicVideoReference:
			if assembly.RequestKind != cloudResolvedRequestMedia || assembly.CapabilityContract != "music.generate" {
				return fmt.Errorf("music video capture is outside its contract")
			}
		case cloudSlotMusicReference:
			if assembly.RequestKind != cloudResolvedRequestMedia || assembly.CapabilityContract != "music.generate" {
				return fmt.Errorf("music reference capture belongs to another capability")
			}
		case cloudSlotSpeechAudio:
			if assembly.RequestKind != cloudResolvedRequestMedia || assembly.CapabilityContract != aicapabilities.AudioTranscribe {
				return fmt.Errorf("speech audio capture belongs to another capability")
			}
		case cloudSlotVoiceReferenceAudio:
			if assembly.RequestKind != cloudResolvedRequestVoiceWorkflow || assembly.CapabilityContract != aicapabilities.VoiceCreate {
				return fmt.Errorf("voice reference audio capture belongs to another capability")
			}
		default:
			return fmt.Errorf("Cloud ResolvedAssembly captured input has unknown slot %q", slot)
		}
	}
	switch assembly.RequestKind {
	case cloudResolvedRequestText:
		request := &runtimev1.TextGenerateScenarioSpec{}
		if err := unmarshal.Unmarshal(assembly.Request, request); err != nil {
			return fmt.Errorf("Cloud text ResolvedAssembly request is invalid")
		}
		if len(request.GetInput()) == 0 && strings.TrimSpace(request.GetSystemPrompt()) == "" {
			return fmt.Errorf("Cloud text ResolvedAssembly request is empty")
		}
	case cloudResolvedRequestEmbed:
		request := &runtimev1.TextEmbedScenarioSpec{}
		if err := unmarshal.Unmarshal(assembly.Request, request); err != nil || (len(request.GetInputs()) == 0) == (len(request.GetImageArtifactIds()) == 0) {
			return fmt.Errorf("Cloud embedding ResolvedAssembly request is invalid")
		}
		for _, input := range request.GetInputs() {
			if strings.TrimSpace(input) == "" {
				return fmt.Errorf("Cloud embedding ResolvedAssembly request contains an empty input")
			}
		}
	case cloudResolvedRequestRerank:
		request := &runtimev1.TextRerankScenarioSpec{}
		if err := unmarshal.Unmarshal(assembly.Request, request); err != nil {
			return err
		}
		return validateRerankSpec(request)
	case cloudResolvedRequestDecide:
		request := &runtimev1.TextDecideScenarioSpec{}
		// Admission enforced the public limits; stored records are checked structurally.
		if err := unmarshal.Unmarshal(assembly.Request, request); err != nil || (request.GetState() == nil && len(request.GetInputs()) == 0) || len(request.GetQuestions()) == 0 {
			return fmt.Errorf("Cloud decision ResolvedAssembly request is invalid")
		}
	case cloudResolvedRequestMedia, cloudResolvedRequestVoiceWorkflow:
		request := &runtimev1.SubmitScenarioJobRequest{}
		if err := unmarshal.Unmarshal(assembly.Request, request); err != nil || request.GetHead() == nil || request.GetSpec() == nil {
			return fmt.Errorf("Cloud media ResolvedAssembly request is invalid")
		}
		if strings.TrimSpace(request.GetHead().GetAppId()) != assembly.AppID ||
			strings.TrimSpace(request.GetHead().GetSubjectUserId()) != assembly.AccountID ||
			request.GetExecutionMode() != assembly.ExecutionMode ||
			scenarioTargetCapability(request.GetScenarioType()) != assembly.CapabilityContract {
			return fmt.Errorf("Cloud media ResolvedAssembly request identity is mismatched")
		}
		imageSpec := request.GetSpec().GetImageGenerate()
		if provider == "openai" && imageSpec.GetOutputFormat() == "svg" && !connector.ValidSVGAuthor(assembly.Connector.SVGAuthor) {
			return fmt.Errorf("Cloud SVG has no captured author configuration")
		}
		if provider == "dashscope" && nimillm.AlibabaVideoRequiresOSS(request.GetSpec().GetVideoGenerate()) && assembly.Connector.MediaStorage == nil {
			return fmt.Errorf("Cloud owned video inputs have no captured OSS configuration")
		}
		if err := validateCloudMediaCapturedInputs(assembly, request, provider, providerModelID); err != nil {
			return err
		}
		if err := validateScenarioExecutionMode(request.GetScenarioType(), request.GetExecutionMode()); err != nil {
			return fmt.Errorf("Cloud media ResolvedAssembly request mode is invalid")
		}
		if assembly.RequestKind == cloudResolvedRequestVoiceWorkflow {
			if request.GetScenarioType() != runtimev1.ScenarioType_SCENARIO_TYPE_VOICE_CREATE ||
				workflowTypeFromScenarioSpec(request.GetSpec()) != strings.TrimSpace(assembly.VoiceWorkflow.WorkflowType) {
				return fmt.Errorf("Cloud voice ResolvedAssembly request and workflow are mismatched")
			}
		} else if request.GetScenarioType() == runtimev1.ScenarioType_SCENARIO_TYPE_VOICE_CREATE {
			return fmt.Errorf("Cloud media ResolvedAssembly cannot contain a voice request")
		}
	default:
		return fmt.Errorf("Cloud ResolvedAssembly request kind is invalid")
	}
	return nil
}

func validateCloudMediaCapturedInputs(assembly *cloudResolvedAssembly, request *runtimev1.SubmitScenarioJobRequest, provider, providerModelID string) error {
	hasCustody := strings.TrimSpace(assembly.CredentialCustodyRef) != ""
	videoRefs := cloudInputsForSlot(assembly, cloudSlotVideoMediaReference)
	if len(videoRefs) > 0 || (cloudVideoSpecHasArtifactReference(request.GetSpec().GetVideoGenerate()) && hasCustody) {
		if request.GetSpec().GetVideoGenerate() == nil {
			return fmt.Errorf("Cloud video images have no video request")
		}
		if err := validateCloudVideoCapturedInputs(request.GetSpec().GetVideoGenerate(), videoRefs); err != nil {
			return fmt.Errorf("Cloud video image capture invalid: %w", err)
		}
	}

	imageSpec := request.GetSpec().GetImageGenerate()
	if assembly.CapabilityContract == aicapabilities.ImageGenerate {
		if imageSpec == nil {
			if len(assembly.Inputs) > 0 {
				return fmt.Errorf("Cloud image capture has no image request")
			}
			return nil
		}
		specInputs := imageSpec.GetInputs()
		if len(assembly.Inputs) == 0 && len(specInputs) == 0 {
			return nil
		}
		if len(specInputs) > 0 && hasCustody && len(assembly.Inputs) != len(specInputs) {
			return fmt.Errorf("Cloud image capture count mismatch: got %d want %d", len(assembly.Inputs), len(specInputs))
		}
		if len(assembly.Inputs) > 0 && len(assembly.Inputs) != len(specInputs) {
			return fmt.Errorf("Cloud image capture count mismatch: got %d want %d", len(assembly.Inputs), len(specInputs))
		}
		roleOrdinals := make(map[string]int)
		for i, in := range assembly.Inputs {
			item := specInputs[i]
			expectedRole, ok := mediacustody.RoleFromProto(item.GetRole())
			if !ok || in.Role != expectedRole {
				return fmt.Errorf("Cloud image capture %d role mismatch", i)
			}
			expectedKind := mediacustody.MediaKindImage
			if item.GetMediaKind() != runtimev1.MediaKind_MEDIA_KIND_UNSPECIFIED {
				if parsed, valid := mediacustody.MediaKindFromProto(item.GetMediaKind()); valid {
					expectedKind = parsed
				}
			}
			if in.MediaKind != expectedKind {
				return fmt.Errorf("Cloud image capture %d media_kind mismatch", i)
			}
			ordKey := string(expectedRole) + ":" + string(expectedKind)
			if in.Ordinal != roleOrdinals[ordKey] {
				return fmt.Errorf("Cloud image capture %d ordinal mismatch", i)
			}
			roleOrdinals[ordKey]++
			switch in.SourceKind {
			case mediacustody.SourceKindArtifact:
				if in.ArtifactID != strings.TrimSpace(item.GetRef().GetArtifactId()) || !strings.HasPrefix(in.MIMEType, "image/") || in.SizeBytes <= 0 {
					return fmt.Errorf("Cloud image capture %d artifact mismatch", i)
				}
			case mediacustody.SourceKindHTTPSURL:
				if in.RemoteURL != strings.TrimSpace(item.GetRef().GetHttpsUrl()) {
					return fmt.Errorf("Cloud image capture %d https_url mismatch", i)
				}
			default:
				return fmt.Errorf("Cloud image capture %d source_kind invalid", i)
			}
		}
		return nil
	}

	imageRefs := cloudInputsForSlot(assembly, cloudSlotImageReference)
	world := request.GetSpec().GetWorldGenerate()
	if world != nil {
		worldInputs := world.GetInputs()
		if len(imageRefs) > 0 && len(imageRefs) != len(worldInputs) {
			return fmt.Errorf("Cloud World captured input count mismatch: got %d want %d", len(imageRefs), len(worldInputs))
		}
		if len(worldInputs) > 0 && len(imageRefs) == 0 && hasCustody {
			return fmt.Errorf("Cloud World input capture is missing")
		}
		maxBytes := int64(32 << 20)
		if provider == "spaitial" {
			maxBytes = 25_000_000
		}
		for i, ref := range imageRefs {
			item := worldInputs[i]
			expectedRole, ok := mediacustody.RoleFromProto(item.GetRole())
			if !ok || ref.Role != expectedRole {
				return fmt.Errorf("Cloud World captured input %d role mismatch", i)
			}
			switch ref.SourceKind {
			case mediacustody.SourceKindArtifact:
				if ref.ArtifactID != strings.TrimSpace(item.GetRef().GetArtifactId()) || ref.SizeBytes <= 0 || ref.SizeBytes > maxBytes {
					return fmt.Errorf("Cloud World captured input %d artifact mismatch", i)
				}
				if ref.MediaKind == mediacustody.MediaKindVideo {
					if !strings.HasPrefix(ref.MIMEType, "video/") {
						return fmt.Errorf("Cloud World captured input %d video MIME invalid", i)
					}
				} else if !strings.HasPrefix(ref.MIMEType, "image/") {
					return fmt.Errorf("Cloud World captured input %d image MIME invalid", i)
				}
			case mediacustody.SourceKindHTTPSURL:
				if ref.RemoteURL != strings.TrimSpace(item.GetRef().GetHttpsUrl()) {
					return fmt.Errorf("Cloud World captured input %d https_url mismatch", i)
				}
			default:
				return fmt.Errorf("Cloud World captured input %d source_kind invalid", i)
			}
		}
	} else if len(imageRefs) > 0 {
		return fmt.Errorf("Cloud image capture does not match request")
	}

	music := request.GetSpec().GetMusicGenerate()
	musicVideoInput := capabilitydriver.MusicSpecVideoReferenceInput(music)
	musicVideoRefs := cloudInputsForSlot(assembly, cloudSlotMusicVideoReference)
	if len(musicVideoRefs) > 1 {
		return fmt.Errorf("Cloud music video capture is invalid")
	}
	if len(musicVideoRefs) == 1 {
		ref := musicVideoRefs[0]
		if music == nil || musicVideoInput == nil || ref.ArtifactID != strings.TrimSpace(musicVideoInput.GetRef().GetArtifactId()) || ref.MIMEType != "video/mp4" || ref.SizeBytes <= 0 || ref.SizeBytes > 32<<20 {
			return fmt.Errorf("Cloud music video capture is invalid")
		}
	} else if music != nil && musicVideoInput != nil && hasCustody {
		return fmt.Errorf("Cloud music video capture is missing")
	}

	musicAudioInput := capabilitydriver.MusicSpecAudioReferenceInput(music)
	musicAudioRefs := cloudInputsForSlot(assembly, cloudSlotMusicReference)
	if len(musicAudioRefs) > 1 {
		return fmt.Errorf("Cloud music reference capture is invalid")
	}
	if len(musicAudioRefs) == 1 {
		ref := musicAudioRefs[0]
		if music == nil || musicAudioInput == nil || ref.ArtifactID != strings.TrimSpace(musicAudioInput.GetRef().GetArtifactId()) || !strings.HasPrefix(ref.MIMEType, "audio/") || ref.SizeBytes <= 0 || ref.SizeBytes > 32<<20 {
			return fmt.Errorf("Cloud music reference capture is invalid")
		}
	} else if music != nil && musicAudioInput != nil && hasCustody {
		return fmt.Errorf("Cloud music reference capture is missing")
	}
	_ = providerModelID
	return nil
}

func cloudVideoSpecHasArtifactReference(spec *runtimev1.VideoGenerateScenarioSpec) bool {
	if spec == nil {
		return false
	}
	for _, item := range spec.GetInputs() {
		if strings.TrimSpace(item.GetRef().GetArtifactId()) != "" {
			return true
		}
	}
	return false
}

func validateCloudVideoCapturedInputs(spec *runtimev1.VideoGenerateScenarioSpec, refs []mediacustody.CapturedInput) error {
	if spec == nil {
		return fmt.Errorf("video spec is required")
	}
	byIndex := make(map[int]mediacustody.CapturedInput, len(refs))
	var totalBytes int64
	videoInputs := spec.GetInputs()
	for _, ref := range refs {
		idx := ref.Ordinal
		if rawIdx, ok := ref.Attributes["content_index"]; ok {
			parsed, err := strconv.Atoi(rawIdx)
			if err != nil {
				return fmt.Errorf("video reference content_index invalid")
			}
			idx = parsed
		}
		if idx < 0 || idx >= len(videoInputs) {
			return fmt.Errorf("video reference content_index %d out of range", idx)
		}
		if _, dup := byIndex[idx]; dup {
			return fmt.Errorf("duplicate video reference content_index %d", idx)
		}
		byIndex[idx] = ref
		totalBytes += ref.SizeBytes
	}
	if totalBytes > 64<<20 {
		return fmt.Errorf("video references exceed 64MB cumulative limit")
	}
	for index, item := range videoInputs {
		if item == nil || item.GetRef() == nil {
			return fmt.Errorf("video input %d is invalid", index)
		}
		if artID := strings.TrimSpace(item.GetRef().GetArtifactId()); artID != "" {
			ref, ok := byIndex[index]
			if !ok {
				return fmt.Errorf("missing captured video reference for content index %d", index)
			}
			if ref.SourceKind != mediacustody.SourceKindArtifact || ref.ArtifactID != artID {
				return fmt.Errorf("video reference artifact id mismatch at index %d", index)
			}
			expectedPrefix, maxBytes := "image/", int64(32<<20)
			switch item.GetMediaKind() {
			case runtimev1.MediaKind_MEDIA_KIND_AUDIO:
				expectedPrefix, maxBytes = "audio/", 15_000_000
			case runtimev1.MediaKind_MEDIA_KIND_VIDEO:
				expectedPrefix = "video/"
			case runtimev1.MediaKind_MEDIA_KIND_UNSPECIFIED:
				if ref.MediaKind == mediacustody.MediaKindAudio {
					expectedPrefix, maxBytes = "audio/", 15_000_000
				} else if ref.MediaKind == mediacustody.MediaKindVideo {
					expectedPrefix = "video/"
				}
			}
			if !strings.HasPrefix(ref.MIMEType, expectedPrefix) || ref.SizeBytes <= 0 || ref.SizeBytes > maxBytes {
				return fmt.Errorf("video reference MIME or size invalid at index %d", index)
			}
			continue
		}
		if strings.TrimSpace(item.GetRef().GetHttpsUrl()) != "" {
			if ref, ok := byIndex[index]; ok && ref.SourceKind != mediacustody.SourceKindHTTPSURL {
				return fmt.Errorf("video reference url source_kind mismatch at index %d", index)
			}
		}
	}
	return nil
}

func validateScenarioJobCapturedInputsPair(job *runtimev1.ScenarioJob, local *localResolvedAssembly, cloud *cloudResolvedAssembly) error {
	return validateScenarioJobCapturedInputsWithRegistry(defaultScenarioJobRouteRegistry(), &scenarioJobRecord{
		job:              job,
		resolvedAssembly: local,
		cloudAssembly:    cloud,
	})
}

func validateCloudScenarioJobCapturedInputs(job *runtimev1.ScenarioJob, cloud *cloudResolvedAssembly) error {
	if job == nil {
		return fmt.Errorf("ScenarioJob is required")
	}
	if cloud != nil {
		if isTerminalScenarioJobStatus(job.GetStatus()) && strings.TrimSpace(cloud.CredentialCustodyRef) == "" {
			if err := validateCloudResolvedAssemblyDraft(cloud); err != nil {
				return err
			}
		} else {
			if err := validateCloudResolvedAssembly(cloud); err != nil {
				return err
			}
			if err := connector.ValidateCredentialCustodyRefForJob(cloud.CredentialCustodyRef, job.GetJobId()); err != nil {
				return fmt.Errorf("Cloud ResolvedAssembly credential custody reference is invalid: %w", err)
			}
		}
	}
	if job.GetRouteDecision() != runtimev1.RoutePolicy_ROUTE_POLICY_CLOUD {
		if cloud != nil {
			return fmt.Errorf("non-Cloud ScenarioJob cannot contain Cloud resolved inputs")
		}
		return nil
	}
	if cloud == nil {
		return fmt.Errorf("Cloud ScenarioJob requires complete private Cloud ResolvedAssembly")
	}
	if strings.TrimSpace(job.GetTraceId()) != cloud.TraceID {
		return fmt.Errorf("Cloud ScenarioJob trace identity does not match private Cloud ResolvedAssembly")
	}
	if strings.TrimSpace(job.GetHead().GetAppId()) != cloud.AppID {
		return fmt.Errorf("Cloud ScenarioJob App identity does not match private Cloud ResolvedAssembly")
	}
	if strings.TrimSpace(job.GetHead().GetSubjectUserId()) != cloud.AccountID {
		return fmt.Errorf("Cloud ScenarioJob account identity does not match private Cloud ResolvedAssembly")
	}
	if job.GetExecutionMode() != cloud.ExecutionMode {
		return fmt.Errorf("Cloud ScenarioJob execution mode does not match private Cloud ResolvedAssembly")
	}
	if scenarioTargetCapability(job.GetScenarioType()) != cloud.CapabilityContract {
		return fmt.Errorf("Cloud ScenarioJob capability does not match private Cloud ResolvedAssembly")
	}
	target, err := cloud.cloudTargetProto()
	if err != nil || strings.TrimSpace(job.GetModelResolved()) != strings.TrimSpace(target.GetModelId()) {
		return fmt.Errorf("Cloud ScenarioJob model attribution does not match private Cloud ResolvedAssembly")
	}
	return nil
}

func (assembly *cloudResolvedAssembly) implementationProto() (*runtimev1.CapabilityImplementationIdentity, error) {
	value := &runtimev1.CapabilityImplementationIdentity{}
	if assembly == nil {
		return nil, fmt.Errorf("Cloud ResolvedAssembly is required")
	}
	if err := (protojson.UnmarshalOptions{DiscardUnknown: false}).Unmarshal(assembly.Implementation, value); err != nil {
		return nil, err
	}
	return value, nil
}

func (assembly *cloudResolvedAssembly) cloudTargetProto() (*runtimev1.CloudModelTarget, error) {
	value := &runtimev1.CloudModelTarget{}
	if assembly == nil {
		return nil, fmt.Errorf("Cloud ResolvedAssembly is required")
	}
	if err := (protojson.UnmarshalOptions{DiscardUnknown: false}).Unmarshal(assembly.CloudTarget, value); err != nil {
		return nil, err
	}
	return value, nil
}

func (assembly *cloudResolvedAssembly) wireDialect() string {
	target, err := assembly.cloudTargetProto()
	if err != nil {
		return ""
	}
	return strings.TrimSpace(target.GetWireDialect())
}

func resolvedCloudContextWindowTokens(resolution connector.CloudTargetResolution) uint64 {
	if resolution.VerificationState != runtimev1.VerificationState_VERIFICATION_STATE_VERIFIED {
		return 0
	}
	if resolution.CapabilityProfile != nil && resolution.CapabilityProfile.ContextWindowTokens != nil {
		return resolution.CapabilityProfile.GetContextWindowTokens()
	}
	if resolution.CatalogModel != nil && resolution.CatalogModel.Model.ContextWindowTokens > 0 {
		return resolution.CatalogModel.Model.ContextWindowTokens
	}
	return 0
}

func cloudTargetAuditMap(target *runtimev1.CloudModelTarget) map[string]any {
	if target == nil {
		return map[string]any{}
	}
	out := map[string]any{
		"provider": strings.TrimSpace(target.GetProvider()),
		"model_id": strings.TrimSpace(target.GetModelId()),
	}
	if wd := strings.TrimSpace(target.GetWireDialect()); wd != "" {
		out["wire_dialect"] = wd
	}
	if bid := strings.TrimSpace(target.GetProviderBindingId()); bid != "" {
		out["provider_binding_id"] = bid
	}
	if target.GetTargetSource() != runtimev1.CloudModelTargetSource_CLOUD_MODEL_TARGET_SOURCE_UNSPECIFIED {
		out["target_source"] = target.GetTargetSource().String()
	}
	return out
}

func (assembly *cloudResolvedAssembly) defaultsProto() (*structpb.Struct, error) {
	if assembly == nil || len(assembly.Defaults) == 0 {
		return nil, nil
	}
	value := &structpb.Struct{}
	if err := (protojson.UnmarshalOptions{DiscardUnknown: false}).Unmarshal(assembly.Defaults, value); err != nil {
		return nil, err
	}
	return value, nil
}

func (capture *cloudVoiceWorkflowCapture) resolution() catalog.ResolveVoiceWorkflowResult {
	if capture == nil {
		return catalog.ResolveVoiceWorkflowResult{}
	}
	return catalog.ResolveVoiceWorkflowResult{
		Provider: capture.Provider, ModelID: capture.ModelID, APIModelID: capture.APIModelID,
		WorkflowType: capture.WorkflowType, WorkflowModelID: capture.WorkflowModelID,
		WorkflowFamily: capture.WorkflowFamily, OutputPersistence: capture.OutputPersistence,
		HandlePolicyID: capture.HandlePolicyID, HandlePolicyPersistence: capture.HandlePolicyPersistence,
		HandlePolicyScope: capture.HandlePolicyScope, HandlePolicyDefaultTTL: capture.HandlePolicyDefaultTTL,
		HandlePolicyDeleteSemantics:    capture.HandlePolicyDeleteSemantics,
		RuntimeReconciliationRequired:  capture.RuntimeReconciliationRequired,
		RequiresTargetSynthesisBinding: capture.RequiresTargetSynthesisBinding,
	}
}

func cloneConnectorRecord(input connector.ConnectorRecord) connector.ConnectorRecord {
	input.SVGAuthor = connector.CloneSVGAuthor(input.SVGAuthor)
	input.AzureDeployments = connector.CloneAzureDeployments(input.AzureDeployments)
	input.BedrockInvocations = connector.CloneBedrockInvocations(input.BedrockInvocations)
	if input.MediaStorage != nil {
		storage := *input.MediaStorage
		input.MediaStorage = &storage
	}
	return input
}
