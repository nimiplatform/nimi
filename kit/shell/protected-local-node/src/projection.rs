use super::*;
#[cfg(not(any(
    feature = "macos-source-local-development",
    feature = "windows-source-local-development"
)))]
use nimi_shell_protected_local::RuntimeServiceActionOutcome;

pub(super) fn project_session_status(status: LocalAppSessionStatus) -> JsonValue {
    let current_user_state = if status.current_user.value.is_some() {
        "ready"
    } else {
        "unavailable"
    };
    json!({
        "state": status.state.as_str(),
        "reasonCode": status.reason_code.as_str(),
        "retryable": status.retryable,
        "features": {
            "modelSettings": status.features.model_settings,
            "localAgents": status.features.local_agents,
            "agentManagement": status.features.agent_management,
        },
        "currentUser": {
            "state": current_user_state,
            "value": status.current_user.value.map(|value| json!({
                "handle": value.handle,
                "displayName": value.display_name,
                "avatarUrl": value.avatar_url,
            })),
            "reasonCode": status.current_user.reason_code.as_str(),
            "retryable": status.current_user.retryable,
        },
    })
}

pub(super) fn project_account_projection(projection: DesktopAccountProjection) -> JsonValue {
    json!({
        "accountId": projection.account_id,
        "displayName": projection.display_name,
        "realmEnvironmentId": projection.realm_environment_id,
    })
}

pub(super) fn project_account_session_status(
    status: nimi_shell_protected_local::DesktopAccountSessionStatus,
) -> JsonValue {
    json!({
        "sequence": status.sequence.to_string(),
        "state": status.state.as_str(),
        "authorizationRevision": status.authorization_revision,
        "deletedOwner": status.deleted_owner,
        "reasonCode": status.reason_code,
        "accountReasonCode": status.account_reason_code,
        "accountProjection": status.account_projection.map(project_account_projection),
        "auditDiagnostic": status.audit_diagnostic.map(project_account_audit),
    })
}

pub(super) fn project_account_session_event(event: DesktopAccountSessionEvent) -> JsonValue {
    json!({
        "auditDiagnostic": event.audit_diagnostic.map(project_account_audit),
        "sequence": event.sequence.to_string(),
        "deliveryKind": event.delivery_kind.as_str(),
        "state": event.state.as_str(),
        "authorizationRevision": event.authorization_revision,
        "deletedOwner": event.deleted_owner,
        "reasonCode": event.reason_code,
        "accountReasonCode": event.account_reason_code,
        "accountProjection": event.account_projection.map(project_account_projection),
        "replayTruncated": event.replay_truncated,
    })
}

pub(super) fn project_account_begin_login(response: DesktopAccountBeginLoginResponse) -> JsonValue {
    json!({
        "auditDiagnostic": response.audit_diagnostic.map(project_account_audit),
        "accepted": response.accepted,
        "loginAttemptId": response.login_attempt_id,
        "oauthAuthorizationUrl": response.oauth_authorization_url,
        "callbackOrigin": response.callback_origin,
        "state": response.state,
        "nonce": response.nonce,
        "reasonCode": response.reason_code,
        "accountReasonCode": response.account_reason_code,
        "productionInert": response.production_inert,
    })
}

pub(super) fn project_account_mutation(response: DesktopAccountMutationResponse) -> JsonValue {
    json!({
        "auditDiagnostic": response.audit_diagnostic.map(project_account_audit),
        "accepted": response.accepted,
        "state": response.state,
        "accountProjection": response.account_projection.map(project_account_projection),
        "reasonCode": response.reason_code,
        "accountReasonCode": response.account_reason_code,
        "productionInert": response.production_inert,
    })
}

pub(super) fn project_account_realm_unary(response: DesktopAccountRealmUnaryResponse) -> JsonValue {
    json!({
        "accepted": response.accepted,
        "responseJson": response.response_json,
        "reasonCode": response.reason_code,
        "accountReasonCode": response.account_reason_code,
        "productionInert": response.production_inert,
        "httpStatus": response.http_status,
        "errorMessage": response.error_message,
    })
}

#[cfg(not(any(
    feature = "macos-source-local-development",
    feature = "windows-source-local-development"
)))]
pub(super) fn project_runtime_service_action(outcome: RuntimeServiceActionOutcome) -> JsonValue {
    json!({
        "running": outcome.state == nimi_shell_protected_local::RuntimeServiceState::Running,
        "managed": true,
        "state": outcome.state.as_str(),
        "releaseVersion": outcome.release_id,
        "releasePosture": "non_release",
        "reasonCode": outcome.reason_code.map(|reason| reason.as_str()),
        "retryable": outcome.retryable,
    })
}

