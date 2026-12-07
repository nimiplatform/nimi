package remoteexecution

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"strings"
	"sync"
	"time"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/aicapabilities"
	"github.com/nimiplatform/nimi/runtime/internal/aitelemetry"
	"github.com/nimiplatform/nimi/runtime/internal/capabilitydriver"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
	"github.com/nimiplatform/nimi/runtime/internal/localexecution"
	"github.com/nimiplatform/nimi/runtime/internal/mediacustody"
	"github.com/nimiplatform/nimi/runtime/internal/mediaimage"
	"github.com/nimiplatform/nimi/runtime/internal/nimillm"
	"github.com/nimiplatform/nimi/runtime/internal/ossmedia"
	"github.com/nimiplatform/nimi/runtime/internal/services/connector"
	"github.com/oklog/ulid/v2"
	"google.golang.org/grpc/codes"
	"google.golang.org/protobuf/encoding/protojson"
	"google.golang.org/protobuf/types/known/structpb"
	"google.golang.org/protobuf/types/known/timestamppb"
)

const (
	ProviderHTTPMediaHostID         = "remote.provider-http.media.v1"
	defaultSimulatedSpeechChunkSize = 32 << 10
	defaultAsyncPollInitialInterval = 150 * time.Millisecond
	defaultAsyncPollMaxInterval     = 2 * time.Second
)

// MediaDispatchAudit carries only safe immutable composition identities.
type MediaDispatchAudit struct {
	AppID              string
	AccountID          string
	TraceID            string
	CapabilityContract string
	ImplementationID   string
	DriverID           string
	DriverDialect      string
	ConnectorID        string
	Provider           string
	ProviderModelID    string
	WireDialect        string
	Region             string
}

// MediaResponse carries verified provider media outputs returned from a
// Remote ExecutionHost invocation.
type MediaResponse struct {
	Artifacts      []*runtimev1.ScenarioArtifact
	ArtifactBodies map[string]*capabilitydriver.ArtifactBody
	Usage          *runtimev1.UsageStats
	FinishReason   runtimev1.FinishReason
	Streamed       bool
}

// MediaStreamChunk carries one streamed audio chunk from SpeechDialect.
type MediaStreamChunk struct {
	Bytes         []byte
	MIMEType      string
	SampleRateHz  int32
	FailureReason runtimev1.ReasonCode
}

// VoiceWorkflowResponse carries provider voice creation or inspection output.
type VoiceWorkflowResponse struct {
	ProviderVoiceRef string
	ProviderJobID    string
	PreviewAudio     []byte
	PreviewMime      string
	ExpiresAt        *timestamppb.Timestamp
	Metadata         *structpb.Struct
	Usage            *runtimev1.UsageStats
}

// MediaHost is the Remote ExecutionHost seam consumed by Runtime AI for all
// Cloud media and voice capabilities (image, video, world, TTS, STT,
// music, sound effects, voice create/inspect/delete).
type MediaHost interface {
	ExecuteImage(context.Context, connector.ConnectorRecord, CloudDialectTarget, *nimillm.ImageRequest, mediacustody.ResolvedMedia, MediaDispatchAudit) (MediaResponse, error)
	ExecuteVideo(context.Context, connector.ConnectorRecord, CloudDialectTarget, *nimillm.VideoRequest, mediacustody.ResolvedMedia, MediaDispatchAudit) (MediaResponse, error)
	ExecuteWorld(context.Context, connector.ConnectorRecord, CloudDialectTarget, *nimillm.WorldRequest, mediacustody.ResolvedMedia, MediaDispatchAudit) (MediaResponse, error)
	ExecuteSpeech(context.Context, connector.ConnectorRecord, CloudDialectTarget, *nimillm.SpeechRequest, mediacustody.ResolvedMedia, MediaDispatchAudit) (MediaResponse, error)
	StreamSpeech(context.Context, connector.ConnectorRecord, CloudDialectTarget, *nimillm.SpeechRequest, mediacustody.ResolvedMedia, func(MediaStreamChunk) error, MediaDispatchAudit) (MediaResponse, error)
	ExecuteTranscribe(context.Context, connector.ConnectorRecord, CloudDialectTarget, *nimillm.TranscribeRequest, mediacustody.ResolvedMedia, MediaDispatchAudit) (MediaResponse, error)
	ExecuteMusic(context.Context, connector.ConnectorRecord, CloudDialectTarget, *nimillm.MusicRequest, mediacustody.ResolvedMedia, MediaDispatchAudit) (MediaResponse, error)
	ExecuteSoundEffect(context.Context, connector.ConnectorRecord, CloudDialectTarget, *nimillm.SoundEffectRequest, MediaDispatchAudit) (MediaResponse, error)
	ExecuteVoiceWorkflow(context.Context, connector.ConnectorRecord, CloudDialectTarget, *nimillm.VoiceCreateRequest, mediacustody.ResolvedMedia, MediaDispatchAudit) (VoiceWorkflowResponse, error)
	DeleteVoiceAsset(context.Context, connector.ConnectorRecord, CloudDialectTarget, string, MediaDispatchAudit) error
	InspectVoiceAsset(context.Context, connector.ConnectorRecord, CloudDialectTarget, string, MediaDispatchAudit) (VoiceWorkflowResponse, bool, error)
}

// ProviderMediaHost routes all Cloud media & voice requests through canonical
// nimillm Dialects, opening one request-scoped Connector secret per
// dispatch and clearing it before return.
type ProviderMediaHost struct {
	connectors       *connector.ConnectorStore
	transport        *nimillm.CloudProvider
	dialects         *nimillm.DialectRegistry
	audit            auditSink
	allowLoopback    bool
	ossClientFactory func(context.Context, *ossmedia.Credentials) (*nimillm.OSSInputClient, error)
}

func NewProviderMediaHost(connectors *connector.ConnectorStore, transport *nimillm.CloudProvider, audit auditSink, allowLoopback bool) *ProviderMediaHost {
	return &ProviderMediaHost{connectors: connectors, transport: transport, audit: audit, allowLoopback: allowLoopback}
}

// WithDialectRegistry binds an explicit L2 DialectRegistry to ProviderMediaHost.
func (h *ProviderMediaHost) WithDialectRegistry(reg *nimillm.DialectRegistry) *ProviderMediaHost {
	if h != nil {
		h.dialects = reg
	}
	return h
}

// WithOSSInputClientFactory binds an explicit OSS client constructor for testing.
func (h *ProviderMediaHost) WithOSSInputClientFactory(factory func(context.Context, *ossmedia.Credentials) (*nimillm.OSSInputClient, error)) *ProviderMediaHost {
	if h != nil {
		h.ossClientFactory = factory
	}
	return h
}

func (h *ProviderMediaHost) dialectRegistry() *nimillm.DialectRegistry {
	if h != nil && h.dialects != nil {
		return h.dialects
	}
	return defaultCloudDialectRegistry()
}

