use std::collections::BTreeMap;

use prost_types::{
    value::Kind as ProtoValueKind, ListValue, Struct as ProtoStruct, Value as ProtoValue,
};
use serde_json::{json, Map, Value as JsonValue};
use tonic::transport::Channel;

use crate::generated::{
    ai_config_capability_intent, ai_config_effective_selection, ai_config_owner,
    list_app_ai_config_options_request, list_app_ai_config_options_response, AiConfig,
    AiConfigCapabilityIntent, AiConfigCloudConnectorOptionsQuery, AiConfigCloudConnectorProjection,
    AiConfigCloudIntent, AiConfigCloudTargetOptionsQuery, AiConfigCloudTargetProjection,
    AiConfigEffectiveSelection, AiConfigEffectiveState, AiConfigExternalExecutorOptionsQuery,
    AiConfigExternalExecutorProjection, AiConfigExternalIntent, AiConfigExternalTargetOptionsQuery,
    AiConfigExternalTargetProjection, AiConfigLocalIntent, AiConfigLocalLoadoutOptionsQuery,
    AiConfigLocalResourceProjection, AppAiConfigPresetVoiceOption,
    AppAiConfigPresetVoiceOptionsQuery, CapabilityImplementationIdentity,
    ExternalExecutorAdapterKind, ExternalExecutorLocality, GetAppAiConfigRequest,
    ListAppAiConfigOptionsRequest, LocalCapabilityReason, OverwriteAppAiConfigRequest,
    OverwriteAppAiConfigResponse, ReasonCode, TextBehaviorCapabilityProjection,
    TextBehaviorConfigurationState, TextBehaviorKind, ToolChoiceMode, ToolSpecKind,
    ToolUseCapabilityProjection,
};
use crate::grpc_status::local_app_error_from_status;
use crate::{
    LocalAppAIConfigLocalOptionsRequest, LocalAppAIConfigOverwriteRequest, LocalAppOperationError,
    LocalAppReasonCode,
};

const MAX_JSON_DEPTH: usize = 32;
const MAX_JSON_NODES: usize = 100_000;

#[derive(serde::Deserialize,Default)]
#[serde(rename_all="camelCase",deny_unknown_fields)]
struct ConfigQuery { config_ref:Option<String>,include_records:Option<bool> }

#[derive(serde::Deserialize)]
#[serde(tag="action",rename_all="kebab-case",rename_all_fields="camelCase",deny_unknown_fields)]
enum RecordEdit {
    Save{config_ref:String}, Create{name:String}, Rename{config_ref:String,name:String},
    MakeDefault{config_ref:String}, Delete{config_ref:String},
}
fn record_edit(value:JsonValue)->Result<crate::generated::AppAiConfigRecordEdit,LocalAppOperationError>{
    use crate::generated::{AppAiConfigRecordEdit, app_ai_config_record_edit::Change};
    let (config_ref,change)=match serde_json::from_value(value).map_err(|_|invalid_payload())? {
        RecordEdit::Save{config_ref}=>(config_ref,None),
        RecordEdit::Create{name}=>(String::new(),Some(Change::CreateName(name))),
        RecordEdit::Rename{config_ref,name}=>(config_ref,Some(Change::RenameTo(name))),
        RecordEdit::MakeDefault{config_ref}=>(config_ref,Some(Change::MakeDefault(true))),
        RecordEdit::Delete{config_ref}=>(config_ref,Some(Change::DeleteRecord(true))),
    };
    Ok(AppAiConfigRecordEdit{config_ref,change})
}
fn record_projection(record:crate::generated::AppAiConfigRecord)->JsonValue {
    json!({"configRef":record.config_ref,"name":record.name,"revision":record.revision,"isDefault":record.is_default})
}
pub async fn get(channel: Channel, query:Option<JsonValue>) -> Result<JsonValue, LocalAppOperationError> {
    let query:ConfigQuery=query.map(serde_json::from_value).transpose().map_err(|_|invalid_payload())?.unwrap_or_default();
    let response = crate::grpc_limits::runtime_ai_client(channel)
        .get_app_ai_config(GetAppAiConfigRequest { owner: None, config_ref:query.config_ref,include_records:query.include_records })
        .await
        .map_err(local_app_error_from_status)?
        .into_inner();
    if response.revision.trim().is_empty() {
        return Err(untrusted());
    }
    let config = response.config.map(project_config).transpose()?;
    let effective = response
        .effective_selections
        .into_iter()
        .map(project_effective_selection)
        .collect::<Result<Vec<_>, _>>()?;
    let mut snapshot=json!({"config":config,"revision":response.revision,"effectiveSelections":effective});
    if let Some(record)=response.record {snapshot["record"]=record_projection(record);}
    if let Some(directory)=response.directory {snapshot["records"]=json!(directory.records.into_iter().map(record_projection).collect::<Vec<_>>());}
    Ok(snapshot)
}

pub async fn overwrite(
    channel: Channel,
    request: LocalAppAIConfigOverwriteRequest,
) -> Result<JsonValue, LocalAppOperationError> {
    let expected_revision = required_text_value(&request.expected_revision)?;
    let capabilities = parse_capabilities(request.capabilities)?;
    let response = crate::grpc_limits::runtime_ai_client(channel)
        .overwrite_app_ai_config(OverwriteAppAiConfigRequest {
            record:request.record.map(record_edit).transpose()?,
            config: Some(AiConfig {
                owner: None,
                capabilities,
            }),
            expected_revision,
        })
        .await
        .map_err(local_app_error_from_status)?
        .into_inner();
    let record=response.record.clone().map(record_projection);
    let mut result=project_overwrite_response(response)?;
    if let Some(record)=record{result["record"]=record;}
    Ok(result)
}

// @nimi-authority: rule.nimi.sdks.feature-clients.r014
fn project_overwrite_response(
    response: OverwriteAppAiConfigResponse,
) -> Result<JsonValue, LocalAppOperationError> {
    if response.revision.trim().is_empty() {
        return Err(untrusted());
    }
    let config = response.config.map(project_config).transpose()?;
    let reason = ReasonCode::try_from(response.reason_code).map_err(|_| untrusted())?;
    if response.committed {
        if reason != ReasonCode::Unspecified || config.is_none() {
            return Err(untrusted());
        }
        return Ok(json!({
            "outcome": "committed",
            "config": config,
            "revision": response.revision,
        }));
    }
    if reason != ReasonCode::AiConfigRevisionConflict {
        return Err(untrusted());
    }
    Ok(json!({
        "outcome": "conflict",
        "config": config,
        "revision": response.revision,
        "reasonCode": reason.as_str_name(),
    }))
}

