//! Spores de conocimiento: texto que se inyecta en el prompt del chat.
//!
//! Rutean por keyword, no por el trie binario, así que se pueden sumar N
//! herramientas sin desbalancearlo.

use axum::{Json, extract::State, http::StatusCode, response::IntoResponse};
use serde::{Deserialize, Serialize};

use daimon_spore_core::{ExecutionMode, LoadedSpore};

use super::run_blocking_json;
use crate::state::AppState;

/// La pregunta y los módulos que no pueden salir elegidos.
#[derive(Deserialize)]
pub(crate) struct KnowledgeRequest {
    input: String,
    /// Los que la persona apagó o borró. Se sacan ANTES de elegir: si sólo los descartara quien
    /// llama, un módulo apagado seguiría ganando el ruteo y el turno iría sin ninguno aunque
    /// otro encendido también aplicara.
    #[serde(default)]
    exclude: Vec<String>,
}

#[derive(Serialize)]
struct KnowledgeResponse {
    /// The resolved spore name, or `null` when nothing matched.
    spore: Option<String>,
    /// The knowledge text to inject, present only for `knowledge`-mode spores.
    content: Option<String>,
}

/// Normaliza texto a palabras enteras separadas por un espacio y rodeadas de
/// espacio, para que un keyword sólo matchee como palabra (o frase) completa.
///
/// Antes se usaba `contains` sobre el texto crudo, y un keyword corto se
/// colaba adentro de cualquier palabra: `"ts"` (typescript) matcheaba
/// "commi**ts**", así que una pregunta de git terminaba inyectando el manual
/// de TypeScript. Medido en producción el 2026-08-21: "rebase interactivo en
/// git para juntar los últimos 3 commits" -> typescript.
fn word_form(text: &str) -> String {
    let words: Vec<String> = text
        .to_lowercase()
        .split(|c: char| !c.is_alphanumeric() && c != '_' && c != '-' && c != '.')
        .filter(|w| !w.is_empty())
        .map(str::to_string)
        .collect();
    format!(" {} ", words.join(" "))
}

/// Pick the knowledge spore whose keywords best match `input` (most hits wins),
/// or `None` if none match. Keywords match as whole words/phrases, never as
/// substrings of a longer word.
///
/// Nombrar el módulo suma un punto más: con un empate de una palabra contra una
/// ("playwright" contra "test", medido el 16/10) ganaba el que venía último en el
/// roster. Sólo desempata; no le gana a varias coincidencias más.
pub(crate) fn match_knowledge_spore<'a>(
    spores: &'a [LoadedSpore],
    input: &str,
    exclude: &[String],
) -> Option<&'a LoadedSpore> {
    let haystack = word_form(input);
    spores
        .iter()
        .filter(|s| s.manifest.execution.mode == ExecutionMode::Knowledge)
        .filter(|s| !exclude.contains(&s.manifest.manifest.name))
        .map(|s| {
            let hits = s
                .manifest
                .routing
                .keywords
                .iter()
                .map(|k| word_form(k))
                .filter(|k| k.trim() != "" && haystack.contains(k.as_str()))
                .count();
            if hits == 0 {
                return (s, 0);
            }
            let named = haystack.contains(word_form(&s.manifest.manifest.name).as_str());
            (s, hits * 2 + usize::from(named))
        })
        .filter(|(_, hits)| *hits > 0)
        .max_by_key(|(_, hits)| *hits)
        .map(|(s, _)| s)
}

