package capabilitydriver

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math"
	"net/http"
	"strconv"
	"strings"
	"sync"
	"time"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
	"github.com/nimiplatform/nimi/runtime/internal/providerregistry"
	"github.com/oklog/ulid/v2"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"
	"google.golang.org/protobuf/encoding/protojson"
	"google.golang.org/protobuf/proto"
	"google.golang.org/protobuf/reflect/protoreflect"
	"google.golang.org/protobuf/types/known/structpb"
	"google.golang.org/protobuf/types/known/timestamppb"
)

// CloudMediaStreamMode is exact audio.synthesize stream behavior captured from
// implementation metadata. It is never inferred from provider identity.
type CloudMediaStreamMode string

const (
	CloudMediaStreamNone      CloudMediaStreamMode = "none"
	CloudMediaStreamNative    CloudMediaStreamMode = "native"
	CloudMediaStreamSimulated CloudMediaStreamMode = "simulated"
)

// Driver-owned transport dialects. Remote ExecutionHost transports the exact
// dialect selected here and never chooses one from connector or model state.
const (
	CloudMediaAdapterOpenAICompat            = "openai_compat_adapter"
	CloudMediaAdapterBytedanceOpenSpeech     = "bytedance_openspeech_adapter"
	CloudMediaAdapterBytedanceARKTask        = "bytedance_ark_task_adapter"
	CloudMediaAdapterAlibabaNative           = "alibaba_native_adapter"
	CloudMediaAdapterGeminiOperation         = "gemini_operation_adapter"
	CloudMediaAdapterGeminiChatSTT           = "gemini_chat_transcribe_adapter"
	CloudMediaAdapterDashScopeChatSTT        = "dashscope_chat_transcribe_adapter"
	CloudMediaAdapterDashScopeFiniteASR      = "dashscope_finite_asr_adapter"
	CloudMediaAdapterDashScopeQwenAudio31ASR = "dashscope_qwen_audio31_inline_adapter"
	CloudMediaAdapterMimoChatTTS             = "mimo_chat_synthesize_adapter"
	CloudMediaAdapterMimoChatSTT             = "mimo_chat_transcribe_adapter"
	CloudMediaAdapterMiniMaxTask             = "minimax_task_adapter"
	CloudMediaAdapterMiniMaxH3Video          = "minimax_h3_video_v2_adapter"
	CloudMediaAdapterGLMTask                 = "glm_task_adapter"
	CloudMediaAdapterGLMNative               = "glm_native_adapter"
	CloudMediaAdapterKimiChatMultimodal      = "kimi_chat_multimodal_adapter"
	CloudMediaAdapterElevenLabsSoundEffect   = "elevenlabs_sound_effect_adapter"
	CloudMediaAdapterElevenLabsMusic         = "elevenlabs_music_adapter"
	CloudMediaAdapterElevenLabsNative        = "elevenlabs_native_adapter"
	CloudMediaAdapterFishAudioNative         = "fish_audio_native_adapter"
	CloudMediaAdapterAWSPollyNative          = "aws_polly_native_adapter"
	CloudMediaAdapterAzureSpeechNative       = "azure_speech_native_adapter"
	CloudMediaAdapterGoogleCloudTTS          = "google_cloud_tts_adapter"
	CloudMediaAdapterFluxNative              = "flux_native_adapter"
	CloudMediaAdapterIdeogramNative          = "ideogram_native_adapter"
	CloudMediaAdapterStabilityNative         = "stability_native_adapter"
	CloudMediaAdapterKlingTask               = "kling_task_adapter"
	CloudMediaAdapterLumaTask                = "luma_task_adapter"
	CloudMediaAdapterLumaRay32               = "luma_ray32_adapter"
	CloudMediaAdapterLumaUniImage            = "luma_uni_image_adapter"
	CloudMediaAdapterPikaTask                = "pika_task_adapter"
	CloudMediaAdapterRunwayTask              = "runway_task_adapter"
	CloudMediaAdapterGeminiOmniVideo         = "gemini_omni_video_adapter"
	CloudMediaAdapterStepFunNative           = "stepfun_native_adapter"
	CloudMediaAdapterStabilityMusic          = "stability_music_adapter"
	CloudMediaAdapterSoundverseMusic         = "soundverse_music_adapter"
	CloudMediaAdapterMubertMusic             = "mubert_music_adapter"
	CloudMediaAdapterLoudlyMusic             = "loudly_music_adapter"
	CloudMediaAdapterWorldLabsNative         = "worldlabs_world_adapter"
	CloudMediaAdapterSpaitialNative          = "spaitial_world_adapter"
	CloudMediaAdapterDashScopeVoiceWorkflow  = "dashscope_voice_workflow_adapter"
	CloudMediaAdapterElevenLabsVoiceWorkflow = "elevenlabs_voice_workflow_adapter"
	CloudMediaAdapterFishAudioVoiceWorkflow  = "fish_audio_voice_workflow_adapter"
	CloudMediaAdapterMimoVoiceWorkflow       = "mimo_voice_workflow_adapter"
	CloudMediaAdapterStepFunVoiceWorkflow    = "stepfun_voice_workflow_adapter"
	CloudMediaAdapterGeminiVoiceWorkflow     = "gemini_voice_workflow_adapter"
	CloudMediaAdapterGeminiVoiceDelete       = "gemini_voice_delete_adapter"
	CloudMediaAdapterGeminiVoiceInspect      = "gemini_voice_inspect_adapter"
	CloudMediaAdapterElevenLabsVoiceDelete   = "elevenlabs_voice_delete_adapter"
	CloudMediaAdapterFishAudioVoiceDelete    = "fish_audio_voice_delete_adapter"
	CloudMediaAdapterDashScopeVoiceDelete    = "dashscope_voice_delete_adapter"
	CloudMediaAdapterQwenCloneVoiceDelete    = "dashscope_qwen_clone_voice_delete_adapter"
	CloudMediaAdapterQwenDesignVoiceDelete   = "dashscope_qwen_design_voice_delete_adapter"
)

const CloudMediaAdapterGeminiTTSGenerateContent = "gemini_tts_generate_content_adapter"
const CloudMediaAdapterGeminiTTSInteractions = "gemini_tts_interactions_adapter"
const CloudMediaAdapterGeminiInteractionsTranscribe = "gemini_interactions_transcribe_adapter"
const CloudMediaAdapterGeminiLyriaClipGenerateContent = "gemini_lyria_clip_generate_content_adapter"
const CloudMediaAdapterGeminiLyria35GenerateContent = "gemini_lyria35_generate_content_adapter"

// CloudMediaTarget is one exact provider/model target interpreted by a media
// Driver. It contains no route, credential, endpoint, or Host facts.
type CloudMediaTarget struct {
	provider             string
	providerModelID      string
	remoteModelCatalogID string
	region               string
	capabilityContract   string
}

func (t CloudMediaTarget) Provider() string             { return t.provider }
func (t CloudMediaTarget) ProviderModelID() string      { return t.providerModelID }
func (t CloudMediaTarget) RemoteModelCatalogID() string { return t.remoteModelCatalogID }
func (t CloudMediaTarget) Region() string               { return t.region }
func (t CloudMediaTarget) CapabilityContract() string   { return t.capabilityContract }

// CloudMediaMappedRequest is the immutable Driver request mapping. Accessors
// clone protobuf state so captured jobs cannot be changed after submission.
type CloudMediaMappedRequest struct {
	providerModelID string
	adapter         string
	request         *runtimev1.SubmitScenarioJobRequest
	streamMode      CloudMediaStreamMode
}

func (r *CloudMediaMappedRequest) ProviderModelID() string {
	if r == nil {
		return ""
	}
	return r.providerModelID
}

func (r *CloudMediaMappedRequest) Adapter() string {
	if r == nil {
		return ""
	}
	return r.adapter
}

func (r *CloudMediaMappedRequest) Request() *runtimev1.SubmitScenarioJobRequest {
	if r == nil || r.request == nil {
		return nil
	}
	cloned, _ := proto.Clone(r.request).(*runtimev1.SubmitScenarioJobRequest)
	return cloned
}

func (r *CloudMediaMappedRequest) StreamMode() CloudMediaStreamMode {
	if r == nil {
		return CloudMediaStreamNone
	}
	return r.streamMode
}

// CloudMediaStreamChunk is a credential-free provider stream frame crossing
// the Host-to-Driver seam.
type CloudMediaStreamChunk struct {
	Bytes         []byte
	MIMEType      string
	SampleRateHz  int32
	FailureReason runtimev1.ReasonCode
}

type ArtifactBodyKind string

const (
	ArtifactBodyBoundedBytes       ArtifactBodyKind = "bounded_bytes"
	ArtifactBodyIncrementalStream  ArtifactBodyKind = "incremental_stream"
	ArtifactBodyCommittedReference ArtifactBodyKind = "committed_custody_reference"
)

// ArtifactBody is the closed Host/Driver body handoff. Exactly one variant is
// present. An accepted incremental stream has one consumer and one Close owner.
type ArtifactBody struct {
	mu        sync.Mutex
	kind      ArtifactBodyKind
	bytes     []byte
	stream    io.ReadCloser
	reference *RuntimeCustodyReference
}

func NewBoundedArtifactBody(payload []byte) (*ArtifactBody, error) {
	if len(payload) == 0 {
		return nil, fmt.Errorf("bounded artifact body is empty")
	}
	return &ArtifactBody{kind: ArtifactBodyBoundedBytes, bytes: append([]byte(nil), payload...)}, nil
}

func NewIncrementalArtifactBody(source io.ReadCloser) (*ArtifactBody, error) {
	if source == nil {
		return nil, fmt.Errorf("incremental artifact body is missing")
	}
	return &ArtifactBody{kind: ArtifactBodyIncrementalStream, stream: source}, nil
}

func NewCommittedArtifactBody(reference *RuntimeCustodyReference) (*ArtifactBody, error) {
	if reference == nil {
		return nil, fmt.Errorf("committed artifact reference is missing")
	}
	return &ArtifactBody{kind: ArtifactBodyCommittedReference, reference: reference}, nil
}

func (body *ArtifactBody) Kind() ArtifactBodyKind {
	if body == nil {
		return ""
	}
	return body.kind
}

func (body *ArtifactBody) BoundedBytes() []byte {
	if body == nil || body.kind != ArtifactBodyBoundedBytes {
		return nil
	}
	return append([]byte(nil), body.bytes...)
}

func (body *ArtifactBody) TakeIncrementalStream() io.ReadCloser {
	if body == nil || body.kind != ArtifactBodyIncrementalStream {
		return nil
	}
	body.mu.Lock()
	defer body.mu.Unlock()
	source := body.stream
	body.stream = nil
	return source
}

func (body *ArtifactBody) CommittedReference() *RuntimeCustodyReference {
	if body == nil || body.kind != ArtifactBodyCommittedReference {
		return nil
	}
	return body.reference
}

func (body *ArtifactBody) valid() bool {
	if body == nil {
		return false
	}
	switch body.kind {
	case ArtifactBodyBoundedBytes:
		return len(body.bytes) > 0 && body.stream == nil && body.reference == nil
	case ArtifactBodyIncrementalStream:
		return len(body.bytes) == 0 && body.stream != nil && body.reference == nil
	case ArtifactBodyCommittedReference:
		return len(body.bytes) == 0 && body.stream == nil && body.reference != nil
	default:
		return false
	}
}

