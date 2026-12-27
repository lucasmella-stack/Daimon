//! El servidor del relevo (etapa 1). Cada PC abre un WebSocket hacia acá; el
//! teléfono manda su pedido sellado por HTTP y recibe los marcos sellados de la respuesta en vivo. Acá no se puede
//! abrir nada: el relevo ve a qué PC va, cuánto pesa y cuánto tardó. Nada más, y no guarda nada.

use std::collections::HashMap;
use std::io;
use std::sync::atomic::{AtomicU32, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use axum::body::{Body, Bytes};
use axum::extract::ws::{Message, WebSocket, WebSocketUpgrade};
use axum::extract::{Path, Request, State};
use axum::http::{HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use daimon_relay::{KIND_CANCEL, KIND_DATA, KIND_END, KIND_OPEN, decode_ws, encode_ws};
use futures_util::{SinkExt, StreamExt};
use sha2::{Digest, Sha256};
use tokio::sync::{OwnedSemaphorePermit, Semaphore, mpsc};

/// Pedidos a la vez por PC: el 33 recibe 429.
const MAX_PENDING: usize = 32;
/// Un pedido sellado no pasa de 25 MB (una foto o un audio largos).
const MAX_BODY: usize = 25 * 1024 * 1024;
/// Un marco de la respuesta: la PC manda de a pedazos chicos.
const MAX_FRAME: usize = 1024 * 1024;
const PING_EVERY: Duration = Duration::from_secs(10);
/// Lo que tarda en subir un pedido entero: 25 MB por una red mala. Más que eso es alguien reteniendo memoria.
const BODY_TIMEOUT: Duration = Duration::from_secs(300);
/// Lo que puede pasar sin que llegue nada de un pedido a medio subir.
const BODY_IDLE: Duration = Duration::from_secs(30);
/// El encabezado de un marco: la clase y el número de pedido.
const FRAME_HEAD: usize = 5;

/// Los topes del relevo abierto a cualquiera. La memoria del servidor es poca y la comparten todos.
#[derive(Clone, Copy)]
pub struct Limits {
    /// PCs conectadas a la vez.
    pub pcs: usize,
    /// PCs a la vez desde una misma dirección (una casa o una oficina detrás del mismo router).
    pub pcs_per_ip: usize,
    /// Bytes de pedidos esperando salir, entre todas las PCs.
    pub bytes: usize,
}

impl Default for Limits {
    fn default() -> Self {
        Self {
            pcs: 500,
            pcs_per_ip: 10,
            bytes: 100 * 1024 * 1024,
        }
    }
}

pub struct Config {
    /// `pc_id` → SHA-256 del secreto de esa PC. Éstas entran siempre, haya o no lugar.
    pcs: HashMap<String, [u8; 32]>,
    /// Si entra cualquier PC, sin anotarla antes.
    open: bool,
    /// La cabecera con la dirección de quien se conecta, que pone el proxy de adelante. Sin ella no se cuenta por
    /// dirección: la que se ve desde acá es la del proxy.
    ip_header: Option<String>,
    limits: Limits,
    /// Sin un marco nuevo en este tiempo, el pedido se cancela.
    idle: Duration,
    /// Cada cuánto se le pregunta a la PC si sigue ahí.
    ping: Duration,
}

impl Config {
    pub fn with_ping(self, ping: Duration) -> Self {
        Self { ping, ..self }
    }

    pub fn with_open(self, ip_header: Option<String>, limits: Limits) -> Self {
        Self {
            open: true,
            ip_header,
            limits,
            ..self
        }
    }

    /// Una PC que no contesta dos pings se fue sin avisar (se suspendió, se quedó sin red): sin esto el relevo la
    /// daba por conectada y el teléfono le hablaba al vacío.
    fn pc_silence(&self) -> Duration {
        self.ping * 5 / 2
    }

    /// `RELAY_PCS`: `<pc_id>:<sha256 hex del secreto>,…`.
    pub fn from_pcs(spec: &str, idle: Duration) -> Result<Self, String> {
        let mut pcs = HashMap::new();
        for entry in spec.split(',').map(str::trim).filter(|e| !e.is_empty()) {
            let (id, hash) = entry
                .split_once(':')
                .ok_or_else(|| format!("falta «:» en {entry:?}"))?;
            let hash: [u8; 32] = hex::decode(hash)
                .ok()
                .and_then(|h| h.try_into().ok())
                .ok_or_else(|| format!("el hash de {id} no son 32 bytes en hex"))?;
            pcs.insert(id.to_string(), hash);
        }
        Ok(Self {
            pcs,
            open: false,
            ip_header: None,
            limits: Limits::default(),
            idle,
            ping: PING_EVERY,
        })
    }
}

type Sink = mpsc::Sender<Result<Bytes, io::Error>>;

/// Un marco que sale hacia la PC, con el lugar que ocupa en memoria: se libera cuando ya salió.
type Outgoing = (Vec<u8>, Option<OwnedSemaphorePermit>);

struct Conn {
    generation: u64,
    /// SHA-256 del secreto con que entró: mientras esté conectada, nadie más puede tomar su lugar.
    secret: [u8; 32],
    ip: Option<String>,
    out: mpsc::UnboundedSender<Outgoing>,
    pending: Mutex<HashMap<u32, Sink>>,
    next: AtomicU32,
}

impl Conn {
    /// Corta todo lo que estaba esperando: el teléfono ve el corte, no una respuesta a medias que parece entera.
    fn fail_pending(&self) {
        for (_, sink) in self.pending.lock().unwrap().drain() {
            let _ = sink.try_send(Err(io::Error::new(
                io::ErrorKind::ConnectionAborted,
                "la PC se desconectó",
            )));
        }
    }
}

struct Hub {
    config: Config,
    conns: Mutex<HashMap<String, Arc<Conn>>>,
    generation: AtomicU64,
    /// Los bytes libres para pedidos, entre todas las PCs.
    room: Arc<Semaphore>,
}

/// Un `pc_id` son 16 bytes en hex (`daimon_relay::pc_id_of`).
fn is_pc_id(id: &str) -> bool {
    id.len() == 32 && id.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
}

impl Hub {
    /// Si esta PC puede entrar. Una anotada entra con su secreto; con el relevo abierto, cualquiera entra mientras
    /// haya lugar, y si su id ya está conectado tiene que traer el mismo secreto. Quien tomara el id de una PC
    /// apagada no podría leer nada (los pedidos van cifrados con la llave de la PC): sólo dejaría sin contestar.
    fn admit(
        &self,
        conns: &HashMap<String, Arc<Conn>>,
        pc_id: &str,
        secret: &[u8; 32],
        ip: Option<&str>,
    ) -> Result<(), (StatusCode, &'static str)> {
        let unauthorized = Err((StatusCode::UNAUTHORIZED, "unauthorized"));
        if let Some(expected) = self.config.pcs.get(pc_id) {
            return if same(expected, secret) {
                Ok(())
            } else {
                unauthorized
            };
        }
        if !self.config.open || !is_pc_id(pc_id) {
            return unauthorized;
        }
        if let Some(conn) = conns.get(pc_id) {
            return if same(&conn.secret, secret) {
                Ok(())
            } else {
                unauthorized
            };
        }
        let limits = self.config.limits;
        let from_ip = |ip: &str| {
            conns
                .values()
                .filter(|c| c.ip.as_deref() == Some(ip))
                .count()
        };
        if conns.len() >= limits.pcs || ip.is_some_and(|ip| from_ip(ip) >= limits.pcs_per_ip) {
            return Err((StatusCode::SERVICE_UNAVAILABLE, "full"));
        }
        Ok(())
    }
}

pub fn app(config: Config) -> Router {
    let hub = Arc::new(Hub {
        room: Arc::new(Semaphore::new(config.limits.bytes)),
        config,
        conns: Mutex::new(HashMap::new()),
        generation: AtomicU64::new(0),
    });
    Router::new()
        .route("/health", get(health))
        .route("/v1/relay/pc", get(pc_socket))
        .route("/v1/relay/:pc_id", post(phone_request))
        .with_state(hub)
}

pub async fn serve(listener: tokio::net::TcpListener, config: Config) {
    axum::serve(listener, app(config))
        .await
        .expect("el servidor del relevo se cayó");
}

async fn health(State(hub): State<Arc<Hub>>) -> Json<serde_json::Value> {
    let pcs = hub.conns.lock().unwrap().len();
    Json(serde_json::json!({ "ok": true, "pcs": pcs }))
}

fn error(status: StatusCode, code: &str) -> Response {
    (status, Json(serde_json::json!({ "error": code }))).into_response()
}

/// Compara sin cortar en el primer byte distinto.
fn same(a: &[u8; 32], b: &[u8; 32]) -> bool {
    a.iter().zip(b).fold(0u8, |acc, (x, y)| acc | (x ^ y)) == 0
}

async fn pc_socket(
    State(hub): State<Arc<Hub>>,
    headers: HeaderMap,
    ws: WebSocketUpgrade,
) -> Response {
    let header = |name: &str| {
        headers
            .get(name)
            .and_then(|v| v.to_str().ok())
            .unwrap_or("")
            .to_string()
    };
    let (pc_id, secret) = (header("x-relay-pc"), header("x-relay-secret"));
    let given: [u8; 32] = Sha256::digest(secret.as_bytes()).into();
    let ip = hub
        .config
        .ip_header
        .as_deref()
        .map(header)
        .filter(|ip| !ip.is_empty());
    let admitted = hub.admit(&hub.conns.lock().unwrap(), &pc_id, &given, ip.as_deref());
    match admitted {
        Ok(()) => ws
            .max_message_size(MAX_FRAME)
            .on_upgrade(move |socket| run_pc(hub, pc_id, given, ip, socket)),
        Err((status, code)) => {
            // El id llega de afuera: en el registro sólo si tiene forma de id.
            let shown = if is_pc_id(&pc_id) {
                &pc_id
            } else {
                "sin id válido"
            };
            log::warn!("relevo: conexión rechazada ({code}) para la PC {shown}");
            error(status, code)
        }
    }
}

async fn run_pc(
    hub: Arc<Hub>,
    pc_id: String,
    secret: [u8; 32],
    ip: Option<String>,
    socket: WebSocket,
) {
    let (mut sink, mut stream) = socket.split();
    let (out, mut outgoing) = mpsc::unbounded_channel::<Outgoing>();
    let generation = hub.generation.fetch_add(1, Ordering::Relaxed);
    let conn = Arc::new(Conn {
        generation,
        secret,
        ip,
        out,
        pending: Mutex::new(HashMap::new()),
        next: AtomicU32::new(1),
    });
    let old = {
        let mut conns = hub.conns.lock().unwrap();
        // Otra vez, ya con el lugar tomado: dos que llegan juntas pasaban las dos la primera pregunta.
        if let Err((_, code)) = hub.admit(&conns, &pc_id, &secret, conn.ip.as_deref()) {
            log::warn!("relevo: conexión rechazada ({code}) para la PC {pc_id}");
            return;
        }
        conns.insert(pc_id.clone(), conn.clone())
    };
    if let Some(old) = old {
        old.fail_pending();
    }
    log::info!("relevo: PC {pc_id} conectada");
    let ping_every = hub.config.ping;
    let writer = tokio::spawn(async move {
        let mut ping = tokio::time::interval(ping_every);
        loop {
            tokio::select! {
                frame = outgoing.recv() => match frame {
                    Some((frame, _room)) => if sink.send(Message::Binary(frame)).await.is_err() { break },
                    None => break,
                },
                _ = ping.tick() => if sink.send(Message::Ping(Vec::new())).await.is_err() { break },
            }
        }
    });
    let silence = hub.config.pc_silence();
    loop {
        let message = match tokio::time::timeout(silence, stream.next()).await {
            Ok(Some(Ok(message))) => message,
            Ok(_) => break,
            Err(_) => {
                log::info!("relevo: PC {pc_id} en silencio, se la da por ida");
                break;
            }
        };
        let Message::Binary(data) = message else {
            continue;
        };
        let Ok((kind, req_id, payload)) = decode_ws(&data) else {
            continue;
        };
        let sink = conn.pending.lock().unwrap().get(&req_id).cloned();
        match (kind, sink) {
            (KIND_DATA, Some(sink)) => {
                if sink
                    .send(Ok(Bytes::copy_from_slice(payload)))
                    .await
                    .is_err()
                {
                    conn.pending.lock().unwrap().remove(&req_id);
                    let _ = conn.out.send((encode_ws(KIND_CANCEL, req_id, b""), None));
                }
            }
            (KIND_END, Some(_)) => {
                conn.pending.lock().unwrap().remove(&req_id);
            }
            _ => {}
        }
    }
    conn.fail_pending();
    writer.abort();
    let mut conns = hub.conns.lock().unwrap();
    if conns
        .get(&pc_id)
        .is_some_and(|c| c.generation == generation)
    {
        conns.remove(&pc_id);
    }
    log::info!("relevo: PC {pc_id} desconectada");
}

/// Si el teléfono se va o el pedido queda en silencio, la PC deja de mandar.
struct Pending {
    conn: Arc<Conn>,
    req_id: u32,
    done: bool,
}

impl Drop for Pending {
    fn drop(&mut self) {
        if !self.done
            && self
                .conn
                .pending
                .lock()
                .unwrap()
                .remove(&self.req_id)
                .is_some()
        {
            let _ = self
                .conn
                .out
                .send((encode_ws(KIND_CANCEL, self.req_id, b""), None));
        }
    }
}

/// Lee un pedido como el marco que sale a la PC, con el encabezado en blanco. El lugar se aparta a medida que
/// llega: apartar de entrada lo que se declara dejaba que cuatro subidas quietas ocuparan todo el servidor. Y va
/// directo al marco, sin otra copia: el tope es de memoria de verdad.
async fn read_frame(
    body: Body,
    declared: usize,
    room: &Arc<Semaphore>,
) -> Result<(Vec<u8>, OwnedSemaphorePermit), (StatusCode, &'static str)> {
    let full = (StatusCode::TOO_MANY_REQUESTS, "too_many");
    let mut held = room.clone().try_acquire_many_owned(0).map_err(|_| full)?;
    let mut frame = Vec::with_capacity(FRAME_HEAD + declared);
    frame.resize(FRAME_HEAD, 0);
    let mut stream = body.into_data_stream();
    loop {
        let chunk = match tokio::time::timeout(BODY_IDLE, stream.next()).await {
            Ok(Some(Ok(chunk))) => chunk,
            Ok(None) => return Ok((frame, held)),
            Ok(Some(Err(_))) => return Err((StatusCode::BAD_REQUEST, "cut")),
            Err(_) => return Err((StatusCode::REQUEST_TIMEOUT, "too_slow")),
        };
        if frame.len() - FRAME_HEAD + chunk.len() > MAX_BODY {
            return Err((StatusCode::PAYLOAD_TOO_LARGE, "too_big"));
        }
        held.merge(
            room.clone()
                .try_acquire_many_owned(chunk.len() as u32)
                .map_err(|_| full)?,
        );
        frame.extend_from_slice(&chunk);
    }
}

async fn phone_request(
    State(hub): State<Arc<Hub>>,
    Path(pc_id): Path<String>,
    request: Request,
) -> Response {
    let known = hub.config.pcs.contains_key(&pc_id) || (hub.config.open && is_pc_id(&pc_id));
    if !known {
        return error(StatusCode::NOT_FOUND, "unknown_pc");
    }
    let Some(conn) = hub.conns.lock().unwrap().get(&pc_id).cloned() else {
        return error(StatusCode::SERVICE_UNAVAILABLE, "pc_offline");
    };
    let declared = request
        .headers()
        .get("content-length")
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.parse::<usize>().ok())
        .unwrap_or(0);
    if declared > MAX_BODY {
        return error(StatusCode::PAYLOAD_TOO_LARGE, "too_big");
    }
    // Si de entrada no hay lugar se dice ya, sin hacer subir nada.
    if declared > hub.room.available_permits() {
        return error(StatusCode::TOO_MANY_REQUESTS, "too_many");
    }
    let reading = read_frame(request.into_body(), declared, &hub.room);
    let (mut frame, room) = match tokio::time::timeout(BODY_TIMEOUT, reading).await {
        Ok(Ok(read)) => read,
        Ok(Err((status, code))) => return error(status, code),
        Err(_) => return error(StatusCode::REQUEST_TIMEOUT, "too_slow"),
    };
    let (sink, receiver) = mpsc::channel(16);
    let req_id = {
        let mut pending = conn.pending.lock().unwrap();
        if pending.len() >= MAX_PENDING {
            return error(StatusCode::TOO_MANY_REQUESTS, "too_many");
        }
        let req_id = conn.next.fetch_add(1, Ordering::Relaxed);
        pending.insert(req_id, sink);
        req_id
    };
    log::info!(
        "relevo: pedido {req_id} a la PC {pc_id} ({} B)",
        frame.len() - FRAME_HEAD
    );
    frame[..FRAME_HEAD].copy_from_slice(&encode_ws(KIND_OPEN, req_id, b""));
    if conn.out.send((frame, Some(room))).is_err() {
        conn.pending.lock().unwrap().remove(&req_id);
        return error(StatusCode::SERVICE_UNAVAILABLE, "pc_offline");
    }
    let idle = hub.config.idle;
    let state = (
        receiver,
        Pending {
            conn,
            req_id,
            done: false,
        },
    );
    let stream = futures_util::stream::unfold(Some(state), move |state| async move {
        let (mut receiver, mut pending) = state?;
        match tokio::time::timeout(idle, receiver.recv()).await {
            Ok(Some(Ok(bytes))) => Some((Ok(bytes), Some((receiver, pending)))),
            Ok(Some(Err(err))) => Some((Err(err), None)),
            Ok(None) => {
                pending.done = true;
                None
            }
            Err(_) => {
                log::info!("relevo: pedido {} sin datos; se cancela", pending.req_id);
                Some((
                    Err(io::Error::new(io::ErrorKind::TimedOut, "la PC no contestó")),
                    None,
                ))
            }
        }
    });
    Response::builder()
        .header("content-type", "application/octet-stream")
        .header("cache-control", "no-store")
        .body(Body::from_stream(stream))
        .expect("una respuesta con cabeceras fijas")
}
