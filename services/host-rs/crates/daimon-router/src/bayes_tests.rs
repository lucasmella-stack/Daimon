use super::*;
use daimon_spore_core::{
    Execution, ExecutionMode, LoadedSpore, Manifest, Routing, SporeManifest, Visibility,
};
use std::path::PathBuf;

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

fn two_branch_trie() -> BinaryTrie {
    BinaryTrie::from_spores(&[
        spore("rust-tooling", "code/rust", &["rust", "clippy"]),
        spore("react-components", "code/js", &["react", "jsx"]),
    ])
    .unwrap()
}

#[test]
fn keyword_winner_resolves_at_full_confidence_without_evidence() {
    let trie = two_branch_trie();
    let route = route_bayes(
        &trie,
        "corré clippy en rust",
        BayesConfig::default(),
        |_, _| panic!("evidence must not be called on a keyword win"),
    );
    match route {
        BayesRoute::Resolved {
            spore,
            path_confidence,
            ..
        } => {
            assert_eq!(spore, "rust-tooling");
            assert!((path_confidence - 1.0).abs() < 1e-9);
        }
        other => panic!("expected Resolved, got {other:?}"),
    }
}

#[test]
fn tie_is_resolved_by_evidence_and_records_confidence() {
    let trie = two_branch_trie();
    // No keywords match -> tie at `code`. Evidence leans hard to option 0.
    let route = route_bayes(&trie, "hacé algo lindo", BayesConfig::default(), |_, _| {
        Some(TieEvidence {
            prior_p_a: 0.5,
            likelihood: [9.0, 1.0],
        })
    });
    match route {
        BayesRoute::Resolved {
            spore,
            choices,
            path_confidence,
            ..
        } => {
            assert_eq!(spore, "rust-tooling");
            let tie = choices.iter().find(|c| !c.deterministic).unwrap();
            assert!((tie.confidence - 0.9).abs() < 1e-9);
            assert!((path_confidence - 0.9).abs() < 1e-9);
        }
        other => panic!("expected Resolved, got {other:?}"),
    }
}

#[test]
fn prior_flips_a_weak_tie_the_base_rate_trap() {
    let trie = two_branch_trie();
    // Evidence barely leans to option 0, but option 1 is far more common.
    let route = route_bayes(&trie, "hacé algo lindo", BayesConfig::default(), |_, _| {
        Some(TieEvidence {
            prior_p_a: 0.1,
            likelihood: [1.2, 1.0],
        })
    });
    match route {
        BayesRoute::Resolved { spore, .. } => assert_eq!(spore, "react-components"),
        other => panic!("expected Resolved, got {other:?}"),
    }
}

#[test]
fn low_posterior_defers_above_tau() {
    let trie = two_branch_trie();
    let config = BayesConfig {
        tau: 0.9,
        entropy_threshold: None,
    };
    // Posterior ~0.55: below the 0.9 floor -> defer.
    let route = route_bayes(&trie, "hacé algo lindo", config, |_, _| {
        Some(TieEvidence {
            prior_p_a: 0.5,
            likelihood: [1.1, 0.9],
        })
    });
    match route {
        BayesRoute::Deferred {
            node_path,
            confidence,
            ..
        } => {
            assert_eq!(node_path, "code");
            assert!(confidence < 0.9);
        }
        other => panic!("expected Deferred, got {other:?}"),
    }
}

#[test]
fn missing_evidence_defers() {
    let trie = two_branch_trie();
    let route = route_bayes(&trie, "hacé algo lindo", BayesConfig::default(), |_, _| {
        None
    });
    assert!(matches!(route, BayesRoute::Deferred { .. }));
}

#[test]
fn empty_trie_is_no_match() {
    let trie = BinaryTrie::from_spores(&[]).unwrap();
    let route = route_bayes(&trie, "anything", BayesConfig::default(), |_, _| None);
    assert_eq!(route, BayesRoute::NoMatch);
}

#[test]
fn entropy_threshold_defers_even_when_confidence_clears_tau() {
    let trie = two_branch_trie();
    // tau=0.5 would commit, but entropy_threshold=0.3 fires because the
    // 60/40 posterior has ~0.97 bits of entropy.
    let config = BayesConfig {
        tau: 0.5,
        entropy_threshold: Some(0.3),
    };
    let route = route_bayes(&trie, "hacé algo lindo", config, |_, _| {
        Some(TieEvidence {
            prior_p_a: 0.5,
            likelihood: [1.5, 1.0], // ~60/40 posterior
        })
    });
    assert!(matches!(route, BayesRoute::Deferred { .. }));
}

#[test]
fn entropy_below_threshold_commits() {
    let trie = two_branch_trie();
    // 95/5 posterior has ~0.29 bits; threshold 0.5 is fine.
    let config = BayesConfig {
        tau: 0.5,
        entropy_threshold: Some(0.5),
    };
    let route = route_bayes(&trie, "hacé algo lindo", config, |_, _| {
        Some(TieEvidence {
            prior_p_a: 0.5,
            likelihood: [19.0, 1.0], // ~95/5 posterior
        })
    });
    assert!(matches!(route, BayesRoute::Resolved { .. }));
}

#[test]
fn node_choice_carries_entropy_bits() {
    let trie = two_branch_trie();
    let route = route_bayes(&trie, "hacé algo lindo", BayesConfig::default(), |_, _| {
        Some(TieEvidence {
            prior_p_a: 0.5,
            likelihood: [9.0, 1.0],
        })
    });
    match route {
        BayesRoute::Resolved { choices, .. } => {
            let tie = choices.iter().find(|c| !c.deterministic).unwrap();
            // 90/10 posterior: entropy is about 0.469 bits.
            assert!(tie.entropy_bits > 0.0);
            assert!(tie.entropy_bits < 1.0);
        }
        other => panic!("expected Resolved, got {other:?}"),
    }
}

#[test]
fn deterministic_node_has_zero_entropy() {
    let trie = two_branch_trie();
    let route = route_bayes(
        &trie,
        "corré clippy en rust",
        BayesConfig::default(),
        |_, _| panic!("evidence must not be called on a keyword win"),
    );
    match route {
        BayesRoute::Resolved { choices, .. } => {
            for c in &choices {
                assert!(c.deterministic);
                assert!((c.entropy_bits - 0.0).abs() < 1e-9);
            }
        }
        other => panic!("expected Resolved, got {other:?}"),
    }
}

#[test]
fn max_entropy_bits_tracks_worst_node() {
    let trie = two_branch_trie();
    let route = route_bayes(&trie, "hacé algo lindo", BayesConfig::default(), |_, _| {
        Some(TieEvidence {
            prior_p_a: 0.5,
            likelihood: [9.0, 1.0],
        })
    });
    match route {
        BayesRoute::Resolved {
            max_entropy_bits, ..
        } => {
            // Only one tie node (at "code"); max_entropy should match it.
            assert!(max_entropy_bits > 0.0);
            assert!(max_entropy_bits < 1.0);
        }
        other => panic!("expected Resolved, got {other:?}"),
    }
}
