use std::collections::HashMap;
#[cfg(not(feature = "windows-source-local-development"))]
use std::fs::{File, OpenOptions};
use std::future::Future;
use std::io;
use std::os::windows::io::AsRawHandle;
use std::pin::Pin;
use std::sync::{Arc, Mutex, OnceLock};
#[cfg(feature = "windows-source-local-development")]
use std::time::{Duration, Instant};

use hyper_util::rt::TokioIo;
use tokio::net::windows::named_pipe::{ClientOptions, NamedPipeClient};
use tokio::sync::Mutex as AsyncMutex;
use tonic::transport::Channel;
use tower::service_fn;
#[cfg(not(feature = "windows-source-local-development"))]
use windows_service::service::{ServiceAccess, ServiceState};
#[cfg(not(feature = "windows-source-local-development"))]
use windows_service::service_manager::{ServiceManager, ServiceManagerAccess};
use windows_sys::Win32::Foundation::HANDLE;
use windows_sys::Win32::System::Pipes::GetNamedPipeServerProcessId;

#[cfg(not(feature = "windows-source-local-development"))]
use crate::generated::OpenDesktopSessionRequest;
#[cfg(feature = "windows-source-local-development")]
use crate::local_development::local_development_rebind_candidate_is_stale;
use crate::windows_peer_trust::{verify_runtime_peer, VerifiedRuntimePeer};
#[cfg(feature = "windows-source-local-development")]
use crate::windows_source_policy::{source_pipe_name, WindowsSourcePipeRole};
use crate::RuntimeServiceMode;
use crate::{
    BundledAppRuntimeClientStreamRequest, BundledAppRuntimeError, BundledAppRuntimeRequest,
    BundledAppRuntimeResponse, BundledAppRuntimeStreamReceiver, DesktopAccountActionRequest,
    DesktopAccountBeginLoginRequest, DesktopAccountBeginLoginResponse,
    DesktopAccountCompleteLoginRequest, DesktopAccountMutationResponse,
    DesktopAccountProductClientStreamRequest, DesktopAccountProductStreamRequest,
    DesktopAccountProductUnaryRequest, DesktopAccountRealmUnaryRequest,
    DesktopAccountRealmUnaryResponse, DesktopAccountSessionEventReceiver,
    DesktopAccountSessionEventsRequest, DesktopAccountSessionStatus,
    DesktopAccountSessionStatusRequest, DesktopFirstPartyProductError,
    DesktopFirstPartyProductStreamReceiver, DesktopFirstPartyProductUnaryResponse,
    DesktopMachineProductStreamRequest, DesktopMachineProductUnaryRequest, DeveloperModeStatus,
    LocalDevelopmentEndRunRequest, LocalDevelopmentLaunchOutcome, LocalDevelopmentLaunchRequest,
    LocalDevelopmentRegistration, LocalDevelopmentRegistrationRequest, NimiDesktopControl,
    NimiHostError, NimiHostErrorReasonCode, NimiProtectedLocalHostCarrier, ProtectedCarrierError,
    ProtectedCarrierReasonCode, RuntimeServiceActionOutcome,
};
#[cfg(not(feature = "windows-source-local-development"))]
use crate::{RuntimeServiceState, RuntimeServiceStatus};

#[cfg(not(feature = "windows-source-local-development"))]
#[path = "windows_service_projection.rs"]
mod projection;
#[cfg(not(feature = "windows-source-local-development"))]
use projection::{project_start_outcome, project_status};

#[cfg(not(feature = "windows-source-local-development"))]
const RUNTIME_SERVICE_NAME: &str = "NimiRuntime";
#[cfg(not(feature = "windows-source-local-development"))]
const RUNTIME_PROTECTED_PIPE_NAME: &str = r"\\.\pipe\nimi-runtime-protected-v1";
#[cfg(feature = "windows-source-local-development")]
const RUNTIME_PROTECTED_PIPE_NAME: &str = "source-current-user-desktop";
#[cfg(feature = "windows-source-local-development")]
pub(crate) const SOURCE_LOCAL_APP_PIPE_REF: &str = "source-current-user-local-app";

#[cfg(not(feature = "windows-source-local-development"))]
#[path = "windows_service_lifecycle.rs"]
mod lifecycle;
#[cfg(feature = "windows-source-local-development")]
#[path = "windows_service_lifecycle_source_local_development.rs"]
mod lifecycle;
#[cfg(not(feature = "windows-source-local-development"))]
use lifecycle::request_verified_runtime_restart_on_channel;

#[derive(Clone, Copy, Debug, Default)]
pub struct WindowsNamedPipeCarrier;

struct SupervisedDevelopmentEntry {
    process: crate::windows_supervised_process::SupervisedDevelopmentProcess,
    #[cfg(feature = "windows-source-local-development")]
    request: LocalDevelopmentLaunchRequest,
    #[cfg(feature = "windows-source-local-development")]
    renew_after: Option<Instant>,
}

type SupervisedDevelopmentRegistry = Arc<Mutex<HashMap<[u8; 32], SupervisedDevelopmentEntry>>>;

struct WindowsDesktopControl {
    session: Arc<VerifiedDesktopRuntimeSession>,
    development_processes: SupervisedDevelopmentRegistry,
    #[cfg(feature = "windows-source-local-development")]
    development_rebind_gate: Arc<AsyncMutex<()>>,
}

struct VerifiedDesktopRuntimeSession {
    channel: Channel,
    service_mode: RuntimeServiceMode,
    _runtime_peer: VerifiedRuntimePeer,
    #[cfg(not(feature = "windows-source-local-development"))]
    _desktop_session_id: [u8; 32],
    #[cfg(not(feature = "windows-source-local-development"))]
    runtime_boot_epoch: [u8; 32],
}

static DESKTOP_RUNTIME_SESSION: OnceLock<AsyncMutex<Option<Arc<VerifiedDesktopRuntimeSession>>>> =
    OnceLock::new();

fn desktop_runtime_session_cache() -> &'static AsyncMutex<Option<Arc<VerifiedDesktopRuntimeSession>>>
{
    DESKTOP_RUNTIME_SESSION.get_or_init(|| AsyncMutex::new(None))
}

async fn invalidate_exact_desktop_runtime_session(failed: &Arc<VerifiedDesktopRuntimeSession>) {
    let mut slot = desktop_runtime_session_cache().lock().await;
    if take_matching_cached_session(&mut slot, failed).is_some() {
        diagnose_desktop_session("exact-session-invalidated");
    }
}

fn take_matching_cached_session<T>(slot: &mut Option<Arc<T>>, failed: &Arc<T>) -> Option<Arc<T>> {
    if slot
        .as_ref()
        .is_some_and(|current| Arc::ptr_eq(current, failed))
    {
        slot.take()
    } else {
        None
    }
}

#[cfg(all(test, feature = "windows-source-local-development"))]
mod source_runtime_session_cache_tests {
    use super::{take_matching_cached_session, validate_before_caching_source_session};
    use std::sync::Arc;
    use tokio::sync::{Mutex, Notify};

