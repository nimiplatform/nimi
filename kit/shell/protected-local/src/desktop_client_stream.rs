use std::time::Duration;

use prost::bytes::{Buf, BufMut};
use tonic::codec::{Codec, DecodeBuf, Decoder, EncodeBuf, Encoder};
use tonic::{transport::Channel, Status};

use crate::desktop_unary::DesktopFirstPartyProfile;
use crate::{BundledAppRuntimeError, DesktopFirstPartyProductError};

#[derive(Debug, Default, Clone, Copy)]
struct RawBytesCodec;
#[derive(Debug, Default, Clone, Copy)]
struct RawBytesEncoder;
#[derive(Debug, Default, Clone, Copy)]
struct RawBytesDecoder;

impl Codec for RawBytesCodec {
    type Encode = Vec<u8>;
    type Decode = Vec<u8>;
    type Encoder = RawBytesEncoder;
    type Decoder = RawBytesDecoder;

    fn encoder(&mut self) -> Self::Encoder {
        RawBytesEncoder
    }

    fn decoder(&mut self) -> Self::Decoder {
        RawBytesDecoder
    }
}

impl Encoder for RawBytesEncoder {
    type Item = Vec<u8>;
    type Error = Status;

    fn encode(
        &mut self,
        item: Self::Item,
        destination: &mut EncodeBuf<'_>,
    ) -> Result<(), Self::Error> {
        destination.put_slice(item.as_slice());
        Ok(())
    }
}

impl Decoder for RawBytesDecoder {
    type Item = Vec<u8>;
    type Error = Status;

    fn decode(&mut self, source: &mut DecodeBuf<'_>) -> Result<Option<Self::Item>, Self::Error> {
        let mut value = vec![0_u8; source.remaining()];
        source.copy_to_slice(value.as_mut_slice());
        Ok(Some(value))
    }
}

#[cfg(any(target_os = "windows", target_os = "macos"))]
pub(crate) async fn invoke_first_party(
    channel: Channel,
    profile: DesktopFirstPartyProfile,
    method_id: &'static str,
    request_frames: tokio::sync::mpsc::Receiver<Vec<u8>>,
    timeout: Option<Duration>,
) -> Result<Vec<u8>, DesktopFirstPartyProductError> {
    let response = invoke(
        channel,
        method_id,
        request_frames,
        timeout,
        "x-nimi-protected-first-party-profile",
        profile.marker(),
        "nimi.desktop",
    )
    .await
    .map_err(map_first_party_status)?;
    Ok(response)
}

#[cfg(any(target_os = "windows", target_os = "macos"))]
pub(crate) async fn invoke_bundled_app(
    channel: Channel,
    app: crate::BundledApp,
    method_id: &'static str,
    request_frames: tokio::sync::mpsc::Receiver<Vec<u8>>,
    timeout: Option<Duration>,
) -> Result<Vec<u8>, BundledAppRuntimeError> {
    invoke(
        channel,
        method_id,
        request_frames,
        timeout,
        "x-nimi-protected-bundled-profile",
        app.marker(),
        app.app_id(),
    )
    .await
    .map_err(map_bundled_avatar_status)
}

async fn invoke(
    channel: Channel,
    method_id: &'static str,
    request_frames: tokio::sync::mpsc::Receiver<Vec<u8>>,
    timeout: Option<Duration>,
    profile_header: &'static str,
    profile_marker: &'static str,
    app_id: &'static str,
) -> Result<Vec<u8>, Status> {
    let mut grpc = crate::grpc_limits::runtime_raw_client(channel);
    grpc.ready()
        .await
        .map_err(|error| Status::unavailable(error.to_string()))?;
    let mut request = tonic::Request::new(tokio_stream::wrappers::ReceiverStream::new(request_frames));
    request.metadata_mut().insert(
        profile_header,
        tonic::metadata::MetadataValue::from_static(profile_marker),
    );
    request.metadata_mut().insert(
        "x-nimi-app-id",
        tonic::metadata::MetadataValue::from_static(app_id),
    );
    if let Some(timeout) = timeout {
        request.set_timeout(timeout);
    }
    let response = grpc
        .client_streaming(
            request,
            tonic::codegen::http::uri::PathAndQuery::from_static(method_id),
            RawBytesCodec,
        )
        .await?;
    Ok(response.into_inner())
}

pub(crate) fn map_first_party_status(status: Status) -> DesktopFirstPartyProductError {
    let diagnostic = crate::grpc_status::execution_diagnostic_from_status(&status);
    match crate::grpc_status::runtime_reason(&status) {
        Some(reason) => DesktopFirstPartyProductError::new(
            reason,
            crate::grpc_status::runtime_status_retryable(&status),
        )
        .with_reason_metadata(crate::grpc_status::desktop_runtime_reason_metadata(&status))
        .with_diagnostic(diagnostic),
        None => {
            let (reason, retryable, metadata) =
                crate::grpc_status::desktop_bare_status_parts(&status);
            DesktopFirstPartyProductError::new(reason, retryable)
                .with_reason_metadata(metadata)
                .with_diagnostic(diagnostic)
        }
    }
}

fn map_bundled_avatar_status(status: Status) -> BundledAppRuntimeError {
    let diagnostic = crate::grpc_status::execution_diagnostic_from_status(&status);
    match crate::grpc_status::bundled_avatar_runtime_reason(&status) {
        Some(reason) => BundledAppRuntimeError::new(
            reason,
            crate::grpc_status::runtime_status_retryable(&status),
        )
        .with_reason_metadata(crate::grpc_status::desktop_runtime_reason_metadata(&status))
        .with_diagnostic(diagnostic),
        None => {
            let (reason, retryable, metadata) =
                crate::grpc_status::desktop_bare_status_parts(&status);
            BundledAppRuntimeError::new(reason, retryable)
                .with_reason_metadata(metadata)
                .with_diagnostic(diagnostic)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn bare_resource_exhausted_maps_to_non_retryable_resource_exhausted() {
        let first_party = map_first_party_status(Status::resource_exhausted("oversized frame"));
        assert_eq!(first_party.reason_code(), "resource-exhausted");
        assert!(!first_party.retryable());
        assert!(first_party.reason_metadata().is_empty());

        let bundled = map_bundled_avatar_status(Status::resource_exhausted("oversized frame"));
        assert_eq!(bundled.reason_code(), "resource-exhausted");
        assert!(!bundled.retryable());
        assert!(bundled.reason_metadata().is_empty());
    }

    #[test]
    fn bare_cancellation_is_request_scoped() {
        let first_party = map_first_party_status(Status::cancelled("caller aborted"));
        assert_eq!(first_party.reason_code(), "runtime-request-canceled");
        assert!(first_party.retryable());

        let bundled = map_bundled_avatar_status(Status::cancelled("caller aborted"));
        assert_eq!(bundled.reason_code(), "runtime-request-canceled");
        assert!(bundled.retryable());
    }
}
