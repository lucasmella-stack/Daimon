use serde::{Deserialize, Serialize};

/// One model decision paired with whether it was actually correct.
///
/// `confidence` is the posterior the cortex committed with; `correct` is the
/// ground truth from a labelled set. These are the rows the calibration harness
/// collects to ask the only question that matters under Hesper: *when the cortex
/// says 80%, is it right 80% of the time?*
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct Outcome {
    pub confidence: f64,
    pub correct: bool,
}

/// A calibration report over a set of [`Outcome`]s — evidence, not spin.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Calibration {
    pub total: usize,
    /// Fraction of decisions that were correct.
    pub accuracy: f64,
    /// Mean confidence asserted across all decisions.
    pub mean_confidence: f64,
    /// Expected Calibration Error: the gap between asserted confidence and
    /// observed accuracy, averaged over confidence bins. Lower is better; `0.0`
    /// means perfectly calibrated.
    pub ece: f64,
    /// Per-bin breakdown so over/under-confidence is visible, not just summarized.
    pub bins: Vec<Bin>,
}

/// One confidence bin of the reliability diagram.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Bin {
    /// Inclusive lower / exclusive upper confidence edges (the last bin includes 1.0).
    pub lower: f64,
    pub upper: f64,
    pub count: usize,
    /// Mean confidence asserted in this bin.
    pub mean_confidence: f64,
    /// Fraction actually correct in this bin.
    pub accuracy: f64,
}

/// Compute a calibration report over `outcomes`, bucketing into `bins` equal-width
/// confidence bins (a typical choice is 10).
///
/// ECE is the count-weighted mean of `|accuracy - mean_confidence|` per bin —
/// the standard estimator. An empty input yields an all-zero report.
pub fn calibration(outcomes: &[Outcome], bins: usize) -> Calibration {
    let bins = bins.max(1);
    let total = outcomes.len();
    if total == 0 {
        return Calibration {
            total: 0,
            accuracy: 0.0,
            mean_confidence: 0.0,
            ece: 0.0,
            bins: Vec::new(),
        };
    }

    let mut sums = vec![BinAcc::default(); bins];
    for o in outcomes {
        let idx = bin_index(o.confidence, bins);
        sums[idx].add(o.confidence, o.correct);
    }

    let report_bins: Vec<Bin> = sums
        .iter()
        .enumerate()
        .map(|(i, acc)| {
            let lower = i as f64 / bins as f64;
            let upper = (i + 1) as f64 / bins as f64;
            Bin {
                lower,
                upper,
                count: acc.count,
                mean_confidence: acc.mean_confidence(),
                accuracy: acc.accuracy(),
            }
        })
        .collect();

    let ece = report_bins
        .iter()
        .map(|b| (b.count as f64 / total as f64) * (b.accuracy - b.mean_confidence).abs())
        .sum();

    let correct = outcomes.iter().filter(|o| o.correct).count();
    let mean_confidence = outcomes.iter().map(|o| o.confidence).sum::<f64>() / total as f64;

    Calibration {
        total,
        accuracy: correct as f64 / total as f64,
        mean_confidence,
        ece,
        bins: report_bins,
    }
}

/// Bin a confidence in `[0, 1]`; `1.0` falls into the last bin.
fn bin_index(confidence: f64, bins: usize) -> usize {
    let c = confidence.clamp(0.0, 1.0);
    ((c * bins as f64) as usize).min(bins - 1)
}

#[derive(Debug, Clone, Copy, Default)]
struct BinAcc {
    count: usize,
    confidence_sum: f64,
    correct: usize,
}

impl BinAcc {
    fn add(&mut self, confidence: f64, correct: bool) {
        self.count += 1;
        self.confidence_sum += confidence;
        self.correct += usize::from(correct);
    }

    fn mean_confidence(&self) -> f64 {
        if self.count == 0 {
            0.0
        } else {
            self.confidence_sum / self.count as f64
        }
    }

    fn accuracy(&self) -> f64 {
        if self.count == 0 {
            0.0
        } else {
            self.correct as f64 / self.count as f64
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const EPS: f64 = 1e-9;

    fn outcome(confidence: f64, correct: bool) -> Outcome {
        Outcome {
            confidence,
            correct,
        }
    }

    #[test]
    fn empty_is_all_zero() {
        let c = calibration(&[], 10);
        assert_eq!(c.total, 0);
        assert!(c.bins.is_empty());
    }

    #[test]
    fn perfectly_calibrated_has_zero_ece() {
        // 80% confidence, correct exactly 8 of 10 times -> ECE 0.
        let mut outcomes = Vec::new();
        for i in 0..10 {
            outcomes.push(outcome(0.8, i < 8));
        }
        let c = calibration(&outcomes, 10);
        assert!((c.accuracy - 0.8).abs() < EPS);
        assert!(c.ece < EPS);
    }

    #[test]
    fn overconfidence_shows_up_as_ece() {
        // Asserts 0.9 but only right half the time: ECE ~0.4.
        let mut outcomes = Vec::new();
        for i in 0..10 {
            outcomes.push(outcome(0.9, i < 5));
        }
        let c = calibration(&outcomes, 10);
        assert!((c.ece - 0.4).abs() < 1e-6);
    }

    #[test]
    fn confidence_of_one_lands_in_the_last_bin() {
        let c = calibration(&[outcome(1.0, true)], 10);
        let last = c.bins.last().unwrap();
        assert_eq!(last.count, 1);
        assert!((last.upper - 1.0).abs() < EPS);
    }

    #[test]
    fn accuracy_counts_correct_fraction() {
        let outcomes = [outcome(0.6, true), outcome(0.6, false), outcome(0.7, true)];
        let c = calibration(&outcomes, 5);
        assert!((c.accuracy - 2.0 / 3.0).abs() < EPS);
    }
}
