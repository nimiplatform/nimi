use std::collections::HashMap;
use std::future::Future;
use std::io;
use std::os::fd::AsRawFd;
use std::pin::Pin;
#[cfg(feature = "macos-source-local-development")]
use std::sync::OnceLock;
use std::sync::{Arc, Mutex};

use hyper_util::rt::TokioIo;
use tokio::net::UnixStream;
#[cfg(feature = "macos-source-local-development")]
use tokio::sync::Mutex as AsyncMutex;
use tonic::transport::Channel;
use tower::service_fn;

#[cfg(not(feature = "macos-source-local-development"))]
use crate::generated::RequestRuntimeRestartRequest;
#[cfg(feature = "macos-source-local-development")]
use crate::local_development::local_development_rebind_candidate_is_stale;
use crate::macos_peer_trust::{
    local_app_runtime_socket_path, runtime_socket_path, verify_runtime_peer_once,
};
use crate::macos_supervised_process::SupervisedDevelopmentProcess;
use crate::RuntimeServiceMode;
#[cfg(not(feature = "macos-source-local-development"))]
use crate::RuntimeServiceState;
use crate::{
    DesktopAccountActionRequest,
    DesktopAccountBeginLoginRequest, DesktopAccountBeginLoginResponse,
    DesktopAccountCompleteLoginRequest, DesktopAccountMutationResponse,
    DesktopAccountProductClientStreamRequest, DesktopAccountProductStreamRequest,
    DesktopAccountProductUnaryRequest, DesktopAccountRealmUnaryRequest,
    DesktopAccountRealmUnaryResponse, DesktopAccountSessionEventReceiver,
    DesktopAccountSessionEventsRequest, DesktopAccountSessionStatus,
    DesktopAccountSessionStatusRequest, DesktopFirstPartyProductError,
    DesktopFirstPartyProductStreamReceiver, DesktopFirstPartyProductUnaryResponse,
    DesktopMachineProductStreamRequest, DesktopMachineProductUnaryRequest, DeveloperModeStatus,
    FixedRuntimeServiceControl, LocalDevelopmentEndRunRequest, LocalDevelopmentLaunchOutcome,
    LocalDevelopmentLaunchRequest, LocalDevelopmentRegistration,
    LocalDevelopmentRegistrationRequest, NimiDesktopControl, NimiHostError,
    NimiHostErrorReasonCode, NimiProtectedLocalHostCarrier, ProtectedCarrierError,
    ProtectedCarrierReasonCode, RuntimeServiceActionOutcome, RuntimeServiceStatus,
};

const SERVICE_NOT_REGISTERED: i32 = 0;
const SERVICE_ENABLED: i32 = 1;
const SERVICE_REQUIRES_APPROVAL: i32 = 2;
const SERVICE_NOT_FOUND: i32 = 3;

type ControlFuture<'a, T, E> = Pin<Box<dyn Future<Output = Result<T, E>> + Send + 'a>>;

unsafe extern "C" {
    fn nimi_macos_runtime_service_status(directory: bool) -> i32;
    fn nimi_macos_register_runtime_service(directory: bool) -> i32;
    fn nimi_macos_reregister_runtime_service() -> i32;
    fn nimi_macos_unregister_runtime_service(directory: bool) -> i32;
    fn nimi_macos_open_runtime_service_settings() -> i32;
}

/// Thin native adapter. The installed Home host chooses lifecycle policy.
pub fn macos_runtime_service_registration(operation: &str) -> Result<i32, ProtectedCarrierError> {
    // SAFETY: every native operation is restricted to the fixed main bundle
    // and its two embedded plists. No caller-supplied path or label passes.
    let status = unsafe {
        match operation {
            "status" => nimi_macos_runtime_service_status(false),
            "register" => nimi_macos_register_runtime_service(false),
            "reregister" => nimi_macos_reregister_runtime_service(),
            "unregister" => nimi_macos_unregister_runtime_service(false),
            "directory-status" => nimi_macos_runtime_service_status(true),
            "directory-register" => nimi_macos_register_runtime_service(true),
            "directory-unregister" => nimi_macos_unregister_runtime_service(true),
            "open-settings" => nimi_macos_open_runtime_service_settings(),
            _ => return Err(untrusted()),
        }
    };
    match status {
        SERVICE_NOT_REGISTERED
        | SERVICE_ENABLED
        | SERVICE_REQUIRES_APPROVAL
        | SERVICE_NOT_FOUND => Ok(status),
        -2 => Err(repair_required()),
        _ => Err(unavailable()),
    }
}

#[derive(Clone, Copy, Debug, Default)]
pub struct MacOsUnixSocketCarrier;

struct SupervisedDevelopmentEntry {
    process: SupervisedDevelopmentProcess,
    #[cfg(feature = "macos-source-local-development")]
    request: LocalDevelopmentLaunchRequest,
}

type SupervisedDevelopmentRegistry = Arc<Mutex<HashMap<[u8; 32], SupervisedDevelopmentEntry>>>;

struct MacOSDesktopControl {
    channel: Channel,
    service_mode: RuntimeServiceMode,
    development_processes: SupervisedDevelopmentRegistry,
    #[cfg(feature = "macos-source-local-development")]
    development_rebind_gate: Arc<AsyncMutex<()>>,
}

fn development_process_registry() -> SupervisedDevelopmentRegistry {
    #[cfg(feature = "macos-source-local-development")]
    {
        static REGISTRY: OnceLock<SupervisedDevelopmentRegistry> = OnceLock::new();
        return REGISTRY
            .get_or_init(|| Arc::new(Mutex::new(HashMap::new())))
            .clone();
    }
    #[cfg(not(feature = "macos-source-local-development"))]
    Arc::new(Mutex::new(HashMap::new()))
}

#[cfg(feature = "macos-source-local-development")]
fn development_rebind_gate() -> Arc<AsyncMutex<()>> {
    // Every dev run shares one Desktop-owned process registry. Its health
    // polls must also share one async gate so two callers cannot reuse a
    // pending one-shot launch around the App's Consume boundary.
    static GATE: OnceLock<Arc<AsyncMutex<()>>> = OnceLock::new();
    GATE.get_or_init(|| Arc::new(AsyncMutex::new(()))).clone()
}

impl MacOSDesktopControl {
    fn host_channel(&self) -> Result<Channel, NimiHostError> {
        Ok(self.channel.clone())
    }

    fn product_profile_channel(&self) -> Result<Channel, DesktopFirstPartyProductError> {
        self.host_channel().map_err(|error| {
            DesktopFirstPartyProductError::new(error.reason_code().as_str(), error.retryable())
        })
    }
}

impl NimiDesktopControl for MacOSDesktopControl {
    fn runtime_service_mode(&self) -> RuntimeServiceMode {
        self.service_mode
    }