pub async fn list_local_options(
    channel: Channel,
    request: LocalAppAIConfigLocalOptionsRequest,
) -> Result<JsonValue, LocalAppOperationError> {
    let query = match request.kind.as_str() {
        "local-loadouts" => list_app_ai_config_options_request::Query::LocalLoadouts(
            AiConfigLocalLoadoutOptionsQuery {
                capability_contract: required_text_value(&request.capability_contract)?,
                search: request.search,
            },
        ),
        "cloud-connectors" => list_app_ai_config_options_request::Query::CloudConnectors(
            AiConfigCloudConnectorOptionsQuery {
                capability_contract: required_text_value(&request.capability_contract)?,
                search: request.search,
            },
        ),
        "cloud-targets" => list_app_ai_config_options_request::Query::CloudTargets(
            AiConfigCloudTargetOptionsQuery {
                capability_contract: required_text_value(&request.capability_contract)?,
                connector_ref: required_text_value(&request.connector_ref)?,
                search: request.search,
            },
        ),
        "external-executors"
            if request.connector_ref.is_empty() && request.executor_ref.is_empty() =>
        {
            list_app_ai_config_options_request::Query::ExternalExecutors(
                AiConfigExternalExecutorOptionsQuery {
                    capability_contract: required_text_value(&request.capability_contract)?,
                    search: request.search,
                },
            )
        }
        "external-targets" if request.connector_ref.is_empty() => {
            list_app_ai_config_options_request::Query::ExternalTargets(
                AiConfigExternalTargetOptionsQuery {
                    capability_contract: required_text_value(&request.capability_contract)?,
                    executor_ref: required_text_value(&request.executor_ref)?,
                    search: request.search,
                },
            )
        }
        "preset-voices"
            if request.capability_contract.is_empty()
                && request.connector_ref.is_empty()
                && request.executor_ref.is_empty()
                && request.search.is_empty() =>
        {
            list_app_ai_config_options_request::Query::PresetVoices(
                AppAiConfigPresetVoiceOptionsQuery {},
            )
        }
        _ => return Err(invalid_payload()),
    };
    let response = crate::grpc_limits::runtime_ai_client(channel)
        .list_app_ai_config_options(ListAppAiConfigOptionsRequest {
            query: Some(query),
            owner: None,
        })
        .await
        .map_err(local_app_error_from_status)?
        .into_inner();
    let (kind, options) = match response.result.ok_or_else(untrusted)? {
        list_app_ai_config_options_response::Result::LocalLoadouts(value)
            if request.kind == "local-loadouts" =>
        {
            (
                "local-loadouts",
                value
                    .options
                    .into_iter()
                    .map(project_local_resource)
                    .collect::<Result<Vec<_>, _>>()?,
            )
        }
        list_app_ai_config_options_response::Result::CloudConnectors(value)
            if request.kind == "cloud-connectors" =>
        {
            (
                "cloud-connectors",
                value
                    .options
                    .into_iter()
                    .map(project_cloud_connector)
                    .collect::<Result<Vec<_>, _>>()?,
            )
        }
        list_app_ai_config_options_response::Result::CloudTargets(value)
            if request.kind == "cloud-targets" =>
        {
            (
                "cloud-targets",
                value
                    .options
                    .into_iter()
                    .map(project_cloud_target)
                    .collect::<Result<Vec<_>, _>>()?,
            )
        }
        list_app_ai_config_options_response::Result::ExternalExecutors(value)
            if request.kind == "external-executors" =>
        {
            (
                "external-executors",
                value
                    .options
                    .into_iter()
                    .map(project_external_executor)
                    .collect::<Result<Vec<_>, _>>()?,
            )
        }
        list_app_ai_config_options_response::Result::ExternalTargets(value)
            if request.kind == "external-targets" =>
        {
            (
                "external-targets",
                value
                    .options
                    .into_iter()
                    .map(project_external_target)
                    .collect::<Result<Vec<_>, _>>()?,
            )
        }
        list_app_ai_config_options_response::Result::PresetVoices(value)
            if request.kind == "preset-voices" =>
        {
            (
                "preset-voices",
                value
                    .options
                    .into_iter()
                    .map(project_preset_voice)
                    .collect::<Result<Vec<_>, _>>()?,
            )
        }
        _ => return Err(untrusted()),
    };
    Ok(json!({ "kind": kind, "options": options, "truncated": response.truncated }))
}

fn project_preset_voice(
    voice: AppAiConfigPresetVoiceOption,
) -> Result<JsonValue, LocalAppOperationError> {
    let supported_langs = voice
        .supported_langs
        .into_iter()
        .map(|lang| required_text_value(&lang))
        .collect::<Result<Vec<_>, _>>()?;
    Ok(json!({
        "voiceId": required_text_value(&voice.voice_id)?,
        "name": required_text_value(&voice.name)?,
        "supportedLangs": supported_langs,
    }))
}

pub(super) fn project_effective_selection(
    selection: AiConfigEffectiveSelection,
) -> Result<JsonValue, LocalAppOperationError> {
    let capability_contract = required_text_value(&selection.capability_contract)?;
    let state = project_effective_state(selection.state)?;
    let resource = match selection.resource {
        Some(ai_config_effective_selection::Resource::Local(local)) => json!({
            "oneofKind": "local",
            "local": project_local_resource(local)?,
        }),
        Some(ai_config_effective_selection::Resource::Cloud(cloud)) => json!({
            "oneofKind": "cloud",
            "cloud": {
                "connector": project_cloud_connector(cloud.connector.ok_or_else(untrusted)?)?,
                "target": project_cloud_target(cloud.target.ok_or_else(untrusted)?)?,
            },
        }),
        Some(ai_config_effective_selection::Resource::External(external)) => json!({
            "oneofKind": "external",
            "external": {
                "executor": project_external_executor(external.executor.ok_or_else(untrusted)?)?,
                "target": project_external_target(external.target.ok_or_else(untrusted)?)?,
            },
        }),
        None => JsonValue::Null,
    };
    let mut projected = json!({
        "capabilityContract": capability_contract,
        "state": state,
        "resource": resource,
        "reasons": selection.reasons,
    });
    if let Some(rev)=selection.local_loadout_revision {projected["localLoadoutRevision"]=json!(rev);}
    for (count, key, expected_route) in [
        (selection.context_window_tokens, "contextWindowTokens", "local"),
        (selection.request_capacity_floor_tokens, "requestCapacityFloorTokens", "cloud"),
    ] {
        if let Some(capacity) = count {
            if capability_contract != "text.generate" || state != "ready" || capacity == 0 || capacity > 9_007_199_254_740_991
                || projected["resource"]["oneofKind"] != expected_route { return Err(untrusted()); }
            projected[key] = json!(capacity);
        }
    }
    if let Some(replay) = selection.text_replay {
        if capability_contract != "text.generate"
            || state != "ready"
            || replay.accepted_carriers.len() > 16
        {
            return Err(untrusted());
        }
        let mut identities = std::collections::BTreeSet::new();
        let mut formats = Vec::new();
        for format in replay.accepted_carriers {
            let kind = required_text_value(&format.kind)?;
            if kind.len() > 128
                || format.version == 0
                || !identities.insert((kind.to_owned(), format.version))
                || format.execution_modes.is_empty()
                || format.execution_modes.len() > 2
            {
                return Err(untrusted());
            }
            let mut modes = Vec::new();
            for mode in format.execution_modes {
                let name = match mode {
                    1 => "sync",
                    2 => "stream",
                    _ => return Err(untrusted()),
                };
                if modes.contains(&name) {
                    return Err(untrusted());
                }
                modes.push(name);
            }
            formats.push(json!({"kind": kind, "version": format.version, "executionModes": modes}));
        }
        projected["textReplay"] = json!({"acceptedCarriers": formats});
    }
    if let Some(input) = selection.structured_output {
        if capability_contract != "text.generate" || state != "ready" {
            return Err(untrusted());
        }
        projected["structuredOutput"] = json!({
            "jsonObjectSync": input.json_object_sync,
            "jsonObjectStream": input.json_object_stream,
            "strictJsonSchemaSync": input.strict_json_schema_sync,
            "strictJsonSchemaStream": input.strict_json_schema_stream,
        });
    }
    if let Some(input) = selection.reasoning_input {
        if capability_contract != "text.generate" || state != "ready" || !input.follows_model_default
            || input.efforts.iter().any(|v| !matches!(v.as_str(), "model-default" | "minimal" | "low" | "medium" | "high" | "xhigh" | "maximum"))
            || input.presentations.iter().any(|v| !matches!(v.as_str(), "hidden" | "summary"))
            || input.efforts.iter().collect::<std::collections::BTreeSet<_>>().len() != input.efforts.len()
            || input.presentations.iter().collect::<std::collections::BTreeSet<_>>().len() != input.presentations.len()
        { return Err(untrusted()); }
        projected["reasoningInput"] = json!({"followsModelDefault":true,
            "supportsDisabled":input.supports_disabled, "supportsRequired":input.supports_required,
            "supportsAdaptive":input.supports_adaptive, "supportsBudget":input.supports_budget,
            "efforts":input.efforts, "presentations":input.presentations});
    }
    Ok(projected)
}