/// Projects the typed mode read on the verified channel. A maintenance Runtime
/// is reachable but never running: it carries its exact refusal reason.
pub(super) fn project_verified_runtime_service_mode(
    mode: nimi_shell_protected_local::RuntimeServiceMode,
) -> JsonValue {
    match mode.maintenance_reason() {
        None => json!({
            "running": true,
            "managed": true,
            "state": "running",
            "releaseVersion": JsonValue::Null,
            "releasePosture": "non_release",
            "reasonCode": JsonValue::Null,
            "retryable": false,
        }),
        Some(reason) => json!({
            "running": false,
            "managed": true,
            "state": "maintenance",
            "releaseVersion": JsonValue::Null,
            "releasePosture": "non_release",
            "reasonCode": reason,
            "maintenanceCause": mode.maintenance_cause(),
            "retryable": false,
        }),
    }
}

pub(super) fn project_verified_runtime_release(mode: nimi_shell_protected_local::RuntimeServiceMode, version: Option<String>) -> JsonValue {
    let mut value = project_verified_runtime_service_mode(mode);
    if let Some(version) = version {
        value["releaseVersion"] = json!(version);
        value["releasePosture"] = json!("release");
    }
    value
}

pub(super) fn project_developer_mode_status(
    status: nimi_shell_protected_local::DeveloperModeStatus,
) -> JsonValue {
    json!({
        "state": status.state.as_str(),
        "enabled": status.state == nimi_shell_protected_local::DeveloperModeState::Enabled,
        "revision": status.revision,
        "reasonCode": "action-executed",
        "retryable": false,
    })
}

pub(super) fn project_local_development_registration(
    registration: LocalDevelopmentRegistration,
) -> JsonValue {
    json!({
        "registrationHandle": encode_identifier(&registration.registration_handle),
        "project": project_local_development_project(registration.project),
        "registeredAtUnixMs": registration.registered_at_unix_ms,
        "updatedAtUnixMs": registration.updated_at_unix_ms,
    })
}

pub(super) fn project_local_development_project(
    project: nimi_shell_protected_local::LocalDevelopmentProject,
) -> JsonValue {
    json!({
        "appId": project.app_id,
        "displayName": project.display_name,
        "canonicalProjectRoot": project.canonical_project_root.to_string_lossy(),
        "canonicalManifestPath": project.canonical_manifest_path.to_string_lossy(),
        "shell": project.shell_kind.as_str(),
        "appAccess": project.app_access,
        "sourceGeneration": project.source_generation,
        "declarationGeneration": project.declaration_generation,
    })
}

pub(super) fn local_development_shell(value: &str) -> Option<LocalDevelopmentShellKind> {
    match value {
        "electron" => Some(LocalDevelopmentShellKind::Electron),
        "web" => Some(LocalDevelopmentShellKind::Web),
        _ => None,
    }
}

pub(super) fn encode_identifier(value: &[u8; 32]) -> String {
    const HEX: &[u8; 16] = b"0123456789abcdef";
    let mut encoded = String::with_capacity(64);
    for byte in value {
        encoded.push(HEX[(byte >> 4) as usize] as char);
        encoded.push(HEX[(byte & 0x0f) as usize] as char);
    }
    encoded
}

pub(super) fn decode_identifier(value: &str) -> Option<[u8; 32]> {
    if value.len() != 64
        || !value
            .bytes()
            .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
    {
        return None;
    }
    let mut decoded = [0u8; 32];
    for (index, pair) in value.as_bytes().chunks_exact(2).enumerate() {
        let high = decode_hex_nibble(pair[0])?;
        let low = decode_hex_nibble(pair[1])?;
        decoded[index] = (high << 4) | low;
    }
    Some(decoded)
}

pub(super) fn decode_hex_nibble(value: u8) -> Option<u8> {
    match value {
        b'0'..=b'9' => Some(value - b'0'),
        b'a'..=b'f' => Some(value - b'a' + 10),
        _ => None,
    }
}

impl NativeJsonOutcome {
    pub(super) fn success(value: JsonValue) -> Self {
        Self {
            status: "ok".to_string(),
            value: Some(value),
            reason_code: None,
            runtime_reason_code: None,
            retryable: None,
            reason_metadata: None,
            diagnostic: None,
        }
    }

