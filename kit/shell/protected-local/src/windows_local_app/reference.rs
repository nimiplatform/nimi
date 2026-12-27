use std::collections::HashSet;

use tonic::transport::Channel;
use url::Url;

use crate::generated::ListLocalAppAgentReferencesRequest;
use crate::{LocalAppAgentReference, LocalAppOperationError};

use super::untrusted;

const AGENT_HANDLE_PREFIX: &str = "agent_ref_";
const MAX_DISPLAY_NAME_BYTES: usize = 256;
const MAX_AVATAR_URL_BYTES: usize = 2048;

pub(super) async fn introduction(channel: Channel, request: crate::LocalAppAgentHandleRequest) -> Result<serde_json::Value, LocalAppOperationError> {
    if !safe_handle(&request.agent_handle) { return Err(super::invalid_payload()); }
    let value = crate::grpc_limits::runtime_agent_client(channel)
        .get_local_app_agent_introduction(crate::generated::GetLocalAppAgentIntroductionRequest { agent_handle: request.agent_handle })
        .await.map_err(crate::grpc_status::local_app_error_from_status)?.into_inner().introduction.ok_or_else(untrusted)?;
    for (text, limit) in [(&value.world_name, 256), (&value.era, 256), (&value.role, 256), (&value.greeting, 4096)] {
        if text.as_deref().is_some_and(|v| !introduction_text(v, limit)) { return Err(untrusted()); }
    }
    for url in [&value.reference_image_url, &value.voice_preview_url] {
        if url.as_deref().is_some_and(|v| !safe_avatar_url(v)) { return Err(untrusted()); }
    }
    if value.voice_sample_url.as_deref().is_some_and(|v| !safe_original_url(v, value.voice_sample_content_hash.as_deref())) { return Err(untrusted()); }
    if value.voice_sample_content_hash.as_deref().is_some_and(|v| v.len() != 64 || !v.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b)) || value.voice_sample_url.is_none()) { return Err(untrusted()); }
    if value.voice_sample_mime_type.as_deref().is_some_and(|v| !v.starts_with("audio/") || !introduction_text(v,128) || value.voice_sample_url.is_none()) { return Err(untrusted()); }
    if value.voice_sample_duration_seconds.is_some_and(|v| !v.is_finite() || v <= 0.0 || (value.voice_sample_url.is_none() && value.voice_preview_url.is_none())) || value.question_topics.len() > 16 { return Err(untrusted()); }
    let topics = value.question_topics.into_iter().map(|topic| {
        let kind = match topic.kind { 1 => "role", 2 => "work", 3 => "relationship", 4 => "topic", _ => return Err(untrusted()) };
        if !introduction_text(&topic.text, 256) { return Err(untrusted()); }
        Ok(serde_json::json!({"kind": kind, "text": topic.text}))
    }).collect::<Result<Vec<_>, LocalAppOperationError>>()?;
    Ok(serde_json::json!({"worldName": value.world_name, "era": value.era, "role": value.role, "greeting": value.greeting,
        "referenceImageUrl": value.reference_image_url, "voiceSampleUrl": value.voice_sample_url, "voicePreviewUrl": value.voice_preview_url, "voiceSampleContentHash": value.voice_sample_content_hash, "voiceSampleMimeType": value.voice_sample_mime_type, "voiceSampleDurationSeconds": value.voice_sample_duration_seconds, "questionTopics": topics}))
}

fn introduction_text(value: &str, limit: usize) -> bool {
    !value.is_empty() && value.trim() == value && value.len() <= limit && !value.chars().any(|c| c.is_control() && c != '\n' && c != '\t')
}

