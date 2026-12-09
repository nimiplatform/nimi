#[path = "tunnel_reserved.rs"]
mod reserved;

use std::collections::{HashMap, HashSet};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex as StdMutex};
use std::time::Duration;

use prost::Message;
use tokio::sync::{mpsc, watch};
use tokio_stream::wrappers::ReceiverStream;
use tonic::transport::Channel;

use crate::generated::{
    serve_local_app_tunnel_request, serve_local_app_tunnel_response, LocalAppTunnelRegister,
    RemoteTunnelFrame, RemoteTunnelFrameKind, RemoteTunnelResetCode, RemoteTunnelRouteRule,
    RemoteTunnelStreamKind, RemoteTunnelWebSocketOpcode, ServeLocalAppTunnelRequest,
    ServeLocalAppTunnelResponse,
};
use crate::grpc_status::local_app_error_from_status;
use crate::{LocalAppOperationError, LocalAppReasonCode};

/// Maximum routes permitted on a single `ServeLocalAppTunnel` registration,
/// matching Go Runtime's `maxTunnelRoutes`.
pub const MAX_LOCAL_APP_TUNNEL_ROUTES: usize = 128;
/// Maximum serialized `RemoteTunnelFrame` payload size, matching Go Runtime's
/// `maxTunnelFrameBytes` (1 MiB).
pub const MAX_LOCAL_APP_TUNNEL_FRAME_BYTES: usize = 1024 * 1024;
const MAX_TUNNEL_ROUTE_PATH_BYTES: usize = 512;
const TUNNEL_OUTBOUND_BUFFER: usize = 64;
const TUNNEL_INBOUND_BUFFER: usize = 64;
pub(crate) const TUNNEL_HANDSHAKE_TIMEOUT: Duration = Duration::from_secs(15);

const ADMITTED_HTTP_METHODS: [&str; 7] = [
    "GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS",
];

/// One Host-proposed or Runtime-intersected route rule for `ServeLocalAppTunnel`.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct LocalAppTunnelRouteRule {
    pub path: String,
    pub methods: Vec<String>,
    pub websocket: bool,
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct LocalAppTunnelOpenRequest {
    pub routes: Vec<LocalAppTunnelRouteRule>,
}

/// Receives protobuf-encoded `nimi.runtime.v1.RemoteTunnelFrame` payloads from
/// Runtime over the active `ServeLocalAppTunnel` reverse bidi stream.
pub type LocalAppTunnelFrameReceiver =
    mpsc::Receiver<Result<Vec<u8>, LocalAppOperationError>>;

/// Sends protobuf-encoded `nimi.runtime.v1.RemoteTunnelFrame` payloads over the
/// active `ServeLocalAppTunnel` stream and allows idempotent local abort/close.
#[derive(Clone)]
pub struct LocalAppTunnelSender {
    shared: Arc<TunnelShared>,
}

impl std::fmt::Debug for LocalAppTunnelSender {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter
            .debug_struct("LocalAppTunnelSender")
            .field("closed", &self.is_closed())
            .finish()
    }
}

pub struct LocalAppTunnelOpenResult {
    pub active_routes: Vec<LocalAppTunnelRouteRule>,
    pub sender: LocalAppTunnelSender,
    pub receiver: LocalAppTunnelFrameReceiver,
}

#[derive(Default)]
pub(crate) struct ActiveTunnelSlot {
    closed: bool,
    generation: u64,
    active: Option<ActiveTunnelHandle>,
}

pub(crate) struct ActiveTunnelHandle {
    generation: u64,
    shared: Arc<TunnelShared>,
}

impl ActiveTunnelHandle {
    pub(crate) fn abort(&self) {
        self.shared.close_internal(true);
    }

    pub(crate) fn sender(&self) -> LocalAppTunnelSender {
        LocalAppTunnelSender {
            shared: Arc::clone(&self.shared),
        }
    }
}

struct TunnelShared {
    close_tx: watch::Sender<bool>,
    wire_tx: StdMutex<Option<mpsc::Sender<ServeLocalAppTunnelRequest>>>,
    inbound_task: StdMutex<Option<tokio::task::JoinHandle<()>>>,
    session_slot: Option<(u64, Arc<StdMutex<ActiveTunnelSlot>>)>,
}

