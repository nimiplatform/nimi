use std::collections::HashSet;
use std::future::Future;
use std::path::{Component, Path, PathBuf};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use prost_types::Timestamp;
use tonic::transport::Channel;
use url::Url;

#[cfg(any(
    all(target_os = "macos", feature = "macos-source-local-development"),
    all(target_os = "windows", feature = "windows-source-local-development")
))]
use crate::generated::RebindLocalAppProcessRequest;
use crate::generated::{
    BindLocalAppProcessRequest, ConnectLocalDevelopmentWebPeerRequest,
    DisconnectLocalDevelopmentWebPeersRequest, EndLocalDevelopmentRunRequest,
    GetDeveloperModeStatusRequest, ListLocalDevelopmentRegistrationsRequest,
    LocalDevelopmentProjectProjection, LocalDevelopmentRegistrationProjection,
    PrepareLocalAppLaunchRequest, RegisterLocalDevelopmentProjectRequest,
    RemoveLocalDevelopmentRegistrationRequest, SetDeveloperModeRequest,
};
use crate::grpc_status::host_error_from_status;
#[cfg(target_os = "macos")]
use crate::macos_supervised_process::SupervisedDevelopmentProcess;
#[cfg(target_os = "windows")]
use crate::windows_supervised_process::SupervisedDevelopmentProcess;
use crate::{
    DeveloperModeState, DeveloperModeStatus, LocalDevelopmentEndRunRequest as NativeEndRunRequest,
    LocalDevelopmentLaunchOutcome, LocalDevelopmentLaunchRequest, LocalDevelopmentProject,
    LocalDevelopmentRegistration, LocalDevelopmentRegistrationRequest as NativeRegistrationRequest,
    LocalDevelopmentShellKind, NimiHostError, NimiHostErrorReasonCode,
    LOCAL_DEVELOPMENT_TRUST_CLASS,
};

const ACTION_EXECUTED: i32 = 1;
const DEVELOPER_MODE_STATUS_TIMEOUT: Duration = Duration::from_secs(5);

pub(crate) async fn get_developer_mode_status(
    channel: Channel,
) -> Result<DeveloperModeStatus, NimiHostError> {
    // grpc-timeout lets Runtime cancel accepted work; the local timeout also
    // bounds a half-open channel before the request can reach Runtime.
    let mut client = crate::grpc_limits::runtime_development_client(channel);
    let response = await_developer_mode_status(
        DEVELOPER_MODE_STATUS_TIMEOUT,
        client.get_developer_mode_status(developer_mode_status_request()),
    )
    .await?
    .into_inner();
    developer_mode_projection(response.state, response.revision, response.reason_code).map_err(
        |error| {
            diagnose_developer_mode_status("response-projection", None);
            error
        },
    )
}

fn developer_mode_status_request() -> tonic::Request<GetDeveloperModeStatusRequest> {
    let mut request = tonic::Request::new(GetDeveloperModeStatusRequest {});
    request.set_timeout(DEVELOPER_MODE_STATUS_TIMEOUT);
    request
}

async fn await_developer_mode_status<T, F>(timeout: Duration, future: F) -> Result<T, NimiHostError>
where
    F: Future<Output = Result<T, tonic::Status>>,
{
    tokio::time::timeout(timeout, future)
        .await
        .map_err(|_| {
            diagnose_developer_mode_status("local-deadline", None);
            NimiHostError::new(NimiHostErrorReasonCode::RuntimeServiceUnavailable, true)
        })?
        .map_err(|status| {
            diagnose_developer_mode_status("grpc-status", Some(status.code()));
            let error = host_error_from_status(status);
            // A missed readiness probe cannot leave its one-shot channel pinned.
            if matches!(error.reason_code(), NimiHostErrorReasonCode::RuntimeRequestDeadlineExceeded
                | NimiHostErrorReasonCode::RuntimeServiceErrorUnclassified) {
                return NimiHostError::new(NimiHostErrorReasonCode::RuntimeServiceUnavailable, true);
            }
            error
        })
}

fn diagnose_developer_mode_status(phase: &'static str, code: Option<tonic::Code>) {
    if std::env::var_os("NIMI_PROTECTED_LOCAL_DIAGNOSTICS").as_deref()
        == Some(std::ffi::OsStr::new("1"))
    {
        let code = code.map_or_else(|| "none".to_string(), |code| (code as i32).to_string());
        eprintln!("[protected-local desktop-readiness] method=GetDeveloperModeStatus phase={phase} grpc_status_code={code}");
    }
}

pub(crate) async fn set_developer_mode(
    channel: Channel,
    enabled: bool,
) -> Result<DeveloperModeStatus, NimiHostError> {
    let response = crate::grpc_limits::runtime_development_client(channel)
        .set_developer_mode(SetDeveloperModeRequest { enabled })
        .await
        .map_err(host_error_from_status)?
        .into_inner();
    let projection =
        developer_mode_projection(response.state, response.revision, response.reason_code)?;
    if (projection.state == DeveloperModeState::Enabled) != enabled {
        return Err(untrusted());
    }
    Ok(projection)
}

fn developer_mode_projection(
    state: i32,
    revision: u64,
    reason_code: i32,
) -> Result<DeveloperModeStatus, NimiHostError> {
    let state = match state {
        1 => DeveloperModeState::Disabled,
        2 => DeveloperModeState::Enabled,
        3 => DeveloperModeState::Unavailable,
        _ => return Err(untrusted()),
    };
    if state == DeveloperModeState::Unavailable {
        if reason_code == ACTION_EXECUTED {
            return Err(untrusted());
        }
    } else if reason_code != ACTION_EXECUTED || revision == 0 {
        return Err(untrusted());
    }
    Ok(DeveloperModeStatus { state, revision })
}

