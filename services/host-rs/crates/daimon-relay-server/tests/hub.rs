//! El servidor del relevo con una PC de mentira por WebSocket y el teléfono por HTTP.

use std::sync::{Mutex, OnceLock};
use std::time::Duration;

use daimon_relay::{KIND_DATA, KIND_END, KIND_OPEN, decode_ws, encode_ws};
use daimon_relay_server::{Config, Limits, serve};
use futures_util::{SinkExt, StreamExt};
use sha2::{Digest, Sha256};
use tokio_tungstenite::tungstenite::Message;
use tokio_tungstenite::tungstenite::client::IntoClientRequest;

const PC: &str = "1a92f23852dc908d97316a3b13578281";
const SECRET: &str = "secreto-de-la-pc";

/// Todo lo que el servidor escribe en el registro, para ver que nunca entra un cuerpo.
static LOGS: OnceLock<Mutex<Vec<String>>> = OnceLock::new();
struct Capture;
impl log::Log for Capture {
    fn enabled(&self, _: &log::Metadata) -> bool {
        true
    }
    fn log(&self, record: &log::Record) {
        // Lo que escribe el relevo. Las librerías (tungstenite, hyper) en «trace» vuelcan los bytes: en producción
        // quedan en «warn» (`main.rs`).
        if !record.target().starts_with("daimon_relay") {
            return;
        }
        LOGS.get_or_init(Default::default)
            .lock()
            .unwrap()
            .push(record.args().to_string());
    }
    fn flush(&self) {}
}

async fn start() -> String {
    start_with_ping(Duration::from_secs(10)).await
}

async fn start_with_ping(ping: Duration) -> String {
    let _ = log::set_logger(&Capture).map(|()| log::set_max_level(log::LevelFilter::Trace));
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let hash = hex::encode(Sha256::digest(SECRET.as_bytes()));
    let config = Config::from_pcs(&format!("{PC}:{hash}"), Duration::from_millis(400))
        .unwrap()
        .with_ping(ping);
    tokio::spawn(serve(listener, config));
    format!("127.0.0.1:{}", addr.port())
}

type Ws =
    tokio_tungstenite::WebSocketStream<tokio_tungstenite::MaybeTlsStream<tokio::net::TcpStream>>;

async fn connect_pc(addr: &str, secret: &str) -> Result<Ws, u16> {
    connect_as(addr, PC, secret, "203.0.113.1").await
}

/// Espera a que el relevo tenga anotadas `n` PCs: contesta el saludo un instante antes de anotarla.
async fn registered(addr: &str, n: u64) {
    for _ in 0..200 {
        let text = reqwest::get(format!("http://{addr}/health"))
            .await
            .unwrap()
            .text()
            .await
            .unwrap();
        let health: serde_json::Value = serde_json::from_str(&text).unwrap();
        if health["pcs"].as_u64() >= Some(n) {
            return;
        }
        tokio::time::sleep(Duration::from_millis(5)).await;
    }
    panic!("el relevo no llegó a anotar {n} PCs");
}

async fn connect_as(addr: &str, pc: &str, secret: &str, ip: &str) -> Result<Ws, u16> {
    let mut req = format!("ws://{addr}/v1/relay/pc")
        .into_client_request()
        .unwrap();
    req.headers_mut().insert("x-relay-pc", pc.parse().unwrap());
    req.headers_mut().insert("x-ip", ip.parse().unwrap());
    req.headers_mut()
        .insert("x-relay-secret", secret.parse().unwrap());
    match tokio_tungstenite::connect_async(req).await {
        Ok((ws, _)) => {
            registered(addr, 1).await;
            Ok(ws)
        }
        Err(tokio_tungstenite::tungstenite::Error::Http(resp)) => Err(resp.status().as_u16()),
        Err(err) => panic!("{err}"),
    }
}

