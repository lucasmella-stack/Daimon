//! La compuerta `X-Daimon-Key`: quién entra sin key, quién no, y por qué canales
//! puede llegar la key en un handshake WebSocket (donde el navegador NO puede
//! mandar headers custom).

use std::collections::HashMap;

use axum::body::Body;
use axum::http::{Request, StatusCode};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};

use super::{send_request, test_state};
use crate::state::AppState;

const KEY: &str = "secret-123";

fn keyed_state() -> AppState {
    let mut state = test_state();
    state.api_key = Some(KEY.to_string());
    state
}

/// Send a request with an explicit header, bypassing `send()`'s no-header path
/// — needed to exercise the `X-Daimon-Key` check from both sides.
async fn send_with_key(state: AppState, method: &str, uri: &str, key: Option<&str>) -> StatusCode {
    let mut builder = Request::builder().method(method).uri(uri);
    if let Some(k) = key {
        builder = builder.header("x-daimon-key", k);
    }
    send_request(state, builder.body(Body::empty()).unwrap())
        .await
        .status()
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn unconfigured_api_key_leaves_every_route_open() {
    // api_key: None (test_state()'s default) — today's trust-the-LAN behavior,
    // must not regress for anyone who hasn't generated a key yet.
    let status = send_with_key(test_state(), "GET", "/v1/spores/registry", None).await;
    assert_eq!(status, StatusCode::OK);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn configured_api_key_rejects_missing_header() {
    let status = send_with_key(keyed_state(), "GET", "/v1/spores/registry", None).await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn configured_api_key_rejects_wrong_key() {
    let status = send_with_key(
        keyed_state(),
        "GET",
        "/v1/spores/registry",
        Some("wrong-key"),
    )
    .await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn configured_api_key_accepts_matching_key() {
    let status = send_with_key(keyed_state(), "GET", "/v1/spores/registry", Some(KEY)).await;
    assert_eq!(status, StatusCode::OK);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn health_stays_open_even_with_a_configured_key() {
    // /health is a harmless status probe — exempt by design (see auth.rs).
    let status = send_with_key(keyed_state(), "GET", "/health", None).await;
    assert_eq!(status, StatusCode::OK);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn account_bootstrap_stays_open_even_with_a_configured_key() {
    let status = send_with_key(keyed_state(), "GET", "/api/auth/config", None).await;
    assert_ne!(status, StatusCode::UNAUTHORIZED);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn dot_segments_cannot_smuggle_past_the_bootstrap_exemption() {
    // `/api/auth/*` está exento para el bootstrap de la cuenta, pero la exención
    // mira la ruta CRUDA. Aguas abajo `Path<String>` decodifica `%2e` y `url`
    // colapsa los dot-segments al armar la URL del proxy, así que
    // `/api/auth/%2e%2e/%2e%2e/v1/editor/terminal` pasaba sin key y Python
    // recibía `/v1/editor/terminal` por loopback: con `DAIMON_API_KEY` puesta y
    // bind a LAN, cualquiera ejecutaba comandos sin autenticarse (issue #175).
    for uri in [
        "/api/auth/%2e%2e/%2e%2e/v1/editor/terminal",
        "/api/auth/%2E%2E/%2E%2E/v1/editor/terminal",
        "/api/auth/../v1/editor/terminal",
        "/api/auth/..%2f..%2fv1/editor/terminal",
    ] {
        let status = send_with_key(keyed_state(), "POST", uri, None).await;
        assert_eq!(status, StatusCode::UNAUTHORIZED, "{uri}");
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn the_catch_all_proxy_is_behind_the_key() {
    // Todo lo que no matchea una ruta nativa se proxea a host-python. Si el
    // catch-all quedara exento, TODA la API de python quedaría abierta.
    let status = send_with_key(keyed_state(), "GET", "/v1/chat/completions", None).await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);
}

// ─── Loopback exemption ──────────────────────────────────────────────────────
//
// La key protege al host de la red (tailnet/LAN); a los clientes de la propia
// máquina los distingue el peer TCP + el header `Origin` (ver auth.rs). Los
// `oneshot` de arriba no insertan `ConnectInfo`, así que ahí la exención nunca
// aplica — estos tests lo insertan a mano, como hace `axum::serve` en vivo.

async fn send_from_peer(
    state: AppState,
    peer: &str,
    origin: Option<&str>,
    key: Option<&str>,
) -> StatusCode {
    let mut builder = Request::builder().method("GET").uri("/v1/spores/registry");
    if let Some(o) = origin {
        builder = builder.header("origin", o);
    }
    if let Some(k) = key {
        builder = builder.header("x-daimon-key", k);
    }
    builder = builder.extension(axum::extract::ConnectInfo(
        peer.parse::<std::net::SocketAddr>().unwrap(),
    ));
    send_request(state, builder.body(Body::empty()).unwrap())
        .await
        .status()
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn loopback_peer_without_origin_passes_without_key() {
    // curl / scripts / la app nativa: procesos locales del mismo usuario.
    let status = send_from_peer(keyed_state(), "127.0.0.1:40000", None, None).await;
    assert_eq!(status, StatusCode::OK);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn loopback_peer_with_trusted_origin_passes_without_key() {
    // La app de escritorio en Linux: webview WebKitGTK, esquema tauri://.
    let status = send_from_peer(
        keyed_state(),
        "127.0.0.1:40000",
        Some("tauri://localhost"),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn loopback_peer_with_foreign_origin_still_needs_key() {
    // El atacante real de 127.0.0.1: una página cualquiera abierta en un
    // navegador local puede disparar fetch/WS contra el host, pero su Origin
    // la delata y no puede falsificarlo.
    let status = send_from_peer(
        keyed_state(),
        "127.0.0.1:40000",
        Some("https://evil.example"),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn remote_peer_still_needs_key() {
    // Un peer de tailnet (100.64.0.0/10) no es loopback: key obligatoria,
    // exactamente el comportamiento pre-exención.
    let status = send_from_peer(keyed_state(), "100.64.0.7:40000", None, None).await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);
}

// ─── Lo que NO es local aunque llegue por loopback ───────────────────────────

async fn send_local(origin: Option<&str>, host: Option<&str>, key: Option<&str>) -> StatusCode {
    let mut builder = Request::builder().method("GET").uri("/v1/spores/registry");
    if let Some(o) = origin {
        builder = builder.header("origin", o);
    }
    if let Some(h) = host {
        builder = builder.header("host", h);
    }
    if let Some(k) = key {
        builder = builder.header("x-daimon-key", k);
    }
    builder = builder.extension(axum::extract::ConnectInfo(
        "127.0.0.1:40000".parse::<std::net::SocketAddr>().unwrap(),
    ));
    send_request(keyed_state(), builder.body(Body::empty()).unwrap())
        .await
        .status()
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_tailnet_page_in_the_local_browser_still_needs_the_key() {
    // `*.ts.net` lo publica cualquiera (Tailscale Funnel): abierta en el
    // navegador de esta máquina llega por loopback. Sin la key no pasa — antes
    // pasaba, y de ahí a `/ws/pty`, que es un shell.
    for origin in [
        "https://maquina.tail1234.ts.net",
        "https://x.otro.ts.net:8443",
    ] {
        assert_eq!(
            send_local(Some(origin), None, None).await,
            StatusCode::UNAUTHORIZED,
            "{origin}"
        );
        // Con la key sí: un cliente legítimo por tailnet la manda siempre.
        assert_eq!(
            send_local(Some(origin), None, Some(KEY)).await,
            StatusCode::OK
        );
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_rebound_hostname_does_not_get_the_loopback_exemption() {
    // DNS rebinding: el dominio hostil apunta a 127.0.0.1 y sus pedidos quedan
    // same-origin, sin `Origin`. El `Host` lo delata.
    for host in [
        "evil.example",
        "evil.example:8180",
        "maquina.tail1234.ts.net",
    ] {
        assert_eq!(
            send_local(None, Some(host), None).await,
            StatusCode::UNAUTHORIZED,
            "{host}"
        );
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn local_hostnames_keep_the_loopback_exemption() {
    for host in [
        "127.0.0.1:8180",
        "localhost:8180",
        "[::1]:8180",
        "daimon.localhost",
        "LOCALHOST:8180",
    ] {
        assert_eq!(
            send_local(None, Some(host), None).await,
            StatusCode::OK,
            "{host}"
        );
    }
}

// ─── CORS preflight ──────────────────────────────────────────────────────────

/// El preflight del navegador (OPTIONS) NUNCA lleva headers custom: no puede
/// llevar `X-Daimon-Key`. Si la capa de auth corre por fuera del CORS, el
/// preflight se come un 401 y el navegador cancela la request real — con la key
/// seteada, eso rompe TODA llamada cross-origin (WebView de Capacitor, el shell
/// en :5273, cualquier host `*.ts.net`). El orden de las capas en `main.rs` es
/// lo único que lo evita.
fn preflight(uri: &str) -> Request<Body> {
    Request::builder()
        .method("OPTIONS")
        .uri(uri)
        .header("origin", "http://localhost:5173")
        .header("access-control-request-method", "GET")
        .header("access-control-request-headers", "x-daimon-key")
        .body(Body::empty())
        .unwrap()
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn cors_preflight_is_answered_without_the_key() {
    let response = send_request(keyed_state(), preflight("/v1/spores/registry")).await;
    assert_ne!(
        response.status(),
        StatusCode::UNAUTHORIZED,
        "el preflight no puede pedir la key: el navegador no la manda en OPTIONS"
    );
    assert!(response.status().is_success());
    let headers = response.headers();
    assert_eq!(
        headers
            .get("access-control-allow-origin")
            .and_then(|v| v.to_str().ok()),
        Some("http://localhost:5173")
    );
    // El header de la key tiene que estar whitelisteado, o el navegador bloquea
    // la request real aunque el preflight devuelva 200.
    let allowed = headers
        .get("access-control-allow-headers")
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .to_ascii_lowercase();
    assert!(allowed.contains("x-daimon-key"), "allow-headers: {allowed}");
}

/// El preflight de la app empaquetada (origen `tauri://localhost` hablando con
/// `http://localhost:8180`) tiene que dejar pasar `X-Daimon-Approval`: sin eso
/// el navegador bloquea el POST de aprobación de un correo y el usuario no
/// puede aprobar nunca. Es el mismo contrato que `X-Daimon-Key`, otro header.
fn approval_preflight(uri: &str) -> Request<Body> {
    Request::builder()
        .method("OPTIONS")
        .uri(uri)
        .header("origin", "tauri://localhost")
        .header("access-control-request-method", "POST")
        .header(
            "access-control-request-headers",
            "content-type,x-daimon-approval",
        )
        .body(Body::empty())
        .unwrap()
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn cors_preflight_allows_the_approval_header_from_the_packaged_app() {
    let response = send_request(
        keyed_state(),
        approval_preflight("/v1/bots/threads/t1/proposals/p1/approve"),
    )
    .await;
    assert_ne!(
        response.status(),
        StatusCode::UNAUTHORIZED,
        "el preflight no puede pedir la key"
    );
    assert!(response.status().is_success(), "{}", response.status());
    let headers = response.headers();
    assert_eq!(
        headers
            .get("access-control-allow-origin")
            .and_then(|v| v.to_str().ok()),
        Some("tauri://localhost")
    );
    let allowed = headers
        .get("access-control-allow-headers")
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .to_ascii_lowercase();
    assert!(
        allowed.contains("x-daimon-approval"),
        "allow-headers sin x-daimon-approval: {allowed}"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_rejected_request_still_carries_cors_headers() {
    // Con el CORS por fuera, el 401 sale con headers CORS y el cliente puede
    // LEER el 401. Adentro, el navegador solo veía un error opaco de CORS y era
    // imposible diagnosticar "me falta la key" desde la app.
    let request = Request::builder()
        .method("GET")
        .uri("/v1/spores/registry")
        .header("origin", "http://localhost:5173")
        .body(Body::empty())
        .unwrap();
    let response = send_request(keyed_state(), request).await;
    assert_eq!(response.status(), StatusCode::UNAUTHORIZED);
    assert!(
        response
            .headers()
            .contains_key("access-control-allow-origin"),
        "un 401 sin headers CORS es un error opaco para el navegador"
    );
}

// ─── WebSocket handshake ─────────────────────────────────────────────────────

/// Corre el handshake RFC 6455 contra un server EFÍMERO de verdad.
///
/// `oneshot` no sirve para esto: axum contesta 426 porque la extensión
/// `OnUpgrade` de hyper solo existe cuando hay una conexión real, así que sobre
/// un `oneshot` no se puede distinguir "auth me dejó pasar" de "el upgrade
/// anda". Con un socket de verdad se ve el 101 y el subprotocolo que vuelve.
///
/// Un navegador NO puede setear headers en este handshake — de ahí que la key
/// viaje por subprotocolo o query string.
async fn ws_handshake(
    state: AppState,
    path: &str,
    protocol: Option<&str>,
) -> (u16, HashMap<String, String>) {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let router = crate::build_router(state);
    let server = tokio::spawn(async move {
        let _ = axum::serve(listener, router).await;
    });

    let mut stream = TcpStream::connect(addr).await.unwrap();
    let mut request = format!(
        "GET {path} HTTP/1.1\r\nHost: {addr}\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\
         Sec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n"
    );
    if let Some(p) = protocol {
        request.push_str(&format!("Sec-WebSocket-Protocol: {p}\r\n"));
    }
    request.push_str("\r\n");
    stream.write_all(request.as_bytes()).await.unwrap();

    let mut head = Vec::new();
    let mut chunk = [0u8; 512];
    let read_head = async {
        while !head.windows(4).any(|w| w == b"\r\n\r\n") {
            match stream.read(&mut chunk).await {
                Ok(0) | Err(_) => break,
                Ok(n) => head.extend_from_slice(&chunk[..n]),
            }
        }
    };
    // Un handshake que no contesta es un bug, no una espera: cortarlo en vez de
    // colgar la suite para siempre.
    let _ = tokio::time::timeout(std::time::Duration::from_secs(10), read_head).await;
    drop(stream);
    server.abort();

    let text = String::from_utf8_lossy(&head);
    let mut lines = text.lines();
    let status = lines
        .next()
        .and_then(|l| l.split_whitespace().nth(1))
        .and_then(|c| c.parse::<u16>().ok())
        .unwrap_or(0);
    let headers = lines
        .take_while(|l| !l.is_empty())
        .filter_map(|l| l.split_once(':'))
        .map(|(k, v)| (k.trim().to_ascii_lowercase(), v.trim().to_string()))
        .collect();
    (status, headers)
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn ws_pty_upgrades_when_auth_is_disabled() {
    let (status, _) = ws_handshake(test_state(), "/ws/pty", None).await;
    assert_eq!(status, 101);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn ws_pty_rejects_a_handshake_with_no_key() {
    // Este era EL bug: con la key seteada, la terminal remota daba 401 y no había
    // forma de arreglarlo desde el cliente (la API WebSocket del navegador no
    // deja mandar `X-Daimon-Key`). Ahora sigue dando 401 —la ruta no se abrió—,
    // pero el cliente tiene dos canales por donde mandar la key.
    let (status, _) = ws_handshake(keyed_state(), "/ws/pty", None).await;
    assert_eq!(status, 401);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn ws_pty_accepts_the_key_in_the_subprotocol_and_echoes_it() {
    let (status, headers) =
        ws_handshake(keyed_state(), "/ws/pty", Some(&format!("daimon-key.{KEY}"))).await;
    assert_eq!(status, 101);
    // Sin el eco del subprotocolo en el 101, el navegador cierra el socket apenas
    // se abre: el upgrade "funciona" y la terminal igual no anda.
    assert_eq!(
        headers.get("sec-websocket-protocol").map(String::as_str),
        Some(format!("daimon-key.{KEY}").as_str())
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn ws_pty_accepts_the_key_in_the_query_param() {
    let (status, _) = ws_handshake(keyed_state(), &format!("/ws/pty?key={KEY}"), None).await;
    assert_eq!(status, 101);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn ws_pty_rejects_a_wrong_key_on_both_channels() {
    let (by_query, _) = ws_handshake(keyed_state(), "/ws/pty?key=nope", None).await;
    assert_eq!(by_query, 401);

    let (by_protocol, _) = ws_handshake(keyed_state(), "/ws/pty", Some("daimon-key.nope")).await;
    assert_eq!(by_protocol, 401);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn the_key_query_param_does_not_open_plain_http_routes() {
    // El canal por URL existe SOLO para el handshake WebSocket. Si valiera en
    // toda la API, la key terminaría en logs de proxy, en el historial y en el
    // Referer de cualquier request.
    let request = Request::builder()
        .method("GET")
        .uri(format!("/v1/spores/registry?key={KEY}"))
        .body(Body::empty())
        .unwrap();
    let status = send_request(keyed_state(), request).await.status();
    assert_eq!(status, StatusCode::UNAUTHORIZED);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn without_a_key_a_foreign_page_is_still_refused() {
    // CORS no alcanza a los WebSocket: sin esto, cualquier página abría `/ws/pty`, que es un shell.
    let from = |origin| send_from_peer(test_state(), "127.0.0.1:40000", origin, None);
    assert_eq!(from(None).await, StatusCode::OK);
    assert_eq!(from(Some("tauri://localhost")).await, StatusCode::OK);
    assert_eq!(
        from(Some("https://evil.example")).await,
        StatusCode::UNAUTHORIZED
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn opening_an_address_does_not_read_a_file() {
    let no = StatusCode::UNAUTHORIZED;
    // Con clave y sin clave: la mayoría de las instalaciones locales no la tienen.
    for (state, path, mode, expected) in [
        (keyed_state(), "/v1/editor/files", "cors", StatusCode::OK),
        (keyed_state(), "/v1/editor/files", "navigate", no),
        (test_state(), "/v1/editor/files", "cors", StatusCode::OK),
        (test_state(), "/v1/editor/files", "navigate", no),
        (keyed_state(), "/v1/workspace/read?path=a", "navigate", no),
        (keyed_state(), "/v1/editor%2Fread?path=a", "navigate", no),
        (keyed_state(), "/v1/local/bootstrap", "navigate", no),
        (keyed_state(), "/health", "navigate", StatusCode::OK),
    ] {
        let request = Request::builder()
            .uri(path)
            .header("sec-fetch-mode", mode)
            .extension(axum::extract::ConnectInfo(
                "127.0.0.1:40000".parse::<std::net::SocketAddr>().unwrap(),
            ))
            .body(Body::empty())
            .unwrap();
        assert_eq!(
            send_request(state, request).await.status(),
            expected,
            "{path} {mode}"
        );
    }
    // La vuelta de un inicio de sesión sí es una página: pasa la puerta y llega al host de Python.
    let back = Request::builder()
        .uri("/v1/mail/oauth/callback?code=x")
        .header("sec-fetch-mode", "navigate")
        .extension(axum::extract::ConnectInfo(
            "127.0.0.1:40000".parse::<std::net::SocketAddr>().unwrap(),
        ))
        .body(Body::empty())
        .unwrap();
    assert_ne!(send_request(keyed_state(), back).await.status(), no);
}
