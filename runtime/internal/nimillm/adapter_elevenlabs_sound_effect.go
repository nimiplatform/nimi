package nimillm

import (
	"context"
	"net/http"
	"time"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
	"google.golang.org/grpc/codes"
)

// @nimi-authority: rule.nimi.runtime.ai-provider.sound-effect-generation
func executeElevenLabsSoundEffect(ctx context.Context, cfg MediaAdapterConfig, request *runtimev1.SubmitScenarioJobRequest, model string) ([]*runtimev1.ScenarioArtifact, *runtimev1.UsageStats, string, error) {
	ctx = mediaAdapterEndpointPolicyContext(ctx, cfg)
	key, err := requireProviderAPIKey(cfg.APIKey)
	if err != nil {
		return nil, nil, "", err
	}
	spec := request.GetSpec().GetSoundEffectGenerate()
	body := map[string]any{"model_id": model, "text": spec.GetPrompt(), "loop": spec.GetLoop()}
	if spec.DurationSeconds != nil {
		body["duration_seconds"] = spec.GetDurationSeconds()
	}
	if spec.PromptInfluence != nil {
		body["prompt_influence"] = spec.GetPromptInfluence()
	}
	backend := NewBackend("cloud-elevenlabs-sound-effect", cfg.BaseURL, "", 2*time.Minute)
	endpoint := JoinURL(cfg.BaseURL, "/v1/sound-generation") + "?output_format=mp3_44100_128"
	audio, err := doJSONOrBinaryRequestWithBackend(ctx, backend, http.MethodPost, endpoint, body, map[string]string{"xi-api-key": key})
	if err != nil {
		return nil, nil, "", err
	}
	if audio == nil {
		return nil, nil, "", grpcerr.WithReasonCode(codes.Internal, runtimev1.ReasonCode_AI_OUTPUT_INVALID)
	}
	if _, _, valid := inspectCompleteMP3(ctx, audio.Bytes); !valid {
		if err := ctx.Err(); err != nil {
			return nil, nil, "", err
		}
		return nil, nil, "", grpcerr.WithReasonCode(codes.Internal, runtimev1.ReasonCode_AI_OUTPUT_INVALID)
	}
	return []*runtimev1.ScenarioArtifact{BinaryArtifact("audio/mpeg", audio.Bytes, nil)}, nil, "", nil
}
