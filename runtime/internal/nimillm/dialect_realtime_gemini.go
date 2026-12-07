package nimillm

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"mime"
	"net/http"
	"strings"
	"sync"
	"unicode/utf8"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/aicapabilities"
	"github.com/nimiplatform/nimi/runtime/internal/aidiagnostic"
	"github.com/nimiplatform/nimi/runtime/internal/mediacustody"
)

var (
	_ RealtimeDialect             = (*GeminiBidiWSDialect)(nil)
	_ RealtimeSessionInputEncoder = (*geminiBidiWSCodec)(nil)
	_ RealtimeOwnerControlEncoder = (*geminiBidiWSCodec)(nil)
)

const (
	geminiBidiWSPath       = "/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent"
	geminiBidiAPIKeyHeader = "x-goog-api-key"
)

// @nimi-authority: rule.nimi.runtime.ai-provider.dialect-gemini-native
// GeminiBidiWSDialect implements RealtimeDialect for canonical D-02 wire
// dialect "gemini.bidi_ws":
//   - Path: /ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent
//   - Auth header name: x-goog-api-key (attached by remoteexecution/realtime_host.go,
//     never embedded in WSConnectPlan.Headers)
//   - ModelQuery: false (model is sent in the opening setup frame as "models/<model>")
type GeminiBidiWSDialect struct{}

// NewGeminiBidiWSDialect constructs a GeminiBidiWSDialect.
func NewGeminiBidiWSDialect() *GeminiBidiWSDialect {
	return &GeminiBidiWSDialect{}
}

func (d *GeminiBidiWSDialect) ID() string         { return DialectGeminiBidiWS }
func (d *GeminiBidiWSDialect) Capability() string { return aicapabilities.RealtimeInteract }

// AuthHeaderName reports the canonical Gemini API key header attached by the
// remote realtime host during WebSocket dial.
func (d *GeminiBidiWSDialect) AuthHeaderName() string { return geminiBidiAPIKeyHeader }

func (d *GeminiBidiWSDialect) Surface(_ *DialectQuirks) WireSurface {
	return WireSurface{
		SupportedFields: map[string]bool{
			"system_instructions": true,
			"voice_ref":           true,
			"input_codec":         true,
			"output_codec":        true,
			"audio_output":        true,
			"owner_context_input": true,
			"interaction_mode":    true,
			"temperature":         true,
			"tools":               true,
		},
		SupportedInputCodecs:      []string{"pcm16_16k"},
		SupportedOutputFormats:    []string{"pcm16_24k"},
		SupportedInteractionModes: []string{"continuous"},
		SupportsStreaming:         true,
		SupportsNativeAudioStream: true,
		SupportsTools:             true,
	}
}

func (d *GeminiBidiWSDialect) CustodyBudget(quirks *DialectQuirks) mediacustody.CustodyBudget {
	return buildCustodyBudgetFromSurface(d.Surface(quirks), mediacustody.DefaultMaxTotalBytes)
}

func (d *GeminiBidiWSDialect) NormalizeError(status int, body []byte, hdr http.Header) *aidiagnostic.Error {
	return NormalizeDialectHTTPError(DialectGeminiBidiWS, status, body, hdr)
}

func (d *GeminiBidiWSDialect) BuildConnectPlan(
	_ context.Context,
	target DialectTarget,
	_ *RealtimeSessionRequest,
) (*WSConnectPlan, error) {
	wsPath := geminiBidiWSPath
	if override := dialectQuirkValue(target.Quirks, QuirkValueWSPathOverride); override != "" {
		wsPath = override
	} else if target.Quirks != nil && strings.TrimSpace(target.Quirks.PathOverride) != "" {
		wsPath = strings.TrimSpace(target.Quirks.PathOverride)
	}
	basePaths := []string{"/v1beta/openai", "/v1beta"}
	return buildRealtimeWSConnectPlan(d.ID(), target, basePaths, wsPath, false, nil)
}

