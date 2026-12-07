use crate::BundledAppRuntimeError;
use std::time::Duration;
use tokio::sync::mpsc;

#[cfg(any(target_os = "windows", target_os = "macos"))]
pub(crate) async fn open_first_party(
    channel: tonic::transport::Channel,
    profile: crate::desktop_unary::DesktopFirstPartyProfile,
    method_id: &'static str,
    request_bytes: Vec<u8>,
    timeout: Option<Duration>,
) -> Result<
    mpsc::Receiver<Result<Vec<u8>, crate::DesktopFirstPartyProductError>>,
    crate::DesktopFirstPartyProductError,
> {
    use prost::bytes::{Buf, BufMut};
    use tonic::codec::{Codec, DecodeBuf, Decoder, EncodeBuf, Encoder};
    use tonic::Status;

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
        fn decode(
            &mut self,
            source: &mut DecodeBuf<'_>,
        ) -> Result<Option<Self::Item>, Self::Error> {
            let mut value = vec![0_u8; source.remaining()];
            source.copy_to_slice(value.as_mut_slice());
            Ok(Some(value))
        }
    }

    let mut grpc = crate::grpc_limits::runtime_raw_client(channel);
    grpc.ready().await.map_err(|_| {
        crate::DesktopFirstPartyProductError::new("runtime-service-unavailable", true)
    })?;
    let mut request = tonic::Request::new(request_bytes);
    request.metadata_mut().insert(
        "x-nimi-protected-first-party-profile",
        tonic::metadata::MetadataValue::from_static(profile.marker()),
    );
    request.metadata_mut().insert(
        "x-nimi-app-id",
        tonic::metadata::MetadataValue::from_static("nimi.desktop"),
    );
    if let Some(timeout) = timeout.or_else(|| {
        crate::bundled_avatar::is_body_step_stream(method_id)
            .then_some(std::time::Duration::from_secs(600))
    }) {
        request.set_timeout(timeout);
    }
    let response = grpc
        .server_streaming(
            request,
            tonic::codegen::http::uri::PathAndQuery::from_static(method_id),
            RawBytesCodec,
        )
        .await
        .map_err(map_first_party_status)?;
    let mut stream = response.into_inner();
    let (sender, receiver) = mpsc::channel(32);
    tokio::spawn(async move {
        loop {
            let message = tokio::select! {
                biased;
                _ = sender.closed() => break,
                message = stream.message() => message,
            };
            match message {
                Ok(Some(bytes)) => {
                    if sender.send(Ok(bytes)).await.is_err() {
                        break;
                    }
                }
                Ok(None) => break,
                Err(status) => {
                    let _ = sender.send(Err(map_first_party_status(status))).await;
                    break;
                }
            }
        }
    });
    Ok(receiver)
}

// @nimi-authority: rule.nimi.desktop.shell-runtime.r011
fn map_first_party_status(status: tonic::Status) -> crate::DesktopFirstPartyProductError {
    let retryable = matches!(
        status.code(),
        tonic::Code::Unavailable
            | tonic::Code::DeadlineExceeded
            | tonic::Code::Cancelled
            | tonic::Code::ResourceExhausted
    );
    let diagnostic = crate::grpc_status::execution_diagnostic_from_status(&status);
    match crate::grpc_status::runtime_reason(&status) {
        Some(reason) => crate::DesktopFirstPartyProductError::new(reason, retryable)
            .with_diagnostic(diagnostic),
        None => match status.code() {
            // An individual subscription can be canceled when its App session
            // expires; that does not invalidate the verified Desktop transport.
            tonic::Code::Cancelled => {
                crate::DesktopFirstPartyProductError::new("runtime-request-canceled", retryable)
                    .with_diagnostic(diagnostic)
            }
            tonic::Code::Unavailable | tonic::Code::DeadlineExceeded => {
                crate::DesktopFirstPartyProductError::new("runtime-service-unavailable", retryable)
                    .with_diagnostic(diagnostic)
            }
            _ => crate::DesktopFirstPartyProductError::new(
                crate::grpc_status::RUNTIME_SERVICE_ERROR_UNCLASSIFIED,
                retryable,
            )
            .with_reason_metadata(crate::grpc_status::unclassified_status_metadata(&status))
            .with_diagnostic(diagnostic),
        },
    }
}