impl TunnelShared {
    fn close_internal(&self, abort_task: bool) {
        self.close_tx.send_replace(true);
        let _dropped_tx = self
            .wire_tx
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .take();
        let task = self
            .inbound_task
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .take();
        if abort_task {
            if let Some(task) = task {
                task.abort();
            }
        }
        if let Some((generation, slot)) = &self.session_slot {
            let mut guard = slot
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            if guard
                .active
                .as_ref()
                .is_some_and(|handle| handle.generation == *generation)
            {
                guard.active = None;
            }
        }
    }

    fn subscribe_close(&self) -> watch::Receiver<bool> {
        self.close_tx.subscribe()
    }
}

impl LocalAppTunnelSender {
    /// Validates and sends one protobuf-encoded `RemoteTunnelFrame` on the
    /// active `ServeLocalAppTunnel` stream.
    pub async fn send_frame(&self, frame_bytes: Vec<u8>) -> Result<(), LocalAppOperationError> {
        let frame = decode_and_validate_outbound_frame(&frame_bytes)?;
        let mut close_rx = self.shared.subscribe_close();
        if *close_rx.borrow() {
            return Err(canceled());
        }
        let tx = self
            .shared
            .wire_tx
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .clone();
        let Some(tx) = tx else {
            return Err(canceled());
        };
        let request = ServeLocalAppTunnelRequest {
            frame: Some(serve_local_app_tunnel_request::Frame::TunnelFrame(frame)),
        };
        tokio::select! {
            biased;
            _ = close_rx.changed() => Err(canceled()),
            sent = tx.send(request) => sent.map_err(|_| canceled()),
        }
    }

    /// Synchronously closes and aborts this tunnel stream. Idempotent.
    pub fn close(&self) {
        self.shared.close_internal(true);
    }

    /// Returns `true` once this tunnel handle has been closed or aborted.
    pub fn is_closed(&self) -> bool {
        *self.shared.close_tx.borrow()
    }
}

/// Validates Host-proposed tunnel route rules before touching transport.
pub fn validate_local_app_tunnel_routes(
    routes: &[LocalAppTunnelRouteRule],
) -> Result<Vec<LocalAppTunnelRouteRule>, LocalAppOperationError> {
    validate_route_rules(routes, false)
}

/// Validates one serialized `nimi.runtime.v1.RemoteTunnelFrame` byte buffer
/// before sending across the carrier.
pub fn validate_local_app_tunnel_frame_bytes(
    frame_bytes: &[u8],
) -> Result<(), LocalAppOperationError> {
    let _ = decode_and_validate_outbound_frame(frame_bytes)?;
    Ok(())
}

/// Synchronously aborts any active or handshaking tunnel in `slot`.
/// When `permanent` is `true` (session rebind, invalidation, or drop), the slot
/// is permanently closed so no subsequent open can attach to this session.
pub(crate) fn close_slot_and_abort(
    slot: &Arc<StdMutex<ActiveTunnelSlot>>,
    permanent: bool,
) -> bool {
    let prev = {
        let mut guard = slot
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        if permanent {
            guard.closed = true;
        }
        guard.generation = guard.generation.wrapping_add(1);
        guard.active.take()
    };
    if let Some(prev) = prev {
        prev.abort();
        true
    } else {
        false
    }
}

/// Snapshots the currently active tunnel sender without blocking or holding
/// `operation_gate`.
pub(crate) fn active_sender(
    slot: &Arc<StdMutex<ActiveTunnelSlot>>,
    retired: &AtomicBool,
    account_required: &AtomicBool,
) -> Result<LocalAppTunnelSender, LocalAppOperationError> {
    if retired.load(Ordering::Acquire) || account_required.load(Ordering::Acquire) {
        return Err(runtime_unauthenticated());
    }
    let guard = slot
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    if guard.closed {
        return Err(runtime_unauthenticated());
    }
    guard
        .active
        .as_ref()
        .map(ActiveTunnelHandle::sender)
        .ok_or_else(|| LocalAppOperationError::new(LocalAppReasonCode::NotFound, false))
}