    fn verify_runtime_serving(
        &self,
    ) -> Pin<Box<dyn Future<Output = Result<(), NimiHostError>> + Send + '_>> {
        Box::pin(async move {
            if self.service_mode == RuntimeServiceMode::Ordinary {
                return self.get_developer_mode_status().await.map(|_| ());
            }
            crate::runtime_service_mode::read_runtime_service_mode(self.channel.clone())
                .await
                .map(|_| ())
                .map_err(NimiHostError::from)
        })
    }

    fn launch_installed_app(
        &self,
        selector: Vec<u8>,
    ) -> ControlFuture<'_, crate::InstalledAppLaunchOutcome, NimiHostError> {
        Box::pin(async move {
            crate::installed_app_control::launch(self.host_channel()?, selector).await
        })
    }

    fn installed_app_run_access(
        &self,
        launch_id: [u8; 32],
    ) -> ControlFuture<'_, crate::InstalledAppRunAccess, NimiHostError> {
        Box::pin(async move {
            crate::installed_app_control::access(self.host_channel()?, launch_id).await
        })
    }

    fn complete_app_uninstall(
        &self,
        job_id: Vec<u8>,
        selector: Vec<u8>,
    ) -> ControlFuture<'_, (), NimiHostError> {
        Box::pin(async move {
            crate::installed_app_control::complete_uninstall(self.host_channel()?, job_id, selector)
                .await
        })
    }

    fn end_installed_app_run(&self, launch_id: [u8; 32]) -> ControlFuture<'_, (), NimiHostError> {
        Box::pin(
            async move { crate::installed_app_control::end(self.host_channel()?, launch_id).await },
        )
    }

    fn import_selected_model_file(
        &self,
        path: std::path::PathBuf,
    ) -> ControlFuture<'_, DesktopFirstPartyProductUnaryResponse, DesktopFirstPartyProductError> {
        Box::pin(async move {
            crate::selected_model_file::import(self.product_profile_channel()?, path).await
        })
    }

    fn invoke_machine_product_unary(
        &self,
        request: DesktopMachineProductUnaryRequest,
    ) -> ControlFuture<'_, DesktopFirstPartyProductUnaryResponse, DesktopFirstPartyProductError>
    {
        Box::pin(async move {
            crate::first_party_product::invoke_machine_unary(
                self.product_profile_channel()?,
                request,
            )
            .await
        })
    }

    fn open_machine_product_stream(
        &self,
        request: DesktopMachineProductStreamRequest,
    ) -> ControlFuture<'_, DesktopFirstPartyProductStreamReceiver, DesktopFirstPartyProductError>
    {
        Box::pin(async move {
            crate::first_party_product::open_machine_stream(
                self.product_profile_channel()?,
                request,
            )
            .await
        })
    }

    fn invoke_account_product_unary(
        &self,
        request: DesktopAccountProductUnaryRequest,
    ) -> ControlFuture<'_, DesktopFirstPartyProductUnaryResponse, DesktopFirstPartyProductError>
    {
        Box::pin(async move {
            crate::first_party_product::invoke_account_unary(
                self.product_profile_channel()?,
                request,
            )
            .await
        })
    }

    fn open_account_product_stream(
        &self,
        request: DesktopAccountProductStreamRequest,
    ) -> ControlFuture<'_, DesktopFirstPartyProductStreamReceiver, DesktopFirstPartyProductError>
    {
        Box::pin(async move {
            crate::first_party_product::open_account_stream(
                self.product_profile_channel()?,
                request,
            )
            .await
        })
    }

    fn invoke_account_product_client_stream(
        &self,
        request: DesktopAccountProductClientStreamRequest,
    ) -> ControlFuture<'_, DesktopFirstPartyProductUnaryResponse, DesktopFirstPartyProductError>
    {
        Box::pin(async move {
            crate::first_party_product::invoke_account_client_stream(
                self.product_profile_channel()?,
                request,
            )
            .await
        })
    }

    fn request_runtime_service_stop(
        &self,
    ) -> Pin<
        Box<
            dyn Future<Output = Result<RuntimeServiceActionOutcome, ProtectedCarrierError>>
                + Send
                + '_,
        >,
    > {
        #[cfg(feature = "macos-source-local-development")]
        {
            Box::pin(async { Err(unavailable()) })
        }
        #[cfg(not(feature = "macos-source-local-development"))]
        {
            Box::pin(stop_registered_runtime(
                read_registered_runtime_pid,
                crate::service::request_runtime_stop(self.channel.clone()),
            ))
        }
    }

    fn request_runtime_service_restart(
        &self,
    ) -> Pin<
        Box<
            dyn Future<Output = Result<RuntimeServiceActionOutcome, ProtectedCarrierError>>
                + Send
                + '_,
        >,
    > {
        #[cfg(feature = "macos-source-local-development")]
        {
            Box::pin(async { Err(unavailable()) })
        }
        #[cfg(not(feature = "macos-source-local-development"))]
        {
            Box::pin(async move { request_runtime_restart_on_channel(self.channel.clone()).await })
        }
    }

    fn get_account_session_status(
        &self,
        request: DesktopAccountSessionStatusRequest,
    ) -> Pin<Box<dyn Future<Output = Result<DesktopAccountSessionStatus, NimiHostError>> + Send + '_>>
    {
        Box::pin(async move {
            crate::windows_desktop_account::get_account_session_status(
                self.host_channel()?,
                request,
            )
            .await
        })
    }

    fn open_account_session_events(
        &self,
        request: DesktopAccountSessionEventsRequest,
    ) -> Pin<
        Box<
            dyn Future<Output = Result<DesktopAccountSessionEventReceiver, NimiHostError>>
                + Send
                + '_,
        >,
    > {
        Box::pin(async move {
            crate::windows_desktop_account::open_account_session_events(
                self.host_channel()?,
                request,
            )
            .await
        })
    }

    fn begin_account_login(
        &self,
        request: DesktopAccountBeginLoginRequest,
    ) -> Pin<
        Box<
            dyn Future<Output = Result<DesktopAccountBeginLoginResponse, NimiHostError>>
                + Send
                + '_,
        >,
    > {
        Box::pin(async move {
            crate::windows_desktop_account::begin_login(self.host_channel()?, request).await
        })
    }

    fn complete_account_login(
        &self,
        request: DesktopAccountCompleteLoginRequest,
    ) -> Pin<
        Box<dyn Future<Output = Result<DesktopAccountMutationResponse, NimiHostError>> + Send + '_>,
    > {
        Box::pin(async move {
            crate::windows_desktop_account::complete_login(self.host_channel()?, request).await
        })
    }

    fn invoke_account_realm_unary(
        &self,
        request: DesktopAccountRealmUnaryRequest,
    ) -> Pin<
        Box<
            dyn Future<Output = Result<DesktopAccountRealmUnaryResponse, NimiHostError>>
                + Send
                + '_,
        >,
    > {
        Box::pin(async move {
            crate::windows_desktop_account::invoke_realm_unary(self.host_channel()?, request).await
        })
    }

    fn logout_account(
        &self,
        request: DesktopAccountActionRequest,
    ) -> Pin<
        Box<dyn Future<Output = Result<DesktopAccountMutationResponse, NimiHostError>> + Send + '_>,
    > {
        Box::pin(async move {
            crate::windows_desktop_account::logout(self.host_channel()?, request).await
        })
    }

    fn switch_account(
        &self,
        request: DesktopAccountActionRequest,
    ) -> Pin<
        Box<dyn Future<Output = Result<DesktopAccountMutationResponse, NimiHostError>> + Send + '_>,
    > {
        Box::pin(async move {
            crate::windows_desktop_account::switch_account(self.host_channel()?, request).await
        })
    }

    fn get_developer_mode_status(
        &self,
    ) -> Pin<Box<dyn Future<Output = Result<DeveloperModeStatus, NimiHostError>> + Send + '_>> {
        Box::pin(async move {
            crate::windows_local_development::get_developer_mode_status(self.host_channel()?).await
        })
    }

    fn set_developer_mode(
        &self,
        enabled: bool,
    ) -> Pin<Box<dyn Future<Output = Result<DeveloperModeStatus, NimiHostError>> + Send + '_>> {
        Box::pin(async move {
            crate::windows_local_development::set_developer_mode(self.host_channel()?, enabled)
                .await
        })
    }

    fn register_local_development_project(
        &self,
        request: LocalDevelopmentRegistrationRequest,
    ) -> Pin<
        Box<dyn Future<Output = Result<LocalDevelopmentRegistration, NimiHostError>> + Send + '_>,
    > {
        Box::pin(async move {
            crate::windows_local_development::register_project(self.host_channel()?, request).await
        })
    }

    fn list_local_development_registrations(
        &self,
    ) -> Pin<
        Box<
            dyn Future<Output = Result<Vec<LocalDevelopmentRegistration>, NimiHostError>>
                + Send
                + '_,
        >,
    > {
        Box::pin(async move {
            let channel = self.host_channel()?;
            #[cfg(feature = "macos-source-local-development")]
            renew_supervised_development_rebinds(
                channel.clone(),
                self.development_processes.clone(),
                self.development_rebind_gate.clone(),
            )
            .await?;
            crate::windows_local_development::list_registrations(channel).await
        })
    }

    fn remove_local_development_registration(
        &self,
        registration_handle: [u8; 32],
    ) -> Pin<Box<dyn Future<Output = Result<(), NimiHostError>> + Send + '_>> {
        Box::pin(async move {
            crate::windows_local_development::remove_registration(
                self.host_channel()?,
                registration_handle,
            )
            .await
        })
    }

    fn launch_local_development_host(
        &self,
        request: LocalDevelopmentLaunchRequest,
    ) -> Pin<
        Box<dyn Future<Output = Result<LocalDevelopmentLaunchOutcome, NimiHostError>> + Send + '_>,
    > {
        Box::pin(async move {
            let run_id = request.supervisor_run_id;
            #[cfg(feature = "macos-source-local-development")]
            let retained_request = request.clone();
            let (outcome, process) =
                crate::windows_local_development::launch_host(self.host_channel()?, request)
                    .await?;
            let mut processes = self
                .development_processes
                .lock()
                .map_err(|_| untrusted_host())?;
            if let Some(replaced) = processes.insert(
                run_id,
                SupervisedDevelopmentEntry {
                    process,
                    #[cfg(feature = "macos-source-local-development")]
                    request: retained_request,
                },
            ) {
                drop(replaced);
                return Err(untrusted_host());
            }
            Ok(outcome)
        })
    }

    fn end_local_development_run(
        &self,
        request: LocalDevelopmentEndRunRequest,
    ) -> Pin<Box<dyn Future<Output = Result<(), NimiHostError>> + Send + '_>> {
        Box::pin(async move {
            let run_id = request.supervisor_run_id;
            let result = match self.host_channel() {
                Ok(channel) => crate::windows_local_development::end_run(channel, request).await,
                Err(error) => Err(error),
            };
            let process = self
                .development_processes
                .lock()
                .map_err(|_| untrusted_host())?
                .remove(&run_id);
            drop(process);
            result
        })
    }

    fn local_development_run_access(
        &self,
        request: crate::LocalDevelopmentRunAccessRequest,
    ) -> Pin<
        Box<
            dyn Future<Output = Result<crate::LocalDevelopmentRunAccess, NimiHostError>>
                + Send
                + '_,
        >,
    > {
        Box::pin(async move {
            let channel = self.host_channel()?;
            #[cfg(feature = "macos-source-local-development")]
            return crate::windows_local_development::enabled_development_run_access(
                crate::windows_local_development::get_developer_mode_status(channel.clone()),
                crate::windows_local_development::run_access(channel, request),
            )
            .await;
            #[cfg(not(feature = "macos-source-local-development"))]
            crate::windows_local_development::run_access(channel, request).await
        })
    }

    fn connect_local_development_web_peer(
        &self,
        request: crate::LocalDevelopmentWebPeerConnectRequest,
    ) -> Pin<
        Box<
            dyn Future<Output = Result<crate::LocalDevelopmentWebPeerConnectOutcome, NimiHostError>>
                + Send
                + '_,
        >,
    > {
        Box::pin(async move {
            crate::windows_local_development::connect_web_peer(self.host_channel()?, request).await
        })
    }

    fn disconnect_local_development_web_peers(
        &self,
        request: crate::LocalDevelopmentWebPeersDisconnectRequest,
    ) -> Pin<
        Box<
            dyn Future<
                    Output = Result<
                        crate::LocalDevelopmentWebPeersDisconnectOutcome,
                        NimiHostError,
                    >,
                > + Send
                + '_,
        >,
    > {
        Box::pin(async move {
            crate::windows_local_development::disconnect_web_peers(self.host_channel()?, request)
                .await
        })
    }

    fn local_development_host_status(
        &self,
        supervisor_run_id: [u8; 32],
    ) -> Result<(bool, Option<u32>), NimiHostError> {
        if supervisor_run_id == [0u8; 32] {
            return Err(untrusted_host());
        }
        self.host_channel()?;
        let processes = self
            .development_processes
            .lock()
            .map_err(|_| untrusted_host())?;
        let Some(entry) = processes.get(&supervisor_run_id) else {
            return Ok((false, None));
        };
        let exit_code = entry.process.exit_code()?;
        Ok((exit_code.is_none(), exit_code))
    }

    // @nimi-authority: rule.nimi.desktop.bridge-ipc.r022
    fn focus_local_development_host(
        &self,
        supervisor_run_id: [u8; 32],
    ) -> Result<(), NimiHostError> {
        self.host_channel()?;
        let processes = self
            .development_processes
            .lock()
            .map_err(|_| untrusted_host())?;
        processes
            .get(&supervisor_run_id)
            .ok_or_else(|| {
                NimiHostError::new(NimiHostErrorReasonCode::ProcessFocusFailed, false)
                    .with_reason_metadata(std::collections::BTreeMap::from([(
                        "diagnostic_stage".into(),
                        "process-focus-run-missing".into(),
                    )]))
            })?
            .process
            .focus()
    }

    fn terminate_local_development_host(
        &self,
        supervisor_run_id: [u8; 32],
    ) -> Result<(), NimiHostError> {
        terminate_development_host(&self.development_processes, supervisor_run_id)
    }
}

