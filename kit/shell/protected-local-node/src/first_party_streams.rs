use napi::bindgen_prelude::Buffer;
use napi_derive::napi;
use nimi_shell_protected_local::{
    DesktopAccountProductStreamMethod, DesktopAccountProductStreamRequest,
    DesktopFirstPartyProductStreamReceiver, DesktopMachineProductStreamMethod,
    DesktopMachineProductStreamRequest, NimiDesktopControl,
};
use serde_json::json;
use std::{
    collections::HashMap,
    sync::{
        atomic::{AtomicU64, Ordering},
        Arc, OnceLock, Weak,
    },
};
use tokio::sync::{oneshot, watch, Mutex};

use super::{
    clear_desktop_control_on_transport_reason, current_or_open_desktop_control,
    NativeStreamNextOutcome, NativeFirstPartyProductInput,
    NativeFirstPartyProductStreamInput, NativeJsonOutcome,
};

struct FirstPartyProductStream {
    receiver: Mutex<Option<DesktopFirstPartyProductStreamReceiver>>,
    close_tx: watch::Sender<bool>,
    control: Weak<dyn NimiDesktopControl>,
}

type SharedStream = Arc<FirstPartyProductStream>;
enum StreamSlot {
    // Removing this slot drops the sender and cancels the pending header read.
    Opening(Weak<dyn NimiDesktopControl>, bool, oneshot::Sender<()>),
    Open(SharedStream, bool),
}
type Registry = HashMap<String, StreamSlot>;
const MAX_FIRST_PARTY_PRODUCT_STREAMS: usize = 32;
const MAX_AGENT_SESSION_FIRST_PARTY_STREAMS: usize = 16;
static STREAMS: OnceLock<std::sync::Mutex<Registry>> = OnceLock::new();
static COUNTER: AtomicU64 = AtomicU64::new(1);

fn streams() -> std::sync::MutexGuard<'static, Registry> {
    STREAMS
        .get_or_init(Default::default)
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
}

fn slot_belongs_to_control(slot: &StreamSlot, control: &Arc<dyn NimiDesktopControl>) -> bool {
    let candidate = match slot {
        StreamSlot::Opening(control, ..) => control,
        StreamSlot::Open(stream, _) => &stream.control,
    };
    candidate
        .upgrade()
        .is_some_and(|candidate| Arc::ptr_eq(&candidate, control))
}

fn slot_is_agent_session(slot: &StreamSlot) -> bool {
    match slot {
        StreamSlot::Opening(_, is_agent_session, _) | StreamSlot::Open(_, is_agent_session) => {
            *is_agent_session
        }
    }
}

fn opened_stream(slot: StreamSlot) -> Option<SharedStream> {
    match slot {
        StreamSlot::Opening(_, _, cancel) => {
            let _ = cancel.send(());
            None
        }
        StreamSlot::Open(stream, _) => Some(stream),
    }
}

async fn close_stream(stream: SharedStream) {
    stream.close_tx.send_replace(true);
    stream.receiver.lock().await.take();
}

pub(super) async fn next_stream_item<T>(
    receiver: &Mutex<Option<tokio::sync::mpsc::Receiver<T>>>,
    close_tx: &watch::Sender<bool>,
) -> Result<Option<T>, ()> {
    let mut close_rx = close_tx.subscribe();
    // Close can win after Next clones the stream but before it subscribes.
    // A new watch receiver considers the current value already seen.
    if *close_rx.borrow() {
        return Ok(None);
    }
    let Ok(mut receiver_slot) = receiver.try_lock() else {
        return Err(());
    };
    let Some(receiver) = receiver_slot.as_mut() else {
        return Ok(None);
    };
    Ok(tokio::select! {
        biased;
        changed = close_rx.changed() => { let _ = changed; None }
        next = receiver.recv() => next,
    })
}

#[cfg(not(any(
    feature = "macos-source-local-development",
    feature = "windows-source-local-development"
)))]
pub(super) async fn close_all_first_party_product_streams() -> usize {
    let (count, active) = {
        let mut registry = streams();
        let count = registry.len();
        let active = registry
            .drain()
            .filter_map(|(_, slot)| opened_stream(slot))
            .collect::<Vec<_>>();
        (count, active)
    };
    for stream in active {
        close_stream(stream).await;
    }
    count
}