type RuntimeCustodyDescriptor struct {
	ArtifactID           string
	AccountID            string
	RegisteredAppSubject string
	ProducerAppID        string
	SizeBytes            int64
	ContentSHA256        string
	MIMEType             string
	EligibleOperation    string
	ExpiresAt            time.Time
}

// RuntimeCustodyIssuer is process-private Runtime identity. References issued
// by another issuer cannot validate even when every visible descriptor value
// is copied.
type RuntimeCustodyIssuer struct{ identity *byte }

type RuntimeCustodyReference struct {
	issuer     *RuntimeCustodyIssuer
	descriptor RuntimeCustodyDescriptor
}

func (reference *RuntimeCustodyReference) ArtifactID() string {
	if reference == nil {
		return ""
	}
	return reference.descriptor.ArtifactID
}

func NewRuntimeCustodyIssuer() *RuntimeCustodyIssuer {
	return &RuntimeCustodyIssuer{identity: new(byte)}
}

func (issuer *RuntimeCustodyIssuer) Issue(descriptor RuntimeCustodyDescriptor) (*RuntimeCustodyReference, error) {
	descriptor.ArtifactID = strings.TrimSpace(descriptor.ArtifactID)
	descriptor.AccountID = strings.TrimSpace(descriptor.AccountID)
	descriptor.RegisteredAppSubject = strings.TrimSpace(descriptor.RegisteredAppSubject)
	descriptor.ProducerAppID = strings.TrimSpace(descriptor.ProducerAppID)
	descriptor.ContentSHA256 = strings.ToLower(strings.TrimSpace(descriptor.ContentSHA256))
	descriptor.MIMEType = strings.ToLower(strings.TrimSpace(descriptor.MIMEType))
	descriptor.EligibleOperation = strings.TrimSpace(descriptor.EligibleOperation)
	if issuer == nil || issuer.identity == nil || descriptor.ArtifactID == "" || descriptor.AccountID == "" ||
		descriptor.RegisteredAppSubject == "" || descriptor.SizeBytes < 0 || descriptor.ContentSHA256 == "" ||
		descriptor.MIMEType == "" || descriptor.EligibleOperation == "" || !descriptor.ExpiresAt.After(time.Now()) {
		return nil, fmt.Errorf("Runtime custody descriptor is invalid")
	}
	return &RuntimeCustodyReference{issuer: issuer, descriptor: descriptor}, nil
}

func (issuer *RuntimeCustodyIssuer) Resolve(reference *RuntimeCustodyReference) (RuntimeCustodyDescriptor, bool) {
	if issuer == nil || issuer.identity == nil || reference == nil || reference.issuer != issuer ||
		reference.issuer.identity != issuer.identity || !reference.descriptor.ExpiresAt.After(time.Now()) {
		return RuntimeCustodyDescriptor{}, false
	}
	return reference.descriptor, true
}

// CloudMediaTransportResponse is the credential-free carrier returned by the
// Remote ExecutionHost before Driver response normalization.
type CloudMediaTransportResponse struct {
	Artifacts      []*runtimev1.ScenarioArtifact
	ArtifactBodies map[string]*ArtifactBody
	Usage          *runtimev1.UsageStats
	FinishReason   runtimev1.FinishReason
	Streamed       bool
}

// CloudMediaResult is the Runtime-normalized media Driver result.
type CloudMediaResult struct {
	Artifacts      []*runtimev1.ScenarioArtifact
	ArtifactBodies map[string]*ArtifactBody
	Usage          *runtimev1.UsageStats
	FinishReason   runtimev1.FinishReason
	Streamed       bool
}

// CloudVoiceWorkflowConfig is catalog/config input to Driver request mapping.
// It contains no connector, credential, endpoint, route, or Host state.
type CloudVoiceWorkflowConfig struct {
	WorkflowType    string
	WorkflowModelID string
	CatalogModelID  string
	APIModelID      string
	Extensions      *structpb.Struct
}

// CloudVoiceWorkflowMappedRequest is the immutable provider request mapping
// consumed by Remote ExecutionHost.
type CloudVoiceWorkflowMappedRequest struct {
	provider        string
	adapter         string
	workflowType    string
	workflowModelID string
	modelID         string
	payload         *structpb.Struct
	extensions      *structpb.Struct
}

func (r *CloudVoiceWorkflowMappedRequest) Provider() string {
	if r == nil {
		return ""
	}
	return r.provider
}
func (r *CloudVoiceWorkflowMappedRequest) Adapter() string {
	if r == nil {
		return ""
	}
	return r.adapter
}
func (r *CloudVoiceWorkflowMappedRequest) WorkflowType() string {
	if r == nil {
		return ""
	}
	return r.workflowType
}
func (r *CloudVoiceWorkflowMappedRequest) WorkflowModelID() string {
	if r == nil {
		return ""
	}
	return r.workflowModelID
}
func (r *CloudVoiceWorkflowMappedRequest) ModelID() string {
	if r == nil {
		return ""
	}
	return r.modelID
}
func (r *CloudVoiceWorkflowMappedRequest) Payload() map[string]any {
	if r == nil || r.payload == nil {
		return nil
	}
	cloned, _ := proto.Clone(r.payload).(*structpb.Struct)
	return cloned.AsMap()
}
func (r *CloudVoiceWorkflowMappedRequest) Extensions() map[string]any {
	if r == nil || r.extensions == nil {
		return nil
	}
	cloned, _ := proto.Clone(r.extensions).(*structpb.Struct)
	return cloned.AsMap()
}

// CloudVoiceDeleteMappedRequest is an immutable exact-dialect lifecycle
// request for one provider-persistent voice handle.
type CloudVoiceDeleteMappedRequest struct {
	provider         string
	adapter          string
	providerVoiceRef string
}

func (r *CloudVoiceDeleteMappedRequest) Provider() string {
	if r == nil {
		return ""
	}
	return r.provider
}
func (r *CloudVoiceDeleteMappedRequest) Adapter() string {
	if r == nil {
		return ""
	}
	return r.adapter
}
func (r *CloudVoiceDeleteMappedRequest) ProviderVoiceRef() string {
	if r == nil {
		return ""
	}
	return r.providerVoiceRef
}

// CloudVoiceWorkflowTransportResponse is the credential-free Host carrier.
type CloudVoiceWorkflowTransportResponse struct {
	ProviderVoiceRef string
	Metadata         *structpb.Struct
	Usage            *runtimev1.UsageStats
	ExpiresAt        *timestamppb.Timestamp
	PreviewAudio     []byte
	PreviewMime      string
}

// CloudVoiceWorkflowResult is the Driver-normalized voice asset result.
type CloudVoiceWorkflowResult struct {
	ProviderVoiceRef string
	Metadata         map[string]any
	Usage            *runtimev1.UsageStats
	ExpiresAt        *timestamppb.Timestamp
	PreviewAudio     []byte
	PreviewMime      string
}

// CloudMediaDriver owns the four r051 layers for one provider dialect:
// target/config validation, request mapping, stream/response normalization,
// and reason-code normalization. Route, Host lifecycle, and fallback
// are deliberately absent.
type CloudMediaDriver interface {
	ValidateTarget(Identity, *structpb.Struct, string) (CloudMediaTarget, error)
	MapRequest(CloudMediaTarget, *runtimev1.SubmitScenarioJobRequest, *structpb.Struct, CloudMediaStreamMode) (*CloudMediaMappedRequest, error)
	MapVoiceWorkflowRequest(CloudMediaTarget, *runtimev1.SubmitScenarioJobRequest, *structpb.Struct, CloudVoiceWorkflowConfig) (*CloudVoiceWorkflowMappedRequest, error)
	MapVoiceDeleteRequest(CloudMediaTarget, string, string) (*CloudVoiceDeleteMappedRequest, error)
	MapVoiceInspectRequest(CloudMediaTarget, string) (*CloudVoiceInspectionMappedRequest, error)
	NormalizeStreamChunk(CloudMediaStreamChunk) (CloudMediaStreamChunk, error)
	NormalizeResponse(CloudMediaTransportResponse) (CloudMediaResult, error)
	NormalizeVoiceWorkflowResponse(CloudVoiceWorkflowTransportResponse) (CloudVoiceWorkflowResult, error)
	NormalizeReason(CloudMediaTarget, error) error
	NormalizeVoiceDeleteReason(CloudMediaTarget, error) error
}

// CloudMediaRegistry resolves an admitted existing provider dialect. It never
// sees Connector custody and cannot become an account or route selector.
type CloudMediaRegistry struct {
	drivers map[string]CloudMediaDriver
}

func NewProductionCloudMediaRegistry() *CloudMediaRegistry {
	drivers := make(map[string]CloudMediaDriver)
	for providerID, record := range providerregistry.Records {
		if record.RuntimePlane != "remote" || !providerSupportsAnyCloudMedia(record) {
			continue
		}
		drivers[providerID] = providerCloudMediaDriver{provider: providerID}
	}
	return &CloudMediaRegistry{drivers: drivers}
}

func providerSupportsAnyCloudMedia(record providerregistry.ProviderRecord) bool {
	return record.SupportsImage || record.SupportsVideo || record.SupportsTTS || record.SupportsSTT ||
		record.SupportsMusic || record.SupportsVoiceReferenceAudio || record.SupportsVoiceTextDescription || (record.ID == "worldlabs" || record.ID == "spaitial")
}

// Resolve validates an exact target through one provider Driver. Provider is
// Driver configuration, not a Connector-derived routing choice.
func (r *CloudMediaRegistry) Resolve(identity Identity, rawTarget *structpb.Struct, capabilityContract string) (CloudMediaDriver, CloudMediaTarget, error) {
	provider, ok := exactCloudTargetText(rawTarget, "provider")
	if !ok || r == nil {
		return nil, CloudMediaTarget{}, cloudInvocationError(CloudInvocationFailureTarget, fmt.Errorf("cloud media provider target is required"))
	}
	driver := r.drivers[provider]
	if driver == nil {
		return nil, CloudMediaTarget{}, cloudInvocationError(CloudInvocationFailureTarget, fmt.Errorf("cloud media provider %q has no admitted Driver", provider))
	}
	target, err := driver.ValidateTarget(identity, rawTarget, capabilityContract)
	if err != nil {
		return nil, CloudMediaTarget{}, err
	}
	return driver, target, nil
}

type providerCloudMediaDriver struct {
	provider string
}

