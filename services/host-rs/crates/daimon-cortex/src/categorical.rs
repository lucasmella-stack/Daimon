use serde::{Deserialize, Serialize};

/// A normalized posterior over `n` categories — one per candidate knowledge
/// spore.
///
/// The multi-class generalization of [`crate::Belief`]: a `Belief` is a coin
/// (A/B), a `Categorical` is an n-sided die. cre-allucination uses it to pick
/// which knowledge spore (if any) to inject for a request.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Categorical {
    probs: Vec<f64>,
}

impl Categorical {
    /// A categorical from unnormalized non-negative weights, renormalized to sum
    /// to one.
    ///
    /// Negative or non-finite weights are clamped to zero; an all-zero total
    /// falls back to uniform, so a broken signal never yields a degenerate
    /// distribution that would poison the decision downstream.
    pub fn new(weights: Vec<f64>) -> Self {
        let n = weights.len();
        if n == 0 {
            return Self { probs: Vec::new() };
        }
        let cleaned: Vec<f64> = weights
            .into_iter()
            .map(|w| if w.is_finite() && w > 0.0 { w } else { 0.0 })
            .collect();
        let total: f64 = cleaned.iter().sum();
        if total <= 0.0 || !total.is_finite() {
            return Self::uniform(n);
        }
        Self {
            probs: cleaned.into_iter().map(|w| w / total).collect(),
        }
    }

    /// Maximum-ignorance distribution: every category equally likely.
    pub fn uniform(n: usize) -> Self {
        if n == 0 {
            return Self { probs: Vec::new() };
        }
        Self {
            probs: vec![1.0 / n as f64; n],
        }
    }

    /// `P(category `index`)`; an out-of-range index has `0.0` mass.
    pub fn p(&self, index: usize) -> f64 {
        self.probs.get(index).copied().unwrap_or(0.0)
    }

    /// Number of categories.
    pub fn len(&self) -> usize {
        self.probs.len()
    }

    /// Whether there are no categories at all.
    pub fn is_empty(&self) -> bool {
        self.probs.is_empty()
    }

    /// The most probable category and its posterior probability (the confidence),
    /// or `None` when there are no categories.
    ///
    /// Ties resolve to the lowest index; callers that care about ties should
    /// inspect the confidence rather than the index.
    pub fn map(&self) -> Option<(usize, f64)> {
        let mut best: Option<(usize, f64)> = None;
        for (i, &p) in self.probs.iter().enumerate() {
            if best.is_none_or(|(_, bp)| p > bp) {
                best = Some((i, p));
            }
        }
        best
    }

    /// Shannon entropy in bits, with the standard `0·log0 = 0` convention.
    ///
    /// `0.0` when one category is certain; `log2(n)` at the uniform — the
    /// cortex's raw "I don't know" signal over many spores.
    pub fn entropy(&self) -> f64 {
        -self
            .probs
            .iter()
            .filter(|&&p| p > 0.0)
            .map(|&p| p * p.log2())
            .sum::<f64>()
    }

    /// Entropy normalized to `[0, 1]` by its maximum (`log2(n)`).
    ///
    /// A single threshold then works regardless of how many spores are in play
    /// (binary `Belief` entropy is already in this range). A lone category
    /// (`n = 1`) carries no uncertainty, so this is `0.0`.
    pub fn normalized_entropy(&self) -> f64 {
        let n = self.probs.len();
        if n <= 1 {
            return 0.0;
        }
        self.entropy() / (n as f64).log2()
    }
}

/// Combine per-category priors with per-category likelihoods into a posterior.
///
/// `posterior_i ∝ likelihood_i · prior_i`, renormalized — the multi-class
/// generalization of [`crate::posterior`]. Mismatched lengths or a zero-mass
/// result (degenerate evidence) fall back to the renormalized priors, so a
/// broken likelihood never corrupts the learned base rates.
pub fn categorical_posterior(priors: &[f64], likelihoods: &[f64]) -> Categorical {
    if priors.is_empty() || priors.len() != likelihoods.len() {
        return Categorical::new(priors.to_vec());
    }
    let products: Vec<f64> = priors
        .iter()
        .zip(likelihoods)
        .map(|(&pr, &li)| pr.max(0.0) * li.max(0.0))
        .collect();
    let total: f64 = products.iter().sum();
    if total <= 0.0 || !total.is_finite() {
        return Categorical::new(priors.to_vec());
    }
    Categorical::new(products)
}