pub(super) async fn close_first_party_product_streams_for_control(
    control: &Arc<dyn NimiDesktopControl>,
) -> usize {
    let (count, active) = {
        let mut registry = streams();
        let mut count = 0;
        let mut active = Vec::new();
        registry.retain(|_, slot| {
            if !slot_belongs_to_control(slot, control) {
                return true;
            }
            count += 1;
            if let StreamSlot::Open(stream, _) = slot {
                active.push(stream.clone());
            }
            false
        });
        (count, active)
    };
    for stream in active {
        close_stream(stream).await;
    }
    count
}

#[napi(js_name = "desktopMachineProductStreamOpen")]
pub async fn desktop_machine_product_stream_open(
    input: NativeFirstPartyProductInput,
) -> NativeJsonOutcome {
    let Some(method) = DesktopMachineProductStreamMethod::from_method_id(input.method_id.trim())
    else {
        return NativeJsonOutcome::host_reason("runtime-service-untrusted", false);
    };
    open_stream(input, |control, request_bytes, timeout| async move {
        control
            .open_machine_product_stream(DesktopMachineProductStreamRequest {
                method,
                request_bytes,
                timeout,
            })
            .await
    })
    .await
}

#[napi(js_name = "desktopAccountProductStreamOpen")]
pub async fn desktop_account_product_stream_open(
    input: NativeFirstPartyProductInput,
) -> NativeJsonOutcome {
    let Some(method) = DesktopAccountProductStreamMethod::from_method_id(input.method_id.trim())
    else {
        return NativeJsonOutcome::host_reason("runtime-service-untrusted", false);
    };
    open_stream(input, |control, request_bytes, timeout| async move {
        control
            .open_account_product_stream(DesktopAccountProductStreamRequest {
                method,
                request_bytes,
                timeout,
            })
            .await
    })
    .await
}

async fn open_stream<F, Fut>(input: NativeFirstPartyProductInput, open: F) -> NativeJsonOutcome
where
    F: FnOnce(Arc<dyn NimiDesktopControl>, Vec<u8>, Option<std::time::Duration>) -> Fut,
    Fut: std::future::Future<
        Output = Result<
            DesktopFirstPartyProductStreamReceiver,
            nimi_shell_protected_local::DesktopFirstPartyProductError,
        >,
    >,
{
    let method_id = input.method_id.trim();
    let timeout = input
        .timeout_ms
        .map(u64::from)
        .map(std::time::Duration::from_millis);
    let long_lived_agent_session = matches!(
        method_id,
        "/nimi.runtime.v1.AgentSessionService/WatchSessionOverview"
            | "/nimi.runtime.v1.AgentSessionService/SubscribeBodyOutbox"
            | "/nimi.runtime.v1.AgentSessionService/SubscribeBrainSessionEvents"
    );
    let body_step_stream =
        method_id == "/nimi.runtime.v1.AgentSessionService/StreamLocalAgentBodyStep";
    let timeout_invalid = if long_lived_agent_session {
        timeout.is_some_and(|value| value.is_zero())
    } else if body_step_stream {
        timeout.is_some_and(|value| value.is_zero() || value > std::time::Duration::from_secs(600))
    } else {
        timeout.is_some_and(|value| value.is_zero() || value > std::time::Duration::from_secs(300))
    };
    if timeout_invalid {
        return NativeJsonOutcome::host_reason("runtime-service-untrusted", false);
    }
    // Stale-control cleanup drains every old stream slot, so a fresh open must
    // be verified before this attempt reserves its own placeholder.
    let control = match current_or_open_desktop_control().await {
        Ok(control) => control,
        Err(error) => return NativeJsonOutcome::host_error(error),
    };
    let stream_id = format!(
        "first-party-product-{}",
        COUNTER.fetch_add(1, Ordering::Relaxed)
    );
    let is_agent_session = method_id.starts_with("/nimi.runtime.v1.AgentSessionService/");
    let (cancel, mut canceled) = oneshot::channel();
    {
        let current = super::DESKTOP_CONTROL.lock().await;
        if !current
            .as_ref()
            .is_some_and(|candidate| Arc::ptr_eq(candidate, &control))
        {
            return NativeJsonOutcome::host_reason("runtime-service-unavailable", true);
        }
        let mut registry = streams();
        let class_count = registry
            .values()
            .filter(|slot| slot_is_agent_session(slot) == is_agent_session)
            .count();
        let class_limit = if is_agent_session {
            MAX_AGENT_SESSION_FIRST_PARTY_STREAMS
        } else {
            MAX_FIRST_PARTY_PRODUCT_STREAMS
        };
        if class_count >= class_limit {
            return NativeJsonOutcome::host_reason("resource-exhausted", false);
        }
        registry.insert(
            stream_id.clone(),
            StreamSlot::Opening(Arc::downgrade(&control), is_agent_session, cancel),
        );
    }
    struct FirstPartySlotGuard {
        stream_id: Option<String>,
    }
    impl FirstPartySlotGuard {
        fn disarm(&mut self) {
            self.stream_id = None;
        }
    }
    impl Drop for FirstPartySlotGuard {
        fn drop(&mut self) {
            let Some(stream_id) = self.stream_id.take() else {
                return;
            };
            let mut registry = streams();
            if matches!(
                registry.get(stream_id.as_str()),
                Some(StreamSlot::Opening(..))
            ) {
                registry.remove(stream_id.as_str());
            }
        }
    }
    let mut slot_guard = FirstPartySlotGuard {
        stream_id: Some(stream_id.clone()),
    };
    let opening = open(control.clone(), input.request_bytes.to_vec(), timeout);
    let Ok(opened) = crate::await_stream_open(opening, is_agent_session, &mut canceled).await else {
        return NativeJsonOutcome::host_reason("runtime-service-unavailable", true);
    };
    let receiver = match opened {
        Ok(receiver) => receiver,
        Err(error) => {
            clear_desktop_control_on_transport_reason(
                &control,
                error.reason_code(),
                error.reason_metadata(),
            )
            .await;
            return NativeJsonOutcome::host_reason_with_metadata(
                error.reason_code(),
                error.retryable(),
                error.reason_metadata(),
                error.diagnostic(),
            );
        }
    };
    let mut registry = streams();
    slot_guard.disarm();
    install_stream(&mut registry, &stream_id, receiver)
}

