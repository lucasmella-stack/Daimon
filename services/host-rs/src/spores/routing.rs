//! Ruteo por trie binario: el input baja por el árbol y, cuando hay empate, el
//! modelo local elige la rama (con las keywords de cada opción como pista).

use std::collections::HashMap;

use axum::{extract::State, http::StatusCode, response::IntoResponse};
use tokio::runtime::Handle;

use daimon_router::{BinaryTrie, RouteOutcome, route_with};
use daimon_spore_core::{LoadedSpore, RegistryLoad};

use super::{RouteRequest, run_blocking_json};
use crate::model::pick_branch;
use crate::state::AppState;

/// Map each spore's leaf label to its keywords, so a tie-break prompt can show
/// the model the discriminating signal instead of a terse label.
pub(super) fn build_hints(spores: &[LoadedSpore]) -> HashMap<String, Vec<String>> {
    let mut hints = HashMap::new();
    for s in spores {
        if let Some(leaf) = s.manifest.routing.trie_path.rsplit('/').next() {
            hints.insert(leaf.to_string(), s.manifest.routing.keywords.clone());
        }
    }
    hints
}

/// Build the trie from `spores` and route `input`, asking the local model to
/// break any tie (with each option's keywords as hints). Blocking — call from a
/// blocking context.
fn route_with_model(
    spores: &[LoadedSpore],
    state: &AppState,
    handle: &Handle,
    input: &str,
) -> Result<RouteOutcome, String> {
    let hints = build_hints(spores);
    let trie = BinaryTrie::from_spores(spores).map_err(|e| e.to_string())?;
    Ok(route_with(&trie, input, |_node_path, options| {
        let empty: Vec<String> = Vec::new();
        let kw = [
            hints.get(&options[0]).unwrap_or(&empty).as_slice(),
            hints.get(&options[1]).unwrap_or(&empty).as_slice(),
        ];
        pick_branch(
            handle,
            &state.client,
            &state.llm_url,
            &state.llm_model,
            input,
            options,
            &kw,
        )
    }))
}

/// Route `input` to a spore and return its name with the loaded manifest, or an
/// error string for the non-resolved outcomes. Shared by extract and generate.
pub(crate) fn resolve_to_spore<'a>(
    load: &'a RegistryLoad,
    state: &AppState,
    handle: &Handle,
    input: &str,
) -> Result<(String, &'a LoadedSpore), String> {
    let spore_name = match route_with_model(load.registry.spores(), state, handle, input)? {
        RouteOutcome::Resolved { spore, .. } => spore,
        RouteOutcome::NeedsModel { .. } => {
            return Err("routing needs a model decision it could not make".to_string());
        }
        RouteOutcome::NoMatch => return Err("no spore matched the input".to_string()),
    };
    let loaded = load
        .registry
        .find(&spore_name)
        .ok_or_else(|| "resolved spore not found".to_string())?;
    Ok((spore_name, loaded))
}

// POST /v1/route — route an input through the binary trie, asking the local
// model to break any tie. No spore is executed.
pub(crate) async fn route_handler(
    State(state): State<AppState>,
    axum::Json(req): axum::Json<RouteRequest>,
) -> Result<impl IntoResponse, (StatusCode, String)> {
    let handle = Handle::current();
    run_blocking_json(move || -> Result<RouteOutcome, String> {
        let load = state
            .registry
            .read()
            .map_err(|_| "registry lock poisoned".to_string())?;
        route_with_model(load.registry.spores(), &state, &handle, &req.input)
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::build_hints;
    use daimon_spore_core::{
        Execution, ExecutionMode, LoadedSpore, Manifest, Routing, SporeManifest, Visibility,
    };
    use std::path::PathBuf;

    fn spore(name: &str, trie_path: &str, keywords: &[&str]) -> LoadedSpore {
        LoadedSpore {
            manifest: SporeManifest {
                manifest: Manifest {
                    name: name.to_string(),
                    domain: name.to_string(),
                    version: "0.1.0".to_string(),
                    visibility: Some(Visibility::Public),
                    needs_neural: false,
                },
                routing: Routing {
                    trie_path: trie_path.to_string(),
                    keywords: keywords.iter().map(|s| s.to_string()).collect(),
                },
                variables: vec![],
                execution: Execution {
                    mode: ExecutionMode::Deterministic,
                    template: None,
                },
                neural: None,
                knowledge: None,
            },
            root: PathBuf::from("/spores"),
            visibility: Visibility::Public,
        }
    }

    #[test]
    fn hints_are_keyed_by_the_trie_leaf_not_the_spore_name() {
        // El desempate del modelo busca las keywords por la HOJA del trie
        // (`code/rust`), que puede no coincidir con el nombre del spore. Si esto
        // se rompe, el prompt sale sin pistas y el clasificador queda a ciegas.
        let spores = [spore("rust-tooling", "code/rust", &["cargo", "clippy"])];
        let hints = build_hints(&spores);
        assert_eq!(
            hints.get("rust").map(Vec::as_slice),
            Some(["cargo".to_string(), "clippy".to_string()].as_slice())
        );
        assert!(!hints.contains_key("rust-tooling"));
    }
}