pub(super) fn project_cloud_connector(
    resource: AiConfigCloudConnectorProjection,
) -> Result<JsonValue, LocalAppOperationError> {
    Ok(json!({
        "connectorRef": required_text_value(&resource.connector_ref)?,
        "label": required_text_value(&resource.label)?,
        "provider": required_text_value(&resource.provider)?,
        "state": project_effective_state(resource.state)?,
        "reasons": resource.reasons,
    }))
}

pub(super) fn project_cloud_target(
    resource: AiConfigCloudTargetProjection,
) -> Result<JsonValue, LocalAppOperationError> {
    let reference_input = resource
        .reference_audio_input
        .map(project_reference_audio_input)
        .transpose()?;
    let mut projected = json!({
        "connectorRef": required_text_value(&resource.connector_ref)?,
        "label": required_text_value(&resource.label)?,
        "capabilityContract": required_text_value(&resource.capability_contract)?,
        "implementation": project_implementation(resource.implementation.ok_or_else(untrusted)?)?,
        "providerModelTarget": project_target_json(resource.provider_model_target.ok_or_else(untrusted)?)?,
        "supportedFeatures": resource.supported_features,
        "state": project_effective_state(resource.state)?,
        "reasons": resource.reasons,
    });
    if let Some(input) = resource.music_input {
        if !matches!(
            resource.capability_contract.as_str(),
            "music.generate" | "music.transcribe" | "audio.voice.convert"
        ) {
            return Err(untrusted());
        }
        projected["musicInput"] = super::music_input::project(input)?;
    }
    if let Some(input) = resource.speech_input {
        if resource.capability_contract != "audio.synthesize" { return Err(untrusted()); }
        projected["speechInput"] = super::speech_input::project(input)?;
    }
    if let Some(input) = reference_input {
        projected["referenceAudioInput"] = input;
    }
    if !resource.text_behaviors.is_empty() {
        if resource.capability_contract != "text.generate" {
            return Err(untrusted());
        }
        projected["textBehaviors"] = JsonValue::Array(
            resource
                .text_behaviors
                .into_iter()
                .map(project_text_behavior)
                .collect::<Result<Vec<_>, _>>()?,
        );
    }
    Ok(projected)
}

pub(super) fn project_local_resource(
    resource: AiConfigLocalResourceProjection,
) -> Result<JsonValue, LocalAppOperationError> {
    let implementation = resource
        .implementation
        .map(project_implementation)
        .transpose()?
        .unwrap_or(JsonValue::Null);
    let reference_input = resource
        .reference_audio_input
        .map(project_reference_audio_input)
        .transpose()?;
    let mut projected = json!({
        "loadoutRef": required_text_value(&resource.loadout_ref)?,
        "label": required_text_value(&resource.label)?,
        "capabilityContract": required_text_value(&resource.capability_contract)?,
        "implementation": implementation,
        "implementationSupportedFeatures": resource.implementation_supported_features,
        "configuredFeatures": resource.configured_features,
        "textBehaviors": resource.text_behaviors.into_iter().map(project_text_behavior).collect::<Result<Vec<_>, _>>()?,
        "state": project_effective_state(resource.state)?,
        "reasons": resource.reasons,
    });
    if let Some(input) = resource.music_input {
        if !matches!(
            resource.capability_contract.as_str(),
            "music.generate" | "music.transcribe" | "audio.voice.convert"
        ) {
            return Err(untrusted());
        }
        projected["musicInput"] = super::music_input::project(input)?;
    }
    if let Some(input) = resource.speech_input {
        if resource.capability_contract != "audio.synthesize" { return Err(untrusted()); }
        projected["speechInput"] = super::speech_input::project(input)?;
    }
    if let Some(input) = reference_input {
        projected["referenceAudioInput"] = input;
    }
    Ok(projected)
}

pub(super) fn project_external_executor(
    resource: AiConfigExternalExecutorProjection,
) -> Result<JsonValue, LocalAppOperationError> {
    if resource
        .reasons
        .iter()
        .any(|reason| reason.is_empty() || reason.trim() != reason)
    {
        return Err(untrusted());
    }
    let state = project_effective_state(resource.state)?;
    if !matches!(state, "ready" | "blocked") {
        return Err(untrusted());
    }
    Ok(json!({
        "executorRef": required_text_value(&resource.executor_ref).map_err(|_| untrusted())?,
        "displayName": required_text_value(&resource.display_name).map_err(|_| untrusted())?,
        "adapterKind": project_external_adapter_kind(resource.adapter_kind)?,
        "locality": project_external_locality(resource.locality)?,
        "state": state,
        "reasons": resource.reasons,
    }))
}

pub(super) fn project_external_target(
    resource: AiConfigExternalTargetProjection,
) -> Result<JsonValue, LocalAppOperationError> {
    if resource
        .supported_features
        .iter()
        .any(|feature| feature.is_empty() || feature.trim() != feature)
        || resource
            .reasons
            .iter()
            .any(|reason| reason.is_empty() || reason.trim() != reason)
    {
        return Err(untrusted());
    }
    let state = project_effective_state(resource.state)?;
    if !matches!(state, "ready" | "blocked") {
        return Err(untrusted());
    }
    let capability_contract =
        required_text_value(&resource.capability_contract).map_err(|_| untrusted())?;
    let mut projected = json!({
        "executorRef": required_text_value(&resource.executor_ref).map_err(|_| untrusted())?,
        "targetRef": required_text_value(&resource.target_ref).map_err(|_| untrusted())?,
        "displayName": required_text_value(&resource.display_name).map_err(|_| untrusted())?,
        "capabilityContract": capability_contract,
        "adapterKind": project_external_adapter_kind(resource.adapter_kind)?,
        "locality": project_external_locality(resource.locality)?,
        "supportedFeatures": resource.supported_features,
        "state": state,
        "reasons": resource.reasons,
    });
    if !resource.content_sha256.is_empty() {
        projected["contentSha256"] = JsonValue::String(
            required_text_value(&resource.content_sha256).map_err(|_| untrusted())?,
        );
    }
    if !resource.model_name.is_empty() {
        projected["modelName"] =
            JsonValue::String(required_text_value(&resource.model_name).map_err(|_| untrusted())?);
    }
    if let Some(context_length) = resource.context_length {
        if context_length == 0 || context_length > 9_007_199_254_740_991 {
            return Err(untrusted());
        }
        projected["contextLength"] = json!(context_length);
    }
    if let Some(embedding_dimensions) = resource.embedding_dimensions {
        if embedding_dimensions == 0 {
            return Err(untrusted());
        }
        projected["embeddingDimensions"] = json!(embedding_dimensions);
    }
    if !resource.text_behaviors.is_empty() {
        if capability_contract != "text.generate" {
            return Err(untrusted());
        }
        projected["textBehaviors"] = JsonValue::Array(
            resource
                .text_behaviors
                .into_iter()
                .map(project_text_behavior)
                .collect::<Result<Vec<_>, _>>()?,
        );
    }
    Ok(projected)
}

