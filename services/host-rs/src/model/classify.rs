//! El modelo como desempatador binario del trie de ruteo.
//!
//! Dos vías: un pick duro ([`pick_branch`]) y el margen graduado de los logprobs
//! ([`pick_branch_logprobs`]), que es el que el córtex bayesiano prefiere porque
//! le da una verosimilitud en vez de un sí/no.

use serde_json::json;
use tokio::runtime::Handle;

use super::{chat_completion, message_content};

/// System prompt that pins the model to a single-word binary classification.
const CLASSIFY_SYSTEM: &str =
    "Sos un clasificador. Respondé únicamente con una de las dos palabras dadas, sin explicación.";

/// The classifier prompt: the request plus the two labelled options (each with
/// example keywords). Shared by the hard-pick and logprob paths.
fn classify_prompt(input: &str, options: &[String; 2], keywords: &[&[String]; 2]) -> String {
    format!(
        "Pedido del usuario: \"{input}\"\n\
         Categorías posibles:\n\
         - {}\n- {}\n\
         Respondé SOLO con la palabra exacta de la categoría que mejor corresponde \
         ({} o {}).",
        describe(&options[0], keywords[0]),
        describe(&options[1], keywords[1]),
        options[0],
        options[1],
    )
}

/// Render an option as `label (ej: kw1, kw2, ...)` so the model sees the
/// discriminating signal, not just a terse label.
fn describe(label: &str, keywords: &[String]) -> String {
    if keywords.is_empty() {
        label.to_string()
    } else {
        format!("{label} (ej: {})", keywords.join(", "))
    }
}

/// Ask the local model to break a binary routing tie.
///
/// Returns the chosen option index (`0` or `1`), or `None` on any failure — in
/// which case the caller falls back to `NeedsModel`, so a missing/broken model
/// never breaks routing. The async HTTP call is driven on the current runtime
/// from a blocking context via `handle`.
pub(crate) fn pick_branch(
    handle: &Handle,
    client: &reqwest::Client,
    llm_url: &str,
    llm_model: &str,
    input: &str,
    options: &[String; 2],
    keywords: &[&[String]; 2],
) -> Option<usize> {
    let body = json!({
        "model": llm_model,
        "messages": [
            {"role": "system", "content": CLASSIFY_SYSTEM},
            {"role": "user", "content": classify_prompt(input, options, keywords)}
        ],
        "temperature": 0,
        "max_tokens": 8,
    });
    let value = chat_completion(handle, client, llm_url, body)?;
    parse_label(message_content(&value)?, options)
}

/// Break a tie with token logprobs instead of a hard pick.
///
/// Asks for the first token's `top_logprobs` and reads how much mass each label
/// received, so the cortex gets a graded likelihood (the model's own margin)
/// rather than a yes/no answer inverted through a confusion matrix. Returns
/// `None` if the model exposes no usable logprobs or neither label appears —
/// the caller then falls back to [`pick_branch`]. Returns
/// `[logprob(option 0), logprob(option 1)]` for the first generated token.
pub(crate) fn pick_branch_logprobs(
    handle: &Handle,
    client: &reqwest::Client,
    llm_url: &str,
    llm_model: &str,
    input: &str,
    options: &[String; 2],
    keywords: &[&[String]; 2],
) -> Option<[f64; 2]> {
    let body = json!({
        "model": llm_model,
        "messages": [
            {"role": "system", "content": CLASSIFY_SYSTEM},
            {"role": "user", "content": classify_prompt(input, options, keywords)}
        ],
        "temperature": 0,
        "max_tokens": 1,
        "logprobs": true,
        "top_logprobs": 20,
    });
    let value = chat_completion(handle, client, llm_url, body)?;
    let top = value["choices"][0]["logprobs"]["content"][0]["top_logprobs"].as_array()?;
    label_logprobs(top, options)
}

