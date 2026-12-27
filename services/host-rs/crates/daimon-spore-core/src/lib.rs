//! Core types and loading for Daimon spores.
//!
//! A *spore* is a domain manual: a `spore.toml` manifest describing how to
//! route to it (binary trie + keywords), which variables the model must
//! extract from user input, and how to execute (deterministic vs creative).
//!
//! Spores live under a base directory split into `private/` (never shared) and
//! `public/` (opt-in to the ecosystem). The on-disk folder is the source of
//! truth for visibility; the optional `visibility` field in a manifest is only
//! validated against it, never trusted over it.

mod error;
mod manifest;
mod registry;

pub use error::SporeError;
pub use manifest::{
    Execution, ExecutionMode, Knowledge, Manifest, Neural, Routing, SporeManifest, Variable,
    Visibility, load_manifest,
};
pub use registry::{LoadedSpore, RegistryLoad, SporeRegistry, load_registry};
