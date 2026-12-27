use axum::{Json, http::StatusCode, response::IntoResponse};
use daimon_cortex::Belief;
use serde::{Deserialize, Serialize};

use crate::state::get_config_path;

#[derive(Deserialize, Serialize, Clone)]
pub(crate) struct EscalationPolicy {
    mode: String,
    error_threshold: u32,
    confidence_threshold: f32,
    escalate_on_low_confidence: bool,
    /// Shannon entropy ceiling (bits) above which the cortex escalates.
    /// Default `0.7` — roughly a 74/26 split, "I think I know but I'm not sure".
    #[serde(default = "default_entropy_threshold")]
    entropy_threshold: f32,
}

#[derive(Deserialize)]
pub(crate) struct PolicyUpdate {
    mode: Option<String>,
    error_threshold: Option<u32>,
    confidence_threshold: Option<f32>,
    escalate_on_low_confidence: Option<bool>,
    entropy_threshold: Option<f32>,
}

fn default_entropy_threshold() -> f32 {
    0.7
}

/// Whether a routing outcome's uncertainty crosses the policy into escalating to
/// a larger model, with the entropy that drove the call.
#[derive(Serialize, Debug, PartialEq)]
pub(crate) struct EscalationHint {
    /// `true` when the cortex is unsure enough that the policy says escalate.
    pub recommended: bool,
    /// Why: `deferred`, `low_confidence`, `high_entropy`, `confident`,
    /// `no_match`, or `disabled`.
    pub reason: &'static str,
    /// Shannon entropy (bits) of the path treated as a Bernoulli(confidence):
    /// `0.0` = certain, `1.0` = a coin-flip. The cortex's own "I don't know".
    pub entropy_bits: f64,
    /// The confidence floor below which the policy escalates (mirrors entropy).
    pub confidence_threshold: f64,
    /// Maximum per-node entropy on the path — the worst-case ignorance.
    pub max_entropy_bits: f64,
    /// The entropy ceiling above which escalation fires.
    pub entropy_ceiling: f64,
}

/// Decide escalation from an explicit policy — pure, so it is unit-testable
/// without touching the config file.
///
/// `confidence` is the routed path's confidence (its MAP probability of being
/// right); `deferred` is `true` when the cortex declined to commit at a tie.
/// `max_entropy` is the highest per-node entropy on the path.
///
/// Entropy and confidence are two views of the same threshold
/// (`H(confidence)` is monotonic in `confidence` over `[0.5, 1]`), so the
/// policy keeps its `confidence_threshold` knob *and* an `entropy_threshold`
/// knob — the first catches low MAP peaks, the second catches flat posteriors.
pub(crate) fn decide_escalation(
    policy: &EscalationPolicy,
    confidence: f64,
    deferred: bool,
    no_match: bool,
    max_entropy: f64,
) -> EscalationHint {
    let threshold = policy.confidence_threshold as f64;
    let entropy_ceiling = policy.entropy_threshold as f64;
    let entropy_bits = Belief::new(confidence).entropy();
    let (recommended, reason) = if no_match {
        // A bigger model adds no trie branch; routing, not capacity, is the gap.
        (false, "no_match")
    } else if !policy.escalate_on_low_confidence {
        (false, "disabled")
    } else if deferred {
        (true, "deferred")
    } else if max_entropy > entropy_ceiling {
        (true, "high_entropy")
    } else if confidence < threshold {
        (true, "low_confidence")
    } else {
        (false, "confident")
    };
    EscalationHint {
        recommended,
        reason,
        entropy_bits,
        confidence_threshold: threshold,
        max_entropy_bits: max_entropy,
        entropy_ceiling,
    }
}

/// Decide escalation against the saved policy (defaults when none is on disk).
pub(crate) fn escalation_hint(
    confidence: f64,
    deferred: bool,
    no_match: bool,
    max_entropy: f64,
) -> EscalationHint {
    let policy = load_config()
        .map(|c| c.policy)
        .unwrap_or_else(default_policy);
    decide_escalation(&policy, confidence, deferred, no_match, max_entropy)
}

