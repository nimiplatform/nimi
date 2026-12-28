use napi_derive::napi;
use nimi_shell_protected_local::{
    DesktopAccountSessionEvent, DesktopAccountSessionEventReceiver,
    DesktopAccountSessionEventsRequest, NimiDesktopControl, NimiHostError,
};
use serde_json::json;
use std::{
    collections::HashMap,
    sync::{
        atomic::{AtomicU64, Ordering},
        Arc, OnceLock, Weak,
    },
};
use tokio::sync::{watch, Mutex};

use super::{
    clear_desktop_control_on_host_failure, current_or_open_desktop_control,
    project_account_session_event, NativeDesktopAccountSessionEventsOpenInput,
    NativeDesktopAccountSessionEventsStreamInput, NativeJsonOutcome,
};

struct AccountEventStream {
    receiver: Mutex<Option<DesktopAccountSessionEventReceiver>>,
    close_tx: watch::Sender<bool>,
    control: Option<Weak<dyn NimiDesktopControl>>,
}

type SharedAccountEventStream = Arc<AccountEventStream>;
enum AccountEventStreamSlot {
    Opening(Option<Weak<dyn NimiDesktopControl>>),
    Open(SharedAccountEventStream),
}
type AccountEventStreamRegistry = HashMap<String, AccountEventStreamSlot>;
const MAX_ACCOUNT_EVENT_STREAMS: usize = 4;
static ACCOUNT_EVENT_STREAMS: OnceLock<Mutex<AccountEventStreamRegistry>> = OnceLock::new();
static ACCOUNT_EVENT_STREAM_COUNTER: AtomicU64 = AtomicU64::new(1);

fn account_event_streams() -> &'static Mutex<AccountEventStreamRegistry> {
    ACCOUNT_EVENT_STREAMS.get_or_init(|| Mutex::new(HashMap::new()))
}

fn reserve_stream_slot(
    registry: &mut AccountEventStreamRegistry,
    stream_id: String,
    control: Option<Weak<dyn NimiDesktopControl>>,
) -> bool {
    if registry.len() >= MAX_ACCOUNT_EVENT_STREAMS || registry.contains_key(stream_id.as_str()) {
        return false;
    }
    registry.insert(stream_id, AccountEventStreamSlot::Opening(control));
    true
}

fn slot_belongs_to_control(
    slot: &AccountEventStreamSlot,
    control: &Arc<dyn NimiDesktopControl>,
) -> bool {
    let candidate = match slot {
        AccountEventStreamSlot::Opening(control) => control.as_ref(),
        AccountEventStreamSlot::Open(stream) => stream.control.as_ref(),
    };
    candidate
        .and_then(Weak::upgrade)
        .is_some_and(|candidate| Arc::ptr_eq(&candidate, control))
}

fn opened_stream(slot: AccountEventStreamSlot) -> Option<SharedAccountEventStream> {
    match slot {
        AccountEventStreamSlot::Opening(_) => None,
        AccountEventStreamSlot::Open(stream) => Some(stream),
    }
}

async fn close_account_event_stream(stream: SharedAccountEventStream) {
    stream.close_tx.send_replace(true);
    // A pending `next` owns the receiver mutex while it awaits the mpsc item.
    // The close signal releases that guard; taking the receiver then closes the
    // sender and makes the tonic stream task drop its verified channel now.
    stream.receiver.lock().await.take();
}

async fn next_account_event(
    stream: &AccountEventStream,
) -> Result<Option<Result<DesktopAccountSessionEvent, NimiHostError>>, ()> {
    let mut close_rx = stream.close_tx.subscribe();
    if *close_rx.borrow() {
        return Ok(None);
    }
    let Ok(mut receiver_slot) = stream.receiver.try_lock() else {
        return Err(());
    };
    let Some(receiver) = receiver_slot.as_mut() else {
        return Ok(None);
    };
    let next = tokio::select! {
        biased;
        changed = close_rx.changed() => { let _ = changed; None }
        next = receiver.recv() => next,
    };
    // Error processing can wait for another transport retirement that already
    // owns this stream. Release its receiver before entering that owner gate.
    drop(receiver_slot);
    Ok(next)
}