/// Reduce a token's `top_logprobs` to `[logprob(option 0), logprob(option 1)]`.
///
/// A token matches a label when either is a prefix of the other, so a `react`
/// token scores the `react-component` label. A label absent from the list is
/// floored at the least-likely shown token (it had *some* mass, just below the
/// cutoff) rather than treated as impossible. `None` if neither label appears.
fn label_logprobs(top: &[serde_json::Value], options: &[String; 2]) -> Option<[f64; 2]> {
    let mut best = [f64::NEG_INFINITY; 2];
    let mut min_shown = f64::INFINITY;
    for entry in top {
        let logprob = entry["logprob"].as_f64()?;
        min_shown = min_shown.min(logprob);
        let token = entry["token"].as_str().unwrap_or("").trim().to_lowercase();
        if token.is_empty() {
            continue;
        }
        for (i, option) in options.iter().enumerate() {
            let label = option.to_lowercase();
            if label.starts_with(&token) || token.starts_with(&label) {
                best[i] = best[i].max(logprob);
            }
        }
    }
    match (best[0].is_finite(), best[1].is_finite()) {
        (false, false) => None,
        (true, false) => Some([best[0], min_shown]),
        (false, true) => Some([min_shown, best[1]]),
        (true, true) => Some(best),
    }
}

/// Map the model's reply to a branch index by which option label appears first
/// (case-insensitive). Answering with the label, not a number, sidesteps the
/// position bias small models show when picking "option 1 vs 2".
fn parse_label(text: &str, options: &[String; 2]) -> Option<usize> {
    let lower = text.to_lowercase();
    let p0 = lower.find(&options[0].to_lowercase());
    let p1 = lower.find(&options[1].to_lowercase());
    match (p0, p1) {
        (Some(a), Some(b)) => Some(if a <= b { 0 } else { 1 }),
        (Some(_), None) => Some(0),
        (None, Some(_)) => Some(1),
        (None, None) => None,
    }
}

#[cfg(test)]
mod tests {
    use super::{classify_prompt, label_logprobs, parse_label};
    use serde_json::json;

    fn opts() -> [String; 2] {
        ["rust".to_string(), "git".to_string()]
    }

    #[test]
    fn label_logprobs_reads_each_labels_mass() {
        let top = json!([
            {"token": "rust", "logprob": -1.1},
            {"token": "Git", "logprob": -1.5},
            {"token": "R", "logprob": -2.0}
        ]);
        let lp = label_logprobs(top.as_array().unwrap(), &opts()).unwrap();
        assert!((lp[0] - -1.1).abs() < 1e-9);
        assert!((lp[1] - -1.5).abs() < 1e-9);
    }

    #[test]
    fn label_logprobs_floors_an_absent_label() {
        // `git` never appears: it must be floored at the least-likely shown
        // token, not treated as impossible.
        let top = json!([
            {"token": "rust", "logprob": -0.2},
            {"token": "foo", "logprob": -3.0}
        ]);
        let lp = label_logprobs(top.as_array().unwrap(), &opts()).unwrap();
        assert!((lp[0] - -0.2).abs() < 1e-9);
        assert!((lp[1] - -3.0).abs() < 1e-9);
    }

    #[test]
    fn label_logprobs_is_none_when_neither_label_present() {
        let top = json!([
            {"token": "foo", "logprob": -0.2},
            {"token": "bar", "logprob": -1.0}
        ]);
        assert!(label_logprobs(top.as_array().unwrap(), &opts()).is_none());
    }

    #[test]
    fn parses_the_first_matching_label() {
        assert_eq!(parse_label("rust", &opts()), Some(0));
        assert_eq!(parse_label("git", &opts()), Some(1));
        assert_eq!(parse_label("Creo que git", &opts()), Some(1));
        assert_eq!(
            parse_label("la categoría es rust, no git", &opts()),
            Some(0)
        );
        assert_eq!(parse_label("ninguna", &opts()), None);
    }

    #[test]
    fn prompt_shows_both_labels_and_their_keywords() {
        // El prompt es el contrato con el modelo: si se cae una keyword o una
        // etiqueta, el clasificador pierde la señal que lo desempata.
        let kw0 = vec!["cargo".to_string(), "clippy".to_string()];
        let kw1 = vec!["commit".to_string()];
        let prompt = classify_prompt("corré clippy", &opts(), &[&kw0, &kw1]);
        assert!(prompt.contains("rust (ej: cargo, clippy)"));
        assert!(prompt.contains("git (ej: commit)"));
        assert!(prompt.contains("corré clippy"));
    }
}