/// La PC de mentira: espera un pedido y contesta con estos marcos (y el fin, si `end`).
async fn answer(ws: &mut Ws, frames: &[&[u8]], end: bool) -> Vec<u8> {
    let opened = loop {
        match ws.next().await.unwrap().unwrap() {
            Message::Binary(data) => break data,
            _ => continue,
        }
    };
    let (kind, id, payload) = decode_ws(&opened).unwrap();
    assert_eq!(kind, KIND_OPEN);
    let payload = payload.to_vec();
    for frame in frames {
        ws.send(Message::Binary(encode_ws(KIND_DATA, id, frame)))
            .await
            .unwrap();
    }
    if end {
        ws.send(Message::Binary(encode_ws(KIND_END, id, b"")))
            .await
            .unwrap();
    }
    payload
}

async fn phone(addr: &str, pc: &str, body: &'static [u8]) -> reqwest::Response {
    reqwest::Client::new()
        .post(format!("http://{addr}/v1/relay/{pc}"))
        .body(body)
        .send()
        .await
        .unwrap()
}

#[tokio::test]
async fn reenvia_el_pedido_y_transmite_la_respuesta() {
    let addr = start().await;
    let mut ws = connect_pc(&addr, SECRET).await.unwrap();
    let pc = tokio::spawn(async move { answer(&mut ws, &[b"uno", b"dos", b"tres"], true).await });
    let resp = phone(&addr, PC, b"pedido sellado").await;
    assert_eq!(resp.status(), 200);
    assert_eq!(resp.bytes().await.unwrap().as_ref(), b"unodostres");
    assert_eq!(pc.await.unwrap(), b"pedido sellado");
}

#[tokio::test]
async fn sin_pc_conectada_da_503() {
    let addr = start().await;
    let resp = phone(&addr, PC, b"x").await;
    assert_eq!(resp.status(), 503);
    assert!(resp.text().await.unwrap().contains("pc_offline"));
}

#[tokio::test]
async fn pc_desconocida_da_404() {
    let addr = start().await;
    assert_eq!(
        phone(&addr, "ffffffffffffffffffffffffffffffff", b"x")
            .await
            .status(),
        404
    );
}

#[tokio::test]
async fn secreto_malo_da_401() {
    let addr = start().await;
    assert_eq!(connect_pc(&addr, "otro").await.err(), Some(401));
}

#[tokio::test]
async fn si_la_pc_se_cae_a_mitad_la_respuesta_corta() {
    let addr = start().await;
    let mut ws = connect_pc(&addr, SECRET).await.unwrap();
    let pc = tokio::spawn(async move {
        answer(&mut ws, &[b"uno"], false).await;
        drop(ws);
    });
    let resp = phone(&addr, PC, b"x").await;
    assert_eq!(resp.status(), 200);
    // Sin el fin, el cuerpo termina en error: el teléfono sabe que se cortó.
    let mut stream = resp.bytes_stream();
    let mut cut = false;
    while let Some(item) = tokio::time::timeout(Duration::from_secs(5), stream.next())
        .await
        .unwrap()
    {
        if item.is_err() {
            cut = true;
        }
    }
    pc.await.unwrap();
    assert!(cut, "la respuesta tenía que cortarse con error");
}

#[tokio::test]
async fn si_la_pc_no_manda_nada_se_cancela() {
    let addr = start().await;
    let mut ws = connect_pc(&addr, SECRET).await.unwrap();
    let pc = tokio::spawn(async move {
        answer(&mut ws, &[], false).await;
        // Llega el pedido de cancelar después del silencio (400 ms en la prueba).
        loop {
            if let Message::Binary(data) = ws.next().await.unwrap().unwrap() {
                return decode_ws(&data).unwrap().0;
            }
        }
    });
    let resp = phone(&addr, PC, b"x").await;
    assert!(resp.bytes().await.is_err());
    assert_eq!(pc.await.unwrap(), daimon_relay::KIND_CANCEL);
}

