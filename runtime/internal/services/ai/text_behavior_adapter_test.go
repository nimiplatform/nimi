package ai

import (
	"encoding/json"
	"errors"
	"strings"
	"testing"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/capabilitydriver"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
	"github.com/nimiplatform/nimi/runtime/internal/textbehavior"
	"google.golang.org/protobuf/proto"
	"google.golang.org/protobuf/types/known/structpb"
)

func TestGemma4E2BAdmitsOrderedSystemMessagesWithoutWideningOtherCombinations(t *testing.T) {
	communitySHA := strings.Repeat("4", 64)
	registrations := productionTextBehaviorAdapterRegistrations()
	for _, templateID := range []string{gemma4E2BTemplateIdentity, gemma426BTemplateIdentity} {
		facts := textBehaviorAdapterResolutionFacts{
			ImplementationID: capabilitydriver.LlamaImplementationID, DriverID: capabilitydriver.LlamaDriverID, DriverDialect: llamaTextDriverDialect,
			LocalTarget: &textBehaviorLocalResolutionTarget{
				RecipeID: llamaGenericTextRecipeID, RecipeRevision: llamaTextRecipeRevision,
				ModelContents:    []textBehaviorModelContent{{SlotID: capabilitydriver.MainGGUFRequirementID, ContentID: "sha256:" + communitySHA, EntrySHA256: communitySHA}},
				TemplateIdentity: templateID,
				Architecture:     "gemma4",
				TokenizerFacts:   capabilitydriver.LlamaTokenizerFactsForProtocol(capabilitydriver.LlamaTokenizerProtocolGemma4),
			},
		}
		for _, tools := range []bool{false, true} {
			spec := &runtimev1.TextGenerateScenarioSpec{}
			if tools {
				spec = testTextBehaviorToolSpec()
			}
			spec.Input = []*runtimev1.ChatMessage{{Role: "system", Content: "policy"}, {Role: "user", Content: "request"}, {Role: "system", Content: "context"}}
			for _, mode := range []runtimev1.ExecutionMode{runtimev1.ExecutionMode_EXECUTION_MODE_SYNC, runtimev1.ExecutionMode_EXECUTION_MODE_STREAM, runtimev1.ExecutionMode_EXECUTION_MODE_ASYNC_JOB} {
				_, err := resolveTextBehaviorAdapterForFacts(registrations, facts, mode, spec)
				if templateID == gemma4E2BTemplateIdentity && err != nil {
					t.Fatalf("E2B ordered messages tools=%t mode=%v: %v", tools, mode, err)
				}
				if templateID != gemma4E2BTemplateIdentity && textBehaviorReason(err) != runtimev1.ReasonCode_AI_TEXT_BEHAVIOR_UNSUPPORTED {
					t.Fatalf("unreviewed template admitted: %v", err)
				}
			}
		}
	}
}