func (h *ProviderMediaHost) ExecuteImage(
	ctx context.Context,
	connectorRecord connector.ConnectorRecord,
	target CloudDialectTarget,
	req *nimillm.ImageRequest,
	media mediacustody.ResolvedMedia,
	audit MediaDispatchAudit,
) (response MediaResponse, executionErr error) {
	defer observeConnectionFailure(h.connectors, h.audit, connectorRecord)(&executionErr)
	if err := h.recordDispatch(audit, "dispatch", runtimev1.ReasonCode_ACTION_EXECUTED, false); err != nil {
		return MediaResponse{}, err
	}
	if h == nil || req == nil {
		err := grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_CONFIG_INVALID)
		return MediaResponse{}, h.auditedError(audit, "error", err)
	}
	ctx = h.jobOutboundContext(ctx, connectorRecord, audit)
	remoteTarget, err := requestScopedProviderTarget(ctx, h.connectors, h.allowLoopback, audit.AccountID, connectorRecord, target)
	if err != nil {
		return MediaResponse{}, h.auditedError(audit, "error", err)
	}
	defer clearRequestScopedProviderTarget(remoteTarget)

	dialectTarget := buildDialectTarget(connectorRecord, target, remoteTarget)
	defer clearDialectTarget(&dialectTarget)

	attempt := aitelemetry.Begin(ctx)
	var reportedUsage *runtimev1.UsageStats
	defer func() { finishCloudAttempt(attempt, reportedUsage, executionErr) }()

	// OpenAI SVG output uses the explicitly configured SVG author model via
	// the OpenAI Responses dialect and validates static SVG output.
	if target.Provider() == "openai" && strings.EqualFold(strings.TrimSpace(req.OutputFormat), "svg") && strings.TrimSpace(remoteTarget.SVGAuthorModelID) != "" {
		attempt.SetModelUsage([]*runtimev1.DesktopAIModelUsage{
			{Model: &runtimev1.DesktopAIExecutionModel{ProviderId: target.Provider(), ModelId: target.ProviderModelID(), DisplayName: target.ProviderModelID(), Role: "image-render"}},
			{Model: &runtimev1.DesktopAIExecutionModel{ProviderId: target.Provider(), ModelId: remoteTarget.SVGAuthorModelID, DisplayName: remoteTarget.SVGAuthorModelID, Role: "svg-author"}},
		})
		res, svgErr := h.executeOpenAISVGAuthor(ctx, connectorRecord, remoteTarget, req, media)
		reportedUsage = res.Usage
		if svgErr != nil {
			return MediaResponse{}, h.auditedError(audit, dispatchExit(ctx, "error"), svgErr)
		}
		if err := h.recordDispatch(audit, "complete", runtimev1.ReasonCode_ACTION_EXECUTED, false); err != nil {
			capabilitydriver.CloseArtifactBodies(res.ArtifactBodies)
			return MediaResponse{}, err
		}
		return res, nil
	}

	reg := h.dialectRegistry()
	dispatchCtx := nimillm.WithProviderDispatchObserver(ctx, func() { NotifyImmediateDispatch(ctx) })
	if imgDialect, err := reg.ResolveImage(target.WireDialect()); err == nil && imgDialect != nil {
		res, genErr := imgDialect.GenerateImage(dispatchCtx, dialectTarget, req, media)
		if res != nil {
			reportedUsage = res.Usage
		}
		if genErr != nil {
			if errors.Is(genErr, nimillm.ErrFiniteMediaResultOwned) || errors.Is(genErr, nimillm.ErrAsyncTaskYielded) {
				_ = h.recordDispatch(audit, "complete", runtimev1.ReasonCode_ACTION_EXECUTED, false)
				return MediaResponse{}, genErr
			}
			return MediaResponse{}, h.auditedError(audit, dispatchExit(ctx, "error"), genErr)
		}
		return h.finalizeMediaResult(ctx, audit, res)
	}

	asyncDialect, err := reg.ResolveAsyncImage(target.WireDialect())
	if err != nil {
		return MediaResponse{}, h.auditedError(audit, "error", err)
	}
	receipt, subErr := asyncDialect.SubmitImage(dispatchCtx, dialectTarget, req, media)
	if subErr != nil {
		return MediaResponse{}, h.auditedError(audit, dispatchExit(ctx, "error"), subErr)
	}
	res, pollErr := h.finishAsyncDialectTask(dispatchCtx, reg, dialectTarget, receipt, audit)
	reportedUsage = res.Usage
	if pollErr != nil {
		if errors.Is(pollErr, nimillm.ErrAsyncTaskYielded) {
			return MediaResponse{}, nimillm.ErrAsyncTaskYielded
		}
		return MediaResponse{}, h.auditedError(audit, dispatchExit(ctx, "error"), pollErr)
	}
	if err := h.recordDispatch(audit, "complete", runtimev1.ReasonCode_ACTION_EXECUTED, false); err != nil {
		capabilitydriver.CloseArtifactBodies(res.ArtifactBodies)
		return MediaResponse{}, err
	}
	return res, nil
}

func (h *ProviderMediaHost) executeOpenAISVGAuthor(
	ctx context.Context,
	connectorRecord connector.ConnectorRecord,
	remoteTarget *nimillm.RemoteTarget,
	req *nimillm.ImageRequest,
	media mediacustody.ResolvedMedia,
) (MediaResponse, error) {
	authorDialectID := strings.TrimSpace(connectorRecord.SVGAuthor.WireDialect)
	if authorDialectID == "" {
		authorDialectID = nimillm.DialectOpenAIResponses
	}
	textDialect, err := h.dialectRegistry().ResolveText(authorDialectID)
	if err != nil {
		return MediaResponse{}, err
	}
	authorProvider := strings.TrimSpace(connectorRecord.Provider)
	if authorProvider == "" {
		authorProvider = "openai"
	}
	authorTarget := buildDialectTarget(connectorRecord, CloudDialectTarget{
		ProviderID: authorProvider,
		ModelID:    remoteTarget.SVGAuthorModelID,
		Dialect:    authorDialectID,
		Capability: aicapabilities.TextGenerate,
		Quirks:     connector.DialectQuirksForTarget(authorProvider, authorDialectID, remoteTarget.SVGAuthorModelID),
	}, remoteTarget)
	defer clearDialectTarget(&authorTarget)

	prompt := fmt.Sprintf("Generate a single valid static SVG image (no scripts, no external references) matching the following description. Return ONLY the raw <svg>...</svg> markup.\n\nDescription: %s", strings.TrimSpace(req.Prompt))
	if strings.TrimSpace(req.NegativePrompt) != "" {
		prompt += "\nAvoid: " + strings.TrimSpace(req.NegativePrompt)
	}
	textResp, err := textDialect.GenerateSync(ctx, authorTarget, &nimillm.TextRequest{
		Messages: []nimillm.TextMessage{{
			Role:  nimillm.TextMessageRoleUser,
			Parts: []nimillm.TextContentPart{{Kind: nimillm.TextContentPartKindText, Text: prompt}},
		}},
	}, media)
	if err != nil {
		return MediaResponse{}, err
	}
	svgText := extractSVGMarkup(textResp.Text)
	svgBytes := []byte(svgText)
	if _, _, svgErr := mediaimage.InspectStaticSVG(svgBytes, 4<<20); svgErr != nil {
		return MediaResponse{}, grpcerr.WrapWithReasonCode(codes.Internal, runtimev1.ReasonCode_AI_OUTPUT_INVALID, svgErr, grpcerr.ReasonOptions{Message: "invalid SVG author output"})
	}
	artID := ulid.Make().String()
	sum := sha256.Sum256(svgBytes)
	body, err := capabilitydriver.NewBoundedArtifactBody(svgBytes)
	if err != nil {
		return MediaResponse{}, err
	}
	return MediaResponse{
		Artifacts: []*runtimev1.ScenarioArtifact{{
			ArtifactId: artID,
			MimeType:   "image/svg+xml",
			Bytes:      svgBytes,
			SizeBytes:  int64(len(svgBytes)),
			Sha256:     hex.EncodeToString(sum[:]),
		}},
		ArtifactBodies: map[string]*capabilitydriver.ArtifactBody{artID: body},
		Usage:          textResp.Usage,
		FinishReason:   runtimev1.FinishReason_FINISH_REASON_STOP,
	}, nil
}

func extractSVGMarkup(raw string) string {
	trimmed := strings.TrimSpace(raw)
	start := strings.Index(strings.ToLower(trimmed), "<svg")
	end := strings.LastIndex(strings.ToLower(trimmed), "</svg>")
	if start >= 0 && end > start {
		return trimmed[start : end+len("</svg>")]
	}
	return trimmed
}

