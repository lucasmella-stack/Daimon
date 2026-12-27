use std::path::PathBuf;
use std::sync::{Arc, RwLock};

use daimon_creallucination::CreAllucination;
use daimon_spore_core::RegistryLoad;

use crate::cortex_store::CortexMemory;

/// Shared application state passed to every handler.
#[derive(Clone)]
pub(crate) struct AppState {
    /// Client for bounded local-model calls. Its total timeout must stay short
    /// enough that a wedged llama-server cannot pin a request forever.
    pub client: reqwest::Client,
    /// Separate reverse-proxy client. Agent-kernel SSE streams can outlive a
    /// model call by hours, so they must not inherit the LLM timeout.
    pub proxy_client: reqwest::Client,
    pub daimon_root: PathBuf,
    /// OpenAI-compatible base URL of the local model (used to break routing ties).
    pub llm_url: String,
    /// Model id to send to the local model endpoint.
    pub llm_model: String,
    /// Base URL del backend Python al que el catch-all proxea todo lo que no es
    /// una ruta nativa. Estaba hardcodeado a `http://127.0.0.1:8082`, que es un
    /// bug latente: los scripts levantan python en `DAIMON_HOST_PYTHON_PORT` y,
    /// si alguien lo cambiaba, host-rs seguía proxeando al 8082 y todo el chat
    /// devolvía 502 sin decir por qué.
    pub python_url: String,
    /// Spore registry, scanned at startup and re-scannable via
    /// `POST /v1/spores/reload`. Behind a lock so a reload can swap it in while
    /// concurrent routes read it.
    pub registry: Arc<RwLock<RegistryLoad>>,
    /// Directory the registry is scanned from; kept so `reload` can re-scan it.
    pub spores_dir: PathBuf,
    /// Shared cortex memory: the routing path reads a snapshot, a confirm takes
    /// the write lock and persists once — so online learning never loses updates.
    pub cortex: Arc<RwLock<CortexMemory>>,
    /// cre-allucination: the Bayesian orchestrator that picks which knowledge
    /// spore to inject. Behind a lock so a `confirm` can nudge its priors (online
    /// learning) while concurrent selects read it.
    pub creallucination: Arc<RwLock<CreAllucination>>,
    /// Where the orchestrator's learned priors persist, so a restart never
    /// forgets what the confirms taught it.
    pub creallucination_priors: PathBuf,
    /// Shared-secret API key checked by `auth::require_api_key` on every
    /// request except `/health`. `None` disables the check (unconfigured local
    /// dev) — see `DAIMON_API_KEY` in `main.rs`.
    pub api_key: Option<String>,
    /// Terminales `/ws/pty` abiertas ahora, para el tope (ver `pty::take_pty_slot`).
    pub pty_sessions: Arc<std::sync::atomic::AtomicUsize>,
}

/// Location of the host config file (`host.json`), per OS.
///
/// `DAIMON_CONFIG_DIR` wins, as in the Python host: the installed app keeps its own.
pub(crate) fn get_config_path() -> PathBuf {
    config_path_from(|name| std::env::var_os(name).filter(|value| !value.is_empty()))
}

fn config_path_from(env: impl Fn(&str) -> Option<std::ffi::OsString>) -> PathBuf {
    let folder = if let Some(own) = env("DAIMON_CONFIG_DIR") {
        PathBuf::from(own)
    } else if let Some(app_data) = env("APPDATA") {
        PathBuf::from(app_data).join("daimon")
    } else {
        PathBuf::from(env("HOME").unwrap_or_else(|| ".".into()))
            .join(".config")
            .join("daimon")
    };
    folder.join("host.json")
}

#[cfg(test)]
mod tests {
    use super::config_path_from;
    use std::path::Path;

    #[test]
    fn the_installed_app_keeps_its_own_config() {
        let path = |vars: &[(&str, &str)]| {
            config_path_from(|name| {
                vars.iter()
                    .find(|(key, _)| *key == name)
                    .map(|(_, value)| (*value).into())
            })
        };
        let home = ("HOME", "/home/ana");
        assert_eq!(
            path(&[home]),
            Path::new("/home/ana/.config/daimon/host.json")
        );
        assert_eq!(
            path(&[home, ("DAIMON_CONFIG_DIR", "/home/ana/app/config")]),
            Path::new("/home/ana/app/config/host.json")
        );
    }
}