func TestTextBehaviorAdapterResolutionIsExactAndClosed(t *testing.T) {
	registrations := productionTextBehaviorAdapterRegistrations()
	if len(registrations) != 161 {
		t.Fatalf("production adapter registrations = %d, want eight Local mappings and 153 Cloud targets", len(registrations))
	}
	expectedCloudTargets := map[string]string{
		"volcengine/doubao-seed-evolving":                              "volcengine.doubao-seed-evolving.chat",
		"volcengine/doubao-seed-2-1-pro-260915":                        "volcengine.doubao-seed-2-1-pro-260915.chat",
		"volcengine/doubao-seed-2-1-lite-260915":                       "volcengine.doubao-seed-2-1-lite-260915.chat",
		"volcengine/doubao-seed-2-1-turbo-260628":                      "volcengine.doubao-seed-2-1-turbo-260628.chat",
		"volcengine/doubao-seed-2-1-pro-260628":                        "volcengine.doubao-seed-2-1-pro-260628.chat",
		"volcengine/doubao-seed-2-0-lite-260428":                       "volcengine.doubao-seed-2-0-lite-260428.chat",
		"volcengine/doubao-seed-2-0-mini-260428":                       "volcengine.doubao-seed-2-0-mini-260428.chat",
		"volcengine/doubao-seed-2-0-pro-260215":                        "volcengine.doubao-seed-2-0-pro-260215.chat",
		"volcengine/doubao-seed-2-0-code-preview-260215":               "volcengine.doubao-seed-2-0-code-preview-260215.chat",
		"volcengine/doubao-seed-character-260628":                      "volcengine.doubao-seed-character-260628.chat",
		"volcengine/doubao-seed-character-251128":                      "volcengine.doubao-seed-character-251128.chat",
		"volcengine/glm-5-3-flash-260828":                              "volcengine.glm-5-3-flash-260828.chat",
		"volcengine/glm-5-2-260617":                                    "volcengine.glm-5-2-260617.chat",
		"volcengine/kimi-k3-1-pro-261024":                              "volcengine.kimi-k3-1-pro-261024.chat",
		"volcengine/deepseek-v4-1-flash-261017":                        "volcengine.deepseek-v4-1-flash-261017.chat",
		"volcengine/deepseek-v4-1-flash-260910":                        "volcengine.deepseek-v4-1-flash-260910.chat",
		"volcengine/deepseek-v4-1-flash-economy-261017":                "volcengine.deepseek-v4-1-flash-economy-261017.chat",
		"volcengine/deepseek-v4-pro-ga-260813":                         "volcengine.deepseek-v4-pro-ga-260813.chat",
		"volcengine/deepseek-v4-flash-ga-260731":                       "volcengine.deepseek-v4-flash-ga-260731.chat",
		"volcengine/deepseek-v4-pro-260425":                            "volcengine.deepseek-v4-pro-260425.chat",
		"spark_maas/spark-x2.6":                                        "spark_maas.spark-x2.6.native",
		"spark_maas/spark-x2.6-4b":                                     "spark_maas.spark-x2.6-4b.native",
		"spark_maas/spark-x2.6-preview":                                "spark_maas.spark-x2.6-preview.native",
		"spark_maas/spark-x2.5":                                        "spark_maas.spark-x2.5.native",
		"spark_maas/spark-x2.5-4b":                                     "spark_maas.spark-x2.5-4b.native",
		"spark_maas/spark-x2.5-1.7b":                                   "spark_maas.spark-x2.5-1.7b.native",
		"spark/4.0Ultra":                                               "spark.4.0Ultra.chat",
		"spark/lite":                                                   "spark.lite.chat",
		"spark_reasoning/spark-x":                                      "spark_reasoning.spark-x.chat",
		"qianfan/ernie-5.1":                                            "qianfan.ernie-5.1.chat",
		"siliconflow/deepseek-ai/DeepSeek-V4.1-Flash":                  "siliconflow.deepseek-ai/DeepSeek-V4.1-Flash.chat",
		"siliconflow/deepseek-ai/DeepSeek-V4-Flash":                    "siliconflow.deepseek-ai/DeepSeek-V4-Flash.chat",
		"siliconflow/deepseek-ai/DeepSeek-V4-Pro":                      "siliconflow.deepseek-ai/DeepSeek-V4-Pro.chat",
		"siliconflow/Pro/zai-org/GLM-5.2":                              "siliconflow.Pro/zai-org/GLM-5.2.chat",
		"siliconflow/Pro/zai-org/GLM-5.1":                              "siliconflow.Pro/zai-org/GLM-5.1.chat",
		"siliconflow/Qwen/Qwen3.8-27B":                                 "siliconflow.Qwen/Qwen3.8-27B.chat",
		"siliconflow/moonshotai/Kimi-K2.7-Code":                        "siliconflow.moonshotai/Kimi-K2.7-Code.chat",
		"together/deepseek-ai/DeepSeek-V4-Pro-0813":                    "together.deepseek-ai/DeepSeek-V4-Pro-0813.chat",
		"together/deepseek-ai/DeepSeek-V4.1-Flash":                     "together.deepseek-ai/DeepSeek-V4.1-Flash.chat",
		"together/deepseek-ai/DeepSeek-V4.1-Flash-1017":                "together.deepseek-ai/DeepSeek-V4.1-Flash-1017.chat",
		"together/moonshotai/Kimi-K3":                                  "together.moonshotai/Kimi-K3.chat",
		"together/moonshotai/Kimi-K3.1-Pro":                            "together.moonshotai/Kimi-K3.1-Pro.chat",
		"together/zai-org/GLM-5.3":                                     "together.zai-org/GLM-5.3.chat",
		"together/zai-org/GLM-5.3-Flash":                               "together.zai-org/GLM-5.3-Flash.chat",
		"together/MiniMaxAI/MiniMax-M3.1-Flash":                        "together.MiniMaxAI/MiniMax-M3.1-Flash.chat",
		"together/Qwen/Qwen3.8-Flash":                                  "together.Qwen/Qwen3.8-Flash.chat",
		"together/meta-models/Muse-Glimmer-30B":                        "together.meta-models/Muse-Glimmer-30B.chat",
		"together/meta-models/Muse-Spark-Open-816B-A42B":               "together.meta-models/Muse-Spark-Open-816B-A42B.chat",
		"together/nvidia/NVIDIA-Nemotron-3.5-Super-VL":                 "together.nvidia/NVIDIA-Nemotron-3.5-Super-VL.chat",
		"openrouter/openai/gpt-6.1-terra":                              "openrouter.openai/gpt-6.1-terra.responses",
		"openrouter/openai/gpt-6.1-sol":                                "openrouter.openai/gpt-6.1-sol.responses",
		"openrouter/openai/gpt-6-astra":                                "openrouter.openai/gpt-6-astra.responses",
		"openrouter/openai/gpt-6-luna":                                 "openrouter.openai/gpt-6-luna.responses",
		"openrouter/anthropic/claude-fable-5.1":                        "openrouter.anthropic/claude-fable-5.1.responses",
		"openrouter/anthropic/claude-opus-5.5":                         "openrouter.anthropic/claude-opus-5.5.responses",
		"openrouter/anthropic/claude-sonnet-5.5":                       "openrouter.anthropic/claude-sonnet-5.5.responses",
		"openrouter/anthropic/claude-haiku-5.5":                        "openrouter.anthropic/claude-haiku-5.5.responses",
		"openrouter/google/gemini-4-argon":                             "openrouter.google/gemini-4-argon.responses",
		"openrouter/google/gemini-3.8-flash":                           "openrouter.google/gemini-3.8-flash.responses",
		"openrouter/x-ai/grok-4.7":                                     "openrouter.x-ai/grok-4.7.responses",
		"openrouter/moonshotai/kimi-k3.1-pro":                          "openrouter.moonshotai/kimi-k3.1-pro.responses",
		"openrouter/moonshotai/kimi-k3":                                "openrouter.moonshotai/kimi-k3.responses",
		"openrouter/deepseek/deepseek-v4.1-flash-1017":                 "openrouter.deepseek/deepseek-v4.1-flash-1017.responses",
		"openrouter/z-ai/glm-5.3":                                      "openrouter.z-ai/glm-5.3.responses",
		"openrouter/z-ai/glm-5.3-flash":                                "openrouter.z-ai/glm-5.3-flash.responses",
		"openrouter/z-ai/glm-5.3-flashx":                               "openrouter.z-ai/glm-5.3-flashx.responses",
		"openrouter/z-ai/glm-5.3-flashx-legal":                         "openrouter.z-ai/glm-5.3-flashx-legal.responses",
		"openrouter/minimax/minimax-m3.1-flash":                        "openrouter.minimax/minimax-m3.1-flash.responses",
		"fireworks/accounts/fireworks/models/kimi-k3p1-pro":            "fireworks.accounts/fireworks/models/kimi-k3p1-pro.chat",
		"fireworks/accounts/fireworks/models/deepseek-v4p1-flash":      "fireworks.accounts/fireworks/models/deepseek-v4p1-flash.chat",
		"fireworks/accounts/fireworks/models/deepseek-v4p1-flash-1017": "fireworks.accounts/fireworks/models/deepseek-v4p1-flash-1017.chat",
		"fireworks/accounts/fireworks/models/ember-1":                  "fireworks.accounts/fireworks/models/ember-1.chat",
		"fireworks/accounts/fireworks/models/minimax-m3p1-flash":       "fireworks.accounts/fireworks/models/minimax-m3p1-flash.chat",
		"fireworks/accounts/fireworks/models/glm-5p3-flash":            "fireworks.accounts/fireworks/models/glm-5p3-flash.chat",
		"fireworks/accounts/fireworks/models/glm-5p3":                  "fireworks.accounts/fireworks/models/glm-5p3.chat",
		"perplexity/anthropic/claude-fable-5-1":                        "perplexity.anthropic/claude-fable-5-1.agent",
		"perplexity/anthropic/claude-opus-5-5":                         "perplexity.anthropic/claude-opus-5-5.agent",
		"perplexity/anthropic/claude-sonnet-5-5":                       "perplexity.anthropic/claude-sonnet-5-5.agent",
		"perplexity/anthropic/claude-haiku-5-5":                        "perplexity.anthropic/claude-haiku-5-5.agent",
		"perplexity/openai/gpt-6.1-sol":                                "perplexity.openai/gpt-6.1-sol.agent",
		"perplexity/openai/gpt-6-astra":                                "perplexity.openai/gpt-6-astra.agent",
		"perplexity/openai/gpt-6-sol":                                  "perplexity.openai/gpt-6-sol.agent",
		"perplexity/openai/gpt-6-luna":                                 "perplexity.openai/gpt-6-luna.agent",
		"perplexity/google/gemini-4-argon":                             "perplexity.google/gemini-4-argon.agent",
		"perplexity/google/gemini-3.8-flash":                           "perplexity.google/gemini-3.8-flash.agent",
		"perplexity/xai/grok-4.7":                                      "perplexity.xai/grok-4.7.agent",
		"perplexity/xai/grok-4.6":                                      "perplexity.xai/grok-4.6.agent",
		"perplexity/perplexity/glm-5.3":                                "perplexity.perplexity/glm-5.3.agent",
		"perplexity/perplexity/glm-5.3-flash":                          "perplexity.perplexity/glm-5.3-flash.agent",
		"perplexity/perplexity/deepseek-v4-pro-0813":                   "perplexity.perplexity/deepseek-v4-pro-0813.agent",
		"perplexity/perplexity/kimi-k3":                                "perplexity.perplexity/kimi-k3.agent",
		"perplexity/perplexity/nemotron-3.5-super-120b-a12b":           "perplexity.perplexity/nemotron-3.5-super-120b-a12b.agent",
		"groq/openai/gpt-oss-120b":                                     "groq.openai/gpt-oss-120b.chat",
		"groq/openai/gpt-oss-20b":                                      "groq.openai/gpt-oss-20b.chat",
		"groq/qwen/qwen3.8-27b":                                        "groq.qwen/qwen3.8-27b.chat",
		"groq/meta-models/muse-spark-open":                             "groq.meta-models/muse-spark-open.chat",
		"groq/minimaxai/minimax-m2.7":                                  "groq.minimaxai/minimax-m2.7.chat",
		"kimi/kimi-k3.1-pro":                                           "kimi.kimi-k3.1-pro.chat",
		"kimi/kimi-k3.1-pro-highspeed":                                 "kimi.kimi-k3.1-pro-highspeed.chat",
		"kimi/kimi-k3":                                                 "kimi.kimi-k3.chat",
		"xai/grok-4.7":                                                 "xai.grok-4.7.responses",
		"bedrock/amazon.nova-2-lite-v1:0":                              "bedrock.amazon.nova-2-lite-v1:0.converse",
		"bedrock/amazon.nova-pro-v1:0":                                 "bedrock.amazon.nova-pro-v1:0.converse",
		"bedrock/amazon.nova-lite-v1:0":                                "bedrock.amazon.nova-lite-v1:0.converse",
		"bedrock/amazon.nova-micro-v1:0":                               "bedrock.amazon.nova-micro-v1:0.converse",
		"bedrock/anthropic.claude-haiku-5-5":                           "bedrock.anthropic.claude-haiku-5-5.invoke",
		"bedrock/anthropic.claude-sonnet-5-5":                          "bedrock.anthropic.claude-sonnet-5-5.invoke",
		"bedrock/anthropic.claude-opus-5-5":                            "bedrock.anthropic.claude-opus-5-5.invoke",
		"bedrock/anthropic.claude-fable-5-1":                           "bedrock.anthropic.claude-fable-5-1.invoke",
		"bedrock/openai.gpt-6-astra":                                   "bedrock.openai.gpt-6-astra.responses",
		"bedrock/openai.gpt-6-luna":                                    "bedrock.openai.gpt-6-luna.responses",
		"bedrock/openai.gpt-6.1-sol":                                   "bedrock.openai.gpt-6.1-sol.responses",
		"bedrock/openai.gpt-6.1-terra":                                 "bedrock.openai.gpt-6.1-terra.responses",
		"azure/gpt-6-astra":                                            "azure.gpt-6-astra.responses",
		"azure/gpt-6.1-sol":                                            "azure.gpt-6.1-sol.responses",
		"azure/gpt-6.1-terra":                                          "azure.gpt-6.1-terra.responses",
		"azure/gpt-6-luna":                                             "azure.gpt-6-luna.responses",
		"stepfun/step-5-preview":                                       "stepfun.step-5-preview.chat",
		"stepfun/step-3.7-flash":                                       "stepfun.step-3.7-flash.chat",
		"stepfun/step-3.5-flash-2603":                                  "stepfun.step-3.5-flash-2603.chat",
		"mistral/mistral-large-4":                                      "mistral.mistral-large-4.chat",
		"mistral/mistral-large-4-0":                                    "mistral.mistral-large-4-0.chat",
		"mistral/mistral-small-2603":                                   "mistral.mistral-small-2603.chat",
		"dashscope/qwen3.8-omni-flash":                                 "dashscope.qwen38-omni-flash.chat",
		"minimax/MiniMax-M3.1-Flash":                                   "minimax.MiniMax-M3.1-Flash.messages",
		"minimax/MiniMax-M3":                                           "minimax.MiniMax-M3.messages",
		"glm/glm-5.3":                                                  "glm.glm-5.3.chat",
		"glm/glm-5.3-flash":                                            "glm.glm-5.3-flash.chat",
		"glm/glm-5.3-flashx":                                           "glm.glm-5.3-flashx.chat",
		"glm/glm-5.3-flashx-legal":                                     "glm.glm-5.3-flashx-legal.chat",
		"gemini/gemini-4-argon":                                        "gemini.argon.interactions",
		"openai/gpt-6.1-terra":                                         "openai.gpt-6.1-terra.responses",
		"anthropic/claude-haiku-5-5":                                   "anthropic.claude-haiku-5-5.messages",
		"dashscope/qwen3-vl-plus":                                      "dashscope.qwen3-vl-plus.ordered-text",
		"mimo/mimo-v2.6-flash":                                         "mimo.v26-flash.chat-tools",
		"mimo/mimo-v2.6-pro":                                           "mimo.v26-pro.chat-tools",
		"anthropic/claude-sonnet-4-6":                                  "anthropic.sonnet46.messages",
		"anthropic/claude-haiku-4-5":                                   "anthropic.haiku45.messages",
		"anthropic/claude-opus-5-5":                                    "anthropic.claude-opus-5-5.messages",
		"anthropic/claude-sonnet-5-5":                                  "anthropic.claude-sonnet-5-5.messages",
		"anthropic/claude-fable-5-1":                                   "anthropic.claude-fable-5-1.messages",
		"openai_chatgpt_plan/gpt-6.1-sol":                              "openai_chatgpt_plan.gpt-6.1-sol.responses",
		"openai_chatgpt_plan/gpt-6-astra":                              "openai_chatgpt_plan.gpt-6-astra.responses",
		"openai_chatgpt_plan/gpt-6-luna":                               "openai_chatgpt_plan.gpt-6-luna.responses",
		"openai/gpt-6-astra":                                           "openai.gpt-6-astra.responses",
		"openai/gpt-6.1-sol":                                           "openai.gpt-6.1-sol.responses",
		"openai/gpt-6-luna":                                            "openai.gpt-6-luna.responses",
		"deepseek/deepseek-flash":                                      "deepseek.flash.chat",
		"deepseek/deepseek-v4-flash":                                   "deepseek.v4-flash.chat",
		"deepseek/deepseek-v4-pro":                                     "deepseek.v4-pro.chat",
		"dashscope/qwen3.8-flash":                                      "dashscope.qwen38-flash.chat",
		"dashscope/qwen3.8-max-0902":                                   "dashscope.qwen38-max-0902.chat",
		"gemini/gemini-3.8-flash":                                      "gemini.38-flash.chat",
	}
	expectedLocalAdapters := map[string]struct {
		recipeID    string
		templateID  string
		unknownMode bool
	}{
		"llama.cpp.gemma4-e2b.text-behavior":             {recipeID: llamaGenericTextRecipeID, templateID: gemma4E2BTemplateIdentity},
		"llama.cpp.gemma4-26b.text-behavior":             {recipeID: llamaGenericTextRecipeID, templateID: gemma426BTemplateIdentity},
		"llama.cpp.qwen35-4b.text-behavior":              {recipeID: llamaGenericTextRecipeID, templateID: capabilitydriver.Qwen35Q4TemplateIdentity},
		"llama.cpp.qwen38-27b.text-behavior":             {recipeID: llamaGenericTextRecipeID, templateID: capabilitydriver.Qwen38Q4TemplateIdentity},
		"llama.cpp.lfm3-1.7b.text-behavior":              {recipeID: llamaGenericTextRecipeID, templateID: capabilitydriver.LFM3Q4TemplateIdentity},
		"llama.cpp.gguf.structured-output":               {recipeID: llamaGenericTextRecipeID, unknownMode: true},
		"llama.cpp.gemma4-12b-unified.text-behavior":     {recipeID: capabilitydriver.LlamaGemma412BRecipeID, templateID: capabilitydriver.Gemma412BTemplateIdentity},
		"llama.cpp.gemma4-12b-unified.structured-output": {recipeID: capabilitydriver.LlamaGemma412BRecipeID, unknownMode: true},
	}
	for _, registration := range registrations {
		if registration.CloudTarget != nil {
			key := registration.CloudTarget.Provider + "/" + registration.CloudTarget.ProviderModelID
			if !validTextBehaviorAdapterRegistration(registration) || expectedCloudTargets[key] != registration.AdapterID {
				t.Fatalf("unexpected Cloud target: %+v", registration)
			}
			delete(expectedCloudTargets, key)
			continue
		}
		if !validTextBehaviorAdapterRegistration(registration) || registration.LocalTarget == nil ||
			registration.DriverDialect != llamaTextDriverDialect || len(registration.LocalTarget.ModelContents) != 0 {
			t.Fatalf("invalid production Local adapter registration: %+v", registration)
		}
		expected, ok := expectedLocalAdapters[registration.AdapterID]
		if !ok || registration.LocalTarget.RecipeID != expected.recipeID {
			t.Fatalf("unexpected production Local adapter registration: %+v", registration)
		}
		if expected.unknownMode {
			if registration.LocalTarget.TemplateMatchMode != textBehaviorLocalTemplateMatchUnknownNonEmpty ||
				len(registration.LocalTarget.ExcludedTemplateCohorts) == 0 ||
				registration.ExecutionSemantics.RequiredTemplateIdentity != "" {
				t.Fatalf("invalid Tier 2 unknown-template registration: %+v", registration)
			}
		} else if registration.LocalTarget.TemplateMatchMode != textBehaviorLocalTemplateMatchExact ||
			registration.ExecutionSemantics.RequiredTemplateIdentity != expected.templateID ||
			len(registration.LocalTarget.RequiredArchitectures) == 0 {
			t.Fatalf("invalid Tier 1 template registration: %+v", registration)
		}
		delete(expectedLocalAdapters, registration.AdapterID)
	}
	if len(expectedLocalAdapters) != 0 {
		t.Fatalf("missing Local adapters: %v", expectedLocalAdapters)
	}
	if len(expectedCloudTargets) != 0 {
		t.Fatalf("missing Cloud targets: %v", expectedCloudTargets)
	}
	oldFacts := textBehaviorAdapterResolutionFacts{
		ImplementationID: "local.text.generate.llama-cpp", DriverID: "nimi.runtime.driver.llama-cpp",
		DriverDialect: "llama.cpp/text-generate/v1",
		LocalTarget: &textBehaviorLocalResolutionTarget{
			RecipeID: "llama.text-generate.gemma-4-e2b-it.v1", RecipeRevision: "1",
			ModelContents: []textBehaviorModelContent{{
				SlotID: "main.gguf", ContentID: "sha256:9378bc471710229ef165709b62e34bfb62231420ddaf6d729e727305b5b8672d",
				EntrySHA256: "9378bc471710229ef165709b62e34bfb62231420ddaf6d729e727305b5b8672d", // pragma: allowlist secret -- public model entry digest
			}},
			TemplateIdentity: gemma4E2BTemplateIdentity,
		},
	}
	if _, err := resolveTextBehaviorAdapterForFacts(registrations, oldFacts, runtimev1.ExecutionMode_EXECUTION_MODE_SYNC, testTextBehaviorToolSpec()); textBehaviorReason(err) != runtimev1.ReasonCode_AI_TEXT_BEHAVIOR_UNSUPPORTED {
		t.Fatalf("old Gemma v1 facts unexpectedly matched production adapter: %v", err)
	}
	identity := &runtimev1.CapabilityImplementationIdentity{
		ImplementationId: "cloud.text.openai", DriverId: "nimi.runtime.driver.openai", DriverDialect: "openai-chat/v1",
	}
	toolSpec := testTextBehaviorToolSpec()
	baseSpec := &runtimev1.TextGenerateScenarioSpec{}
	registration := testCloudToolAdapter(identity, "openai-tools", "model-a")

	base, err := resolveTextBehaviorAdapter(nil, identity, "openai", "model-a", runtimev1.ExecutionMode_EXECUTION_MODE_SYNC, baseSpec)
	if err != nil || base != nil {
		t.Fatalf("base text resolution = adapter=%+v err=%v", base, err)
	}
	if _, err := resolveTextBehaviorAdapter(nil, identity, "openai", "model-a", runtimev1.ExecutionMode_EXECUTION_MODE_SYNC, toolSpec); textBehaviorReason(err) != runtimev1.ReasonCode_AI_TEXT_BEHAVIOR_UNSUPPORTED {
		t.Fatalf("zero-match tool error = %v", err)
	}
	resolved, err := resolveTextBehaviorAdapter([]textBehaviorAdapterRegistration{registration}, identity, "openai", "model-a", runtimev1.ExecutionMode_EXECUTION_MODE_SYNC, toolSpec)
	if err != nil || resolved == nil || resolved.registration.AdapterID != registration.AdapterID {
		t.Fatalf("exact adapter resolution = adapter=%+v err=%v", resolved, err)
	}
	wrongModel := registration
	wrongTarget := *registration.CloudTarget
	wrongTarget.ProviderModelID = "model-b"
	wrongModel.CloudTarget = &wrongTarget
	if _, err := resolveTextBehaviorAdapter([]textBehaviorAdapterRegistration{wrongModel}, identity, "openai", "model-a", runtimev1.ExecutionMode_EXECUTION_MODE_SYNC, toolSpec); textBehaviorReason(err) != runtimev1.ReasonCode_AI_TEXT_BEHAVIOR_UNSUPPORTED {
		t.Fatalf("wrong-model adapter error = %v", err)
	}
	second := registration
	second.AdapterID = "openai-tools-second"
	if _, err := resolveTextBehaviorAdapter([]textBehaviorAdapterRegistration{registration, second}, identity, "openai", "model-a", runtimev1.ExecutionMode_EXECUTION_MODE_SYNC, toolSpec); textBehaviorReason(err) != runtimev1.ReasonCode_AI_TEXT_BEHAVIOR_AMBIGUOUS {
		t.Fatalf("ambiguous adapters error = %v", err)
	}
}

