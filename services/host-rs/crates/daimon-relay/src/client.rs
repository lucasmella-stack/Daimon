//! La PC sale sola al relevo (etapa 1): abre un WebSocket hacia afuera, abre cada
//! pedido sellado del teléfono, se lo pasa a la puerta del teléfono (:8190) como si viniera de casa y devuelve la
//! respuesta sellada trozo a trozo. La puerta decide qué se puede, igual que en casa.

use std::collections::{BTreeMap, HashMap};
use std::path::Path;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use base64::Engine as _;
use futures_util::{SinkExt, StreamExt};
use rand_core::{OsRng, RngCore};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use tokio::sync::mpsc;
use tokio_tungstenite::tungstenite::Message;
use tokio_tungstenite::tungstenite::client::IntoClientRequest;

use crate::{
    Identity, KIND_CANCEL, KIND_DATA, KIND_END, KIND_OPEN, ResponseSealer, decode_ws, encode_ws,
    open_request,
};

/// Un pedido sellado hace más de esto (o para dentro de más de esto) se rechaza.
const MAX_SKEW_SECS: u64 = 120;
/// Cuánto se recuerdan los ids ya vistos: más que la ventana de arriba, por las dudas.
const SEEN_FOR: Duration = Duration::from_secs(300);
/// Cabecera que la puerta ve en lo que llega por el relevo.
pub const VIA_RELAY_HEADER: &str = "x-daimon-via-relay";

/// Lo que la PC guarda en `<datos>/relay/identity.json` (0600).
pub struct StoredIdentity {
    pub identity: Identity,
    /// El secreto con que la PC entra al relevo. El relevo guarda sólo su SHA-256.
    pub relay_secret: String,
}

#[derive(Serialize, Deserialize)]
struct IdentityFile {
    pc_id: String,
    public_key: String,
    secret_key: String,
    relay_secret: String,
}

fn b64d(text: &str) -> Option<Vec<u8>> {
    base64::engine::general_purpose::STANDARD.decode(text).ok()
}

/// Lee la identidad de la PC, o la crea la primera vez.
pub fn load_or_create_identity(dir: &Path) -> std::io::Result<StoredIdentity> {
    let path = dir.join("relay").join("identity.json");
    if let Ok(raw) = std::fs::read(&path) {
        let file: IdentityFile = serde_json::from_slice(&raw).map_err(std::io::Error::other)?;
        let secret: [u8; 32] = b64d(&file.secret_key)
            .and_then(|s| s.try_into().ok())
            .ok_or_else(|| std::io::Error::other("identity.json: secret_key no son 32 bytes"))?;
        return Ok(StoredIdentity {
            identity: Identity::from_secret(secret),
            relay_secret: file.relay_secret,
        });
    }
    let identity = Identity::generate();
    let mut secret = [0u8; 32];
    OsRng.fill_bytes(&mut secret);
    let stored = StoredIdentity {
        identity,
        relay_secret: hex::encode(secret),
    };
    let file = IdentityFile {
        pc_id: stored.identity.pc_id.clone(),
        public_key: crate::b64(&stored.identity.public),
        secret_key: crate::b64(&stored.identity.secret),
        relay_secret: stored.relay_secret.clone(),
    };
    std::fs::create_dir_all(path.parent().expect("relay/"))?;
    write_private(
        &path,
        &serde_json::to_vec_pretty(&file).map_err(std::io::Error::other)?,
    )?;
    Ok(stored)
}

fn write_private(path: &Path, bytes: &[u8]) -> std::io::Result<()> {
    use std::io::Write as _;
    #[cfg(unix)]
    use std::os::unix::fs::OpenOptionsExt as _;
    let mut options = std::fs::OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    options.mode(0o600);
    options.open(path)?.write_all(bytes)
}

/// La línea para `RELAY_PCS` en el servidor: `<pc_id>:<sha256 hex del secreto>`. El secreto no sale de la PC.
pub fn registration_line(stored: &StoredIdentity) -> String {
    format!(
        "{}:{}",
        stored.identity.pc_id,
        hex::encode(Sha256::digest(stored.relay_secret.as_bytes()))
    )
}

