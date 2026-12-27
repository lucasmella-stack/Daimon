//! Herramientas deterministas del chat (`daimon-tools`), por HTTP.
//!
//! El host de Python arma el turno; cuando no tiene una herramienta propia que dispare le
//! pregunta acá. La zona horaria la manda él: es quien sabe cuál es la de la casa
//! (`bots.schedule.local_tz_name`), y así esa decisión no queda escrita dos veces.

use axum::{Json, extract::Path, http::StatusCode};
use daimon_tools::{Context, Detection, Timestamp};
use serde::Deserialize;
use serde_json::{Value, json};

/// El momento y la casa, comunes a los dos pedidos.
#[derive(Deserialize)]
pub(crate) struct Moment {
    /// Zona IANA de la casa; sin ella, UTC.
    tz: Option<String>,
    /// Instante RFC 3339 en vez del reloj del sistema: para probar con una fecha fija.
    now: Option<String>,
}

#[derive(Deserialize)]
pub(crate) struct DetectRequest {
    text: String,
    #[serde(flatten)]
    moment: Moment,
}

type Rejection = (StatusCode, String);

fn context(moment: Moment) -> Result<Context, Rejection> {
    let now = match moment.now {
        Some(text) => text.parse::<Timestamp>().map_err(|err| {
            (
                StatusCode::BAD_REQUEST,
                format!("`now` no es un instante RFC 3339: {err}"),
            )
        })?,
        None => Timestamp::now(),
    };
    Ok(Context {
        now,
        tz: moment.tz.unwrap_or_else(|| "UTC".to_string()),
    })
}

fn found(detection: Detection) -> Json<Value> {
    Json(json!(detection))
}

/// La respuesta de `detect`: lo que disparó (o `tool: null`) y qué herramientas conoce este host-rs.
fn detected(detection: Option<Detection>) -> Json<Value> {
    let mut body = detection.map_or_else(|| json!({ "tool": null }), |found| json!(found));
    body["tools"] = json!(daimon_tools::NAMES);
    Json(body)
}

// POST /v1/tools/detect — la herramienta que dispara con el mensaje, o `{"tool": null}`.
pub(crate) async fn detect_handler(
    Json(req): Json<DetectRequest>,
) -> Result<Json<Value>, Rejection> {
    let ctx = context(req.moment)?;
    Ok(detected(daimon_tools::detect(&req.text, &ctx)))
}

// POST /v1/tools/native/:name — una de las herramientas que viven acá, sin mirar ningún mensaje.
// (`/v1/tools/{name}/run` es del host de Python y corre las de su registro, que incluye éstas.)
pub(crate) async fn run_handler(
    Path(name): Path<String>,
    Json(moment): Json<Moment>,
) -> Result<Json<Value>, Rejection> {
    let ctx = context(moment)?;
    daimon_tools::run(&name, &ctx).map(found).ok_or((
        StatusCode::NOT_FOUND,
        format!("host-rs no tiene la herramienta {name:?}"),
    ))
}

#[derive(Deserialize)]
pub(crate) struct StatementRequest {
    text: String,
}

// POST /v1/tools/statement — un enunciado con una sola unidad por magnitud, listo para que el
// modelo arme la cuenta (`daimon_tools::statement`). Sin nada que convertir, vuelve igual.
pub(crate) async fn statement_handler(Json(req): Json<StatementRequest>) -> Json<Value> {
    let plain = daimon_tools::calc::plain_numbers(&req.text);
    Json(json!(daimon_tools::statement::normalize(&plain)))
}
