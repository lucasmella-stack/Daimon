use serde::{Deserialize, Serialize};

use crate::step::{SopStep, StepOutcome};

/// A named, ordered sequence of steps to run deterministically.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Sop {
    pub name: String,
    pub steps: Vec<SopStep>,
}

impl Sop {
    pub fn new(name: impl Into<String>, steps: Vec<SopStep>) -> Self {
        Self {
            name: name.into(),
            steps,
        }
    }
}

/// Outcome of a single step within a run.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum StepStatus {
    Passed,
    Failed,
    /// Not run because an earlier required step aborted the run.
    Skipped,
}

/// The recorded result of one executed (or skipped) step.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct StepResult {
    pub label: String,
    pub status: StepStatus,
    /// `None` when the step was skipped or could not be spawned.
    pub outcome: Option<StepOutcome>,
    /// Set when the step could not be spawned at all.
    pub error: Option<String>,
}

/// Whether the run executed every step or aborted partway.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum RunStatus {
    /// Every step ran (some may have failed if they were not `required`).
    Completed,
    /// A required step failed; the remaining steps were skipped.
    Aborted,
}

/// The full record of executing a SOP.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SopRun {
    pub sop: String,
    pub status: RunStatus,
    pub steps: Vec<StepResult>,
}

impl SopRun {
    /// `true` only if every step passed.
    pub fn all_passed(&self) -> bool {
        self.steps.iter().all(|s| s.status == StepStatus::Passed)
    }
}