// @nimi-authority: rule.nimi.desktop.bridge-ipc.r001
fn terminate_development_host(
    registry: &SupervisedDevelopmentRegistry,
    supervisor_run_id: [u8; 32],
) -> Result<(), NimiHostError> {
    if supervisor_run_id == [0u8; 32] {
        return Err(untrusted_host());
    }
    let mut processes = registry.lock().map_err(|_| untrusted_host())?;
    if let Some(entry) = processes.get(&supervisor_run_id) {
        entry.process.terminate()?;
    }
    // Retain ownership on failure so quit can retry the same child safely.
    processes.remove(&supervisor_run_id);
    Ok(())
}

#[cfg(feature = "macos-source-local-development")]
pub fn terminate_source_local_development_host(
    supervisor_run_id: [u8; 32],
) -> Result<(), NimiHostError> {
    // The retained local process registry survives Runtime transport loss.
    terminate_development_host(&development_process_registry(), supervisor_run_id)
}

#[cfg(feature = "macos-source-local-development")]
async fn rebind_supervised_development_processes(
    channel: Channel,
    registry: SupervisedDevelopmentRegistry,
    gate: Arc<AsyncMutex<()>>,
) -> Result<(), ProtectedCarrierError> {
    let _renewal = gate.lock().await;
    let running = {
        let entries = registry.lock().map_err(|_| untrusted())?;
        entries
            .iter()
            .filter(|(_, entry)| entry.process.running())
            .map(|(run_id, entry)| (*run_id, entry.request.clone(), entry.process.id()))
            .collect::<Vec<_>>()
    };
    for (run_id, request, process_id) in running {
        if let Err(error) =
            crate::windows_local_development::rebind_host(channel.clone(), request, process_id)
                .await
        {
            handle_development_rebind_failure(error, || {
                discard_stale_supervised_development_rebind(&registry, run_id, process_id)
            })?;
        }
    }
    Ok(())
}

