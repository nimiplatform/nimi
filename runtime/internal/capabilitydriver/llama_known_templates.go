package capabilitydriver

import (
	"encoding/json"
	"fmt"
	"math"
	"sort"
	"strings"
	"sync"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/ggufmeta"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
	"github.com/nimiplatform/nimi/runtime/internal/textbehavior"
	"google.golang.org/grpc/codes"
)

// Audited chat-template cohort identities and tokenizer protocol contracts are
// owned by descriptors/llama_verified_cohorts.yaml (embedded via
// llama_verified_cohorts.go). Matching proves VerificationStateVerified vs
// VerificationStateUnverified (D-14) and NEVER blocks unknown non-empty
// tokenizer.chat_template GGUFs from running via llama-server --jinja.
// @nimi-authority: rule.nimi.runtime.local-compute.r112
// @nimi-authority: rule.nimi.runtime.ai-provider.r120
const (
	LlamaTokenizerProtocolGemma4     = "gemma4.v1"
	LlamaTokenizerProtocolQwen3Coder = "qwen3-coder.v1"
	LlamaTokenizerProtocolLFM3       = "lfm3.v1"
)

// LlamaTokenizerProtocolKnown reports whether protocol names an audited
// tokenizer protocol contract in descriptors/llama_verified_cohorts.yaml.
func LlamaTokenizerProtocolKnown(protocol string) bool {
	table := loadLlamaVerifiedCohortsTable()
	_, ok := table.protocolsByID[strings.TrimSpace(protocol)]
	return ok
}

// LlamaTokenizerProtocolSatisfied reports whether observed GGUF tokenizer facts
// supply every BOS/EOS and control/user-defined special token consumed by the
// named pinned llama.cpp chat/PEG parser protocol.
func LlamaTokenizerProtocolSatisfied(facts LlamaTokenizerFacts, protocol string) bool {
	table := loadLlamaVerifiedCohortsTable()
	spec, ok := table.protocolsByID[strings.TrimSpace(protocol)]
	if !ok {
		return false
	}
	if spec.RequiredBOS != "" && facts.BOSToken != spec.RequiredBOS {
		return false
	}
	if spec.RequiredEOS != "" && facts.EOSToken != spec.RequiredEOS {
		return false
	}
	if len(spec.RequiredSpecials) == 0 {
		return true
	}
	present := make(map[string]struct{}, len(facts.SpecialTokens))
	for _, token := range facts.SpecialTokens {
		present[token] = struct{}{}
	}
	for _, required := range spec.RequiredSpecials {
		if _, found := present[required]; !found {
			return false
		}
	}
	return true
}

// LlamaTokenizerFactsForProtocol returns canonical tokenizer facts satisfying
// protocol for deterministic test fixtures.
func LlamaTokenizerFactsForProtocol(protocol string) LlamaTokenizerFacts {
	table := loadLlamaVerifiedCohortsTable()
	spec, ok := table.protocolsByID[strings.TrimSpace(protocol)]
	if !ok {
		return LlamaTokenizerFacts{}
	}
	specials := append([]string(nil), spec.RequiredSpecials...)
	sort.Strings(specials)
	return LlamaTokenizerFacts{
		BOSToken:      spec.RequiredBOS,
		EOSToken:      spec.RequiredEOS,
		SpecialTokens: specials,
	}
}

// KnownLlamaTemplateCohort pairs an audited effective chat-template digest with
// the exact llama.cpp architecture family(ies) and tokenizer protocol contract
// loaded from descriptors/llama_verified_cohorts.yaml.
type KnownLlamaTemplateCohort struct {
	TemplateIdentity  string
	Architectures     []string
	TokenizerProtocol string
}

// KnownStandardLlamaTemplateCohorts returns the standard-scope audited cohorts
// loaded from descriptors/llama_verified_cohorts.yaml.
func KnownStandardLlamaTemplateCohorts() []KnownLlamaTemplateCohort {
	table := loadLlamaVerifiedCohortsTable()
	out := make([]KnownLlamaTemplateCohort, 0, len(table.cohorts))
	for _, cohort := range table.cohorts {
		if cohort.Scope != llamaCohortScopeStandard {
			continue
		}
		out = append(out, KnownLlamaTemplateCohort{
			TemplateIdentity:  cohort.TemplateIdentity,
			Architectures:     append([]string(nil), cohort.Architectures...),
			TokenizerProtocol: cohort.TokenizerProtocol,
		})
	}
	return out
}