func (d providerCloudMediaDriver) ValidateTarget(identity Identity, raw *structpb.Struct, capabilityContract string) (CloudMediaTarget, error) {
	capabilityContract = strings.TrimSpace(capabilityContract)
	if !exactCloudIdentity(identity) {
		return CloudMediaTarget{}, cloudInvocationError(CloudInvocationFailureTarget, fmt.Errorf("cloud implementation identity is incomplete"))
	}
	if raw == nil || len(raw.GetFields()) == 0 || capabilityContract == "" {
		return CloudMediaTarget{}, cloudInvocationError(CloudInvocationFailureTarget, fmt.Errorf("provider media target is required"))
	}
	for key := range raw.GetFields() {
		switch key {
		case "provider", "providerModelId", "remoteModelCatalogId", "region":
		default:
			return CloudMediaTarget{}, cloudInvocationError(CloudInvocationFailureTarget, fmt.Errorf("media target field %q is unsupported", key))
		}
	}
	provider, ok := exactCloudTargetText(raw, "provider")
	if !ok || provider != d.provider {
		return CloudMediaTarget{}, cloudInvocationError(CloudInvocationFailureTarget, fmt.Errorf("provider target does not match Driver"))
	}
	record, ok := providerregistry.Lookup(provider)
	if !ok || !cloudMediaCapabilitySupported(record, capabilityContract) || cloudMediaAdapterFor(provider, capabilityContract) == "" {
		return CloudMediaTarget{}, cloudInvocationError(CloudInvocationFailureTarget, fmt.Errorf("provider %q does not implement %s", provider, capabilityContract))
	}
	providerModelID, ok := exactCloudTargetText(raw, "providerModelId")
	if !ok {
		return CloudMediaTarget{}, cloudInvocationError(CloudInvocationFailureTarget, fmt.Errorf("provider model identity is required"))
	}
	if provider == "spaitial" && providerModelID != "echo-2" {
		return CloudMediaTarget{}, grpcerr.WithReasonCode(codes.NotFound, runtimev1.ReasonCode_AI_MODEL_NOT_FOUND)
	}
	remoteModelCatalogID, ok := exactCloudTargetText(raw, "remoteModelCatalogId")
	if !ok {
		return CloudMediaTarget{}, cloudInvocationError(CloudInvocationFailureTarget, fmt.Errorf("remote model catalog identity is required"))
	}
	region := ""
	if _, present := raw.GetFields()["region"]; present {
		var valid bool
		region, valid = exactCloudTargetText(raw, "region")
		if !valid {
			return CloudMediaTarget{}, cloudInvocationError(CloudInvocationFailureTarget, fmt.Errorf("provider region is invalid"))
		}
	}
	return CloudMediaTarget{
		provider:             provider,
		providerModelID:      providerModelID,
		remoteModelCatalogID: remoteModelCatalogID,
		region:               region,
		capabilityContract:   capabilityContract,
	}, nil
}

func cloudMediaCapabilitySupported(record providerregistry.ProviderRecord, capability string) bool {
	switch strings.TrimSpace(capability) {
	case "image.generate":
		return record.SupportsImage
	case "video.generate":
		return record.SupportsVideo
	case "audio.synthesize":
		return record.SupportsTTS
	case "audio.transcribe":
		return record.SupportsSTT
	case "music.generate":
		return record.SupportsMusic
	case "audio.sound_effect.generate":
		return record.SupportsSoundEffect
	case "world.generate":
		return (record.ID == "worldlabs" || record.ID == "spaitial")
	case "voice.create":
		return record.SupportsVoiceReferenceAudio || record.SupportsVoiceTextDescription
	case "voice_asset.delete":
		return cloudVoiceDeleteAdapter(record.ID) != ""
	default:
		return false
	}
}