#[cfg(feature = "macos-source-local-development")]
fn handle_development_rebind_failure(
    error: NimiHostError,
    is_stale: impl FnOnce() -> Result<bool, ProtectedCarrierError>,
) -> Result<(), ProtectedCarrierError> {
    if let Some(rejection) =
        crate::windows_local_development::development_app_rebind_rejection(&error)
    {
        // Keep the child registered for owner cleanup. The Runtime refused
        // this App's rebind, so continue checking the other supervised Apps.
        if std::env::var_os("NIMI_PROTECTED_LOCAL_DIAGNOSTICS").as_deref()
            == Some(std::ffi::OsStr::new("1"))
        {
            eprintln!("[protected-local desktop-session] stage=development-app-unavailable rejection={rejection}");
        }
        return Ok(());
    }
    if is_stale()? {
        return Ok(());
    }
    Err(if error.retryable() {
        unavailable()
    } else {
        untrusted()
    })
}

#[cfg(feature = "macos-source-local-development")]
fn discard_stale_supervised_development_rebind(
    registry: &SupervisedDevelopmentRegistry,
    run_id: [u8; 32],
    expected_process_id: u32,
) -> Result<bool, ProtectedCarrierError> {
    let entries = registry.lock().map_err(|_| untrusted())?;
    let current = entries
        .get(&run_id)
        .map(|entry| (entry.process.id(), entry.process.running()));
    let stale = local_development_rebind_candidate_is_stale(current, expected_process_id);
    // Keep the terminal witness until the Desktop owner explicitly releases it.
    Ok(stale)
}

// A one-shot Host rebind witness is consumed by the App's first connect and
// expires at its bind deadline; while the cached Desktop control stays healthy
// nothing re-issues it, so a same-Host App open after that window would fail
// closed forever. The supervisor health poll reaches this listing on every
// cycle, so renewing here keeps a live one-shot witness for each still-running
// supervised Host. Every renewal re-verifies the exact live process, and the
// Runtime's one-shot Consume check is unchanged.
#[cfg(feature = "macos-source-local-development")]
async fn renew_supervised_development_rebinds(
    channel: Channel,
    registry: SupervisedDevelopmentRegistry,
    gate: Arc<AsyncMutex<()>>,
) -> Result<(), NimiHostError> {
    rebind_supervised_development_processes(channel, registry, gate)
        .await
        .map_err(|error| {
            NimiHostError::new(
                host_reason_from_protected(error.reason_code()),
                error.retryable(),
            )
        })
}

#[cfg(feature = "macos-source-local-development")]
fn host_reason_from_protected(reason: ProtectedCarrierReasonCode) -> NimiHostErrorReasonCode {
    match reason {
        ProtectedCarrierReasonCode::ProtectedCarrierRequired => {
            NimiHostErrorReasonCode::ProtectedCarrierRequired
        }
        ProtectedCarrierReasonCode::RuntimeServiceUnavailable => {
            NimiHostErrorReasonCode::RuntimeServiceUnavailable
        }
        ProtectedCarrierReasonCode::RuntimeServiceUntrusted => {
            NimiHostErrorReasonCode::RuntimeServiceUntrusted
        }
        ProtectedCarrierReasonCode::RuntimeServiceRepairRequired => {
            NimiHostErrorReasonCode::RuntimeServiceRepairRequired
        }
    }
}

