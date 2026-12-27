use std::collections::{BTreeMap, HashMap};
use std::path::{Path, PathBuf};

use crate::entry::CachedRoute;
use crate::error::CacheError;

/// Normalize a request so trivially different phrasings hit the same entry:
/// lowercased, with surrounding and repeated internal whitespace collapsed.
pub fn normalize(input: &str) -> String {
    input
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .to_lowercase()
}

/// A persistent cache mapping a normalized request to its [`CachedRoute`].
///
/// Backed by a JSON file. Lookups update hit counts in memory; call [`save`]
/// (or rely on [`put`], which saves) to persist.
///
/// [`save`]: TranslationCache::save
/// [`put`]: TranslationCache::put
#[derive(Debug)]
pub struct TranslationCache {
    path: PathBuf,
    entries: HashMap<String, CachedRoute>,
}

impl TranslationCache {
    /// Open the cache at `path`, loading existing entries or starting empty if
    /// the file does not exist.
    pub fn open(path: impl Into<PathBuf>) -> Result<Self, CacheError> {
        let path = path.into();
        let entries = match std::fs::read_to_string(&path) {
            Ok(text) => serde_json::from_str(&text).map_err(|source| CacheError::Serde {
                path: path.clone(),
                source,
            })?,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => HashMap::new(),
            Err(source) => {
                return Err(CacheError::Io {
                    path: path.clone(),
                    source,
                });
            }
        };
        Ok(Self { path, entries })
    }

    /// Look up an input, incrementing its hit count in memory if found.
    pub fn get(&mut self, input: &str) -> Option<&CachedRoute> {
        let key = normalize(input);
        let entry = self.entries.get_mut(&key)?;
        entry.hits += 1;
        Some(&*entry)
    }

    /// Cache `input` as resolving to `spore` with `variables`, then persist.
    pub fn put(
        &mut self,
        input: &str,
        spore: impl Into<String>,
        variables: BTreeMap<String, String>,
    ) -> Result<(), CacheError> {
        self.entries
            .insert(normalize(input), CachedRoute::new(spore, variables));
        self.save()
    }

    /// Persist the current entries (including updated hit counts) to disk.
    pub fn save(&self) -> Result<(), CacheError> {
        let text =
            serde_json::to_string_pretty(&self.entries).map_err(|source| CacheError::Serde {
                path: self.path.clone(),
                source,
            })?;
        std::fs::write(&self.path, text).map_err(|source| CacheError::Io {
            path: self.path.clone(),
            source,
        })
    }

    pub fn len(&self) -> usize {
        self.entries.len()
    }

    pub fn is_empty(&self) -> bool {
        self.entries.is_empty()
    }

    /// The file backing this cache.
    pub fn path(&self) -> &Path {
        &self.path
    }
}
