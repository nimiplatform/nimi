use napi_derive::napi;
use nimi_shell_protected_local::{
    DesktopAccountProductClientStreamRequest, DesktopAccountProductStreamMethod,
};

use super::{
    clear_desktop_control_on_transport_reason, current_or_open_desktop_control, NativeBytesOutcome,
    NativeFirstPartyProductClientStreamInput,
};

const PRESENTATION_COMMIT: &str =
    "/nimi.runtime.v1.RuntimeAgentService/CommitLocalAppAgentPresentation";

#[napi(js_name = "desktopAccountProductClientStream")]
pub async fn desktop_account_product_client_stream(
    input: NativeFirstPartyProductClientStreamInput,
) -> NativeBytesOutcome {
    let Some(method) = DesktopAccountProductStreamMethod::from_method_id(input.method_id.trim())
    else {
        return NativeBytesOutcome::error("runtime-service-untrusted", false);
    };
    if !method.is_client_stream() {
        return NativeBytesOutcome::error("runtime-service-untrusted", false);
    }
    let Some((frames, timeout)) = validated_input(input) else {
        return NativeBytesOutcome::error("runtime-service-untrusted", false);
    };
    let control = match current_or_open_desktop_control().await {
        Ok(control) => control,
        Err(error) => return NativeBytesOutcome::host_error(error),
    };
    match control
        .invoke_account_product_client_stream(DesktopAccountProductClientStreamRequest {
            method,
            request_frames: frames,
            timeout,
        })
        .await
    {
        Ok(response) => NativeBytesOutcome::success(response.response_bytes),
        Err(error) => {
            clear_desktop_control_on_transport_reason(
                &control,
                error.reason_code(),
                error.reason_metadata(),
            )
            .await;
            NativeBytesOutcome::error_with_details(
                error.reason_code(),
                error.retryable(),
                error.reason_metadata(),
                error.diagnostic(),
            )
        }
    }
}

fn validated_input(
    input: NativeFirstPartyProductClientStreamInput,
) -> Option<(
    tokio::sync::mpsc::Receiver<Vec<u8>>,
    Option<std::time::Duration>,
)> {
    let timeout = input
        .timeout_ms
        .map(u64::from)
        .map(std::time::Duration::from_millis);
    let presentation = input.method_id.trim() == PRESENTATION_COMMIT;
    let (min_frames, max_frames, max_mib) = if presentation {
        (1, 96, 82)
    } else {
        (2, 65, 65)
    };
    if timeout.is_some_and(|value| value.is_zero() || value > std::time::Duration::from_secs(300))
        || input.request_frames.len() < min_frames
        || input.request_frames.len() > max_frames
    {
        return None;
    }
    let total: usize = input.request_frames.iter().map(|frame| frame.len()).sum();
    if total > max_mib * 1024 * 1024
        || input
            .request_frames
            .iter()
            .any(|frame| frame.is_empty() || frame.len() > 1024 * 1024 + 1024)
    {
        return None;
    }
    let (sender, frames) = tokio::sync::mpsc::channel(input.request_frames.len());
    for frame in input.request_frames {
        sender.try_send(frame.to_vec()).ok()?;
    }
    Some((frames, timeout))
}

use napi::bindgen_prelude::Buffer;
use std::sync::{Arc, Mutex};
use tokio::sync::{mpsc, oneshot};
use tokio::task::{Id, JoinHandle};

// Registration and retirement both hold DESKTOP_CONTROL, so the registry
// belongs to exactly one verified connection, including commits in progress.
static DESKTOP_WRITERS: Mutex<Vec<(Id, oneshot::Sender<()>)>> = Mutex::new(Vec::new());

fn start_desktop_writer(
    operation: impl std::future::Future<Output = NativeBytesOutcome> + Send + 'static,
) -> napi::Result<JoinHandle<NativeBytesOutcome>> {
    let mut writers = DESKTOP_WRITERS.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
    writers.retain(|(_, retire)| !retire.is_closed());
    if writers.len() >= super::MAX_ASSET_STREAMS {
        return Err(napi::Error::from_reason("resource-exhausted"));
    }
    let (retire, retired) = oneshot::channel();
    let task = tokio::spawn(async move {
        tokio::select! {
            biased;
            // A peer lost its transport, possibly after the write took effect.
            // Only an explicit signal retires it. The triggering writer keeps
            // its original result when its sender is dropped.
            Ok(()) = retired => NativeBytesOutcome::error("runtime-service-unavailable", false),
            outcome = operation => outcome,
        }
    });
    writers.push((task.id(), retire));
    Ok(task)
}

pub(super) fn abort_desktop_writers(caller: Option<Id>) {
    let mut writers = DESKTOP_WRITERS.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
    for (id, retire) in writers.drain(..) {
        // The triggering write still owes its original typed error to commit.
        if Some(id) != caller {
            let _ = retire.send(());
        }
    }
}

#[napi]
pub struct DesktopAssetWriter {
    sender: Mutex<Option<mpsc::Sender<Vec<u8>>>>,
    task: Mutex<Option<JoinHandle<NativeBytesOutcome>>>,
    cancel: tokio::task::AbortHandle,
}

impl Drop for DesktopAssetWriter {
    fn drop(&mut self) {
        self.cancel.abort();
    }
}

#[napi]
impl DesktopAssetWriter {
    #[napi]
    pub async fn push(&self, frame: Buffer) -> napi::Result<()> {
        if frame.is_empty() || frame.len() > 1024 * 1024 + 1024 {
            return Err(napi::Error::from_reason("invalid-payload"));
        }
        let sender = self
            .sender
            .lock()
            .unwrap()
            .clone()
            .ok_or_else(|| napi::Error::from_reason("stream-closed"))?;
        sender
            .send(frame.to_vec())
            .await
            .map_err(|_| napi::Error::from_reason("stream-closed"))
    }

