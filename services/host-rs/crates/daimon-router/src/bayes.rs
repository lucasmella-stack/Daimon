use std::cmp::Ordering;

use daimon_cortex::{Decision, PathBelief, Prior, decide_with_entropy, posterior};
use serde::{Deserialize, Serialize};

use crate::classifier::match_score;
use crate::trie::{BinaryTrie, Branch, Target, display_prefix};

/// Evidence the host supplies to break one binary tie.
///
/// The router stays pure: it does not know whether the likelihood came from
/// inverting a hard pick through a measured confusion matrix or from token
/// logprobs. It only needs the node's base rate and the per-branch likelihood.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct TieEvidence {
    /// Base rate `P(option 0)` at this node (from a learned [`Prior`]).
    pub prior_p_a: f64,
    /// `[P(evidence | option 0), P(evidence | option 1)]`.
    pub likelihood: [f64; 2],
}

impl TieEvidence {
    /// Build evidence from a learned prior and a likelihood vector.
    pub fn new(prior: &Prior, likelihood: [f64; 2]) -> Self {
        Self {
            prior_p_a: prior.p_a(),
            likelihood,
        }
    }
}

/// How a node's branch was chosen, with its calibrated confidence.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct NodeChoice {
    pub node_path: String,
    pub label: String,
    /// Posterior probability of the chosen branch (`1.0` for a free keyword win).
    pub confidence: f64,
    /// Whether the keyword classifier decided this for free (no model evidence).
    pub deterministic: bool,
    /// Shannon entropy (bits) of the posterior at this node.
    /// `0.0` for deterministic (keyword-won) nodes.
    pub entropy_bits: f64,
}

/// The result of routing an input with the Bayesian cortex.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "outcome", rename_all = "snake_case")]
pub enum BayesRoute {
    /// Reached a leaf. `path_confidence` is the product of every hop's
    /// confidence — the honest joint probability the whole path is right.
    Resolved {
        spore: String,
        choices: Vec<NodeChoice>,
        path_confidence: f64,
        /// Maximum per-node entropy on the path — the worst-case ignorance.
        max_entropy_bits: f64,
    },
    /// A tie's posterior did not clear `tau`: the cortex declines to guess.
    /// `confidence` is the MAP probability it fell short with.
    Deferred {
        node_path: String,
        options: [String; 2],
        choices_so_far: Vec<NodeChoice>,
        confidence: f64,
        /// Entropy at the node that caused the deferral.
        entropy_bits: f64,
    },
    /// The trie has no branch to take.
    NoMatch,
}

/// Tunables for a Bayesian route.
#[derive(Debug, Clone, Copy)]
pub struct BayesConfig {
    /// Confidence floor a tie's posterior must clear to commit (see
    /// [`daimon_cortex::decide`]). A keyword-decisive node descends for free
    /// regardless.
    pub tau: f64,
    /// Maximum tolerable entropy (bits) at any single node. If a posterior's
    /// entropy exceeds this, the router defers even if the MAP clears `tau`.
    /// `None` means entropy-only gating is off (confidence threshold still
    /// applies via `tau`).
    pub entropy_threshold: Option<f64>,
}

impl Default for BayesConfig {
    fn default() -> Self {
        // 0.5 commits to the MAP branch always (pure MAP); raise it to make the
        // cortex defer on shaky ties. Tuned later against measured data.
        Self {
            tau: 0.5,
            entropy_threshold: None,
        }
    }
}

/// Route `input` through the trie, using the cortex to break ties.
///
/// At each node the deterministic keyword classifier decides for free where it
/// can (confidence `1.0`). On a tie, `evidence(node_path, options)` supplies the
/// prior and likelihood; the cortex forms a posterior and either commits (above
/// `tau`) or defers. Confidences multiply into a path-level number.
pub fn route_bayes<F>(
    trie: &BinaryTrie,
    input: &str,
    config: BayesConfig,
    mut evidence: F,
) -> BayesRoute
where
    F: FnMut(&str, &[String; 2]) -> Option<TieEvidence>,
{
    let mut current = String::new();
    let mut choices: Vec<NodeChoice> = Vec::new();
    let mut path = PathBelief::default();
    let mut max_entropy: f64 = 0.0;

    loop {
        let Some(node) = trie.node(&current) else {
            return BayesRoute::NoMatch;
        };

        let node_path = display_prefix(&current);
        let chosen = match node.branches.as_slice() {
            [] => return BayesRoute::NoMatch,
            // A single branch needs no decision: descend for free, fully certain.
            [only] => {
                push_choice(&mut choices, &mut path, &node_path, only, 1.0, true, 0.0);
                only
            }
            [a, b] => match pick(input, a, b) {
                // Keyword winner: free, deterministic, treated as certain.
                Some(branch) => {
                    push_choice(&mut choices, &mut path, &node_path, branch, 1.0, true, 0.0);
                    branch
                }
                // Tie: the cortex weighs prior against the model's evidence.
                None => {
                    let options = [a.label.clone(), b.label.clone()];
                    let Some(ev) = evidence(node_path.as_str(), &options) else {
                        return BayesRoute::Deferred {
                            node_path,
                            options,
                            choices_so_far: choices,
                            confidence: 0.5,
                            entropy_bits: 1.0, // no evidence = maximum ignorance
                        };
                    };
                    let belief = posterior(ev.prior_p_a, ev.likelihood);
                    let detail = decide_with_entropy(&belief, config.tau);

                    // Entropy gate: defer if the posterior is too flat even
                    // when the MAP clears tau.
                    if let Some(h_max) = config.entropy_threshold
                        && detail.entropy_bits > h_max
                    {
                        return BayesRoute::Deferred {
                            node_path,
                            options,
                            choices_so_far: choices,
                            confidence: belief.map().1,
                            entropy_bits: detail.entropy_bits,
                        };
                    }

                    match detail.decision {
                        Decision::Commit { index, confidence } => {
                            max_entropy = max_entropy.max(detail.entropy_bits);
                            let branch = if index == 0 { a } else { b };
                            push_choice(
                                &mut choices,
                                &mut path,
                                &node_path,
                                branch,
                                confidence,
                                false,
                                detail.entropy_bits,
                            );
                            branch
                        }
                        Decision::Defer { confidence } => {
                            return BayesRoute::Deferred {
                                node_path,
                                options,
                                choices_so_far: choices,
                                confidence,
                                entropy_bits: detail.entropy_bits,
                            };
                        }
                    }
                }
            },
            _ => return BayesRoute::NoMatch,
        };

        match &chosen.target {
            Target::Spore(spore) => {
                return BayesRoute::Resolved {
                    spore: spore.clone(),
                    choices,
                    path_confidence: path.confidence(),
                    max_entropy_bits: max_entropy,
                };
            }
            Target::Node(next) => current = next.clone(),
        }
    }
}

/// Record a chosen branch and fold its confidence into the path belief.
fn push_choice(
    choices: &mut Vec<NodeChoice>,
    path: &mut PathBelief,
    node_path: &str,
    branch: &Branch,
    confidence: f64,
    deterministic: bool,
    entropy_bits: f64,
) {
    path.push(confidence);
    choices.push(NodeChoice {
        node_path: node_path.to_string(),
        label: branch.label.clone(),
        confidence,
        deterministic,
        entropy_bits,
    });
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

// Los tests viven en un archivo hermano para que este no pase de 300 lineas;
// siguen siendo el modulo hijo `tests`, con acceso a todo lo privado de aca.
#[cfg(test)]
#[path = "bayes_tests.rs"]
mod tests;