pub(crate) async fn register_project(
    channel: Channel,
    request: NativeRegistrationRequest,
) -> Result<LocalDevelopmentRegistration, NimiHostError> {
    validate_identifier(request.supervisor_run_id)?;
    let expected_app_id = required_text(request.expected_app_id)?;
    let project_root = canonical_directory(&request.project_root)?;
    let response = crate::grpc_limits::runtime_development_client(channel)
        .register_local_development_project(RegisterLocalDevelopmentProjectRequest {
            expected_app_id,
            project_root: path_text(&project_root)?,
            shell_kind: request.shell_kind.proto_value(),
            supervisor_run_id: request.supervisor_run_id.to_vec(),
        })
        .await
        .map_err(host_error_from_status)?
        .into_inner();
    require_success_reason(response.reason_code)?;
    registration_projection(
        response.registration.ok_or_else(untrusted)?,
        Some(request.shell_kind),
        ProjectPathState::RequireCurrentSource,
    )
}

pub(crate) async fn list_registrations(
    channel: Channel,
) -> Result<Vec<LocalDevelopmentRegistration>, NimiHostError> {
    let response = crate::grpc_limits::runtime_development_client(channel)
        .list_local_development_registrations(ListLocalDevelopmentRegistrationsRequest {})
        .await
        .map_err(host_error_from_status)?
        .into_inner();
    require_success_reason(response.reason_code)?;
    response
        .registrations
        .into_iter()
        .map(|registration| {
            registration_projection(
                registration,
                None,
                ProjectPathState::PreserveStoredProjection,
            )
        })
        .collect()
}

pub(crate) async fn remove_registration(
    channel: Channel,
    registration_handle: [u8; 32],
) -> Result<(), NimiHostError> {
    validate_identifier(registration_handle)?;
    let response = crate::grpc_limits::runtime_development_client(channel)
        .remove_local_development_registration(RemoveLocalDevelopmentRegistrationRequest {
            registration_handle: registration_handle.to_vec(),
        })
        .await
        .map_err(host_error_from_status)?
        .into_inner();
    require_success_reason(response.reason_code)
}

pub(crate) async fn launch_host(
    channel: Channel,
    request: LocalDevelopmentLaunchRequest,
) -> Result<(LocalDevelopmentLaunchOutcome, SupervisedDevelopmentProcess), NimiHostError> {
    if request.shell_kind == LocalDevelopmentShellKind::Web {
        return Err(untrusted());
    }
    validate_identifier(request.registration_handle)?;
    validate_identifier(request.supervisor_run_id)?;
    let host_executable_path = canonical_file(&request.host_executable_path)?;
    let working_directory = canonical_directory(&request.working_directory)?;
    let renderer_origin = controlled_renderer_origin(&request.renderer_origin)?;
    let response = crate::grpc_limits::runtime_app_client(channel.clone())
        .prepare_local_app_launch(PrepareLocalAppLaunchRequest {
            local_app_handle: request.registration_handle.to_vec(),
            supervisor_run_id: request.supervisor_run_id.to_vec(),
        })
        .await
        .map_err(host_error_from_status)?
        .into_inner();
    require_success_reason(response.reason_code)?;
    let launch_id = required_identifier(response.launch_id)?;
    let prepare_deadline = required_timestamp_ms(response.bind_deadline)?;
    let profile = crate::host_profile::prepare(response.host_storage)?
        .with_declared_ai_slots(response.declared_ai_slot_ids);
    let host_arguments = development_host_arguments(
        request.shell_kind,
        &profile,
        &request.host_arguments,
        &renderer_origin,
    )?;
    profile.clear_devtools_active_port()?;
    let mut process = SupervisedDevelopmentProcess::create_runtime_authorized(
        &host_executable_path,
        &host_arguments,
        &working_directory,
        &profile,
    )?;
    let bound = crate::grpc_limits::runtime_app_client(channel)
        .bind_local_app_process(BindLocalAppProcessRequest {
            launch_id: launch_id.to_vec(),
            child_process_id: process.id(),
        })
        .await
        .map_err(host_error_from_status)?
        .into_inner();
    require_success_reason(bound.reason_code)?;
    if required_identifier(bound.launch_id)? != launch_id {
        return Err(untrusted());
    }
    let bind_deadline_unix_ms = required_timestamp_ms(bound.bind_deadline)?;
    let now_unix_ms = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_err(|_| untrusted())?
        .as_millis()
        .try_into()
        .map_err(|_| untrusted())?;
    if !valid_local_development_bind_deadline(now_unix_ms, bind_deadline_unix_ms, prepare_deadline)
    {
        return Err(untrusted());
    }
    process.resume()?;
    Ok((
        LocalDevelopmentLaunchOutcome {
            process_id: process.id(),
            bind_deadline_unix_ms,
            host_profile_root: profile.root().to_path_buf(),
        },
        process,
    ))
}

// @nimi-authority: rule.nimi.platform.app-ecosystem.p-napp-034c
/// The caller never chooses the profile: a development Electron host receives
/// only the user data directory derived from the Runtime projection.
fn development_host_arguments(
    shell_kind: LocalDevelopmentShellKind,
    profile: &crate::host_profile::PreparedHostProfile,
    caller_arguments: &[String],
    expected_renderer_origin: &str,
) -> Result<Vec<String>, NimiHostError> {
    if shell_kind == LocalDevelopmentShellKind::Web {
        return Err(untrusted());
    }
    if caller_arguments.iter().any(|argument| {
        argument == "--user-data-dir"
            || argument.starts_with("--user-data-dir=")
            || argument == "--nimi-managed-web-app"
            || argument.starts_with("--nimi-payload-digest=")
    }) {
        return Err(untrusted());
    }
    if caller_arguments
        .iter()
        .any(|argument| argument == "--nimi-managed-web-dev")
    {
        if shell_kind != LocalDevelopmentShellKind::Electron {
            return Err(untrusted());
        }
        validate_managed_web_dev_arguments(caller_arguments, expected_renderer_origin)?;
    }
    let mut arguments = Vec::with_capacity(caller_arguments.len() + 1);
    if shell_kind == LocalDevelopmentShellKind::Electron {
        let user_data = profile.user_data();
        let user_data = user_data.to_str().ok_or_else(untrusted)?;
        arguments.push(format!("--user-data-dir={user_data}"));
    }
    arguments.extend(caller_arguments.iter().cloned());
    Ok(arguments)
}