pub struct ClientConfig {
    /// `wss://relevo.daimon.soy/v1/relay/pc`.
    pub relay_url: String,
    pub identity: StoredIdentity,
    /// La puerta del teléfono: `http://127.0.0.1:8190`.
    pub door_url: String,
    /// Tope de la espera entre reconexiones (15 s en la PC).
    pub max_backoff: Duration,
    /// Silencio máximo del relevo antes de dar la conexión por muerta. El relevo manda ping cada
    /// 10 s: si pasa esto sin oír nada, la línea quedó muerta sin cerrarse y hay que reconectar.
    pub idle_timeout: Duration,
}

/// Ids ya vistos, para que nadie pueda repetir un pedido grabado.
#[derive(Default)]
struct Seen(Mutex<HashMap<String, Instant>>);

impl Seen {
    /// `true` si es nuevo (y queda anotado).
    fn first_time(&self, id: &str) -> bool {
        let mut seen = self.0.lock().unwrap();
        let now = Instant::now();
        seen.retain(|_, at| now.duration_since(*at) < SEEN_FOR);
        seen.insert(id.to_string(), now).is_none()
    }
}

fn unix_now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

const FIRST_BACKOFF: Duration = Duration::from_millis(250);

/// Se conecta y no termina nunca: si el relevo se cae, espera (cada vez más, hasta `max_backoff`) y vuelve.
/// Después de una conexión que duró se empieza de nuevo por la espera corta.
pub async fn run_client(config: ClientConfig) {
    let config = Arc::new(config);
    let seen = Arc::new(Seen::default());
    let http = reqwest::Client::builder().build().expect("cliente HTTP");
    let mut backoff = FIRST_BACKOFF;
    loop {
        let started = Instant::now();
        let err = connect_once(&config, &seen, &http).await;
        log::warn!("relevo: {err}");
        if started.elapsed() >= config.idle_timeout {
            backoff = FIRST_BACKOFF;
        }
        tokio::time::sleep(backoff).await;
        backoff = (backoff * 2).min(config.max_backoff);
    }
}

/// Atiende una conexión hasta que se corta; devuelve por qué.
async fn connect_once(
    config: &Arc<ClientConfig>,
    seen: &Arc<Seen>,
    http: &reqwest::Client,
) -> String {
    match serve_connection(config, seen, http).await {
        Ok(()) => "el relevo cerró la conexión".into(),
        Err(err) => err,
    }
}

async fn serve_connection(
    config: &Arc<ClientConfig>,
    seen: &Arc<Seen>,
    http: &reqwest::Client,
) -> Result<(), String> {
    let mut request = config
        .relay_url
        .as_str()
        .into_client_request()
        .map_err(|e| e.to_string())?;
    let headers = request.headers_mut();
    headers.insert(
        "x-relay-pc",
        config
            .identity
            .identity
            .pc_id
            .parse()
            .map_err(|_| "pc_id")?,
    );
    headers.insert(
        "x-relay-secret",
        config
            .identity
            .relay_secret
            .parse()
            .map_err(|_| "secreto")?,
    );
    let (socket, _) = tokio_tungstenite::connect_async(request)
        .await
        .map_err(|e| format!("no conecta: {e}"))?;
    log::info!("relevo: conectado como {}", config.identity.identity.pc_id);
    let (mut sink, mut stream) = socket.split();
    let (out, mut outgoing) = mpsc::unbounded_channel::<Message>();
    let writer = tokio::spawn(async move {
        while let Some(message) = outgoing.recv().await {
            if sink.send(message).await.is_err() {
                break;
            }
        }
    });
    let mut running: HashMap<u32, tokio::task::AbortHandle> = HashMap::new();
    loop {
        // Sin esto, una línea muerta que nadie cerró deja a la PC esperando para siempre.
        let Ok(next) = tokio::time::timeout(config.idle_timeout, stream.next()).await else {
            for handle in running.values() {
                handle.abort();
            }
            writer.abort();
            return Err("el relevo dejó de contestar: reconecto".into());
        };
        let Some(message) = next else { break };
        let data = match message.map_err(|e| e.to_string())? {
            Message::Binary(data) => data,
            Message::Ping(payload) => {
                let _ = out.send(Message::Pong(payload));
                continue;
            }
            Message::Close(_) => break,
            _ => continue,
        };
        let Ok((kind, req_id, payload)) = decode_ws(&data) else {
            continue;
        };
        running.retain(|_, handle| !handle.is_finished());
        match kind {
            KIND_OPEN => {
                let task = tokio::spawn(serve_one(
                    config.clone(),
                    seen.clone(),
                    http.clone(),
                    out.clone(),
                    req_id,
                    payload.to_vec(),
                ));
                running.insert(req_id, task.abort_handle());
            }
            KIND_CANCEL => {
                if let Some(handle) = running.remove(&req_id) {
                    handle.abort();
                }
            }
            _ => {}
        }
    }
    for handle in running.values() {
        handle.abort();
    }
    writer.abort();
    Ok(())
}

