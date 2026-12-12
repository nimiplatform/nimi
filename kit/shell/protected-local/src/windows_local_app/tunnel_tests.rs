use super::*;
use crate::generated::{
    serve_local_app_tunnel_request, serve_local_app_tunnel_response, LocalAppTunnelReady,
    OpenLocalAppSessionResponse, RemoteTunnelFrame, RemoteTunnelFrameKind, RemoteTunnelHeader,
    RemoteTunnelResetCode, RemoteTunnelRouteRule, RemoteTunnelStreamKind,
    ServeLocalAppTunnelRequest, ServeLocalAppTunnelResponse, WriteLocalAppStorageJsonRequest,
    WriteLocalAppStorageJsonResponse,
};
use crate::{
    LocalAppTunnelOpenRequest, LocalAppTunnelRouteRule, NimiLocalAppSession,
};
use prost::Message;
use std::convert::Infallible;
use std::pin::Pin;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Arc;
use std::task::{Context, Poll};
use tokio::sync::{mpsc, Notify};
use tokio_stream::wrappers::{ReceiverStream, TcpListenerStream};
use tonic::{
    body::Body,
    codegen::http,
    server::{NamedService, StreamingService, UnaryService},
    Request, Response, Status, Streaming,
};
use tower::Service;

#[derive(Clone, Copy, Debug)]
enum MockTunnelMode {
    Normal,
    HoldHandshake,
    SendFrameBeforeReady,
    CloseBeforeReady,
    SendDuplicateReadyAfterHandshake,
    SendInvalidReadyRoute,
    RejectAppScopeForbidden,
}

struct MockRuntimeState {
    mode: StdMutex<MockTunnelMode>,
    tunnel_opens: AtomicUsize,
    tunnel_closes: AtomicUsize,
    rebinds: AtomicUsize,
    writes: Mutex<Vec<String>>,
    registered_routes: Mutex<Vec<Vec<RemoteTunnelRouteRule>>>,
    received_frames: Mutex<Vec<RemoteTunnelFrame>>,
    handshake_entered: Notify,
    tunnel_closed_notify: Notify,
    outbound_to_client: Mutex<Option<mpsc::Sender<Result<ServeLocalAppTunnelResponse, Status>>>>,
}

impl Default for MockRuntimeState {
    fn default() -> Self {
        Self {
            mode: StdMutex::new(MockTunnelMode::Normal),
            tunnel_opens: AtomicUsize::new(0),
            tunnel_closes: AtomicUsize::new(0),
            rebinds: AtomicUsize::new(0),
            writes: Mutex::new(Vec::new()),
            registered_routes: Mutex::new(Vec::new()),
            received_frames: Mutex::new(Vec::new()),
            handshake_entered: Notify::new(),
            tunnel_closed_notify: Notify::new(),
            outbound_to_client: Mutex::new(None),
        }
    }
}

impl MockRuntimeState {
    fn set_mode(&self, mode: MockTunnelMode) {
        *self.mode.lock().unwrap() = mode;
    }

    fn mode(&self) -> MockTunnelMode {
        *self.mode.lock().unwrap()
    }
}

#[derive(Clone)]
struct MockAuthService(Arc<MockRuntimeState>);
impl NamedService for MockAuthService {
    const NAME: &'static str = "nimi.runtime.v1.RuntimeAuthService";
}
impl Service<http::Request<Body>> for MockAuthService {
    type Response = http::Response<Body>;
    type Error = Infallible;
    type Future = Pin<Box<dyn Future<Output = Result<Self::Response, Self::Error>> + Send>>;
    fn poll_ready(&mut self, _: &mut Context<'_>) -> Poll<Result<(), Self::Error>> {
        Poll::Ready(Ok(()))
    }
    fn call(&mut self, request: http::Request<Body>) -> Self::Future {
        let state = self.0.clone();
        Box::pin(async move {
            assert_eq!(
                request.uri().path(),
                "/nimi.runtime.v1.RuntimeAuthService/RebindLocalAppSession"
            );
            let mut grpc = tonic::server::Grpc::new(tonic_prost::ProstCodec::default());
            Ok(grpc.unary(MockRebind(state), request).await)
        })
    }
}

