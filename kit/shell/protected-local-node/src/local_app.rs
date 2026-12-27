use super::*;
use base64::Engine;
use nimi_shell_protected_local::LocalAppConversationFollowUpCancelRequest;
use nimi_shell_protected_local::{
    LocalAppVideoSessionFrameRequest, LocalAppVideoSessionOpenRequest,
    LocalAppVideoSessionScopeRequest,
};
use std::{
    collections::HashMap,
    sync::{
        atomic::{AtomicU64, Ordering},
        OnceLock,
    },
};
use tokio::sync::watch;
use tokio::task::JoinHandle;

type ConversationStreamRegistry = HashMap<String, Arc<ConversationStream>>;
struct ConversationStream {
    receiver: Mutex<Option<LocalAppConversationSubscriptionReceiver>>,
    close_tx: watch::Sender<bool>,
}
static CONVERSATION_STREAMS: OnceLock<Mutex<ConversationStreamRegistry>> = OnceLock::new();
static CONVERSATION_STREAM_COUNTER: AtomicU64 = AtomicU64::new(1);
const MAX_CONVERSATION_STREAMS: usize = 8;

type RealtimeStreamRegistry = HashMap<String, Arc<RealtimeStream>>;
struct RealtimeStream {
    receiver: Mutex<Option<LocalAppRealtimeSubscriptionReceiver>>,
    close_tx: watch::Sender<bool>,
}
static REALTIME_STREAMS: OnceLock<Mutex<RealtimeStreamRegistry>> = OnceLock::new();
static REALTIME_STREAM_COUNTER: AtomicU64 = AtomicU64::new(1);
const MAX_REALTIME_STREAMS: usize = 16;

enum ConversationVoiceCancellation {
    Pending,
    Active(Arc<Notify>),
}

static CONVERSATION_VOICE_CANCELLATIONS: OnceLock<
    Mutex<HashMap<String, ConversationVoiceCancellation>>,
> = OnceLock::new();

fn conversation_voice_cancellations(
) -> &'static Mutex<HashMap<String, ConversationVoiceCancellation>> {
    CONVERSATION_VOICE_CANCELLATIONS.get_or_init(|| Mutex::new(HashMap::new()))
}

type ScenarioStreamRegistry = HashMap<String, Arc<ScenarioStream>>;
struct ScenarioStream {
    session: std::sync::Weak<CachedLocalAppSession>,
    receiver: Mutex<Option<LocalAppScenarioStreamReceiver>>,
    close_tx: watch::Sender<bool>,
}
static SCENARIO_JOB_STREAMS: OnceLock<Mutex<ScenarioStreamRegistry>> = OnceLock::new();
static TEXT_TURN_STREAMS: OnceLock<Mutex<ScenarioStreamRegistry>> = OnceLock::new();
static SCENARIO_STREAM_COUNTER: AtomicU64 = AtomicU64::new(1);

#[napi(js_name = "localAppVisualSessionOpen")]
pub async fn local_app_visual_session_open(input: NativeVisualSessionOpenInput) -> NativeJsonOutcome {
    invoke_agent(|session| async move {
        session.visual_session_open(nimi_shell_protected_local::LocalAppVisualSessionOpenRequest {
            mode: input.mode,
            persona: input.persona,
            voice_asset_id: input.voice_asset_id,
            transform_kind: input.transform_kind,
            instruction: input.instruction,
            image_artifact_ids: input.image_artifact_ids,
            portrait_artifact_id: input.portrait_artifact_id,
            resolution: input.resolution,
            selection: input.selection,
            route_policy: input.route_policy,
        }).await
    }).await
}

#[napi(js_name = "localAppVisualSessionAppend")]
pub async fn local_app_visual_session_append(input: NativeVisualSessionAppendInput) -> NativeJsonOutcome {
    invoke_agent(|session| async move {
        session.visual_session_append(nimi_shell_protected_local::LocalAppVisualSessionAppendRequest {
            reference_kind: input.reference_kind,
            image_artifact_id: input.image_artifact_id,
            transform_kind: input.transform_kind,
            instruction: input.instruction,
            image_artifact_ids: input.image_artifact_ids,
            visual_session_id: input.visual_session_id,
            generation: input.generation,
            sequence: input.sequence,
            kind: input.kind,
            text: input.text,
            pcm_base64: input.pcm_base64,
        }).await
    }).await
}

#[napi(js_name = "localAppVisualSessionInterrupt")]
pub async fn local_app_visual_session_interrupt(input: NativeVisualSessionInterruptInput) -> NativeJsonOutcome {
    invoke_agent(|session| async move {
        session.visual_session_interrupt(nimi_shell_protected_local::LocalAppVisualSessionInterruptRequest {
            visual_session_id: input.visual_session_id,
            generation: input.generation,
        }).await
    }).await
}

#[napi(js_name = "localAppVisualSessionWaitForEnd")]
pub async fn local_app_visual_session_wait_for_end(input: NativeVisualSessionCloseInput) -> NativeJsonOutcome {
    invoke_agent(|session| async move {
        session.visual_session_wait_for_end(input.visual_session_id).await
    }).await
}

#[napi(js_name = "localAppVisualSessionClose")]
pub async fn local_app_visual_session_close(input: NativeVisualSessionCloseInput) -> NativeJsonOutcome {
    invoke_agent(|session| async move {
        session.visual_session_close(nimi_shell_protected_local::LocalAppVisualSessionCloseRequest {
            visual_session_id: input.visual_session_id,
        }).await
    }).await
}

#[napi(js_name = "localAppVideoSessionOpen")]
pub async fn local_app_video_session_open(input: NativeVideoSessionOpenInput) -> NativeJsonOutcome {
    invoke_agent(|session| async move {
        session
            .video_session_open(LocalAppVideoSessionOpenRequest {
                reference_image_artifact_id: input.reference_image_artifact_id,
                width: input.width,
                height: input.height,
                pixel_format: input.pixel_format,
                selection: input.selection,
                route_policy: input.route_policy,
            })
            .await
    })
    .await
}
#[napi(js_name = "localAppVideoSessionSubmit")]
pub async fn local_app_video_session_submit(
    input: NativeVideoSessionFrameInput,
) -> NativeJsonOutcome {
    let generation = match native_realtime_generation(&input.generation) {
        Ok(value) => value,
        Err(error) => return NativeJsonOutcome::error(error),
    };
    let sequence = match native_realtime_generation(&input.sequence) {
        Ok(value) => value,
        Err(error) => return NativeJsonOutcome::error(error),
    };
    let timestamp_us = if input.timestamp_us == "0" {
        0
    } else {
        match native_realtime_generation(&input.timestamp_us) {
            Ok(value) => value,
            Err(error) => return NativeJsonOutcome::error(error),
        }
    };
    invoke_agent(|session| async move {
        session
            .video_session_submit(LocalAppVideoSessionFrameRequest {
                video_session_id: input.video_session_id,
                generation,
                sequence,
                timestamp_us,
                frame_base64: input.frame_base64,
            })
            .await
    })
    .await
}
#[napi(js_name = "localAppVideoSessionRead")]
pub async fn local_app_video_session_read(
    input: NativeVideoSessionScopeInput,
) -> NativeJsonOutcome {
    let generation = match native_realtime_generation(&input.generation) {
        Ok(value) => value,
        Err(error) => return NativeJsonOutcome::error(error),
    };
    invoke_agent(|session| async move {
        session
            .video_session_read(LocalAppVideoSessionScopeRequest {
                video_session_id: input.video_session_id,
                generation,
            })
            .await
    })
    .await
}
#[napi(js_name = "localAppVideoSessionClose")]
pub async fn local_app_video_session_close(
    input: NativeVideoSessionScopeInput,
) -> NativeJsonOutcome {
    let generation = match native_realtime_generation(&input.generation) {
        Ok(value) => value,
        Err(error) => return NativeJsonOutcome::error(error),
    };
    invoke_agent(|session| async move {
        session
            .video_session_close(LocalAppVideoSessionScopeRequest {
                video_session_id: input.video_session_id,
                generation,
            })
            .await
    })
    .await
}
const MAX_SCENARIO_STREAMS: usize = 8;
const MAX_ASSET_STREAMS: usize = 8;
const MAX_ASSET_CHUNK_BYTES: usize = 1024 * 1024;

type AssetWriteTask = JoinHandle<Result<serde_json::Value, LocalAppOperationError>>;

struct AssetWriteStream {
    session: std::sync::Weak<CachedLocalAppSession>,
    sender: Option<tokio::sync::mpsc::Sender<Vec<u8>>>,
    task: Option<AssetWriteTask>,
    cancel: tokio::task::AbortHandle,
}
impl AssetWriteStream {
    fn new(session: std::sync::Weak<CachedLocalAppSession>, sender: tokio::sync::mpsc::Sender<Vec<u8>>, task: AssetWriteTask) -> Self {
        Self { session, sender: Some(sender), cancel: task.abort_handle(), task: Some(task) }
    }
}
type AssetWriteRegistry = HashMap<String, AssetWriteStream>;
type AssetReadRegistry = HashMap<String, Arc<Mutex<LocalAppAssetReadReceiver>>>;
static ASSET_WRITE_STREAMS: OnceLock<Mutex<AssetWriteRegistry>> = OnceLock::new();
static ASSET_READ_STREAMS: OnceLock<Mutex<AssetReadRegistry>> = OnceLock::new();
static ASSET_STREAM_COUNTER: AtomicU64 = AtomicU64::new(1);

fn asset_write_streams() -> &'static Mutex<AssetWriteRegistry> {
    ASSET_WRITE_STREAMS.get_or_init(|| Mutex::new(HashMap::new()))
}

fn abort_asset_writes(streams: &mut AssetWriteRegistry) {
    for (_, stream) in streams.drain() {
        stream.cancel.abort();
    }
}

fn asset_read_streams() -> &'static Mutex<AssetReadRegistry> {
    ASSET_READ_STREAMS.get_or_init(|| Mutex::new(HashMap::new()))
}

fn conversation_streams() -> &'static Mutex<ConversationStreamRegistry> {
    CONVERSATION_STREAMS.get_or_init(|| Mutex::new(HashMap::new()))
}

fn realtime_streams() -> &'static Mutex<RealtimeStreamRegistry> {
    REALTIME_STREAMS.get_or_init(|| Mutex::new(HashMap::new()))
}

fn scenario_job_streams() -> &'static Mutex<ScenarioStreamRegistry> {
    SCENARIO_JOB_STREAMS.get_or_init(|| Mutex::new(HashMap::new()))
}

fn text_turn_streams() -> &'static Mutex<ScenarioStreamRegistry> {
    TEXT_TURN_STREAMS.get_or_init(|| Mutex::new(HashMap::new()))
}

#[napi(js_name = "localAppSessionStatus")]
pub async fn local_app_session_status() -> NativeJsonOutcome {
    let session = match current_or_open_session().await {
        Ok(session) => session,
        Err(error) => return NativeJsonOutcome::error(error),
    };
    match session.session_status().await {
        Ok(status) => NativeJsonOutcome::success(project_session_status(status)),
        Err(error) => {
            clear_session_on_transport_failure(&session, &error).await;
            NativeJsonOutcome::error(error)
        }
    }
}

/// One process-local cancellation handle for an idle protected-session wait.
#[napi]
pub struct LocalAppSessionObservation {
    canceled: watch::Sender<bool>,
}

#[napi]
impl LocalAppSessionObservation {
    #[napi]
    pub fn close(&self) {
        self.canceled.send_replace(true);
    }

    #[napi]
    pub async fn wait(&self) -> NativeJsonOutcome {
        let waiting = async {
            let session = LOCAL_APP_SESSION.lock().await.session.clone()?;
            let result = session.wait_for_session_end().await;
            Some((session, result))
        };
        self.wait_on(waiting, clear_session_on_transport_failure).await
    }
}

impl LocalAppSessionObservation {
    async fn wait_on<T>(
        &self,
        waiting: impl Future<Output = Option<(Arc<T>, Result<(), LocalAppOperationError>)>>,
        invalidate: impl AsyncFnOnce(&Arc<T>, &LocalAppOperationError),
    ) -> NativeJsonOutcome {
        let mut cancel = self.canceled.subscribe();
        let result = tokio::select! {
            biased;
            _ = cancel.wait_for(|closed| *closed) => return NativeJsonOutcome::success(json!({})),
            result = waiting => result,
        };
        match result {
            None => NativeJsonOutcome::error(LocalAppOperationError::new(LocalAppReasonCode::Revoked, false)),
            Some((_, Ok(()))) => NativeJsonOutcome::success(json!({})),
            Some((session, Err(error))) => {
                // Finish invalidating the exact observed transport before the Host can rebind.
                if lost_local_app_transport(error.reason_code()) {
                    invalidate(&session, &error).await;
                }
                NativeJsonOutcome::error(error)
            }
        }
    }
}

#[napi(js_name = "localAppObserveSessionEnd")]
pub fn local_app_observe_session_end() -> LocalAppSessionObservation {
    LocalAppSessionObservation {
        canceled: watch::channel(false).0,
    }
}

#[napi(js_name = "localAppSessionRenew")]
pub async fn local_app_session_renew() -> NativeJsonOutcome {
    let session = match current_or_open_session().await {
        Ok(session) => session,
        Err(error) => return NativeJsonOutcome::error(error),
    };
    match session.renew_technical_session().await {
        Ok(status) => NativeJsonOutcome::success(project_session_status(status)),
        Err(error) => {
            clear_session_on_transport_failure(&session, &error).await;
            NativeJsonOutcome::error(error)
        }
    }
}

// @nimi-authority: rule.nimi.runtime.protected-session.r016
// Kit fences old business work before calling this main-process-only operation.
// Runtime revalidates the verified Host; this accepts no selector or credential.
static LOCAL_APP_BINDING_GENERATION: AtomicU64 = AtomicU64::new(0);
struct LocalAppRebindGuard;
impl Drop for LocalAppRebindGuard {
    fn drop(&mut self) {
        LOCAL_APP_BINDING_GENERATION.fetch_add(1, Ordering::AcqRel);
    }
}
#[napi(js_name = "localAppSessionRebind")]
pub async fn local_app_session_rebind() -> NativeJsonOutcome {
    let generation = LOCAL_APP_BINDING_GENERATION.load(Ordering::Acquire);
    if generation % 2 != 0
        || LOCAL_APP_BINDING_GENERATION
            .compare_exchange(
                generation,
                generation + 1,
                Ordering::AcqRel,
                Ordering::Acquire,
            )
            .is_err()
    {
        return NativeJsonOutcome::error(LocalAppOperationError::new(
            LocalAppReasonCode::RuntimeUnauthenticated,
            false,
        ));
    }
    let _rebinding = LocalAppRebindGuard;
    let mut cache = LOCAL_APP_SESSION.lock().await;
    close_all_agent_session_streams().await;
    close_all_local_app_tunnels().await;
    if !cache.transport_lost() {
        if let Some(session) = cache.session.as_ref() {
            // Input producers may otherwise hold the native client-write
            // guard forever. Drop only these local receivers/tasks; none of
            // this cleanup acquires the session-cache lock or sends an RPC.
            abort_asset_writes(&mut *asset_write_streams().lock().await);
            close_all_agent_session_streams().await;
            close_all_local_app_tunnels().await;
            let status = if session.can_retry_initial_bootstrap() {
                session
                    .renew_technical_session()
                    .await
                    .map(|status| (status, session.0.clone()))
            } else {
                session.rebind_technical_session().await.map(|rebound| {
                    (
                        rebound.status,
                        Arc::<dyn NimiLocalAppSession>::from(rebound.session),
                    )
                })
            };
            return match status {
                Ok((status, next)) => {
                    cache.session = Some(Arc::new(CachedLocalAppSession(next)));
                    cache.invalidated = None;
                    NativeJsonOutcome::success(project_session_status(status))
                }
                Err(error) => {
                    cache.invalidated = Some(error.clone());
                    NativeJsonOutcome::error(error)
                }
            };
        }
    }
    // A lost transport cannot use Rebind. Fresh Open still requires a new
    // legitimate launch witness from the supervisor; it cannot revive a stop.
    cache.session = None;
    cache.invalidated = Some(LocalAppOperationError::new(
        LocalAppReasonCode::RuntimeUnauthenticated,
        false,
    ));
    let opened = match PlatformLocalAppCarrier::default()
        .open_local_app_session()
        .await
    {
        Ok(opened) => Arc::<dyn NimiLocalAppSession>::from(opened),
        Err(error) => {
            cache.invalidated = Some(error.clone());
            return NativeJsonOutcome::error(error);
        }
    };
    let status = opened.session_status().await;
    cache.session = Some(Arc::new(CachedLocalAppSession(opened)));
    cache.invalidated = None;
    match status {
        Ok(status) => NativeJsonOutcome::success(project_session_status(status)),
        Err(error) => NativeJsonOutcome::error(error),
    }
}

#[napi(js_name = "localAppAIConfigGet")]
pub async fn local_app_ai_config_get(query: Option<JsonValue>) -> NativeJsonOutcome {
    invoke_agent(|session| async move { session.app_ai_config_get(query).await }).await
}

#[napi(js_name = "localAppAIConfigOverwrite")]
pub async fn local_app_ai_config_overwrite(
    input: NativeAppAIConfigOverwriteInput,
) -> NativeJsonOutcome {
    invoke_agent(|session| async move {
        session
            .app_ai_config_overwrite(LocalAppAIConfigOverwriteRequest {
                slot_id: input.slot_id,
                expected_revision: input.expected_revision,
                capabilities: input.capabilities,
            })
            .await
    })
    .await
}

#[napi(js_name = "localAppAIConfigLocalOptions")]
pub async fn local_app_ai_config_local_options(
    input: NativeAIConfigLocalOptionsInput,
) -> NativeJsonOutcome {
    invoke_agent(|session| async move {
        session
            .app_ai_config_local_options(LocalAppAIConfigLocalOptionsRequest {
                kind: input.kind,
                capability_contract: input.capability_contract,
                connector_ref: input.connector_ref.unwrap_or_default(),
                executor_ref: input.executor_ref.unwrap_or_default(),
                search: input.search.unwrap_or_default(),
                refresh_live: input.refresh_live.unwrap_or_default(),
                slot_id: input.slot_id,
            })
            .await
    })
    .await
}

#[napi(js_name = "localAppAiConfigSeedFromAccountDefault")]
pub async fn local_app_ai_config_seed_from_account_default(
    input: NativeAppAIConfigSeedInput,
) -> NativeJsonOutcome {
    invoke_agent(|session| async move {
        session
            .seed_ai_config_from_account_default(LocalAppAIConfigSeedRequest { slots: input.slots })
            .await
    })
    .await
}

#[napi(js_name = "localAppAiConfigDeleteSlot")]
pub async fn local_app_ai_config_delete_slot(
    input: NativeAppAIConfigDeleteSlotInput,
) -> NativeJsonOutcome {
    invoke_agent(|session| async move {
        session
            .delete_ai_config_slot(LocalAppAIConfigDeleteSlotRequest {
                slot_id: input.slot_id,
                expected_revision: input.expected_revision,
            })
            .await
    })
    .await
}

// Outstanding synchronous Scenario calls by Host-generated identity. A cancel
// that arrives before registration leaves Pending so the call never starts;
// completion leaves Completed until the Host releases the identity.
enum ScenarioExecuteCall {
    Pending,
    Active(Arc<Notify>),
    Completed,
}

static SCENARIO_EXECUTE_CALLS: OnceLock<Mutex<HashMap<String, ScenarioExecuteCall>>> =
    OnceLock::new();
const MAX_SCENARIO_EXECUTE_CALLS: usize = 64;

fn scenario_execute_calls() -> &'static Mutex<HashMap<String, ScenarioExecuteCall>> {
    SCENARIO_EXECUTE_CALLS.get_or_init(|| Mutex::new(HashMap::new()))
}

// @nimi-authority: rule.nimi.sdks.feature-clients.scenario-execute-call-control
#[napi(js_name = "localAppScenarioExecute")]
pub async fn local_app_scenario_execute(input: NativeScenarioExecuteInput) -> NativeJsonOutcome {
    let Some(request_id) = admitted_scenario_execute_request_id(&input.request_id) else {
        return NativeJsonOutcome::error(native_invalid_payload());
    };
    let tools = match input.spec.get("type").and_then(JsonValue::as_str) {
        Some("text-generate") => input.spec.get("tools").and_then(JsonValue::as_array),
        _ => None,
    };
    let timeout = match native_call_timeout_ms(input.timeout_ms, tools.map(Vec::as_slice)) {
        Ok(timeout) => timeout.map(|ms| std::time::Duration::from_millis(ms as u64)),
        Err(error) => return NativeJsonOutcome::error(error),
    };
    let spec = input.spec;
    let selection = input.selection;
    let route_policy = input.route_policy;
    run_scenario_execute(
        request_id,
        invoke_agent(|session| async move {
            session
                .execute_scenario(LocalAppScenarioExecuteRequest {
                    spec,
                    timeout,
                    selection,
                    route_policy,
                })
                .await
        }),
    )
    .await
}

#[napi(js_name = "localAppScenarioExecuteCancel")]
pub async fn local_app_scenario_execute_cancel(
    input: NativeScenarioExecuteCallInput,
) -> NativeJsonOutcome {
    let Some(request_id) = admitted_scenario_execute_request_id(&input.request_id) else {
        return NativeJsonOutcome::error(native_invalid_payload());
    };
    let mut registry = scenario_execute_calls().lock().await;
    let canceled = match registry.get(&request_id) {
        Some(ScenarioExecuteCall::Active(cancellation)) => {
            cancellation.notify_one();
            true
        }
        Some(ScenarioExecuteCall::Pending) => true,
        Some(ScenarioExecuteCall::Completed) => false,
        None => {
            if registry.len() >= MAX_SCENARIO_EXECUTE_CALLS {
                return NativeJsonOutcome::error(LocalAppOperationError::new(
                    LocalAppReasonCode::ResourceExhausted,
                    true,
                ));
            }
            registry.insert(request_id, ScenarioExecuteCall::Pending);
            true
        }
    };
    NativeJsonOutcome::success(json!({ "canceled": canceled }))
}

