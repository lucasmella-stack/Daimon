use serde::{Deserialize, Serialize};

/// A normalized posterior over a binary (A/B) decision.
///
/// `p_a` is `P(branch 0)`; `P(branch 1)` is its complement. Always in `[0, 1]`.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct Belief {
    p_a: f64,
}

impl Belief {
    /// A belief from `P(branch 0)`, clamped into `[0, 1]`.
    pub fn new(p_a: f64) -> Self {
        Self {
            p_a: p_a.clamp(0.0, 1.0),
        }
    }

    /// Maximum-ignorance belief: a true 50/50.
    pub fn uniform() -> Self {
        Self { p_a: 0.5 }
    }

    /// `P(branch `index`)` for `index` 0 or 1; any other index is `0.0`.
    pub fn p(&self, index: usize) -> f64 {
        match index {
            0 => self.p_a,
            1 => 1.0 - self.p_a,
            _ => 0.0,
        }
    }

    /// The most probable branch and its posterior probability (the confidence).
    ///
    /// Ties resolve to branch 0; callers that care about ties should inspect the
    /// confidence (`0.5`) rather than the index.
    pub fn map(&self) -> (usize, f64) {
        if self.p_a >= 0.5 {
            (0, self.p_a)
        } else {
            (1, 1.0 - self.p_a)
        }
    }

    /// Shannon entropy in bits: `0.0` when certain, `1.0` at a 50/50.
    ///
    /// This is the cortex's own "I don't know" signal — high entropy is what
    /// should trigger escalation to a larger model.
    pub fn entropy(&self) -> f64 {
        binary_entropy(self.p_a)
    }
}

/// Combine a prior `P(branch 0)` with per-branch likelihoods into a posterior.
///
/// `likelihood` is `[P(e | branch 0), P(e | branch 1)]`. The unnormalized
/// products are renormalized to sum to one; a zero-mass result (both products
/// vanish — degenerate evidence) falls back to the prior unchanged so a broken
/// signal never corrupts the belief.
pub fn posterior(prior_p_a: f64, likelihood: [f64; 2]) -> Belief {
    let prior = prior_p_a.clamp(0.0, 1.0);
    let unnorm_a = likelihood[0].max(0.0) * prior;
    let unnorm_b = likelihood[1].max(0.0) * (1.0 - prior);
    let total = unnorm_a + unnorm_b;
    if total <= 0.0 || !total.is_finite() {
        return Belief::new(prior);
    }
    Belief::new(unnorm_a / total)
}

/// Binary Shannon entropy in bits, with the standard `0·log0 = 0` convention.
fn binary_entropy(p: f64) -> f64 {
    if p <= 0.0 || p >= 1.0 {
        return 0.0;
    }
    let q = 1.0 - p;
    -(p * p.log2() + q * q.log2())
}

#[cfg(test)]
mod tests {
    use super::*;

    const EPS: f64 = 1e-9;

    #[test]
    fn uniform_likelihood_returns_the_prior() {
        // No discriminating evidence: posterior is exactly the base rate.
        let b = posterior(0.8, [1.0, 1.0]);
        assert!((b.p(0) - 0.8).abs() < EPS);
    }

    #[test]
    fn base_rate_trap_a_skewed_prior_overrides_modest_evidence() {
        // Evidence leans 2:1 toward branch 0, but branch 1 is 20x more common.
        // The naive (prior-free) answer would pick 0; Bayes correctly keeps 1.
        let b = posterior(1.0 / 21.0, [2.0, 1.0]);
        assert_eq!(b.map().0, 1);
    }

    #[test]
    fn strong_evidence_overrides_a_skewed_prior() {
        // 100:1 likelihood beats the 20:1 base rate — evidence wins when loud.
        let b = posterior(1.0 / 21.0, [100.0, 1.0]);
        assert_eq!(b.map().0, 0);
    }

    #[test]
    fn posterior_is_normalized() {
        let b = posterior(0.3, [0.7, 0.4]);
        assert!((b.p(0) + b.p(1) - 1.0).abs() < EPS);
    }

    #[test]
    fn degenerate_evidence_falls_back_to_prior() {
        let b = posterior(0.65, [0.0, 0.0]);
        assert!((b.p(0) - 0.65).abs() < EPS);
    }

    #[test]
    fn entropy_is_max_at_half_and_zero_at_the_edges() {
        assert!((Belief::uniform().entropy() - 1.0).abs() < EPS);
        assert!(Belief::new(1.0).entropy() < EPS);
        assert!(Belief::new(0.0).entropy() < EPS);
        assert!(Belief::new(0.9).entropy() < 1.0);
    }

    #[test]
    fn map_breaks_a_tie_toward_branch_zero() {
        assert_eq!(Belief::uniform().map(), (0, 0.5));
    }

    #[test]
    fn out_of_range_index_has_zero_mass() {
        assert_eq!(Belief::new(0.7).p(2), 0.0);
    }
}