fn install_stream(
    registry: &mut Registry,
    stream_id: &str,
    receiver: DesktopFirstPartyProductStreamReceiver,
) -> NativeJsonOutcome {
    // Match the pending-open retirement result even if headers won the select.
    let Some(slot) = registry.get_mut(stream_id) else {
        return NativeJsonOutcome::host_error(super::desktop_control_unavailable());
    };
    let StreamSlot::Opening(control, is_agent_session, _) = slot else {
        return NativeJsonOutcome::host_reason("runtime-service-untrusted", false);
    };
    let stream = Arc::new(FirstPartyProductStream {
        receiver: Mutex::new(Some(receiver)),
        close_tx: watch::channel(false).0,
        control: control.clone(),
    });
    *slot = StreamSlot::Open(stream, *is_agent_session);
    NativeJsonOutcome::success(json!({ "streamId": stream_id }))
}

#[napi(js_name = "desktopFirstPartyProductStreamNext")]
pub async fn desktop_first_party_product_stream_next(
    input: NativeFirstPartyProductStreamInput,
) -> NativeStreamNextOutcome {
    let stream_id = input.stream_id;
    let stream = streams()
        .get(stream_id.as_str())
        .and_then(|slot| match slot {
            StreamSlot::Opening(..) => None,
            StreamSlot::Open(stream, _) => Some(stream.clone()),
        });
    let Some(stream) = stream else {
        return next_error("not-found", false);
    };
    let Ok(next) = next_stream_item(&stream.receiver, &stream.close_tx).await else {
        return next_error("runtime-service-untrusted", false);
    };
    match next {
        Some(Ok(bytes)) => NativeStreamNextOutcome {
            status: "ok".to_string(),
            value: Some(Buffer::from(bytes)),
            completed: Some(false),
            reason_code: None,
            runtime_reason_code: None,
            retryable: None,
            reason_metadata: None,
            diagnostic: None,
        },
        Some(Err(error)) => {
            streams().remove(stream_id.as_str());
            if let Some(control) = stream.control.upgrade() {
                clear_desktop_control_on_transport_reason(
                    &control,
                    error.reason_code(),
                    error.reason_metadata(),
                )
                .await;
            }
            next_error_with_details(
                error.reason_code(),
                error.retryable(),
                error.reason_metadata(),
                error.diagnostic(),
            )
        }
        None => {
            streams().remove(stream_id.as_str());
            next_completed()
        }
    }
}