struct MockRebind(Arc<MockRuntimeState>);
impl UnaryService<RebindLocalAppSessionRequest> for MockRebind {
    type Response = OpenLocalAppSessionResponse;
    type Future = Pin<Box<dyn Future<Output = Result<Response<Self::Response>, Status>> + Send>>;
    fn call(&mut self, _: Request<RebindLocalAppSessionRequest>) -> Self::Future {
        let state = self.0.clone();
        Box::pin(async move {
            state.rebinds.fetch_add(1, Ordering::AcqRel);
            Ok(Response::new(OpenLocalAppSessionResponse {
                state: LOCAL_APP_SESSION_READY,
                reason_code: ACTION_EXECUTED,
                current_user: None,
                current_user_reason_code: CURRENT_USER_DISPLAY_UNAVAILABLE,
                features: Some(Default::default()),
            }))
        })
    }
}

#[derive(Clone)]
struct MockAppService(Arc<MockRuntimeState>);
impl NamedService for MockAppService {
    const NAME: &'static str = "nimi.runtime.v1.RuntimeAppService";
}
impl Service<http::Request<Body>> for MockAppService {
    type Response = http::Response<Body>;
    type Error = Infallible;
    type Future = Pin<Box<dyn Future<Output = Result<Self::Response, Self::Error>> + Send>>;
    fn poll_ready(&mut self, _: &mut Context<'_>) -> Poll<Result<(), Self::Error>> {
        Poll::Ready(Ok(()))
    }
    fn call(&mut self, request: http::Request<Body>) -> Self::Future {
        let state = self.0.clone();
        Box::pin(async move {
            assert_eq!(
                request.uri().path(),
                "/nimi.runtime.v1.RuntimeAppService/WriteLocalAppStorageJson"
            );
            let mut grpc = tonic::server::Grpc::new(tonic_prost::ProstCodec::default());
            Ok(grpc.unary(MockWrite(state), request).await)
        })
    }
}

struct MockWrite(Arc<MockRuntimeState>);
impl UnaryService<WriteLocalAppStorageJsonRequest> for MockWrite {
    type Response = WriteLocalAppStorageJsonResponse;
    type Future = Pin<Box<dyn Future<Output = Result<Response<Self::Response>, Status>> + Send>>;
    fn call(&mut self, request: Request<WriteLocalAppStorageJsonRequest>) -> Self::Future {
        let state = self.0.clone();
        Box::pin(async move {
            let request = request.into_inner();
            state.writes.lock().await.push(request.relative_path);
            Ok(Response::new(WriteLocalAppStorageJsonResponse {
                size_bytes: request.json_value.len() as i64,
                json_value: request.json_value,
                reason_code: ACTION_EXECUTED,
            }))
        })
    }
}

#[derive(Clone)]
struct MockRemoteAccessService(Arc<MockRuntimeState>);
impl NamedService for MockRemoteAccessService {
    const NAME: &'static str = "nimi.runtime.v1.RuntimeRemoteAccessService";
}
impl Service<http::Request<Body>> for MockRemoteAccessService {
    type Response = http::Response<Body>;
    type Error = Infallible;
    type Future = Pin<Box<dyn Future<Output = Result<Self::Response, Self::Error>> + Send>>;
    fn poll_ready(&mut self, _: &mut Context<'_>) -> Poll<Result<(), Self::Error>> {
        Poll::Ready(Ok(()))
    }
    fn call(&mut self, request: http::Request<Body>) -> Self::Future {
        let state = self.0.clone();
        Box::pin(async move {
            assert_eq!(
                request.uri().path(),
                "/nimi.runtime.v1.RuntimeRemoteAccessService/ServeLocalAppTunnel"
            );
            let mut grpc = tonic::server::Grpc::new(tonic_prost::ProstCodec::default());
            Ok(grpc.streaming(MockServeTunnel(state), request).await)
        })
    }
}