// KnownLlamaTemplateCohortMatches reports whether (templateID, architecture,
// tokenizer) satisfies the exact audited cohort contract.
func KnownLlamaTemplateCohortMatches(cohort KnownLlamaTemplateCohort, templateID, architecture string, tokenizer LlamaTokenizerFacts) bool {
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

// KnownLlamaTemplateCohortAllowed reports whether (recipeID, templateID,
// architecture, tokenizer) matches an audited cohort in
// descriptors/llama_verified_cohorts.yaml. Missing tokenizer evidence or
// unknown templates yield false (VerificationStateUnverified) and remain
// executable via llama-server --jinja.
func KnownLlamaTemplateCohortAllowed(recipeID, templateID, architecture string, tokenizer LlamaTokenizerFacts) bool {
	if _, ok := llamaTextRecipeSpecFor(recipeID); !ok {
		return false
	}
	_, matched := LookupLlamaVerifiedCohort(templateID, architecture, tokenizer)
	return matched
}

// llamaSupportedTextArchitectures lists generative LLM architectures registered
// in pinned llama.cpp b12823 (src/llama-arch.cpp LLM_ARCH_NAMES). Non-generative
// encoder, embedding, projector, audio/TTS, speculative-draft, OCR, and diffusion
// architectures (clip, *bert*, *embedding*, llama-embed, pangu-embedded, t5*,
// wavtokenizer-dec, qwen3tts, pockettts, moshi, zonos3, kokoro, tiny-voca,
// eagle3, dflash, gemma4-assistant, dream, llada*, rnd1, vllm-decision2,
// paddleocr, deepseek2-ocr) are intentionally excluded; generative-architecture
// embedding models (such as qwen3 with pooling_type > 0) are rejected separately
// via pooling_type checks.
var llamaSupportedTextArchitectures = []string{
	"afmoe",
	"apertus",
	"arcee",
	"arctic",
	"arwkv7",
	"baichuan",
	"bailingmoe",
	"bailingmoe2",
	"bailingmoe3",
	"beam",
	"bitnet",
	"bloom",
	"chameleon",
	"chatglm",
	"clef",
	"clover_moe",
	"codeshell",
	"cogvlm",
	"cohere2",
	"cohere2moe",
	"command-r",
	"dbrx",
	"deci",
	"deepseek",
	"deepseek2",
	"deepseek32",
	"deepseek4",
	"deepseek41",
	"domynedge",
	"dots1",
	"dots3note",
	"ernie4_5",
	"ernie4_5-moe",
	"exaone",
	"exaone-moe",
	"exaone4",
	"falcon",
	"falcon-h1",
	"flint",
	"gemma",
	"gemma2",
	"gemma3",
	"gemma3n",
	"gemma4",
	"glm-dsa",
	"glm4",
	"glm4moe",
	"glm5-next",
	"gpt-oss",
	"gpt2",
	"gptj",
	"gptneox",
	"granite",
	"granite_swa",
	"granitehybrid",
	"granitemoe",
	"graniteswitch",
	"grok",
	"grovemoe",
	"hrm_text",
	"hunyuan-dense",
	"hunyuan-moe",
	"hunyuan_vl",
	"hy_v3",
	"hy_v4",
	"inkling2",
	"inkling2_loop",
	"internlm2",
	"jais",
	"jais2",
	"jamba",
	"k2-horizon",
	"kimi-k3",
	"kimi-k31",
	"kimi-linear",
	"kolibri1",
	"laguna",
	"lfm2",
	"lfm2moe",
	"lfm3",
	"limite",
	"llama",
	"llama4",
	"maincoder",
	"maion-coder",
	"mamba",
	"mamba2",
	"maple",
	"mellum",
	"metis16",
	"mimo2",
	"minicpm",
	"minicpm3",
	"minimax-01",
	"minimax-m2",
	"minimax-m3",
	"mistral-large4",
	"mistral3",
	"mistral4",
	"mpt",
	"muse-glimmer",
	"muse-spark",
	"nanbeige",
	"nemotron",
	"nemotron_h",
	"nemotron_h_moe",
	"olmo",
	"olmo2",
	"olmoe",
	"openelm",
	"orion",
	"phi2",
	"phi3",
	"phimoe",
	"plamo",
	"plamo2",
	"plamo3",
	"plm",
	"qwen",
	"qwen2",
	"qwen2moe",
	"qwen2vl",
	"qwen3",
	"qwen35",
	"qwen35moe",
	"qwen3moe",
	"qwen3next",
	"qwen3vl",
	"qwen3vlmoe",
	"qwen4exp",
	"raon1",
	"refact",
	"ricursive",
	"rwkv6",
	"rwkv6qwen2",
	"rwkv7",
	"seed_oss",
	"sensenova_u1",
	"smallthinker",
	"smollm3",
	"spark2_5",
	"stablelm",
	"starcoder",
	"starcoder2",
	"step35",
	"talkie",
	"xing4_0",
	"xverse",
	"zaya1",
}

func Qwen35ToolUseCapabilityProjection() *runtimev1.ToolUseCapabilityProjection {
	return &runtimev1.ToolUseCapabilityProjection{
		SupportedToolSpecKinds:   []runtimev1.ToolSpecKind{runtimev1.ToolSpecKind_TOOL_SPEC_KIND_FUNCTION},
		SupportedToolChoiceModes: []runtimev1.ToolChoiceMode{runtimev1.ToolChoiceMode_TOOL_CHOICE_MODE_AUTO},
		SupportsSingleCall:       true, SupportsSync: true, SupportsToolOnlyResponse: true,
		SupportsToolResultRoundTrip: true,
	}
}

func normalizeLlamaFeatures(features []string, allowed []string) ([]string, runtimev1.LocalCapabilityReason) {
	set := map[string]struct{}{}
	for _, feature := range features {
		if !contains(allowed, feature) {
			return nil, runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_FEATURE_UNSUPPORTED
		}
		set[feature] = struct{}{}
	}
	result := make([]string, 0, len(set))
	for feature := range set {
		result = append(result, feature)
	}
	sort.Strings(result)
	return result, runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_UNSPECIFIED
}

// llamaAdmittedVisionProjectorType reports whether projType belongs to the
// verified set of vision projector families admitted for both single-slot
// projection and main-model combination validation in LlamaGenericGGUFRecipeID.
func llamaAdmittedVisionProjectorType(projType string) bool {
	switch strings.TrimSpace(projType) {
	case "gemma4uv", "gemma4v", "gemma3", "inkling2v", "qwen3vl_merger", "qwen2vl_merger", "qwen2.5vl_merger":
		return true
	default:
		return false
	}
}

// llamaProjectorCompatibleWithMain validates structural compatibility between a
// bound main LLM GGUF and a bound clip mmproj GGUF without coupling them by
// per-sample weight SHA-256. Only verified vision projector families with
// positive matching interface widths (accounting for n_deepstack_layers in
// b12648 llama_hparams::n_embd_inp and mtmd_model::n_mmproj_embd) are admitted;
// unproven projector families fail closed so Loadouts never project unverified
// input.image as CONFIGURED.
func llamaProjectorCompatibleWithMain(mainFacts, projFacts llamaGGUFProbe, unified bool) bool {
	if projFacts.Architecture != "clip" {
		return false
	}
	mainArch := strings.TrimSpace(mainFacts.Architecture)
	projType := strings.TrimSpace(projFacts.ProjectorType)
	audioType := strings.TrimSpace(projFacts.AudioProjectorType)
	if mainFacts.EmbeddingLength == 0 || projFacts.VisionProjectionDim == 0 {
		return false
	}
	mainInputWidth := mainFacts.EmbeddingLength
	if mainFacts.DeepstackLayers > 0 {
		if mainFacts.DeepstackLayers > math.MaxUint64/mainFacts.EmbeddingLength-1 {
			return false
		}
		mainInputWidth = mainFacts.EmbeddingLength * (1 + mainFacts.DeepstackLayers)
	}
	if unified {
		if audioType == "" || projFacts.AudioProjectionDim == 0 {
			return false
		}
		if projFacts.AudioProjectionDim != mainFacts.EmbeddingLength {
			return false
		}
	}
	if audioType == "gemma4ua" || projType == "gemma4uv" {
		return mainArch == "gemma4" && projFacts.VisionProjectionDim == mainFacts.EmbeddingLength
	}
	switch projType {
	case "inkling2v":
		return (mainArch == "inkling2_loop" || mainArch == "inkling2") &&
			projFacts.VisionProjectionDim == mainFacts.EmbeddingLength
	case "gemma4v":
		return mainArch == "gemma4" && projFacts.VisionProjectionDim == mainFacts.EmbeddingLength
	case "gemma3":
		return (mainArch == "gemma3" || mainArch == "gemma3n") &&
			projFacts.VisionProjectionDim == mainFacts.EmbeddingLength
	case "qwen3vl_merger":
		if !contains([]string{"qwen35", "qwen35moe", "qwen3", "qwen3moe", "qwen3vl", "qwen3vlmoe"}, mainArch) {
			return false
		}
		if projFacts.ProjectorMergerWidth == 0 {
			return false
		}
		if projFacts.ProjectorDeepstackLayers > math.MaxUint64/projFacts.ProjectorMergerWidth-1 {
			return false
		}
		projOutputWidth := projFacts.ProjectorMergerWidth * (1 + projFacts.ProjectorDeepstackLayers)
		return projOutputWidth == mainInputWidth
	case "qwen2vl_merger", "qwen2.5vl_merger":
		return contains([]string{"qwen2", "qwen2vl", "qwen2moe"}, mainArch) &&
			projFacts.VisionProjectionDim == mainFacts.EmbeddingLength
	default:
		return false
	}
}

// LlamaTemplateSupportsToolUse reports whether the model's detected GGUF chat
// template or tokenizer special tokens declare tool-calling support.
func LlamaTemplateSupportsToolUse(facts LlamaTokenizerFacts) bool {
	if facts.TemplateToolUse {
		return true
	}
	for _, token := range facts.SpecialTokens {
		if ggufmeta.IsToolSpecialToken(token) {
			return true
		}
	}
	return false
}

// LlamaTemplateSupportsReasoning reports whether the model's detected GGUF chat
// template or tokenizer special tokens declare reasoning/thinking support.
func LlamaTemplateSupportsReasoning(facts LlamaTokenizerFacts) bool {
	if facts.TemplateReasoning {
		return true
	}
	for _, token := range facts.SpecialTokens {
		if ggufmeta.IsReasoningSpecialToken(token) {
			return true
		}
	}
	return false
}

// LlamaStructuredOutputRequestSerializer serializes OpenAI-chat `--jinja`
// requests (Structured Output, Tool Use, Reasoning via budget or effort, and
// LlamaStructuredOutputRequestSerializer serializes OpenAI-chat `--jinja`
// requests (Structured Output, Tool Use, Reasoning, and explicit
// REASONING_ACTIVATION_DISABLED) for llama-server without requiring a
// template SHA-256 whitelist. When reasoning is unspecified, template-specific
// chat_template_kwargs are omitted; when reasoning is explicitly DISABLED,
// chat_template_kwargs sets enable_thinking=false so reasoning-capable models
// honor the off control on wire.
// @nimi-authority: rule.nimi.runtime.ai-provider.r088
// @nimi-authority: rule.nimi.runtime.ai-provider.r120
// @nimi-authority: rule.nimi.runtime.ai-provider.r123
func LlamaStructuredOutputRequestSerializer(spec *runtimev1.TextGenerateScenarioSpec, stream bool) (textbehavior.SerializedRequest, error) {
	return serializeLlamaOpenAIChatRequest(spec, stream, false)
}

func serializeLlamaOpenAIChatRequest(spec *runtimev1.TextGenerateScenarioSpec, stream bool, allowOrderedSystem bool) (textbehavior.SerializedRequest, error) {
	if spec == nil {
		return textbehavior.SerializedRequest{}, fmt.Errorf("llama template behavior request is missing")
	}
	if !allowOrderedSystem && textbehavior.RequiresOrderedSystemMessages(spec) {
		return textbehavior.SerializedRequest{}, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_TEXT_BEHAVIOR_UNSUPPORTED)
	}
	var reasoningBudget uint32
	var reasoningEffort string
	if reasoning := spec.GetReasoning(); reasoning != nil {
		presentation := reasoning.GetPresentation()
		if presentation == runtimev1.ReasoningPresentation_REASONING_PRESENTATION_UNSPECIFIED {
			presentation = runtimev1.ReasoningPresentation_REASONING_PRESENTATION_HIDDEN
		}
		if presentation != runtimev1.ReasoningPresentation_REASONING_PRESENTATION_HIDDEN {
			return textbehavior.SerializedRequest{}, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_TEXT_BEHAVIOR_UNSUPPORTED)
		}
		switch reasoning.GetActivation() {
		case runtimev1.ReasoningActivation_REASONING_ACTIVATION_UNSPECIFIED,
			runtimev1.ReasoningActivation_REASONING_ACTIVATION_DISABLED:
			if reasoning.GetIntensity() != nil {
				return textbehavior.SerializedRequest{}, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_INPUT_INVALID)
			}
		case runtimev1.ReasoningActivation_REASONING_ACTIVATION_ADAPTIVE,
			runtimev1.ReasoningActivation_REASONING_ACTIVATION_REQUIRED:
			switch intensity := reasoning.GetIntensity().(type) {
			case *runtimev1.ReasoningConfig_ExactBudgetTokens:
				if intensity.ExactBudgetTokens == 0 {
					return textbehavior.SerializedRequest{}, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_TEXT_BEHAVIOR_UNSUPPORTED)
				}
				reasoningBudget = intensity.ExactBudgetTokens
			case *runtimev1.ReasoningConfig_Effort:
				level, ok := llamaReasoningEffortWireValue(intensity.Effort)
				if !ok {
					return textbehavior.SerializedRequest{}, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_INPUT_INVALID)
				}
				reasoningEffort = level
			default:
				return textbehavior.SerializedRequest{}, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_TEXT_BEHAVIOR_UNSUPPORTED)
			}
		default:
			return textbehavior.SerializedRequest{}, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_INPUT_INVALID)
		}
	}
	messages, err := llamaBehaviorMessages(spec)
	if err != nil {
		return textbehavior.SerializedRequest{}, err
	}
	body := map[string]any{"model": "nimi-selected-local", "messages": messages, "stream": stream}
	if stream {
		body["stream_options"] = map[string]any{"include_usage": true}
	}
	llamaApplySampling(body, spec)
	if err := llamaApplyTools(body, spec); err != nil {
		return textbehavior.SerializedRequest{}, err
	}
	if err := llamaApplyResponseFormat(body, spec); err != nil {
		return textbehavior.SerializedRequest{}, err
	}
	if llamaBehaviorReasoningEnabled(spec) {
		body["reasoning_format"] = "deepseek"
		kwargs := map[string]any{"enable_thinking": true}
		if reasoningBudget > 0 {
			body["reasoning_budget_tokens"] = reasoningBudget
		} else if reasoningEffort != "" {
			kwargs["reasoning_effort"] = reasoningEffort
		} else {
			return textbehavior.SerializedRequest{}, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_TEXT_BEHAVIOR_UNSUPPORTED)
		}
		body["chat_template_kwargs"] = kwargs
	} else if spec.GetReasoning().GetActivation() == runtimev1.ReasoningActivation_REASONING_ACTIVATION_DISABLED {
		body["chat_template_kwargs"] = map[string]any{"enable_thinking": false}
	}
	payload, err := json.Marshal(body)
	if err != nil {
		return textbehavior.SerializedRequest{}, fmt.Errorf("encode llama template behavior request: %w", err)
	}
	return textbehavior.SerializedRequest{ContentType: "application/json", Payload: payload}, nil
}