#[cfg(any(
    test,
    not(any(
        feature = "macos-source-local-development",
        feature = "windows-source-local-development"
    ))
))]
pub(super) async fn close_all_account_event_streams() -> usize {
    let (registered, streams) = {
        let mut registry = account_event_streams().lock().await;
        let registered = registry.len();
        let streams = registry
            .drain()
            .filter_map(|(_, slot)| opened_stream(slot))
            .collect::<Vec<_>>();
        (registered, streams)
    };
    for stream in streams {
        close_account_event_stream(stream).await;
    }
    registered
}

pub(super) async fn close_account_event_streams_for_control(
    control: &Arc<dyn NimiDesktopControl>,
) -> usize {
    let (registered, streams) = {
        let mut registry = account_event_streams().lock().await;
        let mut registered = 0;
        let mut streams = Vec::new();
        registry.retain(|_, slot| {
            if !slot_belongs_to_control(slot, control) {
                return true;
            }
            registered += 1;
            if let AccountEventStreamSlot::Open(stream) = slot {
                streams.push(stream.clone());
            }
            false
        });
        (registered, streams)
    };
    for stream in streams {
        close_account_event_stream(stream).await;
    }
    registered
}

#[napi(js_name = "desktopAccountSessionEventsOpen")]
pub async fn desktop_account_session_events_open(
    input: NativeDesktopAccountSessionEventsOpenInput,
) -> NativeJsonOutcome {
    let after_sequence = match parse_decimal_sequence(input.after_sequence.as_str()) {
        Some(value) => value,
        None => return NativeJsonOutcome::host_reason("runtime-service-untrusted", false),
    };
    // Stale-control cleanup drains every old stream slot, so a fresh open must
    // be verified before this attempt reserves its own placeholder.
    let control = match current_or_open_desktop_control().await {
        Ok(control) => control,
        Err(error) => return NativeJsonOutcome::host_error(error),
    };
    let stream_id = format!(
        "account-session-{}",
        ACCOUNT_EVENT_STREAM_COUNTER.fetch_add(1, Ordering::Relaxed)
    );
    // Reserve the opening against the exact still-current control. The lock
    // order matches transport cleanup (control, then stream registry), so a
    // concurrent retirement either sees and removes this placeholder or wins
    // before it can be inserted.
    let current = super::DESKTOP_CONTROL.lock().await;
    if !current
        .as_ref()
        .is_some_and(|candidate| Arc::ptr_eq(candidate, &control))
    {
        return NativeJsonOutcome::host_reason("runtime-service-unavailable", true);
    }
    let mut registry = account_event_streams().lock().await;
    if !reserve_stream_slot(
        &mut registry,
        stream_id.clone(),
        Some(Arc::downgrade(&control)),
    ) {
        return NativeJsonOutcome::host_reason("runtime-service-untrusted", false);
    }
    drop(registry);
    drop(current);
    let receiver = match control
        .open_account_session_events(DesktopAccountSessionEventsRequest { after_sequence })
        .await
    {
        Ok(receiver) => receiver,
        Err(error) => {
            account_event_streams()
                .lock()
                .await
                .remove(stream_id.as_str());
            clear_desktop_control_on_host_failure(&control, &error).await;
            return NativeJsonOutcome::host_error(error);
        }
    };
    let mut registry = account_event_streams().lock().await;
    install_account_event_stream(&mut registry, &stream_id, receiver)
}

fn install_account_event_stream(
    registry: &mut AccountEventStreamRegistry,
    stream_id: &str,
    receiver: DesktopAccountSessionEventReceiver,
) -> NativeJsonOutcome {
    // Retirement can remove our reservation while the RPC returns its receiver.
    let Some(slot) = registry.get_mut(stream_id) else {
        return NativeJsonOutcome::host_error(super::desktop_control_unavailable());
    };
    let AccountEventStreamSlot::Opening(control) = slot else {
        return NativeJsonOutcome::host_reason("runtime-service-untrusted", false);
    };
    *slot = AccountEventStreamSlot::Open(Arc::new(AccountEventStream {
        receiver: Mutex::new(Some(receiver)),
        close_tx: watch::channel(false).0,
        control: control.clone(),
    }));
    NativeJsonOutcome::success(json!({ "streamId": stream_id }))
}