fn send_frame(
    out: &mpsc::UnboundedSender<Message>,
    sealer: &mut ResponseSealer,
    req_id: u32,
    chunk: &[u8],
) {
    let _ = out.send(Message::Binary(encode_ws(
        KIND_DATA,
        req_id,
        &sealer.seal(chunk),
    )));
}

fn finish(out: &mpsc::UnboundedSender<Message>, sealer: &mut ResponseSealer, req_id: u32) {
    send_frame(out, sealer, req_id, b"");
    let _ = out.send(Message::Binary(encode_ws(KIND_END, req_id, b"")));
}

fn reply(
    out: &mpsc::UnboundedSender<Message>,
    sealer: &mut ResponseSealer,
    req_id: u32,
    status: u16,
    detail: &str,
) {
    let head =
        serde_json::json!({ "status": status, "headers": { "content-type": "application/json" } });
    send_frame(out, sealer, req_id, head.to_string().as_bytes());
    send_frame(
        out,
        sealer,
        req_id,
        serde_json::json!({ "detail": detail })
            .to_string()
            .as_bytes(),
    );
    finish(out, sealer, req_id);
}

/// Cabeceras que no se pasan: las arma de nuevo reqwest, o son de este salto.
const DROP: &[&str] = &[
    "host",
    "content-length",
    "connection",
    "transfer-encoding",
    VIA_RELAY_HEADER,
];

async fn serve_one(
    config: Arc<ClientConfig>,
    seen: Arc<Seen>,
    http: reqwest::Client,
    out: mpsc::UnboundedSender<Message>,
    req_id: u32,
    sealed: Vec<u8>,
) {
    let Ok((request, mut sealer)) = open_request(&config.identity.identity, &sealed) else {
        // No se puede contestar sellado a quien no tiene la llave: se corta sin más.
        let _ = out.send(Message::Binary(encode_ws(KIND_END, req_id, b"")));
        return;
    };
    if unix_now().abs_diff(request.ts) > MAX_SKEW_SECS || !seen.first_time(&request.id) {
        reply(
            &out,
            &mut sealer,
            req_id,
            409,
            "Pedido repetido o fuera de hora: revisá el reloj del teléfono.",
        );
        return;
    }
    if !request.path.starts_with('/') {
        reply(&out, &mut sealer, req_id, 400, "Ruta mal formada.");
        return;
    }
    let Ok(method) = reqwest::Method::from_bytes(request.method.as_bytes()) else {
        reply(&out, &mut sealer, req_id, 400, "Método mal formado.");
        return;
    };
    let mut forward = http.request(method, format!("{}{}", config.door_url, request.path));
    for (name, value) in &request.headers {
        if !DROP.contains(&name.to_ascii_lowercase().as_str()) {
            forward = forward.header(name, value);
        }
    }
    let response = match forward
        .header(VIA_RELAY_HEADER, "1")
        .body(request.body)
        .send()
        .await
    {
        Ok(response) => response,
        Err(err) => {
            log::warn!("relevo: la puerta del teléfono no contestó: {err}");
            reply(
                &out,
                &mut sealer,
                req_id,
                502,
                "La puerta del teléfono está apagada en la PC.",
            );
            return;
        }
    };
    let headers: BTreeMap<String, String> = response
        .headers()
        .iter()
        .filter_map(|(k, v)| Some((k.as_str().to_string(), v.to_str().ok()?.to_string())))
        .collect();
    let head = serde_json::json!({ "status": response.status().as_u16(), "headers": headers });
    send_frame(&out, &mut sealer, req_id, head.to_string().as_bytes());
    let mut body = response.bytes_stream();
    while let Some(chunk) = body.next().await {
        match chunk {
            Ok(chunk) if !chunk.is_empty() => send_frame(&out, &mut sealer, req_id, &chunk),
            Ok(_) => {}
            Err(err) => {
                // Sin el marco final el teléfono sabe que se cortó.
                log::warn!("relevo: la respuesta de la puerta se cortó: {err}");
                let _ = out.send(Message::Binary(encode_ws(KIND_END, req_id, b"")));
                return;
            }
        }
    }
    finish(&out, &mut sealer, req_id);
}