fn project_external_adapter_kind(value: i32) -> Result<&'static str, LocalAppOperationError> {
    match ExternalExecutorAdapterKind::try_from(value).map_err(|_| untrusted())? {
        ExternalExecutorAdapterKind::ComfyuiServer => Ok("comfyui_server"),
        ExternalExecutorAdapterKind::ComfyApiV2 => Ok("comfy_api_v2"),
        ExternalExecutorAdapterKind::Ollama => Ok("ollama"),
        ExternalExecutorAdapterKind::Unspecified => Err(untrusted()),
    }
}

fn project_external_locality(value: i32) -> Result<&'static str, LocalAppOperationError> {
    match ExternalExecutorLocality::try_from(value).map_err(|_| untrusted())? {
        ExternalExecutorLocality::SameHost => Ok("same_host"),
        ExternalExecutorLocality::Lan => Ok("lan"),
        ExternalExecutorLocality::Cloud => Ok("cloud"),
        ExternalExecutorLocality::Unspecified => Err(untrusted()),
    }
}

fn project_text_behavior(
    value: TextBehaviorCapabilityProjection,
) -> Result<JsonValue, LocalAppOperationError> {
    let kind = match TextBehaviorKind::try_from(value.kind).map_err(|_| untrusted())? {
        TextBehaviorKind::ToolUse => "tool-use",
        TextBehaviorKind::Reasoning => "reasoning",
        TextBehaviorKind::StructuredOutput => "structured-output",
        TextBehaviorKind::Unspecified => return Err(untrusted()),
    };
    let configuration_state =
        match TextBehaviorConfigurationState::try_from(value.configuration_state)
            .map_err(|_| untrusted())?
        {
            TextBehaviorConfigurationState::Unavailable => "unavailable",
            TextBehaviorConfigurationState::Configured => "configured",
            TextBehaviorConfigurationState::Ambiguous => "ambiguous",
            TextBehaviorConfigurationState::Unspecified => return Err(untrusted()),
        };
    let reasons = value
        .reasons
        .into_iter()
        .map(|reason| {
            let reason = LocalCapabilityReason::try_from(reason).map_err(|_| untrusted())?;
            if reason == LocalCapabilityReason::Unspecified {
                return Err(untrusted());
            }
            Ok(reason
                .as_str_name()
                .trim_start_matches("LOCAL_CAPABILITY_REASON_")
                .to_string())
        })
        .collect::<Result<Vec<_>, LocalAppOperationError>>()?;
    Ok(json!({
        "kind": kind,
        "implementationSupported": value.implementation_supported,
        "configurationState": configuration_state,
        "reasons": reasons,
        "implementationToolUse": value.implementation_tool_use.map(project_tool_use).transpose()?,
        "configuredToolUse": value.configured_tool_use.map(project_tool_use).transpose()?,
    }))
}

fn project_tool_use(
    value: ToolUseCapabilityProjection,
) -> Result<JsonValue, LocalAppOperationError> {
    let tool_kinds = value
        .supported_tool_spec_kinds
        .into_iter()
        .map(
            |kind| match ToolSpecKind::try_from(kind).map_err(|_| untrusted())? {
                ToolSpecKind::Function => Ok("function"),
                ToolSpecKind::Provider => Ok("provider"),
                ToolSpecKind::Unspecified => Err(untrusted()),
            },
        )
        .collect::<Result<Vec<_>, LocalAppOperationError>>()?;
    let choices = value
        .supported_tool_choice_modes
        .into_iter()
        .map(
            |choice| match ToolChoiceMode::try_from(choice).map_err(|_| untrusted())? {
                ToolChoiceMode::Auto => Ok("auto"),
                ToolChoiceMode::None => Ok("none"),
                ToolChoiceMode::Required => Ok("required"),
                ToolChoiceMode::Tool => Ok("tool"),
                ToolChoiceMode::Unspecified => Err(untrusted()),
            },
        )
        .collect::<Result<Vec<_>, LocalAppOperationError>>()?;
    Ok(json!({
        "supportedToolSpecKinds": tool_kinds,
        "supportedToolChoiceModes": choices,
        "supportsSingleCall": value.supports_single_call,
        "supportsMultipleCalls": value.supports_multiple_calls,
        "supportsParallelCalls": value.supports_parallel_calls,
        "supportsSync": value.supports_sync,
        "supportsStream": value.supports_stream,
        "supportsToolOnlyResponse": value.supports_tool_only_response,
        "supportsToolResultRoundTrip": value.supports_tool_result_round_trip,
        "supportsMixedTextAndToolCalls": value.supports_mixed_text_and_tool_calls,
    }))
}

fn project_implementation(
    implementation: CapabilityImplementationIdentity,
) -> Result<JsonValue, LocalAppOperationError> {
    Ok(json!({
        "implementationId": required_text_value(&implementation.implementation_id)?,
        "driverId": required_text_value(&implementation.driver_id)?,
        "driverDialect": required_text_value(&implementation.driver_dialect)?,
    }))
}

fn project_effective_state(value: i32) -> Result<&'static str, LocalAppOperationError> {
    match AiConfigEffectiveState::try_from(value).map_err(|_| untrusted())? {
        AiConfigEffectiveState::Ready => Ok("ready"),
        AiConfigEffectiveState::Missing => Ok("missing"),
        AiConfigEffectiveState::Blocked => Ok("blocked"),
        AiConfigEffectiveState::Unavailable => Ok("unavailable"),
        AiConfigEffectiveState::Unspecified => Err(untrusted()),
    }
}

pub(super) fn parse_capabilities(
    value: JsonValue,
) -> Result<Vec<AiConfigCapabilityIntent>, LocalAppOperationError> {
    let entries = value.as_array().ok_or_else(invalid_payload)?;
    let mut budget = 0usize;
    entries
        .iter()
        .map(|entry| parse_capability(entry, &mut budget))
        .collect()
}

fn parse_capability(
    value: &JsonValue,
    budget: &mut usize,
) -> Result<AiConfigCapabilityIntent, LocalAppOperationError> {
    count_node(budget, 0)?;
    let object = exact_object(
        value,
        &[
            "capabilityContract",
            "requiredFeatures",
            "defaults",
            "route",
        ],
        &["capabilityContract", "requiredFeatures", "route"],
    )?;
    let capability_contract = required_text(object.get("capabilityContract"))?;
    let required_features = object
        .get("requiredFeatures")
        .and_then(JsonValue::as_array)
        .ok_or_else(invalid_payload)?
        .iter()
        .map(|feature| required_text(Some(feature)))
        .collect::<Result<Vec<_>, _>>()?;
    let defaults = object
        .get("defaults")
        .map(|value| parse_proto_struct(value, budget, 1))
        .transpose()?;
    let route = parse_route(object.get("route").ok_or_else(invalid_payload)?, budget)?;
    Ok(AiConfigCapabilityIntent {
        capability_contract,
        required_features,
        defaults,
        route: Some(route),
    })
}