#[napi(js_name = "localAppScenarioExecuteRelease")]
pub async fn local_app_scenario_execute_release(
    input: NativeScenarioExecuteCallInput,
) -> NativeJsonOutcome {
    let Some(request_id) = admitted_scenario_execute_request_id(&input.request_id) else {
        return NativeJsonOutcome::error(native_invalid_payload());
    };
    let mut registry = scenario_execute_calls().lock().await;
    let released = matches!(
        registry.get(&request_id),
        Some(ScenarioExecuteCall::Pending | ScenarioExecuteCall::Completed)
    );
    if released {
        registry.remove(&request_id);
    }
    NativeJsonOutcome::success(json!({ "released": released }))
}

async fn run_scenario_execute<F>(request_id: String, operation: F) -> NativeJsonOutcome
where
    F: Future<Output = NativeJsonOutcome>,
{
    let cancellation = Arc::new(Notify::new());
    {
        let mut registry = scenario_execute_calls().lock().await;
        match registry.remove(&request_id) {
            Some(ScenarioExecuteCall::Pending) => {
                registry.insert(request_id, ScenarioExecuteCall::Completed);
                return NativeJsonOutcome::error(scenario_execute_canceled());
            }
            Some(existing) => {
                registry.insert(request_id, existing);
                return NativeJsonOutcome::host_reason("runtime-service-untrusted", false);
            }
            None => {}
        }
        if registry.len() >= MAX_SCENARIO_EXECUTE_CALLS {
            return NativeJsonOutcome::error(LocalAppOperationError::new(
                LocalAppReasonCode::ResourceExhausted,
                true,
            ));
        }
        registry.insert(
            request_id.clone(),
            ScenarioExecuteCall::Active(Arc::clone(&cancellation)),
        );
    }
    // Cancellation drops the pending Runtime call, so Runtime observes context
    // cancellation; the protected session is never invalidated for it.
    let outcome = {
        tokio::pin!(operation);
        tokio::select! {
            biased;
            outcome = &mut operation => outcome,
            () = cancellation.notified() => NativeJsonOutcome::error(scenario_execute_canceled()),
        }
    };
    let mut registry = scenario_execute_calls().lock().await;
    if matches!(
        registry.get(&request_id),
        Some(ScenarioExecuteCall::Active(current)) if Arc::ptr_eq(current, &cancellation)
    ) {
        registry.insert(request_id, ScenarioExecuteCall::Completed);
    }
    outcome
}

fn scenario_execute_canceled() -> LocalAppOperationError {
    LocalAppOperationError::new(LocalAppReasonCode::Canceled, false)
}

fn admitted_scenario_execute_request_id(value: &str) -> Option<String> {
    let admitted = !value.is_empty()
        && value.len() <= 160
        && value.bytes().enumerate().all(|(index, byte)| {
            byte.is_ascii_alphanumeric() || (index > 0 && matches!(byte, b'.' | b'_' | b':' | b'-'))
        });
    admitted.then(|| value.to_owned())
}

fn native_call_timeout_ms(
    value: Option<f64>,
    tools: Option<&[JsonValue]>,
) -> Result<Option<i32>, LocalAppOperationError> {
    value
        .map(|milliseconds| {
            let functions = tools.is_some_and(|tools| {
                !tools.is_empty() && tools.iter().all(|tool| {
                    tool.get("type").is_none_or(|kind| kind == "function")
                        && tool.get("name").and_then(JsonValue::as_str).is_some_and(|s| !s.is_empty())
                        && tool.get("inputSchema").is_some_and(JsonValue::is_object)
                })
            });
            let ceiling = if functions { 300_000.0 } else { 120_000.0 };
            if !milliseconds.is_finite()
                || milliseconds.fract() != 0.0
                || !(1.0..=ceiling).contains(&milliseconds)
            {
                return Err(native_invalid_payload());
            }
            Ok(milliseconds as i32)
        })
        .transpose()
}

#[napi(js_name = "localAppScenarioJobSubmit")]
pub async fn local_app_scenario_job_submit(
    input: NativeScenarioJobSubmitInput,
) -> NativeJsonOutcome {
    let timeout_ms = match optional_native_i32(input.timeout_ms) {
        Ok(None) => 0,
        Ok(Some(value)) if value >= 0 => value,
        _ => {
            return NativeJsonOutcome::error(LocalAppOperationError::new(
                LocalAppReasonCode::InvalidPayload,
                false,
            ));
        }
    };
    invoke_agent(|session| async move {
        session
            .submit_scenario_job(LocalAppScenarioSubmitRequest {
                spec: input.spec,
                timeout_ms,
                client_submission_id: input.client_submission_id.unwrap_or_default(),
                selection: input.selection,
                route_policy: input.route_policy,
            })
            .await
    })
    .await
}

#[napi(js_name = "localAppScenarioJobGet")]
pub async fn local_app_scenario_job_get(input: NativeScenarioJobGetInput) -> NativeJsonOutcome {
    invoke_agent(|session| async move {
        session
            .get_scenario_job(LocalAppScenarioGetRequest {
                job_id: input.job_id.unwrap_or_default(),
                client_submission_id: input.client_submission_id.unwrap_or_default(),
            })
            .await
    })
    .await
}

#[napi(js_name = "localAppScenarioJobCancel")]
pub async fn local_app_scenario_job_cancel(
    input: NativeScenarioJobCancelInput,
) -> NativeJsonOutcome {
    invoke_agent(|session| async move {
        session
            .cancel_scenario_job(LocalAppScenarioCancelRequest {
                job_id: input.job_id,
                reason: input.reason,
            })
            .await
    })
    .await
}

#[napi(js_name = "localAppArtifactRead")]
pub async fn local_app_artifact_read(input: NativeScenarioArtifactInput) -> NativeJsonOutcome {
    invoke_agent(|session| async move {
        session
            .read_scenario_artifact(LocalAppScenarioReadArtifactRequest {
                artifact_id: input.artifact_id,
            })
            .await
    })
    .await
}

#[napi(js_name = "localAppArtifactUpload")]
pub async fn local_app_artifact_upload(
    input: NativeScenarioArtifactUploadInput,
) -> NativeJsonOutcome {
    invoke_agent(|session| async move {
        let source = input
            .source
            .map(serde_json::from_value)
            .transpose()
            .map_err(|_| native_invalid_payload())?;
        let audio_preparation = input
            .audio_preparation
            .map(serde_json::from_value)
            .transpose()
            .map_err(|_| native_invalid_payload())?;
        session
            .upload_scenario_artifact(LocalAppScenarioUploadArtifactRequest {
                bytes: input.bytes.map(|bytes| bytes.to_vec()).unwrap_or_default(),
                mime_type: input.mime_type,
                source,
                audio_preparation,
            })
            .await
    })
    .await
}

#[napi(js_name = "localAppVoiceAssetsDelete")]
pub async fn local_app_voice_assets_delete(
    input: NativeVoiceAssetDeleteInput,
) -> NativeJsonOutcome {
    invoke_agent(|session| async move {
        session
            .delete_scenario_voice_asset(input.voice_asset_id)
            .await
    })
    .await
}

#[napi(js_name = "localAppVoiceAssetsList")]
pub async fn local_app_voice_assets_list(
    input: NativeScenarioVoiceAssetsInput,
) -> NativeJsonOutcome {
    invoke_agent(|session| async move {
        session
            .list_scenario_voice_assets(LocalAppScenarioListVoiceAssetsRequest {
                page_size: input.page_size,
                page_token: input.page_token,
            })
            .await
    })
    .await
}

#[napi(js_name = "localAppAssetStat")]
pub async fn local_app_asset_stat(input: NativeStorageReadInput) -> NativeJsonOutcome {
    invoke_asset_record(|session| async move {
        session
            .storage_asset_stat(LocalAppAssetStatRequest {
                relative_path: input.relative_path,
            })
            .await
    })
    .await
}

#[napi(js_name = "localAppAssetList")]
pub async fn local_app_asset_list(input: NativeAssetListInput) -> NativeJsonOutcome {
    let session = match current_or_open_session().await {
        Ok(session) => session,
        Err(error) => return NativeJsonOutcome::error(error),
    };
    match session
        .storage_asset_list(LocalAppAssetListRequest {
            prefix: input.prefix,
            cursor: input.cursor,
            page_size: input.page_size,
        })
        .await
    {
        Ok(result) => NativeJsonOutcome::success(json!({
            "assets": result.assets.into_iter().map(project_asset_record).collect::<Vec<_>>(),
            "nextCursor": result.next_cursor,
        })),
        Err(error) => {
            clear_session_on_transport_failure(&session, &error).await;
            NativeJsonOutcome::error(error)
        }
    }
}

async fn register_asset_writer(session: &Arc<CachedLocalAppSession>) -> Result<tokio::sync::MutexGuard<'static, AssetWriteRegistry>, LocalAppOperationError> {
    let cache = LOCAL_APP_SESSION.lock().await;
    if let Some(error) = &cache.invalidated { return Err(error.clone()); }
    if !cache.session.as_ref().is_some_and(|current| Arc::ptr_eq(current, session)) {
        return Err(LocalAppOperationError::new(LocalAppReasonCode::RuntimeUnauthenticated, false));
    }
    let streams = asset_write_streams().lock().await;
    if streams.len() >= MAX_ASSET_STREAMS {
        return Err(LocalAppOperationError::new(LocalAppReasonCode::ResourceExhausted, false));
    }
    Ok(streams)
}

#[napi(js_name = "localAppAssetWriteOpen")]
pub async fn local_app_asset_write_open(input: NativeAssetWriteOpenInput) -> NativeJsonOutcome {
    let session = match current_or_open_session().await {
        Ok(session) => session,
        Err(error) => return NativeJsonOutcome::error(error),
    };
    let mut streams = match register_asset_writer(&session).await {
        Ok(streams) => streams,
        Err(error) => return NativeJsonOutcome::error(error),
    };
    let owner = Arc::downgrade(&session);
    let stream_id = format!(
        "asset-write-{}",
        ASSET_STREAM_COUNTER.fetch_add(1, Ordering::Relaxed)
    );
    let (sender, body) = tokio::sync::mpsc::channel(2);
    let request = LocalAppAssetWriteRequest {
        relative_path: input.relative_path,
        media_type: input.media_type,
        overwrite: input.overwrite,
        expected_sha256: input.expected_sha256,
    };
    let task = tokio::spawn(async move { session.storage_asset_write(request, body).await.map(project_asset_record) });
    streams.insert(stream_id.clone(), AssetWriteStream::new(owner, sender, task));
    NativeJsonOutcome::success(json!({ "streamId": stream_id }))
}

#[napi(js_name = "localAppArtifactStreamOpen")]
pub async fn local_app_artifact_stream_open(mime_type: String) -> NativeJsonOutcome {
    let session = match current_or_open_session().await {
        Ok(session) => session,
        Err(error) => return NativeJsonOutcome::error(error),
    };
    let mut streams = match register_asset_writer(&session).await {
        Ok(streams) => streams,
        Err(error) => return NativeJsonOutcome::error(error),
    };
    let owner = Arc::downgrade(&session);
    let stream_id = format!("artifact-write-{}", ASSET_STREAM_COUNTER.fetch_add(1, Ordering::Relaxed));
    let (sender, body) = tokio::sync::mpsc::channel(2);
    let task = tokio::spawn(async move { session.upload_scenario_artifact_stream(mime_type, body).await });
    streams.insert(stream_id.clone(), AssetWriteStream::new(owner, sender, task));
    NativeJsonOutcome::success(json!({ "streamId": stream_id }))
}

#[napi(js_name = "localAppAssetWriteChunk")]
pub async fn local_app_asset_write_chunk(input: NativeAssetWriteChunkInput) -> NativeJsonOutcome {
    if input.body_chunk.is_empty() || input.body_chunk.len() > MAX_ASSET_CHUNK_BYTES {
        return NativeJsonOutcome::error(LocalAppOperationError::new(
            LocalAppReasonCode::InvalidPayload,
            false,
        ));
    }
    let sender = asset_write_streams()
        .lock()
        .await
        .get(input.stream_id.as_str())
        .and_then(|stream| stream.sender.clone());
    let Some(sender) = sender else {
        return NativeJsonOutcome::error(LocalAppOperationError::new(
            LocalAppReasonCode::NotFound,
            false,
        ));
    };
    match sender.send(input.body_chunk.to_vec()).await {
        Ok(()) => NativeJsonOutcome::success(json!({ "accepted": true })),
        Err(_) => NativeJsonOutcome::error(
            finish_asset_write(&input.stream_id).await.err().unwrap_or_else(native_invalid_payload)
        ),
    }
}

#[napi(js_name = "localAppAssetWriteCommit")]
pub async fn local_app_asset_write_commit(input: NativeScenarioStreamInput) -> NativeJsonOutcome {
    finish_asset_write(&input.stream_id).await.map_or_else(NativeJsonOutcome::error, NativeJsonOutcome::success)
}

async fn finish_asset_write(stream_id: &str) -> Result<serde_json::Value, LocalAppOperationError> {
    let task = asset_write_streams().lock().await.get_mut(stream_id).and_then(|stream| {
        stream.sender.take();
        stream.task.take().map(|task| (task, stream.session.clone()))
    });
    let Some((task, session)) = task else {
        return Err(LocalAppOperationError::new(
            LocalAppReasonCode::NotFound,
            false,
        ));
    };
    let result = task.await.unwrap_or_else(|_| Err(LocalAppOperationError::new(LocalAppReasonCode::Canceled, false)));
    asset_write_streams().lock().await.remove(stream_id);
    if let (Err(error), Some(session)) = (&result, session.upgrade()) {
        clear_session_on_transport_failure(&session, error).await;
    }
    result
}

#[napi(js_name = "localAppAssetWriteAbort")]
pub async fn local_app_asset_write_abort(input: NativeScenarioStreamInput) -> NativeJsonOutcome {
    let stream = asset_write_streams()
        .lock()
        .await
        .remove(input.stream_id.as_str());
    if let Some(stream) = stream {
        stream.cancel.abort();
        NativeJsonOutcome::success(json!({ "closed": true }))
    } else {
        NativeJsonOutcome::success(json!({ "closed": false }))
    }
}

#[napi(js_name = "localAppAssetReadOpen")]
pub async fn local_app_asset_read_open(input: NativeAssetReadInput) -> NativeJsonOutcome {
    let offset = match optional_nonnegative_safe_i64(input.offset, false) {
        Ok(value) => value,
        Err(error) => return NativeJsonOutcome::error(error),
    };
    let length = match optional_nonnegative_safe_i64(input.length, true) {
        Ok(value) => value,
        Err(error) => return NativeJsonOutcome::error(error),
    };
    let session = match current_or_open_session().await {
        Ok(session) => session,
        Err(error) => return NativeJsonOutcome::error(error),
    };
    if asset_read_streams().lock().await.len() >= MAX_ASSET_STREAMS {
        return NativeJsonOutcome::error(LocalAppOperationError::new(
            LocalAppReasonCode::ResourceExhausted,
            false,
        ));
    }
    match session
        .storage_asset_read(LocalAppAssetReadRequest {
            relative_path: input.relative_path,
            offset,
            length,
        })
        .await
    {
        Ok(result) => {
            let stream_id = format!(
                "asset-read-{}",
                ASSET_STREAM_COUNTER.fetch_add(1, Ordering::Relaxed)
            );
            asset_read_streams()
                .lock()
                .await
                .insert(stream_id.clone(), Arc::new(Mutex::new(result.body)));
            NativeJsonOutcome::success(json!({
                "streamId": stream_id,
                "asset": project_asset_record(result.asset),
                "range": { "offset": result.range.offset, "length": result.range.length, "totalSize": result.range.total_size },
            }))
        }
        Err(error) => {
            clear_session_on_transport_failure(&session, &error).await;
            NativeJsonOutcome::error(error)
        }
    }
}

#[napi(js_name = "localAppAssetReadNext")]
pub async fn local_app_asset_read_next(
    input: NativeScenarioStreamInput,
) -> NativeAssetReadNextOutcome {
    let receiver = asset_read_streams()
        .lock()
        .await
        .get(input.stream_id.as_str())
        .cloned();
    let Some(receiver) = receiver else {
        return asset_read_error(LocalAppOperationError::new(
            LocalAppReasonCode::NotFound,
            false,
        ));
    };
    let next = receiver.lock().await.recv().await;
    match next {
        Some(Ok(chunk)) => NativeAssetReadNextOutcome {
            status: "ok".into(),
            value: Some(chunk.into()),
            completed: Some(false),
            reason_code: None,
            runtime_reason_code: None,
            retryable: None,
            reason_metadata: None,
        },
        Some(Err(error)) => {
            asset_read_streams()
                .lock()
                .await
                .remove(input.stream_id.as_str());
            asset_read_error(error)
        }
        None => {
            asset_read_streams()
                .lock()
                .await
                .remove(input.stream_id.as_str());
            NativeAssetReadNextOutcome {
                status: "ok".into(),
                value: None,
                completed: Some(true),
                reason_code: None,
                runtime_reason_code: None,
                retryable: None,
                reason_metadata: None,
            }
        }
    }
}

#[napi(js_name = "localAppAssetReadClose")]
pub async fn local_app_asset_read_close(input: NativeScenarioStreamInput) -> NativeJsonOutcome {
    let closed = asset_read_streams()
        .lock()
        .await
        .remove(input.stream_id.as_str())
        .is_some();
    NativeJsonOutcome::success(json!({ "closed": closed }))
}

#[napi(js_name = "localAppAssetRemove")]
pub async fn local_app_asset_remove(input: NativeStorageRemoveInput) -> NativeJsonOutcome {
    let session = match current_or_open_session().await {
        Ok(value) => value,
        Err(error) => return NativeJsonOutcome::error(error),
    };
    match session
        .storage_asset_remove(LocalAppAssetRemoveRequest {
            relative_path: input.relative_path,
        })
        .await
    {
        Ok(result) => NativeJsonOutcome::success(json!({ "removed": result.removed })),
        Err(error) => NativeJsonOutcome::error(error),
    }
}

#[napi(js_name = "localAppAssetMove")]
pub async fn local_app_asset_move(input: NativeAssetMoveInput) -> NativeJsonOutcome {
    invoke_asset_record(|session| async move {
        session
            .storage_asset_move(LocalAppAssetMoveRequest {
                from_relative_path: input.from_relative_path,
                to_relative_path: input.to_relative_path,
                overwrite: input.overwrite,
            })
            .await
    })
    .await
}

// @nimi-authority: rule.nimi.platform.ui-design-system.p-kit-044
#[napi(js_name = "localAppAssetReveal")]
pub async fn local_app_asset_reveal(input: NativeStorageReadInput) -> NativeJsonOutcome {
    let session = match current_or_open_session().await {
        Ok(value) => value,
        Err(error) => return NativeJsonOutcome::error(error),
    };
    let target = match session
        .storage_asset_reveal(LocalAppAssetRevealRequest {
            relative_path: input.relative_path,
        })
        .await
    {
        Ok(value) => value,
        Err(error) => {
            clear_session_on_transport_failure(&session, &error).await;
            return NativeJsonOutcome::error(error);
        }
    };
    match tokio::task::spawn_blocking(move || {
        nimi_shell_protected_local::reveal_local_app_asset_target(target)
    })
    .await
    {
        Ok(Ok(())) => NativeJsonOutcome::success(json!({ "revealed": true })),
        Ok(Err(error)) => NativeJsonOutcome::error(error),
        Err(_) => NativeJsonOutcome::error(LocalAppOperationError::new(
            LocalAppReasonCode::HostInternalError,
            false,
        )),
    }
}

#[napi(js_name = "localAppAssetAdopt")]
pub async fn local_app_asset_adopt(input: NativeAssetAdoptInput) -> NativeJsonOutcome {
    invoke_asset_record(|session| async move {
        session
            .storage_asset_adopt(LocalAppAssetAdoptRequest {
                artifact_id: input.artifact_id,
                relative_path: input.relative_path,
                overwrite: input.overwrite,
            })
            .await
    })
    .await
}

fn project_asset_record(asset: LocalAppAssetRecord) -> JsonValue {
    json!({ "relativePath": asset.relative_path, "mediaType": if asset.media_type.is_empty() { None } else { Some(asset.media_type) },
        "sizeBytes": asset.size_bytes, "sha256": asset.sha256, "createdAt": asset.created_at, "updatedAt": asset.updated_at })
}

async fn invoke_asset_record<F, Fut>(operation: F) -> NativeJsonOutcome
where
    F: FnOnce(Arc<CachedLocalAppSession>) -> Fut,
    Fut: std::future::Future<Output = Result<LocalAppAssetRecord, LocalAppOperationError>>,
{
    let session = match current_or_open_session().await {
        Ok(value) => value,
        Err(error) => return NativeJsonOutcome::error(error),
    };
    match operation(session.clone()).await {
        Ok(asset) => NativeJsonOutcome::success(project_asset_record(asset)),
        Err(error) => {
            clear_session_on_transport_failure(&session, &error).await;
            NativeJsonOutcome::error(error)
        }
    }
}

fn optional_nonnegative_safe_i64(
    value: Option<f64>,
    positive: bool,
) -> Result<Option<i64>, LocalAppOperationError> {
    const MAX: f64 = 9_007_199_254_740_991.0;
    value
        .map(|value| {
            if !value.is_finite()
                || value.fract() != 0.0
                || value < if positive { 1.0 } else { 0.0 }
                || value > MAX
            {
                Err(LocalAppOperationError::new(
                    LocalAppReasonCode::InvalidRange,
                    false,
                ))
            } else {
                Ok(value as i64)
            }
        })
        .transpose()
}

