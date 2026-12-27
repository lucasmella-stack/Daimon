//! La pestaña Terminal de punta a punta: un cliente WebSocket contra `/ws/pty` con un shell real.

use std::time::{Duration, Instant};

use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::{TcpListener, TcpStream},
};

use std::sync::atomic::Ordering;

use super::test_state;
use crate::state::AppState;

async fn open_pty(path: &str) -> TcpStream {
    open_pty_with(test_state(), path).await
}

async fn open_pty_with(state: AppState, path: &str) -> TcpStream {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let router = crate::build_router(state);
    tokio::spawn(async move {
        let _ = axum::serve(listener, router).await;
    });
    let mut stream = TcpStream::connect(addr).await.unwrap();
    let request = format!(
        "GET {path} HTTP/1.1\r\nHost: {addr}\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\
         Sec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n\r\n"
    );
    stream.write_all(request.as_bytes()).await.unwrap();
    stream
}

/// Un mensaje de texto del cliente. La máscara es obligatoria; en ceros deja el texto igual.
fn text_frame(text: &str) -> Vec<u8> {
    let payload = text.as_bytes();
    assert!(payload.len() < 126);
    let mut frame = vec![0x81, 0x80 | payload.len() as u8, 0, 0, 0, 0];
    frame.extend_from_slice(payload);
    frame
}

#[cfg(unix)]
#[tokio::test]
async fn the_connection_closes_when_the_shell_exits_even_with_a_job_left_in_the_background() {
    let mut stream = open_pty("/ws/pty").await;
    // El trabajo que queda mantiene abierta la pseudoterminal: leerla no da fin hasta que termine.
    let command = r#"{"type":"input","data":"sleep 8 & exit\r"}"#;
    stream.write_all(&text_frame(command)).await.unwrap();

    let started = Instant::now();
    let mut buffer = [0_u8; 4096];
    let closed = tokio::time::timeout(Duration::from_secs(7), async {
        while !matches!(stream.read(&mut buffer).await, Ok(0) | Err(_)) {}
    })
    .await;
    assert!(
        closed.is_ok(),
        "sigue abierta tras {:?}: la terminal quedaría congelada",
        started.elapsed()
    );
}

#[cfg(unix)]
#[tokio::test]
async fn the_shell_starts_with_the_size_of_the_screen() {
    let mut stream = open_pty("/ws/pty?cols=57&rows=13").await;
    let command = r#"{"type":"input","data":"echo tam-$(stty size)\r"}"#;
    stream.write_all(&text_frame(command)).await.unwrap();

    let mut seen = Vec::new();
    let mut buffer = [0_u8; 4096];
    let found = tokio::time::timeout(Duration::from_secs(15), async {
        // El eco del comando no trae el número: sólo la salida dice `tam-13 57`.
        while !String::from_utf8_lossy(&seen).contains("tam-13 57") {
            match stream.read(&mut buffer).await {
                Ok(0) | Err(_) => break,
                Ok(read) => seen.extend_from_slice(&buffer[..read]),
            }
        }
    })
    .await;
    assert!(
        found.is_ok() && String::from_utf8_lossy(&seen).contains("tam-13 57"),
        "salida: {}",
        String::from_utf8_lossy(&seen)
    );
}

#[tokio::test]
async fn with_every_terminal_taken_a_new_one_is_refused() {
    let state = test_state();
    state.pty_sessions.store(16, Ordering::Release);
    let mut stream = open_pty_with(state, "/ws/pty").await;
    let mut buffer = [0_u8; 1024];
    let read = tokio::time::timeout(Duration::from_secs(5), stream.read(&mut buffer))
        .await
        .unwrap()
        .unwrap();
    let response = String::from_utf8_lossy(&buffer[..read]);
    assert!(
        response.starts_with("HTTP/1.1 429"),
        "respuesta: {response}"
    );
}

#[cfg(unix)]
#[tokio::test]
async fn closing_a_terminal_frees_its_place() {
    let state = test_state();
    let open = std::sync::Arc::clone(&state.pty_sessions);
    let mut stream = open_pty_with(state, "/ws/pty").await;
    stream
        .write_all(&text_frame(r#"{"type":"input","data":"exit\r"}"#))
        .await
        .unwrap();

    let mut buffer = [0_u8; 4096];
    tokio::time::timeout(Duration::from_secs(10), async {
        while !matches!(stream.read(&mut buffer).await, Ok(0) | Err(_)) {}
    })
    .await
    .unwrap();
    // El lugar se devuelve al terminar la sesión, que puede llegar un instante después del cierre.
    let freed = tokio::time::timeout(Duration::from_secs(5), async {
        while open.load(Ordering::Acquire) != 0 {
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    })
    .await;
    assert!(
        freed.is_ok(),
        "quedaron {} ocupadas",
        open.load(Ordering::Acquire)
    );
}
