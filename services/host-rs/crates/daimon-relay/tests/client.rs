//! La PC contra el relevo de verdad (daimon-relay-server) y una puerta de mentira: el teléfono sella, la PC abre,
//! se lo pasa a la puerta y devuelve la respuesta sellada.

use std::collections::BTreeMap;
use std::sync::{Arc, Mutex};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use axum::http::{HeaderMap, StatusCode};
use axum::routing::any;
use daimon_relay::client::{ClientConfig, load_or_create_identity, registration_line, run_client};
use daimon_relay::{Request, ResponseOpener, seal_request};
use daimon_relay_server::Config;

fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap()
        .as_secs()
}

fn request(path: &str, id: &str, ts: u64) -> Request {
    let mut headers = BTreeMap::new();
    headers.insert("authorization".into(), "Bearer llave".into());
    Request {
        method: "POST".into(),
        path: path.into(),
        headers,
        body: b"hola".to_vec(),
        ts,
        id: id.into(),
    }
}

/// Lo que la puerta de mentira vio: la ruta y si vino la cabecera del relevo.
type Seen = Arc<Mutex<Vec<(String, bool, Vec<u8>)>>>;

async fn door(seen: Seen) -> String {
    let app = axum::Router::new().fallback(any(
        move |uri: axum::http::Uri, headers: HeaderMap, body: axum::body::Bytes| {
            let seen = seen.clone();
            async move {
                let via = headers.get("x-daimon-via-relay").is_some_and(|v| v == "1");
                seen.lock()
                    .unwrap()
                    .push((uri.path().to_string(), via, body.to_vec()));
                (
                    StatusCode::OK,
                    [("content-type", "text/event-stream")],
                    "data: uno\n\ndata: dos\n\n",
                )
            }
        },
    ));
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    format!("http://127.0.0.1:{port}")
}

struct Setup {
    relay: String,
    pk: [u8; 32],
    pc_id: String,
    seen: Seen,
}

async fn relay_on(listener: tokio::net::TcpListener, line: &str) -> tokio::task::JoinHandle<()> {
    let config = Config::from_pcs(line, Duration::from_secs(5)).unwrap();
    tokio::spawn(daimon_relay_server::serve(listener, config))
}

async fn setup() -> Setup {
    let dir = tempfile::tempdir().unwrap().keep();
    let identity = load_or_create_identity(&dir).unwrap();
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let relay = format!("127.0.0.1:{}", listener.local_addr().unwrap().port());
    let _relay = relay_on(listener, &registration_line(&identity)).await;
    let seen: Seen = Default::default();
    let door_url = door(seen.clone()).await;
    let pk = identity.identity.public;
    let pc_id = identity.identity.pc_id.clone();
    tokio::spawn(run_client(ClientConfig {
        relay_url: format!("ws://{relay}/v1/relay/pc"),
        identity,
        door_url,
        max_backoff: Duration::from_millis(300),
        idle_timeout: Duration::from_secs(60),
    }));
    wait_connected(&relay).await;
    Setup {
        relay,
        pk,
        pc_id,
        seen,
    }
}

async fn wait_connected(relay: &str) {
    wait_pcs(relay, 1).await;
}