func TestChatGPTPlanPlainTextUsesExactDeclaredHooks(t *testing.T) {
	registrations := productionTextBehaviorAdapterRegistrations()
	identity := &runtimev1.CapabilityImplementationIdentity{ImplementationId: "openai_chatgpt_plan", DriverId: "nimillm", DriverDialect: "openai_chatgpt_plan"}
	plain := &runtimev1.TextGenerateScenarioSpec{Input: []*runtimev1.ChatMessage{{Role: "user", Content: "hello"}}}
	for _, model := range []string{"gpt-6.1-sol", "gpt-6-astra", "gpt-6-luna"} {
		for _, mode := range []runtimev1.ExecutionMode{runtimev1.ExecutionMode_EXECUTION_MODE_SYNC, runtimev1.ExecutionMode_EXECUTION_MODE_STREAM} {
			adapter, err := resolveTextBehaviorAdapter(registrations, identity, "openai_chatgpt_plan", model, mode, plain)
			if err != nil || adapter == nil || adapter.registration.CloudTarget.ProviderModelID != model {
				t.Fatalf("plain %s/%s did not capture exact hooks: %+v %v", model, mode, adapter, err)
			}
		}
	}
	if _, err := resolveTextBehaviorAdapter(registrations, identity, "openai_chatgpt_plan", "gpt-6-astra-preview", runtimev1.ExecutionMode_EXECUTION_MODE_SYNC, testTextBehaviorToolSpec()); textBehaviorReason(err) != runtimev1.ReasonCode_AI_TEXT_BEHAVIOR_UNSUPPORTED {
		t.Fatalf("unregistered model matched by name: %v", err)
	}
	duplicate := chatGPTPlanTextBehaviorRegistration("gpt-6-astra")
	duplicate.AdapterID = "conflicting-astra-adapter"
	registrations = append(registrations, duplicate)
	if _, err := resolveTextBehaviorAdapter(registrations, identity, "openai_chatgpt_plan", "gpt-6-astra", runtimev1.ExecutionMode_EXECUTION_MODE_SYNC, plain); textBehaviorReason(err) != runtimev1.ReasonCode_AI_TEXT_BEHAVIOR_AMBIGUOUS {
		t.Fatalf("ambiguous plain-text hooks accepted: %v", err)
	}
}

