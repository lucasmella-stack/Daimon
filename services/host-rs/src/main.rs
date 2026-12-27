mod auth;
mod cortex_store;
mod creallucination;
mod editor;
#[cfg(test)]
mod http_tests;
mod model;
mod pipeline;
mod policy;
mod proxy;
mod pty;
mod relay;
mod spores;
mod state;
mod status;
mod terminal;
mod tools;

use std::path::{Path, PathBuf};
use std::sync::{Arc, RwLock};
use std::time::Duration;

use axum::{
    Router,
    http::{
        HeaderName, Method,
        header::{AUTHORIZATION, CONTENT_TYPE},
    },
    routing::{get, post},
};
use daimon_spore_core::load_registry;
use tower_http::cors::{AllowOrigin, CorsLayer};

use cortex_store::{CortexMemory, default_path};
use state::AppState;

const DEFAULT_PORT: u16 = 8180;

/// Puerto de host-python cuando `DAIMON_HOST_PYTHON_PORT` no está seteado —
/// el mismo default que usan `scripts/start-daimon-*.ps1`.
const DEFAULT_PYTHON_PORT: u16 = 8082;

/// Default per-request timeout for local model calls, in seconds. Bounds a hung
/// (not crashed) llama-server: without it a stuck request pins a blocking-pool
/// worker forever. Override with `DAIMON_LLM_TIMEOUT_SECS`.
const DEFAULT_LLM_TIMEOUT_SECS: u64 = 120;

/// Alias que llama-server expone hoy. Tiene que coincidir con
/// `DEFAULT_LLAMA_MODEL` del host de Python: llama.cpp sirve el GGUF cargado sea
/// cual sea el id que se le pida, así que este nombre sólo tiene que ser honesto
/// — es lo que se reporta y lo que ve el usuario.
///
/// Era "daimon-x", un fine-tune archivado en Hugging Face que no está cargado.
pub const DEFAULT_LLM_MODEL: &str = "gemma4-e4b";

/// Upper bound for one proxied response. Agent event streams reconnect with a
/// durable cursor, but they must not be cut at the 120-second LLM deadline.
const DEFAULT_PROXY_TIMEOUT_SECS: u64 = 24 * 60 * 60;

/// Repo root when `DAIMON_ROOT` is unset: two levels up from this crate
/// (`services/host-rs`). A compile-time path — correct for `cargo run` on any
/// machine, unlike a hardcoded absolute path that only exists on one OS.
fn default_daimon_root() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR"))
        .ancestors()
        .nth(2)
        .map(Path::to_path_buf)
        .unwrap_or_else(|| PathBuf::from("."))
}