fn asset_read_error(error: LocalAppOperationError) -> NativeAssetReadNextOutcome {
    NativeAssetReadNextOutcome {
        status: "error".into(),
        value: None,
        completed: None,
        reason_code: Some(error.reason_code().as_str().into()),
        runtime_reason_code: error.runtime_reason_code().map(str::to_owned),
        retryable: Some(error.retryable()),
        reason_metadata: if error.reason_metadata().is_empty() {
            None
        } else {
            Some(json!(error.reason_metadata()))
        },
    }
}

#[napi(js_name = "localAppTextTurnSubscribe")]
pub async fn local_app_text_turn_subscribe(input: NativeTextTurnInput) -> NativeJsonOutcome {
    let request = match native_text_turn_request(input) {
        Ok(request) => request,
        Err(error) => return NativeJsonOutcome::error(error),
    };
    let session = match current_or_open_session().await {
        Ok(session) => session,
        Err(error) => return NativeJsonOutcome::error(error),
    };
    let receiver = match session.stream_text_turn(request).await {
        Ok(receiver) => receiver,
        Err(error) => {
            clear_session_on_transport_failure(&session, &error).await;
            return NativeJsonOutcome::error(error);
        }
    };
    open_scenario_stream(text_turn_streams(), "text-turn", Arc::downgrade(&session), receiver).await
}

#[napi(js_name = "localAppTextTurnStreamNext")]
pub async fn local_app_text_turn_stream_next(
    input: NativeScenarioStreamInput,
) -> NativeJsonOutcome {
    scenario_stream_next(text_turn_streams(), input.stream_id).await
}

#[napi(js_name = "localAppTextTurnStreamClose")]
pub async fn local_app_text_turn_stream_close(
    input: NativeScenarioStreamInput,
) -> NativeJsonOutcome {
    scenario_stream_close(text_turn_streams(), input.stream_id).await
}

#[napi(js_name = "localAppScenarioJobSubscribe")]
pub async fn local_app_scenario_job_subscribe(input: NativeScenarioJobInput) -> NativeJsonOutcome {
    let session = match current_or_open_session().await {
        Ok(session) => session,
        Err(error) => return NativeJsonOutcome::error(error),
    };
    let receiver = match session
        .subscribe_scenario_job(LocalAppScenarioJobSubscribeRequest {
            job_id: input.job_id,
        })
        .await
    {
        Ok(receiver) => receiver,
        Err(error) => {
            clear_session_on_transport_failure(&session, &error).await;
            return NativeJsonOutcome::error(error);
        }
    };
    open_scenario_stream(scenario_job_streams(), "scenario-job", Arc::downgrade(&session), receiver).await
}

#[napi(js_name = "localAppScenarioJobStreamNext")]
pub async fn local_app_scenario_job_stream_next(
    input: NativeScenarioStreamInput,
) -> NativeJsonOutcome {
    scenario_stream_next(scenario_job_streams(), input.stream_id).await
}

#[napi(js_name = "localAppScenarioJobStreamClose")]
pub async fn local_app_scenario_job_stream_close(
    input: NativeScenarioStreamInput,
) -> NativeJsonOutcome {
    scenario_stream_close(scenario_job_streams(), input.stream_id).await
}

fn native_text_turn_request(
    input: NativeTextTurnInput,
) -> Result<LocalAppTextTurnRequest, LocalAppOperationError> {
    Ok(LocalAppTextTurnRequest {
        timeout_ms: native_call_timeout_ms(input.timeout_ms, input.tools.as_deref())?,
        selection: input.selection,
        route_policy: input.route_policy,
        reasoning: input.reasoning,
        messages: input
            .messages
            .into_iter()
            .map(|message| LocalAppTextMessage {
                role: message.role,
                text: message.text,
                turn_items: message.turn_items,
                parts: message.parts,
            })
            .collect(),
        temperature: input.temperature,
        top_p: input.top_p,
        max_tokens: optional_native_i32(input.max_tokens)?,
        top_k: optional_native_i32(input.top_k)?,
        presence_penalty: input.presence_penalty,
        frequency_penalty: input.frequency_penalty,
        stop: input.stop,
        seed: optional_native_i64(input.seed)?,
        tools: input.tools,
        tool_choice: input.tool_choice,
        response_format: input.response_format,
    })
}

fn optional_native_i32(value: Option<f64>) -> Result<Option<i32>, LocalAppOperationError> {
    value
        .map(|entry| {
            if !entry.is_finite()
                || entry.fract() != 0.0
                || entry < i32::MIN as f64
                || entry > i32::MAX as f64
            {
                return Err(LocalAppOperationError::new(
                    LocalAppReasonCode::InvalidPayload,
                    false,
                ));
            }
            Ok(entry as i32)
        })
        .transpose()
}

fn optional_native_i64(value: Option<f64>) -> Result<Option<i64>, LocalAppOperationError> {
    const MAX_SAFE_INTEGER: f64 = 9_007_199_254_740_991.0;
    value
        .map(|entry| {
            if !entry.is_finite() || entry.fract() != 0.0 || entry.abs() > MAX_SAFE_INTEGER {
                return Err(LocalAppOperationError::new(
                    LocalAppReasonCode::InvalidPayload,
                    false,
                ));
            }
            Ok(entry as i64)
        })
        .transpose()
}

async fn open_scenario_stream(
    registry: &'static Mutex<ScenarioStreamRegistry>,
    prefix: &str,
    session: std::sync::Weak<CachedLocalAppSession>,
    receiver: LocalAppScenarioStreamReceiver,
) -> NativeJsonOutcome {
    let mut streams = registry.lock().await;
    if streams.len() >= MAX_SCENARIO_STREAMS {
        return NativeJsonOutcome::error(LocalAppOperationError::new(
            LocalAppReasonCode::ResourceExhausted,
            false,
        ));
    }
    let stream_id = format!(
        "{}-{}",
        prefix,
        SCENARIO_STREAM_COUNTER.fetch_add(1, Ordering::Relaxed)
    );
    let (close_tx, _) = watch::channel(false);
    streams.insert(
        stream_id.clone(),
        Arc::new(ScenarioStream {
            session,
            receiver: Mutex::new(Some(receiver)),
            close_tx,
        }),
    );
    NativeJsonOutcome::success(json!({ "streamId": stream_id }))
}

async fn scenario_stream_next(
    registry: &'static Mutex<ScenarioStreamRegistry>,
    stream_id: String,
) -> NativeJsonOutcome {
    let stream = registry.lock().await.get(stream_id.as_str()).cloned();
    let Some(stream) = stream else {
        return NativeJsonOutcome::error(LocalAppOperationError::new(
            LocalAppReasonCode::NotFound,
            false,
        ));
    };
    let mut close_rx = stream.close_tx.subscribe();
    let Ok(mut receiver_slot) = stream.receiver.try_lock() else {
        return NativeJsonOutcome::error(LocalAppOperationError::new(
            LocalAppReasonCode::InvalidPayload,
            false,
        ));
    };
    let Some(receiver) = receiver_slot.as_mut() else {
        return NativeJsonOutcome::success(json!({ "completed": true }));
    };
    let next = tokio::select! {
        biased;
        _ = close_rx.changed() => None,
        next = receiver.recv() => next,
    };
    match next {
        Some(Ok(event)) => {
            NativeJsonOutcome::success(json!({ "completed": false, "event": event }))
        }
        Some(Err(error)) => {
            registry.lock().await.remove(stream_id.as_str());
            drop(receiver_slot);
            // The reader can observe a lost channel before the passive wait.
            // Retire only the owner that opened this stream, before Host rebind.
            if let Some(session) = stream.session.upgrade() {
                clear_session_on_transport_failure(&session, &error).await;
            }
            NativeJsonOutcome::error(error)
        }
        None => {
            registry.lock().await.remove(stream_id.as_str());
            NativeJsonOutcome::success(json!({ "completed": true }))
        }
    }
}

async fn scenario_stream_close(
    registry: &'static Mutex<ScenarioStreamRegistry>,
    stream_id: String,
) -> NativeJsonOutcome {
    let stream = registry.lock().await.remove(stream_id.as_str());
    if let Some(stream) = stream.as_ref() {
        stream.close_tx.send_replace(true);
        stream.receiver.lock().await.take();
    }
    NativeJsonOutcome::success(json!({ "closed": stream.is_some() }))
}

#[napi(js_name = "localAppRealmWorldCoreList")]
pub async fn local_app_realm_world_core_list(input: NativeWorldCoreListInput) -> NativeJsonOutcome {
    invoke_agent(|session| async move {
        session
            .realm_world_core_list(LocalAppWorldCoreListRequest {
                take: input.take,
                visibility: input.visibility,
            })
            .await
    })
    .await
}

#[napi(js_name = "localAppRealmWorldCoreCreate")]
pub async fn local_app_realm_world_core_create(
    input: NativeWorldCoreCreateInput,
) -> NativeJsonOutcome {
    invoke_agent(|session| async move {
        session
            .realm_world_core_create(LocalAppWorldCoreCreateRequest { body: input.body })
            .await
    })
    .await
}

#[napi(js_name = "localAppRealmPersonaCharacterListOwned")]
pub async fn local_app_realm_persona_character_list_owned(
    input: NativePersonaCharacterListOwnedInput,
) -> NativeJsonOutcome {
    invoke_agent(|session| async move {
        session
            .realm_persona_character_list_owned(LocalAppPersonaCharacterListOwnedRequest {
                world_id: input.world_id,
                visibility: input.visibility,
                after_id: input.after_id,
                take: input.take,
            })
            .await
    })
    .await
}

#[napi(js_name = "localAppRealmPersonaCharacterGetOwned")]
pub async fn local_app_realm_persona_character_get_owned(
    input: NativePersonaCharacterGetOwnedInput,
) -> NativeJsonOutcome {
    invoke_agent(|session| async move {
        session
            .realm_persona_character_get_owned(LocalAppPersonaCharacterGetOwnedRequest {
                persona_character_id: input.persona_character_id,
            })
            .await
    })
    .await
}

#[napi(js_name = "localAppRealmPersonaCharacterCreate")]
pub async fn local_app_realm_persona_character_create(
    input: NativePersonaCharacterCreateInput,
) -> NativeJsonOutcome {
    invoke_agent(|session| async move {
        session
            .realm_persona_character_create(LocalAppPersonaCharacterCreateRequest {
                body: input.body,
            })
            .await
    })
    .await
}

#[napi(js_name = "localAppRealmPersonaCharacterReplace")]
pub async fn local_app_realm_persona_character_replace(
    input: NativePersonaCharacterReplaceInput,
) -> NativeJsonOutcome {
    invoke_agent(|session| async move {
        session
            .realm_persona_character_replace(LocalAppPersonaCharacterReplaceRequest {
                persona_character_id: input.persona_character_id,
                body: input.body,
            })
            .await
    })
    .await
}

#[napi(js_name = "localAppRealmPersonaCharacterDelete")]
pub async fn local_app_realm_persona_character_delete(
    input: NativePersonaCharacterDeleteInput,
) -> NativeJsonOutcome {
    invoke_agent(|session| async move {
        session
            .realm_persona_character_delete(LocalAppPersonaCharacterDeleteRequest {
                persona_character_id: input.persona_character_id,
            })
            .await
    })
    .await
}

#[napi(js_name = "localAppAgentIntroductionGet")]
pub async fn local_app_agent_introduction_get(input: NativeAgentHandleInput) -> NativeJsonOutcome {
    invoke_agent(|session| async move {
        session
            .agent_introduction_get(LocalAppAgentHandleRequest {
                agent_handle: input.agent_handle,
            })
            .await
    })
    .await
}

#[napi(js_name = "localAppPersonaMediaStore")]
pub async fn local_app_persona_media_store(input: JsonValue) -> NativeJsonOutcome {
    invoke_agent(|session| async move { session.persona_media_store(input).await }).await
}
#[napi(js_name = "localAppPersonaMediaInspect")]
pub async fn local_app_persona_media_inspect(input: JsonValue) -> NativeJsonOutcome {
    invoke_agent(|session| async move { session.persona_media_inspect(input).await }).await
}
#[napi(js_name = "localAppPersonaMediaAccess")]
pub async fn local_app_persona_media_access(input: JsonValue) -> NativeJsonOutcome {
    invoke_agent(|session| async move { session.persona_media_access(input).await }).await
}
#[napi(js_name = "localAppPersonaReadiness")]
pub async fn local_app_persona_readiness(input: JsonValue) -> NativeJsonOutcome {
    invoke_agent(|session| async move { session.persona_readiness(input).await }).await
}

#[napi(js_name = "localAppCharacterSourceList")]
pub async fn local_app_character_source_list(input: JsonValue) -> NativeJsonOutcome {
    invoke_agent(|session| async move { session.character_source_list(input).await }).await
}
#[napi(js_name = "localAppCharacterSourceConnect")]
pub async fn local_app_character_source_connect(input: JsonValue) -> NativeJsonOutcome {
    invoke_agent(|session| async move { session.character_source_connect(input).await }).await
}

#[napi(js_name = "localAppAgentReferenceList")]
pub async fn local_app_agent_reference_list() -> NativeJsonOutcome {
    invoke_agent(|session| async move {
        session.agent_reference_list().await.map(|references| {
            JsonValue::Array(
                references
                    .into_iter()
                    .map(project_agent_reference)
                    .collect(),
            )
        })
    })
    .await
}

fn project_agent_reference(reference: LocalAppAgentReference) -> JsonValue {
    json!({
        "agentHandle": reference.agent_handle,
        "agentBinding": reference.agent_binding,
        "activityAgentRef": reference.activity_agent_ref,
        "displayName": reference.display_name,
        "avatarUrl": reference.avatar_url,
    })
}

#[napi(js_name = "localAppSharedAgentAIConfigGet")]
pub async fn local_app_shared_agent_ai_config_get() -> NativeJsonOutcome {
    invoke_agent(|session| async move { session.shared_agent_ai_config_get().await }).await
}

#[napi(js_name = "localAppSharedAgentAIConfigOverwrite")]
pub async fn local_app_shared_agent_ai_config_overwrite(
    input: NativeAppAIConfigOverwriteInput,
) -> NativeJsonOutcome {
    if input.slot_id.is_some() {
        return NativeJsonOutcome::error(native_invalid_payload());
    }
    invoke_agent(|session| async move {
        session
            .shared_agent_ai_config_overwrite(LocalAppSharedAgentAIConfigOverwriteRequest {
                expected_revision: input.expected_revision,
                capabilities: input.capabilities,
            })
            .await
    })
    .await
}

#[napi(js_name = "localAppSharedAgentAIConfigLocalOptions")]
pub async fn local_app_shared_agent_ai_config_local_options(
    input: NativeAIConfigLocalOptionsInput,
) -> NativeJsonOutcome {
    if input.slot_id.is_some() {
        return NativeJsonOutcome::error(native_invalid_payload());
    }
    invoke_agent(|session| async move {
        session
            .shared_agent_ai_config_local_options(LocalAppSharedAgentAIConfigLocalOptionsRequest {
                kind: input.kind,
                capability_contract: input.capability_contract,
                connector_ref: input.connector_ref.unwrap_or_default(),
                executor_ref: input.executor_ref.unwrap_or_default(),
                search: input.search.unwrap_or_default(),
                refresh_live: input.refresh_live.unwrap_or_default(),
            })
            .await
    })
    .await
}

#[napi(js_name = "localAppAgentManagerSnapshot")]
pub async fn local_app_agent_manager_snapshot(
    input: NativeAgentManagerSnapshotInput,
) -> NativeJsonOutcome {
    invoke_agent(|session| async move {
        session
            .agent_manager_snapshot(LocalAppAgentManagerSnapshotRequest {
                agent_handle: input.agent_handle,
                conversation_anchor_id: input.conversation_anchor_id,
            })
            .await
    })
    .await
}

#[napi(js_name = "localAppAgentAutonomySnapshot")]
pub async fn local_app_agent_autonomy_snapshot(input: NativeAgentHandleInput) -> NativeJsonOutcome {
    invoke_agent(|session| async move {
        session
            .agent_autonomy_snapshot(LocalAppAgentHandleRequest {
                agent_handle: input.agent_handle,
            })
            .await
    })
    .await
}

#[napi(js_name = "localAppAgentUpdateConversationContext")]
pub async fn local_app_agent_update_conversation_context(
    input: NativeAgentUpdateConversationContextInput,
) -> NativeJsonOutcome {
    let revision = match decimal_revision(&input.expected_context_revision, false) {
        Ok(v) => v,
        Err(e) => return NativeJsonOutcome::error(e),
    };
    let first = match decimal_revision(&input.first_turn_sequence, true) {
        Ok(v) => v,
        Err(e) => return NativeJsonOutcome::error(e),
    };
    invoke_agent(|session| async move {
        session
            .agent_update_conversation_context(LocalAppAgentUpdateConversationContextRequest {
                agent_handle: input.agent_handle,
                conversation_anchor_id: input.conversation_anchor_id,
                expected_context_revision: revision,
                first_turn_sequence: first,
                omit_supplemental_context: input.omit_supplemental_context,
            })
            .await
    })
    .await
}

#[napi(js_name = "localAppAgentUpdateAutonomy")]
pub async fn local_app_agent_update_autonomy(
    input: NativeAgentUpdateAutonomyInput,
) -> NativeJsonOutcome {
    let revision = match decimal_revision(&input.expected_autonomy_revision, false) {
        Ok(value) => value,
        Err(error) => return NativeJsonOutcome::error(error),
    };
    invoke_agent(|session| async move {
        session
            .agent_update_autonomy(LocalAppAgentUpdateAutonomyRequest {
                agent_handle: input.agent_handle,
                expected_autonomy_revision: revision,
                intent: input.intent,
            })
            .await
    })
    .await
}

#[napi(js_name = "localAppAgentPresentationSnapshot")]
pub async fn local_app_agent_presentation_snapshot(
    input: NativeAgentHandleInput,
) -> NativeJsonOutcome {
    invoke_agent(|session| async move {
        session
            .agent_presentation_snapshot(LocalAppAgentHandleRequest {
                agent_handle: input.agent_handle,
            })
            .await
    })
    .await
}

#[napi(js_name = "localAppAgentPresentationReadAsset")]
pub async fn local_app_agent_presentation_read_asset(
    input: NativeAgentPresentationAssetReadInput,
) -> NativeJsonOutcome {
    invoke_agent(|session| async move {
        session
            .agent_presentation_read_asset(LocalAppAgentPresentationAssetReadRequest {
                agent_handle: input.agent_handle,
                asset_ref: input.asset_ref,
            })
            .await
    })
    .await
}

#[napi(js_name = "localAppAgentCommitPresentation")]
pub async fn local_app_agent_commit_presentation(
    input: NativeAgentCommitPresentationInput,
) -> NativeJsonOutcome {
    let revision = match decimal_revision(&input.expected_presentation_revision, true) {
        Ok(value) => value,
        Err(error) => return NativeJsonOutcome::error(error),
    };
    invoke_agent(|session| async move {
        session
            .agent_commit_presentation(LocalAppAgentCommitPresentationRequest {
                agent_handle: input.agent_handle,
                expected_presentation_revision: revision,
                intent: input.intent,
                imported_assets: input
                    .imported_assets
                    .into_iter()
                    .map(|asset| LocalAppAgentPresentationAssetInput {
                        role: asset.role,
                        file_name: asset.file_name,
                        media_type: asset.media_type,
                        content: asset.content.to_vec(),
                        sha256: asset.sha256,
                    })
                    .collect(),
            })
            .await
    })
    .await
}

#[napi(js_name = "localAppAgentMemoryInspect")]
pub async fn local_app_agent_memory_inspect(
    input: NativeAgentMemoryInspectInput,
) -> NativeJsonOutcome {
    invoke_agent(|session| async move {
        session
            .agent_memory_inspect(LocalAppAgentMemoryInspectRequest {
                agent_handle: input.agent_handle,
                limit: input.limit,
                page_token: input.page_token,
            })
            .await
    })
    .await
}

#[napi(js_name = "localAppAgentMemoryCorrect")]
pub async fn local_app_agent_memory_correct(
    input: NativeAgentMemoryCorrectInput,
) -> NativeJsonOutcome {
    invoke_agent(|session| async move {
        session
            .agent_memory_correct(LocalAppAgentMemoryCorrectRequest {
                agent_handle: input.agent_handle,
                memory_id: input.memory_id,
                corrected_content: input.corrected_content,
            })
            .await
    })
    .await
}

#[napi(js_name = "localAppAgentMemoryForget")]
pub async fn local_app_agent_memory_forget(
    input: NativeAgentMemoryForgetInput,
) -> NativeJsonOutcome {
    invoke_agent(|session| async move {
        session
            .agent_memory_forget(LocalAppAgentMemoryForgetRequest {
                agent_handle: input.agent_handle,
                memory_ids: input.memory_ids,
                confirmed: input.confirmed,
            })
            .await
    })
    .await
}

#[napi(js_name = "localAppAgentMemorySwitch")]
pub async fn local_app_agent_memory_switch(
    input: NativeAgentMemorySwitchInput,
) -> NativeJsonOutcome {
    invoke_agent(|session| async move {
        session
            .agent_memory_switch(LocalAppAgentMemorySwitchRequest {
                agent_handle: input.agent_handle,
                enabled: input.enabled,
            })
            .await
    })
    .await
}

#[napi(js_name = "localAppAgentMemoryDelete")]
pub async fn local_app_agent_memory_delete(
    input: NativeAgentMemoryDeleteInput,
) -> NativeJsonOutcome {
    invoke_agent(|session| async move {
        session
            .agent_memory_delete(LocalAppAgentMemoryDeleteRequest {
                agent_handle: input.agent_handle,
                confirmed: input.confirmed,
            })
            .await
    })
    .await
}