#[cfg(any(target_os = "windows", target_os = "macos"))]
pub(crate) async fn open_tunnel(
    channel: Channel,
    request: LocalAppTunnelOpenRequest,
    slot: &Arc<StdMutex<ActiveTunnelSlot>>,
    retired: &AtomicBool,
    account_required: &AtomicBool,
) -> Result<LocalAppTunnelOpenResult, LocalAppOperationError> {
    open_tunnel_with_timeout(
        channel,
        request,
        slot,
        retired,
        account_required,
        TUNNEL_HANDSHAKE_TIMEOUT,
    )
    .await
}

#[cfg(any(target_os = "windows", target_os = "macos"))]
pub(crate) async fn open_tunnel_with_timeout(
    channel: Channel,
    request: LocalAppTunnelOpenRequest,
    slot: &Arc<StdMutex<ActiveTunnelSlot>>,
    retired: &AtomicBool,
    account_required: &AtomicBool,
    handshake_timeout: Duration,
) -> Result<LocalAppTunnelOpenResult, LocalAppOperationError> {
    let normalized_routes = validate_route_rules(&request.routes, false)?;
    let proto_routes = normalized_routes
        .into_iter()
        .map(|rule| RemoteTunnelRouteRule {
            path: rule.path,
            methods: rule.methods,
            websocket: rule.websocket,
        })
        .collect::<Vec<_>>();

    let (close_tx, _) = watch::channel(false);
    let (wire_tx, wire_rx) = mpsc::channel::<ServeLocalAppTunnelRequest>(TUNNEL_OUTBOUND_BUFFER);
    let register_request = ServeLocalAppTunnelRequest {
        frame: Some(serve_local_app_tunnel_request::Frame::Register(
            LocalAppTunnelRegister {
                routes: proto_routes,
            },
        )),
    };
    // Queue Register before invoking tonic so Go Runtime receives Register and
    // flushes response headers + LocalAppTunnelReady without handshake stall.
    wire_tx
        .try_send(register_request)
        .map_err(|_| LocalAppOperationError::new(LocalAppReasonCode::HostInternalError, false))?;

    let (generation, shared, prev) = {
        let mut guard = slot
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        if guard.closed
            || retired.load(Ordering::Acquire)
            || account_required.load(Ordering::Acquire)
        {
            return Err(runtime_unauthenticated());
        }
        guard.generation = guard.generation.wrapping_add(1);
        let generation = guard.generation;
        let shared = Arc::new(TunnelShared {
            close_tx,
            wire_tx: StdMutex::new(Some(wire_tx)),
            inbound_task: StdMutex::new(None),
            session_slot: Some((generation, Arc::clone(slot))),
        });
        let prev = guard.active.replace(ActiveTunnelHandle {
            generation,
            shared: Arc::clone(&shared),
        });
        (generation, shared, prev)
    };
    if let Some(prev) = prev {
        prev.abort();
    }

    let mut close_rx = shared.subscribe_close();
    let handshake = async {
        let mut client = crate::grpc_limits::runtime_remote_access_client(channel);
        let outbound = ReceiverStream::new(wire_rx);
        let response = client
            .serve_local_app_tunnel(tonic::Request::new(outbound))
            .await
            .map_err(local_app_error_from_status)?;
        let mut inbound = response.into_inner();
        let first = inbound
            .message()
            .await
            .map_err(local_app_error_from_status)?;
        let ready = match first {
            Some(ServeLocalAppTunnelResponse {
                frame: Some(serve_local_app_tunnel_response::Frame::Ready(ready)),
            }) => ready,
            Some(_) => return Err(untrusted()),
            None => {
                return Err(LocalAppOperationError::new(
                    LocalAppReasonCode::RuntimeServiceUnavailable,
                    true,
                ));
            }
        };
        let active_routes = validate_ready_routes(ready.active_routes)?;
        Ok::<_, LocalAppOperationError>((inbound, active_routes))
    };

    let outcome = tokio::select! {
        biased;
        _ = close_rx.changed() => {
            if retired.load(Ordering::Acquire) || account_required.load(Ordering::Acquire) {
                Err(runtime_unauthenticated())
            } else {
                Err(canceled())
            }
        }
        timed = tokio::time::timeout(handshake_timeout, handshake) => match timed {
            Ok(result) => result,
            Err(_) => Err(LocalAppOperationError::new(LocalAppReasonCode::Timeout, true)),
        },
    };

    let (inbound, active_routes) = match outcome {
        Ok(value) => value,
        Err(error) => {
            shared.close_internal(true);
            return Err(error);
        }
    };

    let (inbound_tx, inbound_rx) = mpsc::channel(TUNNEL_INBOUND_BUFFER);
    {
        let guard = slot
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        let still_active = !guard.closed
            && !retired.load(Ordering::Acquire)
            && !account_required.load(Ordering::Acquire)
            && guard
                .active
                .as_ref()
                .is_some_and(|handle| handle.generation == generation);
        if !still_active {
            drop(guard);
            shared.close_internal(true);
            return Err(
                if retired.load(Ordering::Acquire) || account_required.load(Ordering::Acquire) {
                    runtime_unauthenticated()
                } else {
                    canceled()
                },
            );
        }
        let pump_shared = Arc::clone(&shared);
        let mut pump_close_rx = shared.subscribe_close();
        let task = tokio::spawn(async move {
            let mut inbound = inbound;
            loop {
                if *pump_close_rx.borrow() {
                    break;
                }
                let next = tokio::select! {
                    biased;
                    _ = pump_close_rx.changed() => break,
                    _ = inbound_tx.closed() => break,
                    message = inbound.message() => message,
                };
                match next {
                    Ok(Some(ServeLocalAppTunnelResponse {
                        frame: Some(serve_local_app_tunnel_response::Frame::TunnelFrame(frame)),
                    })) => match encode_inbound_tunnel_frame(frame) {
                        Ok(bytes) => {
                            let send_outcome = tokio::select! {
                                biased;
                                _ = pump_close_rx.changed() => break,
                                res = inbound_tx.send(Ok(bytes)) => res,
                            };
                            if send_outcome.is_err() {
                                break;
                            }
                        }
                        Err(error) => {
                            let _ = inbound_tx.send(Err(error)).await;
                            break;
                        }
                    },
                    Ok(Some(_)) => {
                        let _ = inbound_tx.send(Err(untrusted())).await;
                        break;
                    }
                    Ok(None) => break,
                    Err(status) => {
                        let _ = inbound_tx
                            .send(Err(local_app_error_from_status(status)))
                            .await;
                        break;
                    }
                }
            }
            pump_shared.close_internal(false);
        });
        *shared
            .inbound_task
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner) = Some(task);
    }

    Ok(LocalAppTunnelOpenResult {
        active_routes,
        sender: LocalAppTunnelSender { shared },
        receiver: inbound_rx,
    })
}