#[cfg(any(target_os = "windows", target_os = "macos"))]
pub(crate) async fn open_bundled_app(
    channel: tonic::transport::Channel,
    app: crate::BundledApp,
    method_id: &'static str,
    request_bytes: Vec<u8>,
    timeout: Option<Duration>,
) -> Result<mpsc::Receiver<Result<Vec<u8>, BundledAppRuntimeError>>, BundledAppRuntimeError> {
    use prost::bytes::{Buf, BufMut};
    use tonic::codec::{Codec, DecodeBuf, Decoder, EncodeBuf, Encoder};
    use tonic::Status;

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
        fn decode(
            &mut self,
            source: &mut DecodeBuf<'_>,
        ) -> Result<Option<Self::Item>, Self::Error> {
            let mut value = vec![0_u8; source.remaining()];
            source.copy_to_slice(value.as_mut_slice());
            Ok(Some(value))
        }
    }

    let mut grpc = crate::grpc_limits::runtime_raw_client(channel);
    grpc.ready()
        .await
        .map_err(|_| BundledAppRuntimeError::new("runtime-service-unavailable", true))?;
    let mut request = tonic::Request::new(request_bytes);
    request.metadata_mut().insert(
        "x-nimi-protected-bundled-profile",
        tonic::metadata::MetadataValue::from_static(app.marker()),
    );
    request.metadata_mut().insert(
        "x-nimi-app-id",
        tonic::metadata::MetadataValue::from_static(app.app_id()),
    );
    if let Some(timeout) = timeout.or_else(|| {
        crate::bundled_avatar::is_body_step_stream(method_id)
            .then_some(std::time::Duration::from_secs(600))
    }) {
        request.set_timeout(timeout);
    }
    let response = grpc
        .server_streaming(
            request,
            tonic::codegen::http::uri::PathAndQuery::from_static(method_id),
            RawBytesCodec,
        )
        .await
        .map_err(map_status)?;
    let mut stream = response.into_inner();
    let (sender, receiver) = mpsc::channel(32);
    tokio::spawn(async move {
        loop {
            let message = tokio::select! {
                biased;
                _ = sender.closed() => break,
                message = stream.message() => message,
            };
            match message {
                Ok(Some(bytes)) => {
                    if sender.send(Ok(bytes)).await.is_err() {
                        break;
                    }
                }
                Ok(None) => break,
                Err(status) => {
                    let _ = sender.send(Err(map_status(status))).await;
                    break;
                }
            }
        }
    });
    Ok(receiver)
}