#[napi(js_name = "localAppStorageReadJson")]
pub async fn local_app_storage_read_json(input: NativeStorageReadInput) -> NativeJsonOutcome {
    invoke_agent(|session| async move {
        session
            .storage_read_json(LocalAppStorageReadRequest {
                relative_path: input.relative_path,
            })
            .await
            .map(|document| json!({"value": document.value, "sizeBytes": document.size_bytes}))
    })
    .await
}

#[napi(js_name = "localAppStorageWriteJson")]
pub async fn local_app_storage_write_json(input: NativeStorageWriteInput) -> NativeJsonOutcome {
    invoke_agent(|session| async move {
        session
            .storage_write_json(LocalAppStorageWriteRequest {
                relative_path: input.relative_path,
                value: input.value,
            })
            .await
            .map(|document| json!({"value": document.value, "sizeBytes": document.size_bytes}))
    })
    .await
}

#[napi(js_name = "localAppStorageRemoveJson")]
pub async fn local_app_storage_remove_json(input: NativeStorageRemoveInput) -> NativeJsonOutcome {
    invoke_agent(|session| async move {
        session
            .storage_remove_json(LocalAppStorageRemoveRequest {
                relative_path: input.relative_path,
            })
            .await
            .map(|result| json!({"removed": result.removed}))
    })
    .await
}

#[napi(js_name = "localAppConversationOpen")]
pub async fn local_app_conversation_open(input: NativeConversationOpenInput) -> NativeJsonOutcome {
    invoke_agent(|session| async move {
        session
            .conversation_open(LocalAppConversationOpenRequest {
                agent_handle: input.agent_handle,
            })
            .await
            .map(|result| {
                json!({
                    "conversationAnchorId": result.conversation_anchor_id,
                    "activeTurnId": result.active_turn_id,
                })
            })
    })
    .await
}

#[napi(js_name = "localAppConversationSendTurn")]
pub async fn local_app_conversation_send_turn(input: JsonValue) -> NativeJsonOutcome {
    let Some(record) = input.as_object() else {
        return NativeJsonOutcome::error(native_invalid_payload());
    };
    let regenerate = record.contains_key("retryOfTurnId");
    let has_quote = !regenerate && record.contains_key("quote");
    if record.len() != 4 + usize::from(has_quote)
        || ![
            "agentHandle",
            "conversationAnchorId",
            "requestId",
            if regenerate { "retryOfTurnId" } else { "parts" },
        ]
        .iter()
        .all(|key| record.contains_key(*key))
    {
        return NativeJsonOutcome::error(native_invalid_payload());
    }
    let quote = if has_quote {
        match native_conversation_quote(&record["quote"]) {
            Ok(quote) => Some(quote),
            Err(error) => return NativeJsonOutcome::error(error),
        }
    } else {
        None
    };
    let (Some(agent_handle), Some(conversation_anchor_id), Some(request_id)) = (
        record["agentHandle"].as_str(),
        record["conversationAnchorId"].as_str(),
        record["requestId"].as_str(),
    ) else {
        return NativeJsonOutcome::error(native_invalid_payload());
    };
    let retry_of_turn_id = if regenerate {
        match record["retryOfTurnId"].as_str() {
            Some(value) => Some(value.to_string()),
            None => return NativeJsonOutcome::error(native_invalid_payload()),
        }
    } else {
        None
    };
    let input = NativeConversationSendInput {
        retry_of_turn_id,
        agent_handle: agent_handle.to_string(),
        conversation_anchor_id: conversation_anchor_id.to_string(),
        request_id: request_id.to_string(),
        parts: record.get("parts").cloned().unwrap_or_else(|| json!([])),
    };
    let parts = if regenerate {
        Vec::new()
    } else {
        match native_conversation_input_parts(input.parts) {
            Ok(parts) => parts,
            Err(error) => return NativeJsonOutcome::error(error),
        }
    };
    invoke_agent(|session| async move {
        session
            .conversation_send_turn(LocalAppConversationSendRequest {
                quote,
                agent_handle: input.agent_handle,
                conversation_anchor_id: input.conversation_anchor_id,
                request_id: input.request_id,
                retry_of_turn_id: input.retry_of_turn_id,
                parts,
            })
            .await
            .map(|result| json!({ "turnId": result.turn_id }))
    })
    .await
}

fn native_conversation_quote(
    value: &JsonValue,
) -> Result<LocalAppConversationQuoteInput, LocalAppOperationError> {
    let record = value.as_object().ok_or_else(native_invalid_payload)?;
    if record.len() != 4
        || !["sourceMessageId", "format", "startByte", "endByte"]
            .iter()
            .all(|key| record.contains_key(*key))
    {
        return Err(native_invalid_payload());
    }
    let source_message_id = record["sourceMessageId"]
        .as_str()
        .ok_or_else(native_invalid_payload)?
        .to_string();
    let format = record["format"]
        .as_str()
        .ok_or_else(native_invalid_payload)?
        .to_string();
    let start_byte = record["startByte"]
        .as_u64()
        .and_then(|value| u32::try_from(value).ok())
        .ok_or_else(native_invalid_payload)?;
    let end_byte = record["endByte"]
        .as_u64()
        .and_then(|value| u32::try_from(value).ok())
        .ok_or_else(native_invalid_payload)?;
    Ok(LocalAppConversationQuoteInput {
        source_message_id,
        format,
        start_byte,
        end_byte,
    })
}

#[cfg(test)]
mod quotation_input_tests {
    use super::*;
    #[test]
    fn quote_intent_is_closed_and_keeps_exact_unsigned_offsets() {
        let value = json!({"sourceMessageId":"source","format":"nimi.quote-text.v1","startByte":3,"endByte":6});
        let quote = native_conversation_quote(&value).unwrap();
        assert_eq!((quote.start_byte, quote.end_byte), (3, 6));
        for invalid in [
            json!({"sourceMessageId":"source","format":"nimi.quote-text.v1","startByte":-1,"endByte":6}),
            json!({"sourceMessageId":"source","format":"nimi.quote-text.v1","startByte":1.5,"endByte":6}),
            json!({"sourceMessageId":"source","format":"nimi.quote-text.v1","startByte":3,"endByte":6,"text":"caller cannot supply source"}),
        ] {
            assert!(native_conversation_quote(&invalid).is_err());
        }
    }
}

#[napi(js_name = "localAppConversationAttachmentUpload")]
pub async fn local_app_conversation_attachment_upload(
    input: NativeConversationAttachmentUploadInput,
) -> NativeJsonOutcome {
    invoke_agent(|session| async move {
        session
            .conversation_attachment_upload(LocalAppConversationAttachmentUploadRequest {
                agent_handle: input.agent_handle,
                conversation_anchor_id: input.conversation_anchor_id,
                mime_type: input.mime_type,
                display_name: input.display_name,
                bytes: input.bytes.to_vec(),
            })
            .await
            .map(|result| {
                json!({
                    "artifactId": result.artifact_id,
                    "expiresAt": result.expires_at,
                })
            })
    })
    .await
}

#[napi(js_name = "localAppConversationArtifactRead")]
pub async fn local_app_conversation_artifact_read(
    input: NativeConversationArtifactReadInput,
) -> NativeJsonOutcome {
    invoke_agent(|session| async move {
        session
            .conversation_artifact_read(LocalAppConversationArtifactReadRequest {
                agent_handle: input.agent_handle,
                conversation_anchor_id: input.conversation_anchor_id,
                artifact_id: input.artifact_id,
            })
            .await
            .map(|result| {
                // Media bytes cross this JSON outcome as standard base64.
                json!({
                    "artifactId": result.artifact_id,
                    "bytes": base64::engine::general_purpose::STANDARD.encode(&result.bytes),
                    "mimeType": result.mime_type,
                    "byteLength": result.byte_length,
                })
            })
    })
    .await
}

#[napi(js_name = "localAppConversationVoiceTranscribe")]
pub async fn local_app_conversation_voice_transcribe(
    input: NativeConversationVoiceTranscriptionInput,
) -> NativeJsonOutcome {
    let request_id = input.request_id.trim().to_string();
    if request_id.is_empty() || request_id.len() > 256 {
        return NativeJsonOutcome::error(LocalAppOperationError::new(
            LocalAppReasonCode::AiVoiceInputInvalid,
            false,
        ));
    }
    run_conversation_voice_transcription(
        request_id,
        invoke_agent(|session| async move {
            session
                .conversation_voice_transcribe(LocalAppConversationVoiceTranscriptionRequest {
                    agent_handle: input.agent_handle,
                    conversation_anchor_id: input.conversation_anchor_id,
                    request_id: input.request_id,
                    mime_type: input.mime_type,
                    audio_bytes: input.audio_bytes.to_vec(),
                })
                .await
                .map(|result| json!({ "text": result.text }))
        }),
    )
    .await
}

#[napi(js_name = "localAppConversationVoiceRender")]
pub async fn local_app_conversation_voice_render(
    input: NativeConversationVoiceRenderInput,
) -> NativeJsonOutcome {
    invoke_agent(|session| async move {
        session
            .conversation_voice_render(LocalAppConversationVoiceRenderRequest {
                agent_handle: input.agent_handle,
                conversation_anchor_id: input.conversation_anchor_id,
                message_id: input.message_id,
                request_id: input.request_id,
            })
            .await
            .map(|result| json!({ "voice": result.voice }))
    })
    .await
}

#[napi(js_name = "localAppConversationVoiceTranscribeCancel")]
pub async fn local_app_conversation_voice_transcribe_cancel(
    input: NativeConversationVoiceTranscriptionCancelInput,
) -> NativeJsonOutcome {
    let request_id = input.request_id.trim().to_string();
    if request_id.is_empty() || request_id.len() > 256 {
        return NativeJsonOutcome::error(LocalAppOperationError::new(
            LocalAppReasonCode::AiVoiceInputInvalid,
            false,
        ));
    }
    let cancellation = {
        let mut registry = conversation_voice_cancellations().lock().await;
        match registry.remove(&request_id) {
            Some(ConversationVoiceCancellation::Active(cancellation)) => Some(cancellation),
            Some(ConversationVoiceCancellation::Pending) => {
                registry.insert(request_id, ConversationVoiceCancellation::Pending);
                None
            }
            None => {
                registry.insert(request_id, ConversationVoiceCancellation::Pending);
                None
            }
        }
    };
    if let Some(cancellation) = cancellation {
        cancellation.notify_one();
    }
    NativeJsonOutcome::success(json!({ "canceled": true }))
}

async fn run_conversation_voice_transcription<F>(
    request_id: String,
    operation: F,
) -> NativeJsonOutcome
where
    F: Future<Output = NativeJsonOutcome>,
{
    let cancellation = Arc::new(Notify::new());
    {
        let mut registry = conversation_voice_cancellations().lock().await;
        match registry.remove(&request_id) {
            Some(ConversationVoiceCancellation::Pending) => {
                return NativeJsonOutcome::error(LocalAppOperationError::new(
                    LocalAppReasonCode::Canceled,
                    true,
                ));
            }
            Some(existing @ ConversationVoiceCancellation::Active(_)) => {
                registry.insert(request_id, existing);
                return NativeJsonOutcome::host_reason("runtime-service-untrusted", false);
            }
            None => {
                registry.insert(
                    request_id.clone(),
                    ConversationVoiceCancellation::Active(Arc::clone(&cancellation)),
                );
            }
        }
    }
    tokio::pin!(operation);
    let outcome = tokio::select! {
        biased;
        outcome = &mut operation => outcome,
        () = cancellation.notified() => NativeJsonOutcome::error(LocalAppOperationError::new(LocalAppReasonCode::Canceled, true)),
    };
    let mut registry = conversation_voice_cancellations().lock().await;
    if matches!(registry.get(&request_id), Some(ConversationVoiceCancellation::Active(current)) if Arc::ptr_eq(current, &cancellation))
    {
        registry.remove(&request_id);
    }
    outcome
}

fn native_conversation_input_parts(
    value: JsonValue,
) -> Result<Vec<LocalAppConversationInputPart>, LocalAppOperationError> {
    let parts = value.as_array().ok_or_else(native_invalid_payload)?;
    if parts.is_empty() || parts.len() > 2 {
        return Err(native_invalid_payload());
    }
    parts
        .iter()
        .map(|part| {
            let record = part.as_object().ok_or_else(native_invalid_payload)?;
            match record.get("kind").and_then(JsonValue::as_str) {
                Some("text") if record.len() == 2 => record
                    .get("text")
                    .and_then(JsonValue::as_str)
                    .map(|text| LocalAppConversationInputPart::Text(text.to_string()))
                    .ok_or_else(native_invalid_payload),
                Some("artifact-ref") if record.len() == 2 => record
                    .get("artifactId")
                    .and_then(JsonValue::as_str)
                    .map(|artifact_id| {
                        LocalAppConversationInputPart::ArtifactRef(artifact_id.to_string())
                    })
                    .ok_or_else(native_invalid_payload),
                _ => Err(native_invalid_payload()),
            }
        })
        .collect()
}

fn native_invalid_payload() -> LocalAppOperationError {
    LocalAppOperationError::new(LocalAppReasonCode::InvalidPayload, false)
}

#[napi(js_name = "localAppConversationInterruptTurn")]
pub async fn local_app_conversation_interrupt_turn(
    input: NativeConversationInterruptInput,
) -> NativeJsonOutcome {
    invoke_agent(|session| async move {
        session
            .conversation_interrupt_turn(LocalAppConversationInterruptRequest {
                agent_handle: input.agent_handle,
                conversation_anchor_id: input.conversation_anchor_id,
                expected_turn_id: input.expected_turn_id,
            })
            .await
            .map(|result| json!({ "turnId": result.turn_id }))
    })
    .await
}

#[napi(js_name = "localAppConversationSnapshot")]
pub async fn local_app_conversation_snapshot(
    input: NativeConversationScopeInput,
) -> NativeJsonOutcome {
    invoke_agent(|session| async move {
        session
            .conversation_snapshot(LocalAppConversationSnapshotRequest {
                agent_handle: input.agent_handle,
                conversation_anchor_id: input.conversation_anchor_id,
            })
            .await
            .map(|snapshot| {
                json!({
                    "conversationAnchorId": snapshot.conversation_anchor_id,
                    "throughSequence": snapshot.through_sequence.to_string(),
                    "state": snapshot.state,
                    "turns": snapshot.turns,
                    "messages": snapshot.messages,
                    "actions": snapshot.actions,
                    "voices": snapshot.voices,
                    "truncatedBefore": snapshot.truncated_before,
                })
            })
    })
    .await
}

// @nimi-authority: rule.nimi.runtime.conversation-message-interaction.message-read
#[napi(js_name = "localAppConversationMessageRead")]
pub async fn local_app_conversation_message_read(input: JsonValue) -> NativeJsonOutcome {
    let Some(record) = input.as_object() else {
        return NativeJsonOutcome::error(native_invalid_payload());
    };
    if record.len() != 3
        || !["agentHandle", "conversationAnchorId", "messageId"]
            .iter()
            .all(|key| record.contains_key(*key))
    {
        return NativeJsonOutcome::error(native_invalid_payload());
    }
    let (Some(agent_handle), Some(conversation_anchor_id), Some(message_id)) = (
        record["agentHandle"].as_str(),
        record["conversationAnchorId"].as_str(),
        record["messageId"].as_str(),
    ) else {
        return NativeJsonOutcome::error(native_invalid_payload());
    };
    let request = LocalAppConversationMessageReadRequest {
        agent_handle: agent_handle.to_owned(),
        conversation_anchor_id: conversation_anchor_id.to_owned(),
        message_id: message_id.to_owned(),
    };
    invoke_agent(|session| async move {
        session
            .conversation_message_read(request)
            .await
            .map(|result| {
                json!({
                    "conversationAnchorId": result.conversation_anchor_id,
                    "readWatermark": result.read_watermark.to_string(),
                    "message": result.message,
                    "quoteText": result.quote_text,
                    "quoteFormat": result.quote_format,
                    "window": result.window,
                })
            })
    })
    .await
}

#[napi(js_name = "localAppDisplayRequest")]
pub async fn local_app_display_request(input: NativeDisplayRequestInput) -> NativeJsonOutcome {
    invoke_agent(|session| async move {
        session
            .display_request(LocalAppDisplayRequest {
                action: input.action,
                agent_handle: input.agent_handle,
                conversation_anchor_id: input.conversation_anchor_id,
                receiver_ref: input.receiver_ref,
                request_id: input.request_id,
                quiet: input.quiet,
            })
            .await
    })
    .await
}

#[napi(js_name = "localAppDisplayReceive")]
pub async fn local_app_display_receive(input: NativeDisplayReceiveInput) -> NativeJsonOutcome {
    if input.offset.fract() != 0.0 || !(0.0..=67_108_864.0).contains(&input.offset) {
        return NativeJsonOutcome::error(native_invalid_payload());
    }
    invoke_agent(|session| async move {
        session
            .display_receive(LocalAppDisplayReceive {
                action: input.action,
                display_id: input.display_id,
                material: input.material,
                offset: input.offset as u32,
                voice_id: input.voice_id,
            })
            .await
    })
    .await
}

#[napi(js_name = "localAppEmbodimentSnapshot")]
pub async fn local_app_embodiment_snapshot(
    input: NativeConversationScopeInput,
) -> NativeJsonOutcome {
    invoke_agent(|session| async move {
        session
            .embodiment_snapshot(LocalAppEmbodimentSnapshotRequest {
                agent_handle: input.agent_handle,
                conversation_anchor_id: input.conversation_anchor_id,
            })
            .await
    })
    .await
}

#[napi(js_name = "localAppEmbodimentSubscribe")]
pub async fn local_app_embodiment_subscribe(
    input: NativeEmbodimentSubscribeInput,
) -> NativeJsonOutcome {
    let after_sequence = match native_embodiment_cursor(input.after_sequence.as_str()) {
        Ok(value) => value,
        Err(error) => return NativeJsonOutcome::error(error),
    };
    subscribe_realtime("embodiment", move |session| async move {
        session
            .embodiment_subscribe(LocalAppEmbodimentSubscribeRequest {
                agent_handle: input.agent_handle,
                conversation_anchor_id: input.conversation_anchor_id,
                after_sequence,
            })
            .await
    })
    .await
}

#[napi(js_name = "localAppActivityPut")]
pub async fn local_app_activity_put(input: NativeAppActivityPutInput) -> NativeJsonOutcome {
    let request = match native_activity_put_request(input) {
        Ok(request) => request,
        Err(error) => return NativeJsonOutcome::error(error),
    };
    invoke_agent(|session| async move { session.activity_put(request).await }).await
}

#[napi(js_name = "localAppActivityList")]
pub async fn local_app_activity_list(input: NativeAppActivityListInput) -> NativeJsonOutcome {
    let request = match native_activity_list_request(input) {
        Ok(request) => request,
        Err(error) => return NativeJsonOutcome::error(error),
    };
    invoke_agent(|session| async move { session.activity_list(request).await }).await
}

#[napi(js_name = "localAppActivitySubscribe")]
pub async fn local_app_activity_subscribe(
    input: NativeAppActivitySubscribeInput,
) -> NativeJsonOutcome {
    let after_change_seq = match decimal_revision(&input.after_change_seq, true) {
        Ok(value) => value,
        Err(error) => return NativeJsonOutcome::error(error),
    };
    subscribe_realtime("activity", move |session| async move {
        session
            .activity_subscribe(LocalAppActivitySubscribeRequest { after_change_seq })
            .await
    })
    .await
}

#[napi(js_name = "localAppActivityMarkRead")]
pub async fn local_app_activity_mark_read(
    input: NativeAppActivityMarkReadInput,
) -> NativeJsonOutcome {
    let displayed_revision = match native_positive_safe_revision(input.displayed_revision) {
        Ok(value) => value,
        Err(error) => return NativeJsonOutcome::error(error),
    };
    invoke_agent(|session| async move {
        session
            .activity_mark_read(LocalAppActivityMarkReadRequest {
                activity_id: input.activity_id,
                displayed_revision,
            })
            .await
    })
    .await
}

/// Host-only: the first stream item may carry the Host-private open request
/// id for the Desktop launch. The Electron main process consumes it and never
/// forwards it to renderer code.
#[napi(js_name = "localAppActivityOpen")]
pub async fn local_app_activity_open(input: NativeAppActivityOpenInput) -> NativeJsonOutcome {
    subscribe_realtime("activity-open", move |session| async move {
        session
            .activity_open(LocalAppActivityOpenRequest {
                activity_id: input.activity_id,
            })
            .await
    })
    .await
}

#[napi(js_name = "localAppActivityOpenRequestsSubscribe")]
pub async fn local_app_activity_open_requests_subscribe() -> NativeJsonOutcome {
    subscribe_realtime("activity-open-requests", |session| async move {
        session.activity_open_requests_subscribe().await
    })
    .await
}

#[napi(js_name = "localAppActivityOpenRequestComplete")]
pub async fn local_app_activity_open_request_complete(
    input: NativeAppActivityOpenRequestCompleteInput,
) -> NativeJsonOutcome {
    invoke_agent(|session| async move {
        session
            .activity_open_request_complete(LocalAppActivityOpenRequestCompleteRequest {
                delivery_id: input.delivery_id,
                completion: input.completion,
            })
            .await
    })
    .await
}

fn native_activity_put_request(
    input: NativeAppActivityPutInput,
) -> Result<LocalAppActivityPutRequest, LocalAppOperationError> {
    Ok(LocalAppActivityPutRequest {
        key: input.key,
        revision: native_positive_safe_revision(input.revision)?,
        kind: input.kind,
        todo_state: input.todo_state,
        attention: input.attention,
        title: input.title,
        summary: input.summary,
        object_ref: input.object_ref,
        activity_type: input.activity_type,
        data_json: input.data_json,
        occurred_at_seconds: native_timestamp_seconds(&input.occurred_at_seconds)?,
        occurred_at_nanos: native_timestamp_nanos(input.occurred_at_nanos)?,
        agent_handle: input.agent_handle,
    })
}