    #[napi]
    pub async fn commit(&self) -> NativeBytesOutcome {
        self.sender.lock().unwrap().take();
        let task = self.task.lock().unwrap().take();
        match task {
            Some(task) => task
                .await
                .unwrap_or_else(|_| NativeBytesOutcome::error("canceled", false)),
            None => NativeBytesOutcome::error("stream-closed", false),
        }
    }

    #[napi]
    pub async fn abort(&self) {
        self.cancel.abort();
        self.sender.lock().unwrap().take();
        let task = self.task.lock().unwrap().take();
        if let Some(task) = task {
            let _ = task.await;
        }
    }
}

#[napi(js_name = "desktopAssetWriteOpen")]
pub async fn desktop_asset_write_open(
    app_id: String,
    metadata: Buffer,
    artifact: Option<bool>,
) -> napi::Result<DesktopAssetWriter> {
    if metadata.is_empty() || metadata.len() > 16 * 1024 {
        return Err(napi::Error::from_reason("invalid-payload"));
    }
    if app_id != "nimi.desktop" {
        return Err(napi::Error::from_reason("runtime-service-untrusted"));
    }
    let control = current_or_open_desktop_control()
        .await
        .map_err(|err| napi::Error::from_reason(err.reason_code().as_str()))?;
    let (sender, receiver) = mpsc::channel(1);
    sender
        .try_send(metadata.to_vec())
        .map_err(|_| napi::Error::from_reason("stream-closed"))?;
    let current = super::DESKTOP_CONTROL.lock().await;
    if !current.as_ref().is_some_and(|owner| Arc::ptr_eq(owner, &control)) {
        return Err(napi::Error::from_reason("runtime-service-unavailable"));
    }
    let task = start_desktop_writer(async move {
        let method = if artifact == Some(true) {
            DesktopAccountProductStreamMethod::UploadLocalAppArtifactStream
        } else {
            DesktopAccountProductStreamMethod::WriteLocalAppAsset
        };
        match control
            .invoke_account_product_client_stream(DesktopAccountProductClientStreamRequest {
                method,
                request_frames: receiver,
                timeout: None,
            })
            .await
        {
            Ok(response) => NativeBytesOutcome::success(response.response_bytes),
            Err(err) => {
                clear_desktop_control_on_transport_reason(
                    &control,
                    err.reason_code(),
                    err.reason_metadata(),
                )
                .await;
                NativeBytesOutcome::error_with_details(
                    err.reason_code(),
                    err.retryable(),
                    err.reason_metadata(),
                    err.diagnostic(),
                )
            }
        }
    })?;
    Ok(DesktopAssetWriter {
        sender: Mutex::new(Some(sender)),
        cancel: task.abort_handle(),
        task: Mutex::new(Some(task)),
    })
}

#[cfg(test)]
mod asset_writer_tests {
    use super::*;

    #[tokio::test]
    async fn writer_limit_and_retirement_cover_commits_without_losing_the_triggering_error() {
        let mut writers = Vec::new();
        for _ in 1..crate::MAX_ASSET_STREAMS {
            writers.push(start_desktop_writer(std::future::pending()).unwrap());
        }
        let trigger = start_desktop_writer(async {
            abort_desktop_writers(Some(tokio::task::id()));
            tokio::task::yield_now().await;
            NativeBytesOutcome::error("process-replaced", true)
        }).unwrap();
        assert!(matches!(start_desktop_writer(std::future::pending()), Err(err) if err.reason == "resource-exhausted"));
        let result = trigger.await.unwrap();
        assert_eq!(result.reason_code.as_deref(), Some("process-replaced"));
        assert_eq!(result.retryable, Some(true));
        for task in writers {
            let writer = DesktopAssetWriter {
                sender: Mutex::new(None),
                cancel: task.abort_handle(),
                task: Mutex::new(Some(task)),
            };
            let result = writer.commit().await;
            assert_eq!(result.reason_code.as_deref(), Some("runtime-service-unavailable"));
            assert_eq!(result.retryable, Some(false));
        }
        let fresh = start_desktop_writer(async { NativeBytesOutcome::success(vec![1]) }).unwrap();
        assert_eq!(fresh.await.unwrap().status, "ok");

        let task = start_desktop_writer(std::future::pending()).unwrap();
        let writer = DesktopAssetWriter {
            sender: Mutex::new(None),
            cancel: task.abort_handle(),
            task: Mutex::new(Some(task)),
        };
        let (result, ()) = tokio::join!(biased; writer.commit(), writer.abort());
        assert_eq!(result.reason_code.as_deref(), Some("canceled"));
        assert_eq!(result.retryable, Some(false));
    }

    #[tokio::test]
    async fn closed_push_leaves_the_runtime_rejection_available_to_the_host() {
        let (sender, mut receiver) = mpsc::channel(1);
        let closed = sender.clone();
        let task = tokio::spawn(async move {
            assert_eq!(receiver.recv().await, Some(vec![1]));
            NativeBytesOutcome::error("resource-exhausted", false)
        });
        let writer = DesktopAssetWriter {
            sender: Mutex::new(Some(sender)),
            cancel: task.abort_handle(),
            task: Mutex::new(Some(task)),
        };
        writer.push(vec![1].into()).await.unwrap();
        closed.closed().await;
        assert_eq!(
            writer.push(vec![2].into()).await.unwrap_err().reason,
            "stream-closed"
        );
        assert_eq!(
            writer.commit().await.reason_code.as_deref(),
            Some("resource-exhausted")
        );
    }
}
