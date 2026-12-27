//! Handler-level tests that drive the real axum router via `oneshot`, with no
//! socket and no live model. They cover the wiring that pure unit tests can't:
//! request -> middleware -> handler -> cortex/registry -> JSON response.
//!
//! `llm_url` points at an unreachable address, so any model call degrades
//! gracefully (the model-free routes never call it). The cortex is loaded from a
//! throwaway temp path, so tests never touch the real `cortex-memory.json`.
//!
//! Se parte por superficie (auth / editor / routing / proxy) para
//! que cada archivo entre de una sentada; este módulo solo tiene los helpers que
//! todos comparten.

mod auth;
mod editor;
mod proxy;
mod pty;
mod routing;
mod tools;

use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, RwLock};

use axum::body::{Body, to_bytes};
use axum::http::{Request, Response, StatusCode};
use serde_json::Value;
use tower::util::ServiceExt; // for `oneshot`

use crate::build_router;
use crate::cortex_store::CortexMemory;
use crate::state::AppState;
use daimon_spore_core::load_registry;

static COUNTER: AtomicU64 = AtomicU64::new(0);

/// Build an `AppState` over the crate's real spores dir, an unreachable model,
/// and a unique throwaway cortex file.
pub(super) fn test_state() -> AppState {
    let manifest_dir = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
    let spores_dir = manifest_dir.join("spores");
    let registry = Arc::new(RwLock::new(load_registry(&spores_dir)));

    let n = COUNTER.fetch_add(1, Ordering::Relaxed);
    let cortex_path =
        std::env::temp_dir().join(format!("daimon-http-test-{}-{n}.json", std::process::id()));
    let cortex = Arc::new(RwLock::new(CortexMemory::load(cortex_path)));

    // The real spore manifest ships next to the crate, so the orchestrator tests
    // route over the actual roster. Priors persist to a throwaway temp file so
    // tests never touch (or get polluted by) the real learned state.
    let manifest = manifest_dir.join("spores_manifest.json");
    let creallucination_priors = std::env::temp_dir().join(format!(
        "daimon-http-test-priors-{}-{n}.json",
        std::process::id()
    ));
    let creallucination = Arc::new(RwLock::new(crate::creallucination::load_orchestrator(
        &manifest,
        &creallucination_priors,
    )));

    AppState {
        client: reqwest::Client::new(),
        proxy_client: reqwest::Client::new(),
        daimon_root: manifest_dir,
        // Port 1 refuses immediately, so a model call fails fast and gracefully.
        llm_url: "http://127.0.0.1:1/v1".to_string(),
        llm_model: "test-model".to_string(),
        // Idem el backend Python: apuntarlo a un puerto muerto hace que el proxy
        // dé 502 SIEMPRE. Si tomara el 8082 real, el test pasaría o fallaría
        // según si el stack está levantado en la máquina — o sea, no probaría nada.
        python_url: "http://127.0.0.1:1".to_string(),
        registry,
        spores_dir,
        cortex,
        creallucination,
        creallucination_priors,
        api_key: None,
        pty_sessions: Arc::default(),
    }
}

/// A state whose `daimon_root` is a fresh empty temp dir, with a secret file
/// planted one level above it. Returns (state, root, secret_path).
pub(super) fn rooted_state() -> (AppState, PathBuf, PathBuf) {
    let n = COUNTER.fetch_add(1, Ordering::Relaxed);
    let base = std::env::temp_dir().join(format!("daimon-sec-{}-{n}", std::process::id()));
    let root = base.join("workspace");
    std::fs::create_dir_all(&root).unwrap();
    let secret = base.join("outside_secret.env");
    std::fs::write(&secret, "SECRET_TOKEN=leaked").unwrap();

    let mut state = test_state();
    state.daimon_root = root.clone();
    (state, root, secret)
}

/// Drive one already-built request through a fresh router.
pub(super) async fn send_request(state: AppState, request: Request<Body>) -> Response<Body> {
    build_router(state).oneshot(request).await.unwrap()
}

/// The status and raw body text of a response (NDJSON and other non-JSON bodies).
pub(super) async fn read_text(response: Response<Body>) -> (StatusCode, String) {
    let status = response.status();
    let bytes = to_bytes(response.into_body(), usize::MAX).await.unwrap();
    (status, String::from_utf8(bytes.to_vec()).unwrap())
}

/// Send one request through a fresh router built from `state`, returning the
/// status and the parsed JSON body (`Null` if the body is empty/non-JSON).
pub(super) async fn send(
    state: AppState,
    method: &str,
    uri: &str,
    body: Option<Value>,
) -> (StatusCode, Value) {
    let builder = Request::builder().method(method).uri(uri);
    let request = match body {
        Some(value) => builder
            .header("content-type", "application/json")
            .body(Body::from(serde_json::to_vec(&value).unwrap()))
            .unwrap(),
        None => builder.body(Body::empty()).unwrap(),
    };

    let (status, text) = read_text(send_request(state, request).await).await;
    let json = serde_json::from_str(&text).unwrap_or(Value::Null);
    (status, json)
}
