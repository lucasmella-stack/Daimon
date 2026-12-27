use std::path::{Path, PathBuf};

use crate::error::SporeError;
use crate::manifest::{SporeManifest, Visibility, load_manifest};

const MANIFEST_FILE: &str = "spore.toml";
const PRIVATE_DIR: &str = "private";
const PUBLIC_DIR: &str = "public";

/// A spore loaded from disk, with its resolved location and visibility.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LoadedSpore {
    pub manifest: SporeManifest,
    /// Directory containing the spore's `spore.toml`.
    pub root: PathBuf,
    /// Authoritative visibility, derived from the folder it was found in.
    pub visibility: Visibility,
}

/// All valid spores found under a base directory.
#[derive(Debug, Default)]
pub struct SporeRegistry {
    spores: Vec<LoadedSpore>,
}

impl SporeRegistry {
    pub fn spores(&self) -> &[LoadedSpore] {
        &self.spores
    }

    pub fn len(&self) -> usize {
        self.spores.len()
    }

    pub fn is_empty(&self) -> bool {
        self.spores.is_empty()
    }

    /// Find a spore by its manifest name.
    pub fn find(&self, name: &str) -> Option<&LoadedSpore> {
        self.spores
            .iter()
            .find(|s| s.manifest.manifest.name == name)
    }

    /// Iterate over spores with the given visibility.
    pub fn by_visibility(&self, visibility: Visibility) -> impl Iterator<Item = &LoadedSpore> {
        self.spores
            .iter()
            .filter(move |s| s.visibility == visibility)
    }
}

/// Result of scanning a base directory: valid spores plus per-path load errors.
///
/// Errors are collected rather than fatal so one broken spore never breaks the
/// whole registry.
#[derive(Debug, Default)]
pub struct RegistryLoad {
    pub registry: SporeRegistry,
    pub errors: Vec<(PathBuf, SporeError)>,
}

/// Scan `base/{private,public}/<spore>/spore.toml` and load every valid spore.
pub fn load_registry(base: &Path) -> RegistryLoad {
    let mut load = RegistryLoad::default();
    for (dir, visibility) in [
        (PRIVATE_DIR, Visibility::Private),
        (PUBLIC_DIR, Visibility::Public),
    ] {
        scan_visibility_dir(&base.join(dir), visibility, &mut load);
    }
    load
}

fn scan_visibility_dir(dir: &Path, visibility: Visibility, load: &mut RegistryLoad) {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return; // a missing private/ or public/ is fine
    };
    for entry in entries.flatten() {
        let spore_dir = entry.path();
        if !spore_dir.is_dir() {
            continue;
        }
        let manifest_path = spore_dir.join(MANIFEST_FILE);
        if !manifest_path.is_file() {
            continue;
        }
        match load_validated(&manifest_path, &spore_dir, visibility) {
            Ok(spore) => load.registry.spores.push(spore),
            Err(e) => load.errors.push((manifest_path, e)),
        }
    }
}

/// Load a manifest and enforce that any declared visibility matches the folder.
fn load_validated(
    manifest_path: &Path,
    spore_dir: &Path,
    folder_visibility: Visibility,
) -> Result<LoadedSpore, SporeError> {
    let manifest = load_manifest(manifest_path)?;
    if let Some(declared) = manifest.manifest.visibility
        && declared != folder_visibility
    {
        return Err(SporeError::VisibilityMismatch {
            path: manifest_path.to_path_buf(),
            declared,
            folder: folder_visibility,
        });
    }
    Ok(LoadedSpore {
        manifest,
        root: spore_dir.to_path_buf(),
        visibility: folder_visibility,
    })
}