/// Read the entropy threshold from the saved policy (or the default) so the
/// handler can feed it to `BayesConfig` without importing the whole policy.
pub(crate) fn entropy_threshold_from_policy() -> f64 {
    let policy = load_config()
        .map(|c| c.policy)
        .unwrap_or_else(default_policy);
    policy.entropy_threshold as f64
}

#[derive(Deserialize, Serialize, Clone)]
struct HostConfig {
    policy: EscalationPolicy,
    selected_model: Option<String>,
}

fn default_policy() -> EscalationPolicy {
    EscalationPolicy {
        mode: "local_only".to_string(),
        error_threshold: 3,
        confidence_threshold: 0.3,
        escalate_on_low_confidence: true,
        entropy_threshold: default_entropy_threshold(),
    }
}

/// El modo "hybrid" se retiró el 26/9/2026 (el Equipo, Arquitecto y Peón,
/// cubre lo mismo): un host.json viejo o un cliente viejo que lo traiga se lee
/// como `local_only`, igual que en el host de Python (`policy.parse_mode`).
fn normalize_mode(mode: String) -> String {
    if mode == "hybrid" {
        "local_only".to_string()
    } else {
        mode
    }
}

fn apply_update(current: EscalationPolicy, update: PolicyUpdate) -> EscalationPolicy {
    EscalationPolicy {
        mode: normalize_mode(update.mode.unwrap_or(current.mode)),
        error_threshold: update.error_threshold.unwrap_or(current.error_threshold),
        confidence_threshold: update
            .confidence_threshold
            .unwrap_or(current.confidence_threshold),
        escalate_on_low_confidence: update
            .escalate_on_low_confidence
            .unwrap_or(current.escalate_on_low_confidence),
        entropy_threshold: update
            .entropy_threshold
            .unwrap_or(current.entropy_threshold),
    }
}

fn load_config() -> Option<HostConfig> {
    let path = get_config_path();
    std::fs::read_to_string(&path)
        .ok()
        .and_then(|data| serde_json::from_str::<HostConfig>(&data).ok())
        .map(|mut config| {
            config.policy.mode = normalize_mode(config.policy.mode);
            config
        })
}

// GET /v1/policy
pub(crate) async fn get_policy_handler() -> impl IntoResponse {
    let config = load_config().unwrap_or_else(|| HostConfig {
        policy: default_policy(),
        selected_model: None,
    });
    Json(config.policy)
}

// PUT /v1/policy
pub(crate) async fn put_policy_handler(
    Json(update): Json<PolicyUpdate>,
) -> Result<Json<EscalationPolicy>, (StatusCode, String)> {
    let mut config = load_config().unwrap_or_else(|| HostConfig {
        policy: default_policy(),
        selected_model: None,
    });

    config.policy = apply_update(config.policy, update);
    let path = get_config_path();
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent)
            .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
    }
    let data = serde_json::to_string_pretty(&config)
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
    // Escritura atómica: si falla a mitad, `host.json` no queda truncado.
    let tmp = path.with_extension("json.tmp");
    std::fs::write(&tmp, data).map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
    std::fs::rename(&tmp, &path).map_err(|e| {
        let _ = std::fs::remove_file(&tmp);
        (StatusCode::INTERNAL_SERVER_ERROR, e.to_string())
    })?;

    Ok(Json(config.policy))
}

#[cfg(test)]
mod tests {
    use super::{
        PolicyUpdate, apply_update, decide_escalation, default_entropy_threshold, default_policy,
        normalize_mode,
    };

    #[test]
    fn deferred_always_escalates() {
        let hint = decide_escalation(&default_policy(), 0.55, true, false, 0.99);
        assert!(hint.recommended);
        assert_eq!(hint.reason, "deferred");
        // A near coin-flip carries close to a full bit of uncertainty.
        assert!(hint.entropy_bits > 0.9);
    }

    #[test]
    fn confident_resolve_does_not_escalate() {
        // 0.95 is well above the 0.3 default floor; low entropy.
        let hint = decide_escalation(&default_policy(), 0.95, false, false, 0.1);
        assert!(!hint.recommended);
        assert_eq!(hint.reason, "confident");
        assert!(hint.entropy_bits < 0.3);
    }