fn validate_managed_web_dev_arguments(
    arguments: &[String],
    expected_renderer_origin: &str,
) -> Result<(), NimiHostError> {
    let expected_origin = controlled_renderer_origin(expected_renderer_origin)?;
    let mut saw_dev_flag = false;
    let mut saw_renderer_url = false;
    #[allow(unused_mut)]
    let mut saw_entry_script = false;
    let mut saw_debug_addr = false;
    let mut saw_debug_port = false;
    for argument in arguments {
        if argument == "--nimi-managed-web-dev" {
            if saw_dev_flag {
                return Err(untrusted());
            }
            saw_dev_flag = true;
            continue;
        }
        if let Some(url) = argument.strip_prefix("--nimi-dev-renderer-url=") {
            if saw_renderer_url {
                return Err(untrusted());
            }
            let parsed = controlled_renderer_origin(url)?;
            if parsed != expected_origin {
                return Err(untrusted());
            }
            saw_renderer_url = true;
            continue;
        }
        if argument == "--remote-debugging-address=127.0.0.1" {
            if saw_debug_addr {
                return Err(untrusted());
            }
            saw_debug_addr = true;
            continue;
        }
        if let Some(port_text) = argument.strip_prefix("--remote-debugging-port=") {
            if saw_debug_port {
                return Err(untrusted());
            }
            let port: u16 = port_text.parse().map_err(|_| untrusted())?;
            if port != 0 && port < 1024 {
                return Err(untrusted());
            }
            saw_debug_port = true;
            continue;
        }
        #[cfg(any(
            all(target_os = "windows", feature = "windows-source-local-development"),
            all(target_os = "macos", feature = "macos-source-local-development")
        ))]
        if !saw_entry_script && !saw_dev_flag && !argument.starts_with('-') {
            if validate_source_managed_web_dev_script(argument).is_ok() {
                saw_entry_script = true;
                continue;
            }
        }
        return Err(untrusted());
    }
    let _ = saw_entry_script;
    if !saw_dev_flag || !saw_renderer_url || saw_debug_addr != saw_debug_port {
        return Err(untrusted());
    }
    Ok(())
}

#[cfg(any(
    all(target_os = "windows", feature = "windows-source-local-development"),
    all(target_os = "macos", feature = "macos-source-local-development")
))]
fn validate_source_managed_web_dev_script(argument: &str) -> Result<(), NimiHostError> {
    let repo_root = std::env::var_os("NIMI_SOURCE_RUNTIME_REPO_ROOT")
        .filter(|value| !value.is_empty())
        .ok_or_else(untrusted)?;
    let canonical_repo = canonical_directory(Path::new(&repo_root))?;
    #[cfg(target_os = "windows")]
    let expected = canonical_file(
        &canonical_repo
            .join("apps")
            .join("desktop")
            .join("dist-electron")
            .join("managed-web-carrier.js"),
    )?;
    #[cfg(target_os = "macos")]
    let expected = canonical_file(
        &canonical_repo
            .join("apps")
            .join("desktop")
            .join("macos")
            .join("local-app-host")
            .join("main.mjs"),
    )?;
    let actual = canonical_file(Path::new(argument))?;
    if actual != expected {
        return Err(untrusted());
    }
    Ok(())
}

#[cfg(any(
    all(target_os = "macos", feature = "macos-source-local-development"),
    all(target_os = "windows", feature = "windows-source-local-development")
))]
pub(crate) async fn rebind_host(
    channel: Channel,
    request: LocalDevelopmentLaunchRequest,
    process_id: u32,
) -> Result<Duration, NimiHostError> {
    retry_unavailable_rebind_once(|| rebind_host_once(channel.clone(), request.clone(), process_id))
        .await
}

#[cfg(any(
    all(target_os = "macos", feature = "macos-source-local-development"),
    all(target_os = "windows", feature = "windows-source-local-development")
))]
pub(crate) async fn enabled_development_run_access(
    mode: impl Future<Output = Result<DeveloperModeStatus, NimiHostError>>,
    access: impl Future<Output = Result<crate::LocalDevelopmentRunAccess, NimiHostError>>,
) -> Result<crate::LocalDevelopmentRunAccess, NimiHostError> {
    match mode.await?.state {
        DeveloperModeState::Enabled => access.await,
        DeveloperModeState::Disabled => Err(NimiHostError::new(
            NimiHostErrorReasonCode::LocalAppDeveloperModeDisabled,
            false,
        )),
        DeveloperModeState::Unavailable => Err(NimiHostError::new(
            NimiHostErrorReasonCode::LocalAppOperationUnavailable,
            true,
        )),
    }
}

// @nimi-authority: rule.nimi.runtime.protected-session.r016
#[cfg(any(
    all(target_os = "macos", feature = "macos-source-local-development"),
    all(target_os = "windows", feature = "windows-source-local-development")
))]
pub(crate) fn development_app_rebind_rejection(error: &NimiHostError) -> Option<&str> {
    match error.reason_code() {
        NimiHostErrorReasonCode::LocalDevelopmentProjectChanged
        | NimiHostErrorReasonCode::LocalAppDeveloperModeDisabled => {
            Some(error.reason_code().as_str())
        }
        NimiHostErrorReasonCode::LocalDevelopmentSupervisorRequired => {
            match error
                .reason_metadata()
                .get("diagnostic_stage")
                .map(String::as_str)
            {
                Some(stage @ ("rebind-direct-peer" | "rebind-launch-unavailable")) => Some(stage),
                _ => None,
            }
        }
        _ => None,
    }
}

