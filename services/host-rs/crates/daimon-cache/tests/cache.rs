use std::collections::BTreeMap;

use daimon_cache::{CacheError, TranslationCache, normalize};
use tempfile::tempdir;

fn vars(pairs: &[(&str, &str)]) -> BTreeMap<String, String> {
    pairs
        .iter()
        .map(|(k, v)| (k.to_string(), v.to_string()))
        .collect()
}

#[test]
fn put_then_get_returns_entry_and_counts_hits() {
    let tmp = tempdir().unwrap();
    let mut cache = TranslationCache::open(tmp.path().join("cache.json")).unwrap();

    cache
        .put(
            "corré clippy en el crate",
            "rust-tooling",
            vars(&[("package", "daimon-sop")]),
        )
        .unwrap();

    // A trivially different phrasing normalizes to the same key.
    let hit = cache
        .get("Corré   CLIPPY   en el crate")
        .expect("cache hit");
    assert_eq!(hit.spore, "rust-tooling");
    assert_eq!(hit.variables.get("package").unwrap(), "daimon-sop");
    assert_eq!(hit.hits, 1);

    assert_eq!(cache.get("corré clippy en el crate").unwrap().hits, 2);
}

#[test]
fn entries_persist_across_reopen() {
    let tmp = tempdir().unwrap();
    let path = tmp.path().join("cache.json");

    {
        let mut cache = TranslationCache::open(&path).unwrap();
        cache
            .put("hacé un guiso de lentejas", "cooking", vars(&[]))
            .unwrap();
    }

    let mut reopened = TranslationCache::open(&path).unwrap();
    assert_eq!(reopened.len(), 1);
    assert_eq!(
        reopened.get("Hacé un guiso de lentejas").unwrap().spore,
        "cooking"
    );
}

#[test]
fn missing_input_returns_none() {
    let tmp = tempdir().unwrap();
    let mut cache = TranslationCache::open(tmp.path().join("cache.json")).unwrap();
    assert!(cache.get("algo que nunca vimos").is_none());
}

#[test]
fn open_missing_file_starts_empty() {
    let tmp = tempdir().unwrap();
    let cache = TranslationCache::open(tmp.path().join("does-not-exist.json")).unwrap();
    assert!(cache.is_empty());
}

#[test]
fn corrupt_file_is_a_serde_error() {
    let tmp = tempdir().unwrap();
    let path = tmp.path().join("cache.json");
    std::fs::write(&path, "{ not valid json").unwrap();

    let err = TranslationCache::open(&path).unwrap_err();
    assert!(matches!(err, CacheError::Serde { .. }));
}

#[test]
fn normalize_collapses_whitespace_and_case() {
    assert_eq!(normalize("  Hola   MUNDO "), "hola mundo");
    assert_eq!(normalize("uno\tdos\ntres"), "uno dos tres");
}