async fn wait_pcs(relay: &str, pcs: u32) {
    let want = format!("\"pcs\":{pcs}");
    for _ in 0..100 {
        if let Ok(resp) = reqwest::get(format!("http://{relay}/health")).await
            && resp.text().await.unwrap_or_default().contains(&want)
        {
            return;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    panic!("el relevo no llegó a {pcs} PCs conectadas");
}

/// Manda el pedido como el teléfono y abre la respuesta: (estado, cuerpo).
async fn phone(s: &Setup, req: &Request) -> (u16, Vec<u8>) {
    let (sealed, mut opener) = seal_request(&s.pk, req);
    let resp = reqwest::Client::new()
        .post(format!("http://{}/v1/relay/{}", s.relay, s.pc_id))
        .body(sealed)
        .send()
        .await
        .unwrap();
    assert_eq!(resp.status(), 200);
    open_all(&mut opener, &resp.bytes().await.unwrap())
}

fn open_all(opener: &mut ResponseOpener, mut data: &[u8]) -> (u16, Vec<u8>) {
    let mut frames = Vec::new();
    while data.len() >= 4 {
        let len = u32::from_be_bytes(data[..4].try_into().unwrap()) as usize;
        frames.push(opener.open(&data[..4 + len]).unwrap());
        data = &data[4 + len..];
    }
    assert!(
        frames.last().is_some_and(Vec::is_empty),
        "falta el marco final"
    );
    let head: serde_json::Value = serde_json::from_slice(&frames[0]).unwrap();
    let body = frames[1..].concat();
    (head["status"].as_u64().unwrap() as u16, body)
}

#[tokio::test]
async fn la_pc_entrega_el_pedido_a_la_puerta_con_la_cabecera() {
    let s = setup().await;
    let (status, body) = phone(&s, &request("/v1/chats/a/messages", "aa", now())).await;
    assert_eq!(status, 200);
    assert_eq!(body, b"data: uno\n\ndata: dos\n\n");
    assert_eq!(
        s.seen.lock().unwrap()[0],
        ("/v1/chats/a/messages".into(), true, b"hola".to_vec())
    );
}

#[tokio::test]
async fn un_pedido_repetido_da_409() {
    let s = setup().await;
    let req = request("/v1/x", "bb", now());
    assert_eq!(phone(&s, &req).await.0, 200);
    assert_eq!(phone(&s, &req).await.0, 409);
    assert_eq!(
        s.seen.lock().unwrap().len(),
        1,
        "el repetido no llega a la puerta"
    );
}

#[tokio::test]
async fn un_pedido_viejo_da_409() {
    let s = setup().await;
    assert_eq!(phone(&s, &request("/v1/x", "cc", now() - 121)).await.0, 409);
    assert!(s.seen.lock().unwrap().is_empty());
}

/// Un intermediario TCP entre la PC y el relevo que se puede cortar de golpe, como un reinicio del servidor o un
/// corte de la red: al soltarlo mueren todas sus conexiones.
async fn cuttable_proxy(
    listen: tokio::net::TcpListener,
    target: String,
) -> tokio::task::JoinHandle<()> {
    tokio::spawn(async move {
        let mut connections = tokio::task::JoinSet::new();
        loop {
            let (mut inbound, _) = listen.accept().await.unwrap();
            let target = target.clone();
            connections.spawn(async move {
                let mut outbound = tokio::net::TcpStream::connect(target).await.unwrap();
                let _ = tokio::io::copy_bidirectional(&mut inbound, &mut outbound).await;
            });
        }
    })
}

#[tokio::test]
async fn se_reconecta_sola_si_el_relevo_se_cae() {
    let dir = tempfile::tempdir().unwrap();
    let identity = load_or_create_identity(dir.path()).unwrap();
    let relay_listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let relay = format!("127.0.0.1:{}", relay_listener.local_addr().unwrap().port());
    let _relay = relay_on(relay_listener, &registration_line(&identity)).await;
    let proxy_listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let proxy_addr = proxy_listener.local_addr().unwrap();
    let proxy = cuttable_proxy(proxy_listener, relay.clone()).await;
    let seen: Seen = Default::default();
    let pk = identity.identity.public;
    let pc_id = identity.identity.pc_id.clone();
    tokio::spawn(run_client(ClientConfig {
        relay_url: format!("ws://{proxy_addr}/v1/relay/pc"),
        identity,
        door_url: door(seen.clone()).await,
        max_backoff: Duration::from_millis(300),
        idle_timeout: Duration::from_secs(60),
    }));
    wait_pcs(&relay, 1).await;
    proxy.abort();
    wait_pcs(&relay, 0).await;
    let listener = loop {
        match tokio::net::TcpListener::bind(proxy_addr).await {
            Ok(l) => break l,
            Err(_) => tokio::time::sleep(Duration::from_millis(50)).await,
        }
    };
    let _proxy = cuttable_proxy(listener, relay.clone()).await;
    wait_pcs(&relay, 1).await;
    let s = Setup {
        relay,
        pk,
        pc_id,
        seen,
    };
    assert_eq!(phone(&s, &request("/v1/x", "dd", now())).await.0, 200);
}

#[test]
fn la_identidad_se_crea_una_vez_y_con_0600() {
    use std::os::unix::fs::PermissionsExt;
    let dir = tempfile::tempdir().unwrap();
    let first = load_or_create_identity(dir.path()).unwrap();
    let second = load_or_create_identity(dir.path()).unwrap();
    assert_eq!(first.identity.pc_id, second.identity.pc_id);
    assert_eq!(first.relay_secret, second.relay_secret);
    let mode = std::fs::metadata(dir.path().join("relay/identity.json"))
        .unwrap()
        .permissions()
        .mode();
    assert_eq!(mode & 0o777, 0o600);
    let line = registration_line(&first);
    assert!(line.starts_with(&format!("{}:", first.identity.pc_id)));
    assert!(
        !line.contains(&first.relay_secret),
        "la línea no lleva el secreto"
    );
}

/// 20/12: el relevo dejó de hablar (la conexión quedó muerta sin cerrarse) y la PC se quedó
/// esperando para siempre: los pedidos del teléfono se perdían y no se reconectaba nunca.
/// Un relevo mudo que acepta y no manda nada, ni siquiera ping: la PC tiene que volver sola.
#[tokio::test]
async fn se_reconecta_si_el_relevo_queda_mudo() {
    use std::sync::atomic::{AtomicUsize, Ordering};
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let connections = Arc::new(AtomicUsize::new(0));
    let counter = connections.clone();
    tokio::spawn(async move {
        let mut mute = Vec::new();
        loop {
            let (tcp, _) = listener.accept().await.unwrap();
            if let Ok(ws) = tokio_tungstenite::accept_async(tcp).await {
                counter.fetch_add(1, Ordering::SeqCst);
                mute.push(ws); // abierta y callada
            }
        }
    });
    let dir = tempfile::tempdir().unwrap();
    tokio::spawn(run_client(ClientConfig {
        relay_url: format!("ws://{addr}/v1/relay/pc"),
        identity: load_or_create_identity(dir.path()).unwrap(),
        door_url: "http://127.0.0.1:9".into(),
        max_backoff: Duration::from_millis(100),
        idle_timeout: Duration::from_millis(300),
    }));
    tokio::time::sleep(Duration::from_secs(2)).await;
    assert!(
        connections.load(Ordering::SeqCst) >= 2,
        "la PC se quedó colgada de un relevo mudo ({} conexiones)",
        connections.load(Ordering::SeqCst)
    );
}

/// La espera nunca volvía a cero: después de unos cortes, la PC tardaba siempre un minuto en volver.
#[tokio::test]
async fn tras_una_conexion_que_duro_no_espera_de_mas() {
    use std::sync::atomic::{AtomicUsize, Ordering};
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let connections = Arc::new(AtomicUsize::new(0));
    let counter = connections.clone();
    tokio::spawn(async move {
        let mut mute = Vec::new();
        loop {
            let (tcp, _) = listener.accept().await.unwrap();
            if let Ok(ws) = tokio_tungstenite::accept_async(tcp).await {
                counter.fetch_add(1, Ordering::SeqCst);
                mute.push(ws); // abierta y callada
            }
        }
    });
    let dir = tempfile::tempdir().unwrap();
    tokio::spawn(run_client(ClientConfig {
        relay_url: format!("ws://{addr}/v1/relay/pc"),
        identity: load_or_create_identity(dir.path()).unwrap(),
        door_url: "http://127.0.0.1:9".into(),
        max_backoff: Duration::from_secs(60),
        idle_timeout: Duration::from_millis(100),
    }));
    tokio::time::sleep(Duration::from_secs(3)).await;
    assert!(
        connections.load(Ordering::SeqCst) >= 6,
        "cada corte la hacía esperar el doble que el anterior ({} conexiones)",
        connections.load(Ordering::SeqCst)
    );
}