func (h *ProviderMediaHost) ExecuteVideo(
	ctx context.Context,
	connectorRecord connector.ConnectorRecord,
	target CloudDialectTarget,
	req *nimillm.VideoRequest,
	media mediacustody.ResolvedMedia,
	audit MediaDispatchAudit,
) (response MediaResponse, executionErr error) {
	defer observeConnectionFailure(h.connectors, h.audit, connectorRecord)(&executionErr)
	if err := h.recordDispatch(audit, "dispatch", runtimev1.ReasonCode_ACTION_EXECUTED, false); err != nil {
		return MediaResponse{}, err
	}
	if h == nil || req == nil {
		err := grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_CONFIG_INVALID)
		return MediaResponse{}, h.auditedError(audit, "error", err)
	}
	reg := h.dialectRegistry()
	videoDialect, err := reg.ResolveVideo(target.WireDialect())
	if err != nil {
		return MediaResponse{}, h.auditedError(audit, "error", err)
	}
	baseCtx := ctx
	ctx = h.jobOutboundContext(ctx, connectorRecord, audit)
	remoteTarget, err := requestScopedProviderTarget(ctx, h.connectors, h.allowLoopback, audit.AccountID, connectorRecord, target)
	if err != nil {
		return MediaResponse{}, h.auditedError(audit, "error", err)
	}
	defer clearRequestScopedProviderTarget(remoteTarget)

	dialectTarget := buildDialectTarget(connectorRecord, target, remoteTarget)
	defer clearDialectTarget(&dialectTarget)

	videoReq := *req
	if target.WireDialect() == nimillm.DialectDashScopeVideo {
		if err := nimillm.ValidateDashScopeVideoRequest(&videoReq); err != nil {
			return MediaResponse{}, h.auditedError(audit, dispatchExit(ctx, "error"), err)
		}
		if nimillm.DashScopeVideoMediaRequiresOSS(media) {
			jobID, jErr := connector.JobIDForCredentialCustodyRef(connectorRecord.CredentialCustodyRef)
			if jErr != nil {
				return MediaResponse{}, h.auditedError(audit, "input_storage_error", jErr)
			}
			prepare := h.jobOutboundContext(WithJobDispatchIntent(baseCtx, nil), connectorRecord, audit)
			client, ossErr := h.openOSSInputClient(prepare, remoteTarget.MediaStorage)
			if ossErr != nil {
				return MediaResponse{}, h.auditedError(audit, "input_storage_error", ossErr)
			}
			defer client.Close()
			var ossObjects []nimillm.OSSInputObject
			defer func() {
				if len(ossObjects) == 0 || errors.Is(executionErr, nimillm.ErrAsyncTaskYielded) {
					return
				}
				cleanupCtx, cancel := context.WithTimeout(context.WithoutCancel(prepare), 20*time.Second)
				defer cancel()
				result := client.Cleanup(cleanupCtx, ossObjects)
				_ = h.recordOSSInputCleanup(audit, result)
				if err := reportInputCleanup(baseCtx, result); err != nil && executionErr == nil {
					capabilitydriver.CloseArtifactBodies(response.ArtifactBodies)
					response = MediaResponse{}
					executionErr = err
				}
			}()
			urls, attempted, prepErr := nimillm.PrepareDashScopeOSSInputs(prepare, client, jobID, media)
			ossObjects = attempted
			if prepErr != nil {
				return MediaResponse{}, h.auditedError(audit, "input_storage_error", prepErr)
			}
			if len(urls) > 0 {
				videoReq.PreparedOSSURLs = urls
			}
		}
	}

	if target.WireDialect() == nimillm.DialectPikaVideo {
		prepare := h.jobOutboundContext(WithJobDispatchIntent(baseCtx, nil), connectorRecord, audit)
		uploads, prepErr := nimillm.PreparePikaDialectInputs(prepare, dialectTarget, media, videoReq.PikaUploadRecorder)
		if prepErr != nil {
			if len(uploads) > 0 {
				cfg := nimillm.MediaAdapterConfig{
					BaseURL:               remoteTarget.Endpoint,
					APIKey:                remoteTarget.APIKey,
					Headers:               cloneRemoteHeaders(remoteTarget.Headers),
					AllowLoopbackEndpoint: h.allowLoopback,
				}
				cleanupRes := nimillm.CleanupPikaInputs(prepare, cfg, uploads)
				_ = h.recordPikaInputCleanup(audit, cleanupRes)
				_ = reportInputCleanup(baseCtx, cleanupRes)
			}
			return MediaResponse{}, h.auditedError(audit, dispatchExit(ctx, "error"), prepErr)
		}
		if len(uploads) > 0 {
			videoReq.PreparedPikaInputs = uploads
		}
	}

	dispatchCtx := nimillm.WithProviderDispatchObserver(ctx, func() { NotifyImmediateDispatch(ctx) })
	attempt := aitelemetry.Begin(ctx)
	var reportedUsage *runtimev1.UsageStats
	defer func() { finishCloudAttempt(attempt, reportedUsage, executionErr) }()

	receipt, subErr := videoDialect.SubmitVideo(dispatchCtx, dialectTarget, &videoReq, media)
	if subErr != nil {
		if nimillm.IsNativeCreateResponseUnavailable(subErr) {
			attempt.Unknown()
		}
		return MediaResponse{}, h.auditedError(audit, dispatchExit(ctx, "error"), subErr)
	}
	res, pollErr := h.finishAsyncDialectTask(dispatchCtx, reg, dialectTarget, receipt, audit)
	reportedUsage = res.Usage
	if pollErr != nil {
		if errors.Is(pollErr, nimillm.ErrAsyncTaskYielded) {
			return MediaResponse{}, nimillm.ErrAsyncTaskYielded
		}
		return MediaResponse{}, h.auditedError(audit, dispatchExit(ctx, "error"), pollErr)
	}
	if err := h.recordDispatch(audit, "complete", runtimev1.ReasonCode_ACTION_EXECUTED, false); err != nil {
		capabilitydriver.CloseArtifactBodies(res.ArtifactBodies)
		return MediaResponse{}, err
	}
	return res, nil
}

func (h *ProviderMediaHost) ExecuteWorld(
	ctx context.Context,
	connectorRecord connector.ConnectorRecord,
	target CloudDialectTarget,
	req *nimillm.WorldRequest,
	media mediacustody.ResolvedMedia,
	audit MediaDispatchAudit,
) (response MediaResponse, executionErr error) {
	defer observeConnectionFailure(h.connectors, h.audit, connectorRecord)(&executionErr)
	if err := h.recordDispatch(audit, "dispatch", runtimev1.ReasonCode_ACTION_EXECUTED, false); err != nil {
		return MediaResponse{}, err
	}
	if h == nil || req == nil {
		err := grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_CONFIG_INVALID)
		return MediaResponse{}, h.auditedError(audit, "error", err)
	}
	reg := h.dialectRegistry()
	worldDialect, err := reg.ResolveWorld(target.WireDialect())
	if err != nil {
		return MediaResponse{}, h.auditedError(audit, "error", err)
	}
	ctx = h.jobOutboundContext(ctx, connectorRecord, audit)
	remoteTarget, err := requestScopedProviderTarget(ctx, h.connectors, h.allowLoopback, audit.AccountID, connectorRecord, target)
	if err != nil {
		return MediaResponse{}, h.auditedError(audit, "error", err)
	}
	defer clearRequestScopedProviderTarget(remoteTarget)

	dialectTarget := buildDialectTarget(connectorRecord, target, remoteTarget)
	defer clearDialectTarget(&dialectTarget)

	dispatchCtx := nimillm.WithProviderDispatchObserver(ctx, func() { NotifyImmediateDispatch(ctx) })
	attempt := aitelemetry.Begin(ctx)
	var reportedUsage *runtimev1.UsageStats
	defer func() { finishCloudAttempt(attempt, reportedUsage, executionErr) }()

	receipt, subErr := worldDialect.SubmitWorld(dispatchCtx, dialectTarget, req, media)
	if subErr != nil {
		return MediaResponse{}, h.auditedError(audit, dispatchExit(ctx, "error"), subErr)
	}
	res, pollErr := h.finishAsyncDialectTask(dispatchCtx, reg, dialectTarget, receipt, audit)
	reportedUsage = res.Usage
	if pollErr != nil {
		if errors.Is(pollErr, nimillm.ErrAsyncTaskYielded) {
			return MediaResponse{}, nimillm.ErrAsyncTaskYielded
		}
		return MediaResponse{}, h.auditedError(audit, dispatchExit(ctx, "error"), pollErr)
	}
	if err := h.recordDispatch(audit, "complete", runtimev1.ReasonCode_ACTION_EXECUTED, false); err != nil {
		capabilitydriver.CloseArtifactBodies(res.ArtifactBodies)
		return MediaResponse{}, err
	}
	return res, nil
}

