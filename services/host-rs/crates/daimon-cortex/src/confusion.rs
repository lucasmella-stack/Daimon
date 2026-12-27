use serde::{Deserialize, Serialize};

/// A measured 2x2 confusion matrix for the model's binary picks.
///
/// `rows[true][pred]` is `P(model picks `pred` | the correct branch is `true`)`,
/// each row a distribution that sums to one. This is what lets the cortex *invert*
/// a hard pick into a likelihood: if the model says "0" but it confuses 0 and 1
/// a third of the time, that pick is weaker evidence than a raw "0" suggests.
///
/// Build it from a labelled routing set (the Hesper harness), or learn it online
/// with [`Confusion::observe`].
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct Confusion {
    /// Pseudo-counts; the likelihood is derived by row-normalizing these.
    counts: [[f64; 2]; 2],
}

impl Default for Confusion {
    /// Laplace-smoothed: every cell starts at 1, so an unmeasured model is a
    /// non-committal 50/50 rather than a divide-by-zero.
    fn default() -> Self {
        Self {
            counts: [[1.0, 1.0], [1.0, 1.0]],
        }
    }
}

impl Confusion {
    /// A confusion matrix from raw observed counts `[[c00, c01], [c10, c11]]`.
    pub fn from_counts(counts: [[f64; 2]; 2]) -> Self {
        Self { counts }
    }

    /// The likelihood vector `[P(pred | branch 0), P(pred | branch 1)]` for an
    /// observed hard pick `pred`. Out-of-range picks yield flat `[1, 1]`.
    pub fn likelihood(&self, pred: usize) -> [f64; 2] {
        if pred > 1 {
            return [1.0, 1.0];
        }
        [
            row_prob(&self.counts[0], pred),
            row_prob(&self.counts[1], pred),
        ]
    }

    /// Record a labelled observation: the model predicted `pred` when the correct
    /// branch was `truth`. Out-of-range indices are ignored.
    pub fn observe(&mut self, truth: usize, pred: usize) {
        if truth <= 1 && pred <= 1 {
            self.counts[truth][pred] += 1.0;
        }
    }

    /// Overall accuracy `P(pred == truth)` weighted by how often each truth was
    /// seen — the single headline number the harness reports, no spin.
    pub fn accuracy(&self) -> f64 {
        let total: f64 = self.counts.iter().flatten().sum();
        if total <= 0.0 {
            return 0.0;
        }
        (self.counts[0][0] + self.counts[1][1]) / total
    }
}

/// `P(pred | this row)` = cell / row total, guarding an empty row.
fn row_prob(row: &[f64; 2], pred: usize) -> f64 {
    let total = row[0] + row[1];
    if total <= 0.0 {
        return 0.5;
    }
    row[pred] / total
}

/// Turn two token logprobs into a likelihood `[P(e | 0), P(e | 1)]` via softmax.
///
/// When the model can report the logprob of each label token, this is a richer
/// signal than a hard pick: the *margin* between the logprobs carries the
/// model's confidence directly, with no confusion matrix needed.
pub fn likelihood_from_logprobs(logprob_a: f64, logprob_b: f64) -> [f64; 2] {
    let max = logprob_a.max(logprob_b);
    let ea = (logprob_a - max).exp();
    let eb = (logprob_b - max).exp();
    let sum = ea + eb;
    if sum <= 0.0 || !sum.is_finite() {
        return [1.0, 1.0];
    }
    [ea / sum, eb / sum]
}

#[cfg(test)]
mod tests {
    use super::*;

    const EPS: f64 = 1e-9;

    #[test]
    fn perfect_matrix_makes_a_pick_decisive() {
        let c = Confusion::from_counts([[100.0, 0.0], [0.0, 100.0]]);
        let l = c.likelihood(0);
        assert!((l[0] - 1.0).abs() < EPS);
        assert!(l[1] < EPS);
    }

    #[test]
    fn noisy_matrix_softens_a_pick() {
        // The model confuses the two branches a third of the time.
        let c = Confusion::from_counts([[2.0, 1.0], [1.0, 2.0]]);
        let l = c.likelihood(0);
        assert!((l[0] - 2.0 / 3.0).abs() < EPS);
        assert!((l[1] - 1.0 / 3.0).abs() < EPS);
    }

    #[test]
    fn out_of_range_pick_is_uninformative() {
        assert_eq!(Confusion::default().likelihood(5), [1.0, 1.0]);
    }

    #[test]
    fn observe_updates_accuracy() {
        let mut c = Confusion::from_counts([[0.0, 0.0], [0.0, 0.0]]);
        c.observe(0, 0);
        c.observe(1, 1);
        c.observe(0, 1); // one mistake
        assert!((c.accuracy() - 2.0 / 3.0).abs() < EPS);
    }

    #[test]
    fn logprobs_softmax_normalizes() {
        let l = likelihood_from_logprobs(-0.2, -1.5);
        assert!((l[0] + l[1] - 1.0).abs() < EPS);
        assert!(l[0] > l[1]); // higher logprob -> higher likelihood
    }

    #[test]
    fn logprobs_handle_large_negative_values() {
        // Underflow guard: very negative logprobs must not produce NaN.
        let l = likelihood_from_logprobs(-1000.0, -1001.0);
        assert!(l[0].is_finite() && l[1].is_finite());
        assert!((l[0] + l[1] - 1.0).abs() < EPS);
    }
}