// POST /v1/spore/knowledge — match the input against the knowledge spores by
// keyword and return the best one's text so the caller can inject it into the
// prompt. Best-effort: no match returns nulls (no injection), never an error,
// so the chat path degrades to the plain general model.
pub(crate) async fn knowledge_handler(
    State(state): State<AppState>,
    Json(req): Json<KnowledgeRequest>,
) -> Result<impl IntoResponse, (StatusCode, String)> {
    run_blocking_json(move || -> Result<KnowledgeResponse, String> {
        let load = state
            .registry
            .read()
            .map_err(|_| "registry lock poisoned".to_string())?;
        match match_knowledge_spore(load.registry.spores(), &req.input, &req.exclude) {
            Some(s) => Ok(KnowledgeResponse {
                spore: Some(s.manifest.manifest.name.clone()),
                content: s.manifest.knowledge.as_ref().map(|k| k.content.clone()),
            }),
            None => Ok(KnowledgeResponse {
                spore: None,
                content: None,
            }),
        }
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::match_knowledge_spore;
    use daimon_spore_core::{
        Execution, ExecutionMode, Knowledge, LoadedSpore, Manifest, Routing, SporeManifest,
        Visibility,
    };
    use std::path::PathBuf;

    fn knowledge_spore(name: &str, keywords: &[&str], content: &str) -> LoadedSpore {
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
                    trie_path: format!("knowledge/{name}"),
                    keywords: keywords.iter().map(|s| s.to_string()).collect(),
                },
                variables: vec![],
                execution: Execution {
                    mode: ExecutionMode::Knowledge,
                    template: None,
                },
                neural: None,
                knowledge: Some(Knowledge {
                    content: content.to_string(),
                }),
            },
            root: PathBuf::from(format!("/spores/{name}")),
            visibility: Visibility::Public,
        }
    }

    #[test]
    fn picks_the_spore_with_the_most_keyword_hits() {
        let spores = vec![
            knowledge_spore("uv", &["uv", "venv", "pip"], "uv venv"),
            knowledge_spore("polars", &["polars", "dataframe"], "scan_csv"),
        ];
        let m = match_knowledge_spore(&spores, "como creo un venv con uv y pip", &[]).unwrap();
        assert_eq!(m.manifest.manifest.name, "uv");
        assert_eq!(m.manifest.knowledge.as_ref().unwrap().content, "uv venv");
    }

    #[test]
    fn a_short_keyword_does_not_match_inside_a_longer_word() {
        // "ts" ⊂ "commits": el bug real. git es determinístico (no knowledge),
        // así que el segundo mejor ganaba y el chat recibía el manual equivocado.
        let spores = vec![
            knowledge_spore("typescript", &["typescript", "ts", "tipos"], "ts manual"),
            knowledge_spore("docker", &["docker", "dockerfile"], "docker manual"),
        ];
        let q = "cómo hago un rebase interactivo en git para juntar los últimos 3 commits";
        assert!(match_knowledge_spore(&spores, q, &[]).is_none());
    }

    #[test]
    fn whole_word_and_phrase_keywords_still_match() {
        let spores = vec![
            knowledge_spore("typescript", &["typescript", "ts", "tsconfig"], "ts manual"),
            knowledge_spore("github", &["github", "pull request", "gh pr"], "gh manual"),
        ];
        let m = match_knowledge_spore(&spores, "tengo un error de ts en el tsconfig", &[]).unwrap();
        assert_eq!(m.manifest.manifest.name, "typescript");
        let m =
            match_knowledge_spore(&spores, "¿Cómo abro un Pull Request con gh pr?", &[]).unwrap();
        assert_eq!(m.manifest.manifest.name, "github");
    }

    #[test]
    fn a_question_that_names_a_module_goes_to_that_module() {
        // Medido el 16/10: "¿Qué comando de Playwright graba mis clics para armar un
        // test?" empataba 1 a 1 ("playwright" contra "test") y ganaba vitest.
        let spores = vec![
            knowledge_spore("playwright", &["playwright", "e2e", "locator"], "pw manual"),
            knowledge_spore("vitest", &["vitest", "describe", "test"], "vitest manual"),
        ];
        let q = "¿Qué comando de Playwright graba mis clics para armar un test sobre una URL?";
        let m = match_knowledge_spore(&spores, q, &[]).unwrap();
        assert_eq!(m.manifest.manifest.name, "playwright");
    }

    #[test]
    fn naming_a_module_does_not_beat_clearly_more_keyword_hits() {
        // `contenedores` no se nombra pero coincide en dos palabras; `bun` se nombra
        // y coincide en una. Va primero a propósito: en un empate gana el último.
        let spores = vec![
            knowledge_spore("contenedores", &["imagen", "dockerfile"], "docker manual"),
            knowledge_spore("bun", &["bun", "bunx"], "bun manual"),
        ];
        let q = "armé el dockerfile y la imagen para bun";
        let m = match_knowledge_spore(&spores, q, &[]).unwrap();
        assert_eq!(m.manifest.manifest.name, "contenedores");
    }

    #[test]
    fn an_excluded_module_does_not_win_and_the_next_best_takes_the_turn() {
        // 29/11: un módulo borrado seguía ganando el ruteo y el turno iba sin manual, aunque
        // otro encendido también aplicara.
        let spores = vec![
            knowledge_spore("uv", &["uv", "venv", "pip"], "uv manual"),
            knowledge_spore("python", &["python", "venv"], "python manual"),
        ];
        let q = "como creo un venv con uv y pip";
        let off = vec!["uv".to_string()];
        let m = match_knowledge_spore(&spores, q, &off).unwrap();
        assert_eq!(m.manifest.manifest.name, "python");
        let both = vec!["uv".to_string(), "python".to_string()];
        assert!(match_knowledge_spore(&spores, q, &both).is_none());
    }

    #[test]
    fn no_keyword_match_returns_none() {
        let spores = vec![knowledge_spore("uv", &["uv", "venv"], "x")];
        assert!(match_knowledge_spore(&spores, "hola, como estas?", &[]).is_none());
    }

    #[test]
    fn ignores_non_knowledge_spores() {
        // A deterministic spore must never be returned even if keywords match.
        let mut s = knowledge_spore("git", &["git", "commit"], "");
        s.manifest.execution.mode = ExecutionMode::Deterministic;
        s.manifest.knowledge = None;
        assert!(match_knowledge_spore(&[s], "git commit ahora", &[]).is_none());
    }
}