func TestTextBehaviorAdapterCombinationRequiresExactDeclaration(t *testing.T) {
	identity := &runtimev1.CapabilityImplementationIdentity{ImplementationId: "cloud.text.openai", DriverId: "nimi.runtime.driver.openai", DriverDialect: "openai-chat/v1"}
	registration := testCloudToolAdapter(identity, "openai-tools-json", "model-a")
	registration.Support.StructuredOutput = &textBehaviorStructuredOutputSupport{
		Kinds: []runtimev1.ResponseFormatKind{runtimev1.ResponseFormatKind_RESPONSE_FORMAT_KIND_JSON_OBJECT},
	}
	registration.Support.Combinations = append(registration.Support.Combinations, textBehaviorCombination{
		StructuredOutput: true, Modes: []runtimev1.ExecutionMode{runtimev1.ExecutionMode_EXECUTION_MODE_SYNC},
	})
	spec := testTextBehaviorToolSpec()
	spec.ResponseFormat = &runtimev1.ResponseFormat{Kind: runtimev1.ResponseFormatKind_RESPONSE_FORMAT_KIND_JSON_OBJECT}
	if _, err := resolveTextBehaviorAdapter([]textBehaviorAdapterRegistration{registration}, identity, "openai", "model-a", runtimev1.ExecutionMode_EXECUTION_MODE_SYNC, spec); textBehaviorReason(err) != runtimev1.ReasonCode_AI_TEXT_BEHAVIOR_UNSUPPORTED {
		t.Fatalf("undeclared combination error = %v", err)
	}
	registration.Support.Combinations = append(registration.Support.Combinations, textBehaviorCombination{
		ToolUse: true, StructuredOutput: true, Modes: []runtimev1.ExecutionMode{runtimev1.ExecutionMode_EXECUTION_MODE_SYNC},
	})
	if resolved, err := resolveTextBehaviorAdapter([]textBehaviorAdapterRegistration{registration}, identity, "openai", "model-a", runtimev1.ExecutionMode_EXECUTION_MODE_SYNC, spec); err != nil || resolved == nil {
		t.Fatalf("declared combination = adapter=%+v err=%v", resolved, err)
	}
}

func TestProductionGemma4TextBehaviorCohortDeclaresOnlyApprovedCombinations(t *testing.T) {
	registration := productionTextBehaviorAdapterRegistrations()[1]
	communitySHA := strings.Repeat("5", 64)
	facts := textBehaviorAdapterResolutionFacts{
		ImplementationID: registration.ImplementationID, DriverID: registration.DriverID,
		DriverDialect: registration.DriverDialect,
		LocalTarget: &textBehaviorLocalResolutionTarget{
			RecipeID: registration.LocalTarget.RecipeID, RecipeRevision: registration.LocalTarget.RecipeRevision,
			ModelContents:    []textBehaviorModelContent{{SlotID: capabilitydriver.MainGGUFRequirementID, ContentID: "sha256:" + communitySHA, EntrySHA256: communitySHA}},
			TemplateIdentity: registration.ExecutionSemantics.RequiredTemplateIdentity,
			Architecture:     "gemma4",
			TokenizerFacts:   capabilitydriver.LlamaTokenizerFactsForProtocol(capabilitydriver.LlamaTokenizerProtocolGemma4),
		},
	}
	tool := testTextBehaviorToolSpec()
	reasoning := &runtimev1.TextGenerateScenarioSpec{
		Input: []*runtimev1.ChatMessage{{Role: "user", Content: "reason"}},
		Reasoning: &runtimev1.ReasoningConfig{
			Activation:   runtimev1.ReasoningActivation_REASONING_ACTIVATION_REQUIRED,
			Intensity:    &runtimev1.ReasoningConfig_ExactBudgetTokens{ExactBudgetTokens: 32},
			Presentation: runtimev1.ReasoningPresentation_REASONING_PRESENTATION_HIDDEN,
		},
	}
	schema, err := structpb.NewStruct(map[string]any{"type": "object"})
	if err != nil {
		t.Fatal(err)
	}
	structured := &runtimev1.TextGenerateScenarioSpec{
		Input: []*runtimev1.ChatMessage{{Role: "user", Content: "json"}},
		ResponseFormat: &runtimev1.ResponseFormat{
			Kind:       runtimev1.ResponseFormatKind_RESPONSE_FORMAT_KIND_JSON_SCHEMA,
			JsonSchema: schema, Strict: true,
		},
	}
	for name, spec := range map[string]*runtimev1.TextGenerateScenarioSpec{
		"tool": tool, "reasoning": reasoning, "structured": structured,
	} {
		if resolved, err := resolveTextBehaviorAdapterForFacts(productionTextBehaviorAdapterRegistrations(), facts, runtimev1.ExecutionMode_EXECUTION_MODE_STREAM, spec); err != nil || resolved == nil {
			t.Fatalf("approved %s behavior = adapter=%+v err=%v", name, resolved, err)
		}
	}
	toolReasoning := proto.Clone(tool).(*runtimev1.TextGenerateScenarioSpec)
	toolReasoning.Reasoning = reasoning.GetReasoning()
	toolStructured := proto.Clone(tool).(*runtimev1.TextGenerateScenarioSpec)
	toolStructured.ResponseFormat = structured.GetResponseFormat()
	for name, spec := range map[string]*runtimev1.TextGenerateScenarioSpec{
		"tools+reasoning":  toolReasoning,
		"tools+structured": toolStructured,
	} {
		if _, err := resolveTextBehaviorAdapterForFacts(productionTextBehaviorAdapterRegistrations(), facts, runtimev1.ExecutionMode_EXECUTION_MODE_SYNC, spec); textBehaviorReason(err) != runtimev1.ReasonCode_AI_TEXT_BEHAVIOR_UNSUPPORTED {
			t.Fatalf("unsupported %s combination error = %v", name, err)
		}
	}
	effort := proto.Clone(reasoning).(*runtimev1.TextGenerateScenarioSpec)
	effort.Reasoning = &runtimev1.ReasoningConfig{
		Activation:   runtimev1.ReasoningActivation_REASONING_ACTIVATION_REQUIRED,
		Intensity:    &runtimev1.ReasoningConfig_Effort{Effort: runtimev1.ReasoningEffort_REASONING_EFFORT_HIGH},
		Presentation: runtimev1.ReasoningPresentation_REASONING_PRESENTATION_HIDDEN,
	}
	summary := proto.Clone(reasoning).(*runtimev1.TextGenerateScenarioSpec)
	summary.Reasoning = &runtimev1.ReasoningConfig{
		Activation:   runtimev1.ReasoningActivation_REASONING_ACTIVATION_REQUIRED,
		Intensity:    &runtimev1.ReasoningConfig_ExactBudgetTokens{ExactBudgetTokens: 32},
		Presentation: runtimev1.ReasoningPresentation_REASONING_PRESENTATION_SUMMARY,
	}
	for name, spec := range map[string]*runtimev1.TextGenerateScenarioSpec{"effort": effort, "summary": summary} {
		if _, err := resolveTextBehaviorAdapterForFacts(productionTextBehaviorAdapterRegistrations(), facts, runtimev1.ExecutionMode_EXECUTION_MODE_SYNC, spec); textBehaviorReason(err) != runtimev1.ReasonCode_AI_TEXT_BEHAVIOR_UNSUPPORTED {
			t.Fatalf("unsupported reasoning %s error = %v", name, err)
		}
	}
}

func TestTextBehaviorAdapterLocalResolutionUsesExactContentAndTemplateIdentity(t *testing.T) {
	facts := textBehaviorAdapterResolutionFacts{
		ImplementationID: "llama.text-generate", DriverID: "nimi.runtime.driver.llama", DriverDialect: "llama-server/v2",
		LocalTarget: &textBehaviorLocalResolutionTarget{
			RecipeID: "llama.text-generate.gemma4.v1", RecipeRevision: "1",
			ModelContents:    []textBehaviorModelContent{{SlotID: "main.gguf", ContentID: "sha256:main-a", EntrySHA256: "entry-a"}},
			TemplateIdentity: "gguf-template-sha256:template-a",
			RecipeCustody:    []textBehaviorRecipeCustody{{CustodyID: "custody:chat-template", ContentID: "sha256:custody-a"}},
			LoadOptions:      []textBehaviorLoadOption{{Key: "chat_template", CanonicalValue: "gemma4"}},
		},
	}
	registration := testLocalToolAdapter(facts, "gemma4-tools")
	resolved, err := resolveTextBehaviorAdapterForFacts([]textBehaviorAdapterRegistration{registration}, facts, runtimev1.ExecutionMode_EXECUTION_MODE_STREAM, testTextBehaviorToolSpec())
	if err != nil || resolved == nil || resolved.registration.AdapterID != "gemma4-tools" {
		t.Fatalf("exact local resolution = adapter=%+v err=%v", resolved, err)
	}

	wrongTemplate := facts
	wrongTemplateTarget := *facts.LocalTarget
	wrongTemplateTarget.TemplateIdentity = "gguf-template-sha256:template-b"
	wrongTemplate.LocalTarget = &wrongTemplateTarget
	if _, err := resolveTextBehaviorAdapterForFacts([]textBehaviorAdapterRegistration{registration}, wrongTemplate, runtimev1.ExecutionMode_EXECUTION_MODE_STREAM, testTextBehaviorToolSpec()); textBehaviorReason(err) != runtimev1.ReasonCode_AI_TEXT_BEHAVIOR_UNSUPPORTED {
		t.Fatalf("wrong-template local resolution = %v", err)
	}

	wrongContent := facts
	wrongContentTarget := *facts.LocalTarget
	wrongContentTarget.ModelContents = []textBehaviorModelContent{{SlotID: "main.gguf", ContentID: "sha256:main-b", EntrySHA256: "entry-b"}}
	wrongContent.LocalTarget = &wrongContentTarget
	if _, err := resolveTextBehaviorAdapterForFacts([]textBehaviorAdapterRegistration{registration}, wrongContent, runtimev1.ExecutionMode_EXECUTION_MODE_STREAM, testTextBehaviorToolSpec()); textBehaviorReason(err) != runtimev1.ReasonCode_AI_TEXT_BEHAVIOR_UNSUPPORTED {
		t.Fatalf("wrong-content local resolution = %v", err)
	}

	second := registration
	second.AdapterID = "gemma4-tools-second"
	if _, err := resolveTextBehaviorAdapterForFacts([]textBehaviorAdapterRegistration{registration, second}, facts, runtimev1.ExecutionMode_EXECUTION_MODE_STREAM, testTextBehaviorToolSpec()); textBehaviorReason(err) != runtimev1.ReasonCode_AI_TEXT_BEHAVIOR_AMBIGUOUS {
		t.Fatalf("ambiguous local resolution = %v", err)
	}
}

func TestTextBehaviorAdapterInvalidRegistrationFailsClosed(t *testing.T) {
	identity := &runtimev1.CapabilityImplementationIdentity{ImplementationId: "cloud.text.openai", DriverId: "nimi.runtime.driver.openai", DriverDialect: "openai-chat/v1"}
	registration := testCloudToolAdapter(identity, "openai-tools", "model-a")
	registration.StreamAssembler = nil
	if validTextBehaviorAdapterRegistration(registration) {
		t.Fatal("registration without stream assembler accepted")
	}
	if _, err := resolveTextBehaviorAdapter([]textBehaviorAdapterRegistration{registration}, identity, "openai", "model-a", runtimev1.ExecutionMode_EXECUTION_MODE_SYNC, testTextBehaviorToolSpec()); textBehaviorReason(err) != runtimev1.ReasonCode_AI_TEXT_BEHAVIOR_UNSUPPORTED {
		t.Fatalf("invalid registration resolution = %v", err)
	}

	registration = testCloudToolAdapter(identity, "openai-tools", "model-a")
	registration.LocalTarget = &textBehaviorLocalTarget{RecipeID: "recipe", RecipeRevision: "1", ModelContents: []textBehaviorModelContent{{SlotID: "main.gguf", ContentID: "sha256:a", EntrySHA256: "entry-a"}}}
	if validTextBehaviorAdapterRegistration(registration) {
		t.Fatal("registration with both Cloud and Local targets accepted")
	}
}