func llamaReasoningEffortWireValue(effort runtimev1.ReasoningEffort) (string, bool) {
	switch effort {
	case runtimev1.ReasoningEffort_REASONING_EFFORT_MINIMAL:
		return "minimal", true
	case runtimev1.ReasoningEffort_REASONING_EFFORT_LOW:
		return "low", true
	case runtimev1.ReasoningEffort_REASONING_EFFORT_MEDIUM:
		return "medium", true
	case runtimev1.ReasoningEffort_REASONING_EFFORT_HIGH:
		return "high", true
	case runtimev1.ReasoningEffort_REASONING_EFFORT_XHIGH:
		return "xhigh", true
	case runtimev1.ReasoningEffort_REASONING_EFFORT_MAXIMUM:
		return "maximum", true
	default:
		return "", false
	}
}

// LlamaOpenAIChatNonStreamParser decodes a llama-server `--jinja` OpenAI-chat
// non-stream response and enforces strict wire-honesty: unknown templates that
// silently ignore required/named tool choices, leak raw unparsed tool-call
// markup in text content, emit forbidden tool calls under TOOL_CHOICE_MODE_NONE,
// or violate requested JSON Object / JSON Schema fail closed rather than
// pretending success.
func LlamaOpenAIChatNonStreamParser(payload []byte, spec *runtimev1.TextGenerateScenarioSpec) (textbehavior.NormalizedResult, error) {
	result, err := LlamaTextBehaviorNonStreamParser(payload, spec)
	if err != nil {
		return textbehavior.NormalizedResult{}, err
	}
	if err := validateLlamaToolChoiceContract(spec, result.Items); err != nil {
		return textbehavior.NormalizedResult{}, err
	}
	return result, nil
}