func (d *GeminiBidiWSDialect) NewSessionCodec(
	target DialectTarget,
	req *RealtimeSessionRequest,
) (RealtimeCodec, error) {
	if err := validateRealtimeTargetIdentity(d.ID(), target); err != nil {
		return nil, err
	}
	reqCopy := RealtimeSessionRequest{}
	if req != nil {
		reqCopy = *req
	}
	strict := reqCopy.InputAudio != nil
	if strict {
		if reqCopy.InputAudio.GetCodec() != runtimev1.AiRealtimeAudioCodec_AI_REALTIME_AUDIO_CODEC_PCM_S16LE ||
			reqCopy.InputAudio.GetSampleRateHz() != 16000 || reqCopy.InputAudio.GetChannelCount() != 1 {
			return nil, &RealtimeInputFormatError{ExpectedSampleRateHz: 16000}
		}
		if reqCopy.InteractionMode != runtimev1.AiRealtimeInteractionMode_AI_REALTIME_INTERACTION_MODE_CONTINUOUS ||
			reqCopy.TurnDetection != runtimev1.AiRealtimeTurnDetectionMode_AI_REALTIME_TURN_DETECTION_MODE_UNSPECIFIED ||
			!reqCopy.AudioOutputEnabled() || reqCopy.SelfIntention {
			return nil, continuousRealtimeUnsupported()
		}
	}
	return &geminiBidiWSCodec{
		dialectID: d.ID(),
		modelID:   wireModelID(target),
		req:       reqCopy,
		strict:    strict,
	}, nil
}

type geminiBidiWSCodec struct {
	mu        sync.Mutex
	dialectID string
	modelID   string
	req       RealtimeSessionRequest
	strict    bool
	ready     bool
	muted     bool
	closed    bool
}

func (c *geminiBidiWSCodec) OpenFrames(_ string) ([][]byte, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.closed {
		return nil, dialectInputError(c.dialectID, "session", "gemini bidi codec is closed", nil)
	}
	modelResource := c.modelID
	if !strings.HasPrefix(modelResource, "models/") {
		modelResource = "models/" + modelResource
	}
	genConfig := map[string]any{
		"responseModalities": []string{"AUDIO"},
	}
	if voice := strings.TrimSpace(c.req.VoiceRef); voice != "" {
		genConfig["speechConfig"] = map[string]any{
			"voiceConfig": map[string]any{
				"prebuiltVoiceConfig": map[string]any{
					"voiceName": voice,
				},
			},
		}
	}
	if c.req.Temperature != nil {
		genConfig["temperature"] = *c.req.Temperature
	}

	setup := map[string]any{
		"model":            modelResource,
		"generationConfig": genConfig,
		"realtimeInputConfig": map[string]any{
			"automaticActivityDetection": map[string]any{"disabled": false},
			"activityHandling":           "START_OF_ACTIVITY_INTERRUPTS",
		},
		"inputAudioTranscription":  map[string]any{},
		"outputAudioTranscription": map[string]any{},
	}
	if instr := c.req.SystemInstructions; strings.TrimSpace(instr) != "" {
		setup["systemInstruction"] = map[string]any{
			"parts": []map[string]any{{"text": instr}},
		}
	}
	if len(c.req.Tools) > 0 {
		decls := make([]map[string]any, 0, len(c.req.Tools))
		for _, t := range c.req.Tools {
			decl := map[string]any{
				"name":        strings.TrimSpace(t.Name),
				"description": strings.TrimSpace(t.Description),
			}
			if len(t.ParametersJSONSchema) > 0 {
				var params any
				if json.Unmarshal(t.ParametersJSONSchema, &params) == nil {
					decl["parameters"] = params
				}
			}
			decls = append(decls, decl)
		}
		setup["tools"] = []map[string]any{{"functionDeclarations": decls}}
	}

	raw, err := json.Marshal(map[string]any{"setup": setup})
	if err != nil {
		return nil, dialectInputError(c.dialectID, "setup", "marshal gemini bidi setup frame", err)
	}
	return [][]byte{raw}, nil
}

func (c *geminiBidiWSCodec) EncodeTextInput(_ string, text string) (RealtimeCodecEffect, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.closed {
		return RealtimeCodecEffect{}, dialectInputError(c.dialectID, "session", "gemini bidi codec is closed", nil)
	}
	trimmed := strings.TrimSpace(text)
	if trimmed == "" {
		return RealtimeCodecEffect{}, dialectInputError(c.dialectID, "text", "gemini bidi text input is required", nil)
	}
	raw, err := json.Marshal(map[string]any{
		"clientContent": map[string]any{
			"turns": []map[string]any{
				{
					"role":  "user",
					"parts": []map[string]any{{"text": trimmed}},
				},
			},
			"turnComplete": true,
		},
	})
	if err != nil {
		return RealtimeCodecEffect{}, dialectInputError(c.dialectID, "text", "marshal gemini clientContent frame", err)
	}
	return RealtimeCodecEffect{OutboundFrames: [][]byte{raw}}, nil
}