fn parse_route(
    value: &JsonValue,
    budget: &mut usize,
) -> Result<ai_config_capability_intent::Route, LocalAppOperationError> {
    let object = value.as_object().ok_or_else(invalid_payload)?;
    match object.get("oneofKind").and_then(JsonValue::as_str) {
        Some("local") => {
            exact_keys(object, &["oneofKind", "local"], &["oneofKind", "local"])?;
            exact_object(object.get("local").ok_or_else(invalid_payload)?, &[], &[])?;
            Ok(ai_config_capability_intent::Route::Local(
                AiConfigLocalIntent {},
            ))
        }
        Some("cloud") => {
            exact_keys(object, &["oneofKind", "cloud"], &["oneofKind", "cloud"])?;
            let cloud = exact_object(
                object.get("cloud").ok_or_else(invalid_payload)?,
                &["connectorRef", "implementation", "providerModelTarget"],
                &["connectorRef", "implementation"],
            )?;
            let implementation =
                parse_implementation(cloud.get("implementation").ok_or_else(invalid_payload)?)?;
            let provider_model_target = cloud
                .get("providerModelTarget")
                .map(|value| parse_proto_struct(value, budget, 1))
                .transpose()?;
            Ok(ai_config_capability_intent::Route::Cloud(
                AiConfigCloudIntent {
                    implementation: Some(implementation),
                    provider_model_target,
                    connector_ref: required_text(cloud.get("connectorRef"))?,
                },
            ))
        }
        Some("external") => {
            exact_keys(
                object,
                &["oneofKind", "external"],
                &["oneofKind", "external"],
            )?;
            let external = exact_object(
                object.get("external").ok_or_else(invalid_payload)?,
                &["executorRef", "targetRef"],
                &["executorRef", "targetRef"],
            )?;
            Ok(ai_config_capability_intent::Route::External(
                AiConfigExternalIntent {
                    executor_ref: required_text(external.get("executorRef"))?,
                    target_ref: required_text(external.get("targetRef"))?,
                },
            ))
        }
        _ => Err(invalid_payload()),
    }
}

fn parse_implementation(
    value: &JsonValue,
) -> Result<CapabilityImplementationIdentity, LocalAppOperationError> {
    let object = exact_object(
        value,
        &["implementationId", "driverId", "driverDialect"],
        &["implementationId", "driverId", "driverDialect"],
    )?;
    Ok(CapabilityImplementationIdentity {
        implementation_id: required_text(object.get("implementationId"))?,
        driver_id: required_text(object.get("driverId"))?,
        driver_dialect: required_text(object.get("driverDialect"))?,
    })
}

fn parse_proto_struct(
    value: &JsonValue,
    budget: &mut usize,
    depth: usize,
) -> Result<ProtoStruct, LocalAppOperationError> {
    count_node(budget, depth)?;
    let object = exact_object(value, &["fields"], &["fields"])?;
    let fields = object
        .get("fields")
        .and_then(JsonValue::as_object)
        .ok_or_else(invalid_payload)?;
    let mut projected = BTreeMap::new();
    for (key, entry) in fields {
        projected.insert(key.clone(), parse_proto_value(entry, budget, depth + 1)?);
    }
    Ok(ProtoStruct { fields: projected })
}

fn parse_proto_value(
    value: &JsonValue,
    budget: &mut usize,
    depth: usize,
) -> Result<ProtoValue, LocalAppOperationError> {
    count_node(budget, depth)?;
    let object = exact_object(value, &["kind"], &["kind"])?;
    let kind = object
        .get("kind")
        .and_then(JsonValue::as_object)
        .ok_or_else(invalid_payload)?;
    let oneof = kind
        .get("oneofKind")
        .and_then(JsonValue::as_str)
        .ok_or_else(invalid_payload)?;
    let value_kind = match oneof {
        "nullValue" => {
            exact_keys(
                kind,
                &["oneofKind", "nullValue"],
                &["oneofKind", "nullValue"],
            )?;
            if kind.get("nullValue").and_then(JsonValue::as_i64) != Some(0) {
                return Err(invalid_payload());
            }
            ProtoValueKind::NullValue(0)
        }
        "numberValue" => {
            exact_keys(
                kind,
                &["oneofKind", "numberValue"],
                &["oneofKind", "numberValue"],
            )?;
            ProtoValueKind::NumberValue(
                kind.get("numberValue")
                    .and_then(JsonValue::as_f64)
                    .filter(|value| value.is_finite())
                    .ok_or_else(invalid_payload)?,
            )
        }
        "stringValue" => {
            exact_keys(
                kind,
                &["oneofKind", "stringValue"],
                &["oneofKind", "stringValue"],
            )?;
            ProtoValueKind::StringValue(
                kind.get("stringValue")
                    .and_then(JsonValue::as_str)
                    .ok_or_else(invalid_payload)?
                    .to_string(),
            )
        }
        "boolValue" => {
            exact_keys(
                kind,
                &["oneofKind", "boolValue"],
                &["oneofKind", "boolValue"],
            )?;
            ProtoValueKind::BoolValue(
                kind.get("boolValue")
                    .and_then(JsonValue::as_bool)
                    .ok_or_else(invalid_payload)?,
            )
        }
        "structValue" => {
            exact_keys(
                kind,
                &["oneofKind", "structValue"],
                &["oneofKind", "structValue"],
            )?;
            ProtoValueKind::StructValue(parse_proto_struct(
                kind.get("structValue").ok_or_else(invalid_payload)?,
                budget,
                depth + 1,
            )?)
        }
        "listValue" => {
            exact_keys(
                kind,
                &["oneofKind", "listValue"],
                &["oneofKind", "listValue"],
            )?;
            let list = exact_object(
                kind.get("listValue").ok_or_else(invalid_payload)?,
                &["values"],
                &["values"],
            )?;
            let values = list
                .get("values")
                .and_then(JsonValue::as_array)
                .ok_or_else(invalid_payload)?
                .iter()
                .map(|entry| parse_proto_value(entry, budget, depth + 1))
                .collect::<Result<Vec<_>, _>>()?;
            ProtoValueKind::ListValue(ListValue { values })
        }
        _ => return Err(invalid_payload()),
    };
    Ok(ProtoValue {
        kind: Some(value_kind),
    })
}

fn project_config(config: AiConfig) -> Result<JsonValue, LocalAppOperationError> {
    let app_id = match config.owner.and_then(|owner| owner.owner) {
        Some(ai_config_owner::Owner::App(app)) if !app.app_id.trim().is_empty() => app.app_id,
        _ => return Err(untrusted()),
    };
    let capabilities = config
        .capabilities
        .into_iter()
        .map(project_capability)
        .collect::<Result<Vec<_>, _>>()?;
    Ok(json!({
        "owner": {
            "owner": {
                "oneofKind": "app",
                "app": { "appId": app_id },
            },
        },
        "capabilities": capabilities,
    }))
}

pub(super) fn project_capability(
    intent: AiConfigCapabilityIntent,
) -> Result<JsonValue, LocalAppOperationError> {
    if intent.capability_contract.trim().is_empty()
        || intent
            .required_features
            .iter()
            .any(|feature| feature.trim().is_empty())
    {
        return Err(untrusted());
    }
    let route = match intent.route.ok_or_else(untrusted)? {
        ai_config_capability_intent::Route::Local(_) => {
            json!({
                "oneofKind": "local",
                "local": {},
            })
        }
        ai_config_capability_intent::Route::Cloud(cloud) => {
            let implementation = cloud.implementation.ok_or_else(untrusted)?;
            if implementation.implementation_id.trim().is_empty()
                || implementation.driver_id.trim().is_empty()
                || implementation.driver_dialect.trim().is_empty()
            {
                return Err(untrusted());
            }
            let mut projected = Map::from_iter([(
                "implementation".to_string(),
                json!({
                    "implementationId": implementation.implementation_id,
                    "driverId": implementation.driver_id,
                    "driverDialect": implementation.driver_dialect,
                }),
            )]);
            projected.insert(
                "connectorRef".to_string(),
                JsonValue::String(required_text_value(&cloud.connector_ref)?),
            );
            if let Some(target) = cloud.provider_model_target {
                projected.insert(
                    "providerModelTarget".to_string(),
                    project_proto_struct(target)?,
                );
            }
            json!({ "oneofKind": "cloud", "cloud": projected })
        }
        ai_config_capability_intent::Route::External(external) => {
            json!({
                "oneofKind": "external",
                "external": {
                    "executorRef": required_text_value(&external.executor_ref).map_err(|_| untrusted())?,
                    "targetRef": required_text_value(&external.target_ref).map_err(|_| untrusted())?,
                },
            })
        }
    };
    let mut projected = Map::from_iter([
        (
            "capabilityContract".to_string(),
            JsonValue::String(intent.capability_contract),
        ),
        (
            "requiredFeatures".to_string(),
            JsonValue::Array(
                intent
                    .required_features
                    .into_iter()
                    .map(JsonValue::String)
                    .collect(),
            ),
        ),
        ("route".to_string(), route),
    ]);
    if let Some(defaults) = intent.defaults {
        projected.insert("defaults".to_string(), project_proto_struct(defaults)?);
    }
    Ok(JsonValue::Object(projected))
}

