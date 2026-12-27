use std::path::PathBuf;

use daimon_router::{BinaryTrie, RouteOutcome, RouterError, route, route_with};
use daimon_spore_core::{
    Execution, ExecutionMode, LoadedSpore, Manifest, Routing, SporeManifest, Visibility,
};

/// Build a minimal public spore at `trie_path` with the given routing keywords.
fn spore(name: &str, trie_path: &str, keywords: &[&str]) -> LoadedSpore {
    LoadedSpore {
        manifest: SporeManifest {
            manifest: Manifest {
                name: name.to_string(),
                domain: trie_path.to_string(),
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
        root: PathBuf::from(format!("/spores/{name}")),
        visibility: Visibility::Public,
    }
}

#[test]
fn resolves_deterministically_to_a_leaf() {
    let spores = [
        spore("rust-tooling", "code/rust", &["rust", "cargo", "clippy"]),
        spore(
            "react-components",
            "code/js",
            &["react", "componente", "jsx"],
        ),
    ];
    let trie = BinaryTrie::from_spores(&spores).unwrap();

    // Root has a single shared "code" branch; the decision happens at `code`.
    match route(&trie, "corré clippy en el crate") {
        RouteOutcome::Resolved { spore, path } => {
            assert_eq!(spore, "rust-tooling");
            assert_eq!(path, vec!["code".to_string(), "rust".to_string()]);
        }
        other => panic!("expected Resolved, got {other:?}"),
    }
}

#[test]
fn makes_a_root_level_binary_decision() {
    let spores = [
        spore("rust-tooling", "code/rust", &["rust", "clippy"]),
        spore("cooking", "food/stew", &["guiso", "receta", "lentejas"]),
    ];
    let trie = BinaryTrie::from_spores(&spores).unwrap();

    match route(&trie, "quiero un guiso de lentejas") {
        RouteOutcome::Resolved { spore, path } => {
            assert_eq!(spore, "cooking");
            assert_eq!(path, vec!["food".to_string(), "stew".to_string()]);
        }
        other => panic!("expected Resolved, got {other:?}"),
    }
}

#[test]
fn defers_to_model_on_a_tie() {
    let spores = [
        spore("rust-tooling", "code/rust", &["rust", "clippy"]),
        spore("react-components", "code/js", &["react", "jsx"]),
    ];
    let trie = BinaryTrie::from_spores(&spores).unwrap();

    // Neither branch's keywords appear: tie at the `code` node -> NeedsModel.
    match route(&trie, "hacé algo lindo por favor") {
        RouteOutcome::NeedsModel {
            node_path,
            options,
            path_so_far,
        } => {
            assert_eq!(node_path, "code");
            assert!(options.contains(&"rust".to_string()));
            assert!(options.contains(&"js".to_string()));
            assert_eq!(path_so_far, vec!["code".to_string()]);
        }
        other => panic!("expected NeedsModel, got {other:?}"),
    }
}

#[test]
fn more_than_two_children_is_rejected() {
    let spores = [
        spore("a", "x/p", &["p"]),
        spore("b", "x/q", &["q"]),
        spore("c", "x/r", &["r"]),
    ];
    let err = BinaryTrie::from_spores(&spores).unwrap_err();
    assert!(matches!(
        err,
        RouterError::NonBinaryNode { children: 3, .. }
    ));
}

#[test]
fn conflicting_leaf_and_node_paths_is_an_error() {
    // "a" wants `x` as a leaf; "b" wants `x` as an internal node.
    let spores = [spore("a", "x", &["a"]), spore("b", "x/y", &["b"])];
    let err = BinaryTrie::from_spores(&spores).unwrap_err();
    assert!(matches!(err, RouterError::PathConflict { .. }));
}

#[test]
fn empty_path_is_an_error() {
    let spores = [spore("nameless", "", &["k"])];
    let err = BinaryTrie::from_spores(&spores).unwrap_err();
    assert!(matches!(err, RouterError::EmptyPath { .. }));
}

#[test]
fn resolver_breaks_a_tie() {
    let spores = [
        spore("rust-tooling", "code/rust", &["rust", "clippy"]),
        spore("react-components", "code/js", &["react", "jsx"]),
    ];
    let trie = BinaryTrie::from_spores(&spores).unwrap();
    // "hacé algo lindo" matches neither branch's keywords -> tie at `code`.

    let picked_a = route_with(&trie, "hacé algo lindo", |_node, _opts| Some(0));
    assert!(matches!(picked_a, RouteOutcome::Resolved { spore, .. } if spore == "rust-tooling"));

    let picked_b = route_with(&trie, "hacé algo lindo", |_node, _opts| Some(1));
    assert!(
        matches!(picked_b, RouteOutcome::Resolved { spore, .. } if spore == "react-components")
    );

    // Resolver receives the node path and the two options it must choose between.
    let mut seen: Option<(String, [String; 2])> = None;
    let _ = route_with(&trie, "hacé algo lindo", |node, opts| {
        seen = Some((node.to_string(), opts.clone()));
        None // decline -> NeedsModel
    });
    let (node, opts) = seen.expect("resolver was called on the tie");
    assert_eq!(node, "code");
    assert!(opts.contains(&"rust".to_string()) && opts.contains(&"js".to_string()));
}

#[test]
fn empty_trie_yields_no_match() {
    let trie = BinaryTrie::from_spores(&[]).unwrap();
    assert!(trie.is_empty());
    assert_eq!(route(&trie, "anything at all"), RouteOutcome::NoMatch);
}