func (c *geminiBidiWSCodec) EncodeAudioInput(_ string, pcm []byte, commit bool) (RealtimeCodecEffect, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.closed {
		return RealtimeCodecEffect{}, dialectInputError(c.dialectID, "session", "gemini bidi codec is closed", nil)
	}
	if len(pcm) == 0 && !commit {
		return RealtimeCodecEffect{}, dialectInputError(c.dialectID, "audio", "audio frame or commit is required", nil)
	}
	if len(pcm)%2 != 0 {
		return RealtimeCodecEffect{}, dialectInputError(c.dialectID, "audio", "PCM16 audio frame length must be even", nil)
	}
	var frames [][]byte
	if len(pcm) > 0 {
		raw, err := json.Marshal(map[string]any{
			"realtimeInput": map[string]any{
				"audio": map[string]string{
					"mimeType": "audio/pcm;rate=16000",
					"data":     base64.StdEncoding.EncodeToString(pcm),
				},
			},
		})
		if err != nil {
			return RealtimeCodecEffect{}, dialectInputError(c.dialectID, "audio", "marshal gemini realtimeInput audio", err)
		}
		frames = append(frames, raw)
	}
	if commit {
		endFrame, err := json.Marshal(map[string]any{
			"realtimeInput": map[string]any{
				"audioStreamEnd": true,
			},
		})
		if err != nil {
			return RealtimeCodecEffect{}, dialectInputError(c.dialectID, "audio", "marshal gemini audioStreamEnd", err)
		}
		frames = append(frames, endFrame)
	}
	return RealtimeCodecEffect{OutboundFrames: frames}, nil
}

func (c *geminiBidiWSCodec) EncodeRealtimeInput(_ string, request *runtimev1.AppendRealtimeInputRequest) (RealtimeCodecEffect, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if !c.ready || c.closed || request == nil {
		return RealtimeCodecEffect{}, continuousRealtimeUnsupported()
	}
	switch input := request.GetInput().(type) {
	case *runtimev1.AppendRealtimeInputRequest_AudioFrame:
		f := input.AudioFrame
		if c.muted || f == nil || f.GetUtteranceId() != "" || len(f.GetFrame()) == 0 || len(f.GetFrame())%2 != 0 ||
			(c.req.InputAudio != nil && len(f.GetFrame()) > int(c.req.InputAudio.GetMaximumFrameBytes())) {
			return RealtimeCodecEffect{}, continuousRealtimeUnsupported()
		}
		return RealtimeCodecEffect{
			OutboundFrames: [][]byte{realtimeJSON(map[string]any{
				"realtimeInput": map[string]any{
					"audio": map[string]string{
						"mimeType": "audio/pcm;rate=16000",
						"data":     base64.StdEncoding.EncodeToString(f.GetFrame()),
					},
				},
			})},
		}, nil
	case *runtimev1.AppendRealtimeInputRequest_OwnerContext:
		oc := input.OwnerContext
		if oc == nil || oc.GetContextRequestId() != "" || strings.TrimSpace(oc.GetText()) == "" || len(oc.GetText()) > 32*1024 ||
			(oc.GetKind() != runtimev1.AiRealtimeOwnerContextKind_AI_REALTIME_OWNER_CONTEXT_KIND_CONTEXT &&
				oc.GetKind() != runtimev1.AiRealtimeOwnerContextKind_AI_REALTIME_OWNER_CONTEXT_KIND_SANITIZED_RESULT) {
			return RealtimeCodecEffect{}, continuousRealtimeUnsupported()
		}
		return RealtimeCodecEffect{
			OutboundFrames: [][]byte{realtimeJSON(map[string]any{
				"clientContent": map[string]any{
					"turns":        []any{map[string]any{"role": "user", "parts": []any{map[string]any{"text": oc.GetText()}}}},
					"turnComplete": false,
				},
			})},
		}, nil
	default:
		return RealtimeCodecEffect{}, continuousRealtimeUnsupported()
	}
}

func (c *geminiBidiWSCodec) EncodeOwnerControl(_ string, request *runtimev1.SubmitRealtimeOwnerControlRequest) (RealtimeCodecEffect, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if !c.ready || c.closed || request == nil {
		return RealtimeCodecEffect{}, continuousRealtimeUnsupported()
	}
	switch request.GetControl() {
	case runtimev1.AiRealtimeOwnerControlKind_AI_REALTIME_OWNER_CONTROL_KIND_MUTE_INPUT:
		c.muted = true
		return RealtimeCodecEffect{OutboundFrames: [][]byte{realtimeJSON(map[string]any{"realtimeInput": map[string]any{"audioStreamEnd": true}})}}, nil
	case runtimev1.AiRealtimeOwnerControlKind_AI_REALTIME_OWNER_CONTROL_KIND_UNMUTE_INPUT:
		c.muted = false
		return RealtimeCodecEffect{}, nil
	default:
		return RealtimeCodecEffect{}, continuousRealtimeUnsupported()
	}
}