fn native_activity_list_request(
    input: NativeAppActivityListInput,
) -> Result<LocalAppActivityListRequest, LocalAppOperationError> {
    Ok(LocalAppActivityListRequest {
        source_ref: input.source_ref,
        kind: input.kind,
        todo_states: input.todo_states,
        agent_ref: input.agent_ref,
        occurred_after: native_activity_timestamp(
            input.occurred_after_seconds,
            input.occurred_after_nanos,
        )?,
        occurred_before: native_activity_timestamp(
            input.occurred_before_seconds,
            input.occurred_before_nanos,
        )?,
        page_size: input.page_size,
        page_token: input.page_token,
    })
}

fn native_positive_safe_revision(value: f64) -> Result<u64, LocalAppOperationError> {
    const MAX_SAFE_INTEGER: f64 = 9_007_199_254_740_991.0;
    if !value.is_finite() || value.fract() != 0.0 || !(1.0..=MAX_SAFE_INTEGER).contains(&value) {
        return Err(native_invalid_payload());
    }
    Ok(value as u64)
}

fn native_timestamp_seconds(value: &str) -> Result<i64, LocalAppOperationError> {
    let digits = value.strip_prefix('-').unwrap_or(value);
    if digits.is_empty()
        || (digits.len() > 1 && digits.starts_with('0'))
        || value == "-0"
        || !digits.bytes().all(|byte| byte.is_ascii_digit())
    {
        return Err(native_invalid_payload());
    }
    value.parse::<i64>().map_err(|_| native_invalid_payload())
}

fn native_timestamp_nanos(value: u32) -> Result<i32, LocalAppOperationError> {
    if value >= 1_000_000_000 {
        return Err(native_invalid_payload());
    }
    Ok(value as i32)
}

fn native_activity_timestamp(
    seconds: Option<String>,
    nanos: Option<u32>,
) -> Result<Option<LocalAppActivityTimestamp>, LocalAppOperationError> {
    match (seconds, nanos) {
        (None, None) => Ok(None),
        (Some(seconds), Some(nanos)) => Ok(Some(LocalAppActivityTimestamp {
            seconds: native_timestamp_seconds(&seconds)?,
            nanos: native_timestamp_nanos(nanos)?,
        })),
        _ => Err(native_invalid_payload()),
    }
}

#[napi(js_name = "localAppConversationSubscribe")]
pub async fn local_app_conversation_subscribe(
    input: NativeConversationScopeInput,
) -> NativeJsonOutcome {
    let session = match current_or_open_session().await {
        Ok(session) => session,
        Err(error) => return NativeJsonOutcome::error(error),
    };
    let stream_id = format!(
        "conversation-{}",
        CONVERSATION_STREAM_COUNTER.fetch_add(1, Ordering::Relaxed)
    );
    {
        let registry = conversation_streams().lock().await;
        if registry.len() >= MAX_CONVERSATION_STREAMS {
            return NativeJsonOutcome::error(LocalAppOperationError::new(
                LocalAppReasonCode::ResourceExhausted,
                false,
            ));
        }
    }
    let receiver = match session
        .conversation_subscribe(LocalAppConversationSubscribeRequest {
            agent_handle: input.agent_handle,
            conversation_anchor_id: input.conversation_anchor_id,
        })
        .await
    {
        Ok(receiver) => receiver,
        Err(error) => {
            clear_session_on_transport_failure(&session, &error).await;
            return NativeJsonOutcome::error(error);
        }
    };
    let (close_tx, _) = watch::channel(false);
    conversation_streams().lock().await.insert(
        stream_id.clone(),
        Arc::new(ConversationStream {
            receiver: Mutex::new(Some(receiver)),
            close_tx,
        }),
    );
    NativeJsonOutcome::success(json!({ "streamId": stream_id }))
}

#[napi(js_name = "localAppConversationStreamNext")]
pub async fn local_app_conversation_stream_next(
    input: NativeConversationStreamInput,
) -> NativeJsonOutcome {
    let stream = conversation_streams()
        .lock()
        .await
        .get(input.stream_id.as_str())
        .cloned();
    let Some(stream) = stream else {
        return NativeJsonOutcome::error(LocalAppOperationError::new(
            LocalAppReasonCode::NotFound,
            false,
        ));
    };
    let mut close_rx = stream.close_tx.subscribe();
    let Ok(mut receiver_slot) = stream.receiver.try_lock() else {
        return NativeJsonOutcome::error(LocalAppOperationError::new(
            LocalAppReasonCode::InvalidPayload,
            false,
        ));
    };
    let Some(receiver) = receiver_slot.as_mut() else {
        return NativeJsonOutcome::success(json!({ "completed": true }));
    };
    let next = tokio::select! {
        biased;
        _ = close_rx.changed() => None,
        next = receiver.recv() => next,
    };
    match next {
        Some(Ok(event)) => NativeJsonOutcome::success(
            json!({ "completed": false, "event": project_conversation_event(event) }),
        ),
        Some(Err(error)) => {
            conversation_streams()
                .lock()
                .await
                .remove(input.stream_id.as_str());
            NativeJsonOutcome::error(error)
        }
        None => {
            conversation_streams()
                .lock()
                .await
                .remove(input.stream_id.as_str());
            NativeJsonOutcome::success(json!({ "completed": true }))
        }
    }
}

#[napi(js_name = "localAppConversationStreamClose")]
pub async fn local_app_conversation_stream_close(
    input: NativeConversationStreamInput,
) -> NativeJsonOutcome {
    let stream = conversation_streams()
        .lock()
        .await
        .remove(input.stream_id.as_str());
    if let Some(stream) = stream.as_ref() {
        stream.close_tx.send_replace(true);
        stream.receiver.lock().await.take();
    }
    NativeJsonOutcome::success(json!({ "closed": stream.is_some() }))
}

#[napi(js_name = "localAppAiRealtimeOpen")]
pub async fn local_app_ai_realtime_open(input: NativeAiRealtimeOpenInput) -> NativeJsonOutcome {
    invoke_agent(|session| async move {
        session
            .ai_realtime_open(LocalAppAiRealtimeOpenRequest {
                input_audio: input.input_audio,
                interaction_mode: input
                    .interaction_mode
                    .unwrap_or_else(|| "owner-controlled".into()),
                audio_output_enabled: input.audio_output_enabled,
                turn_detection: input.turn_detection.unwrap_or_default(),
                initial_instruction: input.initial_instruction,
                selection: input.selection,
                route_policy: input.route_policy,
            })
            .await
    })
    .await
}

#[napi(js_name = "localAppRealmRealtimeOpen")]
pub async fn local_app_realm_realtime_open() -> NativeJsonOutcome {
    invoke_agent(|session| async move {
        session
            .realm_realtime_open(LocalAppRealmRealtimeOpenRequest)
            .await
    })
    .await
}

#[napi(js_name = "localAppRealmChatList")]
pub async fn local_app_realm_chat_list(input: NativeRealmChatListInput) -> NativeJsonOutcome {
    invoke_agent(|session| async move {
        session
            .realm_chat_list(LocalAppRealmChatListRequest {
                cursor: input.cursor,
                limit: input.limit,
            })
            .await
    })
    .await
}

#[napi(js_name = "localAppRealmRealtimeSubscribe")]
pub async fn local_app_realm_realtime_subscribe(
    input: NativeRealmRealtimeSubscribeInput,
) -> NativeJsonOutcome {
    subscribe_realtime("realm", |session| async move {
        session
            .realm_realtime_subscribe(LocalAppRealmRealtimeSubscribeRequest {
                channel_id: input.channel_id,
                target: input.target,
            })
            .await
    })
    .await
}

#[napi(js_name = "localAppRealmRealtimeAck")]
pub async fn local_app_realm_realtime_ack(input: NativeRealmRealtimeAckInput) -> NativeJsonOutcome {
    let cursor = match native_realtime_generation(&input.cursor) {
        Ok(value) => value,
        Err(error) => return NativeJsonOutcome::error(error),
    };
    invoke_agent(|session| async move {
        session
            .realm_realtime_ack(LocalAppRealmRealtimeAckRequest {
                channel_id: input.channel_id,
                subscription_id: input.subscription_id,
                cursor,
            })
            .await
    })
    .await
}

#[napi(js_name = "localAppRealmRealtimeSubscriptionClose")]
pub async fn local_app_realm_realtime_subscription_close(
    input: NativeRealmRealtimeSubscriptionInput,
) -> NativeJsonOutcome {
    invoke_agent(|session| async move {
        session
            .realm_realtime_subscription_close(LocalAppRealmRealtimeSubscriptionRequest {
                channel_id: input.channel_id,
                subscription_id: input.subscription_id,
            })
            .await
    })
    .await
}

#[napi(js_name = "localAppRealmRealtimeChannelClose")]
pub async fn local_app_realm_realtime_channel_close(
    input: NativeRealmRealtimeChannelInput,
) -> NativeJsonOutcome {
    invoke_agent(|session| async move {
        session
            .realm_realtime_channel_close(LocalAppRealmRealtimeChannelRequest {
                channel_id: input.channel_id,
            })
            .await
    })
    .await
}

#[napi(js_name = "localAppAiRealtimeAppendInput")]
pub async fn local_app_ai_realtime_append_input(
    input: NativeAiRealtimeAppendInput,
) -> NativeJsonOutcome {
    let generation = match native_realtime_generation(&input.generation) {
        Ok(value) => value,
        Err(error) => return NativeJsonOutcome::error(error),
    };
    invoke_agent(|session| async move {
        session
            .ai_realtime_append_input(LocalAppAiRealtimeAppendInputRequest {
                realtime_session_id: input.realtime_session_id,
                generation,
                input: input.input,
            })
            .await
    })
    .await
}

#[napi(js_name = "localAppAiRealtimeSubmitOwnerControl")]
pub async fn local_app_ai_realtime_submit_owner_control(
    input: NativeAiRealtimeOwnerControlInput,
) -> NativeJsonOutcome {
    let generation = match native_realtime_generation(&input.generation) {
        Ok(value) => value,
        Err(error) => return NativeJsonOutcome::error(error),
    };
    invoke_agent(|session| async move {
        session
            .ai_realtime_submit_owner_control(LocalAppAiRealtimeOwnerControlRequest {
                realtime_session_id: input.realtime_session_id,
                generation,
                request_id: input.request_id,
                control: input.control,
            })
            .await
    })
    .await
}

#[napi(js_name = "localAppAiRealtimeSubscribe")]
pub async fn local_app_ai_realtime_subscribe(
    input: NativeAiRealtimeSessionInput,
) -> NativeJsonOutcome {
    let generation = match native_realtime_generation(&input.generation) {
        Ok(value) => value,
        Err(error) => return NativeJsonOutcome::error(error),
    };
    subscribe_realtime("ai", |session| async move {
        session
            .ai_realtime_subscribe(LocalAppAiRealtimeSessionRequest {
                realtime_session_id: input.realtime_session_id,
                generation,
            })
            .await
    })
    .await
}

#[napi(js_name = "localAppAiRealtimeInterruptOutput")]
pub async fn local_app_ai_realtime_interrupt_output(
    input: NativeAiRealtimeOutputInterruptInput,
) -> NativeJsonOutcome {
    let generation = match native_realtime_generation(&input.generation) {
        Ok(value) => value,
        Err(error) => return NativeJsonOutcome::error(error),
    };
    invoke_agent(|session| async move {
        session
            .ai_realtime_interrupt_output(LocalAppAiRealtimeOutputInterruptRequest {
                realtime_session_id: input.realtime_session_id,
                generation,
                output_track_id: input.output_track_id,
            })
            .await
    })
    .await
}

#[napi(js_name = "localAppAiRealtimeClose")]
pub async fn local_app_ai_realtime_close(input: NativeAiRealtimeSessionInput) -> NativeJsonOutcome {
    let generation = match native_realtime_generation(&input.generation) {
        Ok(value) => value,
        Err(error) => return NativeJsonOutcome::error(error),
    };
    invoke_agent(|session| async move {
        session
            .ai_realtime_close(LocalAppAiRealtimeSessionRequest {
                realtime_session_id: input.realtime_session_id,
                generation,
            })
            .await
    })
    .await
}

#[napi(js_name = "localAppAgentRealtimeOpen")]
pub async fn local_app_agent_realtime_open(
    input: NativeAgentRealtimeOpenInput,
) -> NativeJsonOutcome {
    invoke_agent(|session| async move {
        session
            .agent_realtime_open(LocalAppAgentRealtimeOpenRequest {
                agent_handle: input.agent_handle,
                conversation_anchor_id: input.conversation_anchor_id,
                input_audio: input.input_audio,
                turn_detection: input.turn_detection,
            })
            .await
    })
    .await
}

#[napi(js_name = "localAppAgentRealtimeAppendInput")]
pub async fn local_app_agent_realtime_append_input(
    input: NativeAgentRealtimeAppendInput,
) -> NativeJsonOutcome {
    let generation = match native_realtime_generation(&input.generation) {
        Ok(value) => value,
        Err(error) => return NativeJsonOutcome::error(error),
    };
    invoke_agent(|session| async move {
        session
            .agent_realtime_append_input(LocalAppAgentRealtimeAppendInputRequest {
                agent_handle: input.agent_handle,
                realtime_session_id: input.realtime_session_id,
                generation,
                input: input.input,
            })
            .await
    })
    .await
}

#[napi(js_name = "localAppAgentRealtimeSubscribe")]
pub async fn local_app_agent_realtime_subscribe(
    input: NativeAgentRealtimeSessionInput,
) -> NativeJsonOutcome {
    let generation = match native_realtime_generation(&input.generation) {
        Ok(value) => value,
        Err(error) => return NativeJsonOutcome::error(error),
    };
    subscribe_realtime("agent", |session| async move {
        session
            .agent_realtime_subscribe(LocalAppAgentRealtimeSessionRequest {
                agent_handle: input.agent_handle,
                realtime_session_id: input.realtime_session_id,
                generation,
            })
            .await
    })
    .await
}

#[napi(js_name = "localAppAgentRealtimeStatus")]
pub async fn local_app_agent_realtime_status(
    input: NativeAgentRealtimeSessionInput,
) -> NativeJsonOutcome {
    let generation = match native_realtime_generation(&input.generation) {
        Ok(value) => value,
        Err(error) => return NativeJsonOutcome::error(error),
    };
    invoke_agent(|session| async move {
        session
            .agent_realtime_status(LocalAppAgentRealtimeSessionRequest {
                agent_handle: input.agent_handle,
                realtime_session_id: input.realtime_session_id,
                generation,
            })
            .await
    })
    .await
}

#[napi(js_name = "localAppAgentRealtimeInterruptOutput")]
pub async fn local_app_agent_realtime_interrupt_output(
    input: NativeAgentRealtimeOutputInterruptInput,
) -> NativeJsonOutcome {
    let generation = match native_realtime_generation(&input.generation) {
        Ok(value) => value,
        Err(error) => return NativeJsonOutcome::error(error),
    };
    invoke_agent(|session| async move {
        session
            .agent_realtime_interrupt_output(LocalAppAgentRealtimeOutputInterruptRequest {
                agent_handle: input.agent_handle,
                realtime_session_id: input.realtime_session_id,
                generation,
                output_track_id: input.output_track_id,
                interrupt_agent_turn: input.interrupt_agent_turn,
            })
            .await
    })
    .await
}

#[napi(js_name = "localAppAgentRealtimeClose")]
pub async fn local_app_agent_realtime_close(
    input: NativeAgentRealtimeSessionInput,
) -> NativeJsonOutcome {
    let generation = match native_realtime_generation(&input.generation) {
        Ok(value) => value,
        Err(error) => return NativeJsonOutcome::error(error),
    };
    invoke_agent(|session| async move {
        session
            .agent_realtime_close(LocalAppAgentRealtimeSessionRequest {
                agent_handle: input.agent_handle,
                realtime_session_id: input.realtime_session_id,
                generation,
            })
            .await
    })
    .await
}

async fn subscribe_realtime<F, Fut>(kind: &str, operation: F) -> NativeJsonOutcome
where
    F: FnOnce(Arc<CachedLocalAppSession>) -> Fut,
    Fut: Future<Output = Result<LocalAppRealtimeSubscriptionReceiver, LocalAppOperationError>>,
{
    let session = match current_or_open_session().await {
        Ok(session) => session,
        Err(error) => return NativeJsonOutcome::error(error),
    };
    if realtime_streams().lock().await.len() >= MAX_REALTIME_STREAMS {
        return NativeJsonOutcome::error(LocalAppOperationError::new(
            LocalAppReasonCode::ResourceExhausted,
            false,
        ));
    }
    let receiver = match operation(Arc::clone(&session)).await {
        Ok(receiver) => receiver,
        Err(error) => {
            clear_session_on_transport_failure(&session, &error).await;
            return NativeJsonOutcome::error(error);
        }
    };
    let stream_id = format!(
        "realtime-{kind}-{}",
        REALTIME_STREAM_COUNTER.fetch_add(1, Ordering::Relaxed)
    );
    let (close_tx, _) = watch::channel(false);
    realtime_streams().lock().await.insert(
        stream_id.clone(),
        Arc::new(RealtimeStream {
            receiver: Mutex::new(Some(receiver)),
            close_tx,
        }),
    );
    NativeJsonOutcome::success(json!({"streamId":stream_id}))
}

#[napi(js_name = "localAppRealtimeStreamNext")]
pub async fn local_app_realtime_stream_next(input: NativeRealtimeStreamInput) -> NativeJsonOutcome {
    let stream = realtime_streams()
        .lock()
        .await
        .get(input.stream_id.as_str())
        .cloned();
    let Some(stream) = stream else {
        return NativeJsonOutcome::error(LocalAppOperationError::new(
            LocalAppReasonCode::NotFound,
            false,
        ));
    };
    let mut close_rx = stream.close_tx.subscribe();
    let Ok(mut receiver_slot) = stream.receiver.try_lock() else {
        return NativeJsonOutcome::error(LocalAppOperationError::new(
            LocalAppReasonCode::InvalidPayload,
            false,
        ));
    };
    let Some(receiver) = receiver_slot.as_mut() else {
        return NativeJsonOutcome::success(json!({"completed":true}));
    };
    let next = tokio::select! {
        biased;
        _ = close_rx.changed() => None,
        next = receiver.recv() => next,
    };
    match next {
        Some(Ok(event)) => NativeJsonOutcome::success(json!({"completed":false,"event":event})),
        Some(Err(error)) => {
            realtime_streams()
                .lock()
                .await
                .remove(input.stream_id.as_str());
            NativeJsonOutcome::error(error)
        }
        None => {
            realtime_streams()
                .lock()
                .await
                .remove(input.stream_id.as_str());
            NativeJsonOutcome::success(json!({"completed":true}))
        }
    }
}

#[napi(js_name = "localAppRealtimeStreamClose")]
pub async fn local_app_realtime_stream_close(
    input: NativeRealtimeStreamInput,
) -> NativeJsonOutcome {
    let stream = realtime_streams()
        .lock()
        .await
        .remove(input.stream_id.as_str());
    if let Some(stream) = stream.as_ref() {
        stream.close_tx.send_replace(true);
        stream.receiver.lock().await.take();
    }
    NativeJsonOutcome::success(json!({"closed":stream.is_some()}))
}

fn native_realtime_generation(value: &str) -> Result<u64, LocalAppOperationError> {
    value
        .parse::<u64>()
        .ok()
        .filter(|generation| *generation > 0)
        .ok_or_else(native_invalid_payload)
}

fn native_embodiment_cursor(value: &str) -> Result<u64, LocalAppOperationError> {
    if value.is_empty() || (value.len() > 1 && value.starts_with('0')) {
        return Err(native_invalid_payload());
    }
    value.parse::<u64>().map_err(|_| native_invalid_payload())
}

fn project_conversation_event(event: LocalAppConversationEvent) -> JsonValue {
    let mut projection = match event.event {
        LocalAppConversationEventKind::StateChanged { state } => {
            json!({"type":"state-changed","state":state})
        }
        LocalAppConversationEventKind::TurnAccepted {
            turn_id,
            request_id,
            origin,
        } => json!({
            "type": "turn-accepted", "turnId": turn_id, "requestId": request_id, "origin": origin,
        }),
        LocalAppConversationEventKind::TurnStarted { turn_id } => json!({
            "type": "turn-started", "turnId": turn_id,
        }),
        LocalAppConversationEventKind::TextDelta { turn_id, delta } => json!({
            "type": "text-delta", "turnId": turn_id, "delta": delta,
        }),
        LocalAppConversationEventKind::ReasoningStatus { turn_id, state } => json!({
            "type": "reasoning-status", "turnId": turn_id, "state": state,
        }),
        LocalAppConversationEventKind::LiveAction { turn_id, action } => json!({
            "type": "live-action", "turnId": turn_id, "action": action,
        }),
        LocalAppConversationEventKind::LiveTool { turn_id, tool } => json!({
            "type": "live-tool", "turnId": turn_id, "tool": tool,
        }),
        LocalAppConversationEventKind::MessageCommitted { turn_id, message } => json!({
            "type": "message-committed", "turnId": turn_id, "message": message,
        }),
        LocalAppConversationEventKind::ActionPlanned { turn_id, action } => json!({
            "type": "action-planned", "turnId": turn_id, "action": action,
        }),
        LocalAppConversationEventKind::ActionStarted { turn_id, action } => json!({
            "type": "action-started", "turnId": turn_id, "action": action,
        }),
        LocalAppConversationEventKind::ArtifactReady {
            turn_id,
            action_id,
            capability_contract,
            projection_message_id,
            artifact_id,
        } => json!({
            "type": "artifact-ready", "turnId": turn_id, "actionId": action_id,
            "capabilityContract": capability_contract, "projectionMessageId": projection_message_id,
            "artifactId": artifact_id,
        }),
        LocalAppConversationEventKind::ActionCompleted { turn_id, action } => json!({
            "type": "action-completed", "turnId": turn_id, "action": action,
        }),
        LocalAppConversationEventKind::ActionFailed { turn_id, action } => json!({
            "type": "action-failed", "turnId": turn_id, "action": action,
        }),
        LocalAppConversationEventKind::VoiceReady { turn_id, voice } => json!({
            "type": "voice-ready", "turnId": turn_id, "voice": voice,
        }),
        LocalAppConversationEventKind::VoiceFailed { turn_id, voice } => json!({
            "type": "voice-failed", "turnId": turn_id, "voice": voice,
        }),
        LocalAppConversationEventKind::TurnCompleted {
            turn_id,
            terminal_reason,
            reason_code,
            message,
        } => json!({
            "type": "turn-completed", "turnId": turn_id, "terminalReason": terminal_reason,
            "reasonCode": reason_code, "message": message,
        }),
        LocalAppConversationEventKind::TurnFailed {
            turn_id,
            reason_code,
            message,
        } => json!({
            "type": "turn-failed", "turnId": turn_id, "reasonCode": reason_code, "message": message,
        }),
        LocalAppConversationEventKind::TurnInterrupted { turn_id, reason } => json!({
            "type": "turn-interrupted", "turnId": turn_id, "reason": reason,
        }),
    };
    if let Some(object) = projection.as_object_mut() {
        object.insert(
            "conversationAnchorId".to_string(),
            JsonValue::String(event.conversation_anchor_id),
        );
        object.insert(
            "sequence".to_string(),
            JsonValue::String(event.sequence.to_string()),
        );
    }
    projection
}