#[tokio::main]
async fn main() {
    let bind_host = std::env::var("DAIMON_HOST_BIND").unwrap_or_else(|_| "127.0.0.1".to_string());
    let port = std::env::var("DAIMON_HOST_PORT")
        .ok()
        .and_then(|p| p.parse::<u16>().ok())
        .unwrap_or(DEFAULT_PORT);

    let daimon_root = std::env::var("DAIMON_ROOT")
        .map(PathBuf::from)
        .unwrap_or_else(|_| default_daimon_root());
    if std::env::args().nth(1).as_deref() == Some("relay-registration") {
        if let Err(err) = relay::print_registration(&daimon_root) {
            eprintln!("relevo: {err}");
            std::process::exit(1);
        }
        return;
    }
    relay::spawn_if_configured(&daimon_root);

    let spores_dir = std::env::var("DAIMON_SPORES_DIR")
        .map(PathBuf::from)
        .unwrap_or_else(|_| daimon_root.join("services").join("host-rs").join("spores"));

    let llm_url =
        std::env::var("DAIMON_LLM_URL").unwrap_or_else(|_| "http://localhost:8000/v1".to_string());
    let llm_model =
        std::env::var("DAIMON_LLM_MODEL").unwrap_or_else(|_| DEFAULT_LLM_MODEL.to_string());

    // El puerto de host-python lo elige `DAIMON_HOST_PYTHON_PORT` (así lo levantan
    // los scripts del stack), así que el proxy tiene que leer la MISMA variable en
    // vez de asumir el 8082.
    let python_url = std::env::var("DAIMON_HOST_PYTHON_URL").unwrap_or_else(|_| {
        let port = std::env::var("DAIMON_HOST_PYTHON_PORT")
            .ok()
            .and_then(|p| p.parse::<u16>().ok())
            .unwrap_or(DEFAULT_PYTHON_PORT);
        format!("http://127.0.0.1:{port}")
    });

    let llm_timeout_secs = std::env::var("DAIMON_LLM_TIMEOUT_SECS")
        .ok()
        .and_then(|s| s.parse::<u64>().ok())
        .unwrap_or(DEFAULT_LLM_TIMEOUT_SECS);
    // A hung model must fail the request, not pin a worker forever. `build()`
    // only errors on a bad TLS/runtime setup, so an unconfigured client is a
    // reasonable fallback.
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(llm_timeout_secs))
        .build()
        .unwrap_or_default();
    let proxy_timeout_secs = std::env::var("DAIMON_PROXY_TIMEOUT_SECS")
        .ok()
        .and_then(|s| s.parse::<u64>().ok())
        .unwrap_or(DEFAULT_PROXY_TIMEOUT_SECS);
    // Keep proxy lifetime independent from model inference. A finite, generous
    // cap plus SSE cursor reconnection avoids both two-minute truncation and
    // immortal dead connections.
    let proxy_client = reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(10))
        .timeout(Duration::from_secs(proxy_timeout_secs))
        .build()
        .unwrap_or_default();

    // Scan the registry and load cortex memory once; handlers share these
    // instead of re-reading disk on every request. The registry is behind a
    // lock so `POST /v1/spores/reload` can re-scan without a host restart.
    let registry = Arc::new(RwLock::new(load_registry(&spores_dir)));
    let cortex = Arc::new(RwLock::new(CortexMemory::load(default_path(&spores_dir))));

    // Load the cre-allucination orchestrator from the spore manifest; an absent
    // or malformed manifest yields an orchestrator that abstains, never a crash.
    let manifest_path = std::env::var("DAIMON_SPORES_MANIFEST")
        .map(PathBuf::from)
        .unwrap_or_else(|_| {
            daimon_root
                .join("services")
                .join("host-rs")
                .join("spores_manifest.json")
        });
    let creallucination_priors = creallucination::priors_path(&spores_dir);
    let creallucination = Arc::new(RwLock::new(creallucination::load_orchestrator(
        &manifest_path,
        &creallucination_priors,
    )));

    // Shared-secret API key (see auth.rs). Unset -> auth disabled, matching
    // today's trust-the-LAN default; generate one with
    // scripts/generate-daimon-api-key.ps1 before exposing this host beyond
    // localhost (LAN or a Tailscale tailnet).
    let api_key = std::env::var("DAIMON_API_KEY")
        .ok()
        .filter(|k| !k.is_empty());
    if api_key.is_none() {
        println!(
            "[WARN] DAIMON_API_KEY not set — every request is unauthenticated. \
             Fine for localhost-only use; run scripts/generate-daimon-api-key.ps1 \
             before exposing this host to a LAN or a Tailscale tailnet."
        );
    }

    let state = AppState {
        client,
        proxy_client,
        daimon_root,
        llm_url,
        llm_model,
        python_url,
        registry,
        spores_dir,
        cortex,
        creallucination,
        creallucination_priors,
        api_key,
        pty_sessions: Arc::default(),
    };

    let app = build_router(state);

    let listener = match tokio::net::TcpListener::bind(format!("{bind_host}:{port}")).await {
        Ok(listener) => listener,
        Err(error) => {
            eprintln!(
                "No pude escuchar en {bind_host}:{port}: {error}. ¿Ya hay otro Daimon prendido?"
            );
            std::process::exit(1);
        }
    };
    println!("Daimon Axum Host serving on http://{bind_host}:{port}");
    // `ConnectInfo` le da a auth.rs el peer TCP real: la loopback exemption
    // depende de saber si la conexión nace en esta máquina o llega por tailnet.
    axum::serve(
        listener,
        app.into_make_service_with_connect_info::<std::net::SocketAddr>(),
    )
    .await
    .unwrap();
}

