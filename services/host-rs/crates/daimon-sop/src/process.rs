use std::process::Command;

use crate::error::SopError;
use crate::step::{StepCommand, StepExecutor, StepOutcome};

/// Runs steps as real OS processes via [`std::process::Command`].
///
/// SECURITY: this executes whatever program a SOP names. SOPs must come from
/// trusted local spores, never from untrusted input. Blocking I/O — call from
/// a blocking context (e.g. `tokio::task::spawn_blocking`) inside an async app.
#[derive(Debug, Default, Clone, Copy)]
pub struct ProcessExecutor;

impl StepExecutor for ProcessExecutor {
    fn run(&self, command: &StepCommand) -> Result<StepOutcome, SopError> {
        let mut cmd = Command::new(&command.program);
        cmd.args(&command.args);
        if let Some(cwd) = &command.cwd {
            cmd.current_dir(cwd);
        }
        let output = cmd.output().map_err(|source| SopError::Spawn {
            program: command.program.clone(),
            source,
        })?;
        Ok(StepOutcome {
            exit_code: output.status.code(),
            stdout: String::from_utf8_lossy(&output.stdout).into_owned(),
            stderr: String::from_utf8_lossy(&output.stderr).into_owned(),
        })
    }
}