async fn invoke_agent<F, Fut>(operation: F) -> NativeJsonOutcome
where
    F: FnOnce(Arc<CachedLocalAppSession>) -> Fut,
    Fut: std::future::Future<Output = Result<JsonValue, LocalAppOperationError>>,
{
    let session = match current_or_open_session().await {
        Ok(session) => session,
        Err(error) => return NativeJsonOutcome::error(error),
    };
    match operation(session.clone()).await {
        Ok(value) => NativeJsonOutcome::success(value),
        Err(error) => {
            clear_session_on_transport_failure(&session, &error).await;
            NativeJsonOutcome::error(error)
        }
    }
}

fn decimal_revision(value: &str, allow_zero: bool) -> Result<u64, LocalAppOperationError> {
    if value.is_empty()
        || (value.len() > 1 && value.starts_with('0'))
        || (!allow_zero && value == "0")
        || !value.bytes().all(|byte| byte.is_ascii_digit())
    {
        return Err(LocalAppOperationError::new(
            LocalAppReasonCode::InvalidPayload,
            false,
        ));
    }
    value
        .parse::<u64>()
        .map_err(|_| LocalAppOperationError::new(LocalAppReasonCode::InvalidPayload, false))
}

async fn current_or_open_session() -> Result<Arc<CachedLocalAppSession>, LocalAppOperationError> {
    let generation = LOCAL_APP_BINDING_GENERATION.load(Ordering::Acquire);
    if generation % 2 != 0 {
        return Err(LocalAppOperationError::new(
            LocalAppReasonCode::RuntimeUnauthenticated,
            false,
        ));
    }
    let mut current = LOCAL_APP_SESSION.lock().await;
    if generation != LOCAL_APP_BINDING_GENERATION.load(Ordering::Acquire) {
        return Err(LocalAppOperationError::new(
            LocalAppReasonCode::RuntimeUnauthenticated,
            false,
        ));
    }
    if let Some(error) = current.invalidated.as_ref() {
        return Err(error.clone());
    }
    if let Some(session) = current.session.as_ref() {
        return Ok(session.clone());
    }
    let opened = PlatformLocalAppCarrier::default()
        .open_local_app_session()
        .await?;
    let session = Arc::new(CachedLocalAppSession(Arc::<dyn NimiLocalAppSession>::from(
        opened,
    )));
    current.session = Some(session.clone());
    Ok(session)
}

fn lost_local_app_transport(reason: LocalAppReasonCode) -> bool {
    matches!(
        reason,
        LocalAppReasonCode::RuntimeServiceUnavailable
            | LocalAppReasonCode::RuntimeServiceUntrusted
            | LocalAppReasonCode::RuntimeServiceErrorUnclassified
            | LocalAppReasonCode::ProcessReplaced
            | LocalAppReasonCode::RuntimeRestarted
    )
}

fn invalidates_local_app_session(reason: LocalAppReasonCode) -> bool {
    // A retired scope cannot be implicitly reopened by a concurrent business
    // call. Only Host-private rebind may install a fresh verified channel.
    lost_local_app_transport(reason) || matches!(
        reason,
        LocalAppReasonCode::RuntimeUnauthenticated
            | LocalAppReasonCode::AccountChanged
            | LocalAppReasonCode::Revoked
            | LocalAppReasonCode::ProjectChanged
            | LocalAppReasonCode::SnapshotUnavailable
    )
}

impl LocalAppSessionCache {
    fn transport_lost(&self) -> bool {
        self.invalidated.as_ref().is_some_and(|error| lost_local_app_transport(error.reason_code()))
    }

    fn invalidate_writes(&mut self, error: &LocalAppOperationError, writes: &mut AssetWriteRegistry) {
        self.invalidated = Some(error.clone());
        abort_asset_writes(writes);
    }
}

async fn clear_session_on_transport_failure(
    session: &Arc<CachedLocalAppSession>,
    error: &LocalAppOperationError,
) {
    if !invalidates_local_app_session(error.reason_code()) {
        return;
    }
    if error.reason_code() == LocalAppReasonCode::RuntimeUnauthenticated
        && session.can_retry_initial_bootstrap()
    {
        return;
    }
    let (drained, tunnel_entry) = {
        let mut current = LOCAL_APP_SESSION.lock().await;
        if !current
            .session
            .as_ref()
            .is_some_and(|candidate| Arc::ptr_eq(candidate, session))
        {
            return;
        }
        current.invalidate_writes(error, &mut *asset_write_streams().lock().await);
        let drained = std::mem::take(&mut *agent_session_streams());
        let tunnel_entry = {
            let mut slot = local_app_tunnel_slot();
            slot.generation = slot.generation.wrapping_add(1);
            slot.active.take()
        };
        (drained, tunnel_entry)
    };
    let _ = session.tunnel_close().await;
    if let Some(entry) = tunnel_entry {
        close_local_app_tunnel_entry(entry).await;
    }
    close_drained_agent_session_streams(drained).await;
}

#[cfg(test)]
mod asset_write_tests {
    use super::*;

    fn stream(id: &str) -> NativeScenarioStreamInput {
        NativeScenarioStreamInput { stream_id: id.to_owned() }
    }

    fn chunk(id: &str) -> NativeAssetWriteChunkInput {
        NativeAssetWriteChunkInput { stream_id: id.to_owned(), body_chunk: vec![1].into() }
    }

    #[tokio::test]
    async fn transport_invalidation_drains_open_and_committing_writes() {
        let mut registry = AssetWriteRegistry::new();
        let mut tasks = Vec::new();
        for id in ["open", "committing"] {
            let (sender, _receiver) = tokio::sync::mpsc::channel(1);
            let mut stream = AssetWriteStream::new(std::sync::Weak::new(), sender, tokio::spawn(std::future::pending()));
            tasks.push(stream.task.take().unwrap());
            registry.insert(id.to_owned(), stream);
        }
        let mut cache = LocalAppSessionCache { session: None, invalidated: None };
        let failure = LocalAppOperationError::new(LocalAppReasonCode::RuntimeServiceUnavailable, true);
        assert!(invalidates_local_app_session(failure.reason_code()));
        cache.invalidate_writes(&failure, &mut registry);
        assert_eq!(cache.invalidated.unwrap().reason_code(), LocalAppReasonCode::RuntimeServiceUnavailable);
        assert!(registry.is_empty());
        for task in tasks { assert!(task.await.unwrap_err().is_cancelled()); }
    }

    #[tokio::test]
    async fn second_chunk_receives_the_upload_task_rejection() {
        let id = "test-artifact-write-rejected";
        let (sender, mut receiver) = tokio::sync::mpsc::channel(1);
        let closed = sender.clone();
        let task = tokio::spawn(async move {
            assert_eq!(receiver.recv().await, Some(vec![1]));
            Err(LocalAppOperationError::new(LocalAppReasonCode::ResourceExhausted, false))
        });
        asset_write_streams().lock().await.insert(id.into(), AssetWriteStream::new(std::sync::Weak::new(), sender, task));
        assert_eq!(local_app_asset_write_chunk(chunk(id)).await.status, "ok");
        closed.closed().await;
        let error = local_app_asset_write_chunk(chunk(id)).await;
        assert_eq!(error.reason_code.as_deref(), Some("resource-exhausted"));
        assert!(!asset_write_streams().lock().await.contains_key(id));
    }

    #[tokio::test]
    async fn abort_interrupts_commit_after_the_last_chunk() {
        let id = "test-artifact-write-committing";
        let (sender, mut receiver) = tokio::sync::mpsc::channel(1);
        let (drained, waiting) = tokio::sync::oneshot::channel();
        let task = tokio::spawn(async move {
            assert_eq!(receiver.recv().await, Some(vec![1]));
            assert_eq!(receiver.recv().await, None);
            drained.send(()).unwrap();
            std::future::pending().await
        });
        asset_write_streams().lock().await.insert(id.into(), AssetWriteStream::new(std::sync::Weak::new(), sender, task));
        assert_eq!(local_app_asset_write_chunk(chunk(id)).await.status, "ok");
        let commit = tokio::spawn(local_app_asset_write_commit(stream(id)));
        waiting.await.unwrap();
        let abort = local_app_asset_write_abort(stream(id)).await;
        assert_eq!(abort.value, Some(json!({ "closed": true })));
        assert_eq!(commit.await.unwrap().reason_code.as_deref(), Some("canceled"));
        assert!(!asset_write_streams().lock().await.contains_key(id));
    }
}

#[cfg(test)]
mod scenario_execute_cancellation_tests {
    use super::*;
    use std::sync::atomic::{AtomicBool, Ordering};

    static SCENARIO_EXECUTE_TEST_LOCK: Mutex<()> = Mutex::const_new(());

    struct DropMarker(Arc<AtomicBool>);

    impl Drop for DropMarker {
        fn drop(&mut self) {
            self.0.store(true, Ordering::SeqCst);
        }
    }

    fn call(request_id: &str) -> NativeScenarioExecuteCallInput {
        NativeScenarioExecuteCallInput {
            request_id: request_id.to_owned(),
        }
    }

    async fn registered(request_id: &str) -> bool {
        scenario_execute_calls()
            .lock()
            .await
            .contains_key(request_id)
    }

    #[tokio::test]
    async fn cancel_before_registration_is_consumed_without_polling_the_call() {
        let _guard = SCENARIO_EXECUTE_TEST_LOCK.lock().await;
        let request_id = "local-app-scenario-execute-before-register";
        let canceled = local_app_scenario_execute_cancel(call(request_id)).await;
        assert_eq!(canceled.value, Some(json!({ "canceled": true })));
        let polled = Arc::new(AtomicBool::new(false));
        let observed = Arc::clone(&polled);
        let outcome = run_scenario_execute(request_id.to_owned(), async move {
            observed.store(true, Ordering::SeqCst);
            NativeJsonOutcome::success(json!({ "late": true }))
        })
        .await;
        assert_eq!(outcome.status, "error");
        assert_eq!(outcome.reason_code.as_deref(), Some("canceled"));
        assert_eq!(outcome.retryable, Some(false));
        assert!(!polled.load(Ordering::SeqCst));
        let released = local_app_scenario_execute_release(call(request_id)).await;
        assert_eq!(released.value, Some(json!({ "released": true })));
        assert!(!registered(request_id).await);
    }

    #[tokio::test]
    async fn cancel_drops_the_pending_runtime_call_and_reports_canceled() {
        let _guard = SCENARIO_EXECUTE_TEST_LOCK.lock().await;
        let request_id = "local-app-scenario-execute-active";
        let started = Arc::new(Notify::new());
        let dropped = Arc::new(AtomicBool::new(false));
        let operation_started = Arc::clone(&started);
        let operation_dropped = Arc::clone(&dropped);
        let task = tokio::spawn(run_scenario_execute(request_id.to_owned(), async move {
            let _marker = DropMarker(operation_dropped);
            operation_started.notify_one();
            std::future::pending::<NativeJsonOutcome>().await
        }));
        started.notified().await;
        let canceled = local_app_scenario_execute_cancel(call(request_id)).await;
        assert_eq!(canceled.value, Some(json!({ "canceled": true })));
        let outcome = task.await.expect("canceled call must join");
        assert_eq!(outcome.reason_code.as_deref(), Some("canceled"));
        assert!(dropped.load(Ordering::SeqCst));
        let late_cancel = local_app_scenario_execute_cancel(call(request_id)).await;
        assert_eq!(late_cancel.value, Some(json!({ "canceled": false })));
        let released = local_app_scenario_execute_release(call(request_id)).await;
        assert_eq!(released.value, Some(json!({ "released": true })));
        assert!(!registered(request_id).await);
    }

    #[tokio::test]
    async fn completion_wins_a_late_cancel_until_release_and_active_identity_is_exclusive() {
        let _guard = SCENARIO_EXECUTE_TEST_LOCK.lock().await;
        let request_id = "local-app-scenario-execute-completed";
        let outcome = run_scenario_execute(request_id.to_owned(), async {
            NativeJsonOutcome::success(json!({ "traceId": "trace" }))
        })
        .await;
        assert_eq!(outcome.status, "ok");
        let canceled = local_app_scenario_execute_cancel(call(request_id)).await;
        assert_eq!(canceled.value, Some(json!({ "canceled": false })));
        let duplicate = run_scenario_execute(request_id.to_owned(), async {
            NativeJsonOutcome::success(json!({ "traceId": "replayed" }))
        })
        .await;
        assert_eq!(
            duplicate.reason_code.as_deref(),
            Some("runtime-service-untrusted")
        );
        let released = local_app_scenario_execute_release(call(request_id)).await;
        assert_eq!(released.value, Some(json!({ "released": true })));

        let active_id = "local-app-scenario-execute-exclusive";
        let started = Arc::new(Notify::new());
        let operation_started = Arc::clone(&started);
        let task = tokio::spawn(run_scenario_execute(active_id.to_owned(), async move {
            operation_started.notify_one();
            std::future::pending::<NativeJsonOutcome>().await
        }));
        started.notified().await;
        let second = run_scenario_execute(active_id.to_owned(), async {
            NativeJsonOutcome::success(json!({}))
        })
        .await;
        assert_eq!(
            second.reason_code.as_deref(),
            Some("runtime-service-untrusted")
        );
        let not_released = local_app_scenario_execute_release(call(active_id)).await;
        assert_eq!(not_released.value, Some(json!({ "released": false })));
        local_app_scenario_execute_cancel(call(active_id)).await;
        assert_eq!(
            task.await.expect("join").reason_code.as_deref(),
            Some("canceled")
        );
        local_app_scenario_execute_release(call(active_id)).await;
        assert!(!registered(active_id).await);
    }

    #[tokio::test]
    async fn outstanding_identities_are_bounded() {
        let _guard = SCENARIO_EXECUTE_TEST_LOCK.lock().await;
        let ids = (0..MAX_SCENARIO_EXECUTE_CALLS)
            .map(|index| format!("local-app-scenario-execute-bound-{index}"))
            .collect::<Vec<_>>();
        for id in &ids {
            let canceled = local_app_scenario_execute_cancel(call(id)).await;
            assert_eq!(canceled.status, "ok");
        }
        let over = local_app_scenario_execute_cancel(call("local-app-scenario-execute-over")).await;
        assert_eq!(over.reason_code.as_deref(), Some("resource-exhausted"));
        let refused = run_scenario_execute("local-app-scenario-execute-over".to_owned(), async {
            NativeJsonOutcome::success(json!({}))
        })
        .await;
        assert_eq!(refused.reason_code.as_deref(), Some("resource-exhausted"));
        for id in &ids {
            let released = local_app_scenario_execute_release(call(id)).await;
            assert_eq!(released.value, Some(json!({ "released": true })));
        }
    }

    #[tokio::test]
    async fn invalid_identity_or_deadline_fails_before_the_session() {
        for request_id in ["", " padded", "-leading", "has space", &"x".repeat(161)] {
            let outcome = local_app_scenario_execute(NativeScenarioExecuteInput {
                spec: json!({}),
                request_id: request_id.to_owned(),
                timeout_ms: None,
                selection: None,
                route_policy: None,
            })
            .await;
            assert_eq!(
                outcome.reason_code.as_deref(),
                Some("invalid-payload"),
                "{request_id}"
            );
            let cancel = local_app_scenario_execute_cancel(call(request_id)).await;
            assert_eq!(
                cancel.reason_code.as_deref(),
                Some("invalid-payload"),
                "{request_id}"
            );
        }
        for timeout in [0.0, -1.0, 120_001.0, 1.5, f64::NAN, f64::INFINITY] {
            let outcome = local_app_scenario_execute(NativeScenarioExecuteInput {
                spec: json!({}),
                request_id: "local-app-scenario-execute-timeout".to_owned(),
                timeout_ms: Some(timeout),
                selection: None,
                route_policy: None,
            })
            .await;
            assert_eq!(
                outcome.reason_code.as_deref(),
                Some("invalid-payload"),
                "{timeout}"
            );
        }
        assert_eq!(native_call_timeout_ms(Some(120_000.0), None).unwrap(), Some(120_000));
        assert_eq!(native_call_timeout_ms(None, None).unwrap(), None);
        let tools = [json!({"name":"search","inputSchema":{"type":"object"}})];
        assert_eq!(native_call_timeout_ms(Some(300_000.0), Some(&tools)).unwrap(), Some(300_000));
        for timeout in [300_001.0, 180_000.5, 0.0] {
            assert!(native_call_timeout_ms(Some(timeout), Some(&tools)).is_err());
        }
        assert!(native_call_timeout_ms(Some(120_001.0), Some(&[])).is_err());
        let provider = [json!({"type":"provider","name":"x","inputSchema":{}})];
        assert!(native_call_timeout_ms(Some(120_001.0), Some(&provider)).is_err());
        // Caller deadlines, cancellation and encoding limits keep the protected session.
        for reason in [
            LocalAppReasonCode::Timeout,
            LocalAppReasonCode::Canceled,
            LocalAppReasonCode::AiInputLimitExceeded,
            LocalAppReasonCode::ResourceExhausted,
        ] {
            assert!(!invalidates_local_app_session(reason), "{reason:?}");
        }
    }
}

#[cfg(test)]
mod session_rebind_tests {
    use super::*;

    #[tokio::test]
    async fn late_text_stream_failures_end_only_their_original_receiver() {
        let streams = text_turn_streams();
        for reason in [
            LocalAppReasonCode::AiStreamBroken,
            LocalAppReasonCode::Canceled,
            LocalAppReasonCode::RuntimeServiceUnavailable,
            LocalAppReasonCode::Revoked,
        ] {
            let (tx, rx) = tokio::sync::mpsc::channel(2);
            let opened = open_scenario_stream(streams, "text-turn", std::sync::Weak::new(), rx).await;
            let id = opened.value.unwrap()["streamId"].as_str().unwrap().to_owned();
            tx.send(Ok(json!({"type": "delta", "text": "partial"}))).await.unwrap();
            tx.send(Err(LocalAppOperationError::new(reason, false))).await.unwrap();
            let first = scenario_stream_next(streams, id.clone()).await;
            assert_eq!(first.value.unwrap()["event"]["text"], "partial");
            let failure = scenario_stream_next(streams, id.clone()).await;
            assert_eq!(failure.reason_code.as_deref(), Some(reason.as_str()));
            assert!(!streams.lock().await.contains_key(&id));
        }
    }

    #[tokio::test]
    async fn passive_transport_loss_is_recorded_before_the_first_rebind() {
        for reason in [
            LocalAppReasonCode::RuntimeServiceUnavailable,
            LocalAppReasonCode::RuntimeServiceErrorUnclassified,
            LocalAppReasonCode::RuntimeServiceUntrusted,
            LocalAppReasonCode::ProcessReplaced,
            LocalAppReasonCode::RuntimeRestarted,
        ] {
            let mut cache = LocalAppSessionCache { session: None, invalidated: None };
            let observed = Arc::new(());
            let failure = LocalAppOperationError::new(reason, true);
            let waiting = std::future::ready(Some((Arc::clone(&observed), Err(failure))));
            let outcome = local_app_observe_session_end()
                .wait_on(waiting, async |owner, error| {
                    assert!(Arc::ptr_eq(owner, &observed));
                    cache.invalidate_writes(error, &mut AssetWriteRegistry::new());
                })
                .await;
            assert_eq!(outcome.reason_code.as_deref(), Some(reason.as_str()));
            assert!(cache.transport_lost(), "{reason:?}");
        }
    }

    #[tokio::test]
    async fn closing_a_passive_wait_or_ending_a_scope_keeps_the_transport() {
        let closed = local_app_observe_session_end();
        closed.close();
        assert_eq!(closed.wait().await.status, "ok");

        let pending = local_app_observe_session_end();
        let (outcome, ()) = tokio::join!(
            pending.wait_on::<()>(std::future::pending(), async |_, _| panic!("closed wait")),
            async { pending.close() }
        );
        assert_eq!(outcome.status, "ok");

        for reason in [
            None,
            Some(LocalAppReasonCode::Revoked),
            Some(LocalAppReasonCode::AccountChanged),
            Some(LocalAppReasonCode::Canceled),
        ] {
            let ended = reason.map_or(Ok(()), |code| Err(LocalAppOperationError::new(code, false)));
            let outcome = local_app_observe_session_end()
                .wait_on(std::future::ready(Some((Arc::new(()), ended))), async |_, _| {
                    panic!("lost transport reported for {reason:?}");
                })
                .await;
            assert_eq!(outcome.reason_code.as_deref(), reason.map(|code| code.as_str()));
        }
    }