// Options expose the SDK's plain JSON target. Committed portable intent below
// retains its generated Struct representation; the two are distinct contracts.
fn project_target_json(value: ProtoStruct) -> Result<JsonValue, LocalAppOperationError> {
    Ok(JsonValue::Object(
        value
            .fields
            .into_iter()
            .map(|(key, value)| Ok((key, project_target_value(value)?)))
            .collect::<Result<Map<_, _>, LocalAppOperationError>>()?,
    ))
}

fn project_target_value(value: ProtoValue) -> Result<JsonValue, LocalAppOperationError> {
    match value.kind.ok_or_else(untrusted)? {
        ProtoValueKind::NullValue(0) => Ok(JsonValue::Null),
        ProtoValueKind::NumberValue(value) if value.is_finite() => Ok(json!(value)),
        ProtoValueKind::StringValue(value) => Ok(JsonValue::String(value)),
        ProtoValueKind::BoolValue(value) => Ok(JsonValue::Bool(value)),
        ProtoValueKind::StructValue(value) => project_target_json(value),
        ProtoValueKind::ListValue(value) => Ok(JsonValue::Array(
            value
                .values
                .into_iter()
                .map(project_target_value)
                .collect::<Result<Vec<_>, _>>()?,
        )),
        _ => Err(untrusted()),
    }
}

fn project_proto_struct(value: ProtoStruct) -> Result<JsonValue, LocalAppOperationError> {
    let fields = value
        .fields
        .into_iter()
        .map(|(key, value)| Ok((key, project_proto_value(value)?)))
        .collect::<Result<Map<_, _>, LocalAppOperationError>>()?;
    Ok(json!({ "fields": fields }))
}

fn project_proto_value(value: ProtoValue) -> Result<JsonValue, LocalAppOperationError> {
    let kind = match value.kind.ok_or_else(untrusted)? {
        ProtoValueKind::NullValue(0) => json!({ "oneofKind": "nullValue", "nullValue": 0 }),
        ProtoValueKind::NullValue(_) => return Err(untrusted()),
        ProtoValueKind::NumberValue(value) if value.is_finite() => {
            json!({ "oneofKind": "numberValue", "numberValue": value })
        }
        ProtoValueKind::NumberValue(_) => return Err(untrusted()),
        ProtoValueKind::StringValue(value) => {
            json!({ "oneofKind": "stringValue", "stringValue": value })
        }
        ProtoValueKind::BoolValue(value) => {
            json!({ "oneofKind": "boolValue", "boolValue": value })
        }
        ProtoValueKind::StructValue(value) => {
            json!({ "oneofKind": "structValue", "structValue": project_proto_struct(value)? })
        }
        ProtoValueKind::ListValue(value) => {
            let values = value
                .values
                .into_iter()
                .map(project_proto_value)
                .collect::<Result<Vec<_>, _>>()?;
            json!({ "oneofKind": "listValue", "listValue": { "values": values } })
        }
    };
    Ok(json!({ "kind": kind }))
}

fn exact_object<'a>(
    value: &'a JsonValue,
    allowed: &[&str],
    required: &[&str],
) -> Result<&'a Map<String, JsonValue>, LocalAppOperationError> {
    let object = value.as_object().ok_or_else(invalid_payload)?;
    exact_keys(object, allowed, required)?;
    Ok(object)
}

fn exact_keys(
    object: &Map<String, JsonValue>,
    allowed: &[&str],
    required: &[&str],
) -> Result<(), LocalAppOperationError> {
    if object.keys().any(|key| !allowed.contains(&key.as_str()))
        || required.iter().any(|key| !object.contains_key(*key))
    {
        return Err(invalid_payload());
    }
    Ok(())
}

fn required_text(value: Option<&JsonValue>) -> Result<String, LocalAppOperationError> {
    let value = value
        .and_then(JsonValue::as_str)
        .ok_or_else(invalid_payload)?;
    if value.is_empty() || value.trim() != value {
        return Err(invalid_payload());
    }
    Ok(value.to_string())
}

pub(super) fn required_text_value(value: &str) -> Result<String, LocalAppOperationError> {
    if value.is_empty() || value.trim() != value {
        return Err(invalid_payload());
    }
    Ok(value.to_string())
}

fn count_node(budget: &mut usize, depth: usize) -> Result<(), LocalAppOperationError> {
    *budget = budget.saturating_add(1);
    if depth > MAX_JSON_DEPTH || *budget > MAX_JSON_NODES {
        return Err(invalid_payload());
    }
    Ok(())
}

fn invalid_payload() -> LocalAppOperationError {
    LocalAppOperationError::new(LocalAppReasonCode::InvalidPayload, false)
}