func (d providerCloudMediaDriver) MapRequest(target CloudMediaTarget, request *runtimev1.SubmitScenarioJobRequest, defaults *structpb.Struct, streamMode CloudMediaStreamMode) (*CloudMediaMappedRequest, error) {
	if target.provider != d.provider || target.providerModelID == "" || request == nil || request.GetSpec() == nil {
		return nil, cloudInvocationError(CloudInvocationFailureRequest, fmt.Errorf("cloud media request mapping input is incomplete"))
	}
	if scenarioCapabilityContract(request.GetScenarioType()) != target.capabilityContract {
		return nil, cloudInvocationError(CloudInvocationFailureRequest, fmt.Errorf("cloud media request capability does not match target"))
	}
	if streamMode != CloudMediaStreamNone && target.capabilityContract != "audio.synthesize" {
		return nil, cloudInvocationError(CloudInvocationFailureRequest, fmt.Errorf("stream behavior is only valid for audio.synthesize"))
	}
	if streamMode != CloudMediaStreamNone && streamMode != CloudMediaStreamNative && streamMode != CloudMediaStreamSimulated {
		return nil, cloudInvocationError(CloudInvocationFailureRequest, fmt.Errorf("cloud media stream behavior is invalid"))
	}
	mapped, _ := proto.Clone(request).(*runtimev1.SubmitScenarioJobRequest)
	if mapped == nil {
		return nil, cloudInvocationError(CloudInvocationFailureRequest, fmt.Errorf("clone cloud media request"))
	}
	if err := applyCloudMediaDefaults(mapped, defaults); err != nil {
		return nil, err
	}
	if err := validateCloudMediaMappedRequest(mapped); err != nil {
		return nil, err
	}
	if spec := mapped.GetSpec().GetImageGenerate(); len(spec.GetReferenceImageArtifactIds()) > 0 && d.provider != "gemini" {
		return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED)
	}
	if d.provider == "google_cloud_tts" {
		if err := validateGoogleCloudTTSRequest(mapped, target.providerModelID, streamMode); err != nil {
			return nil, err
		}
	}
	if d.provider == "openrouter" {
		if err := validateOpenRouterMedia(mapped, target.providerModelID, streamMode); err != nil {
			return nil, err
		}
	}
	if d.provider == "together" {
		if err := validateTogetherMedia(mapped, target.providerModelID, streamMode); err != nil {
			return nil, err
		}
	}
	if d.provider == "siliconflow" {
		if err := validateSiliconFlowMedia(mapped, target.providerModelID, streamMode); err != nil {
			return nil, err
		}
	}
	if d.provider == "kling" {
		if err := validateKlingMedia(mapped, target.providerModelID, streamMode); err != nil {
			return nil, err
		}
	}
	if d.provider == "pika" {
		if err := validatePikaVideo(mapped, target.providerModelID, streamMode); err != nil {
			return nil, err
		}
	}
	if d.provider == "runway" {
		if err := validateRunwayVideo(mapped, target.providerModelID, streamMode); err != nil {
			return nil, err
		}
	}
	if d.provider == "aws_polly" {
		if err := validatePollySpeechRequest(mapped, target.providerModelID, streamMode); err != nil {
			return nil, err
		}
	}
	if d.provider == "azure_speech" {
		if err := validateAzureSpeechRequest(mapped, target.providerModelID, streamMode); err != nil {
			return nil, err
		}
	}
	if d.provider == "groq" {
		switch target.capabilityContract {
		case "audio.synthesize":
			if err := validateGroqSpeechRequest(mapped, target.providerModelID, streamMode); err != nil {
				return nil, err
			}
		case "audio.transcribe":
			if err := validateGroqTranscribeRequest(mapped, target.providerModelID); err != nil {
				return nil, err
			}
		}
	}
	if spec := mapped.GetSpec().GetImageGenerate(); spec != nil && ImageHasExtendedControls(spec) && !SupportsGPTImageOwnedInputs(d.provider, target.providerModelID) && d.provider != "stability" && !(d.provider == "openrouter" && IsOpenRouterImageModel(target.providerModelID)) && !(d.provider == "together" && IsTogetherImageModel(target.providerModelID)) && !(d.provider == "luma" && IsLumaUniImageModel(target.providerModelID)) && !(d.provider == "volcengine" && IsSeedreamImageModel(target.providerModelID)) && !(d.provider == "dashscope" && target.providerModelID == DashscopeZImageTurbo) {
		return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED)
	}
	for _, item := range mapped.GetSpec().GetVideoGenerate().GetContent() {
		if item.GetType() == runtimev1.VideoContentType_VIDEO_CONTENT_TYPE_ARTIFACT_REF && !SupportsCloudVideoArtifacts(d.provider, target.providerModelID) {
			return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED)
		}
	}
	if mapped.GetScenarioType() == runtimev1.ScenarioType_SCENARIO_TYPE_MUSIC_GENERATE && cloudMusicReferenceRequested(mapped) && d.provider != "stability" && !(d.provider == "gemini" && (target.providerModelID == geminiLyriaClipModel || target.providerModelID == geminiLyria35Model)) {
		return nil, cloudInvocationError(CloudInvocationFailureRequest, fmt.Errorf("provider does not support music iteration mapping"))
	}
	if spec := mapped.GetSpec().GetImageGenerate(); spec != nil && strings.TrimSpace(spec.GetReferenceImageArtifactId()) != "" {
		if (d.provider != "gemini" && !(d.provider == "openrouter" && IsOpenRouterImageModel(target.providerModelID)) && !(d.provider == "xai" && target.providerModelID == XAIImage2Model) && !(d.provider == "flux" && IsFlux3ImageModel(target.providerModelID)) && !(d.provider == "ideogram" && target.providerModelID == Ideogram45Model) && !(d.provider == "stability" && StabilityImageReferenceSupported(target.providerModelID)) && !SupportsGPTImageOwnedInputs(d.provider, target.providerModelID) && !(d.provider == "luma" && IsLumaUniImageModel(target.providerModelID)) && !(d.provider == "siliconflow" && target.providerModelID == SiliconFlowImageEditModel) && !(d.provider == "kling" && IsKlingImageModel(target.providerModelID)) && !(d.provider == "volcengine" && IsSeedreamImageModel(target.providerModelID))) || len(spec.GetReferenceImages()) != 0 {
			return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED)
		}
	}
	if d.provider == "ideogram" && target.providerModelID == Ideogram45Model && target.capabilityContract == "image.generate" {
		if len(mapped.GetExtensions()) > 0 {
			return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED)
		}
		if err := ValidateIdeogram45Request(mapped.GetSpec().GetImageGenerate()); err != nil {
			return nil, err
		}
	}
	if d.provider == "ideogram" && target.providerModelID != Ideogram45Model && target.capabilityContract == "image.generate" {
		if len(mapped.GetExtensions()) > 0 {
			return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED)
		}
		if err := ValidateIdeogramGenerationRequest(mapped.GetSpec().GetImageGenerate(), target.providerModelID); err != nil {
			return nil, err
		}
	}
	if d.provider == "flux" && target.capabilityContract == "image.generate" && IsFlux3ImageModel(target.providerModelID) {
		if len(mapped.GetExtensions()) > 0 {
			return nil, flux3Unsupported()
		}
		if err := ValidateFlux3ImageRequest(mapped.GetSpec().GetImageGenerate(), target.providerModelID); err != nil {
			return nil, err
		}
	}
	if d.provider == "flux" && target.capabilityContract == "video.generate" {
		if target.providerModelID != "flux-3-video" {
			return nil, flux3Unsupported()
		}
		if err := ValidateFlux3VideoRequest(mapped); err != nil {
			return nil, err
		}
	}
	if d.provider == "gemini" && target.capabilityContract == "image.generate" {
		if err := validateGeminiImageRequest(mapped.GetSpec().GetImageGenerate(), target.providerModelID); err != nil {
			return nil, err
		}
	}
	if d.provider == "dashscope" && target.capabilityContract == "image.generate" && target.providerModelID == DashscopeZImageTurbo {
		if err := validateDashscopeZImage(mapped); err != nil {
			return nil, err
		}
	}
	if d.provider == "dashscope" && target.capabilityContract == "image.generate" && isDashscopeQwen3ImageModel(target.providerModelID) {
		if err := validateDashscopeQwen3ImageRequest(mapped.GetSpec().GetImageGenerate()); err != nil {
			return nil, err
		}
	}
	if d.provider == "gemini" && target.capabilityContract == "video.generate" {
		if err := validateGeminiOmniVideoRequest(mapped, target.providerModelID); err != nil {
			return nil, err
		}
	}
	if d.provider == "dashscope" && target.capabilityContract == "video.generate" && IsAlibabaCurrentVideoModel(target.providerModelID) {
		if err := ValidateAlibabaCurrentVideoRequest(mapped, target.providerModelID); err != nil {
			return nil, err
		}
	}
	if d.provider == "volcengine" && target.capabilityContract == "image.generate" {
		if err := validateSeedreamImageRequest(mapped, target.providerModelID); err != nil {
			return nil, err
		}
	}
	if d.provider == "volcengine" && target.capabilityContract == "video.generate" {
		if err := ValidateCurrentSeedanceVideoRequest(mapped, target.providerModelID); err != nil {
			return nil, err
		}
	}
	adapter := cloudMediaAdapterFor(d.provider, target.capabilityContract)
	if d.provider == "xai" {
		if target.capabilityContract == "audio.synthesize" {
			if err := validateXAISpeechRequest(mapped, target.providerModelID, streamMode); err != nil {
				return nil, err
			}
		}
		if target.capabilityContract == "audio.transcribe" {
			if err := validateXAITranscribeRequest(mapped, target.providerModelID); err != nil {
				return nil, err
			}
		}
		if target.capabilityContract == "image.generate" {
			if err := validateXAIImageRequest(mapped, target.providerModelID); err != nil {
				return nil, err
			}
		}
		if target.capabilityContract == "video.generate" {
			if err := validateXAIVideoRequest(mapped, target.providerModelID); err != nil {
				return nil, err
			}
		}
	}
	if d.provider == "mistral" {
		if target.capabilityContract == "audio.transcribe" {
			if err := validateMistralTranscribeRequest(mapped, target.providerModelID); err != nil {
				return nil, err
			}
			adapter = CloudMediaAdapterMistralTranscribe
		}
		if target.capabilityContract == "audio.synthesize" {
			if err := validateMistralSpeechRequest(mapped, target.providerModelID, streamMode); err != nil {
				return nil, err
			}
			adapter = CloudMediaAdapterMistralSpeech
		}
	}
	if d.provider == "stability" {
		var err error
		switch target.capabilityContract {
		case "image.generate":
			err = validateStabilityImageRequest(mapped, target.providerModelID)
		case "music.generate":
			err = validateStabilityMusicRequest(mapped, target.providerModelID)
		}
		if err != nil {
			return nil, err
		}
	}
	if d.provider == "luma" && target.capabilityContract == "image.generate" {
		if !IsLumaUniImageModel(target.providerModelID) {
			return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED)
		}
		if err := normalizeLumaUniImageRequest(mapped); err != nil {
			return nil, err
		}
		adapter = CloudMediaAdapterLumaUniImage
	}
	if d.provider == "luma" && target.providerModelID == LumaRay32Model && target.capabilityContract == "video.generate" {
		if err := normalizeLumaRay32Request(mapped); err != nil {
			return nil, err
		}
		adapter = CloudMediaAdapterLumaRay32
	}
	if d.provider == "minimax" && target.capabilityContract == "video.generate" && IsMiniMaxH3VideoModel(target.providerModelID) {
		if err := normalizeMiniMaxH3VideoRequest(mapped, target.providerModelID); err != nil {
			return nil, err
		}
		adapter = CloudMediaAdapterMiniMaxH3Video
	}
	if d.provider == "elevenlabs" && target.capabilityContract == "audio.synthesize" && (target.providerModelID == "eleven_v4" || target.providerModelID == "eleven_v4_turbo") {
		if err := validateElevenV4Request(mapped, target.providerModelID, streamMode); err != nil {
			return nil, err
		}
	}
	if d.provider == "fish_audio" && target.capabilityContract == "audio.synthesize" && (target.providerModelID == "s2.1-pro" || target.providerModelID == "s2.1-pro-free") {
		if err := validateFishS21Request(mapped, streamMode); err != nil {
			return nil, err
		}
	}
	if target.capabilityContract == "audio.sound_effect.generate" && d.provider == "elevenlabs" {
		spec := mapped.GetSpec().GetSoundEffectGenerate()
		if target.providerModelID != "eleven_text_to_sound_v2" || spec == nil || len(mapped.GetExtensions()) != 0 ||
			(spec.DurationSeconds != nil && !(spec.GetDurationSeconds() >= 0.5 && spec.GetDurationSeconds() <= 30)) {
			return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED)
		}
	}
	if d.provider == "elevenlabs" && target.capabilityContract == "music.generate" {
		if err := validateElevenLabsMusicRequest(mapped, target.providerModelID); err != nil {
			return nil, err
		}
	}
	if d.provider == "loudly" && target.capabilityContract == "music.generate" {
		if err := validateLoudlyMusicRequest(mapped, target.providerModelID); err != nil {
			return nil, err
		}
	}
	if d.provider == "mubert" && target.capabilityContract == "music.generate" {
		if err := validateMubertMusicRequest(mapped, target.providerModelID); err != nil {
			return nil, err
		}
	}
	if d.provider == "soundverse" && target.capabilityContract == "music.generate" {
		if err := validateSoundverseMusicRequest(mapped, target.providerModelID); err != nil {
			return nil, err
		}
	}
	if d.provider == "volcengine_openspeech" {
		if err := validateOpenSpeechMedia(mapped, target.providerModelID, streamMode); err != nil {
			return nil, err
		}
	}
	if d.provider == "minimax" {
		if target.capabilityContract == "audio.synthesize" {
			if err := validateMiniMaxSpeechRequest(mapped, target.providerModelID, streamMode); err != nil {
				return nil, err
			}
			adapter = CloudMediaAdapterMiniMaxSpeech
		}
		if target.capabilityContract == "music.generate" {
			if err := validateMiniMaxMusicRequest(mapped, target.providerModelID); err != nil {
				return nil, err
			}
			adapter = CloudMediaAdapterMiniMaxMusic
		}
	}
	if d.provider == "openai" && target.capabilityContract == "image.generate" && openAIImageModelAdmitted(target.providerModelID) {
		if err := validateOpenAIImageRequest(mapped, target.providerModelID); err != nil {
			return nil, err
		}
		adapter = CloudMediaAdapterOpenAIImages
	}
	if d.provider == "azure" && target.capabilityContract == "image.generate" {
		if err := validateAzureImageRequest(mapped, target.providerModelID); err != nil {
			return nil, err
		}
		adapter = CloudMediaAdapterOpenAIImages
	}
	if d.provider == "gemini" && target.capabilityContract == "audio.synthesize" {
		if err := validateGeminiTTSRequest(mapped, target.providerModelID, streamMode); err != nil {
			return nil, err
		}
		adapter = CloudMediaAdapterGeminiTTSGenerateContent
		if mapped.GetSpec().GetSpeechSynthesize().GetVoiceRef().GetKind() == runtimev1.VoiceReferenceKind_VOICE_REFERENCE_KIND_PROVIDER_VOICE_REF {
			adapter = CloudMediaAdapterGeminiTTSInteractions
		}
	}
	if d.provider == "dashscope" && target.capabilityContract == "audio.synthesize" {
		if err := ValidateCosyVoiceWordRequest(target.providerModelID, mapped.GetSpec().GetSpeechSynthesize()); err != nil {
			return nil, err
		}
		if streamMode != CloudMediaStreamNone && mapped.GetSpec().GetSpeechSynthesize().GetTimingMode() == runtimev1.SpeechTimingMode_SPEECH_TIMING_MODE_WORD {
			return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED)
		}
	}
	if d.provider == "gemini" && target.capabilityContract == "audio.transcribe" && target.providerModelID == geminiInlineTranscribeModel {
		if err := ValidateGeminiInlineTranscribeRequest(mapped, target.providerModelID); err != nil {
			return nil, err
		}
		adapter = CloudMediaAdapterGeminiInteractionsTranscribe
	}
	if d.provider == "gemini" && target.capabilityContract == "music.generate" && target.providerModelID == geminiLyriaClipModel {
		if err := validateGeminiLyriaClipRequest(mapped, target.providerModelID); err != nil {
			return nil, err
		}
		adapter = CloudMediaAdapterGeminiLyriaClipGenerateContent
	}
	if d.provider == "gemini" && target.capabilityContract == "music.generate" && target.providerModelID == geminiLyria35Model {
		if err := validateGeminiLyria35Request(mapped, target.providerModelID); err != nil {
			return nil, err
		}
		adapter = CloudMediaAdapterGeminiLyria35GenerateContent
	}
	// @nimi-authority: rule.nimi.runtime.ai-provider.speech-transcription-result
	if d.provider == "dashscope" && target.capabilityContract == "audio.transcribe" && dashScopeFiniteASRTarget(target.providerModelID) {
		if err := validateDashScopeFiniteASRRequest(mapped.GetSpec().GetSpeechTranscribe(), target.providerModelID); err != nil {
			return nil, err
		}
		adapter = CloudMediaAdapterDashScopeFiniteASR
	}
	if d.provider == "dashscope" && target.capabilityContract == "audio.transcribe" && target.providerModelID == dashscopeQwenAudio31ASRModel {
		if err := validateDashscopeQwenAudio31InlineTranscribeRequest(mapped, streamMode); err != nil {
			return nil, err
		}
		adapter = CloudMediaAdapterDashScopeQwenAudio31ASR
	}
	if d.provider == "openai" && target.capabilityContract == "audio.synthesize" && openAISpeechVoices[target.providerModelID] != nil {
		if err := validateOpenAISpeechRequest(mapped, target.providerModelID, streamMode); err != nil {
			return nil, err
		}
		adapter = CloudMediaAdapterOpenAISpeech
	}
	if d.provider == "openai" && target.capabilityContract == "audio.transcribe" && openAITranscribeModels[target.providerModelID] {
		if err := validateOpenAITranscribeRequest(mapped, target.providerModelID); err != nil {
			return nil, err
		}
		adapter = CloudMediaAdapterOpenAITranscriptions
	}
	if adapter == "" {
		return nil, cloudInvocationError(CloudInvocationFailureTarget, fmt.Errorf("provider %q has no %s transport dialect", d.provider, target.capabilityContract))
	}
	return &CloudMediaMappedRequest{
		providerModelID: target.providerModelID,
		adapter:         adapter,
		request:         mapped,
		streamMode:      streamMode,
	}, nil
}

