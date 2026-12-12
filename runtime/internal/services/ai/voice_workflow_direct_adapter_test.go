package ai

import (
	"bytes"
	"context"
	"fmt"
	"io"
	"strings"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	catalog "github.com/nimiplatform/nimi/runtime/internal/aicatalog"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
	"github.com/nimiplatform/nimi/runtime/internal/mediacustody"
	"github.com/nimiplatform/nimi/runtime/internal/nimillm"
	"github.com/nimiplatform/nimi/runtime/internal/services/connector"
	"google.golang.org/grpc/codes"
	"google.golang.org/protobuf/types/known/structpb"
)

type testInlineJobBodyReader struct {
	bodies map[string][]byte
}

func (r *testInlineJobBodyReader) OpenJobBody(_ context.Context, _ string, custodyBodyID string) (io.ReadCloser, error) {
	raw, ok := r.bodies[custodyBodyID]
	if !ok {
		return nil, fmt.Errorf("missing test body %q", custodyBodyID)
	}
	return io.NopCloser(bytes.NewReader(raw)), nil
}

func (r *testInlineJobBodyReader) BorrowJobBodyFile(context.Context, string, string) (string, func(), error) {
	return "", nil, fmt.Errorf("borrow file unsupported in inline voice test reader")
}

// voiceWorkflowExecutionResult captures the output from the dialect test helper.
type voiceWorkflowExecutionResult struct {
	ProviderJobID    string
	ProviderVoiceRef string
	Metadata         map[string]any
	Usage            *runtimev1.UsageStats
}

// executeVoiceWorkflowViaNimillm is retained only as a dialect unit-test
// helper. Production voice workflows dispatch through Remote ExecutionHost.
func executeVoiceWorkflowViaNimillm(
	ctx context.Context,
	provider string,
	req *runtimev1.SubmitScenarioJobRequest,
	resolution catalog.ResolveVoiceWorkflowResult,
	cfg nimillm.MediaAdapterConfig,
) (voiceWorkflowExecutionResult, error) {
	return executeVoiceWorkflowViaNimillmWithMedia(ctx, provider, req, resolution, cfg, nil, "")
}

func executeVoiceWorkflowViaNimillmWithMedia(
	ctx context.Context,
	provider string,
	req *runtimev1.SubmitScenarioJobRequest,
	resolution catalog.ResolveVoiceWorkflowResult,
	cfg nimillm.MediaAdapterConfig,
	audioBytes []byte,
	audioMime string,
) (voiceWorkflowExecutionResult, error) {
	if req == nil || req.GetSpec() == nil {
		return voiceWorkflowExecutionResult{}, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_VOICE_INPUT_INVALID)
	}
	if err := validateVoiceWorkflowSpec(req.GetScenarioType(), req.GetSpec()); err != nil {
		return voiceWorkflowExecutionResult{}, err
	}
	var staged []pendingJobBodyInput
	var captured []mediacustody.CapturedInput
	var reader mediacustody.JobBodyReader
	if item, hasInput, _ := voiceCreateAudioInputItem(req.GetSpec().GetVoiceCreate()); hasInput {
		if urlStr := strings.TrimSpace(item.GetRef().GetHttpsUrl()); urlStr != "" {
			ci := mediacustody.CapturedInput{
				Role:       mediacustody.RoleReference,
				MediaKind:  mediacustody.MediaKindAudio,
				Ordinal:    0,
				SourceKind: mediacustody.SourceKindHTTPSURL,
				RemoteURL:  urlStr,
			}
			staged = append(staged, pendingJobBodyInput{input: ci})
			captured = append(captured, ci)
		} else if artID := strings.TrimSpace(item.GetRef().GetArtifactId()); artID != "" {
			if len(audioBytes) > maxVoiceWorkflowReferenceAudioBytes {
				return voiceWorkflowExecutionResult{}, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_VOICE_INPUT_INVALID)
			}
			bodyID := "test-voice-body-0"
			ci := mediacustody.CapturedInput{
				Role:          mediacustody.RoleReference,
				MediaKind:     mediacustody.MediaKindAudio,
				Ordinal:       0,
				SourceKind:    mediacustody.SourceKindArtifact,
				ArtifactID:    artID,
				CustodyBodyID: bodyID,
				MIMEType:      strings.TrimSpace(audioMime),
				SHA256:        sha256HexOf(audioBytes),
				SizeBytes:     int64(len(audioBytes)),
			}
			staged = append(staged, pendingJobBodyInput{input: ci, bytes: audioBytes})
			captured = append(captured, ci)
			reader = &testInlineJobBodyReader{bodies: map[string][]byte{bodyID: audioBytes}}
		}
	}
	if err := validateVoiceWorkflowRequestAgainstMetadata(req, resolution, staged...); err != nil {
		return voiceWorkflowExecutionResult{}, err
	}
	if err := ctx.Err(); err != nil {
		return voiceWorkflowExecutionResult{}, err
	}
	extPayload, err := resolveVoiceWorkflowExtensionPayload(req, provider)
	if err != nil {
		return voiceWorkflowExecutionResult{}, err
	}
	dialectID, ok := connector.ResolveProviderWireDialect(provider, scenarioTargetCapability(req.GetScenarioType()), "")
	if !ok || dialectID == "" {
		return voiceWorkflowExecutionResult{}, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_VOICE_WORKFLOW_UNSUPPORTED)
	}
	dialect, err := connector.CloudDialectRegistry().ResolveVoice(dialectID)
	if err != nil || dialect == nil {
		return voiceWorkflowExecutionResult{}, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_VOICE_WORKFLOW_UNSUPPORTED)
	}
	extStruct, _ := structpb.NewStruct(extPayload)
	voiceReq := buildCloudVoiceCreateDialectRequest(&cloudVoiceWorkflowEffectiveInputs{
		targetSynthesisModelID: strings.TrimSpace(resolution.ModelID),
		request:                req,
		extensions:             extStruct,
		resolution:             resolution,
	})
	var media mediacustody.ResolvedMedia
	if len(captured) > 0 {
		media = mediacustody.NewJobBodyMedia("test-voice-job", dialectID, captured, reader)
	} else {
		media = mediacustody.NewEmptyCapturedSet()
	}
	defer func() { _ = media.Close() }()
	workflowModelID := strings.TrimSpace(resolution.WorkflowModelID)
	result, err := dialect.CreateVoice(ctx, nimillm.DialectTarget{
		Provider:      provider,
		ModelID:       workflowModelID,
		Endpoint:      cfg.BaseURL,
		APIKey:        cfg.APIKey,
		Headers:       cfg.Headers,
		AllowLoopback: cfg.AllowLoopbackEndpoint,
		Quirks:        connector.DialectQuirksForTarget(provider, dialectID, workflowModelID, nil),
	}, voiceReq, media)
	if err != nil {
		return voiceWorkflowExecutionResult{}, err
	}
	meta := make(map[string]any, len(result.Metadata))
	for k, v := range result.Metadata {
		meta[k] = v
	}
	return voiceWorkflowExecutionResult{
		ProviderJobID: result.ProviderJobID, ProviderVoiceRef: result.ProviderVoiceRef,
		Metadata: meta, Usage: result.Usage,
	}, nil
}
