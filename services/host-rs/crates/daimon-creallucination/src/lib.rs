//! cre-allucination — the Bayesian orchestrator that decides *which knowledge
//! spore (if any) to inject* for a request.
//!
//! The "voice of conscience" over the spore bank: it does not run the model and
//! does not hold the heavy KV-caches (those live in the Python `SporeBackend`).
//! It only routes — given a request and a roster of spores, it forms a posterior
//! over them and either commits to one or abstains ("I don't know" → inject
//! nothing).
//!
//! It is the binary router's multi-class sibling: where the trie router weighs an
//! A/B [`daimon_cortex::Belief`], this weighs an N-way [`Categorical`] over
//! knowledge domains. Pure `f64` + string matching, no I/O — fully reproducible.

use std::collections::HashMap;

use daimon_cortex::{Categorical, categorical_posterior};
use serde::{Deserialize, Serialize};

/// A knowledge spore as the orchestrator sees it.
///
/// The heavy artifact (the compressed KV-cache) stays in Python; here we keep
/// only what routing needs: the domain label and the terms that discriminate it.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct SporeCard {
    /// Artifact id the backend loads (e.g. the `.spore` file stem).
    pub name: String,
    /// Human-readable domain (the spore's `domain_label`, e.g. `uv`, `polars`).
    pub domain: String,
    /// Discriminating terms (corpus keywords) used to score relevance.
    pub keywords: Vec<String>,
}

/// A consolidated roster of knowledge spores for one base model.
///
/// Deserialized from the `spores_manifest.json` the host loads: it pairs each
/// spore's routing card with the model it was compiled for, so the orchestrator
/// never routes to a spore the running model can't accept.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct SporeManifest {
    /// Base model the spores target (must match the host's loaded model).
    pub model: String,
    /// The spores available for this model.
    pub spores: Vec<SporeCard>,
}

impl SporeManifest {
    /// Build an orchestrator over this manifest's spores.
    pub fn into_orchestrator(self, config: Config) -> CreAllucination {
        CreAllucination::new(self.spores, config)
    }
}

/// Why the orchestrator abstained from injecting a spore.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum AbstainReason {
    /// No spores are registered at all.
    NoSpores,
    /// The posterior is too flat — no domain stands out (the real "I don't know").
    HighEntropy,
    /// A domain leads, but not confidently enough to commit.
    LowConfidence,
}

/// The orchestrator's decision for a request.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "action", rename_all = "snake_case")]
pub enum SporeChoice {
    /// Inject this spore: its domain won with calibrated confidence.
    Inject {
        spore: String,
        domain: String,
        /// Posterior probability of the chosen spore (its MAP mass).
        confidence: f64,
        /// Normalized entropy `[0,1]` of the posterior — how unsure overall.
        entropy: f64,
    },
    /// Inject nothing — answer from the base model (or ask).
    Abstain {
        reason: AbstainReason,
        /// Normalized entropy at the moment of abstaining.
        entropy: f64,
    },
}

/// Tunables for the orchestrator.
#[derive(Debug, Clone, Copy)]
pub struct Config {
    /// Confidence floor the leading spore must clear to be injected.
    pub tau: f64,
    /// Normalized-entropy ceiling above which the cortex abstains, even if the
    /// MAP clears `tau` (a flat posterior means no domain really fits).
    pub entropy_ceiling: f64,
}

impl Default for Config {
    fn default() -> Self {
        // Commit to a clearly-leading domain; abstain when the field is muddy.
        // `tau` is deliberately low (entropy is the primary "no fit" gate): with a
        // big roster a clear winner's absolute posterior shrinks, but its entropy
        // stays low, so entropy carries the decision and tau only blocks ties.
        Self {
            tau: 0.35,
            entropy_ceiling: 0.85,
        }
    }
}

/// The Bayesian spore orchestrator.
#[derive(Debug, Clone)]
pub struct CreAllucination {
    spores: Vec<SporeCard>,
    /// Learned base rate per spore (Dirichlet-style pseudo-counts, ≥ 1).
    counts: Vec<f64>,
    config: Config,
}

impl CreAllucination {
    /// Build an orchestrator over `spores`, starting from a uniform prior.
    pub fn new(spores: Vec<SporeCard>, config: Config) -> Self {
        let n = spores.len();
        Self {
            spores,
            counts: vec![1.0; n],
            config,
        }
    }

    /// The spores it routes over.
    pub fn spores(&self) -> &[SporeCard] {
        &self.spores
    }

