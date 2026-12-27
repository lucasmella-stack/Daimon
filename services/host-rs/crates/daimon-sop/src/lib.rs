//! Deterministic SOP (Standard Operating Procedure) engine.
//!
//! A SOP is an ordered list of command steps that run sequentially with **no
//! LLM round-trips** — the engine just executes, captures output, and reports.
//! This is the cheap, predictable path for tasks that are fully determined
//! (e.g. `cargo clippy` → `cargo fmt` → `cargo test` → `cargo audit`).
//!
//! Step execution is behind the [`StepExecutor`] trait so the sequencing logic
//! can be unit-tested without spawning real processes; [`ProcessExecutor`] is
//! the real implementation.
//
// Re-written clean from the idea of zeroclaw's `SopExecutionMode::Deterministic`
// (MIT/Apache-2.0) — concept from crates/zeroclaw-runtime/src/sop/. None of
// its trigger/approval/audit machinery is carried over.

mod engine;
mod error;
mod process;
mod sop;
mod step;

pub use engine::run_sop;
pub use error::SopError;
pub use process::ProcessExecutor;
pub use sop::{RunStatus, Sop, SopRun, StepResult, StepStatus};
pub use step::{SopStep, StepCommand, StepExecutor, StepOutcome};