    #[test]
    fn account_and_session_invalidation_require_explicit_host_rebind() {
        for reason in [
            LocalAppReasonCode::AiStreamBroken,
            LocalAppReasonCode::AiOutputInvalid,
            LocalAppReasonCode::AiToolCallInvalid,
            LocalAppReasonCode::Canceled,
        ] {
            assert!(!invalidates_local_app_session(reason), "{reason:?}");
        }
        for reason in [
            LocalAppReasonCode::RuntimeUnauthenticated,
            LocalAppReasonCode::AccountChanged,
            LocalAppReasonCode::Revoked,
            LocalAppReasonCode::ProcessReplaced,
            LocalAppReasonCode::RuntimeRestarted,
        ] {
            assert!(invalidates_local_app_session(reason), "{reason:?}");
        }
        assert!(invalidates_local_app_session(
            LocalAppReasonCode::RuntimeServiceUnavailable
        ));
    }

    #[test]
    fn abrupt_loss_unclassified_failure_invalidates_one_shot_channel_session() {
        assert!(invalidates_local_app_session(
            LocalAppReasonCode::RuntimeServiceErrorUnclassified
        ));
    }

    #[test]
    fn configure_revisions_are_canonical_decimal_values() {
        assert_eq!(
            decimal_revision("0", true).expect("initial presentation"),
            0
        );
        assert!(decimal_revision("0", false).is_err());
        assert!(decimal_revision("01", true).is_err());
        assert_eq!(
            decimal_revision(&u64::MAX.to_string(), false).expect("u64 max"),
            u64::MAX,
        );
    }

    #[test]
    fn native_text_turn_conversion_preserves_extended_sampling() {
        let request = native_text_turn_request(NativeTextTurnInput {
            timeout_ms: Some(300_000.0),
            selection: Some(serde_json::json!({"slotId": "chat_1", "expectedRevision": "2"})),
            route_policy: Some("local-only".to_string()),
            reasoning: Some(serde_json::json!({"activation":"required","effort":"xhigh","presentation":"summary"})),
            messages: vec![NativeTextTurnMessage {
                role: "user".to_string(),
                text: "hello".to_string(),
                turn_items: Some(vec![]),
                parts: None,
            }],
            temperature: Some(0.0),
            top_p: Some(0.123456789012345),
            max_tokens: Some(0.0),
            top_k: Some(0.0),
            presence_penalty: Some(-2.0),
            frequency_penalty: Some(2.0),
            stop: Some(vec!["END".to_string()]),
            seed: Some(0.0),
            tools: Some(vec![json!({"name":"search","inputSchema":{"type":"object"}})]),
            tool_choice: None,
            response_format: None,
        })
        .expect("native optional parameters");
        assert_eq!(request.timeout_ms, Some(300_000));
        assert_eq!(request.temperature, Some(0.0));
        assert_eq!(request.top_p, Some(0.123456789012345));
        assert_eq!(request.messages[0].turn_items.as_deref(), Some([].as_slice()));
        assert!(request.messages[0].parts.is_none());
        assert_eq!(
            request.selection,
            Some(serde_json::json!({"slotId": "chat_1", "expectedRevision": "2"}))
        );
        assert_eq!(request.route_policy.as_deref(), Some("local-only"));
        assert_eq!(request.top_k, Some(0));
        assert_eq!(request.seed, Some(0));
        assert_eq!(request.reasoning.unwrap()["effort"], "xhigh");
    }

    #[test]
    fn native_text_conversion_rejects_non_integer_or_unsafe_numbers() {
        assert!(optional_native_i32(Some(0.5)).is_err());
        assert!(optional_native_i64(Some(9_007_199_254_740_992.0)).is_err());
    }

