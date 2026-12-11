use napi_derive::napi;
use nimi_shell_protected_local::{
    BundledAppRuntimeClientStreamRequest, DesktopAccountProductClientStreamRequest,
    DesktopAccountProductStreamMethod,
};

use super::{
    clear_desktop_control_on_transport_reason, current_or_open_desktop_control,
    NativeBundledAppClientStreamInput, NativeBytesOutcome,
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

#[napi(js_name = "desktopBundledAppClientStream")]
pub async fn desktop_bundled_app_client_stream(
    input: NativeBundledAppClientStreamInput,
) -> NativeBytesOutcome {
    let Some(app) = nimi_shell_protected_local::BundledApp::from_app_id(&input.app_id) else {
        return NativeBytesOutcome::error("runtime-service-untrusted", false);
    };
    let method_id = input.method_id.trim().to_owned();
    if !DesktopAccountProductStreamMethod::from_method_id(&method_id)
        .is_some_and(|method| method.is_client_stream())
    {
        return NativeBytesOutcome::error("runtime-service-untrusted", false);
    }
    let Some((frames, timeout)) = validated_input(NativeFirstPartyProductClientStreamInput {
        method_id: input.method_id,
        request_frames: input.request_frames,
        timeout_ms: input.timeout_ms,
    }) else {
        return NativeBytesOutcome::error("runtime-service-untrusted", false);
    };
    let control = match current_or_open_desktop_control().await {
        Ok(control) => control,
        Err(error) => return NativeBytesOutcome::host_error(error),
    };
    match control
        .invoke_bundled_app_client_stream(BundledAppRuntimeClientStreamRequest {
            app,
            method_id,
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
use std::sync::Mutex;
use tokio::sync::mpsc;
use tokio::task::JoinHandle;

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
    let app = match app_id.as_str() {
        "nimi.desktop" => None,
        id => Some(
            nimi_shell_protected_local::BundledApp::from_app_id(id)
                .ok_or_else(|| napi::Error::from_reason("runtime-service-untrusted"))?,
        ),
    };
    let control = current_or_open_desktop_control()
        .await
        .map_err(|err| napi::Error::from_reason(err.reason_code().as_str()))?;
    let (sender, receiver) = mpsc::channel(1);
    sender
        .try_send(metadata.to_vec())
        .map_err(|_| napi::Error::from_reason("stream-closed"))?;
    let task = tokio::spawn(async move {
        let method = if artifact == Some(true) {
            DesktopAccountProductStreamMethod::UploadLocalAppArtifactStream
        } else {
            DesktopAccountProductStreamMethod::WriteLocalAppAsset
        };
        if let Some(app) = app {
            match control
                .invoke_bundled_app_client_stream(BundledAppRuntimeClientStreamRequest {
                    app,
                    method_id: method.method_id().to_string(),
                    request_frames: receiver,
                    timeout: None,
                })
                .await
            {
                Ok(response) => NativeBytesOutcome::success(response.response_bytes),
                Err(err) => {
                    clear_desktop_control_on_transport_reason(
                        &control, err.reason_code(), err.reason_metadata(),
                    ).await;
                    NativeBytesOutcome::error_with_details(err.reason_code(), err.retryable(), err.reason_metadata(), err.diagnostic())
                }
            }
        } else {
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
                        &control, err.reason_code(), err.reason_metadata(),
                    ).await;
                    NativeBytesOutcome::error_with_details(err.reason_code(), err.retryable(), err.reason_metadata(), err.diagnostic())
                }
            }
        }
    });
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
        assert_eq!(writer.push(vec![2].into()).await.unwrap_err().reason, "stream-closed");
        assert_eq!(writer.commit().await.reason_code.as_deref(), Some("resource-exhausted"));
    }
}