fn valid_tunnel_segments(path: &str) -> bool {
    let mut api = false;
    for (index, raw) in path.split('/').skip(1).enumerate() {
        let Ok(segment) = percent_encoding::percent_decode_str(raw).decode_utf8() else { return false; };
        if segment.is_empty() || segment == "." || segment == ".." || segment.contains(['%', '/', '\\']) || segment.chars().any(char::is_control) {
            return false;
        }
        if index == 0 { api = segment.eq_ignore_ascii_case("api"); }
        let matches = |names: &[&str]| names.iter().any(|name| segment.eq_ignore_ascii_case(name));
        if matches(reserved::ANY_SEGMENTS)
            || (index == 0 && matches(reserved::FIRST_SEGMENTS))
            || (index == 1 && api && matches(reserved::API_SECOND_SEGMENTS)) {
            return false;
        }
    }
    true
}

fn validate_route_rules(
    routes: &[LocalAppTunnelRouteRule],
    untrusted_on_error: bool,
) -> Result<Vec<LocalAppTunnelRouteRule>, LocalAppOperationError> {
    let fail = || {
        if untrusted_on_error {
            untrusted()
        } else {
            invalid_payload()
        }
    };
    if routes.len() > MAX_LOCAL_APP_TUNNEL_ROUTES {
        return Err(fail());
    }
    let mut index_by_path: HashMap<String, usize> = HashMap::with_capacity(routes.len());
    let mut normalized: Vec<LocalAppTunnelRouteRule> = Vec::with_capacity(routes.len());
    for rule in routes {
        let path = rule.path.as_str();
        if path.is_empty()
            || path.len() > MAX_TUNNEL_ROUTE_PATH_BYTES
            || path.trim() != path
            || !path.starts_with('/')
            || path.contains('*')
            || !valid_tunnel_segments(path)
            || path.contains("//")
            || path.chars().any(|ch| {
                ch.is_control() || matches!(ch, ' ' | '\t' | '\r' | '\n' | '?' | '#' | '\\')
            })
        {
            return Err(fail());
        }
        let mut seen_methods = HashSet::with_capacity(rule.methods.len());
        let mut methods = Vec::with_capacity(rule.methods.len());
        for raw_method in &rule.methods {
            if raw_method.is_empty()
                || raw_method.trim() != raw_method
                || raw_method.chars().any(char::is_control)
            {
                return Err(fail());
            }
            let upper = raw_method.to_ascii_uppercase();
            if !ADMITTED_HTTP_METHODS.contains(&upper.as_str()) {
                return Err(fail());
            }
            if !seen_methods.insert(upper.clone()) {
                return Err(fail());
            }
            methods.push(upper);
        }
        if !rule.websocket && methods.is_empty() {
            return Err(fail());
        }
        if let Some(&existing_index) = index_by_path.get(path) {
            let existing = &mut normalized[existing_index];
            existing.websocket = existing.websocket || rule.websocket;
            for method in methods {
                if !existing.methods.contains(&method) {
                    existing.methods.push(method);
                }
            }
        } else {
            index_by_path.insert(path.to_owned(), normalized.len());
            normalized.push(LocalAppTunnelRouteRule {
                path: path.to_owned(),
                methods,
                websocket: rule.websocket,
            });
        }
    }
    Ok(normalized)
}