// LlamaOpenAIChatStreamAssembler returns a streaming OpenAI-chat assembler for
// llama-server `--jinja` that keeps hidden reasoning private and enforces
// strict tool-choice and JSON Schema wire-honesty on Finish().
func LlamaOpenAIChatStreamAssembler(spec *runtimev1.TextGenerateScenarioSpec) (textbehavior.StreamFragmentAssembler, error) {
	inner, err := LlamaTextBehaviorStreamAssembler(spec)
	if err != nil {
		return nil, err
	}
	return &llamaOpenAIChatStreamAssembler{inner: inner, spec: spec}, nil
}

type llamaOpenAIChatStreamAssembler struct {
	inner textbehavior.StreamFragmentAssembler
	spec  *runtimev1.TextGenerateScenarioSpec
}

func (a *llamaOpenAIChatStreamAssembler) Append(payload []byte) ([]textbehavior.OrderedDelta, error) {
	return a.inner.Append(payload)
}

func (a *llamaOpenAIChatStreamAssembler) Finish() (textbehavior.NormalizedResult, error) {
	result, err := a.inner.Finish()
	if err != nil {
		return textbehavior.NormalizedResult{}, err
	}
	if err := validateLlamaToolChoiceContract(a.spec, result.Items); err != nil {
		return textbehavior.NormalizedResult{}, err
	}
	return result, nil
}