struct MockServeTunnel(Arc<MockRuntimeState>);
impl StreamingService<ServeLocalAppTunnelRequest> for MockServeTunnel {
    type Response = ServeLocalAppTunnelResponse;
    type ResponseStream = ReceiverStream<Result<ServeLocalAppTunnelResponse, Status>>;
    type Future =
        Pin<Box<dyn Future<Output = Result<Response<Self::ResponseStream>, Status>> + Send>>;

    fn call(&mut self, request: Request<Streaming<ServeLocalAppTunnelRequest>>) -> Self::Future {
        let state = self.0.clone();
        Box::pin(async move {
            let mut inbound = request.into_inner();
            state.tunnel_opens.fetch_add(1, Ordering::AcqRel);
            let mode = state.mode();
            if matches!(mode, MockTunnelMode::RejectAppScopeForbidden) {
                return Err(app_scope_forbidden_status());
            }
            let first = inbound
                .message()
                .await?
                .ok_or_else(|| Status::invalid_argument("missing register"))?;
            let register = match first.frame {
                Some(serve_local_app_tunnel_request::Frame::Register(register)) => register,
                _ => return Err(Status::invalid_argument("expected register")),
            };
            state
                .registered_routes
                .lock()
                .await
                .push(register.routes.clone());
            state.handshake_entered.notify_waiters();

            let (tx, rx) = mpsc::channel(32);
            match mode {
                MockTunnelMode::HoldHandshake => {
                    tokio::spawn(async move {
                        let _hold_tx = tx;
                        while let Ok(Some(_)) = inbound.message().await {}
                        state.tunnel_closes.fetch_add(1, Ordering::AcqRel);
                        state.tunnel_closed_notify.notify_waiters();
                    });
                    return Ok(Response::new(ReceiverStream::new(rx)));
                }
                MockTunnelMode::CloseBeforeReady => {
                    drop(tx);
                    return Ok(Response::new(ReceiverStream::new(rx)));
                }
                MockTunnelMode::SendFrameBeforeReady => {
                    let _ = tx
                        .send(Ok(ServeLocalAppTunnelResponse {
                            frame: Some(serve_local_app_tunnel_response::Frame::TunnelFrame(
                                RemoteTunnelFrame {
                                    kind: RemoteTunnelFrameKind::Data as i32,
                                    stream_id: 1,
                                    ..Default::default()
                                },
                            )),
                        }))
                        .await;
                    return Ok(Response::new(ReceiverStream::new(rx)));
                }
                MockTunnelMode::SendInvalidReadyRoute => {
                    let _ = tx
                        .send(Ok(ServeLocalAppTunnelResponse {
                            frame: Some(serve_local_app_tunnel_response::Frame::Ready(
                                LocalAppTunnelReady {
                                    active_routes: vec![RemoteTunnelRouteRule {
                                        path: "/bad/../route".into(),
                                        methods: vec!["GET".into()],
                                        websocket: false,
                                    }],
                                },
                            )),
                        }))
                        .await;
                    return Ok(Response::new(ReceiverStream::new(rx)));
                }
                MockTunnelMode::Normal | MockTunnelMode::SendDuplicateReadyAfterHandshake => {}
                MockTunnelMode::RejectAppScopeForbidden => unreachable!(),
            }

            // Intersect routes similarly to Go Runtime: drop `/api/ungranted` and restrict POST on `/api/workspaces`.
            let active_routes = register
                .routes
                .into_iter()
                .filter(|rule| rule.path != "/api/ungranted")
                .map(|mut rule| {
                    if rule.path == "/api/workspaces" {
                        rule.methods.retain(|m| m == "GET");
                    }
                    rule
                })
                .collect::<Vec<_>>();

            let _ = tx
                .send(Ok(ServeLocalAppTunnelResponse {
                    frame: Some(serve_local_app_tunnel_response::Frame::Ready(
                        LocalAppTunnelReady { active_routes },
                    )),
                }))
                .await;

            if matches!(mode, MockTunnelMode::SendDuplicateReadyAfterHandshake) {
                let _ = tx
                    .send(Ok(ServeLocalAppTunnelResponse {
                        frame: Some(serve_local_app_tunnel_response::Frame::Ready(
                            LocalAppTunnelReady {
                                active_routes: Vec::new(),
                            },
                        )),
                    }))
                    .await;
            }

            *state.outbound_to_client.lock().await = Some(tx.clone());
            let pump_state = Arc::clone(&state);
            tokio::spawn(async move {
                let _keep_tx = tx;
                while let Ok(Some(message)) = inbound.message().await {
                    if let Some(serve_local_app_tunnel_request::Frame::TunnelFrame(frame)) =
                        message.frame
                    {
                        pump_state.received_frames.lock().await.push(frame);
                    }
                }
                pump_state.tunnel_closes.fetch_add(1, Ordering::AcqRel);
                pump_state.tunnel_closed_notify.notify_waiters();
            });

            Ok(Response::new(ReceiverStream::new(rx)))
        })
    }
}

