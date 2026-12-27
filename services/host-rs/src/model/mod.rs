//! Todas las llamadas al modelo local pasan por acá.
//!
//! Se parte en dos porque son dos trabajos distintos con dos contratos
//! distintos: `classify` rompe empates de ruteo (una palabra, temperatura 0,
//! logprobs) y `generate` corre el lazo "modelo como físico" (extraer las
//! variables de un spore y construir el artefacto). Lo único compartido es el
//! transporte, que vive en este archivo.

pub(crate) mod classify;
pub(crate) mod generate;

use tokio::runtime::Handle;

pub(crate) use classify::{pick_branch, pick_branch_logprobs};
pub(crate) use generate::{extract_variables, generate_component, missing_required_variables};

/// POST a chat-completion `body` to the local model and return the parsed JSON.
///
/// The single seam every model call goes through: it bridges the current async
/// runtime from a blocking context and swallows any transport/decode error into
/// `None`, so a missing or broken model degrades gracefully and never panics.
fn chat_completion(
    handle: &Handle,
    client: &reqwest::Client,
    llm_url: &str,
    body: serde_json::Value,
) -> Option<serde_json::Value> {
    let url = format!("{llm_url}/chat/completions");
    handle.block_on(async {
        let resp = client.post(&url).json(&body).send().await.ok()?;
        resp.json::<serde_json::Value>().await.ok()
    })
}

/// The assistant message text of a chat-completion response, if present.
fn message_content(value: &serde_json::Value) -> Option<&str> {
    value["choices"][0]["message"]["content"].as_str()
}