    #[test]
    fn failed_session_eviction_is_scoped_to_the_exact_cached_session() {
        let failed = Arc::new("failed");
        let mut slot = Some(failed.clone());

        let removed = take_matching_cached_session(&mut slot, &failed)
            .expect("the failed cached session must be removed");
        assert!(Arc::ptr_eq(&removed, &failed));
        assert!(slot.is_none());

        let replacement = Arc::new("replacement");
        slot = Some(replacement.clone());
        assert!(take_matching_cached_session(&mut slot, &failed).is_none());
        assert!(slot
            .as_ref()
            .is_some_and(|current| Arc::ptr_eq(current, &replacement)));
    }

    #[tokio::test(flavor = "current_thread")]
    async fn canceled_source_validation_leaves_no_cached_session() {
        let cached = Arc::new("cached");
        let slot = Arc::new(Mutex::new(Some(cached)));
        let started = Arc::new(Notify::new());
        let task = tokio::spawn({
            let slot = slot.clone();
            let started = started.clone();
            async move {
                validate_before_caching_source_session(&slot, |_session| async move {
                    started.notify_one();
                    std::future::pending::<Result<Arc<&'static str>, ()>>().await
                })
                .await
            }
        });
        started.notified().await;

        task.abort();
        let _ = task.await;
        assert!(slot.lock().await.is_none());
    }

    #[tokio::test(flavor = "current_thread")]
    async fn successful_source_validation_commits_only_the_validated_session() {
        let previous = Arc::new("previous");
        let replacement = Arc::new("replacement");
        let slot = Mutex::new(Some(previous.clone()));

        let validated = validate_before_caching_source_session(&slot, {
            let replacement = replacement.clone();
            move |cached| async move {
                assert!(cached
                    .as_ref()
                    .is_some_and(|session| Arc::ptr_eq(session, &previous)));
                Ok::<_, ()>(replacement)
            }
        })
        .await
        .expect("validation must succeed");

        assert!(Arc::ptr_eq(&validated, &replacement));
        assert!(slot
            .lock()
            .await
            .as_ref()
            .is_some_and(|session| Arc::ptr_eq(session, &replacement)));
    }
}

#[cfg(feature = "windows-source-local-development")]
async fn validate_before_caching_source_session<T, E, F, Fut>(
    slot: &AsyncMutex<Option<Arc<T>>>,
    validate: F,
) -> Result<Arc<T>, E>
where
    T: Send + Sync,
    F: FnOnce(Option<Arc<T>>) -> Fut,
    Fut: Future<Output = Result<Arc<T>, E>>,
{
    // Move the candidate out before validation. If the caller times out and
    // cancels this future, both the candidate and lock guard are dropped while
    // the cache remains empty, so a one-shot connector cannot be retained in a
    // half-validated state.
    let mut slot = slot.lock().await;
    let candidate = slot.take();
    let validated = validate(candidate).await?;
    *slot = Some(validated.clone());
    Ok(validated)
}

fn development_process_registry() -> SupervisedDevelopmentRegistry {
    #[cfg(feature = "windows-source-local-development")]
    {
        static REGISTRY: OnceLock<SupervisedDevelopmentRegistry> = OnceLock::new();
        return REGISTRY
            .get_or_init(|| Arc::new(Mutex::new(HashMap::new())))
            .clone();
    }
    #[cfg(not(feature = "windows-source-local-development"))]
    Arc::new(Mutex::new(HashMap::new()))
}

#[cfg(feature = "windows-source-local-development")]
fn development_rebind_gate() -> Arc<AsyncMutex<()>> {
    // Every dev run shares one Desktop-owned process registry. Its health
    // polls must also share one async gate so two callers cannot reuse a
    // pending one-shot launch around the App's Consume boundary.
    static GATE: OnceLock<Arc<AsyncMutex<()>>> = OnceLock::new();
    GATE.get_or_init(|| Arc::new(AsyncMutex::new(()))).clone()
}

impl WindowsDesktopControl {
    fn channel(&self) -> Channel {
        self.session.channel.clone()
    }
}