func (h *ProviderMediaHost) ExecuteSpeech(
	ctx context.Context,
	connectorRecord connector.ConnectorRecord,
	target CloudDialectTarget,
	req *nimillm.SpeechRequest,
	media mediacustody.ResolvedMedia,
	audit MediaDispatchAudit,
) (response MediaResponse, executionErr error) {
	defer observeConnectionFailure(h.connectors, h.audit, connectorRecord)(&executionErr)
	if err := h.recordDispatch(audit, "dispatch", runtimev1.ReasonCode_ACTION_EXECUTED, false); err != nil {
		return MediaResponse{}, err
	}
	if h == nil || req == nil {
		err := grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_CONFIG_INVALID)
		return MediaResponse{}, h.auditedError(audit, "error", err)
	}
	speechDialect, err := h.resolveSpeechDialect(target.WireDialect())
	if err != nil {
		return MediaResponse{}, h.auditedError(audit, "error", err)
	}
	ctx = h.jobOutboundContext(ctx, connectorRecord, audit)
	remoteTarget, err := requestScopedProviderTarget(ctx, h.connectors, h.allowLoopback, audit.AccountID, connectorRecord, target)
	if err != nil {
		return MediaResponse{}, h.auditedError(audit, "error", err)
	}
	defer clearRequestScopedProviderTarget(remoteTarget)

	dialectTarget := buildDialectTarget(connectorRecord, target, remoteTarget)
	defer clearDialectTarget(&dialectTarget)

	dispatchCtx := nimillm.WithProviderDispatchObserver(ctx, func() { NotifyImmediateDispatch(ctx) })
	attempt := aitelemetry.Begin(ctx)
	var reportedUsage *runtimev1.UsageStats
	defer func() { finishCloudAttempt(attempt, reportedUsage, executionErr) }()

	art, synthErr := speechDialect.Synthesize(dispatchCtx, dialectTarget, req, media)
	if synthErr != nil {
		return MediaResponse{}, h.auditedError(audit, dispatchExit(ctx, "error"), synthErr)
	}
	defer func() { _ = art.Close() }()
	reportedUsage = art.Usage
	if ctx.Err() != nil {
		return MediaResponse{}, ctx.Err()
	}

	var payload []byte
	if len(art.Bytes) > 0 {
		payload = append([]byte(nil), art.Bytes...)
	} else if art.Body != nil {
		data, readErr := io.ReadAll(io.LimitReader(art.Body, 64<<20+1))
		if readErr != nil || len(data) == 0 || len(data) > 64<<20 {
			return MediaResponse{}, h.auditedError(audit, "error", grpcerr.WithReasonCode(codes.Internal, runtimev1.ReasonCode_AI_OUTPUT_INVALID))
		}
		payload = data
	}
	if len(payload) == 0 {
		return MediaResponse{}, h.auditedError(audit, "error", grpcerr.WithReasonCode(codes.Internal, runtimev1.ReasonCode_AI_OUTPUT_INVALID))
	}
	mimeType := strings.TrimSpace(art.MIMEType)
	if mimeType == "" {
		mimeType = "audio/mpeg"
	}
	artID := ulid.Make().String()
	sum := sha256.Sum256(payload)
	body, err := capabilitydriver.NewBoundedArtifactBody(payload)
	if err != nil {
		return MediaResponse{}, h.auditedError(audit, "error", err)
	}
	artifact := &runtimev1.ScenarioArtifact{
		ArtifactId:      artID,
		MimeType:        mimeType,
		Bytes:           payload,
		SizeBytes:       int64(len(payload)),
		Sha256:          hex.EncodeToString(sum[:]),
		SampleRateHz:    art.SampleRateHz,
		Channels:        art.Channels,
		DurationMs:      art.DurationMs,
		SpeechAlignment: art.SpeechAlignment,
	}
	if strings.EqualFold(strings.TrimSpace(req.TimingMode), "word") {
		if !strings.HasPrefix(artifact.GetMimeType(), "audio/") ||
			!capabilitydriver.SpeechAlignmentValid(artifact.GetSpeechAlignment()) ||
			artifact.GetSpeechAlignment().GetUnit() != runtimev1.SpeechAlignmentUnit_SPEECH_ALIGNMENT_UNIT_WORD {
			capabilitydriver.CloseArtifactBodies(map[string]*capabilitydriver.ArtifactBody{artID: body})
			return MediaResponse{}, h.auditedError(audit, "error", grpcerr.WithReasonCode(codes.Internal, runtimev1.ReasonCode_AI_OUTPUT_INVALID))
		}
	}
	if err := h.recordDispatch(audit, "complete", runtimev1.ReasonCode_ACTION_EXECUTED, false); err != nil {
		capabilitydriver.CloseArtifactBodies(map[string]*capabilitydriver.ArtifactBody{artID: body})
		return MediaResponse{}, err
	}
	return MediaResponse{
		Artifacts:      []*runtimev1.ScenarioArtifact{artifact},
		ArtifactBodies: map[string]*capabilitydriver.ArtifactBody{artID: body},
		Usage:          art.Usage,
		FinishReason:   runtimev1.FinishReason_FINISH_REASON_STOP,
	}, nil
}

// @nimi-authority: rule.nimi.runtime.ai-provider.r122
func (h *ProviderMediaHost) StreamSpeech(
	ctx context.Context,
	connectorRecord connector.ConnectorRecord,
	target CloudDialectTarget,
	req *nimillm.SpeechRequest,
	media mediacustody.ResolvedMedia,
	onChunk func(MediaStreamChunk) error,
	audit MediaDispatchAudit,
) (response MediaResponse, executionErr error) {
	if h == nil || req == nil || onChunk == nil {
		if err := h.recordDispatch(audit, "dispatch", runtimev1.ReasonCode_ACTION_EXECUTED, false); err != nil {
			return MediaResponse{}, err
		}
		err := grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_CONFIG_INVALID)
		return MediaResponse{}, h.auditedError(audit, "error", err)
	}
	dialectID := strings.TrimSpace(target.WireDialect())
	if nimillm.ValidateDialectID(dialectID) != nil {
		dialectID = strings.TrimSpace(audit.WireDialect)
	}
	if nimillm.ValidateDialectID(dialectID) != nil {
		if resolved, ok := connector.ResolveProviderWireDialect(target.Provider(), aicapabilities.AudioSynthesize, ""); ok {
			dialectID = resolved
		}
	}
	speechDialect, err := h.resolveSpeechDialect(dialectID)
	if err != nil {
		if recErr := h.recordDispatch(audit, "dispatch", runtimev1.ReasonCode_ACTION_EXECUTED, false); recErr != nil {
			return MediaResponse{}, recErr
		}
		return MediaResponse{}, h.auditedError(audit, "error", err)
	}
	target.Dialect = speechDialect.ID()
	usage, _, streamErr := h.StreamSpeechDialect(ctx, connectorRecord, target, speechDialect, req, media, nimillm.AudioChunkEmitterFunc(func(chunk nimillm.SpeechStreamChunk) error {
		return onChunk(MediaStreamChunk{
			Bytes:         append([]byte(nil), chunk.Bytes...),
			MIMEType:      chunk.MIMEType,
			SampleRateHz:  chunk.SampleRateHz,
			FailureReason: chunk.FailureReason,
		})
	}), audit)
	if streamErr != nil {
		return MediaResponse{}, streamErr
	}
	return MediaResponse{
		Usage:        usage,
		FinishReason: runtimev1.FinishReason_FINISH_REASON_STOP,
		Streamed:     true,
	}, nil
}

