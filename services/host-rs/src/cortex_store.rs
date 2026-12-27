use std::collections::HashMap;
use std::path::{Path, PathBuf};

use daimon_cortex::{Confusion, Prior, likelihood_from_logprobs};
use daimon_router::TieEvidence;
use serde::{Deserialize, Serialize};

/// The cortex's learned state: per-node base rates and the model confusion
/// matrix — the online, virtuous side of the Bayesian loop. Every confirmed
/// route nudges a node's [`Prior`]; every labelled pick refines the
/// [`Confusion`] matrix. Cheap to clone (a handful of nodes + a 2x2 matrix), so
/// the routing path snapshots it under a brief lock and runs the slow model
/// calls lock-free while a confirm mutates the shared copy.
#[derive(Debug, Default, Clone, Serialize, Deserialize)]
pub(crate) struct CortexState {
    /// Base rate per trie node, keyed by node path (`<root>`, `code`, ...).
    priors: HashMap<String, Prior>,
    /// The model's binary-pick confusion matrix, shared across nodes.
    confusion: Confusion,
}

impl CortexState {
    /// The learned base rate for `node_path`, defaulting to an honest 50/50.
    pub(crate) fn prior(&self, node_path: &str) -> Prior {
        self.priors.get(node_path).copied().unwrap_or_default()
    }

    /// Invert a hard model pick into a likelihood via the confusion matrix.
    fn likelihood(&self, pred: usize) -> [f64; 2] {
        self.confusion.likelihood(pred)
    }

    /// Build the tie evidence for a node: its base rate weighed with the
    /// likelihood of the model's hard pick (inverted through the confusion
    /// matrix). The one place priors and the confusion matrix meet.
    pub(crate) fn evidence(&self, node_path: &str, pred: usize) -> TieEvidence {
        TieEvidence::new(&self.prior(node_path), self.likelihood(pred))
    }

    /// Build tie evidence from the model's per-label token logprobs: the node's
    /// base rate weighed with a softmax of the logprob margin. Richer than
    /// [`Self::evidence`] — the model's own confidence is used directly.
    pub(crate) fn evidence_from_logprobs(
        &self,
        node_path: &str,
        logprobs: [f64; 2],
    ) -> TieEvidence {
        let likelihood = likelihood_from_logprobs(logprobs[0], logprobs[1]);
        TieEvidence::new(&self.prior(node_path), likelihood)
    }

    /// The model's current measured pick accuracy (no spin — the Hesper number).
    pub(crate) fn accuracy(&self) -> f64 {
        self.confusion.accuracy()
    }

    /// Record a confirmed route at `node_path` (was branch 0 chosen?).
    fn observe_route(&mut self, node_path: &str, chose_a: bool) {
        self.priors
            .entry(node_path.to_string())
            .or_default()
            .observe(chose_a);
    }

    /// Record a labelled pick (`truth` was correct, model said `pred`).
    fn observe_pick(&mut self, truth: usize, pred: usize) {
        self.confusion.observe(truth, pred);
    }
}

/// File-backed handle over the cortex memory: the durable, shared learning
/// state. Held behind a lock in `AppState`, so the routing path reads a snapshot
/// while a confirm mutates and persists atomically — no lost updates, no per-
/// request disk reads.
#[derive(Debug)]
pub(crate) struct CortexMemory {
    path: PathBuf,
    state: CortexState,
}

impl CortexMemory {
    /// Load from `path`, starting empty (uniform priors, Laplace confusion) if
    /// the file is absent or unreadable — a missing memory must never break
    /// routing, only make it less informed.
    pub(crate) fn load(path: impl Into<PathBuf>) -> Self {
        let path = path.into();
        let state = std::fs::read_to_string(&path)
            .ok()
            .and_then(|text| serde_json::from_str(&text).ok())
            .unwrap_or_default();
        Self { path, state }
    }

    /// A cheap clone of the learned state for the read-only routing path, so the
    /// caller releases the lock before any slow model call.
    pub(crate) fn snapshot(&self) -> CortexState {
        self.state.clone()
    }

    /// The model's current measured pick accuracy.
    pub(crate) fn accuracy(&self) -> f64 {
        self.state.accuracy()
    }

    /// Record a confirmed route at `node_path`. Mutates in memory only; call
    /// [`Self::persist`] once after a batch of observations.
    pub(crate) fn observe_route(&mut self, node_path: &str, chose_a: bool) {
        self.state.observe_route(node_path, chose_a);
    }

    /// Record a labelled pick. Mutates in memory only; persist after the batch.
    pub(crate) fn observe_pick(&mut self, truth: usize, pred: usize) {
        self.state.observe_pick(truth, pred);
    }

    /// Best-effort write of the whole state to disk; a failure is logged, never
    /// fatal. Called once per confirm, after the batch of observations.
    pub(crate) fn persist(&self) {
        if let Some(parent) = self.path.parent() {
            let _ = std::fs::create_dir_all(parent);
        }
        match serde_json::to_string_pretty(&self.state) {
            Ok(json) => {
                if let Err(e) = std::fs::write(&self.path, json) {
                    eprintln!("cortex: failed to persist memory: {e}");
                }
            }
            Err(e) => eprintln!("cortex: failed to serialize memory: {e}"),
        }
    }
}

/// Default location of the cortex memory file alongside the spore registry.
pub(crate) fn default_path(spores_dir: &Path) -> PathBuf {
    spores_dir.join("cortex-memory.json")
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_path(name: &str) -> PathBuf {
        std::env::temp_dir().join(format!(
            "daimon-cortex-test-{name}-{}.json",
            std::process::id()
        ))
    }

    #[test]
    fn absent_file_yields_uniform_priors() {
        let mem = CortexMemory::load(temp_path("absent"));
        assert!((mem.snapshot().prior("code").p_a() - 0.5).abs() < 1e-9);
    }

    #[test]
    fn observations_persist_once_and_reload() {
        let path = temp_path("persist");
        let _ = std::fs::remove_file(&path);
        {
            let mut mem = CortexMemory::load(&path);
            mem.observe_route("code", true);
            mem.observe_route("code", true);
            mem.observe_pick(0, 0);
            mem.observe_pick(1, 0); // one mistake
            mem.persist(); // a single write after the batch, not one per observe
        }
        let mem = CortexMemory::load(&path);
        let state = mem.snapshot();
        // 2 successes for branch 0 + 1 prior pseudo-count, over 3 + 1 total.
        assert!(state.prior("code").p_a() > 0.5);
        assert!(state.accuracy() < 1.0); // the mistake is remembered
        let _ = std::fs::remove_file(&path);
    }

    #[test]
    fn observations_without_persist_are_not_written() {
        let path = temp_path("no-persist");
        let _ = std::fs::remove_file(&path);
        {
            let mut mem = CortexMemory::load(&path);
            mem.observe_route("code", true);
            // no persist() -> nothing should hit disk
        }
        assert!(!path.exists());
    }

    #[test]
    fn corrupt_file_falls_back_to_default() {
        let path = temp_path("corrupt");
        std::fs::write(&path, "{not valid json").unwrap();
        let mem = CortexMemory::load(&path);
        assert!((mem.snapshot().prior("anything").p_a() - 0.5).abs() < 1e-9);
        let _ = std::fs::remove_file(&path);
    }
}
