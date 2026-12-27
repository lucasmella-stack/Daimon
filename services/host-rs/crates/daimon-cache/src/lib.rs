//! Translation cache for routing decisions.
//!
//! Once an input has been routed to a spore (and its variables extracted), the
//! result is cached under the *normalized* input. A repeat of the same request
//! then skips routing — and any model call — entirely: this is the cheapest
//! path of all.
//!
//! The public API is storage-agnostic. The current backend is a pure-Rust
//! JSON file (no C toolchain, consistent with the project's rustls-over-native
//! stance); swapping in SQLite/redb later is an internal change behind this
//! same API.

mod cache;
mod entry;
mod error;

pub use cache::{TranslationCache, normalize};
pub use entry::CachedRoute;
pub use error::CacheError;