#[tokio::test]
async fn el_registro_no_tiene_el_cuerpo() {
    let addr = start().await;
    let mut ws = connect_pc(&addr, SECRET).await.unwrap();
    let pc = tokio::spawn(async move { answer(&mut ws, &[b"respuesta-secreta-xyz"], true).await });
    phone(&addr, PC, b"pedido-secreto-xyz")
        .await
        .bytes()
        .await
        .unwrap();
    pc.await.unwrap();
    let logs = LOGS
        .get_or_init(Default::default)
        .lock()
        .unwrap()
        .join("\n");
    assert!(logs.contains(PC), "el registro dice a qué PC fue");
    assert!(
        !logs.contains("secreto-xyz"),
        "el registro no puede tener el contenido"
    );
}

#[tokio::test]
async fn una_segunda_conexion_de_la_misma_pc_reemplaza_a_la_primera() {
    let addr = start().await;
    let _first = connect_pc(&addr, SECRET).await.unwrap();
    let mut second = connect_pc(&addr, SECRET).await.unwrap();
    let pc = tokio::spawn(async move { answer(&mut second, &[b"de la segunda"], true).await });
    assert_eq!(
        phone(&addr, PC, b"x").await.bytes().await.unwrap().as_ref(),
        b"de la segunda"
    );
    pc.await.unwrap();
}

#[tokio::test]
async fn salud() {
    let addr = start().await;
    let text = reqwest::get(format!("http://{addr}/health"))
        .await
        .unwrap()
        .text()
        .await
        .unwrap();
    assert_eq!(text, "{\"ok\":true,\"pcs\":0}");
}

#[tokio::test]
async fn una_pc_que_se_fue_sin_avisar_deja_de_estar() {
    let addr = start_with_ping(Duration::from_millis(100)).await;
    // Suspendida: la conexión sigue abierta, pero nadie la lee ni contesta los pings.
    let _dormida = connect_pc(&addr, SECRET).await.unwrap();
    tokio::time::sleep(Duration::from_millis(500)).await;
    assert_eq!(phone(&addr, PC, b"hola").await.status(), 503);
}

#[tokio::test]
async fn una_pc_quieta_que_contesta_los_pings_sigue_estando() {
    let addr = start_with_ping(Duration::from_millis(100)).await;
    let mut ws = connect_pc(&addr, SECRET).await.unwrap();
    let pc = tokio::spawn(async move { answer(&mut ws, &[b"sigo"], true).await });
    tokio::time::sleep(Duration::from_millis(600)).await;
    let resp = phone(&addr, PC, b"hola").await;
    assert_eq!(resp.status(), 200);
    assert_eq!(resp.bytes().await.unwrap().as_ref(), "sigo".as_bytes());
    pc.await.unwrap();
}

const OTHER: &str = "00000000000000000000000000000001";

/// El relevo abierto, con una PC anotada (`PC`) y topes chicos.
async fn start_open(limits: Limits) -> String {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let hash = hex::encode(Sha256::digest(SECRET.as_bytes()));
    let config = Config::from_pcs(&format!("{PC}:{hash}"), Duration::from_millis(400))
        .unwrap()
        .with_open(Some("x-ip".into()), limits);
    tokio::spawn(serve(listener, config));
    format!("127.0.0.1:{}", addr.port())
}

#[tokio::test]
async fn abierto_entra_una_pc_sin_anotar_y_contesta() {
    let addr = start_open(Limits::default()).await;
    assert_eq!(phone(&addr, OTHER, b"hola").await.status(), 503);
    let mut ws = connect_as(&addr, OTHER, "suyo", "203.0.113.1")
        .await
        .unwrap();
    let pc = tokio::spawn(async move { answer(&mut ws, &[b"hola"], true).await });
    let resp = phone(&addr, OTHER, b"pedido").await;
    assert_eq!(resp.bytes().await.unwrap().as_ref(), b"hola");
    pc.await.unwrap();
}