impl NimiProtectedLocalHostCarrier for MacOsUnixSocketCarrier {
    fn open_desktop_control(
        &self,
    ) -> Pin<
        Box<
            dyn Future<Output = Result<Box<dyn NimiDesktopControl>, ProtectedCarrierError>>
                + Send
                + '_,
        >,
    > {
        Box::pin(async {
            #[cfg(not(feature = "macos-source-local-development"))]
            {
                tokio::task::spawn_blocking(
                    crate::macos_data_root::prepare_fixed_runtime_product_control_root,
                )
                .await
                .map_err(|_| repair_required())?
                .map_err(|_| repair_required())?;
            }
            let channel = open_verified_runtime_channel().await?;
            // The typed mode comes first: a maintenance Runtime serves no
            // development rebind or readiness roundtrip.
            let service_mode =
                crate::runtime_service_mode::read_runtime_service_mode(channel.clone()).await?;
            let development_processes = development_process_registry();
            #[cfg(feature = "macos-source-local-development")]
            let development_rebind_gate = development_rebind_gate();
            #[cfg(feature = "macos-source-local-development")]
            if service_mode == RuntimeServiceMode::Ordinary {
                rebind_supervised_development_processes(
                    channel.clone(),
                    development_processes.clone(),
                    development_rebind_gate.clone(),
                )
                .await?;
                verify_source_local_development_runtime_readiness(channel.clone()).await?;
            }
            Ok(Box::new(MacOSDesktopControl {
                channel,
                service_mode,
                development_processes,
                #[cfg(feature = "macos-source-local-development")]
                development_rebind_gate,
            }) as Box<dyn NimiDesktopControl>)
        })
    }
}

// A restarted source Runtime can accept its owner-only socket just before all
// protected services finish their ready transition. Keep the one-shot Host
// rebind only on a channel that also completes an ordinary bounded,
// account-independent Runtime roundtrip. Account presence is session-binding
// input, not evidence that the carrier itself is trusted or ready.
#[cfg(feature = "macos-source-local-development")]
async fn verify_source_local_development_runtime_readiness(
    channel: Channel,
) -> Result<(), ProtectedCarrierError> {
    source_local_development_readiness_result(
        crate::windows_local_development::get_developer_mode_status(channel).await,
    )
}

#[cfg(feature = "macos-source-local-development")]
fn source_local_development_readiness_result<T>(
    result: Result<T, NimiHostError>,
) -> Result<(), ProtectedCarrierError> {
    result.map(|_| ()).map_err(|error| {
        if error.retryable() {
            unavailable()
        } else {
            untrusted()
        }
    })
}

impl FixedRuntimeServiceControl for MacOsUnixSocketCarrier {
    fn runtime_service_status(&self) -> Result<RuntimeServiceStatus, ProtectedCarrierError> {
        #[cfg(feature = "macos-source-local-development")]
        {
            // Socket presence is not liveness. The source lifecycle host uses
            // the asynchronous protected Desktop status roundtrip instead.
            return Err(unavailable());
        }
        #[cfg(not(feature = "macos-source-local-development"))]
        match macos_service_status()? {
            SERVICE_NOT_REGISTERED => Ok(service_status(RuntimeServiceState::Stopped, None, true)),
            SERVICE_ENABLED => Ok(service_status(
                if read_registered_runtime_pid()?.is_some() {
                    RuntimeServiceState::Running
                } else {
                    RuntimeServiceState::Stopped
                },
                None,
                false,
            )),
            SERVICE_REQUIRES_APPROVAL => Ok(service_status(
                RuntimeServiceState::StartPending,
                Some(ProtectedCarrierReasonCode::RuntimeServiceRepairRequired),
                false,
            )),
            SERVICE_NOT_FOUND => Err(repair_required()),
            _ => Err(untrusted()),
        }
    }

    fn request_runtime_service_start(
        &self,
    ) -> Result<RuntimeServiceActionOutcome, ProtectedCarrierError> {
        #[cfg(feature = "macos-source-local-development")]
        {
            return Err(unavailable());
        }
        #[cfg(not(feature = "macos-source-local-development"))]
        match macos_service_status()? {
            SERVICE_ENABLED => Ok(service_outcome(
                RuntimeServiceState::StartPending,
                None,
                true,
            )),
            SERVICE_REQUIRES_APPROVAL => Ok(service_outcome(
                RuntimeServiceState::StartPending,
                Some(ProtectedCarrierReasonCode::RuntimeServiceRepairRequired),
                false,
            )),
            SERVICE_NOT_REGISTERED => Err(unavailable()),
            SERVICE_NOT_FOUND => Err(repair_required()),
            _ => Err(untrusted()),
        }
    }

    fn request_runtime_service_restart(
        &self,
    ) -> Pin<
        Box<
            dyn Future<Output = Result<RuntimeServiceActionOutcome, ProtectedCarrierError>>
                + Send
                + '_,
        >,
    > {
        #[cfg(feature = "macos-source-local-development")]
        {
            Box::pin(async { Err(unavailable()) })
        }
        #[cfg(not(feature = "macos-source-local-development"))]
        {
            Box::pin(async {
                let channel = open_verified_runtime_channel().await?;
                request_runtime_restart_on_channel(channel).await
            })
        }
    }
}

async fn open_verified_runtime_channel() -> Result<Channel, ProtectedCarrierError> {
    // The service registration belongs to the Home bundle. Its standalone
    // supervisor uses the verified socket after authenticating Home.
    #[cfg(not(feature = "macos-source-local-development"))]
    if macos_service_status()? != SERVICE_ENABLED {
        return Err(unavailable());
    }
    let stream = open_verified_control_socket().await?;
    channel_from_verified_socket(stream, unavailable).await
}

pub(crate) async fn open_supervisor_runtime_channel(
) -> Result<(Channel, std::os::fd::OwnedFd), ProtectedCarrierError> {
    use std::os::fd::AsFd;
    let stream = open_verified_control_socket().await?;
    let lifetime = stream
        .as_fd()
        .try_clone_to_owned()
        .map_err(|_| unavailable())?;
    Ok((
        channel_from_verified_socket(stream, unavailable).await?,
        lifetime,
    ))
}

async fn open_verified_control_socket() -> Result<UnixStream, ProtectedCarrierError> {
    let socket_path = runtime_socket_path()?;
    let socket_text = socket_path.to_str().ok_or_else(untrusted)?;
    let stream = UnixStream::connect(&socket_path)
        .await
        .map_err(|_| unavailable())?;
    // With a launchd socket, connect() can complete before accept() supplies
    // the peer audit token. Keep this same socket until it can be verified.
    let deadline = tokio::time::Instant::now() + std::time::Duration::from_secs(1);
    loop {
        match verify_runtime_peer_once(stream.as_raw_fd(), socket_text) {
            Ok(()) => break,
            Err(error) if error.retryable() && tokio::time::Instant::now() < deadline => {
                tokio::time::sleep(std::time::Duration::from_millis(20)).await;
            }
            Err(error) => return Err(error),
        }
    }
    // Peer identity has passed the fixed production policy. A failed HTTP/2
    // handshake means this verified service connection is not ready.
    Ok(stream)
}

