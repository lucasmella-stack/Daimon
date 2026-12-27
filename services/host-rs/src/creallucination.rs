//! HTTP surface for cre-allucination — the Bayesian spore orchestrator.
//!
//! `POST /v1/spore/select` answers "which knowledge spore (if any) should I
//! inject for this request?"; `POST /v1/spore/confirm` feeds a confirmed routing
//! back so the orchestrator's priors improve with use. The heavy injection lives
//! in the Python `SporeBackend`; this only decides.

use std::collections::HashMap;
use std::path::{Path, PathBuf};

use axum::{Json, extract::State, http::StatusCode, response::IntoResponse};
use daimon_creallucination::{Config, CreAllucination, SporeChoice, SporeManifest};
use serde::{Deserialize, Serialize};
use serde_json::json;

use crate::state::AppState;

/// Load the orchestrator from a `spores_manifest.json`, restoring any learned
/// priors persisted at `priors_path`.
///
/// A missing or malformed manifest yields an empty orchestrator that always
/// abstains — the host still boots and `select` degrades honestly, never
/// crashes. A missing or corrupt priors file just means a uniform start.
pub(crate) fn load_orchestrator(manifest_path: &Path, priors_path: &Path) -> CreAllucination {
    let config = Config::default();
    let Ok(data) = std::fs::read_to_string(manifest_path) else {
        return CreAllucination::new(Vec::new(), config);
    };
    let mut orch = match serde_json::from_str::<SporeManifest>(&data) {
        Ok(manifest) => manifest.into_orchestrator(config),
        Err(err) => {
            eprintln!(
                "spore manifest at {} is malformed ({err}); cre-allucination will abstain",
                manifest_path.display()
            );
            CreAllucination::new(Vec::new(), config)
        }
    };
    if let Some(saved) = std::fs::read_to_string(priors_path)
        .ok()
        .and_then(|text| serde_json::from_str::<HashMap<String, f64>>(&text).ok())
    {
        orch.restore_counts(&saved);
    }
    orch
}

/// Default location of the learned priors, alongside `cortex-memory.json`.
pub(crate) fn priors_path(spores_dir: &Path) -> PathBuf {
    spores_dir.join("creallucination-priors.json")
}

/// Best-effort write of the learned priors; a failure is logged, never fatal —
/// same contract as the trie cortex's memory.
fn persist_priors(path: &Path, counts: &HashMap<String, f64>) {
    if let Some(parent) = path.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    match serde_json::to_string_pretty(counts) {
        Ok(json) => {
            if let Err(e) = std::fs::write(path, json) {
                eprintln!("creallucination: failed to persist priors: {e}");
            }
        }
        Err(e) => eprintln!("creallucination: failed to serialize priors: {e}"),
    }
}

#[derive(Deserialize)]
pub(crate) struct SporeSelectRequest {
    /// The user's request to route over the knowledge spores.
    input: String,
}

#[derive(Serialize)]
struct SporeSelectResponse {
    /// The orchestrator's decision (inject a spore, or abstain).
    #[serde(flatten)]
    choice: SporeChoice,
    /// Number of spores in play (context for the confidence).
    candidates: usize,
    /// Roster index of the injected spore — the handle `/v1/spore/confirm`
    /// expects, so a caller can close the online-learning loop.
    #[serde(skip_serializing_if = "Option::is_none")]
    spore_index: Option<usize>,
}

// POST /v1/spore/select — pick which knowledge spore to inject for `input`.
pub(crate) async fn spore_select_handler(
    State(state): State<AppState>,
    Json(req): Json<SporeSelectRequest>,
) -> Result<impl IntoResponse, (StatusCode, String)> {
    let orch = state
        .creallucination
        .read()
        .map_err(|_| internal("creallucination lock poisoned"))?;
    let choice = orch.decide(&req.input);
    let spore_index = match &choice {
        SporeChoice::Inject { spore, .. } => orch.spores().iter().position(|s| &s.name == spore),
        SporeChoice::Abstain { .. } => None,
    };
    Ok(Json(SporeSelectResponse {
        choice,
        candidates: orch.spores().len(),
        spore_index,
    }))
}

// GET /v1/spore/roster — the knowledge spores the orchestrator routes over, in
// index order (the index is what `/v1/spore/confirm` takes).
pub(crate) async fn spore_roster_handler(
    State(state): State<AppState>,
) -> Result<impl IntoResponse, (StatusCode, String)> {
    let orch = state
        .creallucination
        .read()
        .map_err(|_| internal("creallucination lock poisoned"))?;
    Ok(Json(json!({
        "candidates": orch.spores().len(),
        "spores": orch.spores(),
    })))
}

#[derive(Deserialize)]
pub(crate) struct SporeConfirmRequest {
    /// Index of the spore that was actually right for the request.
    spore_index: usize,
    /// Whether injecting that spore produced the correct answer.
    was_correct: bool,
}

// POST /v1/spore/confirm — feed a confirmed routing back to the orchestrator so
// its base rates improve with use (online learning, no retraining). The learned
// priors are persisted on every confirm so a restart never forgets them.
pub(crate) async fn spore_confirm_handler(
    State(state): State<AppState>,
    Json(req): Json<SporeConfirmRequest>,
) -> Result<impl IntoResponse, (StatusCode, String)> {
    let counts = {
        let mut orch = state
            .creallucination
            .write()
            .map_err(|_| internal("creallucination lock poisoned"))?;
        // Un índice fuera del roster no aprende nada: rechazarlo antes de mutar
        // evita responder `observed: true` por una observación que no ocurrió.
        if req.spore_index >= orch.spores().len() {
            return Err((
                StatusCode::UNPROCESSABLE_ENTITY,
                format!(
                    "spore_index {} fuera del roster ({} spores)",
                    req.spore_index,
                    orch.spores().len()
                ),
            ));
        }
        orch.observe(req.spore_index, req.was_correct);
        orch.counts_by_name()
    };
    // Disk write happens outside the lock so concurrent selects never wait on I/O.
    persist_priors(&state.creallucination_priors, &counts);
    Ok(Json(json!({ "observed": true })))
}

fn internal(message: &str) -> (StatusCode, String) {
    (StatusCode::INTERNAL_SERVER_ERROR, message.to_string())
}