    pub(super) fn error(error: LocalAppOperationError) -> Self {
        let mut outcome = Self::host_reason_with_metadata(
            error.reason_code().as_str(),
            error.retryable(),
            error.reason_metadata(),
            error.diagnostic(),
        );
        outcome.runtime_reason_code = error.runtime_reason_code().map(str::to_owned);
        outcome
    }

    pub(super) fn host_error(error: NimiHostError) -> Self {
        Self::host_reason_with_metadata(
            error.reason_code().as_str(),
            error.retryable(),
            error.reason_metadata(),
            error.diagnostic(),
        )
    }

    pub(super) fn host_reason(reason_code: &str, retryable: bool) -> Self {
        Self::host_reason_with_metadata(reason_code, retryable, &Default::default(), None)
    }

    pub(super) fn host_reason_with_metadata(
        reason_code: &str,
        retryable: bool,
        reason_metadata: &std::collections::BTreeMap<String, String>,
        diagnostic: Option<&nimi_shell_protected_local::ExecutionDiagnostic>,
    ) -> Self {
        Self {
            status: "error".to_string(),
            value: None,
            reason_code: Some(reason_code.to_string()),
            runtime_reason_code: None,
            retryable: Some(retryable),
            reason_metadata: project_reason_metadata(reason_metadata),
            diagnostic: project_execution_diagnostic(diagnostic),
        }
    }

    #[cfg(not(feature = "windows-source-local-development"))]
    pub(super) fn protected_error(error: nimi_shell_protected_local::ProtectedCarrierError) -> Self {
        Self {
            status: "error".to_string(),
            value: None,
            reason_code: Some(error.reason_code().as_str().to_string()),
            runtime_reason_code: None,
            retryable: Some(error.retryable()),
            reason_metadata: None,
            diagnostic: None,
        }
    }
}

impl NativeBytesOutcome {
    pub(super) fn local_app_error(error: LocalAppOperationError) -> Self {
        let mut outcome = Self::error_with_details(
            error.reason_code().as_str(),
            error.retryable(),
            error.reason_metadata(),
            error.diagnostic(),
        );
        outcome.runtime_reason_code = error.runtime_reason_code().map(str::to_owned);
        outcome
    }

    pub(super) fn success(value: Vec<u8>) -> Self {
        Self {
            status: "ok".to_string(),
            value: Some(value.into()),
            reason_code: None,
            runtime_reason_code: None,
            retryable: None,
            reason_metadata: None,
            diagnostic: None,
        }
    }

    pub(super) fn host_error(error: NimiHostError) -> Self {
        Self::error_with_details(
            error.reason_code().as_str(),
            error.retryable(),
            error.reason_metadata(),
            error.diagnostic(),
        )
    }

    pub(super) fn error(reason_code: &str, retryable: bool) -> Self {
        Self::error_with_details(reason_code, retryable, &Default::default(), None)
    }

    pub(super) fn error_with_details(
        reason_code: &str,
        retryable: bool,
        reason_metadata: &std::collections::BTreeMap<String, String>,
        diagnostic: Option<&nimi_shell_protected_local::ExecutionDiagnostic>,
    ) -> Self {
        Self {
            status: "error".to_string(),
            value: None,
            reason_code: Some(reason_code.to_string()),
            runtime_reason_code: None,
            retryable: Some(retryable),
            reason_metadata: project_reason_metadata(reason_metadata),
            diagnostic: project_execution_diagnostic(diagnostic),
        }
    }
}

pub(super) fn project_execution_diagnostic(
    diagnostic: Option<&nimi_shell_protected_local::ExecutionDiagnostic>,
) -> Option<JsonValue> {
    diagnostic.map(nimi_shell_protected_local::execution_diagnostic_to_json)
}

fn project_reason_metadata(
    reason_metadata: &std::collections::BTreeMap<String, String>,
) -> Option<JsonValue> {
    (!reason_metadata.is_empty()).then(|| json!(reason_metadata))
}