func TestTextBehaviorAdapterRejectsMalformedNamedToolChoiceBeforeResolution(t *testing.T) {
	identity := &runtimev1.CapabilityImplementationIdentity{ImplementationId: "cloud.text.openai", DriverId: "nimi.runtime.driver.openai", DriverDialect: "openai-chat/v1"}
	spec := testTextBehaviorToolSpec()
	spec.ToolChoice = runtimev1.ToolChoiceMode_TOOL_CHOICE_MODE_TOOL
	spec.ToolChoiceName = "missing"
	_, err := resolveTextBehaviorAdapter([]textBehaviorAdapterRegistration{testCloudToolAdapter(identity, "openai-tools", "model-a")}, identity, "openai", "model-a", runtimev1.ExecutionMode_EXECUTION_MODE_SYNC, spec)
	if textBehaviorReason(err) != runtimev1.ReasonCode_AI_INPUT_INVALID {
		t.Fatalf("malformed named tool choice = %v", err)
	}
}

func TestTextBehaviorAdapterToolResultRoundTripRequiresDeclaration(t *testing.T) {
	identity := &runtimev1.CapabilityImplementationIdentity{ImplementationId: "cloud.text.openai", DriverId: "nimi.runtime.driver.openai", DriverDialect: "openai-chat/v1"}
	registration := testCloudToolAdapter(identity, "openai-tools", "model-a")
	spec := testTextBehaviorToolSpec()
	spec.Input = []*runtimev1.ChatMessage{{Role: "assistant", TurnItems: []*runtimev1.TextTurnItem{
		{Item: &runtimev1.TextTurnItem_Output{Output: &runtimev1.TextOutputItem{Item: &runtimev1.TextOutputItem_ToolCall{ToolCall: &runtimev1.ToolCall{Id: "call-1", Name: "lookup", ArgumentsJson: "{}"}}}}},
		{Item: &runtimev1.TextTurnItem_ToolResult{ToolResult: &runtimev1.ToolResult{ToolCallId: "call-1", ToolName: "lookup"}}},
	}}}
	if _, err := resolveTextBehaviorAdapter([]textBehaviorAdapterRegistration{registration}, identity, "openai", "model-a", runtimev1.ExecutionMode_EXECUTION_MODE_SYNC, spec); textBehaviorReason(err) != runtimev1.ReasonCode_AI_TEXT_BEHAVIOR_UNSUPPORTED {
		t.Fatalf("undeclared ToolResult round trip = %v", err)
	}
	registration.Support.ToolUse.ToolResultRoundTrip = true
	if resolved, err := resolveTextBehaviorAdapter([]textBehaviorAdapterRegistration{registration}, identity, "openai", "model-a", runtimev1.ExecutionMode_EXECUTION_MODE_SYNC, spec); err != nil || resolved == nil {
		t.Fatalf("declared ToolResult round trip = adapter=%+v err=%v", resolved, err)
	}
}

func TestTextBehaviorAdapterRejectsMismatchedToolTranscriptBeforeDispatch(t *testing.T) {
	identity := &runtimev1.CapabilityImplementationIdentity{ImplementationId: "cloud.text.openai", DriverId: "nimi.runtime.driver.openai", DriverDialect: "openai-chat/v1"}
	registration := testCloudToolAdapter(identity, "openai-tools", "model-a")
	registration.Support.ToolUse.ToolResultRoundTrip = true
	for _, test := range []struct {
		name       string
		call       *runtimev1.ToolCall
		toolResult *runtimev1.ToolResult
	}{
		{name: "unknown result id", call: &runtimev1.ToolCall{Id: "call-1", Name: "lookup", ArgumentsJson: "{}"}, toolResult: &runtimev1.ToolResult{ToolCallId: "call-2", ToolName: "lookup"}},
		{name: "mismatched result name", call: &runtimev1.ToolCall{Id: "call-1", Name: "lookup", ArgumentsJson: "{}"}, toolResult: &runtimev1.ToolResult{ToolCallId: "call-1", ToolName: "weather"}},
		{name: "unresolved undeclared call", call: &runtimev1.ToolCall{Id: "call-1", Name: "weather", ArgumentsJson: "{}"}},
		{name: "malformed call arguments", call: &runtimev1.ToolCall{Id: "call-1", Name: "lookup", ArgumentsJson: "not-json"}, toolResult: &runtimev1.ToolResult{ToolCallId: "call-1", ToolName: "lookup"}},
	} {
		t.Run(test.name, func(t *testing.T) {
			spec := testTextBehaviorToolSpec()
			items := []*runtimev1.TextTurnItem{
				{Item: &runtimev1.TextTurnItem_Output{Output: &runtimev1.TextOutputItem{Item: &runtimev1.TextOutputItem_ToolCall{ToolCall: test.call}}}},
			}
			if test.toolResult != nil {
				items = append(items, &runtimev1.TextTurnItem{Item: &runtimev1.TextTurnItem_ToolResult{ToolResult: test.toolResult}})
			}
			spec.Input = []*runtimev1.ChatMessage{{Role: "assistant", TurnItems: items}}
			_, err := resolveTextBehaviorAdapter([]textBehaviorAdapterRegistration{registration}, identity, "openai", "model-a", runtimev1.ExecutionMode_EXECUTION_MODE_SYNC, spec)
			if textBehaviorReason(err) != runtimev1.ReasonCode_AI_TOOL_CALL_INVALID {
				t.Fatalf("mismatched transcript error = %v", err)
			}
		})
	}
}

func TestTextBehaviorAdapterRejectsMalformedReasoningContinuityBeforeResolution(t *testing.T) {
	identity := &runtimev1.CapabilityImplementationIdentity{ImplementationId: "cloud.text.openai", DriverId: "nimi.runtime.driver.openai", DriverDialect: "openai-chat/v1"}
	spec := &runtimev1.TextGenerateScenarioSpec{Input: []*runtimev1.ChatMessage{{Role: "assistant", TurnItems: []*runtimev1.TextTurnItem{{
		Item: &runtimev1.TextTurnItem_Output{Output: &runtimev1.TextOutputItem{Item: &runtimev1.TextOutputItem_ReasoningContinuity{
			ReasoningContinuity: &runtimev1.ReasoningContinuityCarrier{Kind: "native", Version: 1},
		}}},
	}}}}}
	_, err := resolveTextBehaviorAdapter(nil, identity, "openai", "model-a", runtimev1.ExecutionMode_EXECUTION_MODE_SYNC, spec)
	if textBehaviorReason(err) != runtimev1.ReasonCode_AI_REASONING_CONTINUITY_INVALID {
		t.Fatalf("malformed reasoning continuity error = %v", err)
	}

	spec.Input[0].TurnItems[0].GetOutput().GetReasoningContinuity().Payload = make([]byte, textbehavior.MaxReasoningContinuityPayloadBytes+1)
	_, err = resolveTextBehaviorAdapter(nil, identity, "openai", "model-a", runtimev1.ExecutionMode_EXECUTION_MODE_SYNC, spec)
	if textBehaviorReason(err) != runtimev1.ReasonCode_AI_REASONING_CONTINUITY_INVALID {
		t.Fatalf("oversized reasoning continuity error = %v", err)
	}

	spec.Input[0].TurnItems[0].GetOutput().GetReasoningContinuity().Payload = []byte("opaque")
	_, err = resolveTextBehaviorAdapter(nil, identity, "openai", "model-a", runtimev1.ExecutionMode_EXECUTION_MODE_SYNC, spec)
	if textBehaviorReason(err) != runtimev1.ReasonCode_AI_TEXT_BEHAVIOR_UNSUPPORTED {
		t.Fatalf("valid but unsupported reasoning continuity error = %v", err)
	}
}

func TestTextBehaviorAdapterRejectsConflictingOrderedTranscriptBeforeSerializer(t *testing.T) {
	identity := &runtimev1.CapabilityImplementationIdentity{ImplementationId: "cloud.text.openai", DriverId: "nimi.runtime.driver.openai", DriverDialect: "openai-chat/v1"}
	registration := testCloudToolAdapter(identity, "openai-tools", "model-a")
	registration.Support.ToolUse.ToolResultRoundTrip = true
	validCall := func() *runtimev1.TextTurnItem {
		return &runtimev1.TextTurnItem{Item: &runtimev1.TextTurnItem_Output{Output: &runtimev1.TextOutputItem{Item: &runtimev1.TextOutputItem_ToolCall{
			ToolCall: &runtimev1.ToolCall{Id: "call-1", Name: "lookup", ArgumentsJson: "{}"},
		}}}}
	}
	for _, message := range []*runtimev1.ChatMessage{
		{Role: "assistant", Content: "legacy", TurnItems: []*runtimev1.TextTurnItem{validCall()}},
		{Role: "user", TurnItems: []*runtimev1.TextTurnItem{validCall()}},
		{Role: "assistant", TurnItems: []*runtimev1.TextTurnItem{{Item: &runtimev1.TextTurnItem_Output{Output: &runtimev1.TextOutputItem{Item: &runtimev1.TextOutputItem_ReasoningSummary{
			ReasoningSummary: &runtimev1.ReasoningSummary{},
		}}}}}},
	} {
		spec := testTextBehaviorToolSpec()
		spec.Input = []*runtimev1.ChatMessage{message}
		_, err := resolveTextBehaviorAdapter([]textBehaviorAdapterRegistration{registration}, identity, "openai", "model-a", runtimev1.ExecutionMode_EXECUTION_MODE_SYNC, spec)
		if textBehaviorReason(err) != runtimev1.ReasonCode_AI_INPUT_INVALID {
			t.Fatalf("conflicting ordered transcript error = %v", err)
		}
	}
}