#[cfg(any(
    all(target_os = "macos", feature = "macos-source-local-development"),
    all(target_os = "windows", feature = "windows-source-local-development")
))]
// The Host can consume the pending one-shot witness while a supervisor
// refresh is inspecting that same process. Prepare and verify a new witness;
// do not reinterpret an actual process mismatch or reuse the consumed one.
// @nimi-authority: rule.nimi.runtime.protected-session.r017
async fn retry_unavailable_rebind_once<T, F, Fut>(mut attempt: F) -> Result<T, NimiHostError>
where
    F: FnMut() -> Fut,
    Fut: Future<Output = Result<T, NimiHostError>>,
{
    match attempt().await {
        Err(error)
            if error.reason_code()
                == NimiHostErrorReasonCode::LocalDevelopmentSupervisorRequired
                && error
                    .reason_metadata()
                    .get("diagnostic_stage")
                    .map(String::as_str)
                    == Some("rebind-launch-unavailable") =>
        {
            attempt().await
        }
        result => result,
    }
}

#[cfg(any(
    all(target_os = "macos", feature = "macos-source-local-development"),
    all(target_os = "windows", feature = "windows-source-local-development")
))]
async fn rebind_host_once(
    channel: Channel,
    request: LocalDevelopmentLaunchRequest,
    process_id: u32,
) -> Result<Duration, NimiHostError> {
    validate_identifier(request.registration_handle)?;
    validate_identifier(request.supervisor_run_id)?;
    if process_id == 0 {
        return Err(untrusted());
    }
    let _host_executable_path = canonical_file(&request.host_executable_path)?;
    let _working_directory = canonical_directory(&request.working_directory)?;
    let _renderer_origin = controlled_renderer_origin(&request.renderer_origin)?;
    let response = crate::grpc_limits::runtime_app_client(channel.clone())
        .prepare_local_app_launch(PrepareLocalAppLaunchRequest {
            local_app_handle: request.registration_handle.to_vec(),
            supervisor_run_id: request.supervisor_run_id.to_vec(),
        })
        .await
        .map_err(host_error_from_status)?
        .into_inner();
    require_success_reason(response.reason_code)?;
    let launch_id = required_identifier(response.launch_id)?;
    let prepare_deadline = required_timestamp_ms(response.bind_deadline)?;
    let rebound = crate::grpc_limits::runtime_app_client(channel)
        .rebind_local_app_process(RebindLocalAppProcessRequest {
            launch_id: launch_id.to_vec(),
            child_process_id: process_id,
        })
        .await
        .map_err(host_error_from_status)?
        .into_inner();
    require_success_reason(rebound.reason_code)?;
    if required_identifier(rebound.launch_id)? != launch_id {
        return Err(untrusted());
    }
    let bind_deadline_unix_ms = required_timestamp_ms(rebound.bind_deadline)?;
    let now_unix_ms = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_err(|_| untrusted())?
        .as_millis()
        .try_into()
        .map_err(|_| untrusted())?;
    // The live process keeps the profile prepared at its launch; a rebind
    // neither re-creates nor changes it.
    if !valid_local_development_bind_deadline(now_unix_ms, bind_deadline_unix_ms, prepare_deadline)
    {
        return Err(untrusted());
    }
    Ok(Duration::from_millis((bind_deadline_unix_ms - now_unix_ms) as u64))
}

fn valid_local_development_bind_deadline(
    now_unix_ms: i64,
    bind_deadline_unix_ms: i64,
    prepare_deadline_unix_ms: i64,
) -> bool {
    now_unix_ms > 0
        && bind_deadline_unix_ms > now_unix_ms
        && bind_deadline_unix_ms <= prepare_deadline_unix_ms
}

pub(crate) async fn end_run(
    channel: Channel,
    request: NativeEndRunRequest,
) -> Result<(), NimiHostError> {
    validate_identifier(request.registration_handle)?;
    validate_identifier(request.supervisor_run_id)?;
    let response = crate::grpc_limits::runtime_development_client(channel)
        .end_local_development_run(EndLocalDevelopmentRunRequest {
            registration_handle: request.registration_handle.to_vec(),
            supervisor_run_id: request.supervisor_run_id.to_vec(),
        })
        .await
        .map_err(host_error_from_status)?
        .into_inner();
    require_success_reason(response.reason_code)
}

const MAX_WEB_SDP_BYTES: usize = 256 * 1024;
const MAX_WEB_DISCONNECT_CONNECTION_IDS: usize = 256;
const WEB_PEER_CONNECT_TIMEOUT: Duration = Duration::from_secs(15);
const WEB_PEER_DISCONNECT_TIMEOUT: Duration = Duration::from_secs(10);

pub(crate) async fn connect_web_peer(
    channel: Channel,
    input: crate::LocalDevelopmentWebPeerConnectRequest,
) -> Result<crate::LocalDevelopmentWebPeerConnectOutcome, NimiHostError> {
    validate_identifier(input.registration_handle)?;
    validate_identifier(input.supervisor_run_id)?;
    let origin = controlled_web_peer_origin(&input.origin)?;
    let offer_sdp = required_web_sdp(input.offer_sdp)?;
    let mut request = tonic::Request::new(ConnectLocalDevelopmentWebPeerRequest {
        registration_handle: input.registration_handle.to_vec(),
        supervisor_run_id: input.supervisor_run_id.to_vec(),
        origin,
        offer_sdp,
    });
    request.set_timeout(WEB_PEER_CONNECT_TIMEOUT);
    let response = crate::grpc_limits::runtime_development_client(channel)
        .connect_local_development_web_peer(request)
        .await
        .map_err(host_error_from_status)?
        .into_inner();
    require_success_reason(response.reason_code)?;
    let connection_id = required_web_connection_id(response.connection_id)?;
    let answer_sdp = required_web_sdp(response.answer_sdp)?;
    let expires_at_unix_ms = required_timestamp_ms(response.expires_at)?;
    Ok(crate::LocalDevelopmentWebPeerConnectOutcome {
        connection_id,
        answer_sdp,
        expires_at_unix_ms,
    })
}