func (d providerCloudMediaDriver) MapVoiceWorkflowRequest(
	target CloudMediaTarget,
	request *runtimev1.SubmitScenarioJobRequest,
	defaults *structpb.Struct,
	config CloudVoiceWorkflowConfig,
) (*CloudVoiceWorkflowMappedRequest, error) {
	if target.provider != d.provider || target.providerModelID == "" || request == nil || request.GetSpec() == nil ||
		target.capabilityContract != "voice.create" ||
		scenarioCapabilityContract(request.GetScenarioType()) != target.capabilityContract {
		return nil, cloudInvocationError(CloudInvocationFailureRequest, fmt.Errorf("cloud voice workflow request mapping input is incomplete"))
	}
	if defaults != nil && len(defaults.GetFields()) > 0 {
		return nil, cloudInvocationError(CloudInvocationFailureRequest, fmt.Errorf("cloud voice workflow defaults are unsupported"))
	}
	if err := validateCloudMediaMappedRequest(request); err != nil {
		return nil, err
	}
	workflowType := strings.TrimSpace(config.WorkflowType)
	workflowModelID := strings.TrimSpace(config.WorkflowModelID)
	catalogModelID := strings.TrimSpace(config.CatalogModelID)
	if workflowType == "" || workflowModelID == "" || catalogModelID == "" {
		return nil, cloudInvocationError(CloudInvocationFailureTarget, fmt.Errorf("cloud voice workflow configuration is incomplete"))
	}
	payload := map[string]any{
		"workflow_model_id": workflowModelID,
		"creation_source":   workflowType,
	}
	var extensions *structpb.Struct
	if config.Extensions != nil && len(config.Extensions.GetFields()) > 0 {
		extensions, _ = proto.Clone(config.Extensions).(*structpb.Struct)
		payload["extensions"] = extensions.AsMap()
	}
	spec := request.GetSpec().GetVoiceCreate()
	if spec == nil {
		return nil, cloudInvocationError(CloudInvocationFailureRequest, fmt.Errorf("cloud voice creation spec is missing"))
	}
	if target.provider == "mistral" {
		if err := validateMistralVoiceCreate(target, request, config); err != nil {
			return nil, err
		}
	}
	if target.provider == "gemini" {
		input := spec.GetTextDescription()
		if target.providerModelID != "gemini-3.8-flash-tts" || catalogModelID != target.providerModelID || workflowModelID != target.providerModelID || workflowType != "text_description" || input == nil || strings.TrimSpace(input.GetInstructionText()) == "" || strings.TrimSpace(input.GetPreviewText()) != "" || extensions != nil {
			return nil, cloudInvocationError(CloudInvocationFailureRequest, fmt.Errorf("Gemini voice design requires the admitted text description without preview text or extensions"))
		}
	}
	switch source := spec.GetSource().(type) {
	case *runtimev1.VoiceCreateScenarioSpec_ReferenceAudio:
		input := source.ReferenceAudio
		preferredName := strings.TrimSpace(input.GetPreferredName())
		if preferredName == "" {
			preferredName = "nimi-voice-" + strings.ToLower(ulid.Make().String())
		}
		languageHints := make([]any, 0, len(input.GetLanguageHints()))
		for _, hint := range input.GetLanguageHints() {
			languageHints = append(languageHints, strings.TrimSpace(hint))
		}
		inputPayload := map[string]any{
			"reference_audio_uri":  strings.TrimSpace(input.GetReferenceAudioUri()),
			"reference_audio_mime": strings.TrimSpace(input.GetReferenceAudioMime()),
			"language_hints":       languageHints,
			"preferred_name":       preferredName,
			"text":                 strings.TrimSpace(input.GetText()),
		}
		if len(input.GetReferenceAudioBytes()) > 0 {
			inputPayload["reference_audio_base64"] = base64.StdEncoding.EncodeToString(input.GetReferenceAudioBytes())
		}
		payload["target_model_id"] = strings.TrimSpace(spec.GetTargetModelId())
		payload["input"] = inputPayload
	case *runtimev1.VoiceCreateScenarioSpec_TextDescription:
		input := source.TextDescription
		preferredName := strings.TrimSpace(input.GetPreferredName())
		if preferredName == "" {
			preferredName = "nimi-voice-" + strings.ToLower(ulid.Make().String())
		}
		payload["target_model_id"] = strings.TrimSpace(spec.GetTargetModelId())
		payload["input"] = map[string]any{
			"instruction_text": strings.TrimSpace(input.GetInstructionText()),
			"preview_text":     strings.TrimSpace(input.GetPreviewText()),
			"language":         strings.TrimSpace(input.GetLanguage()),
			"preferred_name":   preferredName,
		}
	default:
		return nil, cloudInvocationError(CloudInvocationFailureRequest, fmt.Errorf("cloud voice workflow scenario is unsupported"))
	}
	payloadStruct, err := structpb.NewStruct(payload)
	if err != nil {
		return nil, cloudInvocationError(CloudInvocationFailureRequest, fmt.Errorf("map cloud voice workflow request: %w", err))
	}
	adapter := cloudMediaAdapterFor(target.provider, target.capabilityContract)
	if adapter == "" {
		return nil, cloudInvocationError(CloudInvocationFailureTarget, fmt.Errorf("provider has no voice workflow transport dialect"))
	}
	return &CloudVoiceWorkflowMappedRequest{
		provider:        target.provider,
		adapter:         adapter,
		workflowType:    workflowType,
		workflowModelID: workflowModelID,
		modelID:         catalogModelID,
		payload:         payloadStruct,
		extensions:      extensions,
	}, nil
}

func (d providerCloudMediaDriver) MapVoiceDeleteRequest(target CloudMediaTarget, providerVoiceRef string, workflowModelID string) (*CloudVoiceDeleteMappedRequest, error) {
	providerVoiceRef = strings.TrimSpace(providerVoiceRef)
	if target.provider != d.provider || !cloudVoiceDeleteSourceCapability(target.capabilityContract) || providerVoiceRef == "" {
		return nil, cloudInvocationError(CloudInvocationFailureRequest, fmt.Errorf("cloud voice delete request mapping input is invalid"))
	}
	adapter := cloudVoiceDeleteAdapter(d.provider)
	if d.provider == "mistral" && (target.ProviderModelID() != MistralVoxtralTTS3 || workflowModelID != MistralVoiceWorkflow || !ValidMistralVoiceID(providerVoiceRef)) {
		return nil, cloudInvocationError(CloudInvocationFailureTarget, fmt.Errorf("Mistral voice delete requires its captured creation target and voice identity"))
	}
	if d.provider == "dashscope" {
		adapter = dashScopeVoiceDeleteAdapter(target.ProviderModelID(), workflowModelID)
	}
	if adapter == "" {
		return nil, cloudInvocationError(CloudInvocationFailureTarget, fmt.Errorf("provider has no voice delete transport dialect"))
	}
	return &CloudVoiceDeleteMappedRequest{provider: d.provider, adapter: adapter, providerVoiceRef: providerVoiceRef}, nil
}

func cloudVoiceDeleteSourceCapability(capability string) bool {
	return capability == "voice_asset.delete" || capability == "voice.create"
}

func scenarioCapabilityContract(scenarioType runtimev1.ScenarioType) string {
	switch scenarioType {
	case runtimev1.ScenarioType_SCENARIO_TYPE_IMAGE_GENERATE:
		return "image.generate"
	case runtimev1.ScenarioType_SCENARIO_TYPE_VIDEO_GENERATE:
		return "video.generate"
	case runtimev1.ScenarioType_SCENARIO_TYPE_SPEECH_SYNTHESIZE:
		return "audio.synthesize"
	case runtimev1.ScenarioType_SCENARIO_TYPE_SPEECH_TRANSCRIBE:
		return "audio.transcribe"
	case runtimev1.ScenarioType_SCENARIO_TYPE_MUSIC_GENERATE:
		return "music.generate"
	case runtimev1.ScenarioType_SCENARIO_TYPE_SOUND_EFFECT_GENERATE:
		return "audio.sound_effect.generate"
	case runtimev1.ScenarioType_SCENARIO_TYPE_WORLD_GENERATE:
		return "world.generate"
	case runtimev1.ScenarioType_SCENARIO_TYPE_VOICE_CREATE:
		return "voice.create"
	default:
		return ""
	}
}

// ResolveCloudMediaAdapter exposes Driver-owned dialect resolution to bounded
// diagnostics and tests. MapRequest additionally resolves exact model-specific
// dialects; provider-level support alone does not establish target behavior.
func ResolveCloudMediaAdapter(provider string, capability string) string {
	return cloudMediaAdapterFor(provider, capability)
}