func TestTextBehaviorOrderedAssemblerKeepsToolFragmentsPrivateUntilComplete(t *testing.T) {
	schema := map[string]any{"type": "object"}
	schemaStruct, err := runtimev1Struct(schema)
	if err != nil {
		t.Fatal(err)
	}
	tool := &runtimev1.ToolSpec{Kind: runtimev1.ToolSpecKind_TOOL_SPEC_KIND_FUNCTION, Name: "lookup", InputSchema: schemaStruct}
	assembler := textbehavior.NewOrderedStreamAssembler([]*runtimev1.ToolSpec{tool}, func(_ *runtimev1.ToolSpec, arguments string) error {
		var value map[string]any
		if err := json.Unmarshal([]byte(arguments), &value); err != nil || value["city"] != "Paris" {
			return errors.New("city is required")
		}
		return nil
	})
	if _, err := assembler.AppendFragment(textbehavior.PrivateFragment{ItemIndex: 0, Kind: textbehavior.OrderedItemReasoningSummary, Text: "checking", Complete: true}); err != nil {
		t.Fatal(err)
	}
	deltas, err := assembler.AppendFragment(textbehavior.PrivateFragment{ItemIndex: 1, Kind: textbehavior.OrderedItemToolCall, ToolCall: &textbehavior.ToolCallFragment{IDPart: "call-", NamePart: "look", ArgumentsJSONPart: `{"city":`}})
	if err != nil || len(deltas) != 1 || deltas[0].ToolCall != nil || deltas[0].ItemCompleted {
		t.Fatalf("private fragment leaked = deltas=%+v err=%v", deltas, err)
	}
	deltas, err = assembler.AppendFragment(textbehavior.PrivateFragment{ItemIndex: 1, Kind: textbehavior.OrderedItemToolCall, ToolCall: &textbehavior.ToolCallFragment{IDPart: "1", NamePart: "up", ArgumentsJSONPart: `"Paris"}`}, Complete: true})
	if err != nil || len(deltas) != 1 || deltas[0].ToolCall.GetId() != "call-1" || deltas[0].ToolCall.GetName() != "lookup" || !deltas[0].ItemCompleted {
		t.Fatalf("completed tool delta = deltas=%+v err=%v", deltas, err)
	}
	if _, err := assembler.AppendFragment(textbehavior.PrivateFragment{ItemIndex: 2, Kind: textbehavior.OrderedItemText, Text: "done", Complete: true}); err != nil {
		t.Fatal(err)
	}
	items, err := assembler.FinishItems()
	if err != nil || len(items) != 3 || items[0].Kind != textbehavior.OrderedItemReasoningSummary || items[1].ToolCall.GetId() != "call-1" || items[2].Text != "done" {
		t.Fatalf("ordered items = %+v err=%v", items, err)
	}
}

func TestTextBehaviorOrderedAssemblerSupportsInterleavedParallelFragmentsAndRejectsIncomplete(t *testing.T) {
	tools := []*runtimev1.ToolSpec{
		{Kind: runtimev1.ToolSpecKind_TOOL_SPEC_KIND_FUNCTION, Name: "first"},
		{Kind: runtimev1.ToolSpecKind_TOOL_SPEC_KIND_FUNCTION, Name: "second"},
	}
	assembler := textbehavior.NewOrderedStreamAssembler(tools, nil)
	_, _ = assembler.AppendFragment(textbehavior.PrivateFragment{ItemIndex: 0, Kind: textbehavior.OrderedItemToolCall, ToolCall: &textbehavior.ToolCallFragment{IDPart: "call-1", NamePart: "first", ArgumentsJSONPart: "{"}})
	_, _ = assembler.AppendFragment(textbehavior.PrivateFragment{ItemIndex: 1, Kind: textbehavior.OrderedItemToolCall, ToolCall: &textbehavior.ToolCallFragment{IDPart: "call-2", NamePart: "second", ArgumentsJSONPart: "{}"}, Complete: true})
	_, err := assembler.AppendFragment(textbehavior.PrivateFragment{ItemIndex: 0, Kind: textbehavior.OrderedItemToolCall, ToolCall: &textbehavior.ToolCallFragment{ArgumentsJSONPart: "}"}, Complete: true})
	if err != nil {
		t.Fatalf("interleaved parallel completion = %v", err)
	}
	items, err := assembler.FinishItems()
	if err != nil || len(items) != 2 || items[0].ToolCall.GetId() != "call-1" || items[1].ToolCall.GetId() != "call-2" {
		t.Fatalf("parallel item order = %+v err=%v", items, err)
	}

	incomplete := textbehavior.NewOrderedStreamAssembler(tools, nil)
	_, _ = incomplete.AppendFragment(textbehavior.PrivateFragment{ItemIndex: 0, Kind: textbehavior.OrderedItemToolCall, ToolCall: &textbehavior.ToolCallFragment{IDPart: "call-1", NamePart: "first", ArgumentsJSONPart: "{"}})
	if _, err := incomplete.FinishItems(); textBehaviorReason(err) != runtimev1.ReasonCode_AI_TOOL_CALL_INVALID {
		t.Fatalf("incomplete tool fragment error = %v", err)
	}

	malformed := textbehavior.NewOrderedStreamAssembler(tools, nil)
	_, err = malformed.AppendFragment(textbehavior.PrivateFragment{ItemIndex: 0, Kind: textbehavior.OrderedItemToolCall, ToolCall: &textbehavior.ToolCallFragment{IDPart: "call-1", NamePart: "first", ArgumentsJSONPart: "not-json"}, Complete: true})
	if textBehaviorReason(err) != runtimev1.ReasonCode_AI_TOOL_CALL_INVALID {
		t.Fatalf("malformed tool fragment error = %v", err)
	}
}

func TestTextBehaviorOrderedAssemblerRejectsSummaryOnlySuccess(t *testing.T) {
	assembler := textbehavior.NewOrderedStreamAssembler(nil, nil)
	_, err := assembler.AppendFragment(textbehavior.PrivateFragment{
		ItemIndex: 0, Kind: textbehavior.OrderedItemReasoningSummary, Text: "summary", Complete: true,
	})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := assembler.FinishItems(); textBehaviorReason(err) != runtimev1.ReasonCode_AI_TEXT_OUTPUT_INCOMPLETE {
		t.Fatalf("summary-only output = %v", err)
	}
}

type testTextBehaviorRawAssembler struct{}

func (*testTextBehaviorRawAssembler) Append([]byte) ([]textbehavior.OrderedDelta, error) {
	return nil, nil
}

func (*testTextBehaviorRawAssembler) Finish() (textbehavior.NormalizedResult, error) {
	return textbehavior.NormalizedResult{}, nil
}

func testTextBehaviorToolSpec() *runtimev1.TextGenerateScenarioSpec {
	return &runtimev1.TextGenerateScenarioSpec{Tools: []*runtimev1.ToolSpec{{
		Kind: runtimev1.ToolSpecKind_TOOL_SPEC_KIND_FUNCTION, Name: "lookup",
	}}}
}

func testCloudToolAdapter(identity *runtimev1.CapabilityImplementationIdentity, adapterID, modelID string) textBehaviorAdapterRegistration {
	registration := testTextBehaviorToolAdapterBase(identity, adapterID)
	registration.CloudTarget = &textBehaviorCloudTarget{Provider: "openai", ProviderModelID: modelID}
	return registration
}

func testLocalToolAdapter(facts textBehaviorAdapterResolutionFacts, adapterID string) textBehaviorAdapterRegistration {
	registration := testTextBehaviorToolAdapterBase(&runtimev1.CapabilityImplementationIdentity{
		ImplementationId: facts.ImplementationID, DriverId: facts.DriverID, DriverDialect: facts.DriverDialect,
	}, adapterID)
	registration.CloudTarget = nil
	registration.LocalTarget = &textBehaviorLocalTarget{
		RecipeID: facts.LocalTarget.RecipeID, RecipeRevision: facts.LocalTarget.RecipeRevision,
		ModelContents: append([]textBehaviorModelContent(nil), facts.LocalTarget.ModelContents...),
	}
	registration.ExecutionSemantics = textBehaviorExecutionSemantics{
		RequiredTemplateIdentity: facts.LocalTarget.TemplateIdentity,
		RequiredRecipeCustody:    append([]textBehaviorRecipeCustody(nil), facts.LocalTarget.RecipeCustody...),
		RequiredLoadOptions:      append([]textBehaviorLoadOption(nil), facts.LocalTarget.LoadOptions...),
		ProcessIdentityImpact:    textBehaviorProcessIdentityAdapterAndTemplate,
	}
	return registration
}

func testTextBehaviorToolAdapterBase(identity *runtimev1.CapabilityImplementationIdentity, adapterID string) textBehaviorAdapterRegistration {
	return textBehaviorAdapterRegistration{
		AdapterID: adapterID, Version: "1", ImplementationID: identity.GetImplementationId(),
		DriverID: identity.GetDriverId(), DriverDialect: identity.GetDriverDialect(),
		Support: textBehaviorSupport{
			ToolUse: &textBehaviorToolUseSupport{
				SpecKinds:        []runtimev1.ToolSpecKind{runtimev1.ToolSpecKind_TOOL_SPEC_KIND_FUNCTION},
				ChoiceModes:      []runtimev1.ToolChoiceMode{runtimev1.ToolChoiceMode_TOOL_CHOICE_MODE_AUTO},
				SingleCall:       true,
				ToolOnlyResponse: true,
			},
			Combinations: []textBehaviorCombination{{
				ToolUse: true,
				Modes:   []runtimev1.ExecutionMode{runtimev1.ExecutionMode_EXECUTION_MODE_SYNC, runtimev1.ExecutionMode_EXECUTION_MODE_STREAM},
			}},
		},
		ExecutionSemantics:  textBehaviorExecutionSemantics{ProcessIdentityImpact: textBehaviorProcessIdentityUnaffected},
		RequestSerializerID: "test/request/v1",
		RequestSerializer: func(*runtimev1.TextGenerateScenarioSpec, bool) (textBehaviorSerializedRequest, error) {
			return textBehaviorSerializedRequest{ContentType: "application/json", Payload: []byte("{}")}, nil
		},
		NonStreamParserID: "test/nonstream/v1",
		NonStreamParser: func([]byte, *runtimev1.TextGenerateScenarioSpec) (textbehavior.NormalizedResult, error) {
			return textbehavior.NormalizedResult{}, nil
		},
		StreamAssemblerID: "test/stream/v1",
		StreamAssembler: func(*runtimev1.TextGenerateScenarioSpec) (textBehaviorStreamFragmentAssembler, error) {
			return &testTextBehaviorRawAssembler{}, nil
		},
	}
}