    #[test]
    fn low_confidence_below_threshold_escalates() {
        let policy = super::EscalationPolicy {
            mode: "local_only".to_string(),
            error_threshold: 3,
            confidence_threshold: 0.8,
            escalate_on_low_confidence: true,
            entropy_threshold: default_entropy_threshold(),
        };
        let hint = decide_escalation(&policy, 0.7, false, false, 0.3);
        assert!(hint.recommended);
        assert_eq!(hint.reason, "low_confidence");
    }

    #[test]
    fn disabled_policy_never_escalates_even_when_unsure() {
        let policy = super::EscalationPolicy {
            mode: "local_only".to_string(),
            error_threshold: 3,
            confidence_threshold: 0.3,
            escalate_on_low_confidence: false,
            entropy_threshold: default_entropy_threshold(),
        };
        let hint = decide_escalation(&policy, 0.55, true, false, 0.99);
        assert!(!hint.recommended);
        assert_eq!(hint.reason, "disabled");
    }

    #[test]
    fn no_match_does_not_escalate_a_bigger_model_wont_help() {
        let hint = decide_escalation(&default_policy(), 0.0, true, true, 0.0);
        assert!(!hint.recommended);
        assert_eq!(hint.reason, "no_match");
    }

    #[test]
    fn high_entropy_escalates_even_when_confidence_is_above_floor() {
        // Confidence 0.6 > 0.3 floor, but max_entropy 0.9 > 0.7 ceiling.
        let hint = decide_escalation(&default_policy(), 0.6, false, false, 0.9);
        assert!(hint.recommended);
        assert_eq!(hint.reason, "high_entropy");
        assert!((hint.max_entropy_bits - 0.9).abs() < 1e-9);
    }

    #[test]
    fn low_entropy_does_not_trigger_entropy_escalation() {
        // Confidence 0.8 > 0.3, max_entropy 0.3 < 0.7 ceiling.
        let hint = decide_escalation(&default_policy(), 0.8, false, false, 0.3);
        assert!(!hint.recommended);
        assert_eq!(hint.reason, "confident");
    }

    #[test]
    fn disabled_policy_ignores_entropy() {
        let policy = super::EscalationPolicy {
            mode: "local_only".to_string(),
            error_threshold: 3,
            confidence_threshold: 0.3,
            escalate_on_low_confidence: false,
            entropy_threshold: 0.5,
        };
        // max_entropy 0.9 would trigger, but the kill switch is off.
        let hint = decide_escalation(&policy, 0.8, false, false, 0.9);
        assert!(!hint.recommended);
        assert_eq!(hint.reason, "disabled");
    }

    #[test]
    fn partial_policy_update_preserves_unsent_fields() {
        let current = default_policy();
        let updated = apply_update(
            current.clone(),
            PolicyUpdate {
                mode: Some("ask".to_string()),
                error_threshold: None,
                confidence_threshold: None,
                escalate_on_low_confidence: None,
                entropy_threshold: None,
            },
        );

        assert_eq!(updated.mode, "ask");
        assert_eq!(updated.error_threshold, current.error_threshold);
        assert_eq!(updated.confidence_threshold, current.confidence_threshold);
        assert_eq!(
            updated.escalate_on_low_confidence,
            current.escalate_on_low_confidence
        );
        assert_eq!(updated.entropy_threshold, current.entropy_threshold);
    }

    #[test]
    fn the_retired_hybrid_mode_reads_as_local_only() {
        assert_eq!(normalize_mode("hybrid".to_string()), "local_only");
        assert_eq!(normalize_mode("ask".to_string()), "ask");
        let updated = apply_update(
            default_policy(),
            PolicyUpdate {
                mode: Some("hybrid".to_string()),
                error_threshold: None,
                confidence_threshold: None,
                escalate_on_low_confidence: None,
                entropy_threshold: None,
            },
        );
        assert_eq!(updated.mode, "local_only");
    }
}