pub(crate) async fn disconnect_web_peers(
    channel: Channel,
    input: crate::LocalDevelopmentWebPeersDisconnectRequest,
) -> Result<crate::LocalDevelopmentWebPeersDisconnectOutcome, NimiHostError> {
    validate_identifier(input.registration_handle)?;
    validate_identifier(input.supervisor_run_id)?;
    if input.connection_ids.len() > MAX_WEB_DISCONNECT_CONNECTION_IDS {
        return Err(untrusted());
    }
    let mut connection_ids = Vec::with_capacity(input.connection_ids.len());
    for connection_id in input.connection_ids {
        connection_ids.push(required_web_connection_id(connection_id)?);
    }
    let mut request = tonic::Request::new(DisconnectLocalDevelopmentWebPeersRequest {
        registration_handle: input.registration_handle.to_vec(),
        supervisor_run_id: input.supervisor_run_id.to_vec(),
        connection_ids,
    });
    request.set_timeout(WEB_PEER_DISCONNECT_TIMEOUT);
    let response = crate::grpc_limits::runtime_development_client(channel)
        .disconnect_local_development_web_peers(request)
        .await
        .map_err(host_error_from_status)?
        .into_inner();
    require_success_reason(response.reason_code)?;
    Ok(crate::LocalDevelopmentWebPeersDisconnectOutcome {
        closed_peers: response.closed_peers,
    })
}

// Listing preserves Runtime-owned registration metadata even when one mutable
// source has moved; current-source checks remain mandatory before registration
// or launch so a stale row stays inspectable and removable without being runnable.
#[derive(Clone, Copy)]
enum ProjectPathState {
    RequireCurrentSource,
    PreserveStoredProjection,
}

fn registration_projection(
    registration: LocalDevelopmentRegistrationProjection,
    expected_shell: Option<LocalDevelopmentShellKind>,
    path_state: ProjectPathState,
) -> Result<LocalDevelopmentRegistration, NimiHostError> {
    require_success_reason(registration.reason_code)?;
    let registered_at_unix_ms = required_timestamp_ms(registration.registered_at)?;
    let updated_at_unix_ms = required_timestamp_ms(registration.updated_at)?;
    if updated_at_unix_ms < registered_at_unix_ms {
        return Err(untrusted());
    }
    Ok(LocalDevelopmentRegistration {
        registration_handle: required_identifier(registration.registration_handle)?,
        project: project_projection(registration.project, expected_shell, path_state)?,
        registered_at_unix_ms,
        updated_at_unix_ms,
    })
}

// @nimi-authority: rule.nimi.platform.app-ecosystem.p-appacc-001
fn project_projection(
    project: Option<LocalDevelopmentProjectProjection>,
    expected_shell: Option<LocalDevelopmentShellKind>,
    path_state: ProjectPathState,
) -> Result<LocalDevelopmentProject, NimiHostError> {
    let project = project.ok_or_else(untrusted)?;
    if project.trust_class != LOCAL_DEVELOPMENT_TRUST_CLASS
        || project.source_generation == 0
        || project.declaration_generation == 0
    {
        return Err(untrusted());
    }
    let shell_kind = shell_kind(project.shell_kind)?;
    if expected_shell.is_some_and(|expected| expected != shell_kind) {
        return Err(untrusted());
    }
    let (canonical_project_root, canonical_manifest_path) = match path_state {
        ProjectPathState::RequireCurrentSource => (
            canonical_directory(Path::new(&project.canonical_project_root))?,
            canonical_file(Path::new(&project.canonical_manifest_path))?,
        ),
        ProjectPathState::PreserveStoredProjection => (
            stored_canonical_path(Path::new(&project.canonical_project_root))?,
            stored_canonical_path(Path::new(&project.canonical_manifest_path))?,
        ),
    };
    if !canonical_manifest_path.starts_with(&canonical_project_root) {
        return Err(untrusted());
    }
    let mut seen = HashSet::new();
    for item in &project.app_access {
        if item.is_empty() || item.trim() != item || item.len() > 128 || !seen.insert(item.as_str())
        {
            return Err(untrusted());
        }
    }
    Ok(LocalDevelopmentProject {
        app_id: required_text(project.app_id)?,
        display_name: required_text(project.display_name)?,
        canonical_project_root,
        canonical_manifest_path,
        shell_kind,
        app_access: project.app_access,
        source_generation: project.source_generation,
        declaration_generation: project.declaration_generation,
    })
}

fn shell_kind(value: i32) -> Result<LocalDevelopmentShellKind, NimiHostError> {
    match value {
        1 => Ok(LocalDevelopmentShellKind::Electron),
        2 => Ok(LocalDevelopmentShellKind::Web),
        _ => Err(untrusted()),
    }
}

fn is_local_dev_web_host(host: &str) -> bool {
    if matches!(host, "127.0.0.1" | "localhost") {
        return true;
    }
    let Some(prefix) = host.strip_suffix(".localhost") else {
        return false;
    };
    if prefix.is_empty() {
        return false;
    }
    prefix.split('.').all(|label| {
        !label.is_empty()
            && label.len() <= 63
            && !label.starts_with('-')
            && !label.ends_with('-')
            && label
                .bytes()
                .all(|byte| byte.is_ascii_lowercase() || byte.is_ascii_digit() || byte == b'-')
    })
}

