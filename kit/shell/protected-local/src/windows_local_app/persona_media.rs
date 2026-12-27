use super::{invalid_payload, untrusted};
use crate::generated::{
    GetLocalAppPersonaReadinessRequest, InspectLocalAppPersonaMediaRequest,
    LocalAppPersonaMediaReceipt, SetLocalAppPersonaMediaAccessRequest,
    StoreLocalAppPersonaMediaRequest,
};
use crate::grpc_limits::runtime_app_client;
use crate::grpc_status::local_app_error_from_status;
use crate::LocalAppOperationError;
use serde::Deserialize;
use serde_json::{json, Value};
use tonic::transport::Channel;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Media {
    persona_character_id: String,
    base_content_hash: String,
    base_content_revision: u32,
    role: String,
    relative_path: String,
    media_type: String,
    size_bytes: u32,
    sha256: String,
    request_id: String,
    resource_id: Option<String>,
    action: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Target {
    persona_character_id: String,
    base_content_hash: String,
    base_content_revision: u32,
    role: String,
    resource_id: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Access {
    persona_character_id: String,
    base_content_hash: String,
    base_content_revision: u32,
    role: String,
    resource_id: String,
    sha256: String,
    expected_access: String,
    expected_publication_generation: i32,
    delivery_access: String,
    confirmed: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Work {
    persona_character_id: String,
}

fn receipt(
    r: LocalAppPersonaMediaReceipt,
    role: &str,
    id: Option<&str>,
    hash: Option<&str>,
) -> Result<Value, LocalAppOperationError> {
    if r.role != role
        || r.resource_id.is_empty()
        || id.is_some_and(|id| id != r.resource_id)
        || hash.is_some_and(|hash| hash != r.sha256)
        || !matches!(r.delivery_access.as_str(), "SIGNED" | "PUBLIC")
        || (r.ready && r.delivery_state != "READY")
        || !matches!(
            (r.ready, r.publication_generation),
            (true, Some(1..)) | (false, None)
        )
        || r.size_bytes == 0
        || r.size_bytes > 32 * 1024 * 1024
    {
        return Err(untrusted());
    }
    Ok(json!({
        "resourceId": r.resource_id, "role": r.role, "ready": r.ready, "sha256": r.sha256,
        "deliveryAccess": r.delivery_access, "deliveryState": r.delivery_state, "uploadState": r.upload_state,
        "failureCode": r.failure_code, "expiresAt": r.expires_at,"revocationNotBefore":r.revocation_not_before,
        "publicationGeneration": r.publication_generation,
        "putConfirmed": r.put_confirmed, "mediaType":r.media_type, "sizeBytes":r.size_bytes,
    }))
}

pub(super) async fn store(channel: Channel, input: Value) -> Result<Value, LocalAppOperationError> {
    let input: Media = serde_json::from_value(input).map_err(|_| invalid_payload())?;
    let response = runtime_app_client(channel)
        .store_local_app_persona_media(StoreLocalAppPersonaMediaRequest {
            persona_character_id: input.persona_character_id,
            base_content_hash: input.base_content_hash,
            base_content_revision: input.base_content_revision,
            role: input.role.clone(),
            relative_path: input.relative_path,
            media_type: input.media_type,
            size_bytes: input.size_bytes,
            sha256: input.sha256.clone(),
            request_id: input.request_id,
            resource_id: input.resource_id.clone().unwrap_or_default(),
            action: input.action,
        })
        .await
        .map_err(local_app_error_from_status)?
        .into_inner()
        .receipt
        .ok_or_else(untrusted)?;
    receipt(
        response,
        &input.role,
        input.resource_id.as_deref(),
        Some(&input.sha256),
    )
}

pub(super) async fn inspect(
    channel: Channel,
    input: Value,
) -> Result<Value, LocalAppOperationError> {
    let input: Target = serde_json::from_value(input).map_err(|_| invalid_payload())?;
    let response = runtime_app_client(channel)
        .inspect_local_app_persona_media(InspectLocalAppPersonaMediaRequest {
            persona_character_id: input.persona_character_id,
            base_content_hash: input.base_content_hash,
            base_content_revision: input.base_content_revision,
            role: input.role.clone(),
            resource_id: input.resource_id.clone(),
        })
        .await
        .map_err(local_app_error_from_status)?
        .into_inner()
        .receipt
        .ok_or_else(untrusted)?;
    receipt(response, &input.role, Some(&input.resource_id), None)
}

fn confirmed_access(input: Value) -> Result<Access, LocalAppOperationError> {
    let input: Access = serde_json::from_value(input).map_err(|_| invalid_payload())?;
    if !input.confirmed
        || input.expected_publication_generation < 1
        || !matches!(input.expected_access.as_str(), "PUBLIC" | "SIGNED")
        || !matches!(input.delivery_access.as_str(), "PUBLIC" | "SIGNED")
    {
        return Err(invalid_payload());
    }
    Ok(input)
}

pub(super) async fn access(
    channel: Channel,
    input: Value,
) -> Result<Value, LocalAppOperationError> {
    let input = confirmed_access(input)?;
    let response = runtime_app_client(channel)
        .set_local_app_persona_media_access(SetLocalAppPersonaMediaAccessRequest {
            persona_character_id: input.persona_character_id,
            base_content_hash: input.base_content_hash,
            base_content_revision: input.base_content_revision,
            role: input.role.clone(),
            resource_id: input.resource_id.clone(),
            sha256: input.sha256.clone(),
            expected_access: input.expected_access,
            expected_publication_generation: input.expected_publication_generation,
            delivery_access: input.delivery_access.clone(),
            confirmed: input.confirmed,
        })
        .await
        .map_err(local_app_error_from_status)?
        .into_inner()
        .receipt
        .ok_or_else(untrusted)?;
    if response.delivery_access != input.delivery_access {
        return Err(untrusted());
    }
    receipt(
        response,
        &input.role,
        Some(&input.resource_id),
        Some(&input.sha256),
    )
}

pub(super) async fn readiness(
    channel: Channel,
    input: Value,
) -> Result<Value, LocalAppOperationError> {
    let input: Work = serde_json::from_value(input).map_err(|_| invalid_payload())?;
    let response = runtime_app_client(channel)
        .get_local_app_persona_readiness(GetLocalAppPersonaReadinessRequest {
            persona_character_id: input.persona_character_id.clone(),
        })
        .await
        .map_err(local_app_error_from_status)?
        .into_inner();
    if response.persona_character_id != input.persona_character_id
        || response.world_id.is_empty()
        || response.public_media_issues.len() > 4096
    {
        return Err(untrusted());
    }
    let issues: Vec<Value> = response
        .public_media_issues
        .iter()
        .map(|issue| json!({"path":issue.path,"refId":issue.ref_id,"code":issue.code}))
        .collect();
    Ok(
        json!({"personaCharacterId":response.persona_character_id, "worldId":response.world_id,
        "contentHash":response.content_hash,"contentRevision":response.content_revision,"sourceHash":response.source_hash,
        "validityStatus":response.validity_status,"coverageStatus":response.coverage_status,"publicMediaIssues":issues,
        "discoveryBlockers":response.discovery_blockers,"packetBlockers":response.packet_blockers}),
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn access_requires_the_reviewed_positive_generation_in_both_directions() {
        let mut edit = json!({
            "personaCharacterId": "persona", "baseContentHash": "a".repeat(64), "baseContentRevision": 0,
            "role":"voiceSample", "resourceId":"sample", "sha256":format!("sha256:{}", "b".repeat(64)),
            "expectedAccess":"PUBLIC", "deliveryAccess":"SIGNED", "confirmed":true
        });
        assert!(confirmed_access(edit.clone()).is_err());
        for invalid in [
            json!(0),
            json!(-1),
            json!(2_147_483_648_u64),
            json!(1.1),
            json!("1"),
            Value::Null,
        ] {
            edit["expectedPublicationGeneration"] = invalid;
            assert!(confirmed_access(edit.clone()).is_err());
        }
        for generation in [1, i32::MAX] {
            edit["expectedPublicationGeneration"] = json!(generation);
            assert_eq!(
                confirmed_access(edit.clone())
                    .unwrap()
                    .expected_publication_generation,
                generation
            );
            edit["expectedAccess"] = json!("SIGNED");
            edit["deliveryAccess"] = json!("PUBLIC");
        }
        edit["confirmed"] = json!(false);
        assert!(confirmed_access(edit).is_err());
    }

    #[test]
    fn pending_receipts_have_no_generation_for_confirmation() {
        let mut r = LocalAppPersonaMediaReceipt {
            resource_id: "id".into(),
            role: "avatar".into(),
            delivery_access: "SIGNED".into(),
            delivery_state: "PUBLISHING".into(),
            size_bytes: 9,
            ..Default::default()
        };
        let read = |r| receipt(r, "avatar", Some("id"), None);
        assert!(read(r.clone()).unwrap()["publicationGeneration"].is_null());
        r.publication_generation = Some(3);
        assert!(read(r.clone()).is_err());
        r.ready = true;
        r.delivery_state = "READY".into();
        assert_eq!(read(r.clone()).unwrap()["publicationGeneration"], 3);
        r.publication_generation = None;
        assert!(read(r).is_err());
    }
}