#[napi(js_name = "desktopAccountSessionEventsNext")]
pub async fn desktop_account_session_events_next(
    input: NativeDesktopAccountSessionEventsStreamInput,
) -> NativeJsonOutcome {
    let stream_id = input.stream_id.as_str();
    if !valid_stream_id(stream_id) {
        return NativeJsonOutcome::host_reason("runtime-service-untrusted", false);
    }
    let stream = account_event_streams()
        .lock()
        .await
        .get(stream_id)
        .and_then(|slot| match slot {
            AccountEventStreamSlot::Opening(_) => None,
            AccountEventStreamSlot::Open(stream) => Some(stream.clone()),
        });
    let Some(stream) = stream else {
        return NativeJsonOutcome::host_reason("not-found", false);
    };
    let Ok(next) = next_account_event(&stream).await else {
        return NativeJsonOutcome::host_reason("runtime-service-untrusted", false);
    };
    match next {
        Some(Ok(event)) => NativeJsonOutcome::success(json!({
            "completed": false,
            "event": project_account_session_event(event),
        })),
        Some(Err(error)) => {
            account_event_streams().lock().await.remove(stream_id);
            if let Some(control) = stream.control.as_ref().and_then(Weak::upgrade) {
                clear_desktop_control_on_host_failure(&control, &error).await;
            }
            NativeJsonOutcome::host_error(error)
        }
        None => {
            account_event_streams().lock().await.remove(stream_id);
            NativeJsonOutcome::success(json!({ "completed": true }))
        }
    }
}

#[napi(js_name = "desktopAccountSessionEventsClose")]
pub async fn desktop_account_session_events_close(
    input: NativeDesktopAccountSessionEventsStreamInput,
) -> NativeJsonOutcome {
    let stream_id = input.stream_id.as_str();
    if !valid_stream_id(stream_id) {
        return NativeJsonOutcome::host_reason("runtime-service-untrusted", false);
    }
    let stream = account_event_streams()
        .lock()
        .await
        .remove(stream_id)
        .and_then(opened_stream);
    let closed = stream.is_some();
    if let Some(stream) = stream {
        close_account_event_stream(stream).await;
    }
    NativeJsonOutcome::success(json!({ "closed": closed }))
}

fn parse_decimal_sequence(value: &str) -> Option<u64> {
    if value != value.trim()
        || value.is_empty()
        || value.len() > 20
        || (value.len() > 1 && value.starts_with('0'))
    {
        return None;
    }
    value.parse::<u64>().ok()
}

fn valid_stream_id(value: &str) -> bool {
    value == value.trim()
        && !value.is_empty()
        && value.len() <= 128
        && value
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-' || byte == b'_')
}

#[cfg(test)]
mod tests {
    use super::*;

    static ACCOUNT_EVENT_STREAM_TEST_LOCK: Mutex<()> = Mutex::const_new(());

    #[test]
    fn retirement_before_install_drops_the_account_receiver_without_a_trust_failure() {
        let mut registry = AccountEventStreamRegistry::new();
        let id = "account-session-retired";
        assert!(reserve_stream_slot(&mut registry, id.into(), None));
        let (sender, receiver) = tokio::sync::mpsc::channel(1);
        registry.remove(id);
        let outcome = install_account_event_stream(&mut registry, id, receiver);
        assert_eq!(outcome.reason_code.as_deref(), Some("runtime-service-unavailable"));
        assert_eq!(outcome.retryable, Some(true));
        assert!(sender.is_closed());
        assert!(registry.is_empty());
    }