fn controlled_web_peer_origin(value: &str) -> Result<String, NimiHostError> {
    let normalized = value.trim();
    if normalized.is_empty() || normalized != value || normalized.len() > 256 {
        return Err(dev_server_uncontrolled());
    }
    let parsed = Url::parse(normalized).map_err(|_| dev_server_uncontrolled())?;
    let host = parsed.host_str().ok_or_else(dev_server_uncontrolled)?;
    let port = parsed.port().ok_or_else(dev_server_uncontrolled)?;
    if parsed.scheme() != "http"
        || !is_local_dev_web_host(host)
        || !parsed.username().is_empty()
        || parsed.password().is_some()
        || parsed.path() != "/"
        || parsed.query().is_some()
        || parsed.fragment().is_some()
    {
        return Err(dev_server_uncontrolled());
    }
    let canonical = format!("http://{host}:{port}");
    if canonical != normalized {
        return Err(dev_server_uncontrolled());
    }
    Ok(canonical)
}

fn required_web_sdp(value: String) -> Result<String, NimiHostError> {
    if value.trim().is_empty() || value.len() > MAX_WEB_SDP_BYTES || value.contains('\0') {
        return Err(untrusted());
    }
    Ok(value)
}

fn required_web_connection_id(value: String) -> Result<String, NimiHostError> {
    if value.is_empty()
        || value.len() > 128
        || value.trim() != value
        || !value
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'_' | b'-' | b'.' | b':'))
    {
        return Err(untrusted());
    }
    Ok(value)
}

fn controlled_renderer_origin(value: &str) -> Result<String, NimiHostError> {
    let normalized = value.trim();
    if normalized.is_empty() || normalized != value {
        return Err(dev_server_uncontrolled());
    }
    let parsed = Url::parse(normalized).map_err(|_| dev_server_uncontrolled())?;
    if parsed.scheme() != "http"
        || parsed.port().is_none()
        || !matches!(
            parsed.host_str(),
            Some("127.0.0.1" | "[::1]" | "::1" | "localhost")
        )
        || !parsed.username().is_empty()
        || parsed.password().is_some()
        || parsed.path() != "/"
        || parsed.query().is_some()
        || parsed.fragment().is_some()
    {
        return Err(dev_server_uncontrolled());
    }
    Ok(format!(
        "http://{}:{}",
        parsed.host_str().ok_or_else(dev_server_uncontrolled)?,
        parsed.port().ok_or_else(dev_server_uncontrolled)?
    ))
}

fn required_text(value: String) -> Result<String, NimiHostError> {
    if value.is_empty() || value.trim() != value {
        return Err(untrusted());
    }
    Ok(value)
}

fn path_text(path: &Path) -> Result<String, NimiHostError> {
    path.to_str().map(str::to_string).ok_or_else(untrusted)
}

fn stored_canonical_path(path: &Path) -> Result<PathBuf, NimiHostError> {
    if !path.is_absolute()
        || path
            .components()
            .any(|component| matches!(component, Component::CurDir | Component::ParentDir))
    {
        return Err(untrusted());
    }
    Ok(path.to_path_buf())
}

fn canonical_file(path: &Path) -> Result<PathBuf, NimiHostError> {
    if !path.is_absolute() || !path.is_file() {
        return Err(project_changed());
    }
    std::fs::canonicalize(path).map_err(|_| project_changed())
}

fn canonical_directory(path: &Path) -> Result<PathBuf, NimiHostError> {
    if !path.is_absolute() || !path.is_dir() {
        return Err(project_changed());
    }
    std::fs::canonicalize(path).map_err(|_| project_changed())
}

fn validate_identifier(value: [u8; 32]) -> Result<(), NimiHostError> {
    (value != [0u8; 32]).then_some(()).ok_or_else(untrusted)
}

fn required_identifier(value: Vec<u8>) -> Result<[u8; 32], NimiHostError> {
    let value: [u8; 32] = value.try_into().map_err(|_| untrusted())?;
    validate_identifier(value)?;
    Ok(value)
}

fn required_timestamp_ms(value: Option<Timestamp>) -> Result<i64, NimiHostError> {
    let value = value.ok_or_else(untrusted)?;
    if value.seconds <= 0 || !(0..1_000_000_000).contains(&value.nanos) {
        return Err(untrusted());
    }
    value
        .seconds
        .checked_mul(1_000)
        .and_then(|millis| millis.checked_add(i64::from(value.nanos / 1_000_000)))
        .ok_or_else(untrusted)
}

fn require_success_reason(reason_code: i32) -> Result<(), NimiHostError> {
    (reason_code == ACTION_EXECUTED)
        .then_some(())
        .ok_or_else(untrusted)
}

fn project_changed() -> NimiHostError {
    NimiHostError::new(
        NimiHostErrorReasonCode::LocalDevelopmentProjectChanged,
        false,
    )
}

fn dev_server_uncontrolled() -> NimiHostError {
    NimiHostError::new(
        NimiHostErrorReasonCode::LocalDevelopmentDevServerUncontrolled,
        false,
    )
}

