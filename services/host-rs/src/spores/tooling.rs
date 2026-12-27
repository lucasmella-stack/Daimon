//! El spore rust-tooling: la compuerta de cargo (build/clippy/fmt/test) como SOP.

use axum::{Json, extract::State, http::StatusCode, response::IntoResponse};
use serde::Deserialize;

use daimon_rust_tooling::rust_tooling_sop;
use daimon_sop::{ProcessExecutor, run_sop};

use super::run_blocking_json;
use crate::state::AppState;

#[derive(Deserialize)]
pub(crate) struct RustToolingRequest {
    /// Optional cargo package to scope the gate to; `None` runs the whole workspace.
    package: Option<String>,
    #[serde(default)]
    fix: bool,
}

// POST /v1/spores/rust-tooling/run — build and run the rust-tooling SOP.
pub(crate) async fn rust_tooling_run_handler(
    State(state): State<AppState>,
    Json(req): Json<RustToolingRequest>,
) -> Result<impl IntoResponse, (StatusCode, String)> {
    // SOP building and process spawning are blocking; keep them off the runtime.
    run_blocking_json(move || -> Result<_, String> {
        let workspace = state.daimon_root.join("services").join("host-rs");
        let sop = rust_tooling_sop(&workspace, req.package.as_deref(), req.fix);
        Ok(run_sop(&sop, &ProcessExecutor))
    })
    .await
}
