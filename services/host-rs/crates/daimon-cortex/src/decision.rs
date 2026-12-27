use serde::{Deserialize, Serialize};

use crate::belief::Belief;

/// What the cortex decided to do with a single binary node.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(tag = "decision", rename_all = "snake_case")]
pub enum Decision {
    /// Commit to `index` (0 or 1); `confidence` is its posterior probability.
    Commit { index: usize, confidence: f64 },
    /// The MAP branch did not clear the threshold; defer (escalate or ask).
    /// `confidence` is the MAP probability we fell short with.
    Defer { confidence: f64 },
}

/// Apply decision theory to a belief: commit to the MAP branch only if its
/// posterior clears `tau`, otherwise defer.
///
/// `tau` is the cost-derived confidence floor: set it from how much worse a
/// misroute is than a deferral. `0.5` always commits (pure MAP); `1.0` never
/// does. `tau` is clamped into `[0.5, 1.0]` — a floor below `0.5` is meaningless
/// for a binary choice.
pub fn decide(belief: &Belief, tau: f64) -> Decision {
    let tau = tau.clamp(0.5, 1.0);
    let (index, confidence) = belief.map();
    if confidence >= tau {
        Decision::Commit { index, confidence }
    } else {
        Decision::Defer { confidence }
    }
}

/// A decision bundled with the posterior's Shannon entropy — the cortex's
/// self-assessed ignorance at a single node.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct DecisionDetail {
    /// The commit/defer decision (same as [`decide`] would return).
    #[serde(flatten)]
    pub decision: Decision,
    /// Shannon entropy of the posterior in bits: `0.0` when certain, `1.0` at a
    /// coin-flip. This is the raw "I don't know" signal — high entropy should
    /// trigger escalation to a larger model even when the MAP clears `tau`.
    pub entropy_bits: f64,
}

/// Like [`decide`], but also returns the entropy of the posterior.
///
/// Callers that gate on entropy (e.g. "defer when the posterior is too flat even
/// if the MAP is above `tau`") use this to avoid recomputing the belief.
pub fn decide_with_entropy(belief: &Belief, tau: f64) -> DecisionDetail {
    DecisionDetail {
        decision: decide(belief, tau),
        entropy_bits: belief.entropy(),
    }
}

/// The running confidence of a whole root-to-leaf path.
///
/// Each committed node multiplies its posterior into the product, so a leaf
/// reached through four 90%-confident hops is reported at ~0.66 — the honest
/// joint confidence, not four separate numbers. This is what gates auto-running
/// a spore versus confirming with the user.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct PathBelief {
    confidence: f64,
    hops: u32,
}

impl Default for PathBelief {
    /// An empty path is certain (the multiplicative identity).
    fn default() -> Self {
        Self {
            confidence: 1.0,
            hops: 0,
        }
    }
}

impl PathBelief {
    /// Fold one node's chosen-branch confidence into the path.
    pub fn push(&mut self, node_confidence: f64) {
        self.confidence *= node_confidence.clamp(0.0, 1.0);
        self.hops += 1;
    }

    /// Joint confidence of the path so far, in `[0, 1]`.
    pub fn confidence(&self) -> f64 {
        self.confidence
    }

    /// Number of decisions folded in.
    pub fn hops(&self) -> u32 {
        self.hops
    }

    /// Whether the whole path clears a confidence floor (e.g. to auto-run).
    pub fn clears(&self, floor: f64) -> bool {
        self.confidence >= floor
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const EPS: f64 = 1e-9;

    #[test]
    fn commits_above_the_threshold() {
        let d = decide(&Belief::new(0.9), 0.8);
        assert_eq!(
            d,
            Decision::Commit {
                index: 0,
                confidence: 0.9
            }
        );
    }

    #[test]
    fn defers_below_the_threshold() {
        let d = decide(&Belief::new(0.6), 0.8);
        assert!(matches!(d, Decision::Defer { .. }));
    }

    #[test]
    fn commits_to_branch_one_when_it_wins() {
        let d = decide(&Belief::new(0.05), 0.8);
        assert_eq!(
            d,
            Decision::Commit {
                index: 1,
                confidence: 0.95
            }
        );
    }

    #[test]
    fn tau_below_half_is_clamped_so_a_tie_still_commits() {
        // A degenerate tau must not commit a coin-flip with false confidence.
        let d = decide(&Belief::uniform(), 0.1);
        assert_eq!(
            d,
            Decision::Commit {
                index: 0,
                confidence: 0.5
            }
        );
    }

    #[test]
    fn path_confidence_is_the_product_of_hops() {
        let mut path = PathBelief::default();
        path.push(0.9);
        path.push(0.9);
        assert!((path.confidence() - 0.81).abs() < EPS);
        assert_eq!(path.hops(), 2);
    }

    #[test]
    fn empty_path_is_certain() {
        assert!((PathBelief::default().confidence() - 1.0).abs() < EPS);
    }

    #[test]
    fn clears_compares_against_a_floor() {
        let mut path = PathBelief::default();
        path.push(0.95);
        path.push(0.95);
        assert!(path.clears(0.9));
        assert!(!path.clears(0.95));
    }

    #[test]
    fn decide_with_entropy_carries_the_entropy() {
        let belief = Belief::new(0.7);
        let detail = decide_with_entropy(&belief, 0.5);
        assert!((detail.entropy_bits - belief.entropy()).abs() < EPS);
    }

    #[test]
    fn decide_with_entropy_does_not_change_the_decision() {
        for &p in &[0.5, 0.6, 0.8, 0.95, 1.0] {
            let belief = Belief::new(p);
            for &tau in &[0.5, 0.7, 0.9] {
                let detail = decide_with_entropy(&belief, tau);
                assert_eq!(detail.decision, decide(&belief, tau));
            }
        }
    }

    #[test]
    fn high_entropy_at_coin_flip() {
        let detail = decide_with_entropy(&Belief::uniform(), 0.5);
        assert!((detail.entropy_bits - 1.0).abs() < EPS);
    }

    #[test]
    fn zero_entropy_at_certainty() {
        let detail = decide_with_entropy(&Belief::new(1.0), 0.5);
        assert!(detail.entropy_bits < EPS);
    }
}