func cloudMediaAdapterFor(provider string, capability string) string {
	provider = strings.ToLower(strings.TrimSpace(provider))
	record, ok := providerregistry.Lookup(provider)
	if !ok || !cloudMediaCapabilitySupported(record, capability) {
		return ""
	}
	if capability == "voice_asset.delete" {
		return cloudVoiceDeleteAdapter(provider)
	}
	if capability == "voice.create" {
		switch provider {
		case "mistral":
			return CloudMediaAdapterMistralVoiceWorkflow
		case "dashscope":
			return CloudMediaAdapterDashScopeVoiceWorkflow
		case "elevenlabs":
			return CloudMediaAdapterElevenLabsVoiceWorkflow
		case "fish_audio":
			return CloudMediaAdapterFishAudioVoiceWorkflow
		case "mimo":
			return CloudMediaAdapterMimoVoiceWorkflow
		case "stepfun":
			return CloudMediaAdapterStepFunVoiceWorkflow
		case "gemini":
			return CloudMediaAdapterGeminiVoiceWorkflow
		default:
			return ""
		}
	}
	switch provider {
	case "siliconflow":
		switch capability {
		case "image.generate":
			return CloudMediaAdapterSiliconFlowImage
		case "audio.synthesize":
			return CloudMediaAdapterSiliconFlowSpeech
		case "audio.transcribe":
			return CloudMediaAdapterSiliconFlowTranscribe
		}
	case "together":
		switch capability {
		case "image.generate":
			return CloudMediaAdapterTogetherImage
		case "video.generate":
			return CloudMediaAdapterTogetherVideo
		case "audio.synthesize":
			return CloudMediaAdapterTogetherSpeech
		case "audio.transcribe":
			return CloudMediaAdapterTogetherTranscribe
		}
	case "openrouter":
		switch capability {
		case "image.generate":
			return CloudMediaAdapterOpenRouterImage
		case "video.generate":
			return CloudMediaAdapterOpenRouterVideo
		case "audio.synthesize":
			return CloudMediaAdapterOpenRouterSpeech
		case "audio.transcribe":
			return CloudMediaAdapterOpenRouterTranscribe
		}
	case "xai":
		if capability == "audio.synthesize" {
			return CloudMediaAdapterXAISpeech
		}
		if capability == "audio.transcribe" {
			return CloudMediaAdapterXAITranscribe
		}
		if capability == "image.generate" {
			return CloudMediaAdapterXAIImage
		}
		if capability == "video.generate" {
			return CloudMediaAdapterXAIVideo
		}
		return ""
	case "volcengine_openspeech":
		if capability == "audio.synthesize" || capability == "audio.transcribe" {
			return CloudMediaAdapterBytedanceOpenSpeech
		}
	case "volcengine":
		if capability == "image.generate" {
			return CloudMediaAdapterSeedreamImage
		}
		if capability == "video.generate" {
			return CloudMediaAdapterBytedanceARKTask
		}
	case "dashscope":
		switch capability {
		case "image.generate", "video.generate", "audio.synthesize":
			return CloudMediaAdapterAlibabaNative
		case "audio.transcribe":
			return CloudMediaAdapterDashScopeChatSTT
		}
	case "gemini":
		switch capability {
		case "video.generate":
			return CloudMediaAdapterGeminiOmniVideo
		case "image.generate", "audio.synthesize":
			return CloudMediaAdapterGeminiOperation
		case "audio.transcribe":
			return CloudMediaAdapterGeminiChatSTT
		}
	case "mimo":
		if capability == "audio.synthesize" {
			return CloudMediaAdapterMimoChatTTS
		}
		if capability == "audio.transcribe" {
			return CloudMediaAdapterMimoChatSTT
		}
	case "minimax":
		return CloudMediaAdapterMiniMaxTask
	case "glm":
		if capability == "video.generate" {
			return CloudMediaAdapterGLMTask
		}
		return CloudMediaAdapterGLMNative
	case "kimi":
		if capability == "image.generate" {
			return CloudMediaAdapterKimiChatMultimodal
		}
	case "elevenlabs":
		if capability == "audio.sound_effect.generate" {
			return CloudMediaAdapterElevenLabsSoundEffect
		}
		if capability == "music.generate" {
			return CloudMediaAdapterElevenLabsMusic
		}
		if capability == "audio.synthesize" {
			return CloudMediaAdapterElevenLabsNative
		}
		return ""
	case "fish_audio":
		return CloudMediaAdapterFishAudioNative
	case "aws_polly":
		return CloudMediaAdapterAWSPollyNative
	case "groq":
		if capability == "audio.synthesize" {
			return CloudMediaAdapterGroqSpeech
		}
		if capability == "audio.transcribe" {
			return CloudMediaAdapterGroqTranscribe
		}
		return ""
	case "azure_speech":
		return CloudMediaAdapterAzureSpeechNative
	case "google_cloud_tts":
		return CloudMediaAdapterGoogleCloudTTS
	case "flux":
		return CloudMediaAdapterFluxNative
	case "ideogram":
		return CloudMediaAdapterIdeogramNative
	case "stability":
		if capability == "music.generate" {
			return CloudMediaAdapterStabilityMusic
		}
		return CloudMediaAdapterStabilityNative
	case "kling":
		return CloudMediaAdapterKlingTask
	case "luma":
		return CloudMediaAdapterLumaTask
	case "pika":
		return CloudMediaAdapterPikaTask
	case "runway":
		return CloudMediaAdapterRunwayTask
	case "stepfun":
		return CloudMediaAdapterStepFunNative
	case "soundverse":
		return CloudMediaAdapterSoundverseMusic
	case "mubert":
		return CloudMediaAdapterMubertMusic
	case "loudly":
		return CloudMediaAdapterLoudlyMusic
	case "worldlabs":
		return CloudMediaAdapterWorldLabsNative
	case "spaitial":
		return CloudMediaAdapterSpaitialNative
	}
	return CloudMediaAdapterOpenAICompat
}

// CloudVoiceDeleteSupported reports Driver admission for provider-persistent
// voice deletion without exposing provider routing to a service or Host.
func CloudVoiceDeleteSupported(provider string) bool {
	return cloudVoiceDeleteAdapter(provider) != ""
}

func cloudVoiceDeleteAdapter(provider string) string {
	switch strings.ToLower(strings.TrimSpace(provider)) {
	case "mistral":
		return CloudMediaAdapterMistralVoiceDelete
	case "elevenlabs":
		return CloudMediaAdapterElevenLabsVoiceDelete
	case "fish_audio":
		return CloudMediaAdapterFishAudioVoiceDelete
	case "dashscope":
		return CloudMediaAdapterDashScopeVoiceDelete
	case "gemini":
		return CloudMediaAdapterGeminiVoiceDelete
	default:
		return ""
	}
}

// @nimi-authority: rule.nimi.runtime.model-catalog.r029
// Deletion uses the creation target captured with the asset, never the current
// catalog, current synthesis selection, or a guess from the opaque handle.
func dashScopeVoiceDeleteAdapter(model string, workflow string) string {
	switch model {
	case "qwen3-tts-vc", "qwen3-tts-vc-2026-01-22", "qwen3-tts-vc-realtime-2026-01-15":
		if workflow == "qwen-voice-enrollment" {
			return CloudMediaAdapterQwenCloneVoiceDelete
		}
	case "qwen3-tts-vd", "qwen3-tts-vd-2026-01-26", "qwen3-tts-vd-realtime-2026-01-15":
		if workflow == "qwen-voice-design" {
			return CloudMediaAdapterQwenDesignVoiceDelete
		}
	case "qwen-audio-3.0-tts-plus", "qwen-audio-3.0-tts-flash":
		if workflow == "voice-enrollment-qwen-audio-clone" || workflow == "voice-enrollment-design" {
			return CloudMediaAdapterDashScopeVoiceDelete
		}
	case "cosyvoice-v3.5-plus", "cosyvoice-v3.5-flash", "cosyvoice-v3-plus", "cosyvoice-v3-flash":
		if workflow == "voice-enrollment-clone" || workflow == "voice-enrollment-design" {
			return CloudMediaAdapterDashScopeVoiceDelete
		}
	}
	return ""
}

func (providerCloudMediaDriver) NormalizeStreamChunk(chunk CloudMediaStreamChunk) (CloudMediaStreamChunk, error) {
	if chunk.FailureReason != runtimev1.ReasonCode_REASON_CODE_UNSPECIFIED {
		return CloudMediaStreamChunk{}, grpcerr.WithReasonCode(mediaReasonGRPCCode(chunk.FailureReason), chunk.FailureReason)
	}
	if len(chunk.Bytes) == 0 {
		return CloudMediaStreamChunk{}, nil
	}
	mimeType := strings.ToLower(strings.TrimSpace(chunk.MIMEType))
	if mimeType != "" && !strings.HasPrefix(mimeType, "audio/") && mimeType != "application/octet-stream" {
		return CloudMediaStreamChunk{}, cloudInvocationError(CloudInvocationFailureResponse, fmt.Errorf("provider stream returned non-audio content"))
	}
	chunk.Bytes = append([]byte(nil), chunk.Bytes...)
	chunk.MIMEType = strings.TrimSpace(chunk.MIMEType)
	return chunk, nil
}

func (providerCloudMediaDriver) NormalizeVoiceWorkflowResponse(response CloudVoiceWorkflowTransportResponse) (CloudVoiceWorkflowResult, error) {
	providerVoiceRef := strings.TrimSpace(response.ProviderVoiceRef)
	if providerVoiceRef == "" {
		return CloudVoiceWorkflowResult{}, cloudInvocationError(CloudInvocationFailureResponse, fmt.Errorf("provider returned no voice reference"))
	}
	metadata := map[string]any{}
	if sanitized := sanitizeCloudMediaMetadata(response.Metadata); sanitized != nil {
		metadata = sanitized.AsMap()
	}
	var usage *runtimev1.UsageStats
	if response.Usage != nil {
		usage, _ = proto.Clone(response.Usage).(*runtimev1.UsageStats)
	}
	var expiresAt *timestamppb.Timestamp
	if response.ExpiresAt != nil {
		if err := response.ExpiresAt.CheckValid(); err != nil {
			return CloudVoiceWorkflowResult{}, cloudInvocationError(CloudInvocationFailureResponse, fmt.Errorf("provider voice expiry is invalid"))
		}
		expiresAt = proto.Clone(response.ExpiresAt).(*timestamppb.Timestamp)
	}
	return CloudVoiceWorkflowResult{
		ProviderVoiceRef: providerVoiceRef,
		Metadata:         metadata,
		Usage:            usage,
		ExpiresAt:        expiresAt, PreviewAudio: append([]byte(nil), response.PreviewAudio...), PreviewMime: response.PreviewMime,
	}, nil
}

func (providerCloudMediaDriver) NormalizeResponse(response CloudMediaTransportResponse) (CloudMediaResult, error) {
	fail := func(err error) (CloudMediaResult, error) {
		closeArtifactBodies(response.ArtifactBodies)
		return CloudMediaResult{}, err
	}
	finish := response.FinishReason
	if finish == runtimev1.FinishReason_FINISH_REASON_UNSPECIFIED {
		finish = runtimev1.FinishReason_FINISH_REASON_STOP
	}
	if finish == runtimev1.FinishReason_FINISH_REASON_ERROR {
		return fail(cloudInvocationError(CloudInvocationFailureResponse, fmt.Errorf("provider returned an error finish reason without an error")))
	}
	artifacts := cloneCloudMediaArtifacts(response.Artifacts)
	if !response.Streamed && len(artifacts) == 0 {
		return fail(cloudInvocationError(CloudInvocationFailureResponse, fmt.Errorf("provider returned no media artifact")))
	}
	if len(response.ArtifactBodies) != len(artifacts) {
		return fail(cloudInvocationError(CloudInvocationFailureResponse, fmt.Errorf("remote media artifact body count is invalid")))
	}
	for _, artifact := range artifacts {
		if artifact.GetArtifactId() == "" || artifact.GetArtifactId() != strings.TrimSpace(artifact.GetArtifactId()) {
			return fail(cloudInvocationError(CloudInvocationFailureResponse, fmt.Errorf("provider artifact identity is invalid")))
		}
		body, ok := response.ArtifactBodies[artifact.GetArtifactId()]
		if !ok || !body.valid() || len(artifact.GetBytes()) != 0 || strings.TrimSpace(artifact.GetUri()) != "" {
			return fail(cloudInvocationError(CloudInvocationFailureResponse, fmt.Errorf("remote media artifact body handoff is invalid")))
		}
		// Provider URLs and polling envelopes are transport details. The public
		// artifact is identified by its Runtime artifact id and owned bytes.
		artifact.Uri = ""
		artifact.Metadata = sanitizeCloudMediaMetadata(artifact.GetMetadata())
	}
	var usage *runtimev1.UsageStats
	if response.Usage != nil {
		usage, _ = proto.Clone(response.Usage).(*runtimev1.UsageStats)
	}
	return CloudMediaResult{
		Artifacts:      artifacts,
		ArtifactBodies: response.ArtifactBodies,
		Usage:          usage,
		FinishReason:   finish,
		Streamed:       response.Streamed,
	}, nil
}

func closeArtifactBodies(values map[string]*ArtifactBody) {
	for _, body := range values {
		if body == nil {
			continue
		}
		if stream := body.TakeIncrementalStream(); stream != nil {
			_ = stream.Close()
		}
	}
}

func CloseArtifactBodies(values map[string]*ArtifactBody) {
	closeArtifactBodies(values)
}

func cloneCloudMediaArtifacts(values []*runtimev1.ScenarioArtifact) []*runtimev1.ScenarioArtifact {
	if len(values) == 0 {
		return nil
	}
	out := make([]*runtimev1.ScenarioArtifact, 0, len(values))
	for _, value := range values {
		if value == nil {
			continue
		}
		cloned, _ := proto.Clone(value).(*runtimev1.ScenarioArtifact)
		if cloned != nil {
			out = append(out, cloned)
		}
	}
	return out
}

