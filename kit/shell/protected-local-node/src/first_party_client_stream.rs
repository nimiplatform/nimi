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
) -> Option<(Vec<Vec<u8>>, Option<std::time::Duration>)> {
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
    let frames = input
        .request_frames
        .into_iter()
        .map(|frame| frame.to_vec())
        .collect::<Vec<_>>();
    Some((frames, timeout))
}