#[napi(js_name = "desktopFirstPartyProductStreamClose")]
pub async fn desktop_first_party_product_stream_close(
    input: NativeFirstPartyProductStreamInput,
) -> NativeJsonOutcome {
    let stream = streams()
        .remove(input.stream_id.as_str())
        .and_then(opened_stream);
    let closed = stream.is_some();
    if let Some(stream) = stream {
        close_stream(stream).await;
    }
    NativeJsonOutcome::success(json!({ "closed": closed }))
}

fn next_completed() -> NativeStreamNextOutcome {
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

fn next_error(
    reason_code: impl Into<String>,
    retryable: bool,
) -> NativeStreamNextOutcome {
    next_error_with_details(reason_code, retryable, &Default::default(), None)
}

fn next_error_with_details(
    reason_code: impl Into<String>,
    retryable: bool,
    reason_metadata: &std::collections::BTreeMap<String, String>,
    diagnostic: Option<&nimi_shell_protected_local::ExecutionDiagnostic>,
) -> NativeStreamNextOutcome {
    NativeStreamNextOutcome {
        status: "error".to_string(),
        value: None,
        completed: None,
        reason_code: Some(reason_code.into()),
        runtime_reason_code: None,
        retryable: Some(retryable),
        reason_metadata: (!reason_metadata.is_empty()).then(|| json!(reason_metadata)),
        diagnostic: crate::projection::project_execution_diagnostic(diagnostic),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{future::Future, task::Poll, time::Duration};

    #[tokio::test]
    async fn retirement_after_headers_discards_the_product_receiver_as_unavailable() {
        let (cancel, mut canceled) = oneshot::channel();
        let (sender, receiver) = tokio::sync::mpsc::channel(1);
        let Ok(receiver) = crate::await_stream_open(async { receiver }, true, &mut canceled).await else {
            panic!("headers arrive before retirement");
        };
        drop(cancel);
        let mut registry = Registry::new();
        let outcome = install_stream(&mut registry, "first-party-product-1", receiver);
        assert_eq!(outcome.reason_code.as_deref(), Some("runtime-service-unavailable"));
        assert_eq!(outcome.retryable, Some(true));
        assert!(sender.is_closed());
        assert!(registry.is_empty());
    }

    #[tokio::test]
    async fn dropping_the_control_slot_interrupts_both_classes_of_pending_opens() {
        for agent_session in [false, true] {
            let (cancel, mut canceled) = oneshot::channel();
            let (request, mut released) = oneshot::channel::<()>();
            let pending = async move {
                let _request = request;
                std::future::pending::<()>().await;
            };
            let open = crate::await_stream_open(pending, agent_session, &mut canceled);
            let (result, ()) = tokio::time::timeout(Duration::from_secs(1), async {
                tokio::join!(biased; open, async { drop(cancel) })
            }).await.expect("control retirement must interrupt a pending open");
            assert!(matches!(result, Err(crate::StreamOpenError::Retired)));
            assert_eq!(released.try_recv(), Err(oneshot::error::TryRecvError::Closed));
        }
    }

    #[tokio::test]
    async fn close_before_next_subscribes_does_not_wait_for_another_signal() {
        let (sender, receiver) = tokio::sync::mpsc::channel::<()>(1);
        let receiver = Mutex::new(Some(receiver));
        let (close_tx, _) = watch::channel(false);
        close_tx.send_replace(true);

        let next = tokio::time::timeout(
            Duration::from_secs(1),
            next_stream_item(&receiver, &close_tx),
        )
        .await
        .expect("a close before subscription must complete Next")
        .expect("only one Next owns this receiver");
        assert!(next.is_none());
        receiver.lock().await.take();
        assert!(sender.is_closed());
    }

    #[tokio::test]
    async fn close_releases_a_pending_next_and_its_receiver_lock() {
        let (sender, receiver) = tokio::sync::mpsc::channel::<()>(1);
        let receiver = Mutex::new(Some(receiver));
        let (close_tx, _) = watch::channel(false);
        let mut next = Box::pin(next_stream_item(&receiver, &close_tx));
        std::future::poll_fn(|context| {
            assert!(next.as_mut().poll(context).is_pending());
            Poll::Ready(())
        })
        .await;

        close_tx.send_replace(true);
        let (next, _) = tokio::time::timeout(Duration::from_secs(1), async {
            tokio::join!(next, async { receiver.lock().await.take() })
        })
        .await
        .expect("Close must finish after waking the pending Next");
        assert!(next.expect("only one Next owns this receiver").is_none());
        assert!(sender.is_closed());
    }
}
