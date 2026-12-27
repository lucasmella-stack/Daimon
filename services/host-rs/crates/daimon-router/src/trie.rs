use std::collections::HashMap;

use daimon_spore_core::{ExecutionMode, LoadedSpore};

use crate::error::RouterError;

const ROOT: &str = "";
const SEP: char = '/';
const MAX_BRANCHES: usize = 2;

/// Where a branch leads.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Target {
    /// An internal node, keyed by its full path prefix (e.g. `code`).
    Node(String),
    /// A leaf resolving to a spore, by manifest name.
    Spore(String),
}

/// One of the (at most two) choices at a node.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Branch {
    /// The path segment that labels this branch (e.g. `rust`).
    pub label: String,
    /// Keywords aggregated from every spore reachable through this branch.
    pub keywords: Vec<String>,
    pub target: Target,
}

/// A node in the binary trie. Invariant after construction: `branches.len() <= 2`.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct TrieNode {
    pub branches: Vec<Branch>,
}

/// A strictly binary routing trie derived from a set of spores.
#[derive(Debug, Default)]
pub struct BinaryTrie {
    /// Nodes keyed by path prefix; the root is the empty string.
    nodes: HashMap<String, TrieNode>,
}

impl BinaryTrie {
    /// Build a trie by inserting every spore along its `trie_path`.
    ///
    /// Keywords propagate up to every branch on a spore's path, so an ancestor
    /// branch matches if any of its descendant spores' keywords match.
    pub fn from_spores(spores: &[LoadedSpore]) -> Result<Self, RouterError> {
        let mut trie = BinaryTrie::default();
        trie.nodes.insert(ROOT.to_string(), TrieNode::default());
        for spore in spores {
            // Knowledge spores route by keyword (see match_knowledge_spore), not
            // the binary trie — skip them so any number of tools can coexist
            // without unbalancing it.
            if spore.manifest.execution.mode == ExecutionMode::Knowledge {
                continue;
            }
            trie.insert_spore(spore)?;
        }
        trie.check_binary()?;
        Ok(trie)
    }

    /// Look up a node by its path prefix (`""` for the root).
    pub fn node(&self, prefix: &str) -> Option<&TrieNode> {
        self.nodes.get(prefix)
    }

    /// The root node, always present.
    pub fn root(&self) -> &TrieNode {
        self.nodes
            .get(ROOT)
            .expect("root is inserted at construction")
    }

    /// Number of nodes in the trie (root included).
    pub fn len(&self) -> usize {
        self.nodes.len()
    }

    pub fn is_empty(&self) -> bool {
        self.root().branches.is_empty()
    }

    fn insert_spore(&mut self, spore: &LoadedSpore) -> Result<(), RouterError> {
        let name = &spore.manifest.manifest.name;
        let keywords = &spore.manifest.routing.keywords;
        let segments: Vec<&str> = spore
            .manifest
            .routing
            .trie_path
            .split(SEP)
            .filter(|s| !s.is_empty())
            .collect();
        if segments.is_empty() {
            return Err(RouterError::EmptyPath {
                spore: name.clone(),
            });
        }

        for (i, segment) in segments.iter().enumerate() {
            let prefix = segments[..i].join("/");
            let child_prefix = segments[..=i].join("/");
            let is_leaf = i + 1 == segments.len();
            let target = if is_leaf {
                Target::Spore(name.clone())
            } else {
                Target::Node(child_prefix.clone())
            };
            self.upsert_branch(&prefix, segment, target, keywords, name)?;
            if !is_leaf {
                self.nodes.entry(child_prefix).or_default();
            }
        }
        Ok(())
    }

    fn upsert_branch(
        &mut self,
        node_prefix: &str,
        label: &str,
        target: Target,
        keywords: &[String],
        spore: &str,
    ) -> Result<(), RouterError> {
        let node = self.nodes.entry(node_prefix.to_string()).or_default();
        match node.branches.iter_mut().find(|b| b.label == label) {
            Some(branch) => {
                if branch.target != target {
                    return Err(RouterError::PathConflict {
                        path: join(node_prefix, label),
                        spore: spore.to_string(),
                    });
                }
                merge_keywords(&mut branch.keywords, keywords);
            }
            None => {
                let mut kw = Vec::new();
                merge_keywords(&mut kw, keywords);
                node.branches.push(Branch {
                    label: label.to_string(),
                    keywords: kw,
                    target,
                });
            }
        }
        Ok(())
    }

    fn check_binary(&self) -> Result<(), RouterError> {
        for (prefix, node) in &self.nodes {
            if node.branches.len() > MAX_BRANCHES {
                return Err(RouterError::NonBinaryNode {
                    path: display_prefix(prefix),
                    children: node.branches.len(),
                });
            }
        }
        Ok(())
    }
}

fn merge_keywords(into: &mut Vec<String>, add: &[String]) {
    for kw in add {
        if !into.iter().any(|k| k == kw) {
            into.push(kw.clone());
        }
    }
}

fn join(prefix: &str, label: &str) -> String {
    if prefix.is_empty() {
        label.to_string()
    } else {
        format!("{prefix}/{label}")
    }
}

/// Human-readable name for a node prefix (`""` becomes `<root>`).
pub(crate) fn display_prefix(prefix: &str) -> String {
    if prefix.is_empty() {
        "<root>".to_string()
    } else {
        prefix.to_string()
    }
}
