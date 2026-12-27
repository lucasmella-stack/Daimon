use std::fs;
use std::path::Path;

use daimon_spore_core::{SporeError, Visibility, load_registry};
use tempfile::tempdir;

fn manifest_toml(name: &str, domain: &str, visibility: Option<&str>) -> String {
    let vis_line = visibility
        .map(|v| format!("visibility = \"{v}\"\n"))
        .unwrap_or_default();
    format!(
        "[manifest]\n\
         name = \"{name}\"\n\
         domain = \"{domain}\"\n\
         version = \"0.1.0\"\n\
         {vis_line}\
         [routing]\n\
         trie_path = \"{domain}\"\n\n\
         [execution]\n"
    )
}

fn write_spore(base: &Path, visibility: &str, name: &str, body: &str) {
    let dir = base.join(visibility).join(name);
    fs::create_dir_all(&dir).unwrap();
    fs::write(dir.join("spore.toml"), body).unwrap();
}

#[test]
fn loads_spores_from_both_visibility_folders() {
    let tmp = tempdir().unwrap();
    let base = tmp.path();
    write_spore(
        base,
        "private",
        "diary",
        &manifest_toml("diary", "personal/diary", Some("private")),
    );
    write_spore(
        base,
        "public",
        "rust-tooling",
        &manifest_toml("rust-tooling", "code/rust", Some("public")),
    );

    let load = load_registry(base);

    assert!(
        load.errors.is_empty(),
        "unexpected errors: {:?}",
        load.errors
    );
    assert_eq!(load.registry.len(), 2);
    let diary = load.registry.find("diary").expect("diary spore");
    assert_eq!(diary.visibility, Visibility::Private);
    assert_eq!(load.registry.by_visibility(Visibility::Public).count(), 1);
}

#[test]
fn skips_corrupt_spore_but_keeps_valid_ones() {
    let tmp = tempdir().unwrap();
    let base = tmp.path();
    write_spore(
        base,
        "public",
        "good",
        &manifest_toml("good", "code/rust", Some("public")),
    );
    write_spore(base, "public", "broken", "this = is = not = toml");

    let load = load_registry(base);

    assert_eq!(load.registry.len(), 1);
    assert_eq!(load.errors.len(), 1);
    assert!(load.registry.find("good").is_some());
}

#[test]
fn visibility_mismatch_is_an_error() {
    let tmp = tempdir().unwrap();
    let base = tmp.path();
    // Declared `public` but placed under `private/`: must not load.
    write_spore(
        base,
        "private",
        "leaky",
        &manifest_toml("leaky", "x", Some("public")),
    );

    let load = load_registry(base);

    assert_eq!(load.registry.len(), 0);
    assert_eq!(load.errors.len(), 1);
    assert!(matches!(
        load.errors[0].1,
        SporeError::VisibilityMismatch { .. }
    ));
}

#[test]
fn missing_base_dir_yields_empty_registry() {
    let tmp = tempdir().unwrap();
    let load = load_registry(&tmp.path().join("does-not-exist"));
    assert!(load.registry.is_empty());
    assert!(load.errors.is_empty());
}