pub(crate) fn build_router(state: AppState) -> Router {
    // Allow the local shell origins, the Capacitor WebView (http(s)://localhost,
    // capacitor://localhost) and any Tailscale MagicDNS host (`*.ts.net`). CORS is
    // browser-enforced and mostly moot for the WebView; auth.rs is the real gate.
    let cors = CorsLayer::new()
        .allow_origin(AllowOrigin::predicate(|origin, _req| {
            // La lista vive en auth.rs porque la MISMA decide la loopback
            // exemption de la key: un origen que CORS acepta pero auth no
            // conocía (o viceversa) fue el bug de la app de Linux.
            origin
                .to_str()
                .is_ok_and(crate::auth::trusted_browser_origin)
        }))
        .allow_methods([
            Method::GET,
            Method::POST,
            Method::PUT,
            Method::PATCH,
            Method::DELETE,
        ])
        // AUTHORIZATION: the shell sends a (cosmetic) local-session bearer; the
        // Capacitor WebView triggers a preflight that must whitelist it.
        // APPROVAL: la aprobación de un correo viaja en `x-daimon-approval`. Sin
        // esta cabecera el preflight de la app empaquetada (tauri://localhost)
        // la bloquea y nadie puede aprobar. Cambiar esta lista exige recompilar
        // host-rs (el binario empaquetado no se actualiza solo).
        .allow_headers([
            CONTENT_TYPE,
            AUTHORIZATION,
            crate::auth::API_KEY_HEADER.clone(),
            HeaderName::from_static("x-daimon-approval"),
        ]);

    Router::new()
        .route("/health", get(status::health_handler))
        .route("/v1/recommend", get(status::recommend_handler))
        .route(
            "/v1/policy",
            get(policy::get_policy_handler).put(policy::put_policy_handler),
        )
        .route("/v1/editor/files", get(editor::list_files_handler))
        .route("/v1/editor/read", get(editor::read_file_handler))
        .route("/v1/editor/write", post(editor::write_file_handler))
        .route("/v1/editor/terminal", post(terminal::run_terminal_handler))
        .route("/ws/pty", get(pty::pty_ws_handler))
        // Track A: deterministic spore pipeline (native Rust)
        .route("/v1/spores/registry", get(spores::list_registry_handler))
        .route("/v1/spores/reload", post(spores::reload_handler))
        .route("/v1/route", post(spores::route_handler))
        .route("/v1/spore/knowledge", post(spores::knowledge_handler))
        .route("/v1/route/bayes", post(spores::route_bayes_handler))
        .route("/v1/route/confirm", post(spores::route_confirm_handler))
        .route(
            "/v1/spore/select",
            post(creallucination::spore_select_handler),
        )
        .route(
            "/v1/spore/confirm",
            post(creallucination::spore_confirm_handler),
        )
        .route(
            "/v1/spore/roster",
            get(creallucination::spore_roster_handler),
        )
        // Herramientas deterministas del chat (reloj): el host de Python pregunta acá.
        .route("/v1/tools/detect", post(tools::detect_handler))
        .route("/v1/tools/native/:name", post(tools::run_handler))
        .route("/v1/tools/statement", post(tools::statement_handler))
        .route("/v1/extract", post(pipeline::extract_handler))
        .route("/v1/generate", post(pipeline::generate_handler))
        .route(
            "/v1/spores/rust-tooling/run",
            post(spores::rust_tooling_run_handler),
        )
        // Reverse proxy for everything else -> Python backend.
        .route(
            "/*path",
            get(proxy::proxy_handler)
                .post(proxy::proxy_handler)
                .put(proxy::proxy_handler)
                .patch(proxy::proxy_handler)
                .delete(proxy::proxy_handler),
        )
        // OJO CON EL ORDEN: en axum la ÚLTIMA capa agregada es la más externa,
        // o sea la primera que ve la request. El CORS tiene que ir afuera de
        // auth, no adentro:
        //   1. El preflight (OPTIONS) del navegador NUNCA lleva headers custom
        //      —tampoco X-Daimon-Key—, así que con auth por fuera el preflight
        //      se comía un 401 y el navegador cancelaba la request real. Con la
        //      key seteada eso rompía TODA llamada cross-origin (la WebView de
        //      Capacitor, el shell en :5273, cualquier host *.ts.net).
        //   2. CorsLayer responde el preflight él mismo, sin tocar el inner, así
        //      que la ruta autenticada nunca se ejecuta sin key.
        //   3. De paso, un 401 de auth ahora sale CON headers CORS, así que el
        //      cliente lee el 401 en vez de un error opaco de CORS.
        .layer(axum::middleware::from_fn_with_state(
            state.clone(),
            auth::require_api_key,
        ))
        .layer(cors)
        .with_state(state)
}