// StreamSpeechDialect executes a Cloud L2 SpeechDialect in either native
// streaming mode (when dialect.SupportsNativeStream() is true) or simulated
// streaming mode (invoking dialect.Synthesize and chunking cleanly into emit).
func (h *ProviderMediaHost) StreamSpeechDialect(
	ctx context.Context,
	connectorRecord connector.ConnectorRecord,
	target CloudDialectTarget,
	dialect nimillm.SpeechDialect,
	req *nimillm.SpeechRequest,
	media mediacustody.ResolvedMedia,
	emit nimillm.AudioChunkEmitter,
	audit MediaDispatchAudit,
) (usage *runtimev1.UsageStats, simulated bool, executionErr error) {
	defer observeConnectionFailure(h.connectors, h.audit, connectorRecord)(&executionErr)
	if err := h.recordDispatch(audit, "dispatch", runtimev1.ReasonCode_ACTION_EXECUTED, false); err != nil {
		return nil, false, err
	}
	if h == nil || dialect == nil || req == nil || emit == nil {
		err := grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_CONFIG_INVALID)
		return nil, false, h.auditedError(audit, "error", err)
	}
	ctx = h.jobOutboundContext(ctx, connectorRecord, audit)
	remoteTarget, err := requestScopedProviderTarget(ctx, h.connectors, h.allowLoopback, audit.AccountID, connectorRecord, target)
	if err != nil {
		return nil, false, h.auditedError(audit, "error", err)
	}
	defer clearRequestScopedProviderTarget(remoteTarget)

	dialectTarget := buildDialectTarget(connectorRecord, target, remoteTarget)
	defer clearDialectTarget(&dialectTarget)

	dispatchCtx := nimillm.WithProviderDispatchObserver(ctx, func() { NotifyImmediateDispatch(ctx) })
	attempt := aitelemetry.Begin(ctx)
	var reportedUsage *runtimev1.UsageStats
	defer func() { finishCloudAttempt(attempt, reportedUsage, executionErr) }()

	if dialect.SupportsNativeStream() {
		wrappedEmit := nimillm.AudioChunkEmitterFunc(func(chunk nimillm.SpeechStreamChunk) error {
			if chunk.Usage != nil {
				reportedUsage = chunk.Usage
			}
			return emit.Emit(chunk)
		})
		if err := dialect.SynthesizeStream(dispatchCtx, dialectTarget, req, media, wrappedEmit); err != nil {
			return nil, false, h.auditedError(audit, dispatchExit(ctx, "error"), err)
		}
		if err := h.recordDispatch(audit, "complete", runtimev1.ReasonCode_ACTION_EXECUTED, false); err != nil {
			return nil, false, err
		}
		return reportedUsage, false, nil
	}

	art, err := dialect.Synthesize(dispatchCtx, dialectTarget, req, media)
	if err != nil {
		return nil, true, h.auditedError(audit, dispatchExit(ctx, "error"), err)
	}
	defer func() { _ = art.Close() }()
	reportedUsage = art.Usage

	if err := chunkSimulatedSpeechArtifact(dispatchCtx, art, defaultSimulatedSpeechChunkSize, emit); err != nil {
		return reportedUsage, true, h.auditedError(audit, dispatchExit(ctx, "error"), err)
	}
	if err := h.recordDispatch(audit, "complete", runtimev1.ReasonCode_ACTION_EXECUTED, false); err != nil {
		return reportedUsage, true, err
	}
	return reportedUsage, true, nil
}

func (h *ProviderMediaHost) ExecuteTranscribe(
	ctx context.Context,
	connectorRecord connector.ConnectorRecord,
	target CloudDialectTarget,
	req *nimillm.TranscribeRequest,
	media mediacustody.ResolvedMedia,
	audit MediaDispatchAudit,
) (response MediaResponse, executionErr error) {
	defer observeConnectionFailure(h.connectors, h.audit, connectorRecord)(&executionErr)
	if err := h.recordDispatch(audit, "dispatch", runtimev1.ReasonCode_ACTION_EXECUTED, false); err != nil {
		return MediaResponse{}, err
	}
	if h == nil || req == nil {
		err := grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_CONFIG_INVALID)
		return MediaResponse{}, h.auditedError(audit, "error", err)
	}
	sttDialect, err := h.dialectRegistry().ResolveTranscribe(target.WireDialect())
	if err != nil {
		return MediaResponse{}, h.auditedError(audit, "error", err)
	}
	ctx = h.jobOutboundContext(ctx, connectorRecord, audit)
	remoteTarget, err := requestScopedProviderTarget(ctx, h.connectors, h.allowLoopback, audit.AccountID, connectorRecord, target)
	if err != nil {
		return MediaResponse{}, h.auditedError(audit, "error", err)
	}
	defer clearRequestScopedProviderTarget(remoteTarget)

	dialectTarget := buildDialectTarget(connectorRecord, target, remoteTarget)
	defer clearDialectTarget(&dialectTarget)

	dispatchCtx := nimillm.WithProviderDispatchObserver(ctx, func() { NotifyImmediateDispatch(ctx) })
	attempt := aitelemetry.Begin(ctx)
	var reportedUsage *runtimev1.UsageStats
	defer func() { finishCloudAttempt(attempt, reportedUsage, executionErr) }()

	sttResp, sttErr := sttDialect.Transcribe(dispatchCtx, dialectTarget, req, media)
	if sttResp != nil {
		reportedUsage = sttResp.Usage
	}
	if sttErr != nil {
		return MediaResponse{}, h.auditedError(audit, dispatchExit(ctx, "error"), sttErr)
	}
	if ctx.Err() != nil {
		return MediaResponse{}, ctx.Err()
	}
	if sttResp == nil {
		return MediaResponse{}, h.auditedError(audit, "error", grpcerr.WithReasonCode(codes.Internal, runtimev1.ReasonCode_AI_OUTPUT_INVALID))
	}

	var payload []byte
	mimeType := "text/plain"
	if strings.TrimSpace(sttResp.Language) != "" || len(sttResp.Segments) > 0 || req.Diarize || len(req.TimestampGranularities) > 0 {
		transcript := speechTranscriptFromTranscribeResponse(sttResp, req)
		encoded, marshalErr := (protojson.MarshalOptions{UseProtoNames: true}).Marshal(transcript)
		if marshalErr != nil {
			return MediaResponse{}, h.auditedError(audit, "error", grpcerr.WrapWithReasonCode(codes.Internal, runtimev1.ReasonCode_AI_OUTPUT_INVALID, marshalErr, grpcerr.ReasonOptions{}))
		}
		payload = encoded
		mimeType = localexecution.SpeechTranscriptMIME
	} else {
		payload = []byte(sttResp.Text)
	}
	artID := ulid.Make().String()
	sum := sha256.Sum256(payload)
	body, err := capabilitydriver.NewBoundedArtifactBody(payload)
	if err != nil {
		return MediaResponse{}, h.auditedError(audit, "error", err)
	}
	if err := h.recordDispatch(audit, "complete", runtimev1.ReasonCode_ACTION_EXECUTED, false); err != nil {
		capabilitydriver.CloseArtifactBodies(map[string]*capabilitydriver.ArtifactBody{artID: body})
		return MediaResponse{}, err
	}
	return MediaResponse{
		Artifacts: []*runtimev1.ScenarioArtifact{{
			ArtifactId: artID,
			MimeType:   mimeType,
			Bytes:      payload,
			SizeBytes:  int64(len(payload)),
			Sha256:     hex.EncodeToString(sum[:]),
			DurationMs: sttResp.DurationMs,
		}},
		ArtifactBodies: map[string]*capabilitydriver.ArtifactBody{artID: body},
		Usage:          sttResp.Usage,
		FinishReason:   runtimev1.FinishReason_FINISH_REASON_STOP,
	}, nil
}

func speechTranscriptFromTranscribeResponse(resp *nimillm.TranscribeResponse, req *nimillm.TranscribeRequest) *runtimev1.SpeechTranscript {
	status := runtimev1.SpeechTranscriptStatus_SPEECH_TRANSCRIPT_STATUS_TRANSCRIBED
	if strings.TrimSpace(resp.Text) == "" {
		status = runtimev1.SpeechTranscriptStatus_SPEECH_TRANSCRIPT_STATUS_NO_SPEECH
	}
	out := &runtimev1.SpeechTranscript{
		Status:   status,
		Text:     resp.Text,
		Language: resp.Language,
	}
	var intervals []*runtimev1.SpeechSpeakerInterval
	for _, seg := range resp.Segments {
		if req == nil || len(req.TimestampGranularities) > 0 {
			for _, w := range seg.Words {
				out.Words = append(out.Words, &runtimev1.SpeechTranscriptWord{
					Text:         w.Word,
					StartSeconds: float64(w.StartMs) / 1000.0,
					EndSeconds:   float64(w.EndMs) / 1000.0,
				})
			}
		}
		if strings.TrimSpace(seg.Speaker) != "" {
			intervals = append(intervals, &runtimev1.SpeechSpeakerInterval{
				SpeakerId:    strings.TrimSpace(seg.Speaker),
				StartSeconds: float64(seg.StartMs) / 1000.0,
				EndSeconds:   float64(seg.EndMs) / 1000.0,
			})
		}
	}
	if req != nil && req.Diarize {
		dStatus := runtimev1.SpeechDiarizationStatus_SPEECH_DIARIZATION_STATUS_NO_SPEAKERS
		if len(intervals) > 0 {
			dStatus = runtimev1.SpeechDiarizationStatus_SPEECH_DIARIZATION_STATUS_DIARIZED
		}
		out.Diarization = &runtimev1.SpeechDiarization{
			Status:          dStatus,
			DurationSeconds: float64(resp.DurationMs) / 1000.0,
			Intervals:       intervals,
		}
	}
	return out
}