fn map_status(status: tonic::Status) -> BundledAppRuntimeError {
    let retryable = matches!(
        status.code(),
        tonic::Code::Unavailable
            | tonic::Code::DeadlineExceeded
            | tonic::Code::Cancelled
            | tonic::Code::ResourceExhausted
    );
    let diagnostic = crate::grpc_status::execution_diagnostic_from_status(&status);
    match crate::grpc_status::runtime_reason(&status) {
        Some(reason) => BundledAppRuntimeError::new(reason, retryable).with_diagnostic(diagnostic),
        None => match status.code() {
            tonic::Code::Cancelled => {
                BundledAppRuntimeError::new("runtime-request-canceled", retryable)
                    .with_diagnostic(diagnostic)
            }
            tonic::Code::Unavailable | tonic::Code::DeadlineExceeded => {
                BundledAppRuntimeError::new("runtime-service-unavailable", retryable)
                    .with_diagnostic(diagnostic)
            }
            _ => BundledAppRuntimeError::new(
                crate::grpc_status::RUNTIME_SERVICE_ERROR_UNCLASSIFIED,
                retryable,
            )
            .with_reason_metadata(crate::grpc_status::unclassified_status_metadata(&status))
            .with_diagnostic(diagnostic),
        },
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn canceled_subscriptions_do_not_report_the_runtime_unavailable() {
        let first_party = map_first_party_status(tonic::Status::cancelled("context canceled"));
        assert_eq!(first_party.reason_code(), "runtime-request-canceled");
        assert!(first_party.reason_metadata().is_empty());

        let avatar = map_status(tonic::Status::cancelled("context canceled"));
        assert_eq!(avatar.reason_code(), "runtime-request-canceled");
        assert!(avatar.reason_metadata().is_empty());
    }

    #[test]
    fn bare_first_party_stream_status_is_unclassified_with_raw_code() {
        let error = map_first_party_status(tonic::Status::internal("private runtime detail"));
        assert_eq!(
            error.reason_code(),
            crate::grpc_status::RUNTIME_SERVICE_ERROR_UNCLASSIFIED
        );
        assert_eq!(
            error
                .reason_metadata()
                .get("grpc_status_code")
                .map(String::as_str),
            Some("13")
        );
        assert!(!error
            .reason_metadata()
            .values()
            .any(|value| value.contains("private")));
    }

    #[test]
    fn explicit_runtime_reason_is_not_reclassified() {
        let status = tonic::Status::unavailable("transport unavailable");
        let error = map_first_party_status(status);
        assert_eq!(error.reason_code(), "runtime-service-unavailable");
        assert!(error.reason_metadata().is_empty());
    }
}

#[cfg(all(test, any(target_os = "windows", target_os = "macos")))]
mod cancellation_tests {
    use super::*;
    use std::sync::Arc;
    use tokio::net::TcpListener;
    use tokio::sync::Notify;
    use tokio_stream::wrappers::{ReceiverStream, TcpListenerStream};
    use tonic::transport::{Endpoint, Server};

    mod probe {
        tonic::include_proto!("nimi.carrier.test");
    }

    struct IdleProbe(Arc<Notify>);

    #[tonic::async_trait]
    impl probe::stream_probe_server::StreamProbe for IdleProbe {
        type IdleStream = ReceiverStream<Result<probe::CarrierPayload, tonic::Status>>;

        async fn idle(
            &self,
            _: tonic::Request<probe::CarrierPayload>,
        ) -> Result<tonic::Response<Self::IdleStream>, tonic::Status> {
            let (sender, receiver) = mpsc::channel(1);
            let closed = self.0.clone();
            tokio::spawn(async move {
                sender.closed().await;
                closed.notify_one();
            });
            Ok(tonic::Response::new(ReceiverStream::new(receiver)))
        }
    }

    async fn assert_idle_stream_canceled(avatar: bool) {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        let closed = Arc::new(Notify::new());
        let service = probe::stream_probe_server::StreamProbeServer::new(IdleProbe(closed.clone()));
        let server = tokio::spawn(async move {
            Server::builder()
                .add_service(service)
                .serve_with_incoming(TcpListenerStream::new(listener))
                .await
        });
        let channel = Endpoint::from_shared(format!("http://{address}"))
            .unwrap()
            .connect()
            .await
            .unwrap();
        let method = "/nimi.carrier.test.StreamProbe/Idle";
        if avatar {
            drop(
                open_bundled_app(channel, crate::BundledApp::Avatar, method, Vec::new(), None)
                    .await
                    .unwrap(),
            );
        } else {
            drop(
                open_first_party(
                    channel,
                    crate::desktop_unary::DesktopFirstPartyProfile::Machine,
                    method,
                    Vec::new(),
                    None,
                )
                .await
                .unwrap(),
            );
        }
        let canceled = tokio::time::timeout(Duration::from_secs(2), closed.notified()).await;
        server.abort();
        assert!(
            canceled.is_ok(),
            "dropping the Host receiver must cancel an idle Runtime stream"
        );
    }

    #[tokio::test]
    async fn dropping_first_party_receiver_cancels_idle_runtime_stream() {
        assert_idle_stream_canceled(false).await;
    }

    #[tokio::test]
    async fn dropping_avatar_receiver_cancels_idle_runtime_stream() {
        assert_idle_stream_canceled(true).await;
    }
}