#[cfg(test)]
mod tests {
    #[test]
    fn account_status_and_event_preserve_the_exact_authorization_revision() {
        use nimi_shell_protected_local::{
            DesktopAccountSessionDeliveryKind, DesktopAccountSessionState, DesktopAccountSessionStatus,
        };
        for (state, revision) in [
            (DesktopAccountSessionState::Authenticated, "Exact-Revision"),
            (DesktopAccountSessionState::RefreshPending, ""),
            (DesktopAccountSessionState::Expired, ""),
        ] {
            let status = DesktopAccountSessionStatus {
                sequence: 1,
                state,
                deleted_owner: None,
                authorization_revision: revision.to_string(),
                reason_code: 1,
                account_reason_code: 1,
                account_projection: (state == DesktopAccountSessionState::Authenticated).then(|| {
                    DesktopAccountProjection {
                        account_id: "account-fixture".into(),
                        display_name: "Fixture".into(),
                        realm_environment_id: "realm-fixture".into(),
                    }
                }),
                audit_diagnostic: None,
            };
            let event = DesktopAccountSessionEvent {
                sequence: status.sequence,
                delivery_kind: DesktopAccountSessionDeliveryKind::Live,
                state,
                deleted_owner: None,
                authorization_revision: status.authorization_revision.clone(),
                reason_code: status.reason_code,
                account_reason_code: status.account_reason_code,
                account_projection: status.account_projection.clone(),
                replay_truncated: false,
                audit_diagnostic: None,
            };
            let status_json = super::project_account_session_status(status);
            let event_json = super::project_account_session_event(event);
            assert_eq!(status_json["authorizationRevision"], revision);
            assert_eq!(event_json["authorizationRevision"], revision);
            for forbidden in ["token", "principal", "generation", "bootEpoch"] {
                assert!(status_json.get(forbidden).is_none());
                assert!(event_json.get(forbidden).is_none());
            }
        }
    }

    #[test]
    fn admitted_runtime_version_projects_release_without_promoting_source() {
        let release=super::project_verified_runtime_release(nimi_shell_protected_local::RuntimeServiceMode::Ordinary,Some("0.3.0".to_string()));
        assert_eq!(release["releasePosture"],"release"); assert_eq!(release["releaseVersion"],"0.3.0");
        let source=super::project_verified_runtime_release(nimi_shell_protected_local::RuntimeServiceMode::Ordinary,None);
        assert_eq!(source["releasePosture"],"non_release"); assert!(source["releaseVersion"].is_null());
    }
    use super::*;
    use nimi_shell_protected_local::LocalAppSessionState;
    use nimi_shell_protected_local::{LocalAppCurrentUserDisplay, LocalAppCurrentUserStatus};

    #[test]
    fn verified_status_never_reports_a_maintenance_runtime_as_running() {
        let ordinary = project_verified_runtime_service_mode(
            nimi_shell_protected_local::RuntimeServiceMode::Ordinary,
        );
        assert_eq!(ordinary["running"], true);
        assert_eq!(ordinary["state"], "running");
        assert!(ordinary["reasonCode"].is_null());

        let maintenance = project_verified_runtime_service_mode(
            nimi_shell_protected_local::RuntimeServiceMode::MaintenanceStoredDataUnsupported(nimi_shell_protected_local::RuntimeMaintenanceCause::ConversationRepair),
        );
        assert_eq!(maintenance["running"], false);
        assert_eq!(maintenance["managed"], true);
        assert_eq!(maintenance["state"], "maintenance");
        assert_eq!(maintenance["reasonCode"], "runtime-stored-data-unsupported");
        assert_eq!(maintenance["maintenanceCause"], "RUNTIME_MAINTENANCE_CAUSE_CONVERSATION_REPAIR");
        assert_eq!(maintenance["retryable"], false);
    }

    #[test]
    pub(super) fn errors_project_only_admitted_reason_and_retryability() {
        let outcome = NativeJsonOutcome::error(LocalAppOperationError::new(
            LocalAppReasonCode::RuntimeServiceUnavailable,
            true,
        ));
        assert_eq!(outcome.status, "error");
        assert_eq!(
            outcome.reason_code.as_deref(),
            Some("runtime-service-unavailable")
        );
        assert_eq!(outcome.retryable, Some(true));
        assert!(outcome.runtime_reason_code.is_none());
        assert!(outcome.reason_metadata.is_none());
        assert!(outcome.value.is_none());

        let error =
            LocalAppOperationError::new(LocalAppReasonCode::RuntimeServiceErrorUnclassified, false)
                .with_reason_metadata(std::collections::BTreeMap::from([(
                    "grpc_status_code".to_string(),
                    "13".to_string(),
                )]));
        let outcome = NativeJsonOutcome::error(error);
        assert_eq!(
            outcome.reason_code.as_deref(),
            Some("runtime-service-error-unclassified")
        );
        assert_eq!(
            outcome.reason_metadata,
            Some(json!({ "grpc_status_code": "13" }))
        );
        assert!(outcome.diagnostic.is_none());
    }

