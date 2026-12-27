//! Track A: el pipeline determinístico de spores (Rust nativo).
//!
//! Se parte por superficie, no por capricho de tamaño: `registry` administra el
//! banco en disco, `routing` resuelve un input a un spore, `bayes` es el córtex
//! calibrado que además aprende de los confirms, `knowledge` inyecta texto en el
//! prompt del chat y `tooling` corre el SOP de cargo. Lo único común —cómo un
//! handler bloqueante se convierte en una respuesta JSON— vive acá.

mod bayes;
mod knowledge;
mod registry;
mod routing;
mod tooling;

use axum::{Json, http::StatusCode};
use serde::{Deserialize, Serialize};

pub(crate) use bayes::{route_bayes_handler, route_confirm_handler};
pub(crate) use knowledge::knowledge_handler;
pub(crate) use registry::{list_registry_handler, reload_handler};
pub(crate) use routing::{resolve_to_spore, route_handler};
pub(crate) use tooling::rust_tooling_run_handler;

/// El input del usuario a rutear, para `/v1/route`. `/v1/spore/knowledge` tiene el suyo
/// (`knowledge::KnowledgeRequest`), que además lleva los módulos apagados.
#[derive(Deserialize)]
pub(crate) struct RouteRequest {
    input: String,
}

/// Map a handler's own error string to a 500.
fn internal(message: String) -> (StatusCode, String) {
    (StatusCode::INTERNAL_SERVER_ERROR, message)
}

/// Map a blocking-task join failure to a 500.
fn join_error(e: tokio::task::JoinError) -> (StatusCode, String) {
    (
        StatusCode::INTERNAL_SERVER_ERROR,
        format!("join error: {e}"),
    )
}

/// Run a fallible `job` on the blocking pool and JSON-encode its `Ok` value.
///
/// Every spore handler does CPU/IO-bound work (registry scan, model calls,
/// process spawning) that must stay off the async runtime, then maps both the
/// join failure and the job's own error to a 500. This collapses that repeated
/// `spawn_blocking(..).await.map_err(..)?.map_err(..)?` into one place.
pub(crate) async fn run_blocking_json<T, F>(job: F) -> Result<Json<T>, (StatusCode, String)>
where
    T: Serialize + Send + 'static,
    F: FnOnce() -> Result<T, String> + Send + 'static,
{
    let value = tokio::task::spawn_blocking(job)
        .await
        .map_err(join_error)?
        .map_err(internal)?;
    Ok(Json(value))
}