fn app_scope_forbidden_status() -> Status {
    #[derive(Clone, PartialEq, prost::Message)]
    struct ErrorInfo {
        #[prost(string, tag = "1")]
        reason: String,
        #[prost(string, tag = "2")]
        domain: String,
    }
    #[derive(Clone, PartialEq, prost::Message)]
    struct RpcStatus {
        #[prost(int32, tag = "1")]
        code: i32,
        #[prost(string, tag = "2")]
        message: String,
        #[prost(message, repeated, tag = "3")]
        details: Vec<prost_types::Any>,
    }
    let info = ErrorInfo {
        reason: "APP_SCOPE_FORBIDDEN".into(),
        domain: "nimi.runtime.v1".into(),
    };
    let status = RpcStatus {
        code: tonic::Code::FailedPrecondition as i32,
        message: "scope forbidden".into(),
        details: vec![prost_types::Any {
            type_url: "type.googleapis.com/google.rpc.ErrorInfo".into(),
            value: info.encode_to_vec(),
        }],
    };
    Status::with_details(
        tonic::Code::FailedPrecondition,
        "scope forbidden",
        status.encode_to_vec().into(),
    )
}

async fn start_mock_runtime() -> (
    Arc<MockRuntimeState>,
    Channel,
    Arc<Notify>,
    tokio::task::JoinHandle<()>,
) {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
        .await
        .expect("bind mock runtime");
    let address = listener.local_addr().expect("mock runtime address");
    let state = Arc::new(MockRuntimeState::default());
    let stop = Arc::new(Notify::new());
    let stopping = Arc::clone(&stop);
    let server_state = Arc::clone(&state);
    let server = tokio::spawn(async move {
        tonic::transport::Server::builder()
            .add_service(MockAuthService(Arc::clone(&server_state)))
            .add_service(MockAppService(Arc::clone(&server_state)))
            .add_service(MockRemoteAccessService(server_state))
            .serve_with_incoming_shutdown(TcpListenerStream::new(listener), stopping.notified())
            .await
            .expect("serve mock runtime");
    });
    let channel = tonic::transport::Endpoint::from_shared(format!("http://{address}"))
        .expect("endpoint")
        .connect()
        .await
        .expect("connect mock runtime");
    (state, channel, stop, server)
}