    #[test]
    pub(super) fn execution_diagnostic_projects_cleanly_on_json_and_bytes_outcomes() {
        let diagnostic = nimi_shell_protected_local::ExecutionDiagnostic {
            layer: "upstream_or_engine".to_string(),
            dialect: "openai.images".to_string(),
            field: "inputs[0]".to_string(),
            upstream_status: Some(429),
            upstream_code: "rate_limit_exceeded".to_string(),
            upstream_message: "quota exceeded".to_string(),
            retryable: true,
        };
        let expected = json!({
            "layer": "upstream_or_engine",
            "dialect": "openai.images",
            "field": "inputs[0]",
            "upstreamStatus": 429,
            "upstreamCode": "rate_limit_exceeded",
            "upstreamMessage": "quota exceeded",
            "retryable": true,
        });
        let json_outcome = NativeJsonOutcome::error(
            LocalAppOperationError::new(LocalAppReasonCode::AiProviderRateLimited, true)
                .with_diagnostic(Some(diagnostic.clone())),
        );
        assert_eq!(json_outcome.diagnostic, Some(expected.clone()));

        let host_outcome = NativeJsonOutcome::host_error(
            NimiHostError::new(
                nimi_shell_protected_local::NimiHostErrorReasonCode::RuntimeServiceUnavailable,
                true,
            )
            .with_diagnostic(Some(diagnostic.clone())),
        );
        assert_eq!(host_outcome.diagnostic, Some(expected.clone()));

        let bytes_outcome = NativeBytesOutcome::error_with_details(
            "AI_PROVIDER_RATE_LIMITED",
            true,
            &std::collections::BTreeMap::new(),
            Some(&diagnostic),
        );
        assert_eq!(bytes_outcome.diagnostic, Some(expected));

        // Omitted upstream_status is omitted from JSON (not null).
        let no_status = nimi_shell_protected_local::ExecutionDiagnostic {
            upstream_status: None,
            ..diagnostic
        };
        let projected = project_execution_diagnostic(Some(&no_status)).unwrap();
        assert!(projected.get("upstreamStatus").is_none());
        assert_eq!(projected["layer"], "upstream_or_engine");
    }

    #[test]
    pub(super) fn session_status_is_ready_without_access_material() {
        let value = project_session_status(LocalAppSessionStatus {
            features: nimi_shell_protected_local::LocalAppFeatureAvailability {
                model_settings: true,
                local_agents: true,
                agent_management: false,
            },
            state: LocalAppSessionState::Ready,
            reason_code: LocalAppReasonCode::ActionExecuted,
            retryable: false,
            current_user: LocalAppCurrentUserStatus {
                value: Some(LocalAppCurrentUserDisplay {
                    handle: "tester".to_string(),
                    display_name: "Tester".to_string(),
                    avatar_url: None,
                }),
                reason_code: LocalAppReasonCode::ActionExecuted,
                retryable: false,
            },
        });
        assert_eq!(
            value,
            json!({
                "state": "ready",
                "reasonCode": "action-executed",
                "retryable": false,
                "features": { "modelSettings": true, "localAgents": true, "agentManagement": false },
                "currentUser": {
                    "state": "ready",
                    "value": { "handle": "tester", "displayName": "Tester", "avatarUrl": null },
                    "reasonCode": "action-executed",
                    "retryable": false,
                },
            })
        );
    }

    #[test]
    pub(super) fn first_party_product_bytes_outcome_exposes_no_access_material() {
        let outcome = NativeBytesOutcome::success(vec![1, 2, 3]);
        assert_eq!(outcome.status, "ok");
        assert_eq!(outcome.value.as_ref().map(|value| value.len()), Some(3));
        assert!(outcome.reason_code.is_none());
        assert!(outcome.retryable.is_none());
        assert!(outcome.reason_metadata.is_none());
    }

    #[test]
    pub(super) fn local_development_identifiers_round_trip_only_inside_the_native_binding() {
        let identifier = [0xabu8; 32];
        let encoded = encode_identifier(&identifier);
        assert_eq!(encoded, "ab".repeat(32));
        assert_eq!(decode_identifier(&encoded), Some(identifier));
        assert_eq!(decode_identifier(&"AB".repeat(32)), None);
        assert_eq!(decode_identifier("short"), None);
    }
}

pub(super) fn project_account_audit(
    value: nimi_shell_protected_local::DesktopAccountAuditDiagnostic,
) -> JsonValue {
    json!({"reasonCode":value.reason_code,"actionHint":value.action_hint,"message":value.message})
}