fn untrusted() -> NimiHostError {
    NimiHostError::new(NimiHostErrorReasonCode::RuntimeServiceUntrusted, false)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(any(
        feature = "macos-source-local-development",
        feature = "windows-source-local-development"
    ))]
    #[tokio::test]
    async fn unavailable_rebind_retries_only_one_fresh_preparation() {
        for (stage, persistent, expected_attempts) in [
            ("rebind-launch-unavailable", false, 2),
            ("rebind-launch-unavailable", true, 2),
            ("rebind-direct-peer", false, 1),
        ] {
            let mut attempts = 0;
            let result = retry_unavailable_rebind_once(|| {
                attempts += 1;
                std::future::ready(if attempts == 1 || persistent {
                    Err(NimiHostError::new(
                        NimiHostErrorReasonCode::LocalDevelopmentSupervisorRequired,
                        false,
                    )
                    .with_reason_metadata(std::collections::BTreeMap::from([(
                        "diagnostic_stage".to_string(),
                        stage.to_string(),
                    )])))
                } else {
                    Ok(())
                })
            })
            .await;
            assert_eq!(attempts, expected_attempts, "{stage}");
            assert_eq!(
                result.is_ok(),
                stage == "rebind-launch-unavailable" && !persistent
            );
        }
    }

    #[test]
    fn developer_mode_status_request_carries_a_runtime_deadline() {
        assert_eq!(
            developer_mode_status_request()
                .metadata()
                .get("grpc-timeout")
                .expect("developer-mode status deadline"),
            "5000000u"
        );
    }

    #[test]
    fn run_access_deadline_and_cancellation_are_local_to_the_observation() {
        let request = run_access_request(crate::LocalDevelopmentRunAccessRequest {
            registration_handle: [1; 32],
            supervisor_run_id: [2; 32],
        })
        .unwrap();
        assert_eq!(request.metadata().get("grpc-timeout").unwrap(), "2000000u");
        for (status, reason) in [
            (tonic::Status::deadline_exceeded(""), "local-app-operation-unavailable"),
            (tonic::Status::cancelled(""), "runtime-request-canceled"),
            (tonic::Status::unavailable(""), "runtime-service-unavailable"),
        ] {
            let error = run_access_error(status);
            assert_eq!(error.reason_code().as_str(), reason);
            assert!(error.retryable());
        }
    }

    #[tokio::test]
    async fn pending_developer_mode_status_is_bounded_locally() {
        let error = await_developer_mode_status(
            Duration::ZERO,
            std::future::pending::<Result<(), tonic::Status>>(),
        )
        .await
        .expect_err("pending status call must time out");
        assert_eq!(
            error.reason_code(),
            NimiHostErrorReasonCode::RuntimeServiceUnavailable
        );
        assert!(error.retryable());
    }

    #[tokio::test]
    async fn developer_mode_rpc_failure_keeps_its_original_error_classification() {
        let error = await_developer_mode_status(
            Duration::from_secs(1),
            async { Err::<(), _>(tonic::Status::unavailable("private-status-body")) },
        )
        .await
        .expect_err("RPC failure must remain unavailable");
        assert_eq!(error.reason_code(), NimiHostErrorReasonCode::RuntimeServiceUnavailable);
        assert!(error.retryable());
        assert!(error.reason_metadata().is_empty());
        let deadline = await_developer_mode_status(
            Duration::from_secs(1),
            async { Err::<(), _>(tonic::Status::deadline_exceeded("")) },
        )
        .await
        .expect_err("readiness deadline still applies to the shared control");
        assert_eq!(deadline.reason_code(), NimiHostErrorReasonCode::RuntimeServiceUnavailable);
    }

    #[test]
    fn developer_mode_is_account_independent() {
        assert_eq!(
            developer_mode_projection(2, 2, ACTION_EXECUTED).unwrap(),
            DeveloperModeStatus {
                state: DeveloperModeState::Enabled,
                revision: 2
            }
        );
    }

    #[test]
    fn registration_list_preserves_a_stale_project_projection() {
        let project_root = std::env::temp_dir().join(format!(
            "nimi-stale-local-development-{}-{}",
            std::process::id(),
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        let manifest_path = project_root.join("nimi.app.yaml");
        let projection = LocalDevelopmentProjectProjection {
            app_id: "example.local-app".to_string(),
            display_name: "Example Local App".to_string(),
            canonical_project_root: project_root.to_string_lossy().into_owned(),
            canonical_manifest_path: manifest_path.to_string_lossy().into_owned(),
            shell_kind: LocalDevelopmentShellKind::Electron.proto_value(),
            app_access: vec!["realm.data".to_string()],
            trust_class: LOCAL_DEVELOPMENT_TRUST_CLASS.to_string(),
            source_generation: 1,
            declaration_generation: 1,
        };

        let listed = project_projection(
            Some(projection.clone()),
            None,
            ProjectPathState::PreserveStoredProjection,
        )
        .expect("stale registrations remain listable and removable");
        assert_eq!(listed.canonical_project_root, project_root);
        assert_eq!(listed.canonical_manifest_path, manifest_path);

        let error = project_projection(
            Some(projection),
            Some(LocalDevelopmentShellKind::Electron),
            ProjectPathState::RequireCurrentSource,
        )
        .expect_err("registration must still validate the current source");
        assert_eq!(
            error.reason_code(),
            NimiHostErrorReasonCode::LocalDevelopmentProjectChanged
        );
    }

    #[test]
    fn development_electron_receives_only_the_runtime_derived_user_data_directory() {
        let data_root = std::env::temp_dir().join(format!(
            "nimi-dev-host-arguments-{}-{}",
            std::process::id(),
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        std::fs::create_dir_all(&data_root).expect("create data root");
        let profile = crate::host_profile::prepare(Some(
            crate::host_profile::test_profile_projection(&data_root),
        ))
        .expect("prepare profile");
        let caller = vec![
            "--remote-debugging-address=127.0.0.1".to_string(),
            "--remote-debugging-port=0".to_string(),
            "main.js".to_string(),
        ];
        let arguments = development_host_arguments(
            LocalDevelopmentShellKind::Electron,
            &profile,
            &caller,
            "http://127.0.0.1:5173",
        )
        .expect("electron arguments");
        assert_eq!(
            arguments[0],
            format!("--user-data-dir={}", profile.user_data().display())
        );
        assert_eq!(&arguments[1..], caller.as_slice());
        for forged in ["--user-data-dir=C:\\elsewhere", "--user-data-dir"] {
            let mut forged_arguments = caller.clone();
            forged_arguments.insert(0, forged.to_string());
            assert!(development_host_arguments(
                LocalDevelopmentShellKind::Electron,
                &profile,
                &forged_arguments,
                "http://127.0.0.1:5173",
            )
            .is_err());
        }
        // Mode B managed-web: exact renderer origin match required; mismatched origin rejected.
        assert!(development_host_arguments(
            LocalDevelopmentShellKind::Electron,
            &profile,
            &[
                "--nimi-managed-web-dev".to_string(),
                "--nimi-dev-renderer-url=http://127.0.0.1:5173".to_string(),
            ],
            "http://127.0.0.1:5173",
        )
        .is_ok());
        assert!(development_host_arguments(
            LocalDevelopmentShellKind::Electron,
            &profile,
            &[
                "--nimi-managed-web-dev".to_string(),
                "--nimi-dev-renderer-url=http://127.0.0.1:9999".to_string(),
            ],
            "http://127.0.0.1:5173",
        )
        .is_err());
        let _ = std::fs::remove_dir_all(&data_root);
    }

    #[test]
    fn renderer_origin_accepts_only_explicit_loopback_http_ports() {
        assert!(controlled_renderer_origin("http://127.0.0.1:5173").is_ok());
        assert!(controlled_renderer_origin("https://localhost:5173").is_err());
    }

    #[test]
    fn web_shell_kind_and_peer_validators_accept_loopback_origins_and_large_sdp() {
        assert_eq!(shell_kind(2), Ok(LocalDevelopmentShellKind::Web));
        assert_eq!(LocalDevelopmentShellKind::Web.as_str(), "web");
        assert_eq!(LocalDevelopmentShellKind::Web.proto_value(), 2);
        assert!(shell_kind(3).is_err());

        for ok_origin in [
            "http://127.0.0.1:4401",
            "http://localhost:4401",
            "http://shijing.localhost:4401",
            "http://a-1.b-2.localhost:4999",
        ] {
            assert_eq!(
                controlled_web_peer_origin(ok_origin).as_deref(),
                Ok(ok_origin)
            );
        }
        for bad_origin in [
            "https://shijing.localhost:4401",
            "http://shijing.localhost:4401/",
            "http://shijing.localhost",
            "http://.localhost:4401",
            "http://-bad.localhost:4401",
            "http://evil.example:4401",
            "http://shijing.localhost.evil.example:4401",
            "http://127.0.0.2:4401",
        ] {
            assert!(
                controlled_web_peer_origin(bad_origin).is_err(),
                "{bad_origin}"
            );
        }

        let large_sdp = format!(
            "v=0\r\n{}\r\n",
            "a=candidate:1 1 udp 1 127.0.0.1 9 typ host\r\n".repeat(200)
        );
        assert!(large_sdp.len() > 4096);
        assert_eq!(required_web_sdp(large_sdp.clone()), Ok(large_sdp));
        assert!(required_web_sdp(String::new()).is_err());
        assert!(required_web_sdp("v=0\0bad".to_string()).is_err());
        assert!(required_web_sdp("a".repeat(MAX_WEB_SDP_BYTES + 1)).is_err());

        assert_eq!(
            required_web_connection_id("dev-web-conn_1:abc.2".to_string()),
            Ok("dev-web-conn_1:abc.2".to_string())
        );
        assert!(required_web_connection_id(String::new()).is_err());
        assert!(required_web_connection_id("bad/id".to_string()).is_err());
    }
}

fn run_access_request(
    input: crate::LocalDevelopmentRunAccessRequest,
) -> Result<tonic::Request<crate::generated::GetLocalDevelopmentRunAccessRequest>, NimiHostError> {
    validate_identifier(input.registration_handle)?;
    validate_identifier(input.supervisor_run_id)?;
    let mut request = tonic::Request::new(crate::generated::GetLocalDevelopmentRunAccessRequest {
        registration_handle: input.registration_handle.to_vec(),
        supervisor_run_id: input.supervisor_run_id.to_vec(),
    });
    request.set_timeout(Duration::from_secs(2));
    Ok(request)
}

fn run_access_error(status: tonic::Status) -> NimiHostError {
    // A single run's observation budget says nothing about the shared Desktop transport.
    if status.code() == tonic::Code::DeadlineExceeded && status.details().is_empty() {
        return NimiHostError::new(NimiHostErrorReasonCode::LocalAppOperationUnavailable, true);
    }
    host_error_from_status(status)
}

// @nimi-authority: rule.nimi.desktop.product-surfaces.execution-notice
pub(crate) async fn run_access(
    channel: Channel,
    input: crate::LocalDevelopmentRunAccessRequest,
) -> Result<crate::LocalDevelopmentRunAccess, NimiHostError> {
    let response = crate::grpc_limits::runtime_development_client(channel)
        .get_local_development_run_access(run_access_request(input)?)
        .await
        .map_err(run_access_error)?
        .into_inner();
    let reason = crate::generated::ReasonCode::try_from(response.reason_code).map_err(|_|untrusted())?;
    if response.available {
        let suffix = response.execution_scope_ref.strip_prefix("execution_scope_").ok_or_else(untrusted)?;
        if reason != crate::generated::ReasonCode::ActionExecuted || suffix.len() != 43 || !suffix.bytes().all(|v| v.is_ascii_alphanumeric() || v == b'_' || v == b'-') { return Err(untrusted()); }
    } else if !response.execution_scope_ref.is_empty() { return Err(untrusted()); }
    Ok(crate::LocalDevelopmentRunAccess { available: response.available, reason_code: reason.as_str_name().to_string(), execution_scope_ref: response.execution_scope_ref })
}