pub(crate) async fn open_verified_local_app_runtime_channel(
) -> Result<Channel, ProtectedCarrierError> {
    let socket_path = local_app_runtime_socket_path()?;
    let socket_text = socket_path.to_str().ok_or_else(untrusted)?;
    let stream = UnixStream::connect(&socket_path)
        .await
        .map_err(|_| unavailable())?;
    verify_runtime_peer_once(stream.as_raw_fd(), socket_text)?;
    // The socket peer is already verified above; a failed handshake here means
    // the Runtime accepted and closed the socket because it holds no live
    // one-shot launch grant for this Host (not yet re-issued, consumed, or
    // expired). The supervisor renews the grant, so this is a transient
    // unavailable, never a trust verdict.
    channel_from_verified_socket(stream, unavailable).await
}

async fn channel_from_verified_socket(
    stream: UnixStream,
    connect_failure: fn() -> ProtectedCarrierError,
) -> Result<Channel, ProtectedCarrierError> {
    let stream = Arc::new(Mutex::new(Some(stream)));
    let connector = service_fn(move |_| {
        let client = stream
            .lock()
            .map_err(|_| io::Error::other("protected Unix socket connector poisoned"))
            .and_then(|mut stream| {
                stream
                    .take()
                    .ok_or_else(|| io::Error::other("protected Unix socket already consumed"))
            })
            .map(TokioIo::new);
        async move { client }
    });
    crate::grpc_limits::protected_runtime_endpoint()
        .connect_with_connector(connector)
        .await
        .map_err(|_| connect_failure())
}

#[cfg(not(feature = "macos-source-local-development"))]
async fn request_runtime_restart_on_channel(
    channel: Channel,
) -> Result<RuntimeServiceActionOutcome, ProtectedCarrierError> {
    let result = crate::grpc_limits::runtime_service_control_client(channel)
        .request_runtime_restart(RequestRuntimeRestartRequest {})
        .await;
    match result {
        Ok(response) => {
            if !response.into_inner().accepted {
                return Err(untrusted());
            }
        }
        Err(status)
            if matches!(
                status.code(),
                tonic::Code::Unavailable | tonic::Code::Cancelled | tonic::Code::Unknown
            ) => {}
        _ => return Err(untrusted()),
    }
    Ok(service_outcome(
        RuntimeServiceState::RestartPending,
        None,
        true,
    ))
}

#[cfg(not(feature = "macos-source-local-development"))]
fn macos_service_status() -> Result<i32, ProtectedCarrierError> {
    // SAFETY: this read-only call returns only SMAppService's closed status
    // enum for the fixed embedded plist and fixed main bundle path.
    let status = unsafe { nimi_macos_runtime_service_status(false) };
    match status {
        SERVICE_NOT_REGISTERED
        | SERVICE_ENABLED
        | SERVICE_REQUIRES_APPROVAL
        | SERVICE_NOT_FOUND => Ok(status),
        -2 => Err(repair_required()),
        _ => Err(untrusted()),
    }
}

#[cfg(not(feature = "macos-source-local-development"))]
fn service_status(
    state: RuntimeServiceState,
    reason_code: Option<ProtectedCarrierReasonCode>,
    retryable: bool,
) -> RuntimeServiceStatus {
    RuntimeServiceStatus {
        state,
        release_id: None,
        reason_code,
        retryable,
    }
}

#[cfg(not(feature = "macos-source-local-development"))]
fn service_outcome(
    state: RuntimeServiceState,
    reason_code: Option<ProtectedCarrierReasonCode>,
    retryable: bool,
) -> RuntimeServiceActionOutcome {
    RuntimeServiceActionOutcome {
        state,
        release_id: None,
        reason_code,
        retryable,
    }
}

fn unavailable() -> ProtectedCarrierError {
    ProtectedCarrierError::new(ProtectedCarrierReasonCode::RuntimeServiceUnavailable, true)
}

fn untrusted() -> ProtectedCarrierError {
    ProtectedCarrierError::new(ProtectedCarrierReasonCode::RuntimeServiceUntrusted, false)
}

fn repair_required() -> ProtectedCarrierError {
    ProtectedCarrierError::new(
        ProtectedCarrierReasonCode::RuntimeServiceRepairRequired,
        false,
    )
}

fn untrusted_host() -> NimiHostError {
    NimiHostError::new(NimiHostErrorReasonCode::RuntimeServiceUntrusted, false)
}

#[cfg(all(test, feature = "macos-source-local-development"))]
mod source_local_development_readiness_tests {
    use super::*;

    #[tokio::test]
    async fn disabled_development_run_does_not_observe_an_existing_access_scope() {
        let mode = DeveloperModeStatus {
            state: crate::DeveloperModeState::Disabled,
            revision: 3,
        };
        let error = crate::windows_local_development::enabled_development_run_access(
            async { Ok(mode) },
            async { panic!("disabled run must not consult its old scope") },
        )
        .await
        .unwrap_err();
        assert_eq!(
            error.reason_code(),
            NimiHostErrorReasonCode::LocalAppDeveloperModeDisabled
        );
        assert!(!error.retryable());
    }

    #[test]
    fn rejected_development_app_witness_allows_desktop_checks_to_continue() {
        for reason in [
            NimiHostErrorReasonCode::LocalDevelopmentProjectChanged,
            NimiHostErrorReasonCode::LocalAppDeveloperModeDisabled,
        ] {
            handle_development_rebind_failure(NimiHostError::new(reason, false), || Ok(false))
                .unwrap();
        }

        for stage in ["rebind-direct-peer", "rebind-launch-unavailable"] {
            let child_rejected = NimiHostError::new(
                NimiHostErrorReasonCode::LocalDevelopmentSupervisorRequired,
                false,
            )
            .with_reason_metadata([("diagnostic_stage".into(), stage.into())].into());
            handle_development_rebind_failure(child_rejected, || Ok(false)).unwrap();
        }
    }

    #[test]
    fn live_supervisor_rejection_and_runtime_trust_failure_still_fail_closed() {
        let supervisor_rejected = NimiHostError::new(
            NimiHostErrorReasonCode::LocalDevelopmentSupervisorRequired,
            false,
        )
        .with_reason_metadata([("diagnostic_stage".into(), "rebind-supervisor".into())].into());
        let unstaged_rejection = NimiHostError::new(
            NimiHostErrorReasonCode::LocalDevelopmentSupervisorRequired,
            false,
        );
        let runtime_untrusted =
            NimiHostError::new(NimiHostErrorReasonCode::RuntimeServiceUntrusted, false);
        for error in [supervisor_rejected, unstaged_rejection, runtime_untrusted] {
            let error = handle_development_rebind_failure(error, || Ok(false)).unwrap_err();
            assert_eq!(
                error.reason_code(),
                ProtectedCarrierReasonCode::RuntimeServiceUntrusted
            );
            assert!(!error.retryable());
        }
    }

