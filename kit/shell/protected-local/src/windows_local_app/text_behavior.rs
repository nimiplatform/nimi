use std::collections::BTreeMap;

use prost_types::{value::Kind, ListValue, Struct, Value as ProtoValue};
use serde::Deserialize;
use serde_json::{json, Value};

use crate::generated::{
    chat_content_part, text_output_item, text_turn_item, ChatContentArtifactRef,
    ChatContentImageUrl, ChatContentPart, ChatContentPartType, LocalAppTextCandidateMessage,
    LocalAppTextGenerateOutput, ReasoningContinuityCarrier, ResponseFormat, ResponseFormatKind,
    StreamLocalAppTextTurnRequest, TextOutputItem, TextOutputText, TextTurnItem, ToolCall,
    ToolChoiceMode, ToolResult, ToolSpec, ToolSpecKind,
    reasoning_config, ReasoningConfig, ReasoningActivation, ReasoningEffort,
    ReasoningPresentation, ReasoningSummary,
};
use crate::{LocalAppOperationError, LocalAppTextTurnRequest};

use super::{invalid_payload, untrusted};

const MAX_REQUEST_BYTES: usize = 1024 * 1024;
const MAX_OUTPUT_BYTES: usize = 256 * 1024;
const MAX_CONTINUITY_BYTES: usize = 64 * 1024;

#[derive(Deserialize)]
#[serde(tag = "type", deny_unknown_fields)]
enum InputPart {
    #[serde(rename = "text")]
    Text { text: String },
    #[serde(rename = "image-url")]
    ImageUrl { url: String },
    #[serde(rename = "artifact-ref")]
    ArtifactRef {
        #[serde(rename = "artifactId")]
        artifact_id: String,
        #[serde(rename = "mediaType")]
        media_type: String,
        #[serde(rename = "displayName", default)]
        display_name: String,
    },
}