func runtimev1Struct(value map[string]any) (*structpb.Struct, error) {
	return structpb.NewStruct(value)
}

func textBehaviorReason(err error) runtimev1.ReasonCode {
	reason, _ := grpcerr.ExtractReasonCode(err)
	return reason
}

func TestSingleSystemConversationPreservesExactPlainRegistrationAndExternalOrder(t *testing.T) {
	for _, target := range []struct {
		provider, model string
		ordered         bool
	}{{"deepseek", "deepseek-v4-flash", true}, {"dashscope", "qwen3-vl-plus", true}, {"dashscope", "qwen3.8-flash", false}} {
		identity := &runtimev1.CapabilityImplementationIdentity{ImplementationId: target.provider, DriverId: "nimillm", DriverDialect: target.provider}
		plain := &runtimev1.TextGenerateScenarioSpec{Input: []*runtimev1.ChatMessage{{Role: "system", Content: "scoped instructions"}, {Role: "user", Content: "current input"}}}
		adapter, err := resolveTextBehaviorAdapter(productionTextBehaviorAdapterRegistrations(), identity, target.provider, target.model, runtimev1.ExecutionMode_EXECUTION_MODE_STREAM, plain)
		if err != nil || (adapter != nil) != (target.provider == "deepseek") {
			t.Fatalf("%s plain path=%v err=%v", target.model, adapter, err)
		}
		external := proto.Clone(plain).(*runtimev1.TextGenerateScenarioSpec)
		external.Input = append(external.Input, &runtimev1.ChatMessage{Role: "system", Content: "App-owned positioned instruction"})
		adapter, err = resolveTextBehaviorAdapter(productionTextBehaviorAdapterRegistrations(), identity, target.provider, target.model, runtimev1.ExecutionMode_EXECUTION_MODE_STREAM, external)
		if target.ordered && (adapter == nil || err != nil) {
			t.Fatalf("ordered adapter changed for %s", target.model)
		}
		if !target.ordered && textBehaviorReason(err) != runtimev1.ReasonCode_AI_TEXT_BEHAVIOR_UNSUPPORTED {
			t.Fatalf("unsupported external order was silently rewritten: %v", err)
		}
		if external.Input[2].Role != "system" {
			t.Fatal("external message role changed")
		}
	}
}