#[cfg(any(target_os = "windows", target_os = "macos"))]
fn validate_ready_routes(
    routes: Vec<RemoteTunnelRouteRule>,
) -> Result<Vec<LocalAppTunnelRouteRule>, LocalAppOperationError> {
    let converted = routes
        .into_iter()
        .map(|rule| LocalAppTunnelRouteRule {
            path: rule.path,
            methods: rule.methods,
            websocket: rule.websocket,
        })
        .collect::<Vec<_>>();
    validate_route_rules(&converted, true)
}

fn decode_and_validate_outbound_frame(
    frame_bytes: &[u8],
) -> Result<RemoteTunnelFrame, LocalAppOperationError> {
    if frame_bytes.is_empty() || frame_bytes.len() > MAX_LOCAL_APP_TUNNEL_FRAME_BYTES {
        return Err(invalid_payload());
    }
    let frame = RemoteTunnelFrame::decode(frame_bytes).map_err(|_| invalid_payload())?;
    let kind = RemoteTunnelFrameKind::try_from(frame.kind).map_err(|_| invalid_payload())?;
    if kind == RemoteTunnelFrameKind::Unspecified {
        return Err(invalid_payload());
    }
    if RemoteTunnelStreamKind::try_from(frame.stream_kind).is_err()
        || RemoteTunnelWebSocketOpcode::try_from(frame.ws_opcode).is_err()
        || RemoteTunnelResetCode::try_from(frame.reset_code).is_err()
    {
        return Err(invalid_payload());
    }
    if frame.encoded_len() > MAX_LOCAL_APP_TUNNEL_FRAME_BYTES {
        return Err(invalid_payload());
    }
    Ok(frame)
}

#[cfg(any(target_os = "windows", target_os = "macos"))]
fn encode_inbound_tunnel_frame(
    frame: RemoteTunnelFrame,
) -> Result<Vec<u8>, LocalAppOperationError> {
    let kind = RemoteTunnelFrameKind::try_from(frame.kind).map_err(|_| untrusted())?;
    if kind == RemoteTunnelFrameKind::Unspecified
        || RemoteTunnelStreamKind::try_from(frame.stream_kind).is_err()
        || RemoteTunnelWebSocketOpcode::try_from(frame.ws_opcode).is_err()
        || RemoteTunnelResetCode::try_from(frame.reset_code).is_err()
    {
        return Err(untrusted());
    }
    let encoded_len = frame.encoded_len();
    if encoded_len > MAX_LOCAL_APP_TUNNEL_FRAME_BYTES {
        return Err(LocalAppOperationError::new(
            LocalAppReasonCode::ResponseTooLarge,
            false,
        ));
    }
    Ok(frame.encode_to_vec())
}