    #[tokio::test]
    async fn an_error_next_does_not_hold_the_receiver_while_waiting_for_retirement() {
        let (sender, receiver) = tokio::sync::mpsc::channel(1);
        let (close_tx, _) = watch::channel(false);
        let stream = Arc::new(AccountEventStream {
            receiver: Mutex::new(Some(receiver)),
            close_tx,
            control: None,
        });
        sender
            .send(Err(NimiHostError::new(
                nimi_shell_protected_local::NimiHostErrorReasonCode::RuntimeServiceUnavailable,
                true,
            )))
            .await
            .expect("queue the transport error");
        let retirement_gate = Arc::new(Mutex::new(()));
        let retiring_owner = retirement_gate.lock().await;
        let error_received = Arc::new(tokio::sync::Notify::new());
        let pending_next_cleanup = tokio::spawn({
            let stream = Arc::clone(&stream);
            let gate = Arc::clone(&retirement_gate);
            let error_received = Arc::clone(&error_received);
            async move {
                assert!(matches!(
                    next_account_event(&stream).await,
                    Ok(Some(Err(_)))
                ));
                error_received.notify_one();
                let _next_retirement = gate.lock().await;
            }
        });
        error_received.notified().await;

        // The current owner may already have drained this stream from the
        // registry before Next tries to remove it and enter the owner gate.
        tokio::time::timeout(
            std::time::Duration::from_secs(1),
            close_account_event_stream(stream),
        )
        .await
        .expect(
            "the first retirement must close the receiver without waiting for Next's retirement",
        );
        assert!(sender.is_closed());
        drop(retiring_owner);
        pending_next_cleanup
            .await
            .expect("the next retirement may now finish");
    }

    #[tokio::test]
    async fn close_unblocks_a_pending_next_call() {
        let _test_guard = ACCOUNT_EVENT_STREAM_TEST_LOCK.lock().await;
        let stream_id = "account-session-close-test".to_string();
        let (_sender, receiver) = tokio::sync::mpsc::channel(1);
        let (close_tx, _) = watch::channel(false);
        account_event_streams().lock().await.insert(
            stream_id.clone(),
            AccountEventStreamSlot::Open(Arc::new(AccountEventStream {
                receiver: Mutex::new(Some(receiver)),
                close_tx,
                control: None,
            })),
        );

        let next_stream_id = stream_id.clone();
        let pending = tokio::spawn(async move {
            desktop_account_session_events_next(NativeDesktopAccountSessionEventsStreamInput {
                stream_id: next_stream_id,
            })
            .await
        });
        tokio::task::yield_now().await;

        let close =
            desktop_account_session_events_close(NativeDesktopAccountSessionEventsStreamInput {
                stream_id: stream_id.clone(),
            })
            .await;
        assert_eq!(close.status, "ok");
        assert_eq!(close.value, Some(json!({ "closed": true })));

        let next = tokio::time::timeout(std::time::Duration::from_secs(1), pending)
            .await
            .expect("pending next must be cancelled")
            .expect("pending next task");
        assert_eq!(next.status, "ok");
        assert_eq!(next.value, Some(json!({ "completed": true })));
        assert!(!account_event_streams()
            .lock()
            .await
            .contains_key(&stream_id));
    }

    #[tokio::test]
    async fn close_all_drops_receivers_and_reserved_slots() {
        let _test_guard = ACCOUNT_EVENT_STREAM_TEST_LOCK.lock().await;
        let stream_id = "account-session-close-all-test".to_string();
        let (sender, receiver) = tokio::sync::mpsc::channel(1);
        let (close_tx, _) = watch::channel(false);
        let mut registry = account_event_streams().lock().await;
        registry.clear();
        registry.insert(
            stream_id,
            AccountEventStreamSlot::Open(Arc::new(AccountEventStream {
                receiver: Mutex::new(Some(receiver)),
                close_tx,
                control: None,
            })),
        );
        registry.insert(
            "account-session-reserved".to_string(),
            AccountEventStreamSlot::Opening(None),
        );
        drop(registry);

        assert_eq!(close_all_account_event_streams().await, 2);
        assert!(account_event_streams().lock().await.is_empty());
        assert!(sender.is_closed());
    }

    #[test]
    fn stream_registry_reserves_exact_bounded_capacity() {
        let mut registry = AccountEventStreamRegistry::new();
        for index in 0..MAX_ACCOUNT_EVENT_STREAMS {
            assert!(reserve_stream_slot(
                &mut registry,
                format!("account-session-{index}"),
                None,
            ));
        }
        assert!(!reserve_stream_slot(
            &mut registry,
            "account-session-overflow".to_string(),
            None,
        ));
    }

    #[test]
    fn stream_ids_are_exact_and_never_trimmed() {
        assert!(valid_stream_id("account-session-1"));
        assert!(!valid_stream_id(" account-session-1"));
        assert!(!valid_stream_id("account-session-1 "));
    }
}
