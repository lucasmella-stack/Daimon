use std::path::PathBuf;

use serde::{Deserialize, Serialize};

use crate::error::SopError;

/// A single command to run: program plus arguments and optional working dir.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct StepCommand {
    pub program: String,
    #[serde(default)]
    pub args: Vec<String>,
    #[serde(default)]
    pub cwd: Option<PathBuf>,
}

impl StepCommand {
    /// Convenience constructor from a program and string args.
    pub fn new(
        program: impl Into<String>,
        args: impl IntoIterator<Item = impl Into<String>>,
    ) -> Self {
        Self {
            program: program.into(),
            args: args.into_iter().map(Into::into).collect(),
            cwd: None,
        }
    }

    /// Set the working directory the command runs in.
    pub fn in_dir(mut self, cwd: impl Into<PathBuf>) -> Self {
        self.cwd = Some(cwd.into());
        self
    }
}

/// One step of a SOP: a labelled command and whether its failure aborts the run.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SopStep {
    pub label: String,
    pub command: StepCommand,
    /// If `true`, a failure aborts the run and skips remaining steps.
    #[serde(default)]
    pub required: bool,
}

impl SopStep {
    pub fn new(label: impl Into<String>, command: StepCommand, required: bool) -> Self {
        Self {
            label: label.into(),
            command,
            required,
        }
    }
}

/// What a command produced when it ran.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct StepOutcome {
    /// Process exit code, or `None` if terminated by a signal.
    pub exit_code: Option<i32>,
    pub stdout: String,
    pub stderr: String,
}

impl StepOutcome {
    /// Whether the command exited successfully (exit code 0).
    pub fn succeeded(&self) -> bool {
        self.exit_code == Some(0)
    }
}

/// Runs a [`StepCommand`] and returns its [`StepOutcome`].
///
/// Behind a trait so the engine's sequencing can be tested with a mock and the
/// real process spawning lives in one place ([`crate::ProcessExecutor`]).
pub trait StepExecutor {
    fn run(&self, command: &StepCommand) -> Result<StepOutcome, SopError>;
}