    /// Decide which spore (if any) to inject for `request`.
    ///
    /// Likelihood is `(1 + keyword_hits)²` per spore, so when nothing matches
    /// every likelihood is `1` (uniform) → maximal entropy → abstain. The square
    /// makes a clear winner dominate even against a large roster, so routing stays
    /// confident as more spores are added. The "I don't know" falls out of the
    /// math rather than a special case.
    pub fn decide(&self, request: &str) -> SporeChoice {
        if self.spores.is_empty() {
            return SporeChoice::Abstain {
                reason: AbstainReason::NoSpores,
                entropy: 0.0,
            };
        }

        let posterior = categorical_posterior(&self.priors(), &self.likelihoods(request));
        let entropy = posterior.normalized_entropy();
        // `spores` is non-empty, so `map` always yields Some.
        let (idx, confidence) = posterior.map().expect("non-empty posterior");

        if entropy > self.config.entropy_ceiling {
            return SporeChoice::Abstain {
                reason: AbstainReason::HighEntropy,
                entropy,
            };
        }
        if confidence < self.config.tau {
            return SporeChoice::Abstain {
                reason: AbstainReason::LowConfidence,
                entropy,
            };
        }
        SporeChoice::Inject {
            spore: self.spores[idx].name.clone(),
            domain: self.spores[idx].domain.clone(),
            confidence,
            entropy,
        }
    }

    /// Feed back a confirmed routing: nudge the chosen spore's base rate so the
    /// cortex improves with use, no retraining. Out-of-range indices are ignored.
    pub fn observe(&mut self, spore_index: usize, was_correct: bool) {
        if let Some(count) = self.counts.get_mut(spore_index) {
            *count += if was_correct { 1.0 } else { 0.0 };
        }
    }

    /// Snapshot of the learned pseudo-counts, keyed by spore name — the durable
    /// form of the priors. Keyed by name (not index) so a saved snapshot survives
    /// roster reorders and additions across restarts.
    pub fn counts_by_name(&self) -> HashMap<String, f64> {
        self.spores
            .iter()
            .zip(&self.counts)
            .map(|(s, c)| (s.name.clone(), *c))
            .collect()
    }

    /// Restore learned pseudo-counts from a saved snapshot. Names not in the
    /// roster are ignored; spores absent from the snapshot keep their uniform
    /// count; non-finite or sub-uniform values are rejected (a corrupt file must
    /// never zero out a prior).
    pub fn restore_counts(&mut self, saved: &HashMap<String, f64>) {
        for (i, spore) in self.spores.iter().enumerate() {
            if let Some(&c) = saved.get(&spore.name)
                && c.is_finite()
                && c >= 1.0
            {
                self.counts[i] = c;
            }
        }
    }

    /// Normalized base rates from the learned pseudo-counts.
    fn priors(&self) -> Vec<f64> {
        let total: f64 = self.counts.iter().sum();
        if total <= 0.0 {
            return vec![1.0 / self.spores.len() as f64; self.spores.len()];
        }
        self.counts.iter().map(|c| c / total).collect()
    }

    /// Per-spore likelihood `(1 + keyword_hits)²` for `request` (lowercased once).
    fn likelihoods(&self, request: &str) -> Vec<f64> {
        let hay = request.to_lowercase();
        self.spores
            .iter()
            .map(|s| (1.0 + f64::from(match_score(&hay, s))).powi(2))
            .collect()
    }

    /// The current calibrated posterior over spores for `request` (for surfacing
    /// the full distribution alongside the choice).
    pub fn posterior(&self, request: &str) -> Categorical {
        if self.spores.is_empty() {
            return Categorical::new(vec![]);
        }
        categorical_posterior(&self.priors(), &self.likelihoods(request))
    }
}

/// Count how many of a spore's terms (keywords + domain) appear in `hay` as whole
/// words. `hay` must already be lowercased.
///
/// Whole-word matching keeps a short domain like `uv` from firing inside
/// `lluvia` — the same boundary rule the trie router uses.
fn match_score(hay: &str, spore: &SporeCard) -> u32 {
    let mut score = 0;
    for term in spore.keywords.iter().chain(std::iter::once(&spore.domain)) {
        let needle = term.trim().to_lowercase();
        if !needle.is_empty() && contains_word(hay, &needle) {
            score += 1;
        }
    }
    score
}

/// Whether `needle` occurs in `hay` bounded by word edges (or ends).
///
/// Las fronteras se prueban sobre chars (`is_alphanumeric`), no sobre bytes
/// ASCII: un acento (`Práctica`) o cualquier no-ASCII no es un borde de
/// palabra. Y para seguir buscando se avanza al fin de la ocurrencia, que es
/// char boundary; con `start + 1` un needle multibyte puede caer en medio de
/// un char y el slicing hace panic (mismo criterio que daimon-router).
fn contains_word(hay: &str, needle: &str) -> bool {
    if needle.is_empty() {
        return false;
    }
    let mut from = 0;
    while let Some(pos) = hay[from..].find(needle) {
        let start = from + pos;
        let end = start + needle.len();
        let left_ok = hay[..start]
            .chars()
            .next_back()
            .is_none_or(|c| !c.is_alphanumeric());
        let right_ok = hay[end..]
            .chars()
            .next()
            .is_none_or(|c| !c.is_alphanumeric());
        if left_ok && right_ok {
            return true;
        }
        from = end; // pasado el char boundary; `hay[end..]` es slicing válido
    }
    false
}

// Idem bayes.rs: los tests salen a un archivo hermano para mantener este bajo
// las 300 lineas, sin dejar de ser el modulo hijo `tests`.
#[cfg(test)]
#[path = "lib_tests.rs"]
mod tests;