fn invalid_payload() -> LocalAppOperationError {
    LocalAppOperationError::new(LocalAppReasonCode::InvalidPayload, false)
}

fn untrusted() -> LocalAppOperationError {
    LocalAppOperationError::new(LocalAppReasonCode::RuntimeServiceUntrusted, false)
}

fn canceled() -> LocalAppOperationError {
    LocalAppOperationError::new(LocalAppReasonCode::Canceled, false)
}

fn runtime_unauthenticated() -> LocalAppOperationError {
    LocalAppOperationError::new(LocalAppReasonCode::RuntimeUnauthenticated, false)
}

#[cfg(test)]
mod unit_tests {
    use super::*;

    #[test]
    fn tunnel_route_validation_matches_go_runtime_allowlist_rules() {
        let valid = validate_local_app_tunnel_routes(&[
            LocalAppTunnelRouteRule {
                path: "/api/workspaces".into(),
                methods: vec!["get".into(), "POST".into()],
                websocket: false,
            },
            LocalAppTunnelRouteRule {
                path: "/api/workspace/:slug/stream".into(),
                methods: vec![],
                websocket: true,
            },
        ])
        .expect("valid routes");
        assert_eq!(valid[0].methods, vec!["GET", "POST"]);
        assert!(valid[1].websocket);
        assert!(validate_local_app_tunnel_routes(&[]).is_ok());

        for bad in [
            vec![LocalAppTunnelRouteRule {
                path: "api/no-leading-slash".into(),
                methods: vec!["GET".into()],
                websocket: false,
            }],
            vec![LocalAppTunnelRouteRule {
                path: "/api/*".into(),
                methods: vec!["GET".into()],
                websocket: false,
            }],
            vec![LocalAppTunnelRouteRule {
                path: "/api/../secret".into(),
                methods: vec!["GET".into()],
                websocket: false,
            }],
            vec![LocalAppTunnelRouteRule {
                path: "/api//double".into(),
                methods: vec!["GET".into()],
                websocket: false,
            }],
            vec![LocalAppTunnelRouteRule {
                path: "/api/query?a=1".into(),
                methods: vec!["GET".into()],
                websocket: false,
            }],
            vec![LocalAppTunnelRouteRule {
                path: "/api/empty".into(),
                methods: vec![],
                websocket: false,
            }],
            vec![LocalAppTunnelRouteRule {
                path: "/api/bad-method".into(),
                methods: vec!["TRACE".into()],
                websocket: false,
            }],
            vec![LocalAppTunnelRouteRule {
                path: "/api/dup-method".into(),
                methods: vec!["GET".into(), "get".into()],
                websocket: false,
            }],
            vec![
                LocalAppTunnelRouteRule {
                    path: "/api/events".into(),
                    methods: vec!["GET".into()],
                    websocket: false,
                },
                LocalAppTunnelRouteRule {
                    path: "/api/events".into(),
                    methods: vec![],
                    websocket: false,
                },
            ],
        ] {
            assert_eq!(
                validate_local_app_tunnel_routes(&bad)
                    .unwrap_err()
                    .reason_code(),
                LocalAppReasonCode::InvalidPayload,
                "route should be rejected: {bad:?}"
            );
        }

        let merged = validate_local_app_tunnel_routes(&[
            LocalAppTunnelRouteRule {
                path: "/api/events".into(),
                methods: vec!["get".into()],
                websocket: false,
            },
            LocalAppTunnelRouteRule {
                path: "/api/events".into(),
                methods: vec![],
                websocket: true,
            },
            LocalAppTunnelRouteRule {
                path: "/api/items".into(),
                methods: vec!["GET".into()],
                websocket: false,
            },
            LocalAppTunnelRouteRule {
                path: "/api/items".into(),
                methods: vec!["POST".into(), "get".into()],
                websocket: false,
            },
        ])
        .expect("same-path HTTP + WS and HTTP method union should merge");
        assert_eq!(
            merged,
            vec![
                LocalAppTunnelRouteRule {
                    path: "/api/events".into(),
                    methods: vec!["GET".into()],
                    websocket: true,
                },
                LocalAppTunnelRouteRule {
                    path: "/api/items".into(),
                    methods: vec!["GET".into(), "POST".into()],
                    websocket: false,
                },
            ]
        );

        let too_many = (0..=MAX_LOCAL_APP_TUNNEL_ROUTES)
            .map(|i| LocalAppTunnelRouteRule {
                path: format!("/api/r{i}"),
                methods: vec!["GET".into()],
                websocket: false,
            })
            .collect::<Vec<_>>();
        assert_eq!(
            validate_local_app_tunnel_routes(&too_many)
                .unwrap_err()
                .reason_code(),
            LocalAppReasonCode::InvalidPayload
        );
    }

