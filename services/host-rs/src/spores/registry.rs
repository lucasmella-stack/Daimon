//! El banco de spores en disco: listarlo y re-escanearlo sin reiniciar el host.

use axum::{Json, extract::State, http::StatusCode, response::IntoResponse};
use serde::Serialize;

use daimon_spore_core::load_registry;

use super::{internal, run_blocking_json};
use crate::state::AppState;

/// One spore as seen by the registry (manifest-based, distinct from the
/// neural LoRA bundles served by the Python backend).
#[derive(Serialize)]
struct SporeSummary {
    name: String,
    domain: String,
    version: String,
    visibility: String,
    trie_path: String,
    needs_neural: bool,
}

// GET /v1/spores/registry — list the spores currently loaded.
pub(crate) async fn list_registry_handler(
    State(state): State<AppState>,
) -> Result<impl IntoResponse, (StatusCode, String)> {
    let load = state
        .registry
        .read()
        .map_err(|_| internal("registry lock poisoned".to_string()))?;
    let spores: Vec<SporeSummary> = load
        .registry
        .spores()
        .iter()
        .map(|s| SporeSummary {
            name: s.manifest.manifest.name.clone(),
            domain: s.manifest.manifest.domain.clone(),
            version: s.manifest.manifest.version.clone(),
            visibility: s.visibility.to_string(),
            trie_path: s.manifest.routing.trie_path.clone(),
            needs_neural: s.manifest.manifest.needs_neural,
        })
        .collect();
    Ok(Json(spores))
}

#[derive(Serialize)]
struct ReloadResponse {
    /// Number of valid spores after the re-scan.
    spores: usize,
    /// Number of spore directories that failed to load (kept out of the registry).
    errors: usize,
}

// POST /v1/spores/reload — re-scan the spores directory from disk and swap the
// registry in place, so a newly added spore is picked up without a host restart.
//
// The scan runs off the lock; the brief write lock only swaps the result in, so
// concurrent routes are never blocked behind disk I/O. A broken spore is counted
// in `errors` and left out, never breaking the live registry.
pub(crate) async fn reload_handler(
    State(state): State<AppState>,
) -> Result<impl IntoResponse, (StatusCode, String)> {
    run_blocking_json(move || -> Result<ReloadResponse, String> {
        let fresh = load_registry(&state.spores_dir);
        let response = ReloadResponse {
            spores: fresh.registry.len(),
            errors: fresh.errors.len(),
        };
        let mut registry = state
            .registry
            .write()
            .map_err(|_| "registry lock poisoned".to_string())?;
        *registry = fresh;
        Ok(response)
    })
    .await
}