fn untrusted() -> LocalAppOperationError {
    LocalAppOperationError::new(LocalAppReasonCode::RuntimeServiceUntrusted, false)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn context_window_needs_a_ready_text_selection_and_exact_token_count() {
        let mut selection = AiConfigEffectiveSelection {
            capability_contract: "text.generate".into(),
            state: AiConfigEffectiveState::Ready as i32, ..Default::default()
        };
        assert!(project_effective_selection(selection.clone()).unwrap().get("contextWindowTokens").is_none());
        selection.context_window_tokens = Some(32768);
        assert!(project_effective_selection(selection.clone()).is_err());
        selection.resource = Some(ai_config_effective_selection::Resource::Local(AiConfigLocalResourceProjection {
            loadout_ref: "test-loadout".into(), label: "Test".into(), capability_contract: "text.generate".into(),
            state: AiConfigEffectiveState::Ready as i32,
            implementation: Some(CapabilityImplementationIdentity { implementation_id: "test".into(), driver_id: "test".into(), driver_dialect: "test".into() }),
            ..Default::default()
        }));
        assert_eq!(project_effective_selection(selection.clone()).unwrap()["contextWindowTokens"], 32768);
        selection.state = AiConfigEffectiveState::Blocked as i32;
        assert!(project_effective_selection(selection.clone()).is_err());
        selection.state = AiConfigEffectiveState::Ready as i32;
        for capacity in [0, 9_007_199_254_740_992] {
            selection.context_window_tokens = Some(capacity);
            assert!(project_effective_selection(selection.clone()).is_err());
        }
    }

    #[test]
    fn text_replay_projection_is_exact_and_owner_free() {
        let base = AiConfigEffectiveSelection {
            capability_contract: "text.generate".into(),
            state: AiConfigEffectiveState::Ready as i32,
            text_replay: Some(crate::generated::TextReplayCompatibility {
                accepted_carriers: vec![crate::generated::TextReplayCarrierFormat {
                    kind: "example.encrypted".into(),
                    version: 1,
                    execution_modes: vec![1, 2],
                }],
            }),
            ..Default::default()
        };
        let value = project_effective_selection(base.clone()).unwrap();
        assert_eq!(
            value["textReplay"]["acceptedCarriers"][0],
            json!({"kind":"example.encrypted", "version":1, "executionModes":["sync","stream"]})
        );
        let mut invalid = base.clone();
        invalid.text_replay.as_mut().unwrap().accepted_carriers[0].version = 0;
        assert!(project_effective_selection(invalid).is_err());
        let mut missing = base;
        missing.text_replay = None;
        assert!(project_effective_selection(missing)
            .unwrap()
            .get("textReplay")
            .is_none());
    }

    #[test]
    fn cloud_options_project_plain_target_json_for_model_selection() {
        let target = ProtoStruct {
            fields: BTreeMap::from([
                (
                    "provider".into(),
                    ProtoValue {
                        kind: Some(ProtoValueKind::StringValue("provider-test".into())),
                    },
                ),
                (
                    "providerModelId".into(),
                    ProtoValue {
                        kind: Some(ProtoValueKind::StringValue("model-1".into())),
                    },
                ),
                (
                    "remoteModelCatalogId".into(),
                    ProtoValue {
                        kind: Some(ProtoValueKind::StringValue("catalog-1".into())),
                    },
                ),
            ]),
        };
        let projected = project_cloud_target(AiConfigCloudTargetProjection {
            connector_ref: "connector-1".into(),
            label: "model-1".into(),
            capability_contract: "text.generate".into(),
            implementation: Some(CapabilityImplementationIdentity {
                implementation_id: "provider-test".into(),
                driver_id: "nimillm".into(),
                driver_dialect: "provider-test".into(),
            }),
            provider_model_target: Some(target),
            state: AiConfigEffectiveState::Ready as i32,
            ..Default::default()
        })
        .unwrap();
        assert_eq!(
            projected["providerModelTarget"],
            json!({"provider":"provider-test", "providerModelId":"model-1", "remoteModelCatalogId":"catalog-1"})
        );
    }
    use crate::generated::{AiConfigAppOwner, AiConfigOwner};

    fn overwrite_response() -> OverwriteAppAiConfigResponse {
        OverwriteAppAiConfigResponse {
            record:None,
            committed: true,
            config: Some(AiConfig {
                owner: Some(AiConfigOwner {
                    owner: Some(ai_config_owner::Owner::App(AiConfigAppOwner {
                        app_id: "app.example".to_string(),
                    })),
                }),
                capabilities: vec![],
            }),
            revision: "r2".to_string(),
            reason_code: ReasonCode::Unspecified as i32,
        }
    }

    #[test]
    fn overwrite_acknowledgement_preserves_the_public_committed_and_conflict_shapes() {
        let response = overwrite_response();
        let config = project_config(response.config.clone().unwrap()).unwrap();
        assert_eq!(
            project_overwrite_response(response).unwrap(),
            json!({"outcome": "committed", "config": config, "revision": "r2"}),
        );
        let conflict = OverwriteAppAiConfigResponse {
            committed: false,
            reason_code: ReasonCode::AiConfigRevisionConflict as i32,
            ..overwrite_response()
        };
        assert_eq!(
            project_overwrite_response(conflict).unwrap(),
            json!({
                "outcome": "conflict", "config": config, "revision": "r2",
                "reasonCode": "AI_CONFIG_REVISION_CONFLICT",
            }),
        );
    }

    #[test]
    fn overwrite_acknowledgement_rejects_contradictory_or_incomplete_results() {
        for response in [
            OverwriteAppAiConfigResponse {
                reason_code: ReasonCode::AiConfigRevisionConflict as i32,
                ..overwrite_response()
            },
            OverwriteAppAiConfigResponse {
                config: None,
                ..overwrite_response()
            },
            OverwriteAppAiConfigResponse {
                revision: String::new(),
                ..overwrite_response()
            },
            OverwriteAppAiConfigResponse {
                committed: false,
                ..overwrite_response()
            },
        ] {
            assert!(project_overwrite_response(response).is_err());
        }
    }

    #[test]
    fn capability_round_trip_preserves_local_and_cloud_intent_without_owner_input() {
        let source = json!([
            {
                "capabilityContract": "text.generate",
                "requiredFeatures": ["input.image"],
                "defaults": {
                    "fields": {
                        "temperature": {
                            "kind": { "oneofKind": "numberValue", "numberValue": 0.7 }
                        }
                    }
                },
                "route": {
                    "oneofKind": "local",
                    "local": {}
                }
            },
            {
                "capabilityContract": "image.generate",
                "requiredFeatures": [],
                "route": {
                    "oneofKind": "cloud",
                    "cloud": {
                        "connectorRef": "connector-dashscope",
                        "implementation": {
                            "implementationId": "dashscope.image",
                            "driverId": "dashscope",
                            "driverDialect": "v1"
                        },
                        "providerModelTarget": {
                            "fields": {
                                "provider": { "kind": { "oneofKind": "stringValue", "stringValue": "dashscope" } },
                                "providerModelId": { "kind": { "oneofKind": "stringValue", "stringValue": "wanx-v1" } },
                                "remoteModelCatalogId": { "kind": { "oneofKind": "stringValue", "stringValue": "catalog-wanx-v1" } }
                            }
                        },
                    }
                }
            }
        ]);
        let capabilities = parse_capabilities(source.clone()).unwrap();
        let projected = project_config(AiConfig {
            owner: Some(AiConfigOwner {
                owner: Some(ai_config_owner::Owner::App(AiConfigAppOwner {
                    app_id: "app.example".to_string(),
                })),
            }),
            capabilities,
        })
        .unwrap();
        assert_eq!(projected["capabilities"], source);
        assert_eq!(projected["owner"]["owner"]["app"]["appId"], "app.example");
    }

    #[test]
    fn local_loadout_option_projects_the_exact_safe_reference() {
        let projected = project_local_resource(AiConfigLocalResourceProjection {
            loadout_ref: "loadout-text".to_string(),
            label: "Gemma 4".to_string(),
            capability_contract: "text.generate".to_string(),
            implementation: Some(CapabilityImplementationIdentity {
                implementation_id: "gemma4".to_string(),
                driver_id: "nimi.local".to_string(),
                driver_dialect: "mlx".to_string(),
            }),
            implementation_supported_features: vec!["input.image".to_string()],
            configured_features: vec!["input.image".to_string()],
            reference_audio_input: None,
            music_input: None,
            speech_input: None,
            text_behaviors: vec![TextBehaviorCapabilityProjection {
                kind: TextBehaviorKind::ToolUse as i32,
                implementation_supported: false,
                configuration_state: TextBehaviorConfigurationState::Unavailable as i32,
                reasons: vec![LocalCapabilityReason::TextBehaviorUnavailable as i32],
                implementation_tool_use: None,
                configured_tool_use: None,
            }],
            state: AiConfigEffectiveState::Ready as i32,
            reasons: vec![],
        })
        .unwrap();
        assert_eq!(projected["loadoutRef"], "loadout-text");
        assert_eq!(projected["label"], "Gemma 4");
        assert_eq!(projected["state"], "ready");
        assert_eq!(
            projected["implementationSupportedFeatures"],
            json!(["input.image"])
        );
        assert_eq!(projected["configuredFeatures"], json!(["input.image"]));
        assert_eq!(projected["textBehaviors"][0]["kind"], "tool-use");
    }

    #[test]
    fn voice_reference_input_is_bounded_and_not_inferred() {
        let input = crate::generated::VoiceReferenceInputCapabilities {
            supports_bytes: false,
            supports_uri: true,
            text_mode: "unsupported".into(),
            mime_types: vec!["audio/wav".into()],
        };
        let output = project_reference_audio_input(input.clone()).unwrap();
        assert_eq!(
            output,
            json!({"supportsBytes":false,"supportsUri":true,"textMode":"unsupported","mimeTypes":["audio/wav"]})
        );
        let mut bad = input.clone();
        bad.text_mode = "auto".into();
        assert!(project_reference_audio_input(bad).is_err());
        let mut bad = input.clone();
        bad.supports_uri = false;
        assert!(project_reference_audio_input(bad).is_err());
        let mut bad = input;
        bad.mime_types = vec!["audio/wav".into(); 17];
        assert!(project_reference_audio_input(bad).is_err());
    }

    #[test]
    fn app_preset_voice_option_projects_only_safe_selection_fields() {
        let projected = project_preset_voice(AppAiConfigPresetVoiceOption {
            voice_id: "serena".to_string(),
            name: "Serena".to_string(),
            supported_langs: vec!["en".to_string(), "zh".to_string()],
        })
        .unwrap();
        assert_eq!(
            projected,
            json!({
                "voiceId": "serena",
                "name": "Serena",
                "supportedLangs": ["en", "zh"],
            })
        );
    }

    #[test]
    fn capability_input_rejects_owner_injection() {
        let error = parse_capabilities(json!([{
            "capabilityContract": "text.generate",
            "requiredFeatures": [],
            "route": { "oneofKind": "local", "local": {} },
            "owner": { "appId": "forged" }
        }]))
        .unwrap_err();
        assert_eq!(error.reason_code(), LocalAppReasonCode::InvalidPayload);
    }

    #[test]
    fn capability_round_trip_preserves_external_intent_and_rejects_extra_keys() {
        let source = json!([
            {
                "capabilityContract": "image.generate",
                "requiredFeatures": ["input.image"],
                "route": {
                    "oneofKind": "external",
                    "external": {
                        "executorRef": "exec-comfy-local",
                        "targetRef": "target-sdxl"
                    }
                }
            }
        ]);
        let capabilities = parse_capabilities(source.clone()).unwrap();
        let projected = project_config(AiConfig {
            owner: Some(AiConfigOwner {
                owner: Some(ai_config_owner::Owner::App(AiConfigAppOwner {
                    app_id: "app.example".to_string(),
                })),
            }),
            capabilities,
        })
        .unwrap();
        assert_eq!(projected["capabilities"], source);

        for invalid in [
            json!([{
                "capabilityContract": "image.generate",
                "requiredFeatures": [],
                "route": {
                    "oneofKind": "external",
                    "external": {
                        "executorRef": "exec-1",
                        "targetRef": "target-1",
                        "baseUrl": "http://127.0.0.1:8188"
                    }
                }
            }]),
            json!([{
                "capabilityContract": "image.generate",
                "requiredFeatures": [],
                "route": {
                    "oneofKind": "external",
                    "external": {
                        "executorRef": "",
                        "targetRef": "target-1"
                    }
                }
            }]),
        ] {
            let error = parse_capabilities(invalid).unwrap_err();
            assert_eq!(error.reason_code(), LocalAppReasonCode::InvalidPayload);
        }
    }

    #[test]
    fn external_executor_target_and_effective_selection_project_safe_fields_only() {
        let executor = AiConfigExternalExecutorProjection {
            executor_ref: "exec-ollama-1".into(),
            display_name: "Local Ollama".into(),
            adapter_kind: ExternalExecutorAdapterKind::Ollama as i32,
            locality: ExternalExecutorLocality::SameHost as i32,
            state: AiConfigEffectiveState::Ready as i32,
            reasons: vec![],
        };
        let target = AiConfigExternalTargetProjection {
            executor_ref: "exec-ollama-1".into(),
            target_ref: "qwen3:8b".into(),
            display_name: "Qwen 3 8B".into(),
            capability_contract: "text.generate".into(),
            adapter_kind: ExternalExecutorAdapterKind::Ollama as i32,
            locality: ExternalExecutorLocality::SameHost as i32,
            supported_features: vec![],
            state: AiConfigEffectiveState::Ready as i32,
            reasons: vec![],
            content_sha256: "sha256:abc123".into(),
            model_name: "qwen3:8b".into(),
            context_length: Some(32768),
            embedding_dimensions: None,
            text_behaviors: vec![],
        };
        let projected_executor = project_external_executor(executor.clone()).unwrap();
        assert_eq!(
            projected_executor,
            json!({
                "executorRef": "exec-ollama-1",
                "displayName": "Local Ollama",
                "adapterKind": "ollama",
                "locality": "same_host",
                "state": "ready",
                "reasons": [],
            })
        );
        let projected_target = project_external_target(target.clone()).unwrap();
        assert_eq!(
            projected_target,
            json!({
                "executorRef": "exec-ollama-1",
                "targetRef": "qwen3:8b",
                "displayName": "Qwen 3 8B",
                "capabilityContract": "text.generate",
                "adapterKind": "ollama",
                "locality": "same_host",
                "supportedFeatures": [],
                "state": "ready",
                "reasons": [],
                "contentSha256": "sha256:abc123",
                "modelName": "qwen3:8b",
                "contextLength": 32768,
            })
        );
        assert!(projected_target.get("embeddingDimensions").is_none());
        assert!(projected_target.get("textBehaviors").is_none());

        let selection = project_effective_selection(AiConfigEffectiveSelection {
            capability_contract: "text.generate".into(),
            state: AiConfigEffectiveState::Ready as i32,
            resource: Some(ai_config_effective_selection::Resource::External(
                crate::generated::AiConfigExternalResourceProjection {
                    executor: Some(executor.clone()),
                    target: Some(target.clone()),
                },
            )),
            ..Default::default()
        })
        .unwrap();
        assert_eq!(selection["resource"]["oneofKind"], "external");
        assert_eq!(selection["resource"]["external"]["executor"], projected_executor);
        assert_eq!(selection["resource"]["external"]["target"], projected_target);

        let mut bad_adapter = executor.clone();
        bad_adapter.adapter_kind = ExternalExecutorAdapterKind::Unspecified as i32;
        assert!(project_external_executor(bad_adapter).is_err());

        let mut bad_locality = executor;
        bad_locality.locality = ExternalExecutorLocality::Unspecified as i32;
        assert!(project_external_executor(bad_locality).is_err());

        let mut bad_context = target;
        bad_context.context_length = Some(0);
        assert!(project_external_target(bad_context).is_err());
    }
}

// @nimi-authority: rule.nimi.runtime.ai-provider.voice-reference-input-projection
fn project_reference_audio_input(
    value: crate::generated::VoiceReferenceInputCapabilities,
) -> Result<JsonValue, LocalAppOperationError> {
    if (!value.supports_bytes && !value.supports_uri)
        || !matches!(
            value.text_mode.as_str(),
            "unsupported" | "optional" | "required"
        )
        || value.mime_types.len() > 16
        || value
            .mime_types
            .iter()
            .any(|m| m.is_empty() || m.len() > 64 || m.trim() != m)
    {
        return Err(untrusted());
    }
    Ok(
        json!({"supportsBytes":value.supports_bytes, "supportsUri":value.supports_uri,"textMode":value.text_mode,"mimeTypes":value.mime_types}),
    )
}
