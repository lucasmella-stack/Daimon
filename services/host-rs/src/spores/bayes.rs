//! El córtex bayesiano sobre el trie: la misma ruta, pero con una confianza
//! calibrada y una señal de escalado — y el confirm que la hace mejorar con el
//! uso, sin reentrenar nada.

use axum::{Json, extract::State, http::StatusCode, response::IntoResponse};
use serde::{Deserialize, Serialize};
use tokio::runtime::Handle;

use daimon_router::{BayesConfig, BayesRoute, BinaryTrie, route_bayes};

use super::routing::build_hints;
use super::run_blocking_json;
use crate::model::{pick_branch, pick_branch_logprobs};
use crate::state::AppState;

#[derive(Deserialize)]
pub(crate) struct BayesRouteRequest {
    input: String,
    /// Optional confidence floor (`tau`) a tie must clear to commit; defaults
    /// to the cortex default when absent.
    tau: Option<f64>,
}

#[derive(Serialize)]
struct BayesRouteResponse {
    #[serde(flatten)]
    route: BayesRoute,
    /// The model's current measured pick accuracy — context for the confidences.
    model_accuracy: f64,
    /// Whether the cortex is unsure enough to escalate to a larger model.
    escalation: crate::policy::EscalationHint,
}

// POST /v1/route/bayes — route through the trie with the Bayesian cortex.
//
// On each tie the local model gives a hard pick; the cortex inverts it through
// the measured confusion matrix into a likelihood, weighs it against the node's
// learned base rate, and reports a calibrated per-path confidence. No spore is
// executed; no priors are mutated (observation happens on confirmed routes).
pub(crate) async fn route_bayes_handler(
    State(state): State<AppState>,
    Json(req): Json<BayesRouteRequest>,
) -> Result<impl IntoResponse, (StatusCode, String)> {
    let handle = Handle::current();
    run_blocking_json(move || -> Result<BayesRouteResponse, String> {
        let load = state
            .registry
            .read()
            .map_err(|_| "registry lock poisoned".to_string())?;
        let spores = load.registry.spores();
        let hints = build_hints(spores);
        let trie = BinaryTrie::from_spores(spores).map_err(|e| e.to_string())?;
        // Snapshot the cortex under a brief read lock, then release it before any
        // slow model call so a concurrent confirm is never blocked.
        let cortex = state
            .cortex
            .read()
            .map_err(|_| "cortex lock poisoned".to_string())?
            .snapshot();

        // Read the entropy threshold from the saved policy so the router can
        // defer on flat posteriors even when the MAP clears tau.
        let policy_entropy = crate::policy::entropy_threshold_from_policy();

        let config = BayesConfig {
            tau: req.tau.unwrap_or_else(|| BayesConfig::default().tau),
            entropy_threshold: Some(policy_entropy),
        };
        let input = req.input;

        let route = route_bayes(&trie, &input, config, |node_path, options| {
            let empty: Vec<String> = Vec::new();
            let kw = [
                hints.get(&options[0]).unwrap_or(&empty).as_slice(),
                hints.get(&options[1]).unwrap_or(&empty).as_slice(),
            ];
            // Prefer the model's graded logprob margin; fall back to a hard
            // pick inverted through the confusion matrix when no logprobs.
            if let Some(logprobs) = pick_branch_logprobs(
                &handle,
                &state.client,
                &state.llm_url,
                &state.llm_model,
                &input,
                options,
                &kw,
            ) {
                return Some(cortex.evidence_from_logprobs(node_path, logprobs));
            }
            let pred = pick_branch(
                &handle,
                &state.client,
                &state.llm_url,
                &state.llm_model,
                &input,
                options,
                &kw,
            )?;
            Some(cortex.evidence(node_path, pred))
        });

        // Surface the cortex's uncertainty as an escalation signal: a deferred
        // tie or a path confidence under the policy floor recommends a larger
        // model. The entropy that drove the call rides along in the hint.
        let escalation = match &route {
            BayesRoute::Resolved {
                path_confidence,
                max_entropy_bits,
                ..
            } => crate::policy::escalation_hint(*path_confidence, false, false, *max_entropy_bits),
            BayesRoute::Deferred {
                confidence,
                entropy_bits,
                ..
            } => crate::policy::escalation_hint(*confidence, true, false, *entropy_bits),
            BayesRoute::NoMatch => crate::policy::escalation_hint(0.0, false, true, 0.0),
        };

        Ok(BayesRouteResponse {
            route,
            model_accuracy: cortex.accuracy(),
            escalation,
        })
    })
    .await
}

#[derive(Deserialize)]
pub(crate) struct ConfirmRequest {
    /// The branch choices the user confirmed as correct (in path order). Each
    /// records which node it happened at and which option index (0/1) was right.
    confirmations: Vec<ConfirmedChoice>,
}

#[derive(Deserialize)]
pub(crate) struct ConfirmedChoice {
    /// Node path the decision was made at (e.g. `code`, `<root>`).
    node_path: String,
    /// The index (0 or 1) that was actually correct.
    correct_index: usize,
    /// The model's hard pick at this node, if a model was consulted. Present only
    /// for ties the model broke; absent for free keyword wins.
    model_pred: Option<usize>,
}

#[derive(Serialize)]
struct ConfirmResponse {
    observed: usize,
    model_accuracy: f64,
}

// POST /v1/route/confirm — feed confirmed routing decisions back to the cortex.
//
// This is the virtuous side of the Bayesian loop: each confirmation nudges the
// node's learned base rate toward how that decision actually splits, and (when a
// model was consulted) refines the confusion matrix that calibrates future
// likelihoods. The cortex measurably improves with use, no retraining.
pub(crate) async fn route_confirm_handler(
    State(state): State<AppState>,
    Json(req): Json<ConfirmRequest>,
) -> Result<impl IntoResponse, (StatusCode, String)> {
    // Valida el lote entero ANTES de tocar el córtex: un índice fuera de 0/1
    // entrenaría la rama equivocada y se contaría como observado sin aprender.
    if let Some((i, _)) = req
        .confirmations
        .iter()
        .enumerate()
        .find(|(_, c)| c.correct_index > 1 || c.model_pred.is_some_and(|pred| pred > 1))
    {
        return Err((
            StatusCode::UNPROCESSABLE_ENTITY,
            format!("confirmations[{i}]: correct_index y model_pred deben ser 0 o 1"),
        ));
    }
    run_blocking_json(move || -> Result<ConfirmResponse, String> {
        let mut memory = state
            .cortex
            .write()
            .map_err(|_| "cortex lock poisoned".to_string())?;
        for c in &req.confirmations {
            memory.observe_route(&c.node_path, c.correct_index == 0);
            if let Some(pred) = c.model_pred {
                memory.observe_pick(c.correct_index, pred);
            }
        }
        // One write after the whole batch, under the exclusive lock — no lost
        // updates and no per-observation disk churn.
        memory.persist();
        Ok(ConfirmResponse {
            observed: req.confirmations.len(),
            model_accuracy: memory.accuracy(),
        })
    })
    .await
}