func (h *ProviderMediaHost) ExecuteMusic(
	ctx context.Context,
	connectorRecord connector.ConnectorRecord,
	target CloudDialectTarget,
	req *nimillm.MusicRequest,
	media mediacustody.ResolvedMedia,
	audit MediaDispatchAudit,
) (response MediaResponse, executionErr error) {
	defer observeConnectionFailure(h.connectors, h.audit, connectorRecord)(&executionErr)
	if err := h.recordDispatch(audit, "dispatch", runtimev1.ReasonCode_ACTION_EXECUTED, false); err != nil {
		return MediaResponse{}, err
	}
	if h == nil || req == nil {
		err := grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_CONFIG_INVALID)
		return MediaResponse{}, h.auditedError(audit, "error", err)
	}
	ctx = h.jobOutboundContext(ctx, connectorRecord, audit)
	remoteTarget, err := requestScopedProviderTarget(ctx, h.connectors, h.allowLoopback, audit.AccountID, connectorRecord, target)
	if err != nil {
		return MediaResponse{}, h.auditedError(audit, "error", err)
	}
	defer clearRequestScopedProviderTarget(remoteTarget)

	dialectTarget := buildDialectTarget(connectorRecord, target, remoteTarget)
	defer clearDialectTarget(&dialectTarget)

	dispatchCtx := nimillm.WithProviderDispatchObserver(ctx, func() { NotifyImmediateDispatch(ctx) })
	attempt := aitelemetry.Begin(ctx)
	var reportedUsage *runtimev1.UsageStats
	defer func() { finishCloudAttempt(attempt, reportedUsage, executionErr) }()

	reg := h.dialectRegistry()
	if musicDialect, err := reg.ResolveMusic(target.WireDialect()); err == nil && musicDialect != nil {
		res, genErr := musicDialect.GenerateMusic(dispatchCtx, dialectTarget, req, media)
		if res != nil {
			reportedUsage = res.Usage
		}
		if genErr != nil {
			if errors.Is(genErr, nimillm.ErrFiniteMediaResultOwned) || errors.Is(genErr, nimillm.ErrAsyncTaskYielded) {
				_ = h.recordDispatch(audit, "complete", runtimev1.ReasonCode_ACTION_EXECUTED, false)
				return MediaResponse{}, genErr
			}
			return MediaResponse{}, h.auditedError(audit, dispatchExit(ctx, "error"), genErr)
		}
		return h.finalizeMediaResult(ctx, audit, res)
	}

	asyncDialect, err := reg.ResolveAsyncMusic(target.WireDialect())
	if err != nil {
		return MediaResponse{}, h.auditedError(audit, "error", err)
	}
	receipt, subErr := asyncDialect.SubmitMusic(dispatchCtx, dialectTarget, req, media)
	if subErr != nil {
		return MediaResponse{}, h.auditedError(audit, dispatchExit(ctx, "error"), subErr)
	}
	res, pollErr := h.finishAsyncDialectTask(dispatchCtx, reg, dialectTarget, receipt, audit)
	reportedUsage = res.Usage
	if pollErr != nil {
		if errors.Is(pollErr, nimillm.ErrAsyncTaskYielded) {
			return MediaResponse{}, nimillm.ErrAsyncTaskYielded
		}
		return MediaResponse{}, h.auditedError(audit, dispatchExit(ctx, "error"), pollErr)
	}
	if err := h.recordDispatch(audit, "complete", runtimev1.ReasonCode_ACTION_EXECUTED, false); err != nil {
		capabilitydriver.CloseArtifactBodies(res.ArtifactBodies)
		return MediaResponse{}, err
	}
	return res, nil
}

func (h *ProviderMediaHost) ExecuteSoundEffect(
	ctx context.Context,
	connectorRecord connector.ConnectorRecord,
	target CloudDialectTarget,
	req *nimillm.SoundEffectRequest,
	audit MediaDispatchAudit,
) (response MediaResponse, executionErr error) {
	defer observeConnectionFailure(h.connectors, h.audit, connectorRecord)(&executionErr)
	if err := h.recordDispatch(audit, "dispatch", runtimev1.ReasonCode_ACTION_EXECUTED, false); err != nil {
		return MediaResponse{}, err
	}
	if h == nil || req == nil {
		err := grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_CONFIG_INVALID)
		return MediaResponse{}, h.auditedError(audit, "error", err)
	}
	sfxDialect, err := h.dialectRegistry().ResolveSoundEffect(target.WireDialect())
	if err != nil {
		return MediaResponse{}, h.auditedError(audit, "error", err)
	}
	ctx = h.jobOutboundContext(ctx, connectorRecord, audit)
	remoteTarget, err := requestScopedProviderTarget(ctx, h.connectors, h.allowLoopback, audit.AccountID, connectorRecord, target)
	if err != nil {
		return MediaResponse{}, h.auditedError(audit, "error", err)
	}
	defer clearRequestScopedProviderTarget(remoteTarget)

	dialectTarget := buildDialectTarget(connectorRecord, target, remoteTarget)
	defer clearDialectTarget(&dialectTarget)

	dispatchCtx := nimillm.WithProviderDispatchObserver(ctx, func() { NotifyImmediateDispatch(ctx) })
	attempt := aitelemetry.Begin(ctx)
	var reportedUsage *runtimev1.UsageStats
	defer func() { finishCloudAttempt(attempt, reportedUsage, executionErr) }()

	res, genErr := sfxDialect.GenerateSoundEffect(dispatchCtx, dialectTarget, req)
	if res != nil {
		reportedUsage = res.Usage
	}
	if genErr != nil {
		return MediaResponse{}, h.auditedError(audit, dispatchExit(ctx, "error"), genErr)
	}
	return h.finalizeMediaResult(ctx, audit, res)
}

func (h *ProviderMediaHost) ExecuteVoiceWorkflow(
	ctx context.Context,
	connectorRecord connector.ConnectorRecord,
	target CloudDialectTarget,
	req *nimillm.VoiceCreateRequest,
	media mediacustody.ResolvedMedia,
	audit MediaDispatchAudit,
) (response VoiceWorkflowResponse, executionErr error) {
	defer observeConnectionFailure(h.connectors, h.audit, connectorRecord)(&executionErr)
	if err := h.recordDispatch(audit, "dispatch", runtimev1.ReasonCode_ACTION_EXECUTED, false); err != nil {
		return VoiceWorkflowResponse{}, err
	}
	if h == nil || req == nil {
		err := grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_CONFIG_INVALID)
		return VoiceWorkflowResponse{}, h.auditedError(audit, "error", err)
	}
	voiceDialect, err := h.dialectRegistry().ResolveVoice(target.WireDialect())
	if err != nil {
		return VoiceWorkflowResponse{}, h.auditedError(audit, "error", err)
	}
	ctx = h.jobOutboundContext(ctx, connectorRecord, audit)
	remoteTarget, err := requestScopedProviderTarget(ctx, h.connectors, h.allowLoopback, audit.AccountID, connectorRecord, target)
	if err != nil {
		return VoiceWorkflowResponse{}, h.auditedError(audit, "error", err)
	}
	defer clearRequestScopedProviderTarget(remoteTarget)

	dialectTarget := buildDialectTarget(connectorRecord, target, remoteTarget)
	defer clearDialectTarget(&dialectTarget)

	dispatchCtx := nimillm.WithProviderDispatchObserver(ctx, func() { NotifyImmediateDispatch(ctx) })
	attempt := aitelemetry.Begin(ctx)
	defer func() { finishCloudAttempt(attempt, response.Usage, executionErr) }()

	result, createErr := voiceDialect.CreateVoice(dispatchCtx, dialectTarget, req, media)
	if result != nil {
		response = VoiceWorkflowResponse{
			ProviderVoiceRef: result.ProviderVoiceRef,
			ProviderJobID:    result.ProviderJobID,
			PreviewAudio:     append([]byte(nil), result.PreviewAudio...),
			PreviewMime:      result.PreviewMIME,
			Usage:            result.Usage,
		}
		if !result.ExpiresAt.IsZero() {
			response.ExpiresAt = timestamppb.New(result.ExpiresAt)
		}
		if len(result.Metadata) > 0 {
			metaMap := make(map[string]any, len(result.Metadata))
			for k, v := range result.Metadata {
				metaMap[k] = v
			}
			metadata, metaErr := structpb.NewStruct(metaMap)
			if metaErr != nil {
				return response, h.auditedError(audit, "error", grpcerr.WrapWithReasonCode(codes.Internal, runtimev1.ReasonCode_AI_OUTPUT_INVALID, metaErr, grpcerr.ReasonOptions{}))
			}
			response.Metadata = metadata
		}
	}
	if createErr != nil {
		return response, h.auditedError(audit, dispatchExit(ctx, "error"), createErr)
	}
	if err := h.recordDispatch(audit, "complete", runtimev1.ReasonCode_ACTION_EXECUTED, false); err != nil {
		return response, err
	}
	return response, nil
}

