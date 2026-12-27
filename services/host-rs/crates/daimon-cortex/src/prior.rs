use serde::{Deserialize, Serialize};

/// A learnable base rate for a binary node, as a Beta-conjugate counter.
///
/// `alpha` and `beta` are the (pseudo-)counts of how often branch 0 and branch 1
/// were the right answer. The point estimate `P(branch 0) = alpha / (alpha+beta)`
/// is the prior fed to [`super::posterior`]. Both start at `1.0` (a uniform
/// Beta(1,1) — Laplace's rule), so an unseen node is an honest 50/50, and each
/// confirmed route nudges the rate via [`Prior::observe`].
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct Prior {
    alpha: f64,
    beta: f64,
}

impl Default for Prior {
    fn default() -> Self {
        Self {
            alpha: 1.0,
            beta: 1.0,
        }
    }
}

impl Prior {
    /// A prior seeded with explicit pseudo-counts (e.g. from measured data).
    ///
    /// Non-positive counts are lifted to a tiny epsilon so the rate stays finite.
    pub fn with_counts(alpha: f64, beta: f64) -> Self {
        Self {
            alpha: alpha.max(f64::EPSILON),
            beta: beta.max(f64::EPSILON),
        }
    }

    /// The current base rate `P(branch 0)`.
    pub fn p_a(&self) -> f64 {
        self.alpha / (self.alpha + self.beta)
    }

    /// Record a confirmed outcome: `chose_a` true means branch 0 was correct.
    ///
    /// This is the online, virtuous side of the loop — the cortex's base rates
    /// track real usage instead of staying frozen at install time.
    pub fn observe(&mut self, chose_a: bool) {
        if chose_a {
            self.alpha += 1.0;
        } else {
            self.beta += 1.0;
        }
    }

    /// Total evidence behind this prior — how much the base rate can be trusted.
    pub fn strength(&self) -> f64 {
        self.alpha + self.beta
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const EPS: f64 = 1e-9;

    #[test]
    fn default_is_an_honest_half() {
        assert!((Prior::default().p_a() - 0.5).abs() < EPS);
    }

    #[test]
    fn observing_branch_zero_raises_its_rate() {
        let mut p = Prior::default();
        let before = p.p_a();
        p.observe(true);
        assert!(p.p_a() > before);
    }

    #[test]
    fn observing_branch_one_lowers_the_rate_for_zero() {
        let mut p = Prior::default();
        p.observe(false);
        assert!(p.p_a() < 0.5);
    }

    #[test]
    fn rate_converges_toward_the_observed_frequency() {
        let mut p = Prior::default();
        for _ in 0..98 {
            p.observe(true);
        }
        // 99 successes + 1 prior pseudo-count over 100 total.
        assert!((p.p_a() - 0.99).abs() < 0.01);
        assert!(p.strength() >= 100.0);
    }

    #[test]
    fn explicit_counts_set_the_rate() {
        let p = Prior::with_counts(3.0, 1.0);
        assert!((p.p_a() - 0.75).abs() < EPS);
    }

    #[test]
    fn non_positive_counts_stay_finite() {
        let p = Prior::with_counts(0.0, 0.0);
        assert!(p.p_a().is_finite());
    }
}