var (
	llamaOpenAIChatAdapterOnce               sync.Once
	llamaOpenAIChatAdapterCached             *textbehavior.Adapter
	llamaOpenAIChatAdapterErr                error
	llamaOpenAIChatOrderedSystemAdapterOnce  sync.Once
	llamaOpenAIChatOrderedSystemAdapterCache *textbehavior.Adapter
	llamaOpenAIChatOrderedSystemAdapterErr   error
)

// llamaOpenAIChatTextBehaviorAdapter returns the template-SHA-free generic
// OpenAI-chat `--jinja` behavior adapter used by LlamaTextDriver when a GGUF
// carries any non-empty tokenizer.chat_template.
func llamaOpenAIChatTextBehaviorAdapter() (*textbehavior.Adapter, error) {
	llamaOpenAIChatAdapterOnce.Do(func() {
		llamaOpenAIChatAdapterCached, llamaOpenAIChatAdapterErr = textbehavior.NewAdapter(
			textbehavior.AdapterCapture{
				AdapterID:             "llama.openai_chat",
				Version:               "1",
				RequestSerializerID:   "llama.openai_chat/request/v1",
				NonStreamParserID:     "llama.openai_chat/nonstream/v1",
				StreamAssemblerID:     "llama.openai_chat/stream/v1",
				ProcessIdentityImpact: textbehavior.ProcessIdentityUnaffected,
			},
			LlamaStructuredOutputRequestSerializer,
			LlamaOpenAIChatNonStreamParser,
			LlamaOpenAIChatStreamAssembler,
		)
	})
	return llamaOpenAIChatAdapterCached, llamaOpenAIChatAdapterErr
}