    #[tokio::test]
    async fn focus_after_local_run_removal_does_not_report_runtime_untrusted() {
        // No RPC is sent: a local run may disappear after the renderer's list
        // read, independently of the existing protected Runtime channel.
        let control = MacOSDesktopControl {
            channel: tonic::transport::Endpoint::from_static("http://127.0.0.1:1").connect_lazy(),
            service_mode: RuntimeServiceMode::Ordinary,
            development_processes: Arc::new(Mutex::new(HashMap::new())),
            development_rebind_gate: Arc::new(AsyncMutex::new(())),
        };
        let error = control.focus_local_development_host([19; 32]).unwrap_err();
        assert_eq!(
            error.reason_code(),
            NimiHostErrorReasonCode::ProcessFocusFailed
        );
        assert!(!error.retryable());
        assert_eq!(
            error
                .reason_metadata()
                .get("diagnostic_stage")
                .map(String::as_str),
            Some("process-focus-run-missing")
        );
    }

    #[tokio::test]
    async fn process_wide_rebind_gate_serializes_supervisor_renewals() {
        let first = development_rebind_gate();
        let second = development_rebind_gate();
        assert!(Arc::ptr_eq(&first, &second));
        let guard = first.lock().await;
        assert!(second.try_lock().is_err());
        drop(guard);
        assert!(second.try_lock().is_ok());
    }

    #[test]
    fn anonymous_ready_runtime_passes_account_independent_readiness() {
        let status = DeveloperModeStatus {
            state: crate::DeveloperModeState::Disabled,
            revision: 1,
        };
        assert!(source_local_development_readiness_result(Ok(status)).is_ok());
    }

    #[test]
    fn unreachable_runtime_still_fails_closed() {
        let error = source_local_development_readiness_result::<DeveloperModeStatus>(Err(
            NimiHostError::new(NimiHostErrorReasonCode::RuntimeServiceUnavailable, true),
        ))
        .expect_err("unreachable Runtime must fail closed");
        assert_eq!(
            error.reason_code(),
            ProtectedCarrierReasonCode::RuntimeServiceUnavailable
        );
        assert!(error.retryable());
    }

    #[test]
    fn renewal_error_mapping_preserves_reason_and_retry_typing() {
        for (protected, host) in [
            (
                ProtectedCarrierReasonCode::ProtectedCarrierRequired,
                NimiHostErrorReasonCode::ProtectedCarrierRequired,
            ),
            (
                ProtectedCarrierReasonCode::RuntimeServiceUnavailable,
                NimiHostErrorReasonCode::RuntimeServiceUnavailable,
            ),
            (
                ProtectedCarrierReasonCode::RuntimeServiceUntrusted,
                NimiHostErrorReasonCode::RuntimeServiceUntrusted,
            ),
            (
                ProtectedCarrierReasonCode::RuntimeServiceRepairRequired,
                NimiHostErrorReasonCode::RuntimeServiceRepairRequired,
            ),
        ] {
            assert_eq!(host_reason_from_protected(protected), host, "{protected:?}");
        }
    }

    // The Runtime accept loop consumes the one-shot launch grant and closes the
    // socket when no live grant exists. On the App channel that state is
    // transient: the supervisor renews the grant, so the failure must stay
    // retryable unavailable.
    #[tokio::test]
    async fn local_app_accept_rejection_is_transient_unavailable() {
        let path = std::path::PathBuf::from("/tmp").join(format!(
            "nplt-app-{}-{}.sock",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .expect("system clock")
                .as_nanos()
        ));
        let listener = tokio::net::UnixListener::bind(&path).expect("bind test socket");
        let accepted = tokio::spawn(async move {
            let (stream, _) = listener.accept().await.expect("accept");
            drop(stream);
        });
        let stream = std::os::unix::net::UnixStream::connect(&path).expect("connect test socket");
        // A peer close that lands before the handshake preface fails the write;
        // the channel open must surface the caller-selected transient verdict.
        stream
            .shutdown(std::net::Shutdown::Write)
            .expect("shutdown test stream");
        stream
            .set_nonblocking(true)
            .expect("nonblocking test stream");
        let stream = UnixStream::from_std(stream).expect("tokio test stream");
        let error = channel_from_verified_socket(stream, unavailable)
            .await
            .expect_err("failed handshake must fail");
        assert_eq!(
            error.reason_code(),
            ProtectedCarrierReasonCode::RuntimeServiceUnavailable
        );
        assert!(error.retryable());
        accepted.await.expect("accept task");
        let _ = std::fs::remove_file(&path);
    }

    // The Desktop control channel keeps its fail-closed verdict: a failed
    // handshake there is not a missing-grant state.
    #[tokio::test]
    async fn desktop_accept_rejection_stays_fail_closed_untrusted() {
        let path = std::path::PathBuf::from("/tmp").join(format!(
            "nplt-desktop-{}-{}.sock",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .expect("system clock")
                .as_nanos()
        ));
        let listener = tokio::net::UnixListener::bind(&path).expect("bind test socket");
        let accepted = tokio::spawn(async move {
            let (stream, _) = listener.accept().await.expect("accept");
            drop(stream);
        });
        let stream = std::os::unix::net::UnixStream::connect(&path).expect("connect test socket");
        stream
            .shutdown(std::net::Shutdown::Write)
            .expect("shutdown test stream");
        stream
            .set_nonblocking(true)
            .expect("nonblocking test stream");
        let stream = UnixStream::from_std(stream).expect("tokio test stream");
        let error = channel_from_verified_socket(stream, untrusted)
            .await
            .expect_err("failed handshake must fail");
        assert_eq!(
            error.reason_code(),
            ProtectedCarrierReasonCode::RuntimeServiceUntrusted
        );
        assert!(!error.retryable());
        accepted.await.expect("accept task");
        let _ = std::fs::remove_file(&path);
    }
}

#[cfg(not(feature = "macos-source-local-development"))]
async fn stop_registered_runtime(
    mut registered_pid: impl FnMut() -> Result<Option<libc::pid_t>, ProtectedCarrierError>,
    request_stop: impl Future<Output = Result<(), ProtectedCarrierError>>,
) -> Result<RuntimeServiceActionOutcome, ProtectedCarrierError> {
    // The launchd listener survives a restart. The PID seen while opening a
    // connection cannot tell us which generation is running at product quit.
    // Only the mutually verified control channel can authorize a stop. Use
    // launchd for observation, never to signal or activate the job.
    if let Some(pid) = registered_pid()? {
        request_stop.await?;
        let deadline = tokio::time::Instant::now() + std::time::Duration::from_secs(30);
        while runtime_process_exists(pid)? {
            if tokio::time::Instant::now() >= deadline {
                return Err(unavailable());
            }
            tokio::time::sleep(std::time::Duration::from_millis(100)).await;
        }
        // A replacement can already own the job even though that PID exited.
        if registered_pid()?.is_some() {
            return Err(unavailable());
        }
    }
    Ok(service_outcome(RuntimeServiceState::Stopped, None, false))
}