func sanitizeCloudMediaMetadata(input *structpb.Struct) *structpb.Struct {
	if input == nil {
		return nil
	}
	values := sanitizeCloudMediaMetadataMap(input.AsMap())
	if len(values) == 0 {
		return nil
	}
	out, err := structpb.NewStruct(values)
	if err != nil {
		return nil
	}
	return out
}

func sanitizeCloudMediaMetadataMap(input map[string]any) map[string]any {
	out := make(map[string]any, len(input))
	for key, value := range input {
		if isPrivateCloudMediaMetadataKey(key) {
			continue
		}
		switch typed := value.(type) {
		case map[string]any:
			nested := sanitizeCloudMediaMetadataMap(typed)
			if len(nested) > 0 {
				out[key] = nested
			}
		case []any:
			items := make([]any, 0, len(typed))
			for _, item := range typed {
				if nested, ok := item.(map[string]any); ok {
					clean := sanitizeCloudMediaMetadataMap(nested)
					if len(clean) > 0 {
						items = append(items, clean)
					}
					continue
				}
				items = append(items, item)
			}
			if len(items) > 0 {
				out[key] = items
			}
		default:
			out[key] = value
		}
	}
	return out
}

func isPrivateCloudMediaMetadataKey(key string) bool {
	normalized := strings.ToLower(strings.ReplaceAll(strings.TrimSpace(key), "-", "_"))
	switch normalized {
	case "response", "provider_response", "submit_response", "provider_job_id", "job_id", "task_id", "request_id",
		"operation_id", "provider_operation", "track_id", "generation_id", "submit_endpoint", "query_endpoint",
		"poll_endpoint", "task_status", "job_status", "operation_status", "next_poll_at", "retry_after", "uri", "url":
		return true
	default:
		return strings.HasSuffix(normalized, "_url") || strings.HasSuffix(normalized, "_uri")
	}
}

func (providerCloudMediaDriver) NormalizeReason(target CloudMediaTarget, err error) error {
	if err == nil {
		return nil
	}
	if reason, ok := grpcerr.ExtractReasonCode(err); ok {
		switch reason {
		case runtimev1.ReasonCode_AI_PROVIDER_TASK_CANCELED, runtimev1.ReasonCode_AI_PROVIDER_TASK_EXPIRED, runtimev1.ReasonCode_AI_EXECUTION_RESOURCE_LIMIT_EXCEEDED:
			return err
		}
	}
	if errors.Is(err, context.Canceled) || status.Code(err) == codes.Canceled {
		return grpcerr.WrapWithReasonCode(codes.Canceled, runtimev1.ReasonCode_ACTION_EXECUTED, err, grpcerr.ReasonOptions{Message: "remote media execution canceled"})
	}
	if errors.Is(err, context.DeadlineExceeded) {
		return grpcerr.WrapWithReasonCode(codes.DeadlineExceeded, runtimev1.ReasonCode_AI_PROVIDER_TIMEOUT, err, grpcerr.ReasonOptions{Message: "provider request timed out"})
	}
	if metadata, ok := grpcerr.ExtractReasonMetadata(err); ok {
		if statusCode, parseErr := strconv.Atoi(metadata["provider_http_status"]); parseErr == nil && statusCode > 0 {
			reason := CloudMediaReasonForHTTPStatus(target.CapabilityContract(), statusCode)
			// Body-aware transport classification can be more specific than the
			// HTTP class (for example a 400 quota, model, or content rejection).
			if existing, exists := grpcerr.ExtractReasonCode(err); exists && cloudMediaSpecificTransportReason(statusCode, existing) {
				reason = existing
			}
			if statusCode == http.StatusPaymentRequired && reason == runtimev1.ReasonCode_AI_PROVIDER_RATE_LIMITED {
				// The transport already carries the account recovery action for a payment rejection.
				return err
			}
			grpcCode := mediaReasonGRPCCode(reason)
			return grpcerr.WrapWithReasonCode(grpcCode, reason, err, grpcerr.ReasonOptions{Metadata: map[string]string{"provider_http_status": strconv.Itoa(statusCode)}})
		}
	}
	if reason, ok := grpcerr.ExtractReasonCode(err); ok {
		switch reason {
		case runtimev1.ReasonCode_AI_PROVIDER_AUTH_FAILED,
			runtimev1.ReasonCode_AI_PROVIDER_RATE_LIMITED,
			runtimev1.ReasonCode_AI_PROVIDER_INTERNAL,
			runtimev1.ReasonCode_AI_PROVIDER_TIMEOUT,
			runtimev1.ReasonCode_AI_PROVIDER_UNAVAILABLE,
			runtimev1.ReasonCode_AI_PROVIDER_ENDPOINT_FORBIDDEN,
			runtimev1.ReasonCode_AI_CONNECTOR_CREDENTIAL_MISSING,
			runtimev1.ReasonCode_AI_MODEL_NOT_FOUND,
			runtimev1.ReasonCode_AI_CONTENT_FILTER_BLOCKED,
			runtimev1.ReasonCode_AI_INPUT_INVALID,
			runtimev1.ReasonCode_AI_MEDIA_SPEC_INVALID,
			runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED,
			runtimev1.ReasonCode_AI_VOICE_INPUT_INVALID,
			runtimev1.ReasonCode_AI_VOICE_TARGET_MODEL_MISMATCH,
			runtimev1.ReasonCode_AI_VOICE_ASSET_SCOPE_FORBIDDEN,
			runtimev1.ReasonCode_AI_VOICE_WORKFLOW_UNSUPPORTED,
			runtimev1.ReasonCode_AI_OUTPUT_INVALID,
			runtimev1.ReasonCode_AI_MODALITY_NOT_SUPPORTED:
			return err
		}
	}
	switch status.Code(err) {
	case codes.Unauthenticated, codes.PermissionDenied:
		return grpcerr.WrapWithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_PROVIDER_AUTH_FAILED, err, grpcerr.ReasonOptions{})
	case codes.ResourceExhausted:
		return grpcerr.WrapWithReasonCode(codes.ResourceExhausted, runtimev1.ReasonCode_AI_PROVIDER_RATE_LIMITED, err, grpcerr.ReasonOptions{})
	case codes.DeadlineExceeded:
		return grpcerr.WrapWithReasonCode(codes.DeadlineExceeded, runtimev1.ReasonCode_AI_PROVIDER_TIMEOUT, err, grpcerr.ReasonOptions{})
	default:
		return grpcerr.WrapWithReasonCode(codes.Internal, runtimev1.ReasonCode_AI_PROVIDER_INTERNAL, err, grpcerr.ReasonOptions{Message: "provider media request failed"})
	}
}

func (d providerCloudMediaDriver) NormalizeVoiceDeleteReason(target CloudMediaTarget, err error) error {
	if target.provider != d.provider || !cloudVoiceDeleteSourceCapability(target.capabilityContract) {
		return cloudInvocationError(CloudInvocationFailureTarget, fmt.Errorf("voice delete Driver target is invalid"))
	}
	target.capabilityContract = "voice_asset.delete"
	return d.NormalizeReason(target, err)
}

func cloudMediaSpecificTransportReason(statusCode int, reason runtimev1.ReasonCode) bool {
	if statusCode >= 500 {
		// A small set of existing speech dialects use 502/503 to reject an
		// unsupported voice or audio option; their body classifier is exact.
		return reason == runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED
	}
	if statusCode == http.StatusRequestTimeout || statusCode == http.StatusGatewayTimeout || statusCode == http.StatusTooManyRequests {
		return false
	}
	switch reason {
	case runtimev1.ReasonCode_AI_PROVIDER_AUTH_FAILED,
		runtimev1.ReasonCode_AI_PROVIDER_RATE_LIMITED,
		runtimev1.ReasonCode_AI_PROVIDER_ENDPOINT_FORBIDDEN,
		runtimev1.ReasonCode_AI_MODEL_NOT_FOUND,
		runtimev1.ReasonCode_AI_CONTENT_FILTER_BLOCKED,
		runtimev1.ReasonCode_AI_MODALITY_NOT_SUPPORTED,
		runtimev1.ReasonCode_AI_VOICE_INPUT_INVALID,
		runtimev1.ReasonCode_AI_VOICE_TARGET_MODEL_MISMATCH,
		runtimev1.ReasonCode_AI_VOICE_ASSET_SCOPE_FORBIDDEN,
		runtimev1.ReasonCode_AI_VOICE_WORKFLOW_UNSUPPORTED:
		return true
	default:
		return false
	}
}

func mediaReasonGRPCCode(reason runtimev1.ReasonCode) codes.Code {
	switch reason {
	case runtimev1.ReasonCode_AI_PROVIDER_AUTH_FAILED,
		runtimev1.ReasonCode_AI_PROVIDER_ENDPOINT_FORBIDDEN:
		return codes.FailedPrecondition
	case runtimev1.ReasonCode_AI_PROVIDER_RATE_LIMITED:
		return codes.ResourceExhausted
	case runtimev1.ReasonCode_AI_PROVIDER_TIMEOUT:
		return codes.DeadlineExceeded
	case runtimev1.ReasonCode_AI_MODEL_NOT_FOUND:
		return codes.NotFound
	case runtimev1.ReasonCode_AI_CONTENT_FILTER_BLOCKED,
		runtimev1.ReasonCode_AI_VOICE_ASSET_SCOPE_FORBIDDEN:
		return codes.PermissionDenied
	case runtimev1.ReasonCode_AI_INPUT_INVALID,
		runtimev1.ReasonCode_AI_MEDIA_SPEC_INVALID,
		runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED,
		runtimev1.ReasonCode_AI_MODALITY_NOT_SUPPORTED,
		runtimev1.ReasonCode_AI_VOICE_INPUT_INVALID,
		runtimev1.ReasonCode_AI_VOICE_TARGET_MODEL_MISMATCH,
		runtimev1.ReasonCode_AI_VOICE_WORKFLOW_UNSUPPORTED:
		return codes.InvalidArgument
	default:
		return codes.Internal
	}
}

// CloudMediaReasonForHTTPStatus is the capability-aware Driver reason table.
func CloudMediaReasonForHTTPStatus(capability string, statusCode int) runtimev1.ReasonCode {
	switch {
	case statusCode == http.StatusUnauthorized || statusCode == http.StatusForbidden:
		return runtimev1.ReasonCode_AI_PROVIDER_AUTH_FAILED
	case statusCode == http.StatusTooManyRequests:
		return runtimev1.ReasonCode_AI_PROVIDER_RATE_LIMITED
	case statusCode == http.StatusRequestTimeout || statusCode == http.StatusGatewayTimeout:
		return runtimev1.ReasonCode_AI_PROVIDER_TIMEOUT
	case statusCode == http.StatusNotFound:
		return runtimev1.ReasonCode_AI_MODEL_NOT_FOUND
	case statusCode == http.StatusUnsupportedMediaType:
		return runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED
	case statusCode == http.StatusBadRequest || statusCode == http.StatusConflict ||
		statusCode == http.StatusRequestEntityTooLarge || statusCode == http.StatusUnprocessableEntity:
		if strings.TrimSpace(capability) == "voice.create" {
			return runtimev1.ReasonCode_AI_VOICE_INPUT_INVALID
		}
		if strings.TrimSpace(capability) == "audio.synthesize" {
			return runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED
		}
		return runtimev1.ReasonCode_AI_INPUT_INVALID
	case statusCode >= 500 && statusCode <= 599:
		return runtimev1.ReasonCode_AI_PROVIDER_INTERNAL
	default:
		return runtimev1.ReasonCode_AI_PROVIDER_INTERNAL
	}
}