    #[test]
    fn host_registration_rejects_platform_namespaces() {
        assert!(validate_local_app_tunnel_routes(&[LocalAppTunnelRouteRule {
            path: "/User%20Avatars/:file".into(), methods: vec!["GET".into()], websocket: false,
        }]).is_ok());
        for path in ["/.well-known/client", "/api/runtime-access", "/api/Runtime-Access"] {
            let proposed = [LocalAppTunnelRouteRule { path: path.into(), methods: vec!["GET".into()], websocket: false }];
            assert!(validate_local_app_tunnel_routes(&proposed).is_err());
        }
    }

    #[test]
    fn tunnel_route_validation_admits_double_dot_filenames_and_rejects_dot_segments() {
        let valid = validate_local_app_tunnel_routes(&[LocalAppTunnelRouteRule {
            path: "/api/reports/v1..v2.pdf".into(),
            methods: vec!["GET".into()],
            websocket: false,
        }])
        .expect("static path containing '..' inside a filename segment should be admitted");
        assert_eq!(valid.len(), 1);
        assert_eq!(valid[0].path, "/api/reports/v1..v2.pdf");

        for bad_path in ["/api/reports/..", "/api/reports/.", "/api/./reports", "/api/../reports"] {
            let err = validate_local_app_tunnel_routes(&[LocalAppTunnelRouteRule {
                path: bad_path.into(),
                methods: vec!["GET".into()],
                websocket: false,
            }])
            .unwrap_err();
            assert_eq!(
                err.reason_code(),
                LocalAppReasonCode::InvalidPayload,
                "dot segment path should be rejected: {bad_path}"
            );
        }
    }

    #[test]
    fn tunnel_frame_validation_rejects_empty_oversized_malformed_and_unspecified_frames() {
        assert_eq!(
            validate_local_app_tunnel_frame_bytes(&[])
                .unwrap_err()
                .reason_code(),
            LocalAppReasonCode::InvalidPayload
        );
        assert_eq!(
            validate_local_app_tunnel_frame_bytes(&vec![0u8; MAX_LOCAL_APP_TUNNEL_FRAME_BYTES + 1])
                .unwrap_err()
                .reason_code(),
            LocalAppReasonCode::InvalidPayload
        );
        assert_eq!(
            validate_local_app_tunnel_frame_bytes(&[0xff, 0xff, 0xff])
                .unwrap_err()
                .reason_code(),
            LocalAppReasonCode::InvalidPayload
        );
        let unspecified = RemoteTunnelFrame {
            kind: RemoteTunnelFrameKind::Unspecified as i32,
            stream_id: 1,
            ..Default::default()
        }
        .encode_to_vec();
        assert_eq!(
            validate_local_app_tunnel_frame_bytes(&unspecified)
                .unwrap_err()
                .reason_code(),
            LocalAppReasonCode::InvalidPayload
        );
        let valid_data = RemoteTunnelFrame {
            kind: RemoteTunnelFrameKind::Data as i32,
            stream_id: 7,
            payload: vec![0x00, 0xff, 0x10, 0xfe],
            end_of_stream: true,
            ..Default::default()
        }
        .encode_to_vec();
        assert!(validate_local_app_tunnel_frame_bytes(&valid_data).is_ok());
    }
}
