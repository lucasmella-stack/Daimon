/// Errors raised while building a [`crate::BinaryTrie`] from spores.
#[derive(Debug, thiserror::Error, PartialEq, Eq)]
pub enum RouterError {
    /// A spore declared an empty `trie_path` and cannot be placed in the trie.
    #[error("spore {spore:?} has an empty trie_path")]
    EmptyPath { spore: String },

    /// Two spores claim the same path segment with incompatible targets
    /// (one as a leaf, the other as an internal node).
    #[error("path conflict at {path:?}: spore {spore:?} disagrees with an existing route")]
    PathConflict { path: String, spore: String },

    /// A node ended up with more than two branches, breaking the binary
    /// invariant small models rely on.
    #[error("node {path:?} has {children} branches but the trie must be binary (<=2)")]
    NonBinaryNode { path: String, children: usize },
}