func (h *ProviderMediaHost) DeleteVoiceAsset(
	ctx context.Context,
	connectorRecord connector.ConnectorRecord,
	target CloudDialectTarget,
	providerVoiceRef string,
	audit MediaDispatchAudit,
) (executionErr error) {
	defer observeConnectionFailure(h.connectors, h.audit, connectorRecord)(&executionErr)
	if err := h.recordDispatch(audit, "dispatch", runtimev1.ReasonCode_ACTION_EXECUTED, false); err != nil {
		return err
	}
	providerVoiceRef = strings.TrimSpace(providerVoiceRef)
	if h == nil || providerVoiceRef == "" {
		return h.auditedError(audit, "error", grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_CONFIG_INVALID))
	}
	voiceDialect, err := h.dialectRegistry().ResolveVoice(target.WireDialect())
	if err != nil {
		return h.auditedError(audit, "error", err)
	}
	ctx = h.jobOutboundContext(ctx, connectorRecord, audit)
	remoteTarget, err := requestScopedProviderTarget(ctx, h.connectors, h.allowLoopback, audit.AccountID, connectorRecord, target)
	if err != nil {
		return h.auditedError(audit, "error", err)
	}
	defer clearRequestScopedProviderTarget(remoteTarget)

	dialectTarget := buildDialectTarget(connectorRecord, target, remoteTarget)
	defer clearDialectTarget(&dialectTarget)

	if err := voiceDialect.DeleteVoice(ctx, dialectTarget, providerVoiceRef); err != nil {
		return h.auditedError(audit, dispatchExit(ctx, "error"), err)
	}
	return h.recordDispatch(audit, "complete", runtimev1.ReasonCode_ACTION_EXECUTED, false)
}

func (h *ProviderMediaHost) finalizeMediaResult(ctx context.Context, audit MediaDispatchAudit, res *nimillm.MediaResult) (MediaResponse, error) {
	if res == nil {
		return MediaResponse{}, h.auditedError(audit, "error", grpcerr.WithReasonCode(codes.Internal, runtimev1.ReasonCode_AI_OUTPUT_INVALID))
	}
	if ctx.Err() != nil {
		closeNimiArtifactBodies(res.ArtifactBodies)
		return MediaResponse{}, ctx.Err()
	}
	if err := h.recordDispatch(audit, "complete", runtimev1.ReasonCode_ACTION_EXECUTED, false); err != nil {
		closeNimiArtifactBodies(res.ArtifactBodies)
		return MediaResponse{}, err
	}
	bodies, err := cloudArtifactBodiesFromNimi(res.ArtifactBodies)
	if err != nil {
		return MediaResponse{}, h.auditedError(audit, "error", err)
	}
	return MediaResponse{
		Artifacts:      res.Artifacts,
		ArtifactBodies: bodies,
		Usage:          res.Usage,
		FinishReason:   runtimev1.FinishReason_FINISH_REASON_STOP,
	}, nil
}

func (h *ProviderMediaHost) finishAsyncDialectTask(
	ctx context.Context,
	reg *nimillm.DialectRegistry,
	dialectTarget nimillm.DialectTarget,
	receipt *nimillm.AsyncTaskReceipt,
	audit MediaDispatchAudit,
) (MediaResponse, error) {
	if nimillm.HasAsyncTaskPublisher(ctx) {
		if _, err := nimillm.PublishAsyncTaskReceipt(ctx, receipt); err != nil {
			if errors.Is(err, nimillm.ErrAsyncTaskYielded) {
				_ = h.recordDispatch(audit, "complete", runtimev1.ReasonCode_ACTION_EXECUTED, false)
				return MediaResponse{}, nimillm.ErrAsyncTaskYielded
			}
			return MediaResponse{}, err
		}
	}
	return h.pollAsyncDialectTask(ctx, reg, dialectTarget, receipt)
}

func (h *ProviderMediaHost) pollAsyncDialectTask(
	ctx context.Context,
	reg *nimillm.DialectRegistry,
	dialectTarget nimillm.DialectTarget,
	receipt *nimillm.AsyncTaskReceipt,
) (MediaResponse, error) {
	if receipt == nil {
		return MediaResponse{}, grpcerr.WithReasonCode(codes.Internal, runtimev1.ReasonCode_AI_OUTPUT_INVALID)
	}
	engine := nimillm.NewAsyncTaskEngine(reg)
	interval := defaultAsyncPollInitialInterval
	for {
		if ctx.Err() != nil {
			return MediaResponse{}, ctx.Err()
		}
		state, obs, err := engine.ObserveTask(ctx, dialectTarget, receipt)
		if err != nil {
			return MediaResponse{}, err
		}
		switch state {
		case nimillm.AsyncTaskStateSucceeded:
			bodiesMap, openErr := engine.OpenArtifacts(ctx, dialectTarget, receipt, obs)
			if openErr != nil {
				return MediaResponse{}, openErr
			}
			bodies, convErr := cloudArtifactBodiesFromNimi(bodiesMap)
			if convErr != nil {
				return MediaResponse{}, convErr
			}
			var artifacts []*runtimev1.ScenarioArtifact
			var usage *runtimev1.UsageStats
			if obs != nil {
				artifacts = obs.Artifacts
				usage = obs.Usage
			}
			return MediaResponse{
				Artifacts:      artifacts,
				ArtifactBodies: bodies,
				Usage:          usage,
				FinishReason:   runtimev1.FinishReason_FINISH_REASON_STOP,
			}, nil
		case nimillm.AsyncTaskStateFailed:
			return MediaResponse{}, asyncObservationFailureError(receipt.DialectID, obs)
		case nimillm.AsyncTaskStateCanceled:
			return MediaResponse{}, grpcerr.WithReasonCode(codes.Canceled, runtimev1.ReasonCode_AI_PROVIDER_TASK_CANCELED)
		}
		wait := interval
		if obs != nil && obs.NextPollAfter > 0 {
			wait = obs.NextPollAfter
		}
		if wait > defaultAsyncPollMaxInterval {
			wait = defaultAsyncPollMaxInterval
		}
		timer := time.NewTimer(wait)
		select {
		case <-ctx.Done():
			timer.Stop()
			return MediaResponse{}, ctx.Err()
		case <-timer.C:
		}
		if interval < defaultAsyncPollMaxInterval {
			interval = min(interval*2, defaultAsyncPollMaxInterval)
		}
	}
}

func (h *ProviderMediaHost) resolveSpeechDialect(dialectID string) (nimillm.SpeechDialect, error) {
	return h.dialectRegistry().ResolveSpeech(dialectID)
}

func cloudArtifactBodiesFromNimi(values map[string]*nimillm.MediaArtifactBody) (map[string]*capabilitydriver.ArtifactBody, error) {
	if len(values) == 0 {
		return nil, nil
	}
	out := make(map[string]*capabilitydriver.ArtifactBody, len(values))
	for artifactID, body := range values {
		if strings.TrimSpace(artifactID) == "" || body == nil || (len(body.Bytes) == 0) == (body.Stream == nil) {
			closeNimiArtifactBodies(values)
			capabilitydriver.CloseArtifactBodies(out)
			return nil, fmt.Errorf("provider artifact body handoff is invalid")
		}
		var (
			converted *capabilitydriver.ArtifactBody
			err       error
		)
		if body.Stream != nil {
			converted, err = capabilitydriver.NewIncrementalArtifactBody(body.Stream)
			body.Stream = nil
		} else {
			converted, err = capabilitydriver.NewBoundedArtifactBody(body.Bytes)
		}
		if err != nil {
			closeNimiArtifactBodies(values)
			capabilitydriver.CloseArtifactBodies(out)
			return nil, err
		}
		out[artifactID] = converted
	}
	return out, nil
}

func closeNimiArtifactBodies(values map[string]*nimillm.MediaArtifactBody) {
	for _, body := range values {
		if body != nil && body.Stream != nil {
			_ = body.Stream.Close()
			body.Stream = nil
		}
	}
}

