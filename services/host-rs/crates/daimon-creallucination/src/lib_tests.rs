use super::*;

fn roster() -> Vec<SporeCard> {
    vec![
        SporeCard {
            name: "uv.spore".into(),
            domain: "uv".into(),
            keywords: vec!["pip".into(), "venv".into(), "install".into()],
        },
        SporeCard {
            name: "polars.spore".into(),
            domain: "polars".into(),
            keywords: vec!["dataframe".into(), "lazyframe".into()],
        },
    ]
}

fn orch() -> CreAllucination {
    CreAllucination::new(roster(), Config::default())
}

#[test]
fn injects_the_clearly_matching_domain() {
    let choice = orch().decide("how do I create a venv with uv");
    match choice {
        SporeChoice::Inject {
            domain, confidence, ..
        } => {
            assert_eq!(domain, "uv");
            assert!(confidence > 0.5);
        }
        other => panic!("expected Inject(uv), got {other:?}"),
    }
}

#[test]
fn abstains_when_nothing_matches() {
    // No keyword of either spore appears -> uniform posterior -> high entropy.
    let choice = orch().decide("what is the capital of France");
    match choice {
        SporeChoice::Abstain { reason, .. } => {
            assert_eq!(reason, AbstainReason::HighEntropy);
        }
        other => panic!("expected Abstain, got {other:?}"),
    }
}

#[test]
fn whole_word_matching_does_not_fire_on_substrings() {
    // "uv" must not match inside "lluvia". `contains_word` is the guard.
    assert!(!contains_word("habia mucha lluvia hoy", "uv"));
    assert!(contains_word("instala con uv hoy", "uv"));
    assert!(contains_word("un dataframe", "dataframe"));
}

#[test]
fn injects_the_dominant_domain_despite_a_substring_lure() {
    // "lluvia" contains "uv" but must not count; polars wins on its own terms.
    let choice = orch().decide("con lluvia, arma un lazyframe y un dataframe en polars");
    match choice {
        SporeChoice::Inject { domain, .. } => assert_eq!(domain, "polars"),
        other => panic!("expected Inject(polars), got {other:?}"),
    }
}

#[test]
fn multi_byte_boundaries_neither_inside_word_match_nor_panic() {
    // `contains_word` medía fronteras por bytes ASCII: en "práctica" el byte
    // tras "pr" es 0xC3 (no ASCII alfanumérico), así que contaba como borde y
    // "pr" dispara dentro de la palabra. Y al rebuscar avanzaba con
    // `start + 1`, que con un needle que empieza por carácter multibyte cae en
    // medio de un char y el slicing hace panic. Las fronteras deben probarse
    // sobre chars, Unicode-aware, como en daimon-router/src/classifier.rs.
    assert!(!contains_word("práctica", "pr"));
    assert!(!contains_word("xóptimo", "óptimo"));
    assert!(contains_word("un pr nuevo", "pr"));
}

#[test]
fn empty_roster_abstains_with_no_spores() {
    let c = CreAllucination::new(vec![], Config::default());
    assert!(matches!(
        c.decide("anything"),
        SporeChoice::Abstain {
            reason: AbstainReason::NoSpores,
            ..
        }
    ));
}

#[test]
fn counts_roundtrip_by_name_restores_learning() {
    let mut learned = orch();
    for _ in 0..20 {
        learned.observe(0, true); // uv proved right repeatedly
    }
    let snapshot = learned.counts_by_name();

    // A fresh orchestrator (a restart) restores the learned base rates.
    let mut fresh = orch();
    let ambiguous_before = fresh.posterior("install dataframe").p(0);
    fresh.restore_counts(&snapshot);
    let ambiguous_after = fresh.posterior("install dataframe").p(0);
    assert!(
        ambiguous_after > ambiguous_before,
        "restored priors must carry the learning across restarts"
    );
}

#[test]
fn restore_rejects_corrupt_values_and_unknown_names() {
    let mut c = orch();
    let mut saved = HashMap::new();
    saved.insert("uv.spore".to_string(), f64::NAN); // corrupt
    saved.insert("polars.spore".to_string(), 0.0); // sub-uniform
    saved.insert("ghost.spore".to_string(), 50.0); // not in the roster
    c.restore_counts(&saved);
    // Nothing changed: the posterior on a tie stays a tie.
    let p = c.posterior("install dataframe");
    assert!((p.p(0) - p.p(1)).abs() < 1e-9);
}

#[test]
fn observe_shifts_the_base_rate_toward_the_used_spore() {
    let mut c = orch();
    // A weak, ambiguous request both spores tie on.
    let before = c.posterior("install dataframe").p(0);
    for _ in 0..20 {
        c.observe(0, true); // uv proved right repeatedly
    }
    let after = c.posterior("install dataframe").p(0);
    assert!(
        after > before,
        "prior should move toward the confirmed spore"
    );
}

#[test]
fn routes_the_real_spore_roster_from_a_manifest() {
    // The consolidated manifest of the 4 real Qwen-1.5B knowledge spores.
    let json = r#"{
            "model": "Qwen/Qwen2.5-Coder-1.5B",
            "spores": [
                {"name": "uv_qwen15b", "domain": "uv",
                 "keywords": ["uv","pip","venv","package","install","pyproject","lock"]},
                {"name": "polars_qwen15b", "domain": "polars",
                 "keywords": ["polars","dataframe","lazyframe","expression","groupby","column"]},
                {"name": "bun_qwen15b", "domain": "bun",
                 "keywords": ["bun","bunx","javascript","typescript","runtime","npm"]},
                {"name": "pampar_cortex_qwen15b", "domain": "pampar_cortex",
                 "keywords": ["spore","cortex","lora","injection","parasitcortex"]}
            ]
        }"#;
    let manifest: SporeManifest = serde_json::from_str(json).unwrap();
    assert_eq!(manifest.model, "Qwen/Qwen2.5-Coder-1.5B");
    assert_eq!(manifest.spores.len(), 4);
    let orch = manifest.into_orchestrator(Config::default());

    let cases = [
        (
            "create a venv and pip install a package with uv pyproject",
            "uv",
        ),
        (
            "build a lazyframe, write an expression and groupby a column in polars",
            "polars",
        ),
        ("use the bun runtime with bunx to run typescript", "bun"),
        (
            "how does the spore lora injection work in parasitcortex cortex",
            "pampar_cortex",
        ),
    ];
    for (req, want) in cases {
        match orch.decide(req) {
            SporeChoice::Inject { domain, .. } => assert_eq!(domain, want, "for {req:?}"),
            other => panic!("for {req:?}: expected Inject({want}), got {other:?}"),
        }
    }

    // Off-domain -> abstain (the honest "I don't know").
    assert!(matches!(
        orch.decide("what time is it in Tokyo right now"),
        SporeChoice::Abstain { .. }
    ));
}

#[test]
fn low_confidence_abstains_even_without_high_entropy() {
    // tau just under 1 forces abstention unless a spore is near-certain.
    let cfg = Config {
        tau: 0.99,
        entropy_ceiling: 1.0,
    };
    let c = CreAllucination::new(roster(), cfg);
    let choice = c.decide("install a venv"); // matches uv but not overwhelmingly
    assert!(matches!(
        choice,
        SporeChoice::Abstain {
            reason: AbstainReason::LowConfidence,
            ..
        }
    ));
}
