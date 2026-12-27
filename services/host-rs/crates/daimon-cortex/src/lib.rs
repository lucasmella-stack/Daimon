//! Bayesian inference for Daimon's binary router.
//!
//! The router is a strictly binary trie: every routing decision is an A/B pick.
//! A small (1.5B) model is good at A/B but gives a *hard* answer that throws away
//! how sure it was — and treats "neither keyword matched" as a real 50/50 even
//! when one branch fires ten times as often as the other. Ignoring that base
//! rate when the model is unsure is, literally, the Bayesian trap.
//!
//! This crate fixes both by turning each decision into a posterior:
//!
//! ```text
//! P(A | evidence) ∝ P(evidence | A) · P(A)
//!                   └─ likelihood ─┘   └ prior ┘
//! ```
//!
//! - [`Prior`] is the per-node base rate, a Beta-conjugate counter that learns
//!   online from confirmed routes ([`Prior::observe`]).
//! - [`Evidence`] is what the model contributes: either a hard pick inverted
//!   through a measured [`Confusion`] matrix, or per-branch likelihoods derived
//!   from token logprobs.
//! - [`Belief`] is the normalized posterior over the two branches; its
//!   [`Belief::entropy`] says how unsure the cortex is.
//! - [`decide`] applies decision theory: commit to the MAP branch only when its
//!   posterior clears a cost-derived threshold, otherwise defer (ask a bigger
//!   model or the user).
//! - [`PathBelief`] multiplies per-node confidences into one calibrated number
//!   for the whole root-to-leaf path.
//!
//! Everything here is `f64` arithmetic with no I/O, so the host can call it from
//! any context and the behaviour is fully reproducible — the Hesper rule.

mod belief;
mod categorical;
mod confusion;
mod decision;
mod metrics;
mod prior;

pub use belief::{Belief, posterior};
pub use categorical::{Categorical, categorical_posterior};
pub use confusion::{Confusion, likelihood_from_logprobs};
pub use decision::{Decision, DecisionDetail, PathBelief, decide, decide_with_entropy};
pub use metrics::{Bin, Calibration, Outcome, calibration};
pub use prior::Prior;