fn test_session(channel: Channel) -> PlatformLocalAppSession {
    PlatformLocalAppSession {
        channel,
        #[cfg(target_os = "windows")]
        runtime_peer: PlatformRuntimePeer::TestAlwaysRunning,
        operation_gate: RwLock::new(()),
        session_maintenance: Mutex::new(()),
        session_bound: AtomicBool::new(true),
        account_required: AtomicBool::new(false),
        retired: AtomicBool::new(false),
        ready_status: RwLock::new(None),
        active_tunnel: Arc::new(StdMutex::new(
            crate::local_app_tunnel::ActiveTunnelSlot::default(),
        )),
    }
}

fn sample_routes() -> Vec<LocalAppTunnelRouteRule> {
    vec![
        LocalAppTunnelRouteRule {
            path: "/api/workspaces".into(),
            methods: vec!["GET".into(), "POST".into()],
            websocket: false,
        },
        LocalAppTunnelRouteRule {
            path: "/api/ws/agent".into(),
            methods: vec![],
            websocket: true,
        },
        LocalAppTunnelRouteRule {
            path: "/api/ungranted".into(),
            methods: vec!["GET".into()],
            websocket: false,
        },
    ]
}

#[tokio::test]
async fn tunnel_register_ready_handshake_and_bidirectional_frames() {
    let (state, channel, stop, server) = start_mock_runtime().await;
    let session = test_session(channel);

    let mut opened = session
        .tunnel_open(LocalAppTunnelOpenRequest {
            routes: sample_routes(),
        })
        .await
        .expect("tunnel open handshake");

    assert_eq!(
        opened.active_routes,
        vec![
            LocalAppTunnelRouteRule {
                path: "/api/workspaces".into(),
                methods: vec!["GET".into()],
                websocket: false,
            },
            LocalAppTunnelRouteRule {
                path: "/api/ws/agent".into(),
                methods: vec![],
                websocket: true,
            },
        ]
    );

    let server_tx = state
        .outbound_to_client
        .lock()
        .await
        .clone()
        .expect("server stream sender");

    // Runtime -> Host OPEN + CREDIT
    let open_frame = RemoteTunnelFrame {
        kind: RemoteTunnelFrameKind::Open as i32,
        stream_id: 11,
        stream_kind: RemoteTunnelStreamKind::Http as i32,
        method: "GET".into(),
        path_and_query: "/api/workspaces?limit=10".into(),
        headers: vec![RemoteTunnelHeader {
            name: "accept".into(),
            value: "application/json".into(),
        }],
        initial_receive_window_bytes: 65_536,
        ..Default::default()
    };
    server_tx
        .send(Ok(ServeLocalAppTunnelResponse {
            frame: Some(serve_local_app_tunnel_response::Frame::TunnelFrame(
                open_frame.clone(),
            )),
        }))
        .await
        .unwrap();

    let credit_frame = RemoteTunnelFrame {
        kind: RemoteTunnelFrameKind::Credit as i32,
        stream_id: 11,
        window_bytes: 32_768,
        ..Default::default()
    };
    server_tx
        .send(Ok(ServeLocalAppTunnelResponse {
            frame: Some(serve_local_app_tunnel_response::Frame::TunnelFrame(
                credit_frame.clone(),
            )),
        }))
        .await
        .unwrap();

    let received_open_bytes = tokio::time::timeout(Duration::from_secs(2), opened.receiver.recv())
        .await
        .unwrap()
        .unwrap()
        .unwrap();
    assert_eq!(
        RemoteTunnelFrame::decode(received_open_bytes.as_slice()).unwrap(),
        open_frame
    );
    let received_credit_bytes =
        tokio::time::timeout(Duration::from_secs(2), opened.receiver.recv())
            .await
            .unwrap()
            .unwrap()
            .unwrap();
    assert_eq!(
        RemoteTunnelFrame::decode(received_credit_bytes.as_slice()).unwrap(),
        credit_frame
    );

    // Host -> Runtime RESPONSE_HEAD + lossless binary DATA + RESET + GOAWAY
    let binary_payload: Vec<u8> = (0u8..=255u8).collect();
    let head_frame = RemoteTunnelFrame {
        kind: RemoteTunnelFrameKind::ResponseHead as i32,
        stream_id: 11,
        status_code: 200,
        headers: vec![RemoteTunnelHeader {
            name: "content-type".into(),
            value: "application/octet-stream".into(),
        }],
        ..Default::default()
    };
    let data_frame = RemoteTunnelFrame {
        kind: RemoteTunnelFrameKind::Data as i32,
        stream_id: 11,
        payload: binary_payload.clone(),
        end_of_stream: true,
        ..Default::default()
    };
    let reset_frame = RemoteTunnelFrame {
        kind: RemoteTunnelFrameKind::Reset as i32,
        stream_id: 12,
        reset_code: RemoteTunnelResetCode::Cancelled as i32,
        detail: "client aborted".into(),
        ..Default::default()
    };
    let goaway_frame = RemoteTunnelFrame {
        kind: RemoteTunnelFrameKind::Goaway as i32,
        last_stream_id: 12,
        ..Default::default()
    };

    opened
        .sender
        .send_frame(head_frame.encode_to_vec())
        .await
        .unwrap();
    session
        .tunnel_send(data_frame.encode_to_vec())
        .await
        .unwrap();
    opened
        .sender
        .send_frame(reset_frame.encode_to_vec())
        .await
        .unwrap();
    session
        .tunnel_send(goaway_frame.encode_to_vec())
        .await
        .unwrap();

    tokio::time::timeout(Duration::from_secs(2), async {
        while state.received_frames.lock().await.len() < 4 {
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
    })
    .await
    .expect("server must receive all 4 outbound tunnel frames");

    let recorded = state.received_frames.lock().await.clone();
    assert_eq!(recorded[0], head_frame);
    assert_eq!(recorded[1].payload, binary_payload);
    assert_eq!(recorded[2], reset_frame);
    assert_eq!(recorded[3], goaway_frame);

    assert!(session.tunnel_close().await.unwrap());
    assert!(!session.tunnel_close().await.unwrap());
    assert!(opened.sender.is_closed());
    assert!(
        tokio::time::timeout(Duration::from_secs(2), opened.receiver.recv())
            .await
            .unwrap()
            .is_none()
    );
    assert_eq!(
        opened
            .sender
            .send_frame(data_frame.encode_to_vec())
            .await
            .unwrap_err()
            .reason_code(),
        LocalAppReasonCode::Canceled
    );

    stop.notify_one();
    server.await.unwrap();
}

#[tokio::test]
async fn concurrent_unary_and_rebind_never_deadlock_operation_gate_and_abort_tunnel() {
    let (state, channel, stop, server) = start_mock_runtime().await;
    let session = Arc::new(test_session(channel));

    let opened = session
        .tunnel_open(LocalAppTunnelOpenRequest {
            routes: sample_routes(),
        })
        .await
        .expect("open tunnel");

    // Critical invariant: operation_gate must NOT be held across the long-lived tunnel!
    {
        let exclusive = session
            .operation_gate
            .try_write()
            .expect("operation_gate must not be held while ServeLocalAppTunnel is open");
        drop(exclusive);
    }

    // Concurrent unary RPC succeeds freely while tunnel is open.
    session
        .storage_write_json(LocalAppStorageWriteRequest {
            relative_path: "while-tunnel-open.json".into(),
            value: serde_json::json!({"ok": true}),
        })
        .await
        .expect("unary RPC during active tunnel");
    assert_eq!(
        *state.writes.lock().await,
        vec!["while-tunnel-open.json".to_string()]
    );

    // Park a reader on the tunnel stream while calling rebind_session().
    let mut old_receiver = opened.receiver;
    let old_sender = opened.sender;
    let parked_recv = tokio::spawn(async move { old_receiver.recv().await });
    tokio::task::yield_now().await;

    let rebound = tokio::time::timeout(Duration::from_secs(2), session.rebind_session())
        .await
        .expect("rebind_session must never deadlock behind an open tunnel")
        .expect("rebind succeeds");

    // Old tunnel is synchronously aborted and parked receiver completes immediately.
    assert!(old_sender.is_closed());
    let recv_outcome = tokio::time::timeout(Duration::from_secs(2), parked_recv)
        .await
        .expect("parked receiver must unblock on rebind")
        .unwrap();
    assert!(recv_outcome.is_none());
    assert_eq!(
        old_sender
            .send_frame(
                RemoteTunnelFrame {
                    kind: RemoteTunnelFrameKind::Goaway as i32,
                    ..Default::default()
                }
                .encode_to_vec()
            )
            .await
            .unwrap_err()
            .reason_code(),
        LocalAppReasonCode::Canceled
    );

    // Retired session refuses any further tunnel open or send.
    assert_eq!(
        session
            .tunnel_open(LocalAppTunnelOpenRequest {
                routes: sample_routes(),
            })
            .await
            .err()
            .expect("retired session must reject tunnel_open")
            .reason_code(),
        LocalAppReasonCode::RuntimeUnauthenticated
    );
    assert_eq!(
        session
            .tunnel_send(
                RemoteTunnelFrame {
                    kind: RemoteTunnelFrameKind::Goaway as i32,
                    ..Default::default()
                }
                .encode_to_vec()
            )
            .await
            .unwrap_err()
            .reason_code(),
        LocalAppReasonCode::RuntimeUnauthenticated
    );

    // Fresh rebound session opens a new tunnel cleanly.
    let fresh_tunnel = rebound
        .session
        .tunnel_open(LocalAppTunnelOpenRequest {
            routes: sample_routes(),
        })
        .await
        .expect("rebound session tunnel_open");
    assert_eq!(fresh_tunnel.active_routes.len(), 2);
    assert!(rebound.session.tunnel_close().await.unwrap());
    assert_eq!(state.rebinds.load(Ordering::Acquire), 1);

    stop.notify_one();
    server.await.unwrap();
}

#[tokio::test]
async fn replacement_open_aborts_previous_tunnel_cleanly() {
    let (state, channel, stop, server) = start_mock_runtime().await;
    let session = test_session(channel);

    let first = session
        .tunnel_open(LocalAppTunnelOpenRequest {
            routes: sample_routes(),
        })
        .await
        .expect("first tunnel");
    let first_sender = first.sender;
    let mut first_receiver = first.receiver;
    let parked_first = tokio::spawn(async move { first_receiver.recv().await });
    tokio::task::yield_now().await;

    let second = session
        .tunnel_open(LocalAppTunnelOpenRequest {
            routes: vec![LocalAppTunnelRouteRule {
                path: "/api/ws/agent".into(),
                methods: vec![],
                websocket: true,
            }],
        })
        .await
        .expect("replacement tunnel");

    assert!(first_sender.is_closed());
    assert!(
        tokio::time::timeout(Duration::from_secs(2), parked_first)
            .await
            .expect("first receiver must unblock on replacement open")
            .unwrap()
            .is_none()
    );
    assert_eq!(
        first_sender
            .send_frame(
                RemoteTunnelFrame {
                    kind: RemoteTunnelFrameKind::Goaway as i32,
                    ..Default::default()
                }
                .encode_to_vec()
            )
            .await
            .unwrap_err()
            .reason_code(),
        LocalAppReasonCode::Canceled
    );

    assert_eq!(second.active_routes.len(), 1);
    assert_eq!(second.active_routes[0].path, "/api/ws/agent");
    assert!(!second.sender.is_closed());
    assert_eq!(state.tunnel_opens.load(Ordering::Acquire), 2);

    second.sender.close();
    assert!(second.sender.is_closed());

    stop.notify_one();
    server.await.unwrap();
}

#[tokio::test]
async fn rebind_aborts_in_flight_handshake_and_drop_aborts_active_tunnel() {
    let (state, channel, stop, server) = start_mock_runtime().await;

    // Part 1: rebind aborts in-flight handshake without deadlocking operation_gate.
    state.set_mode(MockTunnelMode::HoldHandshake);
    let session = Arc::new(test_session(channel.clone()));
    let opening_session = Arc::clone(&session);
    let opening = tokio::spawn(async move {
        opening_session
            .tunnel_open(LocalAppTunnelOpenRequest {
                routes: sample_routes(),
            })
            .await
    });
    tokio::time::timeout(Duration::from_secs(2), state.handshake_entered.notified())
        .await
        .expect("server received Register");

    let _rebound = tokio::time::timeout(Duration::from_secs(2), session.rebind_session())
        .await
        .expect("rebind must not deadlock during tunnel handshake")
        .expect("rebind succeeds");
    let open_err = tokio::time::timeout(Duration::from_secs(2), opening)
        .await
        .expect("in-flight open must abort immediately")
        .unwrap()
        .err()
        .expect("aborted handshake returns error");
    assert_eq!(
        open_err.reason_code(),
        LocalAppReasonCode::RuntimeUnauthenticated
    );

    // Part 2: dropping PlatformLocalAppSession synchronously aborts active tunnel.
    state.set_mode(MockTunnelMode::Normal);
    let drop_session = test_session(channel);
    let opened = drop_session
        .tunnel_open(LocalAppTunnelOpenRequest {
            routes: sample_routes(),
        })
        .await
        .expect("open before drop");
    let sender = opened.sender;
    let mut receiver = opened.receiver;
    drop(drop_session);
    assert!(sender.is_closed());
    assert!(
        tokio::time::timeout(Duration::from_secs(2), receiver.recv())
            .await
            .unwrap()
            .is_none()
    );

    stop.notify_one();
    server.await.unwrap();
}

#[tokio::test]
async fn tunnel_protocol_violations_and_scope_denials_fail_closed() {
    let (state, channel, stop, server) = start_mock_runtime().await;

    for (mode, expected) in [
        (
            MockTunnelMode::SendFrameBeforeReady,
            LocalAppReasonCode::RuntimeServiceUntrusted,
        ),
        (
            MockTunnelMode::CloseBeforeReady,
            LocalAppReasonCode::RuntimeServiceUnavailable,
        ),
        (
            MockTunnelMode::SendInvalidReadyRoute,
            LocalAppReasonCode::RuntimeServiceUntrusted,
        ),
        (
            MockTunnelMode::RejectAppScopeForbidden,
            LocalAppReasonCode::AccessDenied,
        ),
    ] {
        state.set_mode(mode);
        let session = test_session(channel.clone());
        let err = session
            .tunnel_open(LocalAppTunnelOpenRequest {
                routes: sample_routes(),
            })
            .await
            .err()
            .expect("must fail closed");
        assert_eq!(err.reason_code(), expected, "mode={mode:?}");
    }

    // Duplicate Ready after handshake surfaces RuntimeServiceUntrusted on the receiver.
    state.set_mode(MockTunnelMode::SendDuplicateReadyAfterHandshake);
    let session = test_session(channel);
    let mut opened = session
        .tunnel_open(LocalAppTunnelOpenRequest {
            routes: sample_routes(),
        })
        .await
        .expect("handshake succeeds before duplicate ready");
    let err = tokio::time::timeout(Duration::from_secs(2), opened.receiver.recv())
        .await
        .unwrap()
        .unwrap()
        .unwrap_err();
    assert_eq!(err.reason_code(), LocalAppReasonCode::RuntimeServiceUntrusted);

    stop.notify_one();
    server.await.unwrap();
}
