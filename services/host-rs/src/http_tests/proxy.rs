//! El proxy inverso catch-all hacia host-python.
//!
//! No hay backend de python vivo en los tests, así que lo que se puede afirmar
//! es el contrato de FALLA — que es justamente el que nadie mira hasta que se
//! rompe: una ruta desconocida NO cae en un 404 silencioso ni en un panic, sino
//! que intenta el proxy y devuelve 502 cuando python está caído.

use axum::{
    body::Body,
    http::{Request, StatusCode},
};
use serde_json::json;

use super::{read_text, send, send_request, test_state};

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn an_unmatched_route_is_proxied_and_502s_when_python_is_down() {
    let (status, _) = send(test_state(), "GET", "/v1/models", None).await;
    assert_eq!(
        status,
        StatusCode::BAD_GATEWAY,
        "una ruta no-nativa tiene que ir al proxy, no morir en un 404"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn the_proxy_takes_post_bodies_too() {
    // El chat entero (`POST /v1/chat/completions`) vive del otro lado de esta
    // ruta: si el catch-all dejara de aceptar POST, se cae toda la app.
    let body = json!({ "messages": [{ "role": "user", "content": "hola" }] });
    let (status, _) = send(test_state(), "POST", "/v1/chat/completions", Some(body)).await;
    assert_eq!(status, StatusCode::BAD_GATEWAY);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn the_proxy_streams_request_bodies_larger_than_two_mib() {
    let request = Request::builder()
        .method("POST")
        .uri("/v1/agent-context/attachments")
        .header("content-type", "application/octet-stream")
        .body(Body::from(vec![b'x'; 3 * 1024 * 1024]))
        .unwrap();
    let (status, _) = read_text(send_request(test_state(), request).await).await;
    assert_eq!(status, StatusCode::BAD_GATEWAY);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn agent_kernel_command_methods_reach_the_proxy() {
    // Durable approvals and resource updates may use PATCH; cancellation or
    // cleanup may use DELETE. Unmatched commands must reach Python instead of
    // becoming an Axum 405 before the kernel sees them.
    for method in ["PATCH", "DELETE"] {
        let (status, _) = send(test_state(), method, "/v1/agent-kernel/runs/test", None).await;
        assert_eq!(status, StatusCode::BAD_GATEWAY, "{method} was not proxied");
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_native_route_wins_over_the_catch_all() {
    // `/v1/spores/registry` matchea también `/*path`. Si el orden de registro se
    // invirtiera, el handler nativo quedaría tapado por el proxy y el shell
    // recibiría un 502 en vez del registry.
    let (status, body) = send(test_state(), "GET", "/v1/spores/registry", None).await;
    assert_eq!(status, StatusCode::OK);
    assert!(body.is_array());
}