#[cfg(not(feature = "macos-source-local-development"))]
fn runtime_process_exists(pid: libc::pid_t) -> Result<bool, ProtectedCarrierError> {
    if pid <= 0 {
        return Err(untrusted());
    }
    // Signal zero only observes existence. EPERM is expected for the isolated
    // service account and means alive. PID reuse conservatively blocks success.
    if unsafe { libc::kill(pid, 0) } == 0 {
        return Ok(true);
    }
    match io::Error::last_os_error().raw_os_error() {
        Some(libc::ESRCH) => Ok(false),
        Some(libc::EPERM) => Ok(true),
        _ => Err(unavailable()),
    }
}

#[cfg(all(test, not(feature = "macos-source-local-development")))]
mod product_stop_tests {
    use super::*;

    #[tokio::test]
    async fn idle_or_unknown_service_does_not_activate_a_control_connection() {
        let idle = stop_registered_runtime(|| Ok(None), async {
            panic!("an idle service must not be activated")
        })
        .await
        .unwrap();
        assert_eq!(idle.state, RuntimeServiceState::Stopped);
        assert!(stop_registered_runtime(|| Err(unavailable()), async {
            panic!("an unknown service must not be controlled")
        })
        .await
        .is_err());
    }

    #[tokio::test]
    async fn quit_observes_the_current_job_and_refuses_a_replacement_after_exit() {
        for replacement in [false, true] {
            let mut child = std::process::Command::new("/bin/sleep")
                .arg("5")
                .spawn()
                .unwrap();
            let pid = child.id() as libc::pid_t;
            let mut observations = 0;
            let actual = stop_registered_runtime(
                || {
                    observations += 1;
                    if observations == 1 {
                        Ok(Some(pid))
                    } else {
                        // The observed generation is gone. A new one still
                        // occupying the job must block a successful quit.
                        assert!(!runtime_process_exists(pid)?);
                        Ok(replacement.then_some(std::process::id() as libc::pid_t))
                    }
                },
                async {
                    child.kill().unwrap();
                    child.wait().unwrap();
                    Ok(())
                },
            )
            .await;
            assert_eq!(observations, 2);
            if replacement {
                assert_eq!(
                    actual.unwrap_err().reason_code(),
                    ProtectedCarrierReasonCode::RuntimeServiceUnavailable
                );
            } else {
                assert_eq!(actual.unwrap().state, RuntimeServiceState::Stopped);
            }
        }
    }

    #[tokio::test]
    async fn accepting_stop_is_not_enough_while_the_process_is_alive() {
        let mut child = std::process::Command::new("/bin/sleep")
            .arg("5")
            .spawn()
            .unwrap();
        let pid = child.id() as libc::pid_t;
        let mut observations = [Some(pid), None].into_iter();
        let stop = stop_registered_runtime(|| Ok(observations.next().unwrap()), async { Ok(()) });
        tokio::pin!(stop);
        let premature = tokio::time::timeout(std::time::Duration::from_millis(150), &mut stop).await;
        child.kill().unwrap();
        child.wait().unwrap();
        assert!(premature.is_err(), "stop completed before process exit");
        assert_eq!(stop.await.unwrap().state, RuntimeServiceState::Stopped);
    }

    #[tokio::test]
    async fn failed_protected_stop_cannot_be_reported_as_success() {
        let result =
            stop_registered_runtime(|| Ok(Some(std::process::id() as libc::pid_t)), async {
                Err(untrusted())
            })
            .await;
        assert_eq!(
            result.unwrap_err().reason_code(),
            ProtectedCarrierReasonCode::RuntimeServiceUntrusted
        );
    }

    #[test]
    fn process_observation_distinguishes_a_live_process_from_its_confirmed_exit() {
        let mut child = std::process::Command::new("/bin/sleep")
            .arg("5")
            .spawn()
            .unwrap();
        let pid = child.id() as libc::pid_t;
        let before = super::runtime_process_exists(pid);
        child.kill().unwrap();
        child.wait().unwrap();
        assert!(before.unwrap());
        assert!(!super::runtime_process_exists(pid).unwrap());
        assert!(super::runtime_process_exists(0).is_err());
    }
}

// A stop check must never connect to launchd's activation socket.
#[cfg(not(feature = "macos-source-local-development"))]
fn read_registered_runtime_pid() -> Result<Option<libc::pid_t>, ProtectedCarrierError> {
    let output = std::process::Command::new("/bin/launchctl")
        .args([
            "print",
            &format!("system/{}", crate::macos_profile::RUNTIME_SERVICE_LABEL),
        ])
        .output()
        .map_err(|_| unavailable())?;
    if !output.status.success() || output.stdout.len() > 65_536 {
        return Err(unavailable());
    }
    parse_launchd_runtime_pid(std::str::from_utf8(&output.stdout).map_err(|_| untrusted())?)
}

#[cfg(not(feature = "macos-source-local-development"))]
fn parse_launchd_runtime_pid(text: &str) -> Result<Option<libc::pid_t>, ProtectedCarrierError> {
    let state = text
        .lines()
        .find_map(|line| line.strip_prefix("\tstate = "));
    let pid = text.lines().find_map(|line| line.strip_prefix("\tpid = "));
    match (state, pid) {
        (Some("not running"), None) => Ok(None),
        (Some("running"), Some(value)) => value
            .parse::<libc::pid_t>()
            .ok()
            .filter(|pid| *pid > 1)
            .map(Some)
            .ok_or_else(unavailable),
        _ => Err(unavailable()),
    }
}

#[cfg(all(test, not(feature = "macos-source-local-development")))]
mod launchd_status_tests {
    #[test]
    fn only_an_explicit_stopped_service_is_admitted_as_stopped() {
        assert_eq!(
            super::parse_launchd_runtime_pid(
                "system/service = {\n\tstate = not running\n\t\tpid = 99\n}"
            )
            .unwrap(),
            None
        );
        assert_eq!(
            super::parse_launchd_runtime_pid("\tstate = running\n\tpid = 123\n").unwrap(),
            Some(123)
        );
        for value in [
            "",
            "\tstate = waiting",
            "\tstate = not running\n\tpid = 123",
            "\tstate = running\n\tpid = 0",
            "\tstate = running\n\tpid = 1",
            "\tstate = running\n\tpid = 2147483648",
        ] {
            assert!(super::parse_launchd_runtime_pid(value).is_err());
        }
    }
}