func (c *geminiBidiWSCodec) EncodeInterrupt(_ string, _ string) (RealtimeCodecEffect, error) {
	return RealtimeCodecEffect{}, continuousRealtimeUnsupported()
}

func (c *geminiBidiWSCodec) DecodeFrame(frame []byte) ([]RealtimeCodecEvent, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.closed {
		return nil, nil
	}
	if len(frame) == 0 || len(frame) > 4<<20 || !utf8.Valid(frame) {
		return nil, dialectWireDecodeError(c.dialectID, "frame", "invalid native Live message", nil)
	}

	var msg struct {
		SetupComplete *json.RawMessage `json:"setupComplete"`
		ServerContent *struct {
			ModelTurn *struct {
				Parts []struct {
					Text       string `json:"text"`
					Thought    bool   `json:"thought"`
					InlineData *struct {
						Data     string `json:"data"`
						MIMEType string `json:"mimeType"`
					} `json:"inlineData"`
				} `json:"parts"`
			} `json:"modelTurn"`
			InputTranscription *struct {
				Text string `json:"text"`
			} `json:"inputTranscription"`
			OutputTranscription *struct {
				Text string `json:"text"`
			} `json:"outputTranscription"`
			Interrupted  bool `json:"interrupted"`
			TurnComplete bool `json:"turnComplete"`
		} `json:"serverContent"`
		ToolCall *struct {
			FunctionCalls []struct {
				ID   string          `json:"id"`
				Name string          `json:"name"`
				Args json.RawMessage `json:"args"`
			} `json:"functionCalls"`
		} `json:"toolCall"`
		ToolCallCancellation json.RawMessage `json:"toolCallCancellation"`
		GoAway               json.RawMessage `json:"goAway"`
		Error                json.RawMessage `json:"error"`
	}
	if err := json.Unmarshal(frame, &msg); err != nil {
		return nil, dialectWireDecodeError(c.dialectID, "frame", "invalid native Live message", err)
	}

	if len(msg.Error) > 0 || len(msg.GoAway) > 0 {
		code := "gemini_session_ended"
		errMsg := "gemini bidi session ended"
		if len(msg.Error) > 0 {
			var errBody struct {
				Message string `json:"message"`
				Status  string `json:"status"`
			}
			if json.Unmarshal(msg.Error, &errBody) == nil {
				if st := aidiagnostic.SanitizeUpstreamText(errBody.Status, 64); st != "" {
					code = st
				}
				if m := aidiagnostic.SanitizeUpstreamText(errBody.Message, aidiagnostic.MaxUpstreamMessageBytes); m != "" {
					errMsg = m
				}
			}
		}
		return []RealtimeCodecEvent{{
			Kind:          RealtimeEventError,
			FailureReason: runtimev1.ReasonCode_AI_PROVIDER_UNAVAILABLE,
			Diagnostic: &aidiagnostic.ExecutionDiagnostic{
				Layer:           aidiagnostic.UpstreamOrEngine,
				Dialect:         c.dialectID,
				UpstreamCode:    code,
				UpstreamMessage: errMsg,
			},
			RawType: "error",
		}}, nil
	}

	if (msg.ToolCall != nil || len(msg.ToolCallCancellation) > 0) && c.strict && len(c.req.Tools) == 0 {
		return nil, dialectWireDecodeError(c.dialectID, "toolCall", "unrequested native tool action", nil)
	}

	if msg.SetupComplete != nil {
		if c.strict && (c.ready || msg.ServerContent != nil) {
			return nil, dialectWireDecodeError(c.dialectID, "setupComplete", "duplicate or combined setup completion", nil)
		}
		c.ready = true
		return []RealtimeCodecEvent{{
			Kind:    RealtimeEventSessionOpened,
			RawType: "setupComplete",
		}}, nil
	}
	if c.strict && !c.ready {
		return nil, dialectWireDecodeError(c.dialectID, "serverContent", "content before setup completion", nil)
	}

	var events []RealtimeCodecEvent
	if msg.ToolCall != nil {
		for _, fc := range msg.ToolCall.FunctionCalls {
			args := strings.TrimSpace(string(fc.Args))
			if args == "" {
				args = "{}"
			}
			events = append(events, RealtimeCodecEvent{
				Kind: RealtimeEventToolCall,
				ToolCall: &TextToolCall{
					ID:            strings.TrimSpace(fc.ID),
					Name:          strings.TrimSpace(fc.Name),
					ArgumentsJSON: args,
				},
				RawType: "toolCall",
			})
		}
	}

	if sc := msg.ServerContent; sc != nil {
		if sc.InputTranscription != nil {
			if len(sc.InputTranscription.Text) > 32*1024 {
				return nil, realtimeOutputError("oversized native transcript")
			}
			if sc.InputTranscription.Text != "" {
				events = append(events, RealtimeCodecEvent{
					Kind:                RealtimeEventTranscriptDelta,
					TranscriptDirection: runtimev1.AiRealtimeTranscriptDirection_AI_REALTIME_TRANSCRIPT_DIRECTION_INPUT,
					TextDelta:           sc.InputTranscription.Text,
					RawType:             "inputTranscription",
				})
			}
		}
		if sc.OutputTranscription != nil {
			if len(sc.OutputTranscription.Text) > 32*1024 {
				return nil, realtimeOutputError("oversized native transcript")
			}
			if sc.OutputTranscription.Text != "" {
				events = append(events, RealtimeCodecEvent{
					Kind:                RealtimeEventTranscriptDelta,
					TranscriptDirection: runtimev1.AiRealtimeTranscriptDirection_AI_REALTIME_TRANSCRIPT_DIRECTION_OUTPUT,
					TextDelta:           sc.OutputTranscription.Text,
					RawType:             "outputTranscription",
				})
			}
		}
		if sc.ModelTurn != nil && !sc.Interrupted {
			for _, part := range sc.ModelTurn.Parts {
				if part.Thought {
					continue
				}
				if part.Text != "" {
					if c.strict {
						return nil, realtimeOutputError("unexpected non-transcription text")
					}
					events = append(events, RealtimeCodecEvent{
						Kind:      RealtimeEventTextDelta,
						TextDelta: part.Text,
						RawType:   "modelTurn.text",
					})
				}
				if part.InlineData != nil {
					mediaType, params, parseErr := mime.ParseMediaType(part.InlineData.MIMEType)
					if c.strict {
						if parseErr != nil || mediaType != "audio/pcm" || len(params) != 1 || params["rate"] != "24000" || len(part.InlineData.Data) > base64.StdEncoding.EncodedLen(256<<10) {
							return nil, realtimeOutputError("native output audio format or limit")
						}
						audio, decErr := base64.StdEncoding.Strict().DecodeString(part.InlineData.Data)
						if decErr != nil || len(audio) == 0 || len(audio)%2 != 0 {
							return nil, realtimeOutputError("native output audio bytes")
						}
						events = append(events, RealtimeCodecEvent{
							Kind:       RealtimeEventAudioDelta,
							AudioBytes: audio,
							AudioMIME:  part.InlineData.MIMEType,
							RawType:    "modelTurn.inlineData",
						})
					} else {
						if parseErr != nil || !strings.HasPrefix(mediaType, "audio/") {
							return nil, dialectWireDecodeError(c.dialectID, "inlineData", "gemini.bidi_ws inlineData mimeType is not audio", parseErr)
						}
						audio, decErr := base64.StdEncoding.DecodeString(part.InlineData.Data)
						if decErr != nil || len(audio) == 0 || (mediaType == "audio/pcm" && len(audio)%2 != 0) {
							return nil, dialectWireDecodeError(c.dialectID, "inlineData", "gemini.bidi_ws inlineData audio decode failed", decErr)
						}
						events = append(events, RealtimeCodecEvent{
							Kind:       RealtimeEventAudioDelta,
							AudioBytes: audio,
							AudioMIME:  part.InlineData.MIMEType,
							RawType:    "modelTurn.inlineData",
						})
					}
				}
			}
		}
		if sc.Interrupted {
			events = append(events, RealtimeCodecEvent{
				Kind:    RealtimeEventInterrupted,
				RawType: "serverContent.interrupted",
			})
		}
		if sc.TurnComplete {
			events = append(events, RealtimeCodecEvent{
				Kind:    RealtimeEventTurnCompleted,
				RawType: "serverContent.turnComplete",
			})
		}
	}
	return events, nil
}

func (c *geminiBidiWSCodec) CloseFrame(_ string) ([]byte, bool, error) {
	return nil, false, nil
}

func (c *geminiBidiWSCodec) Close() {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.closed = true
}