func cloneRemoteHeaders(input map[string]string) map[string]string {
	if len(input) == 0 {
		return nil
	}
	out := make(map[string]string, len(input))
	for key, value := range input {
		out[key] = value
	}
	return out
}

func chunkSimulatedSpeechArtifact(
	ctx context.Context,
	art *nimillm.SpeechArtifact,
	chunkSize int,
	emit nimillm.AudioChunkEmitter,
) error {
	if art == nil {
		return grpcerr.WithReasonCode(codes.Internal, runtimev1.ReasonCode_AI_OUTPUT_INVALID)
	}
	if chunkSize <= 0 {
		chunkSize = defaultSimulatedSpeechChunkSize
	}
	mimeType := strings.TrimSpace(art.MIMEType)
	if mimeType == "" {
		mimeType = "application/octet-stream"
	}
	if len(art.Bytes) > 0 {
		for offset := 0; offset < len(art.Bytes); offset += chunkSize {
			if ctx != nil && ctx.Err() != nil {
				return ctx.Err()
			}
			end := min(offset+chunkSize, len(art.Bytes))
			if err := emit.Emit(nimillm.SpeechStreamChunk{
				Bytes:        append([]byte(nil), art.Bytes[offset:end]...),
				MIMEType:     mimeType,
				SampleRateHz: art.SampleRateHz,
			}); err != nil {
				return err
			}
		}
		return nil
	}
	if art.Body == nil {
		return grpcerr.WithReasonCode(codes.Internal, runtimev1.ReasonCode_AI_OUTPUT_INVALID)
	}
	buf := make([]byte, chunkSize)
	emitted := false
	for {
		if ctx != nil && ctx.Err() != nil {
			return ctx.Err()
		}
		n, readErr := art.Body.Read(buf)
		if n > 0 {
			emitted = true
			if err := emit.Emit(nimillm.SpeechStreamChunk{
				Bytes:        append([]byte(nil), buf[:n]...),
				MIMEType:     mimeType,
				SampleRateHz: art.SampleRateHz,
			}); err != nil {
				return err
			}
		}
		if errors.Is(readErr, io.EOF) {
			break
		}
		if readErr != nil {
			return readErr
		}
	}
	if !emitted {
		return grpcerr.WithReasonCode(codes.Internal, runtimev1.ReasonCode_AI_OUTPUT_INVALID)
	}
	return nil
}

type privateMediaPollState struct {
	mu            sync.Mutex
	providerJobID string
	retryCount    int32
	nextPollAt    *timestamppb.Timestamp
	lastError     string
}

func (s *privateMediaPollState) UpdatePollState(providerPrivateID string, providerJobID string, retryCount int32, nextPollAt *timestamppb.Timestamp, lastError string) {
	_ = providerPrivateID
	if s == nil {
		return
	}
	s.mu.Lock()
	s.providerJobID = strings.TrimSpace(providerJobID)
	s.retryCount = retryCount
	if nextPollAt != nil {
		s.nextPollAt = timestamppb.New(nextPollAt.AsTime())
	} else {
		s.nextPollAt = nil
	}
	s.lastError = strings.TrimSpace(lastError)
	s.mu.Unlock()
}

func (h *ProviderMediaHost) recordDispatch(audit MediaDispatchAudit, phase string, reason runtimev1.ReasonCode, providerStopGuaranteed bool, cleanup ...*nimillm.ProviderTaskCleanupObservation) error {
	if h == nil || h.audit == nil {
		return grpcerr.WithReasonCode(codes.Internal, runtimev1.ReasonCode_AI_PROVIDER_INTERNAL)
	}
	payload, err := structpb.NewStruct(map[string]any{
		"ai_config_route":          "cloud",
		"capability_contract":      strings.TrimSpace(audit.CapabilityContract),
		"implementation_id":        strings.TrimSpace(audit.ImplementationID),
		"driver_id":                strings.TrimSpace(audit.DriverID),
		"driver_dialect":           strings.TrimSpace(audit.DriverDialect),
		"connector_id":             strings.TrimSpace(audit.ConnectorID),
		"provider":                 strings.TrimSpace(audit.Provider),
		"provider_model_id":        strings.TrimSpace(audit.ProviderModelID),
		"wire_dialect":             strings.TrimSpace(audit.WireDialect),
		"provider_region":          strings.TrimSpace(audit.Region),
		"remote_execution_host":    ProviderHTTPMediaHostID,
		"dispatch_phase":           strings.TrimSpace(phase),
		"polling_visibility":       "remote_host_private",
		"cancel_semantics":         "best_effort_transport_and_local_wait_provider_stop_not_guaranteed",
		"provider_stop_guaranteed": providerStopGuaranteed,
	})
	if err != nil {
		return grpcerr.WrapWithReasonCode(codes.Internal, runtimev1.ReasonCode_AI_PROVIDER_INTERNAL, err, grpcerr.ReasonOptions{})
	}
	if len(cleanup) > 0 && cleanup[0] != nil {
		payload.Fields["provider_cleanup_outcome"] = structpb.NewStringValue(string(cleanup[0].Outcome))
		payload.Fields["provider_cleanup_reason"] = structpb.NewStringValue(cleanup[0].ReasonCode.String())
		if resources := cleanup[0].GeminiResources; resources != nil {
			payload.Fields["provider_file_cleanup"] = structpb.NewStringValue(resources.FileState)
			payload.Fields["provider_interaction_cleanup"] = structpb.NewStringValue(resources.InteractionState)
		}
		if resources := cleanup[0].OSSInputs; resources != nil {
			payload.Fields["oss_input_cleanup"] = structpb.NewStringValue(resources.State)
			payload.Fields["oss_inputs_deleted"] = structpb.NewNumberValue(float64(resources.Deleted))
			payload.Fields["oss_inputs_absent"] = structpb.NewNumberValue(float64(resources.Absent))
			payload.Fields["oss_inputs_failed"] = structpb.NewNumberValue(float64(resources.Failed))
			payload.Fields["oss_inputs_unconfirmed"] = structpb.NewNumberValue(float64(resources.Unconfirmed))
		}
		if resources := cleanup[0].PikaInputs; resources != nil {
			payload.Fields["provider_input_cleanup"] = structpb.NewStringValue(resources.State)
			payload.Fields["provider_inputs_deleted"] = structpb.NewNumberValue(float64(resources.Deleted))
			payload.Fields["provider_inputs_absent"] = structpb.NewNumberValue(float64(resources.Absent))
			payload.Fields["provider_inputs_failed"] = structpb.NewNumberValue(float64(resources.Failed))
			payload.Fields["provider_inputs_unconfirmed"] = structpb.NewNumberValue(float64(resources.Unconfirmed))
		}
	}
	traceID := strings.TrimSpace(audit.TraceID)
	if traceID == "" {
		traceID = ulid.Make().String()
	}
	if err := h.audit.AppendEventChecked(&runtimev1.AuditEventRecord{
		AppId:         strings.TrimSpace(audit.AppID),
		SubjectUserId: strings.TrimSpace(audit.AccountID),
		Domain:        "runtime.ai",
		Operation:     "remote_execution_host.media." + strings.TrimSpace(phase),
		ReasonCode:    reason,
		TraceId:       traceID,
		Timestamp:     timestamppb.New(time.Now().UTC()),
		Payload:       payload,
	}); err != nil {
		return grpcerr.WrapWithReasonCode(codes.Internal, runtimev1.ReasonCode_AI_PROVIDER_INTERNAL, fmt.Errorf("write remote media execution audit: %w", err), grpcerr.ReasonOptions{})
	}
	return nil
}

func (h *ProviderMediaHost) auditedError(audit MediaDispatchAudit, phase string, cause error) error {
	if err := h.recordDispatch(audit, phase, mediaReasonCode(cause), false); err != nil {
		return err
	}
	return cause
}

func mediaReasonCode(err error) runtimev1.ReasonCode {
	if errors.Is(err, context.Canceled) {
		return runtimev1.ReasonCode_ACTION_EXECUTED
	}
	if errors.Is(err, context.DeadlineExceeded) {
		return runtimev1.ReasonCode_AI_PROVIDER_TIMEOUT
	}
	if reason, ok := grpcerr.ExtractReasonCode(err); ok {
		return reason
	}
	return runtimev1.ReasonCode_AI_PROVIDER_INTERNAL
}