#[tokio::test]
async fn abierto_nadie_toma_el_lugar_de_una_pc_conectada() {
    let addr = start_open(Limits::default()).await;
    let _ws = connect_as(&addr, OTHER, "suyo", "203.0.113.1")
        .await
        .unwrap();
    let thief = connect_as(&addr, OTHER, "otro", "203.0.113.2").await;
    assert_eq!(thief.err(), Some(401));
    assert!(
        connect_as(&addr, OTHER, "suyo", "203.0.113.1")
            .await
            .is_ok()
    );
    // La anotada sigue pidiendo su secreto aunque no esté conectada.
    assert_eq!(connect_pc(&addr, "otro").await.err(), Some(401));
}

#[tokio::test]
async fn abierto_un_id_con_otra_forma_no_entra() {
    let addr = start_open(Limits::default()).await;
    for id in ["corto", "0000000000000000000000000000000G"] {
        let refused = connect_as(&addr, id, "suyo", "203.0.113.1").await;
        assert_eq!(refused.err(), Some(401), "{id}");
        assert_eq!(phone(&addr, id, b"hola").await.status(), 404);
    }
}

#[tokio::test]
async fn abierto_hay_tope_por_direccion_y_en_total_pero_la_anotada_entra() {
    let addr = start_open(Limits {
        pcs: 3,
        pcs_per_ip: 2,
        ..Limits::default()
    })
    .await;
    let id = |n: u8| format!("{n:032x}");
    let mut open = Vec::new();
    for n in 1..=2 {
        open.push(connect_as(&addr, &id(n), "s", "203.0.113.1").await.unwrap());
    }
    registered(&addr, 2).await;
    let third = connect_as(&addr, &id(3), "s", "203.0.113.1").await;
    assert_eq!(third.err(), Some(503));
    open.push(connect_as(&addr, &id(4), "s", "203.0.113.2").await.unwrap());
    registered(&addr, 3).await;
    let fourth = connect_as(&addr, &id(5), "s", "203.0.113.3").await;
    assert_eq!(fourth.err(), Some(503));
    assert!(connect_pc(&addr, SECRET).await.is_ok());
}

#[tokio::test]
async fn los_pedidos_que_no_entran_en_memoria_se_rechazan_y_el_lugar_vuelve() {
    let addr = start_open(Limits {
        bytes: 10,
        ..Limits::default()
    })
    .await;
    let mut ws = connect_pc(&addr, SECRET).await.unwrap();
    let pc = tokio::spawn(async move {
        for _ in 0..3 {
            answer(&mut ws, &[b"ok"], true).await;
        }
    });
    assert_eq!(phone(&addr, PC, b"once bytes!").await.status(), 429);
    // Uno tras otro entran todos: cada uno libera lo suyo al salir.
    for _ in 0..3 {
        let resp = phone(&addr, PC, b"ocho by.").await;
        assert_eq!(resp.status(), 200);
        resp.bytes().await.unwrap();
    }
    pc.await.unwrap();
}

#[tokio::test]
async fn una_subida_quieta_no_ocupa_el_lugar_de_los_demas() {
    use tokio::io::AsyncWriteExt;
    let addr = start_open(Limits {
        bytes: 26 * 1024 * 1024,
        ..Limits::default()
    })
    .await;
    let mut ws = connect_pc(&addr, SECRET).await.unwrap();
    let pc = tokio::spawn(async move { answer(&mut ws, &[b"ok"], true).await });
    // Dice que va a mandar 25 MB, manda dos letras y se queda.
    let mut stuck = tokio::net::TcpStream::connect(&addr).await.unwrap();
    let head = format!(
        "POST /v1/relay/{PC} HTTP/1.1\r\nHost: x\r\nContent-Length: {}\r\n\r\nho",
        25 * 1024 * 1024
    );
    stuck.write_all(head.as_bytes()).await.unwrap();
    tokio::time::sleep(Duration::from_millis(150)).await;
    let big: &'static [u8] = Box::leak(vec![7u8; 2 * 1024 * 1024].into_boxed_slice());
    assert_eq!(phone(&addr, PC, big).await.status(), 200);
    assert_eq!(pc.await.unwrap(), big);
}
