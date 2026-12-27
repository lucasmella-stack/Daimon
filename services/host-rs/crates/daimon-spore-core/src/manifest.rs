use std::fmt;
use std::path::Path;

use serde::{Deserialize, Serialize};

use crate::error::SporeError;

/// Whether a spore is kept local or shared with the public ecosystem.
///
/// The on-disk folder (`private/` vs `public/`) is the source of truth; the
/// optional `visibility` field in the manifest is validated against it.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "lowercase")]
pub enum Visibility {
    #[default]
    Private,
    Public,
}

impl fmt::Display for Visibility {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Private => f.write_str("private"),
            Self::Public => f.write_str("public"),
        }
    }
}

/// How a spore's task is executed once it has been routed to.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "lowercase")]
pub enum ExecutionMode {
    /// Steps run sequentially with no LLM round-trips (e.g. rust tooling).
    #[default]
    Deterministic,
    /// The model fills templates after extracting variables (e.g. a component).
    Creative,
    /// Domain knowledge is injected verbatim into the prompt so the general
    /// model answers as an expert of the tool, no extra weights loaded.
    Knowledge,
}

/// Identity and visibility of a spore.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Manifest {
    pub name: String,
    pub domain: String,
    pub version: String,
    /// Optional and validated against the folder; the folder is authoritative.
    pub visibility: Option<Visibility>,
    /// Whether this spore needs a ParasitCortex LoRA bundle injected to work.
    #[serde(default)]
    pub needs_neural: bool,
}

/// Where the spore sits in the binary routing trie and which keywords select it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Routing {
    /// Path through the binary trie, e.g. `code/B/react`.
    pub trie_path: String,
    #[serde(default)]
    pub keywords: Vec<String>,
}

/// A variable the model must extract from the user input.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Variable {
    pub name: String,
    #[serde(default)]
    pub required: bool,
    /// Human description shown to the model so it knows what to extract.
    #[serde(default)]
    pub description: Option<String>,
}

/// How the spore executes and which template (if any) shapes its output.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Execution {
    #[serde(default)]
    pub mode: ExecutionMode,
    pub template: Option<String>,
}

/// Link to the neural (LoRA) spore bundle compiled by ParasitCortex.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Neural {
    pub spore_bundle: String,
}

/// Domain knowledge for `knowledge`-mode spores, injected verbatim into the
/// system prompt so the general model answers the tool's API correctly.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Knowledge {
    pub content: String,
}

/// A fully parsed `spore.toml`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SporeManifest {
    pub manifest: Manifest,
    pub routing: Routing,
    #[serde(default)]
    pub variables: Vec<Variable>,
    pub execution: Execution,
    pub neural: Option<Neural>,
    /// Present for `knowledge`-mode spores; the text injected into the prompt.
    pub knowledge: Option<Knowledge>,
}

impl SporeManifest {
    /// Parse a manifest from a TOML string. `path` is only used for error context.
    pub fn from_toml(text: &str, path: &Path) -> Result<Self, SporeError> {
        toml::from_str(text).map_err(|source| SporeError::Parse {
            path: path.to_path_buf(),
            source: Box::new(source),
        })
    }
}

/// Read and parse a `spore.toml` from disk.
pub fn load_manifest(path: &Path) -> Result<SporeManifest, SporeError> {
    let text = std::fs::read_to_string(path).map_err(|source| SporeError::Read {
        path: path.to_path_buf(),
        source,
    })?;
    SporeManifest::from_toml(&text, path)
}

#[cfg(test)]
mod tests {
    use super::*;

    const VALID: &str = r#"
[manifest]
name = "react-components"
domain = "code/frontend/react"
version = "1.0.0"
visibility = "public"
needs_neural = true

[routing]
trie_path = "code/B/react"
keywords = ["componente", "react", "hook"]

[[variables]]
name = "component_type"
required = true
description = "kind of component"

[[variables]]
name = "props"

[execution]
mode = "creative"
template = "templates/component.hbs"

[neural]
spore_bundle = "react.spore"
"#;

    #[test]
    fn parses_valid_manifest() {
        let m = SporeManifest::from_toml(VALID, Path::new("spore.toml")).unwrap();
        assert_eq!(m.manifest.name, "react-components");
        assert_eq!(m.manifest.visibility, Some(Visibility::Public));
        assert!(m.manifest.needs_neural);
        assert_eq!(m.routing.trie_path, "code/B/react");
        assert_eq!(m.routing.keywords.len(), 3);
        assert_eq!(m.variables.len(), 2);
        assert!(m.variables[0].required);
        assert_eq!(
            m.variables[0].description.as_deref(),
            Some("kind of component")
        );
        assert!(!m.variables[1].required); // `required` defaults to false
        assert!(m.variables[1].description.is_none()); // optional, absent
        assert_eq!(m.execution.mode, ExecutionMode::Creative);
        assert_eq!(
            m.execution.template.as_deref(),
            Some("templates/component.hbs")
        );
        assert_eq!(m.neural.unwrap().spore_bundle, "react.spore");
    }

    #[test]
    fn minimal_manifest_uses_defaults() {
        let text = r#"
[manifest]
name = "rust-tooling"
domain = "code/rust"
version = "0.1.0"

[routing]
trie_path = "code/A/rust"

[execution]
"#;
        let m = SporeManifest::from_toml(text, Path::new("spore.toml")).unwrap();
        assert_eq!(m.manifest.visibility, None);
        assert!(!m.manifest.needs_neural);
        assert!(m.routing.keywords.is_empty());
        assert!(m.variables.is_empty());
        assert_eq!(m.execution.mode, ExecutionMode::Deterministic); // default
        assert!(m.execution.template.is_none());
        assert!(m.neural.is_none());
    }

    #[test]
    fn parses_a_knowledge_spore() {
        let text = r#"
[manifest]
name = "uv"
domain = "tooling/python/uv"
version = "0.1.0"

[routing]
trie_path = "tooling/uv"
keywords = ["uv", "venv"]

[execution]
mode = "knowledge"

[knowledge]
content = "uv venv crea un entorno virtual."
"#;
        let m = SporeManifest::from_toml(text, Path::new("spore.toml")).unwrap();
        assert_eq!(m.execution.mode, ExecutionMode::Knowledge);
        assert_eq!(
            m.knowledge.unwrap().content,
            "uv venv crea un entorno virtual."
        );
    }

    #[test]
    fn corrupt_toml_returns_parse_error() {
        let err =
            SporeManifest::from_toml("this = is = not = toml", Path::new("bad.toml")).unwrap_err();
        assert!(matches!(err, SporeError::Parse { .. }));
    }

    #[test]
    fn missing_required_field_returns_parse_error() {
        // `version` is required but absent.
        let text = r#"
[manifest]
name = "x"
domain = "y"

[routing]
trie_path = "z"

[execution]
"#;
        let err = SporeManifest::from_toml(text, Path::new("spore.toml")).unwrap_err();
        assert!(matches!(err, SporeError::Parse { .. }));
    }
}
