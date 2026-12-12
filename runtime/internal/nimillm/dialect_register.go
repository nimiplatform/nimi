package nimillm

import "fmt"

// RegisterCloudDialects registers all canonical Cloud wire dialects across
// text, decide, embed, rerank, image, video, world, TTS, STT, voice CRUD,
// music, sound effects, and realtime families on reg.
func RegisterCloudDialects(reg *DialectRegistry) error {
	if reg == nil {
		return ErrNilDialectRegistry
	}
	dialects := []BaseDialect{
		// Text (6)
		NewOpenAIChatCompletionsDialect(),
		NewOpenAIResponsesDialect(),
		NewAnthropicMessagesDialect(),
		NewGeminiGenerateContentDialect(),
		NewGeminiInteractionsDialect(),
		NewBedrockConverseDialect(),

		// Decide (2)
		NewTypeSafeSystemOneDialect(),
		&GeminiDecisionsDialect{},

		// Embed (5)
		NewOpenAIEmbeddingsDialect(),
		NewGeminiEmbedDialect(),
		NewCohereEmbedV2Dialect(),
		NewVolcengineMultimodalEmbedDialect(),
		NewQianfanEmbedV2Dialect(),

		// Rerank (2)
		NewCohereRerankDialect(),
		NewDashScopeRerankDialect(),

		// Image
		NewOpenAIImagesDialect(),
		NewOpenAIImagesJSONDialect(),
		NewGeminiImagesDialect(),
		NewOpenAIChatImagesDialect(),
		NewOpenRouterImagesDialect(),
		NewXAIImagesDialect(),
		NewDashScopeImagesDialect(),
		NewFluxAsyncImageDialect(),
		NewIdeogramImagesDialect(),
		NewStabilityImagesDialect(),
		NewLumaAgentsImageDialect(),
		NewKlingAsyncImageDialect(),
		&KlingAsyncImageDialect{omni: true},
		NewMiniMaxImagesDialect(),
		&viduImageDialect{viduTaskDialect{id: "vidu.async_image", capability: "image.generate", mime: "image/png", maxBytes: maxDialectImageRespBytes}},

		// Video
		NewOpenAIVideoCompatDialect(),
		NewDashScopeVideoDialect(),
		NewVolcengineArkVideoDialect(),
		NewGeminiOmniVideoDialect(),
		NewMiniMaxVideoDialect(),
		NewRunwayVideoDialect(),
		NewPikaVideoDialect(),
		NewXAIVideoDialect(),
		NewTogetherVideoDialect(),
		NewOpenRouterVideoDialect(),
		NewGLMAsyncVideoDialect(),
		NewFluxAsyncVideoDialect(),
		&FluxAsyncVideoDialect{referenceVideo: true},
		NewLumaAgentsVideoDialect(),
		NewKlingAsyncVideoDialect(),
		NewViduPortraitDialect(),
		newViduTransformDialect(),
		newViduUpscaleDialect(),
		&viduVideoDialect{viduTaskDialect{id: "vidu.async_video", capability: "video.generate", mime: "video/mp4", maxBytes: maxDialectVideoRespBytes}},

		// World (2)
		NewWorldLabsWorldsDialect(),
		NewSpAItialWorldsDialect(),

		// TTS (14)
		NewOpenAIAudioSpeechDialect(),
		NewOpenAIChatAudioDialect(),
		NewElevenLabsTTSDialect(),
		NewFishAudioTTSDialect(),
		NewAzureSpeechTTSDialect(),
		NewAWSPollyTTSDialect(),
		NewGoogleCloudTTSDialect(),
		NewGeminiTTSDialect(),
		NewDashScopeTTSDialect(),
		NewDashScopeTTSWSDialect(),
		NewMiniMaxTTSDialect(),
		NewOpenSpeechTTSDialect(),
		NewMistralTTSDialect(),
		NewXAITTSDialect(),
		newViduSpeechDialect(),

		// STT (7)
		NewOpenAIAudioTranscriptionsDialect(),
		NewOpenAIChatTranscribeDialect(),
		NewGeminiTranscribeDialect(),
		NewDashScopeASRDialect(),
		NewDashScopeASRWSDialect(),
		NewOpenSpeechASRDialect(),
		NewXAITranscribeDialect(),

		// Voice CRUD (7)
		NewDashScopeVoiceDialect(),
		NewElevenLabsVoiceDialect(),
		NewFishAudioVoiceDialect(),
		NewMistralVoiceDialect(),
		NewGeminiVoiceDialect(),
		NewStepFunVoiceDialect(),
		NewMiMoVoiceDialect(),
		&viduVoiceDialect{},
		&viduVoiceDialect{live: true},

		// Music & Sound Effects (10)
		NewOpenAIMusicCompatDialect(),
		NewGeminiLyriaDialect(),
		NewElevenLabsMusicDialect(),
		NewMiniMaxMusicDialect(),
		NewStabilityAudioDialect(),
		NewStabilityAudioAsyncDialect(),
		NewLoudlyMusicDialect(),
		NewMubertMusicDialect(),
		NewSoundverseMusicDialect(),
		NewElevenLabsSoundEffectsDialect(),
		newViduSoundEffectDialect(),

		// Realtime (4)
		NewOpenAIRealtimeWSDialect(),
		NewDashScopeRealtime38WSDialect(),
		NewOpenAILiveWSDialect(),
		NewGeminiBidiWSDialect(),
		&viduHostedAvatar{},
	}
	for _, dialect := range dialects {
		if err := reg.Register(dialect); err != nil {
			return fmt.Errorf("register cloud dialect (%q, %q): %w", dialect.ID(), dialect.Capability(), err)
		}
	}
	return nil
}