impl NimiDesktopControl for WindowsDesktopControl {
    #[cfg(not(feature = "windows-source-local-development"))]
    fn runtime_release_version(&self) -> Option<String> {
        Some(self.session._runtime_peer.release_version.clone())
    }
    fn invalidate_cached_transport(&self) -> Pin<Box<dyn Future<Output = ()> + Send + '_>> {
        Box::pin(invalidate_exact_desktop_runtime_session(&self.session))
    }

    fn runtime_service_mode(&self) -> RuntimeServiceMode {
        self.session.service_mode
    }

    fn verify_runtime_serving(
        &self,
    ) -> Pin<Box<dyn Future<Output = Result<(), NimiHostError>> + Send + '_>> {
        Box::pin(async move {
            if self.session.service_mode == RuntimeServiceMode::Ordinary {
                return self.get_developer_mode_status().await.map(|_| ());
            }
            crate::runtime_service_mode::read_runtime_service_mode(self.channel())
                .await
                .map(|_| ())
                .map_err(NimiHostError::from)
        })
    }

    fn invoke_bundled_app(
        &self,
        request: BundledAppRuntimeRequest,
    ) -> Pin<
        Box<
            dyn Future<Output = Result<BundledAppRuntimeResponse, BundledAppRuntimeError>>
                + Send
                + '_,
        >,
    > {
        Box::pin(crate::bundled_avatar::invoke(self.channel(), request))
    }

    fn open_bundled_app_stream(
        &self,
        request: BundledAppRuntimeRequest,
    ) -> Pin<
        Box<
            dyn Future<Output = Result<BundledAppRuntimeStreamReceiver, BundledAppRuntimeError>>
                + Send
                + '_,
        >,
    > {
        Box::pin(crate::bundled_avatar::open_stream(self.channel(), request))
    }

    fn invoke_bundled_app_client_stream(
        &self,
        request: BundledAppRuntimeClientStreamRequest,
    ) -> Pin<
        Box<
            dyn Future<Output = Result<BundledAppRuntimeResponse, BundledAppRuntimeError>>
                + Send
                + '_,
        >,
    > {
        Box::pin(crate::bundled_avatar::invoke_client_stream(
            self.channel(),
            request,
        ))
    }

    fn invoke_machine_product_unary(
        &self,
        request: DesktopMachineProductUnaryRequest,
    ) -> Pin<
        Box<
            dyn Future<
                    Output = Result<
                        DesktopFirstPartyProductUnaryResponse,
                        DesktopFirstPartyProductError,
                    >,
                > + Send
                + '_,
        >,
    > {
        Box::pin(crate::first_party_product::invoke_machine_unary(
            self.channel(),
            request,
        ))
    }

    fn open_machine_product_stream(
        &self,
        request: DesktopMachineProductStreamRequest,
    ) -> Pin<
        Box<
            dyn Future<
                    Output = Result<
                        DesktopFirstPartyProductStreamReceiver,
                        DesktopFirstPartyProductError,
                    >,
                > + Send
                + '_,
        >,
    > {
        Box::pin(crate::first_party_product::open_machine_stream(
            self.channel(),
            request,
        ))
    }

    fn invoke_account_product_unary(
        &self,
        request: DesktopAccountProductUnaryRequest,
    ) -> Pin<
        Box<
            dyn Future<
                    Output = Result<
                        DesktopFirstPartyProductUnaryResponse,
                        DesktopFirstPartyProductError,
                    >,
                > + Send
                + '_,
        >,
    > {
        Box::pin(crate::first_party_product::invoke_account_unary(
            self.channel(),
            request,
        ))
    }

    fn open_account_product_stream(
        &self,
        request: DesktopAccountProductStreamRequest,
    ) -> Pin<
        Box<
            dyn Future<
                    Output = Result<
                        DesktopFirstPartyProductStreamReceiver,
                        DesktopFirstPartyProductError,
                    >,
                > + Send
                + '_,
        >,
    > {
        Box::pin(crate::first_party_product::open_account_stream(
            self.channel(),
            request,
        ))
    }

    fn invoke_account_product_client_stream(
        &self,
        request: DesktopAccountProductClientStreamRequest,
    ) -> Pin<
        Box<
            dyn Future<
                    Output = Result<
                        DesktopFirstPartyProductUnaryResponse,
                        DesktopFirstPartyProductError,
                    >,
                > + Send
                + '_,
        >,
    > {
        Box::pin(crate::first_party_product::invoke_account_client_stream(
            self.channel(),
            request,
        ))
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
        #[cfg(feature = "windows-source-local-development")]
        {
            Box::pin(async { Err(unavailable()) })
        }
        #[cfg(not(feature = "windows-source-local-development"))]
        {
            Box::pin(lifecycle::request_verified_runtime_stop_on_channel(
                self.channel(),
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
        #[cfg(not(feature = "windows-source-local-development"))]
        {
            Box::pin(request_verified_runtime_restart_on_channel(
                self.channel(),
                self.session.runtime_boot_epoch,
            ))
        }
        #[cfg(feature = "windows-source-local-development")]
        {
            Box::pin(async { Err(unavailable()) })
        }
    }

    fn get_account_session_status(
        &self,
        request: DesktopAccountSessionStatusRequest,
    ) -> Pin<Box<dyn Future<Output = Result<DesktopAccountSessionStatus, NimiHostError>> + Send + '_>>
    {
        Box::pin(crate::windows_desktop_account::get_account_session_status(
            self.channel(),
            request,
        ))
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
        Box::pin(crate::windows_desktop_account::open_account_session_events(
            self.channel(),
            request,
        ))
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
        Box::pin(crate::windows_desktop_account::begin_login(
            self.channel(),
            request,
        ))
    }

    fn complete_account_login(
        &self,
        request: DesktopAccountCompleteLoginRequest,
    ) -> Pin<
        Box<dyn Future<Output = Result<DesktopAccountMutationResponse, NimiHostError>> + Send + '_>,
    > {
        Box::pin(crate::windows_desktop_account::complete_login(
            self.channel(),
            request,
        ))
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
        Box::pin(crate::windows_desktop_account::invoke_realm_unary(
            self.channel(),
            request,
        ))
    }

    fn logout_account(
        &self,
        request: DesktopAccountActionRequest,
    ) -> Pin<
        Box<dyn Future<Output = Result<DesktopAccountMutationResponse, NimiHostError>> + Send + '_>,
    > {
        Box::pin(crate::windows_desktop_account::logout(
            self.channel(),
            request,
        ))
    }

    fn switch_account(
        &self,
        request: DesktopAccountActionRequest,
    ) -> Pin<
        Box<dyn Future<Output = Result<DesktopAccountMutationResponse, NimiHostError>> + Send + '_>,
    > {
        Box::pin(crate::windows_desktop_account::switch_account(
            self.channel(),
            request,
        ))
    }

    fn get_developer_mode_status(
        &self,
    ) -> Pin<Box<dyn Future<Output = Result<DeveloperModeStatus, NimiHostError>> + Send + '_>> {
        #[cfg(feature = "windows-source-local-development")]
        if !self.session._runtime_peer.running() {
            return Box::pin(async { Err(NimiHostError::from(unavailable())) });
        }
        Box::pin(crate::windows_local_development::get_developer_mode_status(
            self.channel(),
        ))
    }

    fn set_developer_mode(
        &self,
        enabled: bool,
    ) -> Pin<Box<dyn Future<Output = Result<DeveloperModeStatus, NimiHostError>> + Send + '_>> {
        Box::pin(crate::windows_local_development::set_developer_mode(
            self.channel(),
            enabled,
        ))
    }

    fn register_local_development_project(
        &self,
        request: LocalDevelopmentRegistrationRequest,
    ) -> Pin<
        Box<dyn Future<Output = Result<LocalDevelopmentRegistration, NimiHostError>> + Send + '_>,
    > {
        Box::pin(crate::windows_local_development::register_project(
            self.channel(),
            request,
        ))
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
        Box::pin(crate::windows_local_development::list_registrations(
            self.channel(),
        ))
    }

    fn remove_local_development_registration(
        &self,
        registration_handle: [u8; 32],
    ) -> Pin<Box<dyn Future<Output = Result<(), NimiHostError>> + Send + '_>> {
        Box::pin(crate::windows_local_development::remove_registration(
            self.channel(),
            registration_handle,
        ))
    }

    fn launch_installed_app(
        &self,
        selector: Vec<u8>,
    ) -> Pin<
        Box<
            dyn Future<Output = Result<crate::InstalledAppLaunchOutcome, NimiHostError>>
                + Send
                + '_,
        >,
    > {
        Box::pin(crate::installed_app_control::launch(
            self.channel(),
            selector,
        ))
    }

    fn installed_app_run_access(
        &self,
        launch_id: [u8; 32],
    ) -> Pin<
        Box<dyn Future<Output = Result<crate::InstalledAppRunAccess, NimiHostError>> + Send + '_>,
    > {
        Box::pin(crate::installed_app_control::access(
            self.channel(),
            launch_id,
        ))
    }

    fn complete_app_uninstall(
        &self,
        job_id: Vec<u8>,
        selector: Vec<u8>,
    ) -> Pin<Box<dyn Future<Output = Result<(), NimiHostError>> + Send + '_>> {
        Box::pin(crate::installed_app_control::complete_uninstall(
            self.channel(),
            job_id,
            selector,
        ))
    }

    fn end_installed_app_run(
        &self,
        launch_id: [u8; 32],
    ) -> Pin<Box<dyn Future<Output = Result<(), NimiHostError>> + Send + '_>> {
        Box::pin(crate::installed_app_control::end(self.channel(), launch_id))
    }

    fn launch_local_development_host(
        &self,
        request: LocalDevelopmentLaunchRequest,
    ) -> Pin<
        Box<dyn Future<Output = Result<LocalDevelopmentLaunchOutcome, NimiHostError>> + Send + '_>,
    > {
        Box::pin(async move {
            let run_id = request.supervisor_run_id;
            #[cfg(feature = "windows-source-local-development")]
            let retained_request = request.clone();
            let (outcome, process) =
                crate::windows_local_development::launch_host(self.channel(), request).await?;
            let mut processes = self.development_processes.lock().map_err(|_| {
                NimiHostError::new(NimiHostErrorReasonCode::RuntimeServiceUntrusted, false)
            })?;
            if let Some(replaced) = processes.insert(
                run_id,
                SupervisedDevelopmentEntry {
                    process,
                    #[cfg(feature = "windows-source-local-development")]
                    request: retained_request,
                    #[cfg(feature = "windows-source-local-development")]
                    renew_after: None,
                },
            ) {
                drop(replaced);
                return Err(NimiHostError::new(
                    NimiHostErrorReasonCode::RuntimeServiceUntrusted,
                    false,
                ));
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
            let result = crate::windows_local_development::end_run(self.channel(), request).await;
            let mut processes = self.development_processes.lock().map_err(|_| {
                NimiHostError::new(NimiHostErrorReasonCode::RuntimeServiceUntrusted, false)
            })?;
            processes.remove(&run_id);
            result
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
        Box::pin(crate::windows_local_development::connect_web_peer(
            self.channel(),
            request,
        ))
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
        Box::pin(crate::windows_local_development::disconnect_web_peers(
            self.channel(),
            request,
        ))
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
        #[cfg(feature = "windows-source-local-development")]
        return Box::pin(self.observe_supervised_run(request));
        #[cfg(not(feature = "windows-source-local-development"))]
        Box::pin(crate::windows_local_development::run_access(
            self.channel(),
            request,
        ))
    }

    fn local_development_host_status(
        &self,
        supervisor_run_id: [u8; 32],
    ) -> Result<(bool, Option<u32>), NimiHostError> {
        if supervisor_run_id == [0u8; 32] {
            return Err(NimiHostError::new(
                NimiHostErrorReasonCode::RuntimeServiceUntrusted,
                false,
            ));
        }
        let processes = self.development_processes.lock().map_err(|_| {
            NimiHostError::new(NimiHostErrorReasonCode::RuntimeServiceUntrusted, false)
        })?;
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
        let untrusted =
            || NimiHostError::new(NimiHostErrorReasonCode::RuntimeServiceUntrusted, false);
        let processes = self.development_processes.lock().map_err(|_| untrusted())?;
        processes
            .get(&supervisor_run_id)
            .ok_or_else(untrusted)?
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

fn terminate_development_host(
    registry: &SupervisedDevelopmentRegistry,
    supervisor_run_id: [u8; 32],
) -> Result<(), NimiHostError> {
    if supervisor_run_id == [0u8; 32] {
        return Err(NimiHostError::new(
            NimiHostErrorReasonCode::RuntimeServiceUntrusted,
            false,
        ));
    }
    let mut processes = registry
        .lock()
        .map_err(|_| NimiHostError::new(NimiHostErrorReasonCode::RuntimeServiceUntrusted, false))?;
    if let Some(entry) = processes.get_mut(&supervisor_run_id) {
        entry.process.terminate()?;
    }
    processes.remove(&supervisor_run_id);
    Ok(())
}

#[cfg(feature = "windows-source-local-development")]
pub fn terminate_source_local_development_host(
    supervisor_run_id: [u8; 32],
) -> Result<(), NimiHostError> {
    terminate_development_host(&development_process_registry(), supervisor_run_id)
}

impl NimiProtectedLocalHostCarrier for WindowsNamedPipeCarrier {
    fn open_desktop_control(
        &self,
    ) -> Pin<
        Box<
            dyn Future<Output = Result<Box<dyn NimiDesktopControl>, ProtectedCarrierError>>
                + Send
                + '_,
        >,
    > {
        Box::pin(async { open_verified_desktop_control().await })
    }
}

async fn open_verified_desktop_control(
) -> Result<Box<dyn NimiDesktopControl>, ProtectedCarrierError> {
    #[cfg(not(feature = "windows-source-local-development"))]
    {
        tokio::task::spawn_blocking(
            crate::windows_data_root::prepare_fixed_runtime_product_control_root,
        )
        .await
        .map_err(|_| repair_required())?
        .map_err(|_| repair_required())?;
    }
    let session = shared_verified_desktop_runtime_session().await?;
    let development_processes = development_process_registry();
    Ok(Box::new(WindowsDesktopControl {
        session,
        development_processes,
        #[cfg(feature = "windows-source-local-development")]
        development_rebind_gate: development_rebind_gate(),
    }))
}

#[cfg(feature = "windows-source-local-development")]
async fn rebind_supervised_development_processes(
    channel: Channel,
    registry: SupervisedDevelopmentRegistry,
    gate: Arc<AsyncMutex<()>>,
) -> Result<(), ProtectedCarrierError> {
    let _renewal = gate.lock().await;
    let running = live_supervised_development_rebind_candidates(&registry)?;
    for (run_id, request, process_id) in running {
        let maintenance = rebind_development_launch_witness(async {
            crate::windows_local_development::rebind_host(channel.clone(), request, process_id)
                .await
                .map(|_| ())
        })
        .await;
        if matches!(
            maintenance,
            Ok(DevelopmentWitnessMaintenance::AppUnavailable)
        ) {
            // An App source or child witness is no longer admissible. Runtime
            // still rejects that App; its failure is not a failed Runtime peer.
            // Keep tracking the live child until its normal owner cleanup.
            diagnose_desktop_session("development-app-unavailable");
            continue;
        }
        if let Err(error) = maintenance {
            if discard_stale_supervised_development_rebind(&registry, run_id, process_id)? {
                continue;
            }
            return Err(if error.retryable() {
                unavailable()
            } else {
                untrusted()
            });
        }
    }
    Ok(())
}

#[cfg(feature = "windows-source-local-development")]
#[derive(Debug, PartialEq, Eq)]
enum DevelopmentWitnessMaintenance {
    Ready,
    AppUnavailable,
}

// @nimi-authority: rule.nimi.runtime.app-surface.run-access-scope-projection
#[cfg(feature = "windows-source-local-development")]
async fn observe_development_run_access(
    mode: impl Future<Output = Result<DeveloperModeStatus, NimiHostError>>,
    access: impl Future<Output = Result<crate::LocalDevelopmentRunAccess, NimiHostError>>,
    rebind: impl Future<Output = Result<(), NimiHostError>>,
) -> Result<crate::LocalDevelopmentRunAccess, NimiHostError> {
    let current =
        crate::windows_local_development::enabled_development_run_access(mode, access).await?;
    if !current.available && current.reason_code == "LOCAL_APP_SESSION_REVOKED" {
        // A fresh witness permits a connection attempt. Only the owner can
        // later report an available scope, even after a successful rebind.
        rebind_development_launch_witness(rebind).await?;
    }
    Ok(current)
}

#[cfg(feature = "windows-source-local-development")]
async fn rebind_development_launch_witness(
    rebind: impl Future<Output = Result<(), NimiHostError>>,
) -> Result<DevelopmentWitnessMaintenance, NimiHostError> {
    match rebind.await {
        Ok(()) => Ok(DevelopmentWitnessMaintenance::Ready),
        Err(error)
            if crate::windows_local_development::development_app_rebind_rejection(&error)
                .is_some() =>
        {
            Ok(DevelopmentWitnessMaintenance::AppUnavailable)
        }
        Err(error) => Err(error),
    }
}

#[cfg(all(test, feature = "windows-source-local-development"))]
mod current_scope_witness_tests {
    use super::*;
    use std::cell::Cell;

    #[tokio::test(flavor = "current_thread")]
    async fn changed_app_source_does_not_hide_another_app_or_the_runtime() {
        let rebound = Cell::new(0);
        let changed = rebind_development_launch_witness(async {
            Err(NimiHostError::new(
                NimiHostErrorReasonCode::LocalDevelopmentProjectChanged,
                false,
            ))
        })
        .await
        .unwrap();
        assert_eq!(changed, DevelopmentWitnessMaintenance::AppUnavailable);
        let healthy = rebind_development_launch_witness(async {
            rebound.set(rebound.get() + 1);
            Ok(())
        })
        .await
        .unwrap();
        assert_eq!(healthy, DevelopmentWitnessMaintenance::Ready);
        assert_eq!(rebound.get(), 1);
        let peer_error = rebind_development_launch_witness(async {
            Err(NimiHostError::new(
                NimiHostErrorReasonCode::RuntimeServiceUntrusted,
                false,
            ))
        })
        .await
        .unwrap_err();
        assert_eq!(
            peer_error.reason_code(),
            NimiHostErrorReasonCode::RuntimeServiceUntrusted
        );
    }

    async fn enabled_mode() -> Result<DeveloperModeStatus, NimiHostError> {
        Ok(DeveloperModeStatus {
            state: crate::DeveloperModeState::Enabled,
            revision: 1,
        })
    }

    #[tokio::test(flavor = "current_thread")]
    async fn rejected_child_witness_does_not_accept_a_rejected_desktop_supervisor() {
        for stage in [
            "rebind-direct-peer",
            "rebind-launch-unavailable",
            "rebind-supervisor",
        ] {
            let result = rebind_development_launch_witness(async {
                Err(NimiHostError::new(
                    NimiHostErrorReasonCode::LocalDevelopmentSupervisorRequired,
                    false,
                )
                .with_reason_metadata([("diagnostic_stage".into(), stage.into())].into()))
            })
            .await;
            if stage == "rebind-supervisor" {
                assert_eq!(
                    result.unwrap_err().reason_code(),
                    NimiHostErrorReasonCode::LocalDevelopmentSupervisorRequired
                );
            } else {
                assert_eq!(
                    result.unwrap(),
                    DevelopmentWitnessMaintenance::AppUnavailable
                );
            }
        }
    }

    fn observed(
        available: bool,
        reason_code: &str,
        scope: &str,
    ) -> crate::LocalDevelopmentRunAccess {
        crate::LocalDevelopmentRunAccess {
            available,
            reason_code: reason_code.to_string(),
            execution_scope_ref: scope.to_string(),
        }
    }

    #[tokio::test(flavor = "current_thread")]
    async fn stable_scope_observation_skips_unused_launch_and_is_not_cached() {
        let observations = Cell::new(0);
        let rebinds = Cell::new(0);
        for access in [
            observed(true, "ACTION_EXECUTED", "execution_scope_first"),
            observed(true, "ACTION_EXECUTED", "execution_scope_first"),
            observed(false, "LOCAL_APP_SESSION_REVOKED", ""),
            observed(
                true,
                "ACTION_EXECUTED",
                "execution_scope_after_account_change",
            ),
        ] {
            observe_development_run_access(
                enabled_mode(),
                async {
                    observations.set(observations.get() + 1);
                    Ok(access)
                },
                async {
                    rebinds.set(rebinds.get() + 1);
                    Ok(())
                },
            )
            .await
            .unwrap();
        }
        assert_eq!(
            observations.get(),
            4,
            "every health observation must consult the current Runtime owner"
        );
        assert_eq!(
            rebinds.get(),
            1,
            "only the missing live scope needs a fresh launch witness"
        );
    }

    #[tokio::test(flavor = "current_thread")]
    async fn unconfirmed_owner_is_not_treated_as_scope_revocation() {
        let rebinds = Cell::new(0);
        observe_development_run_access(
            enabled_mode(),
            async { Ok(observed(false, "LOCAL_APP_OWNER_UNAVAILABLE", "")) },
            async {
                rebinds.set(rebinds.get() + 1);
                Ok(())
            },
        )
        .await
        .unwrap();
        assert_eq!(rebinds.get(), 0);
    }

    #[tokio::test]
    async fn repeated_missing_scope_reads_remain_unavailable_and_renew_only_when_due() {
        let mut renew_after = None;
        let reads = Cell::new(0);
        let preparations = Cell::new(0);
        for poll in 0..12 {
            if poll == 10 {
                renew_after = Some(Instant::now());
            }
            let result = observe_development_run_access(
                enabled_mode(),
                async {
                    reads.set(reads.get() + 1);
                    Ok(observed(false, "LOCAL_APP_SESSION_REVOKED", ""))
                },
                async {
                    renew_after = Some(
                        renew_missing_scope_when_due(renew_after, async {
                            preparations.set(preparations.get() + 1);
                            Ok(Duration::from_secs(10))
                        })
                        .await?,
                    );
                    Ok(())
                },
            )
            .await
            .unwrap();
            assert_eq!(result, observed(false, "LOCAL_APP_SESSION_REVOKED", ""));
        }
        assert_eq!(reads.get(), 12);
        assert_eq!(preparations.get(), 2);
    }

    #[tokio::test(flavor = "current_thread")]
    async fn observation_failure_does_not_prepare_or_rebind_a_process() {
        let rebinds = Cell::new(0);
        let result = observe_development_run_access(
            enabled_mode(),
            async {
                Err(NimiHostError::new(
                    NimiHostErrorReasonCode::RuntimeServiceUnavailable,
                    true,
                ))
            },
            async {
                rebinds.set(rebinds.get() + 1);
                Ok(())
            },
        )
        .await;
        let error = result.unwrap_err();
        assert_eq!(
            error.reason_code(),
            NimiHostErrorReasonCode::RuntimeServiceUnavailable
        );
        assert!(error.retryable());
        assert_eq!(rebinds.get(), 0);
    }

    #[tokio::test(flavor = "current_thread")]
    async fn new_transport_rebinds_without_trusting_or_querying_an_old_scope() {
        let rebinds = Cell::new(0);
        rebind_development_launch_witness(async {
            rebinds.set(rebinds.get() + 1);
            Ok(())
        })
        .await
        .unwrap();
        assert_eq!(rebinds.get(), 1);
    }

    #[tokio::test(flavor = "current_thread")]
    async fn failed_fresh_launch_is_not_reported_as_success_or_retried_here() {
        let rebinds = Cell::new(0);
        let result = observe_development_run_access(
            enabled_mode(),
            async { Ok(observed(false, "LOCAL_APP_SESSION_REVOKED", "")) },
            async {
                rebinds.set(rebinds.get() + 1);
                Err(NimiHostError::new(
                    NimiHostErrorReasonCode::LocalDevelopmentSupervisorRequired,
                    false,
                ))
            },
        )
        .await;
        assert_eq!(
            result.unwrap_err().reason_code(),
            NimiHostErrorReasonCode::LocalDevelopmentSupervisorRequired
        );
        assert_eq!(rebinds.get(), 1);
    }

    #[tokio::test(flavor = "current_thread")]
    async fn disabled_or_unavailable_developer_mode_blocks_the_active_scope_shortcut() {
        for (state, reason, retryable) in [
            (
                crate::DeveloperModeState::Disabled,
                NimiHostErrorReasonCode::LocalAppDeveloperModeDisabled,
                false,
            ),
            (
                crate::DeveloperModeState::Unavailable,
                NimiHostErrorReasonCode::LocalAppOperationUnavailable,
                true,
            ),
        ] {
            let probes = Cell::new(0);
            let rebinds = Cell::new(0);
            let error = observe_development_run_access(
                async { Ok(DeveloperModeStatus { state, revision: 2 }) },
                async {
                    probes.set(probes.get() + 1);
                    Ok(observed(
                        true,
                        "ACTION_EXECUTED",
                        "execution_scope_existing",
                    ))
                },
                async {
                    rebinds.set(rebinds.get() + 1);
                    Ok(())
                },
            )
            .await
            .unwrap_err();
            assert_eq!(error.reason_code(), reason);
            assert_eq!(error.retryable(), retryable);
            assert_eq!(probes.get(), 0);
            assert_eq!(rebinds.get(), 0);
        }
    }

    #[tokio::test(flavor = "current_thread")]
    async fn failed_developer_mode_read_does_not_consult_old_scope_or_rebind() {
        let error = observe_development_run_access(
            async {
                Err(NimiHostError::new(
                    NimiHostErrorReasonCode::RuntimeServiceUnavailable,
                    true,
                ))
            },
            async { panic!("unknown mode must not consult a scope projection") },
            async { panic!("unknown mode must not prepare a launch") },
        )
        .await
        .unwrap_err();
        assert_eq!(
            error.reason_code(),
            NimiHostErrorReasonCode::RuntimeServiceUnavailable
        );
        assert!(error.retryable());
    }
}

#[cfg(feature = "windows-source-local-development")]
fn live_supervised_development_rebind_candidates(
    registry: &SupervisedDevelopmentRegistry,
) -> Result<Vec<([u8; 32], LocalDevelopmentLaunchRequest, u32)>, ProtectedCarrierError> {
    Ok({
        let entries = registry.lock().map_err(|_| untrusted())?;
        entries
            .iter()
            .filter(|(_, entry)| entry.process.running())
            .map(|(run_id, entry)| (*run_id, entry.request.clone(), entry.process.id()))
            .collect::<Vec<_>>()
    })
}

#[cfg(feature = "windows-source-local-development")]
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
    // Desktop still needs the exited child's real terminal status. Only its
    // explicit terminate/release path drops the retained process witness.
    Ok(stale)
}

#[cfg(all(test, feature = "windows-source-local-development"))]
mod terminal_witness_tests {
    use super::*;

    #[tokio::test]
    async fn renewal_and_stale_rebind_keep_real_exited_child_status_until_owner_cleanup() {
        let executable = std::path::PathBuf::from(std::env::var_os("SystemRoot").unwrap())
            .join("System32/cmd.exe");
        let root =
            std::env::temp_dir().join(format!("nimi-terminal-witness-{}", std::process::id()));
        std::fs::create_dir_all(&root).unwrap();
        let profile =
            crate::host_profile::prepare(Some(crate::host_profile::test_profile_projection(&root)))
                .unwrap();
        let args = vec!["/d".to_string(), "/c".to_string(), "exit 75".to_string()];
        let mut process = crate::windows_supervised_process::SupervisedDevelopmentProcess::create_runtime_authorized(&executable, &args, &root, &profile).unwrap();
        let pid = process.id();
        process.resume().unwrap();
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(5);
        while process.exit_code().unwrap().is_none() {
            assert!(std::time::Instant::now() < deadline, "child did not exit");
            tokio::time::sleep(std::time::Duration::from_millis(10)).await;
        }
        assert_eq!(process.exit_code().unwrap(), Some(75));
        let run_id = [9; 32];
        let registry = Arc::new(Mutex::new(HashMap::from([(
            run_id,
            SupervisedDevelopmentEntry {
                process,
                renew_after: None,
                request: LocalDevelopmentLaunchRequest {
                    registration_handle: [8; 32],
                    supervisor_run_id: run_id,
                    shell_kind: crate::LocalDevelopmentShellKind::Electron,
                    host_executable_path: executable,
                    renderer_origin: "http://127.0.0.1:1524".to_string(),
                    host_arguments: args,
                    working_directory: root.clone(),
                },
            },
        )])));
        // The real renewal order reads candidates before Desktop polls status.
        assert!(live_supervised_development_rebind_candidates(&registry)
            .unwrap()
            .is_empty());
        rebind_supervised_development_processes(
            tonic::transport::Endpoint::from_static("http://127.0.0.1:1").connect_lazy(),
            registry.clone(),
            Arc::new(AsyncMutex::new(())),
        )
        .await
        .unwrap();
        assert!(discard_stale_supervised_development_rebind(&registry, run_id, pid).unwrap());
        assert_eq!(
            registry
                .lock()
                .unwrap()
                .get(&run_id)
                .unwrap()
                .process
                .exit_code()
                .unwrap(),
            Some(75)
        );
        drop(registry.lock().unwrap().remove(&run_id));
        assert!(registry.lock().unwrap().is_empty());
        std::fs::remove_dir_all(root).unwrap();
    }
}

#[cfg(feature = "windows-source-local-development")]
async fn verify_source_local_development_runtime_readiness(
    channel: Channel,
) -> Result<(), ProtectedCarrierError> {
    crate::windows_local_development::get_developer_mode_status(channel)
        .await
        .map(|_| ())
        .map_err(|error| {
            diagnose_desktop_session(&format!(
                "readiness-failed-{}",
                error.reason_code().as_str()
            ));
            if error.retryable() {
                unavailable()
            } else {
                untrusted()
            }
        })
}

#[cfg(feature = "windows-source-local-development")]
impl WindowsDesktopControl {
    async fn observe_supervised_run(
        &self,
        request: crate::LocalDevelopmentRunAccessRequest,
    ) -> Result<crate::LocalDevelopmentRunAccess, NimiHostError> {
        let channel = self.channel();
        let _renewal = self.development_rebind_gate.lock().await;
        let run_id = request.supervisor_run_id;
        let candidate = self
            .development_processes
            .lock()
            .map_err(|_| NimiHostError::from(untrusted()))?
            .get(&run_id)
            .filter(|entry| {
                entry.request.registration_handle == request.registration_handle
                    && entry.process.running()
            })
            .map(|entry| (entry.request.clone(), entry.process.id(), entry.renew_after));
        let Some((launch, pid, renew_after)) = candidate else {
            return crate::windows_local_development::run_access(channel, request).await;
        };
        let set_renew_after = |next| -> Result<(), NimiHostError> {
            let mut entries = self
                .development_processes
                .lock()
                .map_err(|_| NimiHostError::from(untrusted()))?;
            if let Some(entry) = entries
                .get_mut(&run_id)
                .filter(|entry| entry.process.id() == pid)
            {
                entry.renew_after = next;
            }
            Ok(())
        };
        let current = observe_development_run_access(
            crate::windows_local_development::get_developer_mode_status(channel.clone()),
            crate::windows_local_development::run_access(channel.clone(), request),
            async {
                let next = renew_missing_scope_when_due(
                    renew_after,
                    crate::windows_local_development::rebind_host(channel.clone(), launch, pid),
                )
                .await?;
                set_renew_after(Some(next))
            },
        )
        .await?;
        if current.available {
            set_renew_after(None)?;
        }
        Ok(current)
    }
}

#[cfg(feature = "windows-source-local-development")]
async fn renew_missing_scope_when_due(
    renew_after: Option<Instant>,
    rebind: impl Future<Output = Result<Duration, NimiHostError>>,
) -> Result<Instant, NimiHostError> {
    if let Some(next) = renew_after.filter(|next| Instant::now() < *next) {
        return Ok(next);
    }
    // Renew one supervisor poll before the owner deadline. This is a work
    // schedule only: every access observation still reads the live owner.
    let lifetime = rebind.await?;
    Instant::now()
        .checked_add(lifetime.saturating_sub(Duration::from_secs(2)))
        .ok_or_else(|| NimiHostError::from(untrusted()))
}

pub(crate) async fn open_verified_runtime_channel(
    pipe_name: &'static str,
) -> Result<(Channel, VerifiedRuntimePeer), ProtectedCarrierError> {
    #[cfg(not(feature = "windows-source-local-development"))]
    let resolved_pipe_name = pipe_name.to_string();
    #[cfg(feature = "windows-source-local-development")]
    let resolved_pipe_name = {
        let role = match pipe_name {
            RUNTIME_PROTECTED_PIPE_NAME => WindowsSourcePipeRole::Desktop,
            SOURCE_LOCAL_APP_PIPE_REF => WindowsSourcePipeRole::LocalApp,
            _ => return Err(untrusted()),
        };
        let user_sid = crate::windows_peer_trust::current_user_sid()?;
        source_pipe_name(&user_sid, role).map_err(|_| untrusted())?
    };

    #[cfg(not(feature = "windows-source-local-development"))]
    let expected_pid = {
        let before = query_service_status()?;
        let pid = running_service_pid(&before)?;
        diagnose_desktop_session("service-running");
        pid
    };
    #[cfg(not(feature = "windows-source-local-development"))]
    let pipe = ClientOptions::new()
        .open(&resolved_pipe_name)
        .map_err(|_| unavailable())?;
    #[cfg(feature = "windows-source-local-development")]
    let pipe = open_source_runtime_pipe(&resolved_pipe_name).await?;
    diagnose_desktop_session("pipe-opened");
    let pipe_server_pid = named_pipe_server_pid_from_handle(pipe.as_raw_handle() as HANDLE)?;
    #[cfg(not(feature = "windows-source-local-development"))]
    {
        let after = query_service_status()?;
        let observed_pid = running_service_pid(&after)?;
        validate_stable_server_binding(expected_pid, observed_pid, pipe_server_pid)?;
        diagnose_desktop_session("pipe-service-binding-verified");
    }
    let runtime_peer = verify_runtime_peer(pipe_server_pid)?;
    diagnose_desktop_session("runtime-peer-verified");
    let channel = channel_from_verified_pipe(pipe).await.map_err(|_| {
        diagnose_desktop_session("grpc-channel-open-failed");
        unavailable()
    })?;
    diagnose_desktop_session("grpc-channel-opened");
    Ok((channel, runtime_peer))
}

#[cfg(feature = "windows-source-local-development")]
async fn open_source_runtime_pipe(name: &str) -> Result<NamedPipeClient, ProtectedCarrierError> {
    ClientOptions::new().open(name).map_err(|error| {
        // The OS error tells a busy pipe, whose one instance Runtime still
        // serves to another connection, from a pipe no Runtime listens on.
        diagnose_desktop_session(&format!(
            "pipe-open-failed-os-{}",
            error.raw_os_error().unwrap_or(-1)
        ));
        unavailable()
    })
}

async fn shared_verified_desktop_runtime_session(
) -> Result<Arc<VerifiedDesktopRuntimeSession>, ProtectedCarrierError> {
    #[cfg(feature = "windows-source-local-development")]
    {
        return validate_before_caching_source_session(
            desktop_runtime_session_cache(),
            |cached| async move {
                let (session, new_transport) = match cached {
                    Some(session) if session._runtime_peer.running() => (session, false),
                    Some(_) => {
                        diagnose_desktop_session("cached-runtime-peer-exited");
                        (open_source_desktop_runtime_session().await?, true)
                    }
                    None => (open_source_desktop_runtime_session().await?, true),
                };
                // A maintenance Runtime serves no development rebind or
                // readiness roundtrip; its typed mode was read on open.
                if session.service_mode == RuntimeServiceMode::Ordinary {
                    if new_transport {
                        rebind_supervised_development_processes(
                            session.channel.clone(),
                            development_process_registry(),
                            development_rebind_gate(),
                        )
                        .await?;
                    }
                    verify_source_local_development_runtime_readiness(session.channel.clone())
                        .await?;
                }
                diagnose_desktop_session("source-session-validated");
                Ok(session)
            },
        )
        .await;
    }
    #[cfg(not(feature = "windows-source-local-development"))]
    {
        let mut slot = desktop_runtime_session_cache().lock().await;
        if let Some(session) = slot.as_ref() {
            return Ok(session.clone());
        }

        let (channel, runtime_peer) =
            open_verified_runtime_channel(RUNTIME_PROTECTED_PIPE_NAME).await?;
        diagnose_desktop_session("open-desktop-session-started");
        let mut auth = crate::grpc_limits::runtime_auth_client(channel.clone());
        let opened = auth
            .open_desktop_session(OpenDesktopSessionRequest {})
            .await
            .map_err(|status| {
                diagnose_desktop_session(&format!(
                    "open-failed-{}-{}",
                    status.code(),
                    crate::grpc_status::runtime_reason(&status)
                        .unwrap_or_else(|| "no-runtime-reason".to_string())
                ));
                untrusted()
            })?
            .into_inner();
        let desktop_session_id: [u8; 32] = opened
            .desktop_session_id
            .try_into()
            .map_err(|_| untrusted())?;
        let runtime_boot_epoch: [u8; 32] = opened
            .runtime_boot_epoch
            .try_into()
            .map_err(|_| untrusted())?;
        if desktop_session_id == [0u8; 32] || runtime_boot_epoch == [0u8; 32] {
            diagnose_desktop_session("invalid-session-identity");
            return Err(untrusted());
        }
        diagnose_desktop_session("opened");
        let service_mode =
            crate::runtime_service_mode::read_runtime_service_mode(channel.clone()).await?;
        let session = Arc::new(VerifiedDesktopRuntimeSession {
            channel,
            service_mode,
            _runtime_peer: runtime_peer,
            _desktop_session_id: desktop_session_id,
            runtime_boot_epoch,
        });
        *slot = Some(session.clone());
        Ok(session)
    }
}

#[cfg(feature = "windows-source-local-development")]
async fn open_source_desktop_runtime_session(
) -> Result<Arc<VerifiedDesktopRuntimeSession>, ProtectedCarrierError> {
    let (channel, runtime_peer) =
        open_verified_runtime_channel(RUNTIME_PROTECTED_PIPE_NAME).await?;
    diagnose_desktop_session("opened-direct");
    let service_mode =
        crate::runtime_service_mode::read_runtime_service_mode(channel.clone()).await?;
    Ok(Arc::new(VerifiedDesktopRuntimeSession {
        channel,
        service_mode,
        _runtime_peer: runtime_peer,
    }))
}

fn diagnose_desktop_session(stage: &str) {
    if std::env::var_os("NIMI_PROTECTED_LOCAL_DIAGNOSTICS").as_deref()
        == Some(std::ffi::OsStr::new("1"))
    {
        eprintln!("[protected-local desktop-session] stage={stage}");
    }
}

/// Returns a clone of the verified Desktop control channel shared by status,
/// control, unary, and streaming calls. Service-backed Windows opens one
/// boot-scoped Desktop session; source-local Windows retains the exact direct
/// Runtime peer instead. No portable authority or caller-selected endpoint
/// crosses this boundary.
pub async fn open_verified_desktop_runtime_channel() -> Result<Channel, ProtectedCarrierError> {
    Ok(shared_verified_desktop_runtime_session()
        .await?
        .channel
        .clone())
}

/// Drops Kit's owner-side reference after a verified disconnect or Runtime
/// replacement so the next call must repeat the full fixed-service handshake.
pub async fn invalidate_verified_desktop_runtime_channel() {
    if let Some(cache) = DESKTOP_RUNTIME_SESSION.get() {
        cache.lock().await.take();
    }
}

async fn channel_from_verified_pipe(
    pipe: NamedPipeClient,
) -> Result<Channel, ProtectedCarrierError> {
    let pipe = Arc::new(Mutex::new(Some(pipe)));
    let connector = service_fn(move |_| {
        let client = pipe
            .lock()
            .map_err(|_| io::Error::other("protected pipe connector poisoned"))
            .and_then(|mut pipe| {
                pipe.take()
                    .ok_or_else(|| io::Error::other("protected pipe already consumed"))
            })
            .map(TokioIo::new);
        async move { client }
    });
    crate::grpc_limits::protected_runtime_endpoint()
        .connect_with_connector(connector)
        .await
        .map_err(|_| untrusted())
}

#[cfg(not(feature = "windows-source-local-development"))]
fn service_manager() -> Result<ServiceManager, ProtectedCarrierError> {
    ServiceManager::local_computer(None::<&str>, ServiceManagerAccess::CONNECT)
        .map_err(|_| unavailable())
}

#[cfg(not(feature = "windows-source-local-development"))]
fn query_service_state(access: ServiceAccess) -> Result<ServiceState, ProtectedCarrierError> {
    let manager = service_manager()?;
    let service = manager
        .open_service(RUNTIME_SERVICE_NAME, access)
        .map_err(|_| unavailable())?;
    service
        .query_status()
        .map(|status| status.current_state)
        .map_err(|_| unavailable())
}

fn unavailable() -> ProtectedCarrierError {
    ProtectedCarrierError::new(ProtectedCarrierReasonCode::RuntimeServiceUnavailable, true)
}

fn untrusted() -> ProtectedCarrierError {
    ProtectedCarrierError::new(ProtectedCarrierReasonCode::RuntimeServiceUntrusted, false)
}

#[cfg(not(feature = "windows-source-local-development"))]
fn repair_required() -> ProtectedCarrierError {
    ProtectedCarrierError::new(
        ProtectedCarrierReasonCode::RuntimeServiceRepairRequired,
        false,
    )
}

#[cfg(not(feature = "windows-source-local-development"))]
fn verify_fixed_pipe_scm_binding() -> Result<(), ProtectedCarrierError> {
    let before = query_service_status()?;
    let expected_pid = running_service_pid(&before)?;
    let pipe = open_fixed_runtime_pipe()?;
    let pipe_server_pid = named_pipe_server_pid(&pipe)?;
    let after = query_service_status()?;
    let observed_pid = running_service_pid(&after)?;
    validate_stable_server_binding(expected_pid, observed_pid, pipe_server_pid)?;
    verify_runtime_peer(pipe_server_pid).map(|_| ())
}

#[cfg(not(feature = "windows-source-local-development"))]
fn query_service_status() -> Result<windows_service::service::ServiceStatus, ProtectedCarrierError>
{
    let manager = service_manager()?;
    let service = manager
        .open_service(RUNTIME_SERVICE_NAME, ServiceAccess::QUERY_STATUS)
        .map_err(|_| unavailable())?;
    service.query_status().map_err(|_| unavailable())
}

#[cfg(not(feature = "windows-source-local-development"))]
fn running_service_pid(
    status: &windows_service::service::ServiceStatus,
) -> Result<u32, ProtectedCarrierError> {
    if status.current_state != ServiceState::Running {
        return Err(unavailable());
    }
    status
        .process_id
        .filter(|pid| *pid != 0)
        .ok_or_else(untrusted)
}

#[cfg(not(feature = "windows-source-local-development"))]
fn open_fixed_runtime_pipe() -> Result<File, ProtectedCarrierError> {
    OpenOptions::new()
        .read(true)
        .write(true)
        .open(RUNTIME_PROTECTED_PIPE_NAME)
        .map_err(|_| unavailable())
}

#[cfg(not(feature = "windows-source-local-development"))]
fn named_pipe_server_pid(pipe: &File) -> Result<u32, ProtectedCarrierError> {
    named_pipe_server_pid_from_handle(pipe.as_raw_handle() as HANDLE)
}

fn named_pipe_server_pid_from_handle(handle: HANDLE) -> Result<u32, ProtectedCarrierError> {
    if handle.is_null() {
        return Err(untrusted());
    }
    let mut pid = 0u32;
    // SAFETY: `handle` is borrowed from a live `File`, the output pointer is
    // valid for one u32, and neither value escapes this call.
    let succeeded = unsafe { GetNamedPipeServerProcessId(handle, &mut pid) };
    if succeeded == 0 || pid == 0 {
        return Err(untrusted());
    }
    Ok(pid)
}

#[cfg(not(feature = "windows-source-local-development"))]
fn validate_stable_server_binding(
    before_pid: u32,
    after_pid: u32,
    pipe_server_pid: u32,
) -> Result<(), ProtectedCarrierError> {
    if before_pid == 0
        || after_pid == 0
        || pipe_server_pid == 0
        || before_pid != after_pid
        || before_pid != pipe_server_pid
    {
        return Err(untrusted());
    }
    Ok(())
}