func applyCloudMediaDefaults(request *runtimev1.SubmitScenarioJobRequest, defaults *structpb.Struct) error {
	if defaults == nil || len(defaults.GetFields()) == 0 {
		return nil
	}
	message, allowed, replace := cloudMediaSpecForDefaults(request)
	if message == nil || len(allowed) == 0 || replace == nil {
		return cloudInvocationError(CloudInvocationFailureTarget, fmt.Errorf("cloud media defaults are unsupported for scenario"))
	}
	descriptor := message.ProtoReflect().Descriptor()
	currentRaw, err := protojson.MarshalOptions{UseProtoNames: false}.Marshal(message)
	if err != nil {
		return cloudInvocationError(CloudInvocationFailureTarget, fmt.Errorf("marshal cloud media request defaults: %w", err))
	}
	current := map[string]any{}
	if err := json.Unmarshal(currentRaw, &current); err != nil {
		return cloudInvocationError(CloudInvocationFailureTarget, fmt.Errorf("decode cloud media request defaults: %w", err))
	}
	for key, value := range defaults.GetFields() {
		field := cloudMediaDefaultField(descriptor, key)
		if field == nil || !allowed[string(field.Name())] {
			return cloudInvocationError(CloudInvocationFailureTarget, fmt.Errorf("cloud media default %q is unsupported", key))
		}
		jsonName := field.JSONName()
		incoming := value.AsInterface()
		if existing, exists := current[jsonName]; exists {
			current[jsonName] = mergeCloudMediaDefault(existing, incoming)
		} else {
			current[jsonName] = incoming
		}
	}
	mergedRaw, err := json.Marshal(current)
	if err != nil {
		return cloudInvocationError(CloudInvocationFailureTarget, fmt.Errorf("encode cloud media defaults: %w", err))
	}
	mapped := message.ProtoReflect().New().Interface()
	if err := (protojson.UnmarshalOptions{DiscardUnknown: false}).Unmarshal(mergedRaw, mapped); err != nil {
		return cloudInvocationError(CloudInvocationFailureTarget, fmt.Errorf("cloud media defaults are invalid: %w", err))
	}
	replace(mapped)
	return nil
}

func cloudMediaDefaultField(descriptor protoreflect.MessageDescriptor, key string) protoreflect.FieldDescriptor {
	trimmed := strings.TrimSpace(key)
	if trimmed == "" {
		return nil
	}
	fields := descriptor.Fields()
	for index := 0; index < fields.Len(); index++ {
		field := fields.Get(index)
		if trimmed == string(field.Name()) || trimmed == field.JSONName() {
			return field
		}
	}
	return nil
}

func mergeCloudMediaDefault(existing any, incoming any) any {
	existingMap, existingOK := existing.(map[string]any)
	incomingMap, incomingOK := incoming.(map[string]any)
	if !existingOK || !incomingOK {
		return existing
	}
	merged := make(map[string]any, len(existingMap)+len(incomingMap))
	for key, value := range incomingMap {
		merged[key] = value
	}
	for key, value := range existingMap {
		if defaultValue, exists := merged[key]; exists {
			merged[key] = mergeCloudMediaDefault(value, defaultValue)
		} else {
			merged[key] = value
		}
	}
	return merged
}

func cloudMediaSpecForDefaults(request *runtimev1.SubmitScenarioJobRequest) (proto.Message, map[string]bool, func(proto.Message)) {
	if request == nil || request.GetSpec() == nil {
		return nil, nil, nil
	}
	allowed := func(values ...string) map[string]bool {
		out := make(map[string]bool, len(values))
		for _, value := range values {
			out[value] = true
		}
		return out
	}
	switch request.GetScenarioType() {
	case runtimev1.ScenarioType_SCENARIO_TYPE_IMAGE_GENERATE:
		return request.GetSpec().GetImageGenerate(), allowed("negative_prompt", "n", "size", "aspect_ratio", "quality", "style", "seed", "response_format", "complexity", "output_format", "frame_count", "frame_duration_ms"), func(value proto.Message) {
			request.Spec.Spec = &runtimev1.ScenarioSpec_ImageGenerate{ImageGenerate: value.(*runtimev1.ImageGenerateScenarioSpec)}
		}
	case runtimev1.ScenarioType_SCENARIO_TYPE_VIDEO_GENERATE:
		return request.GetSpec().GetVideoGenerate(), allowed("negative_prompt", "mode", "options"), func(value proto.Message) {
			request.Spec.Spec = &runtimev1.ScenarioSpec_VideoGenerate{VideoGenerate: value.(*runtimev1.VideoGenerateScenarioSpec)}
		}
	case runtimev1.ScenarioType_SCENARIO_TYPE_SPEECH_SYNTHESIZE:
		return request.GetSpec().GetSpeechSynthesize(), allowed("language", "audio_format", "sample_rate_hz", "speed", "pitch", "volume", "emotion", "timing_mode", "voice_render_hints"), func(value proto.Message) {
			request.Spec.Spec = &runtimev1.ScenarioSpec_SpeechSynthesize{SpeechSynthesize: value.(*runtimev1.SpeechSynthesizeScenarioSpec)}
		}
	case runtimev1.ScenarioType_SCENARIO_TYPE_SPEECH_TRANSCRIBE:
		return request.GetSpec().GetSpeechTranscribe(), allowed("mime_type", "language", "timestamps", "diarization", "speaker_count", "prompt", "response_format"), func(value proto.Message) {
			request.Spec.Spec = &runtimev1.ScenarioSpec_SpeechTranscribe{SpeechTranscribe: value.(*runtimev1.SpeechTranscribeScenarioSpec)}
		}
	case runtimev1.ScenarioType_SCENARIO_TYPE_MUSIC_GENERATE:
		return request.GetSpec().GetMusicGenerate(), allowed("negative_prompt", "lyrics", "style", "title", "duration_seconds", "instrumental"), func(value proto.Message) {
			request.Spec.Spec = &runtimev1.ScenarioSpec_MusicGenerate{MusicGenerate: value.(*runtimev1.MusicGenerateScenarioSpec)}
		}
	case runtimev1.ScenarioType_SCENARIO_TYPE_WORLD_GENERATE:
		return request.GetSpec().GetWorldGenerate(), allowed("display_name", "tags", "seed"), func(value proto.Message) {
			request.Spec.Spec = &runtimev1.ScenarioSpec_WorldGenerate{WorldGenerate: value.(*runtimev1.WorldGenerateScenarioSpec)}
		}
	default:
		return nil, nil, nil
	}
}

func cloudMusicReferenceRequested(request *runtimev1.SubmitScenarioJobRequest) bool {
	return request.GetSpec().GetMusicGenerate().GetAudioReference() != nil
}

func validateCloudMediaMappedRequest(request *runtimev1.SubmitScenarioJobRequest) error {
	if request == nil || request.GetSpec() == nil {
		return cloudInvocationError(CloudInvocationFailureRequest, fmt.Errorf("cloud media request is required"))
	}
	switch request.GetScenarioType() {
	case runtimev1.ScenarioType_SCENARIO_TYPE_IMAGE_GENERATE:
		spec := request.GetSpec().GetImageGenerate()
		if spec == nil || strings.TrimSpace(spec.GetPrompt()) == "" || spec.GetN() < 0 || spec.GetN() > 16 {
			return cloudInvocationError(CloudInvocationFailureRequest, fmt.Errorf("image.generate request is invalid"))
		}
	case runtimev1.ScenarioType_SCENARIO_TYPE_VIDEO_GENERATE:
		if request.GetSpec().GetVideoGenerate() == nil {
			return cloudInvocationError(CloudInvocationFailureRequest, fmt.Errorf("video.generate request is invalid"))
		}
	case runtimev1.ScenarioType_SCENARIO_TYPE_SPEECH_SYNTHESIZE:
		spec := request.GetSpec().GetSpeechSynthesize()
		if spec == nil || strings.TrimSpace(spec.GetText()) == "" ||
			spec.GetSampleRateHz() < 0 || spec.GetSampleRateHz() > 192000 ||
			!finiteCloudMediaFloat(spec.GetSpeed()) || spec.GetSpeed() < 0 || spec.GetSpeed() > 4 ||
			!finiteCloudMediaFloat(spec.GetPitch()) || spec.GetPitch() < -24 || spec.GetPitch() > 24 ||
			!finiteCloudMediaFloat(spec.GetVolume()) || spec.GetVolume() < 0 || spec.GetVolume() > 4 {
			return cloudInvocationError(CloudInvocationFailureRequest, fmt.Errorf("audio.synthesize parameters are invalid"))
		}
	case runtimev1.ScenarioType_SCENARIO_TYPE_SPEECH_TRANSCRIBE:
		spec := request.GetSpec().GetSpeechTranscribe()
		if spec == nil || spec.GetAudioSource() == nil || spec.GetSpeakerCount() < 0 || spec.GetSpeakerCount() > 32 {
			return cloudInvocationError(CloudInvocationFailureRequest, fmt.Errorf("audio.transcribe request is invalid"))
		}
	case runtimev1.ScenarioType_SCENARIO_TYPE_MUSIC_GENERATE:
		spec := request.GetSpec().GetMusicGenerate()
		if spec == nil || strings.TrimSpace(spec.GetPrompt()) == "" || spec.GetDurationSeconds() < 0 || spec.GetDurationSeconds() > 600 {
			return cloudInvocationError(CloudInvocationFailureRequest, fmt.Errorf("music.generate request is invalid"))
		}
	case runtimev1.ScenarioType_SCENARIO_TYPE_SOUND_EFFECT_GENERATE:
		if request.GetSpec().GetSoundEffectGenerate() == nil {
			return cloudInvocationError(CloudInvocationFailureRequest, fmt.Errorf("missing sound effect input"))
		}
	case runtimev1.ScenarioType_SCENARIO_TYPE_WORLD_GENERATE:
		if request.GetSpec().GetWorldGenerate() == nil {
			return cloudInvocationError(CloudInvocationFailureRequest, fmt.Errorf("world.generate request is invalid"))
		}
	case runtimev1.ScenarioType_SCENARIO_TYPE_VOICE_CREATE:
		spec := request.GetSpec().GetVoiceCreate()
		if spec == nil || spec.GetSource() == nil || strings.TrimSpace(spec.GetTargetModelId()) == "" {
			return cloudInvocationError(CloudInvocationFailureRequest, fmt.Errorf("voice creation request is invalid"))
		}
	default:
		return cloudInvocationError(CloudInvocationFailureRequest, fmt.Errorf("cloud media scenario is unsupported"))
	}
	return nil
}

func finiteCloudMediaFloat(value float32) bool {
	number := float64(value)
	return !math.IsNaN(number) && !math.IsInf(number, 0)
}
