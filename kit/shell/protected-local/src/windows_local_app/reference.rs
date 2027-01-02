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
    if value.reference_image_url.as_deref().is_some_and(|v| !safe_avatar_url(v))
        || value.voice_preview_url.as_deref().is_some_and(|v| {
            !local_rendition(v, &["audio/mpeg"]) && !media_url(v).is_some_and(|url| url.query().is_none())
        })
    {
        return Err(untrusted());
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

fn local_rendition(value: &str, kinds: &[&str]) -> bool {
    use base64::Engine;
    let Some((kind, body)) = value.strip_prefix("data:").and_then(|v| v.split_once(";base64,")) else {
        return false;
    };
    kinds.contains(&kind) && !body.is_empty() && value.len() <= 12 * 1024 * 1024
        && base64::engine::general_purpose::STANDARD.decode(body).is_ok()
}

fn safe_avatar_url(value: &str) -> bool {
    local_rendition(value, &["image/webp", "image/jpeg", "image/png"])
        || media_url(value).is_some_and(|url| url.query().is_none())
}

fn media_url(value: &str) -> Option<Url> {
    if value.is_empty()
        || value.trim() != value
        || value.len() > MAX_AVATAR_URL_BYTES
        || value.chars().any(char::is_control)
    {
        return None;
    }
    let parsed = Url::parse(value).ok()?;
    let url::Host::Domain(host) = parsed.host()? else {
        return None;
    };
    let host = host.trim_end_matches('.');
    (parsed.scheme() == "https"
        && parsed.username().is_empty()
        && parsed.password().is_none()
        && parsed.fragment().is_none()
        && parsed.port_or_known_default() == Some(443)
        && !host.is_empty()
        && host != "localhost"
        && !host.ends_with(".localhost")
        && !host.ends_with(".local")
        && !host.ends_with(".internal"))
        .then_some(parsed)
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
        assert!(safe_avatar_url("data:image/webp;base64,UklGRg=="));
        assert!(!safe_avatar_url("data:audio/mpeg;base64,SUQz"));
        assert!(!safe_avatar_url("data:image/svg+xml;base64,PHN2Zz4="));
        assert!(!safe_avatar_url("data:image/png;base64,??"));
        assert!(local_rendition("data:audio/mpeg;base64,SUQz", &["audio/mpeg"]));
        assert!(!safe_original_url("data:audio/mpeg;base64,SUQz", None));
        for value in [
            "https://cdn.nimi.ai/avatar?token=private",
            "https://user:secret@cdn.nimi.ai/avatar", // pragma: allowlist secret
            "http://127.0.0.1:3002/avatar",
            "https://[::1]/avatar",
            "file:///Users/private/avatar.png",
        ] {
            assert!(!safe_avatar_url(value), "{value}");
        }
    }

    #[test]
    fn introduction_original_url_accepts_policy_versions_and_keeps_grant_constraints() {
        let hash = "a".repeat(64);
        let grant = format!("e30.{}", "A".repeat(43));
        let original = |version: &str| {
            format!("https://assets.example.test/m/voice-1/{hash}/{version}/original.bin?grant={grant}")
        };
        for version in ["v2", "v1", "v10", &format!("v{}", "9".repeat(31))] {
            assert!(safe_original_url(&original(version), Some(&hash)), "{version}");
        }
        for version in ["v", "v0", "v02", "v-1", "V2", "v2x", "v２", &format!("v{}", "9".repeat(32))] {
            assert!(!safe_original_url(&original(version), Some(&hash)), "{version}");
        }
        let url = original("v2");
        assert!(!safe_avatar_url(&url));
        assert!(!safe_original_url(&url, Some(&"b".repeat(64))));
        assert!(!safe_original_url(&format!("{url}&extra=1"), Some(&hash)));
        for invalid in [
            url.replace("/voice-1/", "//"),
            url.replace("/v2/", "//v2/"),
            url.replace("/v2/", "/v\n2/"),
            url.replace("/m/", "//m/"),
            url.replace("original.bin?", "original.bin/?"),
            url.replace("assets.example.test", "[::1]"),
            url.replace("voice-1", &"x".repeat(129)),
        ] {
            assert!(!safe_original_url(&invalid, Some(&hash)), "{invalid}");
        }
    }
}

fn valid_policy_version(value: &str) -> bool {
    value.len() <= 32
        && matches!(value.as_bytes(), [b'v', b'1'..=b'9', rest @ ..] if rest.iter().all(u8::is_ascii_digit))
}

fn safe_original_url(value: &str, content_hash: Option<&str>) -> bool {
    let Some(url) = media_url(value) else {
        return false;
    };
    if url.query().is_none() {
        return true;
    }
    let parts: Vec<_> = url.path().split('/').collect();
    let ["", "m", resource, content, version, "original.bin"] = parts.as_slice() else {
        return false;
    };
    if !(1..=128).contains(&resource.len())
        || !resource.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
        || Some(*content) != content_hash
        || !valid_policy_version(version)
    {
        return false;
    }
    let pairs: Vec<_> = url.query_pairs().collect();
    if pairs.len() != 1 || pairs[0].0 != "grant" {
        return false;
    }
    let token: Vec<_> = pairs[0].1.split('.').collect();
    token.len() == 2 && token[1].len() == 43 && token.iter().all(|part| {
        !part.is_empty() && part.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
    })
}
