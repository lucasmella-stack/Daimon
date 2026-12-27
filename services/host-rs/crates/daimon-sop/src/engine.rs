use crate::sop::{RunStatus, Sop, SopRun, StepResult, StepStatus};
use crate::step::{SopStep, StepExecutor};

/// Run a SOP's steps in order using `executor`.
///
/// Each step is `Passed`/`Failed` by its exit code. A failed **required** step
/// aborts the run and the rest are `Skipped`; a failed non-required step is
/// recorded but execution continues. A step whose program cannot be spawned is
/// treated like a failed step (its `error` is filled in), never a panic.
pub fn run_sop(sop: &Sop, executor: &dyn StepExecutor) -> SopRun {
    let mut results = Vec::with_capacity(sop.steps.len());
    let mut aborted = false;

    for step in &sop.steps {
        if aborted {
            results.push(skipped(step));
            continue;
        }

        let result = execute(step, executor);
        let failed_required = step.required && result.status == StepStatus::Failed;
        results.push(result);
        if failed_required {
            aborted = true;
        }
    }

    SopRun {
        sop: sop.name.clone(),
        status: if aborted {
            RunStatus::Aborted
        } else {
            RunStatus::Completed
        },
        steps: results,
    }
}

fn execute(step: &SopStep, executor: &dyn StepExecutor) -> StepResult {
    match executor.run(&step.command) {
        Ok(outcome) => {
            let status = if outcome.succeeded() {
                StepStatus::Passed
            } else {
                StepStatus::Failed
            };
            StepResult {
                label: step.label.clone(),
                status,
                outcome: Some(outcome),
                error: None,
            }
        }
        Err(e) => StepResult {
            label: step.label.clone(),
            status: StepStatus::Failed,
            outcome: None,
            error: Some(e.to_string()),
        },
    }
}

fn skipped(step: &SopStep) -> StepResult {
    StepResult {
        label: step.label.clone(),
        status: StepStatus::Skipped,
        outcome: None,
        error: None,
    }
}