func TestLlamaV3ThreeTierTextBehaviorResolution(t *testing.T) {
	registrations := productionTextBehaviorAdapterRegistrations()
	communitySHA := strings.Repeat("9", 64)
	makeFacts := func(recipeID, templateID, arch string, tokenizer capabilitydriver.LlamaTokenizerFacts) textBehaviorAdapterResolutionFacts {
		return textBehaviorAdapterResolutionFacts{
			ImplementationID: capabilitydriver.LlamaImplementationID,
			DriverID:         capabilitydriver.LlamaDriverID,
			DriverDialect:    capabilitydriver.LlamaDriverDialect,
			LocalTarget: &textBehaviorLocalResolutionTarget{
				RecipeID:         recipeID,
				RecipeRevision:   "1",
				ModelContents:    []textBehaviorModelContent{{SlotID: capabilitydriver.MainGGUFRequirementID, ContentID: "sha256:" + communitySHA, EntrySHA256: communitySHA}},
				TemplateIdentity: templateID,
				Architecture:     arch,
				TokenizerFacts:   tokenizer,
			},
		}
	}
	schema, err := structpb.NewStruct(map[string]any{"type": "object", "properties": map[string]any{"answer": map[string]any{"type": "integer"}}, "required": []any{"answer"}})
	if err != nil {
		t.Fatal(err)
	}
	plain := &runtimev1.TextGenerateScenarioSpec{Input: []*runtimev1.ChatMessage{{Role: "user", Content: "2+3"}}}
	structured := &runtimev1.TextGenerateScenarioSpec{
		Input: []*runtimev1.ChatMessage{{Role: "user", Content: "2+3"}},
		ResponseFormat: &runtimev1.ResponseFormat{
			Kind:       runtimev1.ResponseFormatKind_RESPONSE_FORMAT_KIND_JSON_SCHEMA,
			JsonSchema: schema,
			Strict:     true,
		},
	}
	tool := testTextBehaviorToolSpec()
	reasoningEnabled := &runtimev1.TextGenerateScenarioSpec{
		Input: []*runtimev1.ChatMessage{{Role: "user", Content: "2+3"}},
		Reasoning: &runtimev1.ReasoningConfig{
			Activation:   runtimev1.ReasoningActivation_REASONING_ACTIVATION_REQUIRED,
			Intensity:    &runtimev1.ReasoningConfig_ExactBudgetTokens{ExactBudgetTokens: 32},
			Presentation: runtimev1.ReasoningPresentation_REASONING_PRESENTATION_HIDDEN,
		},
	}
	plainDisabledReasoning := &runtimev1.TextGenerateScenarioSpec{
		Input: []*runtimev1.ChatMessage{{Role: "user", Content: "2+3"}},
		Reasoning: &runtimev1.ReasoningConfig{
			Activation:   runtimev1.ReasoningActivation_REASONING_ACTIVATION_DISABLED,
			Presentation: runtimev1.ReasoningPresentation_REASONING_PRESENTATION_HIDDEN,
		},
	}
	structuredDisabledReasoning := proto.Clone(structured).(*runtimev1.TextGenerateScenarioSpec)
	structuredDisabledReasoning.Reasoning = proto.Clone(plainDisabledReasoning.Reasoning).(*runtimev1.ReasoningConfig)

	// Tier 1: known effective template identity + verified architecture + tokenizer facts matches uniquely across arbitrary community weights (no AMBIGUOUS).
	for _, tc := range []struct {
		recipeID   string
		templateID string
		arch       string
		protocol   string
		wantID     string
	}{
		{capabilitydriver.LlamaGenericGGUFRecipeID, capabilitydriver.Gemma4E2BTemplateIdentity, "gemma4", capabilitydriver.LlamaTokenizerProtocolGemma4, "llama.cpp.gemma4-e2b.text-behavior"},
		{capabilitydriver.LlamaGenericGGUFRecipeID, capabilitydriver.Gemma426BTemplateIdentity, "gemma4", capabilitydriver.LlamaTokenizerProtocolGemma4, "llama.cpp.gemma4-26b.text-behavior"},
		{capabilitydriver.LlamaGenericGGUFRecipeID, capabilitydriver.Qwen35Q4TemplateIdentity, "qwen35", capabilitydriver.LlamaTokenizerProtocolQwen3Coder, "llama.cpp.qwen35-4b.text-behavior"},
		{capabilitydriver.LlamaGenericGGUFRecipeID, capabilitydriver.Qwen38Q4TemplateIdentity, "qwen35", capabilitydriver.LlamaTokenizerProtocolQwen3Coder, "llama.cpp.qwen38-27b.text-behavior"},
		{capabilitydriver.LlamaGenericGGUFRecipeID, capabilitydriver.LFM3Q4TemplateIdentity, "lfm3", capabilitydriver.LlamaTokenizerProtocolLFM3, "llama.cpp.lfm3-1.7b.text-behavior"},
		{capabilitydriver.LlamaGemma412BRecipeID, capabilitydriver.Gemma412BTemplateIdentity, "gemma4", capabilitydriver.LlamaTokenizerProtocolGemma4, "llama.cpp.gemma4-12b-unified.text-behavior"},
	} {
		tok := capabilitydriver.LlamaTokenizerFactsForProtocol(tc.protocol)
		resolved, err := resolveTextBehaviorAdapterForFacts(registrations, makeFacts(tc.recipeID, tc.templateID, tc.arch, tok), runtimev1.ExecutionMode_EXECUTION_MODE_SYNC, structured)
		if err != nil || resolved == nil || resolved.registration.AdapterID != tc.wantID {
			t.Fatalf("Tier 1 %s structured = adapter=%+v err=%v", tc.wantID, resolved, err)
		}
		disabledAdapter, err := resolveTextBehaviorAdapterForFacts(registrations, makeFacts(tc.recipeID, tc.templateID, tc.arch, tok), runtimev1.ExecutionMode_EXECUTION_MODE_SYNC, plainDisabledReasoning)
		if err != nil || disabledAdapter == nil || disabledAdapter.registration.AdapterID != tc.wantID {
			t.Fatalf("Tier 1 %s explicit DISABLED = adapter=%+v err=%v", tc.wantID, disabledAdapter, err)
		}
		disabledWire, err := disabledAdapter.registration.RequestSerializer(plainDisabledReasoning, false)
		if err != nil {
			t.Fatalf("Tier 1 %s explicit DISABLED serialize: %v", tc.wantID, err)
		}
		var disabledBody map[string]any
		if err := json.Unmarshal(disabledWire.Payload, &disabledBody); err != nil {
			t.Fatalf("Tier 1 %s explicit DISABLED json: %v", tc.wantID, err)
		}
		kwargs, _ := disabledBody["chat_template_kwargs"].(map[string]any)
		if enabled, ok := kwargs["enable_thinking"].(bool); !ok || enabled {
			t.Fatalf("Tier 1 %s explicit DISABLED did not emit enable_thinking=false: %v", tc.wantID, disabledBody)
		}
		// Same template + same architecture but missing tokenizer evidence degrades cleanly to Tier 2 (never Tier 1 or AMBIGUOUS).
		wantTier2 := "llama.cpp.gguf.structured-output"
		if tc.recipeID == capabilitydriver.LlamaGemma412BRecipeID {
			wantTier2 = "llama.cpp.gemma4-12b-unified.structured-output"
		}
		missingTokFacts := makeFacts(tc.recipeID, tc.templateID, tc.arch, capabilitydriver.LlamaTokenizerFacts{})
		if degraded, err := resolveTextBehaviorAdapterForFacts(registrations, missingTokFacts, runtimev1.ExecutionMode_EXECUTION_MODE_SYNC, structured); err != nil || degraded == nil || degraded.registration.AdapterID != wantTier2 {
			t.Fatalf("missing-tokenizer %s structured = adapter=%+v err=%v, want Tier 2 %s", tc.wantID, degraded, err, wantTier2)
		}
		for name, spec := range map[string]*runtimev1.TextGenerateScenarioSpec{
			"tool": tool, "reasoning-enabled": reasoningEnabled,
		} {
			if _, err := resolveTextBehaviorAdapterForFacts(registrations, missingTokFacts, runtimev1.ExecutionMode_EXECUTION_MODE_SYNC, spec); textBehaviorReason(err) != runtimev1.ReasonCode_AI_TEXT_BEHAVIOR_UNSUPPORTED {
				t.Fatalf("missing-tokenizer %s %s = %v, want AI_TEXT_BEHAVIOR_UNSUPPORTED", tc.wantID, name, err)
			}
		}
		if resolvedDisabled, err := resolveTextBehaviorAdapterForFacts(registrations, missingTokFacts, runtimev1.ExecutionMode_EXECUTION_MODE_SYNC, plainDisabledReasoning); err != nil || resolvedDisabled == nil || resolvedDisabled.registration.AdapterID != wantTier2 {
			t.Fatalf("missing-tokenizer %s explicit DISABLED = adapter=%+v err=%v, want Tier 2 %s", tc.wantID, resolvedDisabled, err, wantTier2)
		}
	}
	// Known Gemma 4 template copied onto a different architecture uses the generic template adapter (never Tier 1 or AMBIGUOUS),
	// and detected special tokens enable tool use without requiring a hardcoded SHA-256 whitelist.
	wrongArchFacts := makeFacts(capabilitydriver.LlamaGenericGGUFRecipeID, capabilitydriver.Gemma4E2BTemplateIdentity, "llama", capabilitydriver.LlamaTokenizerFactsForProtocol(capabilitydriver.LlamaTokenizerProtocolGemma4))
	if resolved, err := resolveTextBehaviorAdapterForFacts(registrations, wrongArchFacts, runtimev1.ExecutionMode_EXECUTION_MODE_SYNC, structured); err != nil || resolved == nil || resolved.registration.AdapterID != "llama.cpp.gguf.structured-output" {
		t.Fatalf("wrong-arch known template structured = adapter=%+v err=%v, want Tier 2", resolved, err)
	}
	if resolved, err := resolveTextBehaviorAdapterForFacts(registrations, wrongArchFacts, runtimev1.ExecutionMode_EXECUTION_MODE_SYNC, tool); err != nil || resolved == nil || resolved.registration.AdapterID != "llama.cpp.gguf.structured-output" {
		t.Fatalf("wrong-arch tool-capable template tool = adapter=%+v err=%v, want Tier 2", resolved, err)
	}

	// Tier 2: unknown non-empty template (including a known default template altered by an extra tool_use sub-key digest).
	unknownTemplateID := "sha256:" + strings.Repeat("d", 64)
	for _, tc := range []struct {
		recipeID string
		wantID   string
	}{
		{capabilitydriver.LlamaGenericGGUFRecipeID, "llama.cpp.gguf.structured-output"},
		{capabilitydriver.LlamaGemma412BRecipeID, "llama.cpp.gemma4-12b-unified.structured-output"},
	} {
		facts := makeFacts(tc.recipeID, unknownTemplateID, "gemma4", capabilitydriver.LlamaTokenizerFacts{})
		if adapter, err := resolveTextBehaviorAdapterForFacts(registrations, facts, runtimev1.ExecutionMode_EXECUTION_MODE_SYNC, plain); err != nil || adapter != nil {
			t.Fatalf("Tier 2 %s plain text = adapter=%+v err=%v, want base path (nil, nil)", tc.recipeID, adapter, err)
		}
		for _, mode := range []runtimev1.ExecutionMode{runtimev1.ExecutionMode_EXECUTION_MODE_SYNC, runtimev1.ExecutionMode_EXECUTION_MODE_STREAM, runtimev1.ExecutionMode_EXECUTION_MODE_ASYNC_JOB} {
			resolved, err := resolveTextBehaviorAdapterForFacts(registrations, facts, mode, structured)
			if err != nil || resolved == nil || resolved.registration.AdapterID != tc.wantID {
				t.Fatalf("Tier 2 %s structured mode=%v = adapter=%+v err=%v", tc.recipeID, mode, resolved, err)
			}
			wire, err := resolved.registration.RequestSerializer(structured, mode == runtimev1.ExecutionMode_EXECUTION_MODE_STREAM)
			if err != nil {
				t.Fatalf("Tier 2 serializer: %v", err)
			}
			var body map[string]any
			if err := json.Unmarshal(wire.Payload, &body); err != nil {
				t.Fatalf("Tier 2 json: %v", err)
			}
			if _, hasKwargs := body["chat_template_kwargs"]; hasKwargs {
				t.Fatalf("Tier 2 structured output must not emit chat_template_kwargs: %v", body)
			}
		}
		// Plain template without detected tool/reasoning markers still rejects tool and enabled reasoning,
		// while NEVER rejecting explicit REASONING_ACTIVATION_DISABLED.
		for name, rejected := range map[string]*runtimev1.TextGenerateScenarioSpec{
			"tool":               tool,
			"reasoning-required": reasoningEnabled,
		} {
			if _, err := resolveTextBehaviorAdapterForFacts(registrations, facts, runtimev1.ExecutionMode_EXECUTION_MODE_SYNC, rejected); textBehaviorReason(err) != runtimev1.ReasonCode_AI_TEXT_BEHAVIOR_UNSUPPORTED {
				t.Fatalf("Tier 2 %s %s = %v, want AI_TEXT_BEHAVIOR_UNSUPPORTED", tc.recipeID, name, err)
			}
		}
		for name, disabledSpec := range map[string]*runtimev1.TextGenerateScenarioSpec{
			"plain-disabled":      plainDisabledReasoning,
			"structured-disabled": structuredDisabledReasoning,
		} {
			resolved, err := resolveTextBehaviorAdapterForFacts(registrations, facts, runtimev1.ExecutionMode_EXECUTION_MODE_SYNC, disabledSpec)
			if err != nil || resolved == nil || resolved.registration.AdapterID != tc.wantID {
				t.Fatalf("Tier 2 %s %s = adapter=%+v err=%v, want %s", tc.recipeID, name, resolved, err, tc.wantID)
			}
		}
		// Community GGUF with template-detected Tool Use & Reasoning resolves cleanly without hardcoded SHA-256 lock!
		capableFacts := makeFacts(tc.recipeID, unknownTemplateID, "llama", capabilitydriver.LlamaTokenizerFacts{
			TemplateToolUse:   true,
			TemplateReasoning: true,
		})
		toolAndReasoning := &runtimev1.TextGenerateScenarioSpec{
			Input:     []*runtimev1.ChatMessage{{Role: "user", Content: "check weather"}},
			Tools:     tool.GetTools(),
			Reasoning: reasoningEnabled.GetReasoning(),
		}
		reasoningAndStructured := &runtimev1.TextGenerateScenarioSpec{
			Input:          []*runtimev1.ChatMessage{{Role: "user", Content: "return json"}},
			ResponseFormat: structured.GetResponseFormat(),
			Reasoning:      reasoningEnabled.GetReasoning(),
		}
		toolAndStructured := &runtimev1.TextGenerateScenarioSpec{
			Input:          []*runtimev1.ChatMessage{{Role: "user", Content: "check weather as json"}},
			Tools:          tool.GetTools(),
			ResponseFormat: structured.GetResponseFormat(),
		}
		toolReasoningAndStructured := &runtimev1.TextGenerateScenarioSpec{
			Input:          []*runtimev1.ChatMessage{{Role: "user", Content: "check weather as json"}},
			Tools:          tool.GetTools(),
			ResponseFormat: structured.GetResponseFormat(),
			Reasoning:      reasoningEnabled.GetReasoning(),
		}
		for name, capableSpec := range map[string]*runtimev1.TextGenerateScenarioSpec{
			"tool":                 tool,
			"reasoning-required":   reasoningEnabled,
			"tool+reasoning":       toolAndReasoning,
			"reasoning+structured": reasoningAndStructured,
		} {
			resolved, err := resolveTextBehaviorAdapterForFacts(registrations, capableFacts, runtimev1.ExecutionMode_EXECUTION_MODE_SYNC, capableSpec)
			if err != nil || resolved == nil || resolved.registration.AdapterID != tc.wantID {
				t.Fatalf("Tier 2 capable %s %s = adapter=%+v err=%v, want %s", tc.recipeID, name, resolved, err, tc.wantID)
			}
		}
		for name, unsupportedCombo := range map[string]*runtimev1.TextGenerateScenarioSpec{
			"tool+structured":           toolAndStructured,
			"tool+reasoning+structured": toolReasoningAndStructured,
		} {
			if _, err := resolveTextBehaviorAdapterForFacts(registrations, capableFacts, runtimev1.ExecutionMode_EXECUTION_MODE_SYNC, unsupportedCombo); textBehaviorReason(err) != runtimev1.ReasonCode_AI_TEXT_BEHAVIOR_UNSUPPORTED {
				t.Fatalf("Tier 2 capable %s %s = %v, want AI_TEXT_BEHAVIOR_UNSUPPORTED", tc.recipeID, name, err)
			}
		}
	}

	// Tier 3: empty template falls back to base text (and allows explicit DISABLED reasoning);
	// StructuredOutput, ToolUse, and enabled Reasoning still fail closed.
	tier3Facts := makeFacts(capabilitydriver.LlamaGenericGGUFRecipeID, "", "gemma4", capabilitydriver.LlamaTokenizerFacts{})
	if adapter, err := resolveTextBehaviorAdapterForFacts(registrations, tier3Facts, runtimev1.ExecutionMode_EXECUTION_MODE_SYNC, plain); err != nil || adapter != nil {
		t.Fatalf("Tier 3 plain text = adapter=%+v err=%v, want base path (nil, nil)", adapter, err)
	}
	if adapter, err := resolveTextBehaviorAdapterForFacts(registrations, tier3Facts, runtimev1.ExecutionMode_EXECUTION_MODE_SYNC, plainDisabledReasoning); err != nil || adapter != nil {
		t.Fatalf("Tier 3 explicit DISABLED = adapter=%+v err=%v, want base path (nil, nil)", adapter, err)
	}
	for name, rejected := range map[string]*runtimev1.TextGenerateScenarioSpec{
		"structured":          structured,
		"tool":                tool,
		"reasoning-required":  reasoningEnabled,
		"structured-disabled": structuredDisabledReasoning,
	} {
		if _, err := resolveTextBehaviorAdapterForFacts(registrations, tier3Facts, runtimev1.ExecutionMode_EXECUTION_MODE_SYNC, rejected); textBehaviorReason(err) != runtimev1.ReasonCode_AI_TEXT_BEHAVIOR_UNSUPPORTED {
			t.Fatalf("Tier 3 %s = %v, want AI_TEXT_BEHAVIOR_UNSUPPORTED", name, err)
		}
	}
}
