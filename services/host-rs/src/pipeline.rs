//! The "model as physicist" generation pipeline: route an input to a spore,
//! extract its declared variables, and (for creative spores) generate the
//! artefact. These handlers sit on top of the routing surface in [`crate::spores`].

use axum::{Json, extract::State, http::StatusCode, response::IntoResponse};
use serde::{Deserialize, Serialize};
use tokio::runtime::Handle;

use daimon_spore_core::ExecutionMode;

use crate::model::{extract_variables, generate_component, missing_required_variables};
use crate::spores::{resolve_to_spore, run_blocking_json};
use crate::state::AppState;

#[derive(Deserialize)]
pub(crate) struct ExtractRequest {
    input: String,
}

#[derive(Serialize)]
struct ExtractResponse {
    spore: String,
    mode: String,
    variables: serde_json::Value,
}

// POST /v1/extract — route, then (for a creative spore) extract its declared
// variables from the input via the local model. The "model as physicist" step.
pub(crate) async fn extract_handler(
    State(state): State<AppState>,
    Json(req): Json<ExtractRequest>,
) -> Result<impl IntoResponse, (StatusCode, String)> {
    let handle = Handle::current();
    run_blocking_json(move || -> Result<ExtractResponse, String> {
        let load = state
            .registry
            .read()
            .map_err(|_| "registry lock poisoned".to_string())?;
        let (spore_name, loaded) = resolve_to_spore(&load, &state, &handle, &req.input)?;

        let (mode, variables) = match loaded.manifest.execution.mode {
            ExecutionMode::Creative => (
                "creative",
                extract_variables(
                    &handle,
                    &state.client,
                    &state.llm_url,
                    &state.llm_model,
                    &req.input,
                    &loaded.manifest.variables,
                )
                .unwrap_or_else(|| serde_json::json!({})),
            ),
            ExecutionMode::Deterministic => ("deterministic", serde_json::json!({})),
            // Knowledge spores carry no variables to extract; the text is
            // injected into the chat prompt via /v1/spore/knowledge instead.
            ExecutionMode::Knowledge => ("knowledge", serde_json::json!({})),
        };
        Ok(ExtractResponse {
            spore: spore_name,
            mode: mode.to_string(),
            variables,
        })
    })
    .await
}

#[derive(Deserialize)]
pub(crate) struct GenerateRequest {
    input: String,
}

#[derive(Serialize)]
struct GenerateResponse {
    spore: String,
    variables: serde_json::Value,
    /// `"generated"` when every required variable was filled, `"deferred"` when
    /// the readiness gate held generation back.
    status: &'static str,
    /// Required variables the model failed to extract (empty when generated).
    missing: Vec<String>,
    /// The generated code, or `null` when deferred.
    code: Option<String>,
}

// POST /v1/generate — route -> extract variables -> generate the artefact.
// Only meaningful for creative spores. The full "model as physicist" loop.
pub(crate) async fn generate_handler(
    State(state): State<AppState>,
    Json(req): Json<GenerateRequest>,
) -> Result<impl IntoResponse, (StatusCode, String)> {
    let handle = Handle::current();
    run_blocking_json(move || -> Result<GenerateResponse, String> {
        let load = state
            .registry
            .read()
            .map_err(|_| "registry lock poisoned".to_string())?;
        let (spore_name, loaded) = resolve_to_spore(&load, &state, &handle, &req.input)?;
        if loaded.manifest.execution.mode != ExecutionMode::Creative {
            return Err(format!(
                "spore '{spore_name}' is not creative; nothing to generate"
            ));
        }

        let variables = extract_variables(
            &handle,
            &state.client,
            &state.llm_url,
            &state.llm_model,
            &req.input,
            &loaded.manifest.variables,
        )
        .unwrap_or_else(|| serde_json::json!({}));

        // Readiness gate: don't generate from an incomplete extraction — a
        // missing required variable produces a confidently wrong artefact.
        let missing = missing_required_variables(&loaded.manifest.variables, &variables);
        if !missing.is_empty() {
            return Ok(GenerateResponse {
                spore: spore_name,
                variables,
                status: "deferred",
                missing,
                code: None,
            });
        }

        let code = generate_component(
            &handle,
            &state.client,
            &state.llm_url,
            &state.llm_model,
            &req.input,
            &variables,
        )
        .ok_or_else(|| "generation failed".to_string())?;

        Ok(GenerateResponse {
            spore: spore_name,
            variables,
            status: "generated",
            missing: Vec::new(),
            code: Some(code),
        })
    })
    .await
}
