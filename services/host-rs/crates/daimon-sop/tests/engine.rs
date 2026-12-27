use std::cell::RefCell;
use std::collections::VecDeque;

use daimon_sop::{
    RunStatus, Sop, SopError, SopStep, StepCommand, StepExecutor, StepOutcome, StepStatus, run_sop,
};

/// Executor that returns pre-canned results in order, for testing sequencing
/// without spawning real processes.
struct MockExecutor {
    results: RefCell<VecDeque<Result<StepOutcome, SopError>>>,
}

impl MockExecutor {
    fn new(results: Vec<Result<StepOutcome, SopError>>) -> Self {
        Self {
            results: RefCell::new(results.into()),
        }
    }
}

impl StepExecutor for MockExecutor {
    fn run(&self, _command: &StepCommand) -> Result<StepOutcome, SopError> {
        self.results
            .borrow_mut()
            .pop_front()
            .expect("mock executor ran out of canned results")
    }
}

fn ok_outcome(code: i32) -> Result<StepOutcome, SopError> {
    Ok(StepOutcome {
        exit_code: Some(code),
        stdout: String::new(),
        stderr: String::new(),
    })
}

fn spawn_error() -> Result<StepOutcome, SopError> {
    Err(SopError::Spawn {
        program: "missing".to_string(),
        source: std::io::Error::from(std::io::ErrorKind::NotFound),
    })
}

fn step(label: &str, required: bool) -> SopStep {
    SopStep::new(
        label,
        StepCommand::new("noop", Vec::<String>::new()),
        required,
    )
}

#[test]
fn all_steps_pass_completes() {
    let sop = Sop::new(
        "rust-tooling",
        vec![step("clippy", true), step("fmt", true)],
    );
    let exec = MockExecutor::new(vec![ok_outcome(0), ok_outcome(0)]);

    let run = run_sop(&sop, &exec);

    assert_eq!(run.status, RunStatus::Completed);
    assert!(run.all_passed());
    assert_eq!(run.steps.len(), 2);
}

#[test]
fn required_failure_aborts_and_skips_rest() {
    let sop = Sop::new(
        "rust-tooling",
        vec![step("clippy", true), step("fmt", true), step("test", true)],
    );
    // clippy fails (exit 1); fmt and test must never run.
    let exec = MockExecutor::new(vec![ok_outcome(1)]);

    let run = run_sop(&sop, &exec);

    assert_eq!(run.status, RunStatus::Aborted);
    assert!(!run.all_passed());
    assert_eq!(run.steps[0].status, StepStatus::Failed);
    assert_eq!(run.steps[1].status, StepStatus::Skipped);
    assert_eq!(run.steps[2].status, StepStatus::Skipped);
}

#[test]
fn non_required_failure_continues() {
    let sop = Sop::new(
        "rust-tooling",
        vec![step("audit", false), step("test", true)],
    );
    let exec = MockExecutor::new(vec![ok_outcome(1), ok_outcome(0)]);

    let run = run_sop(&sop, &exec);

    // The non-required failure does not abort, so the run still completes.
    assert_eq!(run.status, RunStatus::Completed);
    assert!(!run.all_passed());
    assert_eq!(run.steps[0].status, StepStatus::Failed);
    assert_eq!(run.steps[1].status, StepStatus::Passed);
}

#[test]
fn spawn_error_is_a_failed_step_not_a_panic() {
    let sop = Sop::new("x", vec![step("missing", true)]);
    let exec = MockExecutor::new(vec![spawn_error()]);

    let run = run_sop(&sop, &exec);

    assert_eq!(run.status, RunStatus::Aborted);
    assert_eq!(run.steps[0].status, StepStatus::Failed);
    assert!(run.steps[0].outcome.is_none());
    assert!(run.steps[0].error.is_some());
}

#[test]
fn empty_sop_completes_vacuously() {
    let sop = Sop::new("empty", vec![]);
    let exec = MockExecutor::new(vec![]);

    let run = run_sop(&sop, &exec);

    assert_eq!(run.status, RunStatus::Completed);
    assert!(run.all_passed());
    assert!(run.steps.is_empty());
}
