package nimillm

import (
	"errors"
	"net/http"
	"strings"
	"testing"

	"github.com/nimiplatform/nimi/runtime/internal/aicapabilities"
	"github.com/nimiplatform/nimi/runtime/internal/aidiagnostic"
)

func TestRegisterCloudDialectsCompletenessAndParity(t *testing.T) {
	if err := RegisterCloudDialects(nil); !errors.Is(err, ErrNilDialectRegistry) {
		t.Fatalf("RegisterCloudDialects(nil) = %v, want ErrNilDialectRegistry", err)
	}

	reg := NewDialectRegistry()
	if err := RegisterCloudDialects(reg); err != nil {
		t.Fatalf("RegisterCloudDialects failed: %v", err)
	}

	// Re-registering must fail closed with ErrDuplicateDialect.
	if err := RegisterCloudDialects(reg); !errors.Is(err, ErrDuplicateDialect) {
		t.Fatalf("duplicate RegisterCloudDialects = %v, want ErrDuplicateDialect", err)
	}

	expectedCounts := map[string]int{
		aicapabilities.TextGenerate:        6,
		aicapabilities.TextDecide:          2,  // typesafe.systemone, gemini.decisions
		aicapabilities.TextEmbed:           5,  // openai, gemini, cohere, volcengine, qianfan
		aicapabilities.TextRerank:          2,  // cohere, dashscope
		aicapabilities.ImageGenerate:       13, // 8 sync + 5 async
		aicapabilities.VideoGenerate:       14, // 11 video-only + 3 shared async
		aicapabilities.WorldGenerate:       2,  // worldlabs, spaitial
		aicapabilities.AudioSynthesize:     14, // 14 TTS dialects (incl. dashscope.tts_ws)
		aicapabilities.AudioTranscribe:     7,  // 7 STT dialects (incl. dashscope.asr_ws)
		aicapabilities.VoiceCreate:         7,  // 7 Voice CRUD dialects
		aicapabilities.MusicGenerate:       9,  // 9 Music dialects (incl. stability.audio_async)
		aicapabilities.SoundEffectGenerate: 1,  // elevenlabs.sound_effects
		aicapabilities.RealtimeInteract:    4,  // 4 Realtime WS dialects (incl. dashscope.realtime_38_ws)
	}

	quirkVariants := []*DialectQuirks{
		nil,
		{UseJSONEnvelope: true, DisableTaskType: true, UseBatchEndpoint: true},
		{OpenRouterRequireParameters: true, ReasoningWireMode: ReasoningWireModeReasoningObject, ContinuityCarrier: ContinuityCarrierReasoning},
		{Flags: map[string]bool{
			QuirkFlagCohereRerankV1:      true,
			QuirkFlagBedrockClaudeBearer: true,
			QuirkFlagForceStreamOnWire:   true,
			QuirkFlagOpenRouterAudioJSON: true,
		}},
	}

	totalRegistrations := 0
	uniqueIDs := make(map[string]struct{})
	asyncCount := 0

	for capability, wantCount := range expectedCounts {
		dialects := reg.ListByCapability(capability)
		if len(dialects) != wantCount {
			t.Fatalf("capability %q count = %d, want %d (ids=%v)", capability, len(dialects), wantCount, reg.ListIDsByCapability(capability))
		}
		totalRegistrations += len(dialects)

		for _, d := range dialects {
			uniqueIDs[d.ID()] = struct{}{}
			if err := ValidateDialectID(d.ID()); err != nil {
				t.Fatalf("registered dialect %q has invalid D-02 ID: %v", d.ID(), err)
			}
			if d.Capability() != capability {
				t.Fatalf("dialect %q capability = %q, want %q", d.ID(), d.Capability(), capability)
			}

			// 1. Verify D-05 AllowRemoteHTTPS parity across all quirk variants.
			for _, q := range quirkVariants {
				if err := d.Surface(q).ValidateAllowRemoteHTTPSParity(d.CustodyBudget(q)); err != nil {
					t.Fatalf("dialect (%s, %s) failed D-05 parity (quirks=%+v): %v", d.ID(), capability, q, err)
				}
			}

			// 2. Verify typed family resolution succeeds for every capability.
			switch capability {
			case aicapabilities.TextGenerate:
				if _, err := reg.ResolveText(d.ID()); err != nil {
					t.Fatalf("ResolveText(%q) failed: %v", d.ID(), err)
				}
			case aicapabilities.TextDecide:
				if _, err := reg.ResolveDecide(d.ID()); err != nil {
					t.Fatalf("ResolveDecide(%q) failed: %v", d.ID(), err)
				}
			case aicapabilities.TextEmbed:
				if _, err := reg.ResolveEmbed(d.ID()); err != nil {
					t.Fatalf("ResolveEmbed(%q) failed: %v", d.ID(), err)
				}
			case aicapabilities.TextRerank:
				if _, err := reg.ResolveRerank(d.ID()); err != nil {
					t.Fatalf("ResolveRerank(%q) failed: %v", d.ID(), err)
				}
			case aicapabilities.ImageGenerate:
				_, syncErr := reg.ResolveImage(d.ID())
				_, asyncErr := reg.ResolveAsyncImage(d.ID())
				if syncErr != nil && asyncErr != nil {
					t.Fatalf("Image dialect %q implements neither ImageDialect (%v) nor AsyncImageDialect (%v)", d.ID(), syncErr, asyncErr)
				}
			case aicapabilities.VideoGenerate:
				if _, err := reg.ResolveVideo(d.ID()); err != nil {
					t.Fatalf("ResolveVideo(%q) failed: %v", d.ID(), err)
				}
			case aicapabilities.WorldGenerate:
				if _, err := reg.ResolveWorld(d.ID()); err != nil {
					t.Fatalf("ResolveWorld(%q) failed: %v", d.ID(), err)
				}
			case aicapabilities.AudioSynthesize:
				if _, err := reg.ResolveSpeech(d.ID()); err != nil {
					t.Fatalf("ResolveSpeech(%q) failed: %v", d.ID(), err)
				}
			case aicapabilities.AudioTranscribe:
				if _, err := reg.ResolveTranscribe(d.ID()); err != nil {
					t.Fatalf("ResolveTranscribe(%q) failed: %v", d.ID(), err)
				}
			case aicapabilities.VoiceCreate:
				if _, err := reg.ResolveVoice(d.ID()); err != nil {
					t.Fatalf("ResolveVoice(%q) failed: %v", d.ID(), err)
				}
			case aicapabilities.MusicGenerate:
				_, syncErr := reg.ResolveMusic(d.ID())
				_, asyncErr := reg.ResolveAsyncMusic(d.ID())
				if syncErr != nil && asyncErr != nil {
					t.Fatalf("Music dialect %q implements neither MusicDialect (%v) nor AsyncMusicDialect (%v)", d.ID(), syncErr, asyncErr)
				}
			case aicapabilities.SoundEffectGenerate:
				if _, err := reg.ResolveSoundEffect(d.ID()); err != nil {
					t.Fatalf("ResolveSoundEffect(%q) failed: %v", d.ID(), err)
				}
			case aicapabilities.RealtimeInteract:
				if _, err := reg.ResolveRealtime(d.ID()); err != nil {
					t.Fatalf("ResolveRealtime(%q) failed: %v", d.ID(), err)
				}
			}

			// 3. Verify NormalizeError respects the TypeSafe privacy boundary and
			// produces structured <=256B sanitized diagnostics for normal dialects.
			rawSecret := "PRIVATE_UPSTREAM_SECRET_PAYLOAD_DO_NOT_LEAK"
			normErr := d.NormalizeError(http.StatusBadGateway, []byte(`{"error":{"message":"`+rawSecret+`"}}`), http.Header{
				"Content-Type": []string{"application/json"},
			})
			if normErr == nil {
				t.Fatalf("dialect (%s, %s) NormalizeError returned nil", d.ID(), capability)
			}
			if normErr.Diagnostic.Layer != aidiagnostic.UpstreamOrEngine {
				t.Fatalf("dialect (%s, %s) NormalizeError layer = %v, want UpstreamOrEngine", d.ID(), capability, normErr.Diagnostic.Layer)
			}
			if d.ID() == DialectTypeSafeSystemOne {
				if strings.Contains(normErr.Error(), rawSecret) || strings.Contains(normErr.Diagnostic.UpstreamMessage, rawSecret) {
					t.Fatalf("typesafe.systemone leaked upstream error body: %+v", normErr)
				}
			} else if len(normErr.Diagnostic.UpstreamMessage) > 256 {
				t.Fatalf("dialect (%s, %s) upstream message exceeded 256B: %d", d.ID(), capability, len(normErr.Diagnostic.UpstreamMessage))
			}

			// 4. Verify every AsyncTaskDialect validates receipts WITHOUT checking model_id!
			if asyncDialect, ok := d.(AsyncTaskDialect); ok {
				asyncCount++
				queryTemplates := map[string]string{
					DialectDashScopeImages + ":" + aicapabilities.ImageGenerate:    dashScopeTaskQueryPathTemplate,
					DialectFluxAsync + ":" + aicapabilities.ImageGenerate:          fluxAsyncQueryPathTemplate,
					DialectFluxAsync + ":" + aicapabilities.VideoGenerate:          fluxAsyncQueryPathTemplate,
					DialectLumaAgents + ":" + aicapabilities.ImageGenerate:         lumaAgentsQueryPathTemplate,
					DialectLumaAgents + ":" + aicapabilities.VideoGenerate:         lumaAgentsQueryPathTemplate,
					DialectKlingAsync + ":" + aicapabilities.ImageGenerate:         klingAsyncImageQueryPathTemplate,
					DialectKlingAsync + ":" + aicapabilities.VideoGenerate:         klingAsyncVideoQueryPathTemplate,
					DialectOpenAIVideoCompat + ":" + aicapabilities.VideoGenerate:  openAIVideoCompatQueryTemplate,
					DialectDashScopeVideo + ":" + aicapabilities.VideoGenerate:     dashScopeTaskQueryPathTemplate,
					DialectVolcengineArkVideo + ":" + aicapabilities.VideoGenerate: volcengineArkQueryTemplate,
					DialectGeminiOmniVideo + ":" + aicapabilities.VideoGenerate:    geminiOmniVideoQueryPathTemplate,
					DialectMiniMaxVideo + ":" + aicapabilities.VideoGenerate:       miniMaxV1QueryPathTemplate,
					DialectRunwayVideo + ":" + aicapabilities.VideoGenerate:        runwayVideoQueryPathTemplate,
					DialectPikaVideo + ":" + aicapabilities.VideoGenerate:          pikaVideoQueryPathTemplate,
					DialectXAIImages + ":" + aicapabilities.ImageGenerate:          xaiImageQueryPath,
					DialectXAIVideo + ":" + aicapabilities.VideoGenerate:           xaiVideoQueryPathTemplate,
					DialectTogetherVideo + ":" + aicapabilities.VideoGenerate:      togetherVideoQueryTemplate,
					DialectOpenRouterVideo + ":" + aicapabilities.VideoGenerate:    openRouterVideoQueryTemplate,
					DialectGLMAsyncVideo + ":" + aicapabilities.VideoGenerate:      glmVideoDefaultQueryTemplate,
					DialectWorldLabsWorlds + ":" + aicapabilities.WorldGenerate:    worldLabsQueryPathTemplate,
					DialectSpAItialWorlds + ":" + aicapabilities.WorldGenerate:     spaitialQueryPathTemplate,
					DialectStabilityAudioAsync + ":" + aicapabilities.MusicGenerate: stabilityAudioQueryPath,
					DialectMubertMusic + ":" + aicapabilities.MusicGenerate:        "/public/tracks/{task_id}",
					DialectSoundverseMusic + ":" + aicapabilities.MusicGenerate:    "/v7/status?job_id={task_id}",
				}
				queryTemplate, hasTemplate := queryTemplates[d.ID()+":"+capability]
				if !hasTemplate {
					t.Fatalf("missing test query template mapping for AsyncTaskDialect (%s, %s)", d.ID(), capability)
				}
				target := DialectTarget{
					Provider:    "custom-day0",
					ModelID:     "unlisted-day0-model-2027-ultra-v99",
					Endpoint:    "https://api.provider.example/v1",
					AuthKind:    AuthKindBearer,
					APIKey:      "sk-test",
					ConnectorID: "conn-day0-1",
				}
				taskID := "job-day0-123"
				extra := map[string]string{ReceiptExtraConnectorID: "conn-day0-1"}
				switch d.ID() {
				case DialectStabilityAudioAsync:
					taskID = strings.Repeat("a", 64)
				case DialectMubertMusic:
					extra["generation_id"] = "gen-day0-1"
				}
				validReceipt := &AsyncTaskReceipt{
					Version:           AsyncTaskReceiptVersion,
					DialectID:         d.ID(),
					Capability:        capability,
					TaskID:            taskID,
					EndpointOrigin:    "https://api.provider.example",
					BindingOwner:      "conn-day0-1",
					QueryPathTemplate: queryTemplate,
					Extra:             extra,
				}
				if err := asyncDialect.ValidateReceipt(target, validReceipt); err != nil {
					t.Fatalf("AsyncTaskDialect (%s, %s) rejected valid Day-0 receipt: %v", d.ID(), capability, err)
				}
				// Changing only target.ModelID to another unlisted model must STILL succeed
				// (proving ValidateReceipt never checks or allowlists model_id).
				targetOtherModel := target
				targetOtherModel.ModelID = "brand-new-2028-unlisted-model-id"
				if err := asyncDialect.ValidateReceipt(targetOtherModel, validReceipt); err != nil {
					t.Fatalf("AsyncTaskDialect (%s, %s) rejected receipt under different Day-0 ModelID: %v", d.ID(), capability, err)
				}
				// Missing BindingOwner must fail closed.
				badOwner := *validReceipt
				badOwner.BindingOwner = ""
				if err := asyncDialect.ValidateReceipt(target, &badOwner); err == nil {
					t.Fatalf("AsyncTaskDialect (%s, %s) accepted empty binding_owner receipt", d.ID(), capability)
				}
				// Wrong dialect ID must fail closed.
				badDialect := *validReceipt
				badDialect.DialectID = "other.dialect"
				if err := asyncDialect.ValidateReceipt(target, &badDialect); err == nil {
					t.Fatalf("AsyncTaskDialect (%s, %s) accepted mismatched dialect receipt", d.ID(), capability)
				}
				// Cross-origin receipt must fail closed.
				badOrigin := *validReceipt
				badOrigin.EndpointOrigin = "https://attacker.invalid"
				if err := asyncDialect.ValidateReceipt(target, &badOrigin); err == nil {
					t.Fatalf("AsyncTaskDialect (%s, %s) accepted cross-origin receipt", d.ID(), capability)
				}
				// Traversal path must fail closed.
				badPath := *validReceipt
				badPath.QueryPathTemplate = "/v1/../secret/{task_id}"
				if err := asyncDialect.ValidateReceipt(target, &badPath); err == nil {
					t.Fatalf("AsyncTaskDialect (%s, %s) accepted path traversal receipt", d.ID(), capability)
				}
				// Absolute URL in QueryPathTemplate must fail closed.
				absPath := *validReceipt
				absPath.QueryPathTemplate = "https://attacker.invalid/tasks/{task_id}"
				if err := asyncDialect.ValidateReceipt(target, &absPath); err == nil {
					t.Fatalf("AsyncTaskDialect (%s, %s) accepted absolute URL QueryPathTemplate", d.ID(), capability)
				}
			}
		}
	}

	if totalRegistrations != 86 {
		t.Fatalf("total Cloud dialect registrations = %d, want 86", totalRegistrations)
	}
	// Shared async IDs (flux.async, luma.agents, kling.async) each register under
	// image.generate + video.generate -> 86 registrations across 83 unique IDs.
	if len(uniqueIDs) != 83 {
		t.Fatalf("unique Cloud dialect IDs = %d, want 83", len(uniqueIDs))
	}
	// 5 async image + 14 async video + 2 async world + 3 async music = 24 AsyncTaskDialects.
	if asyncCount != 24 {
		t.Fatalf("AsyncTaskDialect count = %d, want 24", asyncCount)
	}
}
