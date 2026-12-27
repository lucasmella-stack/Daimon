use std::cmp::Ordering;

use serde::{Deserialize, Serialize};

use crate::classifier::match_score;
use crate::trie::{BinaryTrie, Branch, Target, display_prefix};

/// The result of routing an input through the binary trie.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "outcome", rename_all = "snake_case")]
pub enum RouteOutcome {
    /// Routing reached a leaf deterministically. `path` is the sequence of
    /// branch labels taken from the root (the "concatenation").
    Resolved { spore: String, path: Vec<String> },
    /// Two branches tied (or both scored zero); the model must answer one
    /// binary question to continue. This is the only place a model is needed.
    NeedsModel {
        node_path: String,
        options: [String; 2],
        path_so_far: Vec<String>,
    },
    /// The trie has no branch to take (empty trie or empty node).
    NoMatch,
}

/// Route `input` deterministically: a tie always yields [`RouteOutcome::NeedsModel`].
pub fn route(trie: &BinaryTrie, input: &str) -> RouteOutcome {
    route_with(trie, input, |_node_path, _options| None)
}

/// Route `input`, calling `resolver` to break any tie.
///
/// The keyword classifier decides for free where it can. On a tie (including
/// "neither branch matched"), `resolver(node_path, [option_a, option_b])` is
/// asked to pick a branch by index (`0` or `1`); returning `None` falls back to
/// [`RouteOutcome::NeedsModel`]. This is the single seam where a model enters
/// the routing decision.
pub fn route_with<F>(trie: &BinaryTrie, input: &str, mut resolver: F) -> RouteOutcome
where
    F: FnMut(&str, &[String; 2]) -> Option<usize>,
{
    let mut current = String::new();
    let mut path: Vec<String> = Vec::new();

    loop {
        let Some(node) = trie.node(&current) else {
            return RouteOutcome::NoMatch;
        };

        let chosen = match node.branches.as_slice() {
            [] => return RouteOutcome::NoMatch,
            // A single branch needs no decision: descend for free.
            [only] => only,
            [a, b] => match pick(input, a, b) {
                Some(branch) => branch,
                None => {
                    let node_path = display_prefix(&current);
                    let options = [a.label.clone(), b.label.clone()];
                    match resolver(&node_path, &options) {
                        Some(0) => a,
                        Some(1) => b,
                        _ => {
                            return RouteOutcome::NeedsModel {
                                node_path,
                                options,
                                path_so_far: path,
                            };
                        }
                    }
                }
            },
            // Construction guarantees <= 2 branches; treat anything else as no match.
            _ => return RouteOutcome::NoMatch,
        };

        path.push(chosen.label.clone());
        match &chosen.target {
            Target::Spore(spore) => {
                return RouteOutcome::Resolved {
                    spore: spore.clone(),
                    path,
                };
            }
            Target::Node(next) => current = next.clone(),
        }
    }
}

/// Pick the branch with the strictly higher keyword score, or `None` on a tie.
fn pick<'a>(input: &str, a: &'a Branch, b: &'a Branch) -> Option<&'a Branch> {
    let score_a = match_score(input, &a.keywords, &[]);
    let score_b = match_score(input, &b.keywords, &[]);
    match score_a.cmp(&score_b) {
        Ordering::Greater => Some(a),
        Ordering::Less => Some(b),
        Ordering::Equal => None,
    }
}