func llamaOpenAIChatOrderedSystemTextBehaviorAdapter() (*textbehavior.Adapter, error) {
	llamaOpenAIChatOrderedSystemAdapterOnce.Do(func() {
		llamaOpenAIChatOrderedSystemAdapterCache, llamaOpenAIChatOrderedSystemAdapterErr = textbehavior.NewAdapter(
			textbehavior.AdapterCapture{
				AdapterID:             "llama.openai_chat.ordered_system",
				Version:               "1",
				RequestSerializerID:   "llama.openai_chat/ordered-system-request/v1",
				NonStreamParserID:     "llama.openai_chat/nonstream/v1",
				StreamAssemblerID:     "llama.openai_chat/stream/v1",
				ProcessIdentityImpact: textbehavior.ProcessIdentityUnaffected,
			},
			func(spec *runtimev1.TextGenerateScenarioSpec, stream bool) (textbehavior.SerializedRequest, error) {
				return serializeLlamaOpenAIChatRequest(spec, stream, true)
			},
			LlamaOpenAIChatNonStreamParser,
			LlamaOpenAIChatStreamAssembler,
		)
	})
	return llamaOpenAIChatOrderedSystemAdapterCache, llamaOpenAIChatOrderedSystemAdapterErr
}

var llamaUnparsedToolCallMarkers = []string{
	"<tool_call>",
	"</tool_call>",
	"<|tool_call>",
	"<tool_call|>",
	"<|tool_call_start|>",
	"<|tool_call_end|>",
	"[TOOL_CALLS]",
	"<function_call>",
	"</function_call>",
}

