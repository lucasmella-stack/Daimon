use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};

/// A cached routing result: the spore an input resolved to, the variables
/// extracted for it, and how many times this entry has been served.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct CachedRoute {
    pub spore: String,
    /// Extracted variables (ordered for stable serialization).
    #[serde(default)]
    pub variables: BTreeMap<String, String>,
    /// Number of times this entry has been returned by a lookup.
    #[serde(default)]
    pub hits: u64,
}

impl CachedRoute {
    pub fn new(spore: impl Into<String>, variables: BTreeMap<String, String>) -> Self {
        Self {
            spore: spore.into(),
            variables,
            hits: 0,
        }
    }
}