#[cfg(test)]
mod tests {
    use super::*;

    const EPS: f64 = 1e-9;

    #[test]
    fn new_renormalizes_to_sum_one() {
        let c = Categorical::new(vec![1.0, 3.0]);
        assert!((c.p(0) - 0.25).abs() < EPS);
        assert!((c.p(1) - 0.75).abs() < EPS);
    }

    #[test]
    fn new_clamps_negative_and_nonfinite_weights() {
        let c = Categorical::new(vec![2.0, -5.0, f64::NAN, 2.0]);
        assert!((c.p(0) - 0.5).abs() < EPS);
        assert_eq!(c.p(1), 0.0);
        assert_eq!(c.p(2), 0.0);
        assert!((c.p(3) - 0.5).abs() < EPS);
    }

    #[test]
    fn all_zero_weights_fall_back_to_uniform() {
        let c = Categorical::new(vec![0.0, 0.0, 0.0]);
        for i in 0..3 {
            assert!((c.p(i) - 1.0 / 3.0).abs() < EPS);
        }
    }

    #[test]
    fn uniform_sums_to_one() {
        let c = Categorical::uniform(4);
        let total: f64 = (0..4).map(|i| c.p(i)).sum();
        assert!((total - 1.0).abs() < EPS);
    }

    #[test]
    fn map_picks_the_argmax() {
        let c = Categorical::new(vec![0.2, 0.5, 0.3]);
        assert_eq!(c.map(), Some((1, 0.5)));
    }

    #[test]
    fn map_breaks_ties_toward_the_lowest_index() {
        let c = Categorical::uniform(3);
        let (idx, conf) = c.map().unwrap();
        assert_eq!(idx, 0);
        assert!((conf - 1.0 / 3.0).abs() < EPS);
    }

    #[test]
    fn map_is_none_when_empty() {
        assert_eq!(Categorical::new(vec![]).map(), None);
    }

    #[test]
    fn entropy_is_zero_when_certain() {
        let c = Categorical::new(vec![0.0, 1.0, 0.0]);
        assert!(c.entropy() < EPS);
    }

    #[test]
    fn entropy_is_log2_n_at_uniform() {
        let c = Categorical::uniform(8);
        assert!((c.entropy() - 3.0).abs() < EPS); // log2(8) = 3
    }

    #[test]
    fn normalized_entropy_spans_zero_to_one() {
        assert!((Categorical::uniform(5).normalized_entropy() - 1.0).abs() < EPS);
        assert!(Categorical::new(vec![0.0, 1.0]).normalized_entropy() < EPS);
        // A single category has no uncertainty to normalize.
        assert!(Categorical::uniform(1).normalized_entropy() < EPS);
    }

    #[test]
    fn posterior_with_uniform_likelihood_returns_the_priors() {
        let c = categorical_posterior(&[0.2, 0.3, 0.5], &[1.0, 1.0, 1.0]);
        assert!((c.p(0) - 0.2).abs() < EPS);
        assert!((c.p(2) - 0.5).abs() < EPS);
    }

    #[test]
    fn posterior_lets_strong_evidence_override_a_skewed_prior() {
        // Category 2 is rare (prior 0.1) but the evidence screams for it.
        let c = categorical_posterior(&[0.45, 0.45, 0.1], &[1.0, 1.0, 50.0]);
        assert_eq!(c.map().unwrap().0, 2);
    }

    #[test]
    fn posterior_respects_the_base_rate_under_weak_evidence() {
        // Evidence barely favors 0, but 1 is far more common -> keep 1.
        let c = categorical_posterior(&[0.05, 0.95], &[1.2, 1.0]);
        assert_eq!(c.map().unwrap().0, 1);
    }

    #[test]
    fn posterior_falls_back_to_priors_on_degenerate_evidence() {
        let c = categorical_posterior(&[0.3, 0.7], &[0.0, 0.0]);
        assert!((c.p(0) - 0.3).abs() < EPS);
        assert!((c.p(1) - 0.7).abs() < EPS);
    }

    #[test]
    fn posterior_falls_back_on_length_mismatch() {
        let c = categorical_posterior(&[0.5, 0.5], &[1.0]);
        assert!((c.p(0) - 0.5).abs() < EPS);
    }
}