pub(super) async fn list(
    channel: Channel,
) -> Result<Vec<LocalAppAgentReference>, LocalAppOperationError> {
    let response = crate::grpc_limits::runtime_agent_client(channel)
        .list_local_app_agent_references(ListLocalAppAgentReferencesRequest::default())
        .await
        .map_err(crate::grpc_status::local_app_error_from_status)?
        .into_inner();
    let mut handles = HashSet::with_capacity(response.references.len());
    response
        .references
        .into_iter()
        .map(|reference| {
            if !safe_handle(&reference.agent_handle)
                || !(reference.agent_binding.starts_with("agent_binding_")
                    && safe_handle(&reference.agent_binding.replacen("agent_binding_", "agent_ref_", 1)))
                || !safe_display_name(&reference.display_name)
                || !handles.insert(reference.agent_handle.clone())
                || reference
                    .avatar_url
                    .as_deref()
                    .is_some_and(|value| !safe_avatar_url(value))
            {
                return Err(untrusted());
            }
            if !reference.activity_agent_ref.starts_with("agr_") || reference.activity_agent_ref.len() > 64 { return Err(untrusted()); }
            Ok(LocalAppAgentReference {
                agent_handle: reference.agent_handle,
                agent_binding: reference.agent_binding,
                activity_agent_ref: reference.activity_agent_ref,
                display_name: reference.display_name,
                avatar_url: reference.avatar_url,
            })
        })
        .collect()
}

fn safe_handle(value: &str) -> bool {
    value.starts_with(AGENT_HANDLE_PREFIX)
        && value.len() == AGENT_HANDLE_PREFIX.len() + 43
        && value
            .bytes()
            .skip(AGENT_HANDLE_PREFIX.len())
            .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-' || byte == b'_')
}

fn safe_display_name(value: &str) -> bool {
    !value.is_empty()
        && value.trim() == value
        && value.len() <= MAX_DISPLAY_NAME_BYTES
        && !value.chars().any(char::is_control)
}

fn safe_avatar_url(value: &str) -> bool {
    if value.is_empty()
        || value.trim() != value
        || value.len() > MAX_AVATAR_URL_BYTES
        || value.chars().any(char::is_control)
    {
        return false;
    }
    let Ok(parsed) = Url::parse(value) else {
        return false;
    };
    parsed.scheme() == "https"
        && parsed.username().is_empty()
        && parsed.password().is_none()
        && parsed.query().is_none()
        && parsed.fragment().is_none()
        && parsed.port_or_known_default() == Some(443)
        && parsed.host_str().is_some_and(|host| {
            let host = host.trim_end_matches('.').to_ascii_lowercase();
            host != "localhost"
                && !host.ends_with(".localhost")
                && !host.ends_with(".local")
                && !host.ends_with(".internal")
                && host.parse::<std::net::IpAddr>().is_err()
        })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reference_projection_rejects_identity_and_credential_shaped_urls() {
        assert!(safe_handle(
            "agent_ref_AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"
        ));
        assert!(!safe_handle("local-agent-private"));
        assert!(safe_avatar_url("https://cdn.nimi.ai/avatar.webp"));
        for value in [
            "https://cdn.nimi.ai/avatar?token=private",
            "https://user:secret@cdn.nimi.ai/avatar", // pragma: allowlist secret
            "http://127.0.0.1:3002/avatar",
            "file:///Users/private/avatar.png",
        ] {
            assert!(!safe_avatar_url(value), "{value}");
        }
    }
}

fn safe_original_url(value: &str, content_hash: Option<&str>) -> bool {
    if safe_avatar_url(value) { return true; }
    if value.len() > MAX_AVATAR_URL_BYTES { return false; }
    let (Some(hash), Ok(mut url)) = (content_hash, Url::parse(value)) else { return false; };
    let parts: Vec<_> = url.path().trim_start_matches('/').split('/').collect();
    if parts.len() != 5 || parts[0] != "m" || parts[2] != hash || parts[3] != "v1" || parts[4] != "original.bin" { return false; }
    let pairs: Vec<_> = url.query_pairs().collect();
    if pairs.len() != 1 || pairs[0].0 != "grant" { return false; }
    let token: Vec<_> = pairs[0].1.split('.').collect();
    if token.len() != 2 || token[1].len() != 43 || token.iter().any(|p| p.is_empty() || !p.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')) { return false; }
    url.set_query(None); safe_avatar_url(url.as_str())
}