func validateLlamaToolChoiceContract(spec *runtimev1.TextGenerateScenarioSpec, items []textbehavior.OrderedItem) error {
	if spec == nil || len(spec.GetTools()) == 0 {
		return nil
	}
	var toolCalls []*runtimev1.ToolCall
	var textBuf strings.Builder
	for _, item := range items {
		switch item.Kind {
		case textbehavior.OrderedItemToolCall:
			if item.ToolCall != nil {
				toolCalls = append(toolCalls, item.ToolCall)
			}
		case textbehavior.OrderedItemText:
			textBuf.WriteString(item.Text)
		}
	}
	switch spec.GetToolChoice() {
	case runtimev1.ToolChoiceMode_TOOL_CHOICE_MODE_REQUIRED:
		if len(toolCalls) == 0 {
			return llamaToolCallInvalid()
		}
	case runtimev1.ToolChoiceMode_TOOL_CHOICE_MODE_TOOL:
		wanted := strings.TrimSpace(spec.GetToolChoiceName())
		if wanted == "" || len(toolCalls) == 0 {
			return llamaToolCallInvalid()
		}
		for _, call := range toolCalls {
			if call.GetName() != wanted {
				return llamaToolCallInvalid()
			}
		}
	case runtimev1.ToolChoiceMode_TOOL_CHOICE_MODE_NONE:
		if len(toolCalls) > 0 {
			return llamaToolCallInvalid()
		}
		return nil
	}
	// If tools were offered (AUTO/UNSPECIFIED) and no structured tool_calls were
	// parsed, raw unparsed tool-call control syntax in assistant text indicates
	// that the unknown GGUF template failed to cooperate with llama-server's
	// tool parser; fail honestly instead of pretending plain-text success.
	if len(toolCalls) == 0 {
		text := textBuf.String()
		for _, marker := range llamaUnparsedToolCallMarkers {
			if strings.Contains(text, marker) {
				return llamaToolCallInvalid()
			}
		}
	}
	return nil
}