    fn activity_put_input() -> NativeAppActivityPutInput {
        NativeAppActivityPutInput {
            key: "review:42".to_string(),
            revision: 3.0,
            kind: "todo".to_string(),
            todo_state: Some("open".to_string()),
            attention: true,
            title: "Review chapter 4".to_string(),
            summary: None,
            object_ref: Some("doc:42".to_string()),
            activity_type: "com.example.editor.review-requested.v1".to_string(),
            data_json: Some(r#"{"b":1,"a":2}"#.to_string()),
            occurred_at_seconds: "1790000000".to_string(),
            occurred_at_nanos: 125_000_000,
            agent_handle: None,
        }
    }

    #[test]
    fn native_activity_put_conversion_is_exact_and_keeps_publisher_text() {
        let request = native_activity_put_request(activity_put_input()).expect("put request");
        assert_eq!(request.revision, 3);
        assert_eq!(request.kind, "todo");
        assert_eq!(request.todo_state.as_deref(), Some("open"));
        assert_eq!(request.data_json.as_deref(), Some(r#"{"b":1,"a":2}"#));
        assert_eq!(request.occurred_at_seconds, 1_790_000_000);
        assert_eq!(request.occurred_at_nanos, 125_000_000);

        let mut negative = activity_put_input();
        negative.occurred_at_seconds = "-1".to_string();
        assert_eq!(
            native_activity_put_request(negative)
                .expect("pre-epoch seconds stay exact")
                .occurred_at_seconds,
            -1
        );
    }

    #[test]
    fn native_activity_numbers_reject_unsafe_or_noncanonical_values() {
        for revision in [
            0.0,
            -1.0,
            1.5,
            9_007_199_254_740_992.0,
            f64::NAN,
            f64::INFINITY,
        ] {
            let mut input = activity_put_input();
            input.revision = revision;
            assert_eq!(
                native_activity_put_request(input)
                    .expect_err("unsafe revision")
                    .reason_code(),
                LocalAppReasonCode::InvalidPayload,
                "{revision}"
            );
        }
        assert_eq!(
            native_positive_safe_revision(9_007_199_254_740_991.0).expect("max safe"),
            9_007_199_254_740_991
        );
        for seconds in [
            "",
            "-",
            "-0",
            "01",
            "+1",
            "1.5",
            "1e3",
            "9223372036854775808",
        ] {
            assert!(native_timestamp_seconds(seconds).is_err(), "{seconds}");
        }
        assert!(native_timestamp_nanos(1_000_000_000).is_err());
        assert!(native_activity_timestamp(Some("1".to_string()), None).is_err());
        assert!(native_activity_timestamp(None, Some(0)).is_err());
        assert_eq!(
            native_activity_timestamp(None, None).expect("absent bound"),
            None
        );
        assert_eq!(
            native_activity_timestamp(Some("1790000000".to_string()), Some(0))
                .expect("exact bound"),
            Some(LocalAppActivityTimestamp {
                seconds: 1_790_000_000,
                nanos: 0
            })
        );
    }

    #[test]
    fn native_activity_list_conversion_keeps_filter_vocabulary_for_the_carrier() {
        let request = native_activity_list_request(NativeAppActivityListInput {
            source_ref: Some("src_editor".to_string()),
            kind: Some("todo".to_string()),
            todo_states: vec!["open".to_string(), "completed".to_string()],
            agent_ref: None,
            occurred_after_seconds: Some("1790000000".to_string()),
            occurred_after_nanos: Some(0),
            occurred_before_seconds: None,
            occurred_before_nanos: None,
            page_size: 50,
            page_token: None,
        })
        .expect("list request");
        assert_eq!(request.kind.as_deref(), Some("todo"));
        assert_eq!(request.todo_states, vec!["open", "completed"]);
        assert_eq!(
            request.occurred_after,
            Some(LocalAppActivityTimestamp {
                seconds: 1_790_000_000,
                nanos: 0
            })
        );
        assert_eq!(request.occurred_before, None);
        assert_eq!(request.page_size, 50);
    }

    #[tokio::test]
    async fn conversation_voice_cancel_before_registration_is_consumed() {
        let request_id = "conversation-voice-cancel-before".to_string();
        let canceled = local_app_conversation_voice_transcribe_cancel(
            NativeConversationVoiceTranscriptionCancelInput {
                request_id: request_id.clone(),
            },
        )
        .await;
        assert_eq!(canceled.status, "ok");
        let outcome = run_conversation_voice_transcription(request_id, async {
            NativeJsonOutcome::success(json!({ "text": "late" }))
        })
        .await;
        assert_eq!(outcome.status, "error");
        assert_eq!(outcome.reason_code.as_deref(), Some("canceled"));
    }

    #[tokio::test]
    async fn conversation_voice_cancel_drops_active_operation() {
        let request_id = "conversation-voice-cancel-active".to_string();
        let entered = Arc::new(Notify::new());
        let operation_entered = Arc::clone(&entered);
        let task_request_id = request_id.clone();
        let task = tokio::spawn(async move {
            run_conversation_voice_transcription(task_request_id, async move {
                operation_entered.notify_one();
                std::future::pending::<NativeJsonOutcome>().await
            })
            .await
        });
        entered.notified().await;
        let canceled = local_app_conversation_voice_transcribe_cancel(
            NativeConversationVoiceTranscriptionCancelInput { request_id },
        )
        .await;
        assert_eq!(canceled.status, "ok");
        let outcome = task.await.expect("conversation voice operation must join");
        assert_eq!(outcome.status, "error");
        assert_eq!(outcome.reason_code.as_deref(), Some("canceled"));
    }
}

#[napi(js_name = "localAppRealmWorldCoreGet")]
pub async fn local_app_realm_world_core_get(input: NativeWorldCoreGetInput) -> NativeJsonOutcome {
    invoke_agent(|session| async move {
        session
            .realm_world_core_get(LocalAppWorldCoreGetRequest {
                world_id: input.world_id,
            })
            .await
    })
    .await
}

#[napi(js_name = "localAppRealmWorldCoreReplace")]
pub async fn local_app_realm_world_core_replace(
    input: NativeWorldCoreReplaceInput,
) -> NativeJsonOutcome {
    invoke_agent(|session| async move {
        session
            .realm_world_core_replace(LocalAppWorldCoreReplaceRequest {
                world_id: input.world_id,
                body: input.body,
            })
            .await
    })
    .await
}

#[napi(js_name = "localAppRealmWorldCharacterList")]
pub async fn local_app_realm_world_character_list(
    input: NativeWorldCharacterListInput,
) -> NativeJsonOutcome {
    invoke_agent(|session| async move {
        session
            .realm_world_character_list(LocalAppWorldCharacterListRequest {
                world_id: input.world_id,
                visibility: input.visibility,
                after_id: input.after_id,
                take: input.take,
            })
            .await
    })
    .await
}

#[napi(js_name = "localAppRealmWorldCharacterGet")]
pub async fn local_app_realm_world_character_get(
    input: NativeWorldCharacterGetInput,
) -> NativeJsonOutcome {
    invoke_agent(|session| async move {
        session
            .realm_world_character_get(LocalAppWorldCharacterGetRequest {
                character_id: input.character_id,
            })
            .await
    })
    .await
}

#[napi(js_name = "localAppRealmWorldCharacterCreate")]
pub async fn local_app_realm_world_character_create(
    input: NativeWorldCharacterCreateInput,
) -> NativeJsonOutcome {
    invoke_agent(|session| async move {
        session
            .realm_world_character_create(LocalAppWorldCharacterCreateRequest {
                world_id: input.world_id,
                body: input.body,
            })
            .await
    })
    .await
}

#[napi(js_name = "localAppRealmWorldCharacterReplace")]
pub async fn local_app_realm_world_character_replace(
    input: NativeWorldCharacterReplaceInput,
) -> NativeJsonOutcome {
    invoke_agent(|session| async move {
        session
            .realm_world_character_replace(LocalAppWorldCharacterReplaceRequest {
                character_id: input.character_id,
                body: input.body,
            })
            .await
    })
    .await
}

#[napi(js_name = "localAppRealmWorldEntityList")]
pub async fn local_app_realm_world_entity_list(
    input: NativeWorldEntityListInput,
) -> NativeJsonOutcome {
    invoke_agent(|session| async move {
        session
            .realm_world_entity_list(LocalAppWorldEntityListRequest {
                world_id: input.world_id,
                kind: input.kind,
                after_id: input.after_id,
                take: input.take,
            })
            .await
    })
    .await
}

#[napi(js_name = "localAppRealmWorldEntityGet")]
pub async fn local_app_realm_world_entity_get(
    input: NativeWorldEntityGetInput,
) -> NativeJsonOutcome {
    invoke_agent(|session| async move {
        session
            .realm_world_entity_get(LocalAppWorldEntityGetRequest {
                entity_id: input.entity_id,
            })
            .await
    })
    .await
}

#[napi(js_name = "localAppRealmWorldEntityCreate")]
pub async fn local_app_realm_world_entity_create(
    input: NativeWorldEntityCreateInput,
) -> NativeJsonOutcome {
    invoke_agent(|session| async move {
        session
            .realm_world_entity_create(LocalAppWorldEntityCreateRequest {
                world_id: input.world_id,
                body: input.body,
            })
            .await
    })
    .await
}

#[napi(js_name = "localAppRealmWorldRelationshipList")]
pub async fn local_app_realm_world_relationship_list(
    input: NativeWorldRelationshipListInput,
) -> NativeJsonOutcome {
    invoke_agent(|session| async move {
        session
            .realm_world_relationship_list(LocalAppWorldRelationshipListRequest {
                world_id: input.world_id,
                entity_id: input.entity_id,
                source_entity_id: input.source_entity_id,
                target_entity_id: input.target_entity_id,
                r#type: input.r#type,
                after_id: input.after_id,
                take: input.take,
            })
            .await
    })
    .await
}

#[napi(js_name = "localAppRealmWorldRelationshipGet")]
pub async fn local_app_realm_world_relationship_get(
    input: NativeWorldRelationshipGetInput,
) -> NativeJsonOutcome {
    invoke_agent(|session| async move {
        session
            .realm_world_relationship_get(LocalAppWorldRelationshipGetRequest {
                relationship_id: input.relationship_id,
            })
            .await
    })
    .await
}

#[napi(js_name = "localAppRealmWorldCreationEligibilityGet")]
pub async fn local_app_realm_world_creation_eligibility_get() -> NativeJsonOutcome {
    invoke_agent(|session| async move { session.realm_world_creation_eligibility_get().await })
        .await
}

#[napi(js_name = "localAppAgentWorkReferenceList")]
pub async fn local_app_agent_work_reference_list(input: JsonValue) -> NativeJsonOutcome {
    invoke_agent(|session| async move { session.agent_work_reference_list(input).await }).await
}
#[napi(js_name = "localAppAgentLifeSpaceSnapshot")]
pub async fn local_app_agent_life_space_snapshot() -> NativeJsonOutcome {
    invoke_agent(|session| async move { session.agent_life_space_snapshot().await }).await
}
#[napi(js_name = "localAppAgentLifeSpaceUpdate")]
pub async fn local_app_agent_life_space_update(input: JsonValue) -> NativeJsonOutcome {
    let parsed = match nimi_shell_protected_local::parse_agent_life_space_update_input(input) {
        Ok(parsed) => parsed,
        Err(error) => return NativeJsonOutcome::error(error),
    };
    invoke_agent(|session| async move { session.agent_life_space_update(parsed).await }).await
}
#[napi(js_name = "localAppAgentWorkStart")]
pub async fn local_app_agent_work_start(input: JsonValue) -> NativeJsonOutcome {
    invoke_agent(|session| async move { session.agent_work_start(input).await }).await
}
#[napi(js_name = "localAppAgentWorkGet")]
pub async fn local_app_agent_work_get(input: JsonValue) -> NativeJsonOutcome {
    invoke_agent(|session| async move { session.agent_work_get(input).await }).await
}
#[napi(js_name = "localAppAgentWorkStatus")]
pub async fn local_app_agent_work_status(input: JsonValue) -> NativeJsonOutcome {
    invoke_agent(|session| async move { session.agent_work_status(input).await }).await
}
#[napi(js_name = "localAppAgentWorkToolCallsList")]
pub async fn local_app_agent_work_tool_calls_list(input: JsonValue) -> NativeJsonOutcome {
    invoke_agent(|session| async move { session.agent_work_tool_calls_list(input).await }).await
}
#[napi(js_name = "localAppAgentWorkToolResultSubmit")]
pub async fn local_app_agent_work_tool_result_submit(input: JsonValue) -> NativeJsonOutcome {
    invoke_agent(|session| async move { session.agent_work_tool_result_submit(input).await }).await
}
#[napi(js_name = "localAppAgentWorkCancel")]
pub async fn local_app_agent_work_cancel(input: JsonValue) -> NativeJsonOutcome {
    invoke_agent(|session| async move { session.agent_work_cancel(input).await }).await
}
#[napi(js_name = "localAppAgentWorkSubscribe")]
pub async fn local_app_agent_work_subscribe(input: JsonValue) -> NativeJsonOutcome {
    subscribe_realtime("agent-work", |session| async move {
        session.agent_work_subscribe(input).await
    })
    .await
}
#[napi(js_name = "localAppIntegrationListCatalog")]
pub async fn local_app_integration_list_catalog(input: JsonValue) -> NativeJsonOutcome {
    invoke_agent(|session| async move { session.integration_list_catalog(input).await }).await
}
#[napi(js_name = "localAppIntegrationListConnections")]
pub async fn local_app_integration_list_connections(input: JsonValue) -> NativeJsonOutcome {
    invoke_agent(|session| async move { session.integration_list_connections(input).await }).await
}
#[napi(js_name = "localAppIntegrationInvoke")]
pub async fn local_app_integration_invoke(input: JsonValue) -> NativeJsonOutcome {
    invoke_agent(|session| async move { session.integration_invoke(input).await }).await
}
#[napi(js_name = "localAppIntegrationGetCall")]
pub async fn local_app_integration_get_call(input: JsonValue) -> NativeJsonOutcome {
    invoke_agent(|session| async move { session.integration_get_call(input).await }).await
}
#[napi(js_name = "localAppIntegrationListCalls")]
pub async fn local_app_integration_list_calls(input: JsonValue) -> NativeJsonOutcome {
    invoke_agent(|session| async move { session.integration_list_calls(input).await }).await
}
#[napi(js_name = "localAppIntegrationCancelCall")]
pub async fn local_app_integration_cancel_call(input: JsonValue) -> NativeJsonOutcome {
    invoke_agent(|session| async move { session.integration_cancel_call(input).await }).await
}
#[napi(js_name = "localAppIntegrationRegisterProvider")]
pub async fn local_app_integration_register_provider(input: JsonValue) -> NativeJsonOutcome {
    invoke_agent(|session| async move { session.integration_register_provider(input).await }).await
}
#[napi(js_name = "localAppIntegrationUnregisterProvider")]
pub async fn local_app_integration_unregister_provider(input: JsonValue) -> NativeJsonOutcome {
    invoke_agent(|session| async move { session.integration_unregister_provider(input).await })
        .await
}
#[napi(js_name = "localAppIntegrationPollProvider")]
pub async fn local_app_integration_poll_provider(input: JsonValue) -> NativeJsonOutcome {
    invoke_agent(|session| async move { session.integration_poll_provider(input).await }).await
}
#[napi(js_name = "localAppIntegrationCompleteProvider")]
pub async fn local_app_integration_complete_provider(input: JsonValue) -> NativeJsonOutcome {
    invoke_agent(|session| async move { session.integration_complete_provider(input).await }).await
}
#[napi(js_name = "localAppIntegrationGetManagement")]
pub async fn local_app_integration_get_management(input: JsonValue) -> NativeJsonOutcome {
    invoke_agent(|session| async move { session.integration_get_management(input).await }).await
}
#[napi(js_name = "localAppIntegrationPutConnection")]
pub async fn local_app_integration_put_connection(input: JsonValue) -> NativeJsonOutcome {
    invoke_agent(|session| async move { session.integration_put_connection(input).await }).await
}
#[napi(js_name = "localAppIntegrationRemoveConnection")]
pub async fn local_app_integration_remove_connection(input: JsonValue) -> NativeJsonOutcome {
    invoke_agent(|session| async move { session.integration_remove_connection(input).await }).await
}
#[napi(js_name = "localAppIntegrationSetPermission")]
pub async fn local_app_integration_set_permission(input: JsonValue) -> NativeJsonOutcome {
    invoke_agent(|session| async move { session.integration_set_permission(input).await }).await
}

#[napi(js_name = "localAppIntegrationStartConnectionSetup")]
pub async fn local_app_integration_start_connection_setup(input: JsonValue) -> NativeJsonOutcome {
    invoke_agent(|session| async move { session.integration_start_connection_setup(input).await })
        .await
}

#[napi(js_name = "localAppIntegrationGetConnectionSetup")]
pub async fn local_app_integration_get_connection_setup(input: JsonValue) -> NativeJsonOutcome {
    invoke_agent(|session| async move { session.integration_get_connection_setup(input).await })
        .await
}

#[napi(js_name = "localAppIntegrationSubmitConnectionSetup")]
pub async fn local_app_integration_submit_connection_setup(input: JsonValue) -> NativeJsonOutcome {
    invoke_agent(|session| async move { session.integration_submit_connection_setup(input).await })
        .await
}

#[napi(js_name = "localAppIntegrationCancelConnectionSetup")]
pub async fn local_app_integration_cancel_connection_setup(input: JsonValue) -> NativeJsonOutcome {
    invoke_agent(|session| async move { session.integration_cancel_connection_setup(input).await })
        .await
}

#[napi(js_name = "localAppConversationFollowUpCancel")]
pub async fn local_app_conversation_follow_up_cancel(
    input: NativeConversationFollowUpInput,
) -> NativeJsonOutcome {
    let expected_revision = match decimal_revision(&input.expected_revision, false) {
        Ok(v) => v,
        Err(e) => return NativeJsonOutcome::error(e),
    };
    invoke_agent(|session| async move {
        session
            .conversation_follow_up_cancel(LocalAppConversationFollowUpCancelRequest {
                agent_handle: input.agent_handle,
                conversation_anchor_id: input.conversation_anchor_id,
                task_id: input.task_id,
                expected_revision,
            })
            .await
    })
    .await
}

type AgentSessionStreamRegistry = HashMap<String, AgentSessionStreamEntry>;
enum AgentSessionStreamEntry {
    Reserved,
    Active(Arc<AgentSessionStream>),
}
struct AgentSessionStream {
    session: Arc<CachedLocalAppSession>,
    receiver: Mutex<Option<LocalAppAgentSessionStreamReceiver>>,
    close_tx: watch::Sender<bool>,
}
static AGENT_SESSION_STREAMS: OnceLock<std::sync::Mutex<AgentSessionStreamRegistry>> =
    OnceLock::new();
static AGENT_SESSION_STREAM_COUNTER: AtomicU64 = AtomicU64::new(1);
const MAX_AGENT_SESSION_STREAMS: usize = 16;

fn agent_session_streams() -> std::sync::MutexGuard<'static, AgentSessionStreamRegistry> {
    AGENT_SESSION_STREAMS
        .get_or_init(Default::default)
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
}

async fn close_all_agent_session_streams() {
    let drained = std::mem::take(&mut *agent_session_streams());
    close_drained_agent_session_streams(drained).await;
}

async fn close_drained_agent_session_streams(drained: AgentSessionStreamRegistry) {
    for (_, entry) in drained {
        if let AgentSessionStreamEntry::Active(stream) = entry {
            stream.close_tx.send_replace(true);
            stream.receiver.lock().await.take();
        }
    }
}

#[napi(js_name = "localAppAgentSessionUnary")]
pub async fn local_app_agent_session_unary(
    input: NativeLocalAppAgentSessionInput,
) -> NativeBytesOutcome {
    let timeout = input
        .timeout_ms
        .map(u64::from)
        .map(std::time::Duration::from_millis);
    let session = match current_or_open_session().await {
        Ok(session) => session,
        Err(error) => return NativeBytesOutcome::local_app_error(error),
    };
    match session
        .agent_session_unary(LocalAppAgentSessionRequest {
            method_id: input.method_id,
            request_bytes: input.request_bytes.to_vec(),
            timeout,
        })
        .await
    {
        Ok(bytes) => NativeBytesOutcome::success(bytes),
        Err(error) => {
            clear_session_on_transport_failure(&session, &error).await;
            NativeBytesOutcome::local_app_error(error)
        }
    }
}

struct AgentSessionSlotGuard {
    stream_id: Option<String>,
}

impl AgentSessionSlotGuard {
    fn disarm(&mut self) {
        self.stream_id = None;
    }
}

impl Drop for AgentSessionSlotGuard {
    fn drop(&mut self) {
        let Some(stream_id) = self.stream_id.take() else {
            return;
        };
        let mut registry = agent_session_streams();
        if matches!(
            registry.get(stream_id.as_str()),
            Some(AgentSessionStreamEntry::Reserved)
        ) {
            registry.remove(stream_id.as_str());
        }
    }
}

#[napi(js_name = "localAppAgentSessionStreamOpen")]
pub async fn local_app_agent_session_stream_open(
    input: NativeLocalAppAgentSessionInput,
) -> NativeJsonOutcome {
    let session = match current_or_open_session().await {
        Ok(session) => session,
        Err(error) => {
            return NativeJsonOutcome::error(error);
        }
    };
    let stream_id = format!(
        "agent-session-{}",
        AGENT_SESSION_STREAM_COUNTER.fetch_add(1, Ordering::Relaxed)
    );
    {
        let cache = LOCAL_APP_SESSION.lock().await;
        if cache.invalidated.is_some()
            || !cache
                .session
                .as_ref()
                .is_some_and(|candidate| Arc::ptr_eq(candidate, &session))
        {
            return NativeJsonOutcome::error(LocalAppOperationError::new(
                LocalAppReasonCode::SessionInvalid,
                true,
            ));
        }
        let mut registry = agent_session_streams();
        if registry.len() >= MAX_AGENT_SESSION_STREAMS {
            return NativeJsonOutcome::error(LocalAppOperationError::new(
                LocalAppReasonCode::ResourceExhausted,
                false,
            ));
        }
        registry.insert(stream_id.clone(), AgentSessionStreamEntry::Reserved);
    }
    let mut slot_guard = AgentSessionSlotGuard {
        stream_id: Some(stream_id.clone()),
    };
    let timeout = input
        .timeout_ms
        .map(u64::from)
        .map(std::time::Duration::from_millis);
    let opening = session.agent_session_stream(LocalAppAgentSessionRequest {
        method_id: input.method_id,
        request_bytes: input.request_bytes.to_vec(),
        timeout,
    });
    let Ok(opened) = crate::await_stream_open(opening, true).await else {
        return NativeJsonOutcome::error(LocalAppOperationError::new(
            LocalAppReasonCode::RuntimeServiceUnavailable,
            true,
        ));
    };
    let receiver = match opened {
        Ok(receiver) => receiver,
        Err(error) => {
            clear_session_on_transport_failure(&session, &error).await;
            return NativeJsonOutcome::error(error);
        }
    };
    let (close_tx, _) = watch::channel(false);
    let stream = Arc::new(AgentSessionStream {
        session,
        receiver: Mutex::new(Some(receiver)),
        close_tx,
    });
    let mut registry = agent_session_streams();
    if !matches!(
        registry.get(stream_id.as_str()),
        Some(AgentSessionStreamEntry::Reserved)
    ) {
        slot_guard.disarm();
        return NativeJsonOutcome::error(LocalAppOperationError::new(
            LocalAppReasonCode::SessionInvalid,
            true,
        ));
    }
    registry.insert(stream_id.clone(), AgentSessionStreamEntry::Active(stream));
    slot_guard.disarm();
    NativeJsonOutcome::success(json!({ "streamId": stream_id }))
}

#[napi(js_name = "localAppAgentSessionStreamNext")]
pub async fn local_app_agent_session_stream_next(
    input: NativeLocalAppAgentSessionStreamInput,
) -> NativeStreamNextOutcome {
    let stream_id = input.stream_id;
    let stream = match agent_session_streams().get(stream_id.as_str()) {
        Some(AgentSessionStreamEntry::Active(stream)) => Some(stream.clone()),
        _ => None,
    };
    let Some(stream) = stream else {
        return NativeStreamNextOutcome {
            status: "error".to_string(),
            value: None,
            completed: None,
            reason_code: Some("not-found".to_string()),
            runtime_reason_code: None,
            retryable: Some(false),
            reason_metadata: None,
            diagnostic: None,
        };
    };
    let mut close_rx = stream.close_tx.subscribe();
    if *close_rx.borrow() {
        agent_session_streams().remove(stream_id.as_str());
        return NativeStreamNextOutcome {
            status: "ok".to_string(),
            value: None,
            completed: Some(true),
            reason_code: None,
            runtime_reason_code: None,
            retryable: None,
            reason_metadata: None,
            diagnostic: None,
        };
    }
    let Ok(mut receiver_slot) = stream.receiver.try_lock() else {
        return NativeStreamNextOutcome {
            status: "error".to_string(),
            value: None,
            completed: None,
            reason_code: Some("runtime-service-untrusted".to_string()),
            runtime_reason_code: None,
            retryable: Some(false),
            reason_metadata: None,
            diagnostic: None,
        };
    };
    let Some(receiver) = receiver_slot.as_mut() else {
        agent_session_streams().remove(stream_id.as_str());
        return NativeStreamNextOutcome {
            status: "ok".to_string(),
            value: None,
            completed: Some(true),
            reason_code: None,
            runtime_reason_code: None,
            retryable: None,
            reason_metadata: None,
            diagnostic: None,
        };
    };
    let next = tokio::select! {
        biased;
        changed = close_rx.changed() => { let _ = changed; None }
        item = receiver.recv() => item,
    };
    drop(receiver_slot);
    match next {
        Some(Ok(bytes)) => NativeStreamNextOutcome {
            status: "ok".to_string(),
            value: Some(napi::bindgen_prelude::Buffer::from(bytes)),
            completed: Some(false),
            reason_code: None,
            runtime_reason_code: None,
            retryable: None,
            reason_metadata: None,
            diagnostic: None,
        },
        Some(Err(error)) => {
            agent_session_streams().remove(stream_id.as_str());
            clear_session_on_transport_failure(&stream.session, &error).await;
            NativeStreamNextOutcome {
                status: "error".to_string(),
                value: None,
                completed: None,
                reason_code: Some(error.reason_code().as_str().to_string()),
                runtime_reason_code: error.runtime_reason_code().map(str::to_owned),
                retryable: Some(error.retryable()),
                reason_metadata: (!error.reason_metadata().is_empty())
                    .then(|| json!(error.reason_metadata())),
                diagnostic: crate::projection::project_execution_diagnostic(error.diagnostic()),
            }
        }
        None => {
            agent_session_streams().remove(stream_id.as_str());
            NativeStreamNextOutcome {
                status: "ok".to_string(),
                value: None,
                completed: Some(true),
                reason_code: None,
                runtime_reason_code: None,
                retryable: None,
                reason_metadata: None,
                diagnostic: None,
            }
        }
    }
}

#[napi(js_name = "localAppAgentSessionStreamClose")]
pub async fn local_app_agent_session_stream_close(
    input: NativeLocalAppAgentSessionStreamInput,
) -> NativeJsonOutcome {
    let entry = agent_session_streams().remove(input.stream_id.as_str());
    let closed = entry.is_some();
    if let Some(AgentSessionStreamEntry::Active(stream)) = entry {
        stream.close_tx.send_replace(true);
        stream.receiver.lock().await.take();
    }
    NativeJsonOutcome::success(json!({ "closed": closed }))
}

#[derive(Default)]
struct LocalAppTunnelSlot {
    generation: u64,
    active: Option<Arc<LocalAppTunnelEntry>>,
}

struct LocalAppTunnelEntry {
    tunnel_id: String,
    session: Arc<CachedLocalAppSession>,
    sender: LocalAppTunnelSender,
    receiver: Mutex<Option<LocalAppTunnelFrameReceiver>>,
    close_tx: watch::Sender<bool>,
}

static LOCAL_APP_TUNNEL: OnceLock<std::sync::Mutex<LocalAppTunnelSlot>> = OnceLock::new();
static LOCAL_APP_TUNNEL_COUNTER: AtomicU64 = AtomicU64::new(1);

fn local_app_tunnel_slot() -> std::sync::MutexGuard<'static, LocalAppTunnelSlot> {
    LOCAL_APP_TUNNEL
        .get_or_init(Default::default)
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
}

async fn close_local_app_tunnel_entry(entry: Arc<LocalAppTunnelEntry>) {
    entry.close_tx.send_replace(true);
    entry.sender.close();
    entry.receiver.lock().await.take();
}

async fn close_all_local_app_tunnels() {
    let entry = {
        let mut slot = local_app_tunnel_slot();
        slot.generation = slot.generation.wrapping_add(1);
        slot.active.take()
    };
    if let Some(entry) = entry {
        close_local_app_tunnel_entry(entry).await;
    }
}

fn clear_tunnel_if_matching(tunnel_id: &str) {
    let mut slot = local_app_tunnel_slot();
    if slot
        .active
        .as_ref()
        .is_some_and(|entry| entry.tunnel_id == tunnel_id)
    {
        slot.active = None;
    }
}

fn admitted_tunnel_id(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 128
        && value.bytes().enumerate().all(|(index, byte)| {
            byte.is_ascii_alphanumeric() || (index > 0 && matches!(byte, b'.' | b'_' | b':' | b'-'))
        })
}

fn project_tunnel_routes(routes: Vec<LocalAppTunnelRouteRule>) -> Vec<JsonValue> {
    routes
        .into_iter()
        .map(|rule| {
            json!({
                "path": rule.path,
                "methods": rule.methods,
                "websocket": rule.websocket,
            })
        })
        .collect()
}

fn tunnel_next_error(
    reason_code: &str,
    retryable: bool,
    reason_metadata: Option<JsonValue>,
    diagnostic: Option<JsonValue>,
) -> NativeLocalAppTunnelNextOutcome {
    NativeLocalAppTunnelNextOutcome {
        status: "error".to_string(),
        value: None,
        completed: None,
        reason_code: Some(reason_code.to_string()),
        runtime_reason_code: None,
        retryable: Some(retryable),
        reason_metadata,
        diagnostic,
    }
}

fn tunnel_next_completed() -> NativeLocalAppTunnelNextOutcome {
    NativeLocalAppTunnelNextOutcome {
        status: "ok".to_string(),
        value: None,
        completed: Some(true),
        reason_code: None,
        runtime_reason_code: None,
        retryable: None,
        reason_metadata: None,
        diagnostic: None,
    }
}

#[napi(js_name = "localAppTunnelOpen")]
pub async fn local_app_tunnel_open(input: NativeLocalAppTunnelOpenInput) -> NativeJsonOutcome {
    let routes = input
        .routes
        .into_iter()
        .map(|rule| LocalAppTunnelRouteRule {
            path: rule.path,
            methods: rule.methods.unwrap_or_default(),
            websocket: rule.websocket.unwrap_or(false),
        })
        .collect::<Vec<_>>();
    let routes = match nimi_shell_protected_local::validate_local_app_tunnel_routes(&routes) {
        Ok(routes) => routes,
        Err(error) => return NativeJsonOutcome::error(error),
    };
    let session = match current_or_open_session().await {
        Ok(session) => session,
        Err(error) => return NativeJsonOutcome::error(error),
    };
    let (my_gen, prev) = {
        let cache = LOCAL_APP_SESSION.lock().await;
        if cache.invalidated.is_some()
            || !cache
                .session
                .as_ref()
                .is_some_and(|candidate| Arc::ptr_eq(candidate, &session))
        {
            return NativeJsonOutcome::error(LocalAppOperationError::new(
                LocalAppReasonCode::SessionInvalid,
                true,
            ));
        }
        let mut slot = local_app_tunnel_slot();
        slot.generation = slot.generation.wrapping_add(1);
        (slot.generation, slot.active.take())
    };
    if let Some(prev) = prev {
        close_local_app_tunnel_entry(prev).await;
    }
    let opened = match session
        .tunnel_open(LocalAppTunnelOpenRequest { routes })
        .await
    {
        Ok(opened) => opened,
        Err(error) => {
            clear_session_on_transport_failure(&session, &error).await;
            return NativeJsonOutcome::error(error);
        }
    };
    let tunnel_id = format!(
        "local-app-tunnel-{}",
        LOCAL_APP_TUNNEL_COUNTER.fetch_add(1, Ordering::Relaxed)
    );
    let (close_tx, _) = watch::channel(false);
    let entry = Arc::new(LocalAppTunnelEntry {
        tunnel_id: tunnel_id.clone(),
        session: Arc::clone(&session),
        sender: opened.sender.clone(),
        receiver: Mutex::new(Some(opened.receiver)),
        close_tx,
    });
    {
        let cache = LOCAL_APP_SESSION.lock().await;
        let still_current = cache.invalidated.is_none()
            && cache
                .session
                .as_ref()
                .is_some_and(|candidate| Arc::ptr_eq(candidate, &session));
        let mut slot = local_app_tunnel_slot();
        if !still_current || slot.generation != my_gen {
            drop(slot);
            drop(cache);
            opened.sender.close();
            return NativeJsonOutcome::error(LocalAppOperationError::new(
                LocalAppReasonCode::SessionInvalid,
                true,
            ));
        }
        slot.active = Some(entry);
    }
    NativeJsonOutcome::success(json!({
        "tunnelId": tunnel_id,
        "activeRoutes": project_tunnel_routes(opened.active_routes),
    }))
}

#[napi(js_name = "localAppTunnelSend")]
pub async fn local_app_tunnel_send(input: NativeLocalAppTunnelSendInput) -> NativeJsonOutcome {
    if !admitted_tunnel_id(&input.tunnel_id) {
        return NativeJsonOutcome::error(native_invalid_payload());
    }
    let frame_bytes = input.frame_bytes.to_vec();
    if let Err(error) =
        nimi_shell_protected_local::validate_local_app_tunnel_frame_bytes(&frame_bytes)
    {
        return NativeJsonOutcome::error(error);
    }
    let entry = {
        let slot = local_app_tunnel_slot();
        slot.active
            .as_ref()
            .filter(|candidate| candidate.tunnel_id == input.tunnel_id)
            .cloned()
    };
    let Some(entry) = entry else {
        return NativeJsonOutcome::error(LocalAppOperationError::new(
            LocalAppReasonCode::NotFound,
            false,
        ));
    };
    match entry.sender.send_frame(frame_bytes).await {
        Ok(()) => NativeJsonOutcome::success(json!({ "sent": true })),
        Err(error) => NativeJsonOutcome::error(error),
    }
}

#[napi(js_name = "localAppTunnelNext")]
pub async fn local_app_tunnel_next(
    input: NativeLocalAppTunnelStreamInput,
) -> NativeLocalAppTunnelNextOutcome {
    if !admitted_tunnel_id(&input.tunnel_id) {
        return tunnel_next_error("invalid-payload", false, None, None);
    }
    let tunnel_id = input.tunnel_id;
    let entry = {
        let slot = local_app_tunnel_slot();
        slot.active
            .as_ref()
            .filter(|candidate| candidate.tunnel_id == tunnel_id)
            .cloned()
    };
    let Some(entry) = entry else {
        return tunnel_next_error("not-found", false, None, None);
    };
    let mut close_rx = entry.close_tx.subscribe();
    if *close_rx.borrow() {
        clear_tunnel_if_matching(tunnel_id.as_str());
        return tunnel_next_completed();
    }
    let Ok(mut receiver_slot) = entry.receiver.try_lock() else {
        return tunnel_next_error("runtime-service-untrusted", false, None, None);
    };
    let Some(receiver) = receiver_slot.as_mut() else {
        clear_tunnel_if_matching(tunnel_id.as_str());
        return tunnel_next_completed();
    };
    let next = tokio::select! {
        biased;
        changed = close_rx.changed() => { let _ = changed; None }
        item = receiver.recv() => item,
    };
    drop(receiver_slot);
    match next {
        Some(Ok(bytes)) => NativeLocalAppTunnelNextOutcome {
            status: "ok".to_string(),
            value: Some(napi::bindgen_prelude::Buffer::from(bytes)),
            completed: Some(false),
            reason_code: None,
            runtime_reason_code: None,
            retryable: None,
            reason_metadata: None,
            diagnostic: None,
        },
        Some(Err(error)) => {
            clear_tunnel_if_matching(tunnel_id.as_str());
            entry.sender.close();
            clear_session_on_transport_failure(&entry.session, &error).await;
            let mut outcome = tunnel_next_error(
                error.reason_code().as_str(),
                error.retryable(),
                (!error.reason_metadata().is_empty()).then(|| json!(error.reason_metadata())),
                crate::projection::project_execution_diagnostic(error.diagnostic()),
            );
            outcome.runtime_reason_code = error.runtime_reason_code().map(str::to_owned);
            outcome
        }
        None => {
            clear_tunnel_if_matching(tunnel_id.as_str());
            entry.sender.close();
            tunnel_next_completed()
        }
    }
}

#[napi(js_name = "localAppTunnelClose")]
pub async fn local_app_tunnel_close(input: NativeLocalAppTunnelStreamInput) -> NativeJsonOutcome {
    if !admitted_tunnel_id(&input.tunnel_id) {
        return NativeJsonOutcome::error(native_invalid_payload());
    }
    let entry = {
        let mut slot = local_app_tunnel_slot();
        if slot
            .active
            .as_ref()
            .is_some_and(|candidate| candidate.tunnel_id == input.tunnel_id)
        {
            slot.active.take()
        } else {
            None
        }
    };
    let closed = entry.is_some();
    if let Some(entry) = entry {
        close_local_app_tunnel_entry(entry).await;
    }
    NativeJsonOutcome::success(json!({ "closed": closed }))
}

#[cfg(test)]
mod tunnel_napi_contract_tests {
    use super::*;

    #[tokio::test]
    async fn tunnel_napi_validation_fails_closed_before_transport() {
        let bad_route = local_app_tunnel_open(NativeLocalAppTunnelOpenInput {
            routes: vec![NativeLocalAppTunnelRouteRule {
                path: "/api/*".into(),
                methods: Some(vec!["GET".into()]),
                websocket: Some(false),
            }],
        })
        .await;
        assert_eq!(bad_route.status, "error");
        assert_eq!(bad_route.reason_code.as_deref(), Some("invalid-payload"));

        let empty_methods = local_app_tunnel_open(NativeLocalAppTunnelOpenInput {
            routes: vec![NativeLocalAppTunnelRouteRule {
                path: "/api/workspaces".into(),
                methods: None,
                websocket: None,
            }],
        })
        .await;
        assert_eq!(empty_methods.status, "error");
        assert_eq!(
            empty_methods.reason_code.as_deref(),
            Some("invalid-payload")
        );

        let bad_close = local_app_tunnel_close(NativeLocalAppTunnelStreamInput {
            tunnel_id: " has space".into(),
        })
        .await;
        assert_eq!(bad_close.status, "error");
        assert_eq!(bad_close.reason_code.as_deref(), Some("invalid-payload"));

        let missing_close = local_app_tunnel_close(NativeLocalAppTunnelStreamInput {
            tunnel_id: "nonexistent-tunnel".into(),
        })
        .await;
        assert_eq!(missing_close.status, "ok");
        assert_eq!(missing_close.value, Some(json!({ "closed": false })));

        let bad_next = local_app_tunnel_next(NativeLocalAppTunnelStreamInput {
            tunnel_id: "".into(),
        })
        .await;
        assert_eq!(bad_next.status, "error");
        assert_eq!(bad_next.reason_code.as_deref(), Some("invalid-payload"));

        let missing_next = local_app_tunnel_next(NativeLocalAppTunnelStreamInput {
            tunnel_id: "nonexistent-tunnel".into(),
        })
        .await;
        assert_eq!(missing_next.status, "error");
        assert_eq!(missing_next.reason_code.as_deref(), Some("not-found"));
    }
}
