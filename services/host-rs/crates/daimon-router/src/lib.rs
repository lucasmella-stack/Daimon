//! Binary-trie router for Daimon spores.
//!
//! Small models stay accurate on binary (A/B) decisions but degrade fast with
//! tables of 5+ options. So routing is a strictly binary trie: every node has
//! at most two branches, and the path from root to leaf is a concatenation of
//! A/B picks that identifies a spore.
//!
//! The trie is *derived from the spores themselves* — each spore declares its
//! `trie_path` (e.g. `code/rust`) and `keywords`. There is no separate routing
//! config to keep in sync; the spore manifest is the single source of truth.
//!
//! At each node the deterministic [`classifier`] compares the two branches'
//! keywords against the input. A clear winner descends for free (no model). A
//! tie — including "neither matches" — yields [`RouteOutcome::NeedsModel`], the
//! one place where the model answers a single binary question.

mod bayes;
mod classifier;
mod error;
mod router;
mod trie;

pub use bayes::{BayesConfig, BayesRoute, NodeChoice, TieEvidence, route_bayes};
pub use classifier::match_score;
pub use error::RouterError;
pub use router::{RouteOutcome, route, route_with};
pub use trie::{BinaryTrie, Branch, Target, TrieNode};
