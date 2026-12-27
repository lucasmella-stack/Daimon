//! Herramientas deterministas del chat: el host mira el mensaje, y si una dispara le pasa al
//! modelo el dato ya resuelto. El modelo sólo pone las palabras; nunca decide solo usarlas.
//!
//! Vivían en el host de Python (`daimon_host/tools`). Se mudan de a una: la que ya está acá deja
//! allá un cliente que le pregunta a host-rs (`POST /v1/tools/detect`). El reloj está entero acá;
//! de la calculadora, lo que usa el chat.

pub mod calc;
pub mod clock;
pub mod statement;

pub use jiff::Timestamp;
use serde::Serialize;
use serde_json::Value;

/// Lo que una herramienta necesita saber del momento y de la casa.
#[derive(Debug, Clone)]
pub struct Context {
    pub now: Timestamp,
    /// Zona horaria de la casa (nombre IANA). La decide quien llama: hoy, el host de Python.
    pub tz: String,
}

/// Una herramienta que disparó: su nombre, el dato y cómo se le dice al modelo.
#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct Detection {
    pub tool: &'static str,
    pub result: Value,
    /// Cómo se le dice el dato al modelo. Vacío: quien llama arma la frase con el dato.
    pub say: String,
    /// La respuesta entera, ya escrita, cuando la herramienta la resolvió sin el modelo (una
    /// cuenta hecha). No va adentro del dato: el dato es lo que lee el modelo cuando contesta él.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub answer: Option<String>,
}

/// Las herramientas que viven acá. Viaja en cada respuesta de `/v1/tools/detect`: quien pregunta
/// sabe así si un «no disparó» es de verdad o es un host-rs anterior que todavía no la tiene.
pub const NAMES: [&str; 2] = [calc::NAME, clock::NAME];

/// La primera herramienta que dispara con `text`, o `None`.
///
/// El orden importa: la calculadora va antes que el reloj, porque «¿cuánto es 3 por 8?» es una
/// cuenta y no una hora.
pub fn detect(text: &str, ctx: &Context) -> Option<Detection> {
    calc::detection(text).or_else(|| clock::asks_time(text).then(|| clock::detection(text, ctx)))
}

/// Corre una herramienta por nombre, sin mirar el mensaje. `None` si acá no existe.
pub fn run(tool: &str, ctx: &Context) -> Option<Detection> {
    (tool == clock::NAME).then(|| clock::detection("", ctx))
}