fn parse_input_part(value: Value) -> Result<ChatContentPart, LocalAppOperationError> {
    let part: InputPart = serde_json::from_value(value).map_err(|_| invalid_payload())?;
    let (kind, content) = match part {
        InputPart::Text { text } => {
            if text.is_empty() {
                return Err(invalid_payload());
            }
            (
                ChatContentPartType::Text,
                chat_content_part::Content::Text(text),
            )
        }
        InputPart::ImageUrl { url } => {
            let parsed = url::Url::parse(&url).map_err(|_| invalid_payload())?;
            if url.trim() != url
                || !matches!(parsed.scheme(), "http" | "https")
                || parsed.host_str().is_none()
                || !parsed.username().is_empty()
                || parsed.password().is_some()
            {
                return Err(invalid_payload());
            }
            (
                ChatContentPartType::ImageUrl,
                chat_content_part::Content::ImageUrl(ChatContentImageUrl {
                    url,
                    detail: String::new(),
                }),
            )
        }
        InputPart::ArtifactRef {
            artifact_id,
            media_type,
            display_name,
        } => {
            identifier(&artifact_id)?;
            if !matches!(
                media_type.as_str(),
                "image/png"
                    | "image/jpeg"
                    | "image/webp"
                    | "image/gif"
                    | "audio/wav"
                    | "audio/mpeg"
                    | "video/mp4"
                    | "application/pdf"
            ) {
                return Err(invalid_payload());
            }
            (
                ChatContentPartType::ArtifactRef,
                chat_content_part::Content::ArtifactRef(ChatContentArtifactRef {
                    artifact_id,
                    local_artifact_id: String::new(),
                    mime_type: media_type,
                    display_name,
                }),
            )
        }
    };
    Ok(ChatContentPart {
        r#type: kind as i32,
        content: Some(content),
    })
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ContinuityCarrier {
    kind: String,
    version: u32,
    payload: Vec<u8>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct FunctionTool {
    #[serde(rename = "type")]
    kind: Option<String>,
    name: String,
    #[serde(default)]
    description: String,
    input_schema: Value,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct FunctionCall {
    id: String,
    name: String,
    arguments: Value,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct FunctionResult {
    tool_call_id: String,
    tool_name: String,
    result: Value,
    #[serde(default)]
    is_error: bool,
}

#[derive(Deserialize)]
#[serde(tag = "type", rename_all = "kebab-case", deny_unknown_fields)]
enum OutputItem {
    ReasoningSummary {
        text: String,
    },
    ReasoningContinuity {
        carrier: ContinuityCarrier,
    },
    Text {
        text: String,
    },
    ToolCall {
        #[serde(rename = "toolCall")]
        tool_call: FunctionCall,
    },
}

#[derive(Deserialize)]
#[serde(tag = "type", rename_all = "kebab-case", deny_unknown_fields)]
enum TurnItem {
    Output {
        output: OutputItem,
    },
    ToolResult {
        #[serde(rename = "toolResult")]
        tool_result: FunctionResult,
    },
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct NamedChoice {
    #[serde(rename = "type")]
    kind: String,
    name: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct StructuredFormat {
    #[serde(rename = "type")]
    kind: String,
    schema: Option<Value>,
    #[serde(default)]
    name: String,
    #[serde(default)]
    description: String,
    #[serde(default)]
    strict: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct ReasoningInput {
    activation: Option<String>,
    presentation: Option<String>,
    effort: Option<String>,
    exact_budget_tokens: Option<u32>,
}

// @nimi-authority: rule.nimi.runtime.ai-provider.r088
fn parse_reasoning(value: Value) -> Result<Option<ReasoningConfig>, LocalAppOperationError> {
    let input: ReasoningInput = serde_json::from_value(value).map_err(|_| invalid_payload())?;
    let presentation = match input.presentation.as_deref().unwrap_or("hidden") {
        "hidden" => ReasoningPresentation::Hidden,
        "summary" => ReasoningPresentation::Summary,
        _ => return Err(invalid_payload()),
    };
    let activation = match input.activation.as_deref() {
        None if presentation == ReasoningPresentation::Hidden && input.effort.is_none() && input.exact_budget_tokens.is_none() => return Ok(None),
        Some("disabled") if presentation == ReasoningPresentation::Hidden && input.effort.is_none() && input.exact_budget_tokens.is_none() => ReasoningActivation::Disabled,
        Some("adaptive") => ReasoningActivation::Adaptive,
        Some("required") => ReasoningActivation::Required,
        _ => return Err(invalid_payload()),
    };
    let intensity = if activation == ReasoningActivation::Disabled {
        None
    } else {
        Some(match (input.effort.as_deref(), input.exact_budget_tokens) {
            (Some(effort), None) => reasoning_config::Intensity::Effort(match effort {
                "model-default" => ReasoningEffort::ModelDefault,
                "minimal" => ReasoningEffort::Minimal,
                "low" => ReasoningEffort::Low,
                "medium" => ReasoningEffort::Medium,
                "high" => ReasoningEffort::High,
                "xhigh" => ReasoningEffort::Xhigh,
                "maximum" => ReasoningEffort::Maximum,
                _ => return Err(invalid_payload()),
            } as i32),
            (None, Some(budget)) if budget > 0 => reasoning_config::Intensity::ExactBudgetTokens(budget),
            _ => return Err(invalid_payload()),
        })
    };
    Ok(Some(ReasoningConfig { activation: activation as i32, presentation: presentation as i32, intensity }))
}

// @nimi-authority: rule.nimi.runtime.ai-provider.local-app-text-behaviors
pub(super) fn request(
    input: LocalAppTextTurnRequest,
) -> Result<StreamLocalAppTextTurnRequest, LocalAppOperationError> {
    if serde_json::to_vec(&input)
        .map_err(|_| invalid_payload())?
        .len()
        > MAX_REQUEST_BYTES
        || input.messages.is_empty()
        || input.messages.len() > 128
        || input.tools.len() > 64
        || input
            .temperature
            .is_some_and(|v| !v.is_finite() || !(0.0..=2.0).contains(&v))
        || input
            .top_p
            .is_some_and(|v| !v.is_finite() || !(0.0..=1.0).contains(&v))
        || input.max_tokens.is_some_and(|v| v < 0)
        || input.top_k.is_some_and(|v| v < 0)
        || input
            .presence_penalty
            .is_some_and(|v| !v.is_finite() || !(-2.0..=2.0).contains(&v))
        || input
            .frequency_penalty
            .is_some_and(|v| !v.is_finite() || !(-2.0..=2.0).contains(&v))
        || input.stop.iter().any(|v| v.trim().is_empty())
    {
        return Err(invalid_payload());
    }
    let messages = input
        .messages
        .into_iter()
        .map(|message| {
            if !message.parts.is_empty()
                && (message.role != "user"
                    || !message.text.is_empty()
                    || !message.turn_items.is_empty())
            {
                return Err(invalid_payload());
            }
            match message.role.as_str() {
                "system" if message.turn_items.is_empty() => {}
                "user" if message.turn_items.is_empty() => {}
                "assistant" => {}
                _ => return Err(invalid_payload()),
            }
            if (message.turn_items.is_empty()
                && message.parts.is_empty()
                && message.text.trim().is_empty())
                || (!message.turn_items.is_empty() && !message.text.is_empty())
            {
                return Err(invalid_payload());
            }
            let parts = message
                .parts
                .into_iter()
                .map(parse_input_part)
                .collect::<Result<Vec<_>, _>>()?;
            if !parts.is_empty()
                && !parts.iter().any(|part| match &part.content {
                    Some(chat_content_part::Content::Text(text)) => !text.trim().is_empty(),
                    Some(_) => true,
                    None => false,
                })
            {
                return Err(invalid_payload());
            }
            Ok(LocalAppTextCandidateMessage {
                role: message.role,
                text: message.text,
                turn_items: message
                    .turn_items
                    .into_iter()
                    .map(parse_turn_item)
                    .collect::<Result<_, _>>()?,
                parts,
            })
        })
        .collect::<Result<Vec<_>, _>>()?;
    let has_context = messages.iter().any(|message| {
        !message.text.trim().is_empty()
            || !message.parts.is_empty()
            || message
                .turn_items
                .iter()
                .any(|item| match item.item.as_ref() {
                    Some(text_turn_item::Item::ToolResult(_)) => true,
                    Some(text_turn_item::Item::Output(output)) => match output.item.as_ref() {
                        Some(text_output_item::Item::Text(text)) => !text.text.trim().is_empty(),
                        Some(text_output_item::Item::ToolCall(_)) => true,
                        _ => false,
                    },
                    _ => false,
                })
    });
    if !has_context {
        return Err(invalid_payload());
    }
    let tools = input
        .tools
        .into_iter()
        .map(|value| {
            let tool: FunctionTool =
                serde_json::from_value(value).map_err(|_| invalid_payload())?;
            identifier(&tool.name)?;
            if tool.kind.as_deref().is_some_and(|kind| kind != "function") {
                return Err(invalid_payload());
            }
            Ok(ToolSpec {
                name: tool.name,
                description: tool.description,
                input_schema: Some(proto_struct(tool.input_schema)?),
                kind: ToolSpecKind::Function as i32,
                provider_tool_id: String::new(),
                provider_args: None,
                provider_metadata: None,
            })
        })
        .collect::<Result<Vec<_>, _>>()?;
    let (tool_choice, tool_choice_name) = match input.tool_choice {
        None => (ToolChoiceMode::Unspecified, String::new()),
        Some(Value::String(value)) => (
            match value.as_str() {
                "auto" => ToolChoiceMode::Auto,
                "none" => ToolChoiceMode::None,
                "required" => ToolChoiceMode::Required,
                _ => return Err(invalid_payload()),
            },
            String::new(),
        ),
        Some(value) => {
            let choice: NamedChoice =
                serde_json::from_value(value).map_err(|_| invalid_payload())?;
            if choice.kind != "tool" {
                return Err(invalid_payload());
            }
            identifier(&choice.name)?;
            (ToolChoiceMode::Tool, choice.name)
        }
    };
    let response_format = input
        .response_format
        .map(|value| {
            let format: StructuredFormat =
                serde_json::from_value(value).map_err(|_| invalid_payload())?;
            let kind = match format.kind.as_str() {
                "text" => ResponseFormatKind::Text,
                "json-object" => ResponseFormatKind::JsonObject,
                "json-schema" => ResponseFormatKind::JsonSchema,
                _ => return Err(invalid_payload()),
            };
            if (kind == ResponseFormatKind::JsonSchema && format.schema.is_none())
                || (kind != ResponseFormatKind::JsonSchema
                    && (format.schema.is_some() || format.strict))
            {
                return Err(invalid_payload());
            }
            Ok(ResponseFormat {
                kind: kind as i32,
                json_schema: format.schema.map(proto_struct).transpose()?,
                schema_name: format.name,
                schema_description: format.description,
                strict: format.strict,
            })
        })
        .transpose()?;
    #[derive(serde::Deserialize)]
    #[serde(rename_all="camelCase", deny_unknown_fields)]
    struct Selection { config_ref:String, #[serde(default)] expected_revision:String,
        #[serde(default)] expected_local_loadout_ref:String, #[serde(default)] expected_local_loadout_revision:String }
    let configuration=input.configuration.map(|v| {
        let q: Selection=serde_json::from_value(v).map_err(|_|invalid_payload())?;
        Ok::<_,LocalAppOperationError>(crate::generated::AppTextConfigSelection{config_ref:q.config_ref, expected_revision:q.expected_revision,
            expected_local_loadout_ref:q.expected_local_loadout_ref,expected_local_loadout_revision:q.expected_local_loadout_revision})
    }).transpose()?;
    Ok(StreamLocalAppTextTurnRequest {
        configuration,
        reasoning: input.reasoning.map(parse_reasoning).transpose()?.flatten(),
        messages,
        tools,
        tool_choice: tool_choice as i32,
        tool_choice_name,
        response_format,
        temperature: input.temperature,
        top_p: input.top_p,
        max_tokens: input.max_tokens,
        top_k: input.top_k,
        presence_penalty: input.presence_penalty,
        frequency_penalty: input.frequency_penalty,
        stop: input.stop,
        seed: input.seed,
    })
}

fn parse_turn_item(value: Value) -> Result<TextTurnItem, LocalAppOperationError> {
    let item: TurnItem = serde_json::from_value(value).map_err(|_| invalid_payload())?;
    let item = match item {
        TurnItem::Output { output } => text_turn_item::Item::Output(TextOutputItem {
            item: Some(match output {
                OutputItem::ReasoningSummary { text } => {
                    if text.is_empty() { return Err(invalid_payload()); }
                    text_output_item::Item::ReasoningSummary(ReasoningSummary { text })
                }
                OutputItem::ReasoningContinuity { carrier } => {
                    identifier(&carrier.kind)?;
                    if carrier.version == 0
                        || carrier.payload.is_empty()
                        || carrier.payload.len() > MAX_CONTINUITY_BYTES
                    {
                        return Err(invalid_payload());
                    }
                    text_output_item::Item::ReasoningContinuity(ReasoningContinuityCarrier {
                        kind: carrier.kind,
                        version: carrier.version,
                        payload: carrier.payload,
                    })
                }
                OutputItem::Text { text } => {
                    if text.is_empty() {
                        return Err(invalid_payload());
                    }
                    text_output_item::Item::Text(TextOutputText { text })
                }
                OutputItem::ToolCall { tool_call } => {
                    identifier(&tool_call.id)?;
                    identifier(&tool_call.name)?;
                    if !tool_call.arguments.is_object() {
                        return Err(invalid_payload());
                    }
                    text_output_item::Item::ToolCall(ToolCall {
                        id: tool_call.id,
                        name: tool_call.name,
                        arguments_json: serde_json::to_string(&tool_call.arguments)
                            .map_err(|_| invalid_payload())?,
                        dynamic: false,
                        provider_metadata: None,
                    })
                }
            }),
        }),
        TurnItem::ToolResult { tool_result } => {
            identifier(&tool_result.tool_call_id)?;
            identifier(&tool_result.tool_name)?;
            text_turn_item::Item::ToolResult(ToolResult {
                tool_call_id: tool_result.tool_call_id,
                tool_name: tool_result.tool_name,
                result: Some(proto_value(tool_result.result)?),
                is_error: tool_result.is_error,
                preliminary: false,
                dynamic: false,
                provider_metadata: None,
            })
        }
    };
    Ok(TextTurnItem { item: Some(item) })
}

fn identifier(value: &str) -> Result<(), LocalAppOperationError> {
    if value.is_empty()
        || value.len() > 128
        || value.trim() != value
        || value.chars().any(char::is_control)
    {
        return Err(invalid_payload());
    }
    Ok(())
}

fn proto_struct(value: Value) -> Result<Struct, LocalAppOperationError> {
    let Value::Object(object) = value else {
        return Err(invalid_payload());
    };
    let fields = object
        .into_iter()
        .map(|(key, value)| Ok((key, proto_value(value)?)))
        .collect::<Result<BTreeMap<_, _>, _>>()?;
    Ok(Struct { fields })
}

fn proto_value(value: Value) -> Result<ProtoValue, LocalAppOperationError> {
    let kind = match value {
        Value::Null => Kind::NullValue(0),
        Value::Bool(value) => Kind::BoolValue(value),
        Value::Number(value) => Kind::NumberValue(
            value
                .as_f64()
                .filter(|v| v.is_finite())
                .ok_or_else(invalid_payload)?,
        ),
        Value::String(value) => Kind::StringValue(value),
        Value::Array(values) => Kind::ListValue(ListValue {
            values: values
                .into_iter()
                .map(proto_value)
                .collect::<Result<_, _>>()?,
        }),
        value @ Value::Object(_) => Kind::StructValue(proto_struct(value)?),
    };
    Ok(ProtoValue { kind: Some(kind) })
}

pub(super) fn project_tool_call(call: ToolCall) -> Result<Value, LocalAppOperationError> {
    identifier(&call.id).map_err(|_| untrusted())?;
    identifier(&call.name).map_err(|_| untrusted())?;
    if call.dynamic || call.provider_metadata.is_some() {
        return Err(untrusted());
    }
    let arguments: Value = serde_json::from_str(&call.arguments_json).map_err(|_| untrusted())?;
    if !arguments.is_object() {
        return Err(untrusted());
    }
    Ok(json!({"id": call.id, "name": call.name, "arguments": arguments}))
}

pub(super) fn project_continuity(
    carrier: ReasoningContinuityCarrier,
) -> Result<Value, LocalAppOperationError> {
    identifier(&carrier.kind).map_err(|_| untrusted())?;
    if carrier.version == 0
        || carrier.payload.is_empty()
        || carrier.payload.len() > MAX_CONTINUITY_BYTES
    {
        return Err(untrusted());
    }
    Ok(json!({"kind": carrier.kind, "version": carrier.version, "payload": carrier.payload}))
}

pub(super) fn finish_reason(reason: i32) -> Result<&'static str, LocalAppOperationError> {
    match reason {
        1 => Ok("stop"),
        2 => Ok("length"),
        3 => Ok("tool-calls"),
        4 => Ok("content-filter"),
        _ => Err(untrusted()),
    }
}

pub(super) fn project_output(
    output: LocalAppTextGenerateOutput,
) -> Result<Value, LocalAppOperationError> {
    let finish = finish_reason(output.finish_reason)?;
    let mut has_call = false;
    let mut has_text = false;
    let mut content_bytes = 0;
    let items = output
        .items
        .into_iter()
        .map(|item| match item.item {
            Some(text_output_item::Item::Text(value)) if !value.text.is_empty() => {
                has_text = true;
                content_bytes += value.text.len();
                Ok(json!({"type": "text", "text": value.text}))
            }
            Some(text_output_item::Item::ReasoningSummary(value)) if !value.text.is_empty() => {
                content_bytes += value.text.len();
                Ok(json!({"type": "reasoning-summary", "text": value.text}))
            }
            Some(text_output_item::Item::ToolCall(call)) => {
                has_call = true;
                content_bytes += prost::Message::encoded_len(&call);
                Ok(json!({"type": "tool-call", "toolCall": project_tool_call(call)?}))
            }
            Some(text_output_item::Item::ReasoningContinuity(carrier)) => {
                content_bytes += prost::Message::encoded_len(&carrier);
                Ok(json!({"type": "reasoning-continuity", "carrier": project_continuity(carrier)?}))
            }
            _ => Err(untrusted()),
        })
        .collect::<Result<Vec<_>, _>>()?;
    if !has_text && !has_call
        || (finish == "tool-calls" && !has_call)
        || content_bytes > MAX_OUTPUT_BYTES
    {
        return Err(untrusted());
    }
    let mut result = json!({"type": "text-generate", "items": items, "finishReason": finish});
    if let Some(usage) = output.usage {
        result["usage"] = project_token_usage(usage)?;
    }
    Ok(result)
}

pub(super) fn project_token_usage(usage: crate::generated::UsageStats) -> Result<Value, LocalAppOperationError> {
    let total = usage.input_tokens.checked_add(usage.output_tokens)
        .filter(|value| *value <= 9_007_199_254_740_991).ok_or_else(untrusted)?;
    if usage.input_tokens < 0 || usage.output_tokens < 0 { return Err(untrusted()); }
    Ok(json!({"promptTokens": usage.input_tokens, "completionTokens": usage.output_tokens, "totalTokens": total}))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reasoning_default_and_explicit_controls_do_not_collapse_at_native_input() {
        assert!(parse_reasoning(json!({})).unwrap().is_none());
        let native_default = parse_reasoning(json!({"activation":"adaptive","effort":"model-default"})).unwrap().unwrap();
        assert_eq!(native_default.activation, ReasoningActivation::Adaptive as i32);
        assert_eq!(native_default.intensity, Some(reasoning_config::Intensity::Effort(ReasoningEffort::ModelDefault as i32)));
        let explicit = parse_reasoning(json!({"activation":"required","effort":"xhigh","presentation":"summary"})).unwrap().unwrap();
        assert_eq!(explicit.activation, ReasoningActivation::Required as i32);
        assert_eq!(explicit.presentation, ReasoningPresentation::Summary as i32);
        assert_eq!(explicit.intensity, Some(reasoning_config::Intensity::Effort(ReasoningEffort::Xhigh as i32)));
        assert_eq!(parse_reasoning(json!({"activation":"disabled"})).unwrap().unwrap().activation, ReasoningActivation::Disabled as i32);
        for invalid in [json!({"effort":"low"}),json!({"activation":"disabled","presentation":"summary"}),json!({"activation":"required","effort":"low","exactBudgetTokens":1}),json!({"activation":"other","effort":"low"}),json!({"activation":"required","effort":"maximum","provider":"openai"})] {
            assert!(parse_reasoning(invalid).is_err());
        }
    }

    #[test]
    fn app_initiation_keeps_primary_context_without_a_user_turn() {
        for messages in [
            json!([{"role":"system","text":"Character and scene rules"}]),
            json!([{"role":"assistant","text":"  我在邮局等你。\n"}]),
            json!([{"role":"system","text":"Character rules"},{"role":"assistant","text":"Opening scene"}]),
        ] {
            let out =
                request(serde_json::from_value(json!({"messages":messages.clone()})).unwrap())
                    .unwrap();
            assert_eq!(out.messages.len(), messages.as_array().unwrap().len());
            for (actual, expected) in out.messages.iter().zip(messages.as_array().unwrap()) {
                assert_eq!(actual.role, expected["role"].as_str().unwrap());
                assert_eq!(actual.text, expected["text"].as_str().unwrap());
            }
        }
        for messages in [
            json!([]),
            json!([{"role":"assistant","turnItems":[{"type":"output","output":{"type":"reasoning-continuity","carrier":{"kind":"test.encrypted","version":1,"payload":[1]}}}]}]),
        ] {
            assert!(
                request(serde_json::from_value(json!({"messages":messages})).unwrap()).is_err()
            );
        }
    }

    #[test]
    fn owned_media_and_pdf_cross_only_the_artifact_input_plane() {
        for mime in ["audio/wav", "audio/mpeg", "video/mp4", "application/pdf"] {
            let output = request(
                serde_json::from_value(json!({"messages":[{"role":"user","text":"","parts":[
                    {"type":"text","text":"Inspect"},
                    {"type":"artifact-ref","artifactId":"owned-media","mediaType":mime}
                ]}]}))
                .unwrap(),
            )
            .unwrap();
            assert_eq!(output.messages[0].parts.len(), 2);
            let chat_content_part::Content::ArtifactRef(reference) =
                output.messages[0].parts[1].content.as_ref().unwrap()
            else {
                panic!("media changed plane")
            };
            assert_eq!(reference.mime_type, mime);
            assert_eq!(reference.artifact_id, "owned-media");
        }
        assert!(parse_input_part(
            json!({"type":"audio-url","url":"https://example.com/speech.wav"})
        )
        .is_err());
        assert!(
            parse_input_part(json!({"type":"video-url","url":"data:video/mp4;base64,AAAA"}))
                .is_err()
        );
    }

    #[test]
    fn system_instructions_keep_their_position_without_relaxing_other_input_rules() {
        let messages = json!([
            {"role":"system", "text":"Character rules"},
            {"role":"system", "text":"World information"},
            {"role":"user", "text":"Open the door"},
            {"role":"assistant", "text":"The door opened."},
            {"role":"system", "text":"  作者注：保持场景。\n"}
        ]);
        let out =
            request(serde_json::from_value(json!({"messages":messages.clone()})).unwrap()).unwrap();
        for (actual, expected) in out.messages.iter().zip(messages.as_array().unwrap()) {
            assert_eq!(actual.role, expected["role"].as_str().unwrap());
            assert_eq!(actual.text, expected["text"].as_str().unwrap());
        }
        assert!(request(
            serde_json::from_value(json!({"messages":[{"role":"system","text":"   "}]})).unwrap()
        )
        .is_err());
        assert!(request(
            serde_json::from_value(
                json!({"messages":vec![json!({"role":"user","text":"short"});129]})
            )
            .unwrap()
        )
        .is_err());
        let mut invalid = messages.clone();
        invalid[4]["text"] = json!("");
        invalid[4]["parts"] = json!([{"type":"image-url","url":"https://example.com/image.png"}]);
        assert!(request(serde_json::from_value(json!({"messages":invalid})).unwrap()).is_err());
    }

    #[test]
    fn user_image_parts_keep_their_order_and_reject_mixed_representations() {
        let message = json!({"role":"user", "text":"", "parts":[
            {"type":"text", "text":"Compare"},
            {"type":"image-url", "url":"https://example.com/diagram.png"},
            {"type":"artifact-ref", "artifactId":"uploaded-image", "mediaType":"image/png"}
        ]});
        let out = request(serde_json::from_value(json!({"messages":[message.clone()]})).unwrap())
            .unwrap();
        assert_eq!(out.messages[0].parts.len(), 3);
        assert_eq!(
            out.messages[0].parts[1].r#type,
            ChatContentPartType::ImageUrl as i32
        );
        assert_eq!(
            out.messages[0].parts[2].r#type,
            ChatContentPartType::ArtifactRef as i32
        );
        for changes in [json!({"role":"assistant"}), json!({"text":"duplicate"})] {
            let mut invalid = message.clone();
            invalid
                .as_object_mut()
                .unwrap()
                .extend(changes.as_object().unwrap().clone());
            assert!(
                request(serde_json::from_value(json!({"messages":[invalid]})).unwrap()).is_err()
            );
        }
        assert!(
            parse_input_part(json!({"type":"image-url", "url":"data:image/png;base64,AAAA"}))
                .is_err()
        );
        assert!(parse_input_part(json!({"type":"artifact-ref", "artifactId":"image", "localArtifactId":"path", "mediaType":"image/png"})).is_err());
    }

    #[test]
    fn text_output_budget_counts_content_before_json_expansion() {
        let carrier = ReasoningContinuityCarrier {
            kind: "openai_codex.responses.encrypted-reasoning".into(),
            version: 1,
            payload: serde_json::to_vec(&json!({
                "type": "reasoning", "id": "rs_budget", "encrypted_content": "A".repeat(60 * 1024), "summary": []
            })).unwrap(),
        };
        let call = ToolCall {
            id: "call-budget".into(),
            name: "search".into(),
            arguments_json: format!("{{\"values\":[{}]}}", vec!["1e20"; 16 * 1024].join(",")),
            ..Default::default()
        };
        let remaining = MAX_OUTPUT_BYTES
            - prost::Message::encoded_len(&carrier)
            - prost::Message::encoded_len(&call);
        for text_bytes in [100 * 1024, remaining, remaining + 1] {
            let output = LocalAppTextGenerateOutput {
                items: vec![
                    TextOutputItem {
                        item: Some(text_output_item::Item::ReasoningContinuity(carrier.clone())),
                    },
                    TextOutputItem {
                        item: Some(text_output_item::Item::ToolCall(call.clone())),
                    },
                    TextOutputItem {
                        item: Some(text_output_item::Item::Text(TextOutputText {
                            text: "x".repeat(text_bytes),
                        })),
                    },
                ],
                finish_reason: 3,
                usage: None,
            };
            let projected = project_output(output);
            assert_eq!(projected.is_ok(), text_bytes <= remaining);
            if let Ok(projected) = projected {
                assert_eq!(
                    projected["items"][1]["toolCall"]["arguments"]["values"][0],
                    json!(1e20)
                );
            }
        }
    }

    #[test]
    fn bounded_continuity_round_trips_without_becoming_primary_output() {
        let carrier = json!({"kind":"test.encrypted", "version":1, "payload":[0,255]});
        let input =
            json!({"type":"output", "output":{"type":"reasoning-continuity", "carrier":carrier}});
        let parsed = parse_turn_item(input).unwrap();
        let Some(text_turn_item::Item::Output(item)) = parsed.item else {
            panic!("missing output")
        };
        assert!(project_output(LocalAppTextGenerateOutput {
            items: vec![item.clone()],
            finish_reason: 1,
            usage: None,
        })
        .is_err());
        let output = project_output(LocalAppTextGenerateOutput {
            items: vec![
                item,
                TextOutputItem {
                    item: Some(text_output_item::Item::Text(TextOutputText {
                        text: "Answer".into(),
                    })),
                },
            ],
            finish_reason: 1,
            usage: None,
        })
        .unwrap();
        assert_eq!(output["items"][0]["carrier"], carrier);
        assert!(parse_turn_item(json!({"type":"output", "output":{"type":"reasoning-continuity", "carrier":{"kind":"test", "version":1, "payload":[256]}}})).is_err());
    }

    #[test]
    fn function_transcript_and_response_schema_cross_the_typed_boundary() {
        let input: LocalAppTextTurnRequest = serde_json::from_value(json!({
            "messages": [
                {"role": "user", "text": "search"},
                {"role": "assistant", "turnItems": [
                    {"type": "output", "output": {"type": "tool-call", "toolCall": {"id": "c1", "name": "search", "arguments": {"q": "Nimi"}}}},
                    {"type": "tool-result", "toolResult": {"toolCallId": "c1", "toolName": "search", "result": {"items": []}, "isError": false}}
                ]}
            ],
            "tools": [{"name": "search", "inputSchema": {"type": "object"}}],
            "toolChoice": "none",
            "responseFormat": {"type": "json-schema", "schema": {"type": "object"}, "strict": true}
        })).unwrap();
        let out = request(input).unwrap();
        assert_eq!(out.messages[1].turn_items.len(), 2);
        assert_eq!(out.tools[0].kind, ToolSpecKind::Function as i32);
        assert_eq!(out.tool_choice, ToolChoiceMode::None as i32);
        assert!(out.response_format.unwrap().strict);
    }

    #[test]
    fn authority_and_provider_fields_are_not_accepted() {
        assert!(serde_json::from_value::<LocalAppTextTurnRequest>(
            json!({"messages": [{"role": "user", "text": "hi"}], "provider": "bypass"})
        )
        .is_err());
        let input = serde_json::from_value(json!({"messages": [{"role": "user", "text": "hi"}], "tools": [{"name": "x", "inputSchema": {}, "providerMetadata": {}}]})).unwrap();
        assert!(request(input).is_err());
    }
}
