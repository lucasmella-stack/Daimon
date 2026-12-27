//! El lazo "modelo como físico": identificar las variables que llenan la
//! ecuación (el spore) y recién ahí construir el artefacto.
//!
//! La compuerta de completitud ([`missing_required_variables`]) es lo que separa
//! esto de "generar y rezar": con una variable obligatoria sin llenar, el modelo
//! produce algo confiadamente equivocado, así que el caller difiere.

use daimon_spore_core::Variable;
use serde_json::json;
use tokio::runtime::Handle;

use super::{chat_completion, message_content};

/// Extract a spore's declared `variables` from the user input as a JSON object.
///
/// The model is asked for JSON only; absent fields come back as `null`. Returns
/// `None` on any failure so the caller can degrade gracefully. The "physicist"
/// step: identify the variables that fill the spore's template.
pub(crate) fn extract_variables(
    handle: &Handle,
    client: &reqwest::Client,
    llm_url: &str,
    llm_model: &str,
    input: &str,
    variables: &[Variable],
) -> Option<serde_json::Value> {
    if variables.is_empty() {
        return Some(json!({}));
    }
    let fields = variables
        .iter()
        .map(|v| match &v.description {
            Some(d) => format!("- {}: {d}", v.name),
            None => format!("- {}", v.name),
        })
        .collect::<Vec<_>>()
        .join("\n");
    let prompt = format!(
        "Extraé del pedido los valores de estos campos y respondé SOLO con un objeto JSON \
         válido (sin markdown, sin explicación). Si un campo no aparece en el pedido, usá null.\n\n\
         Pedido: \"{input}\"\n\nCampos:\n{fields}"
    );
    let body = json!({
        "model": llm_model,
        "messages": [
            {"role": "system", "content": "Sos un extractor de variables. Respondé únicamente un objeto JSON válido."},
            {"role": "user", "content": prompt}
        ],
        "temperature": 0,
        "max_tokens": 256,
    });
    let value = chat_completion(handle, client, llm_url, body)?;
    parse_json_object(message_content(&value)?)
}

/// The required variables a spore declares that are still unfilled after
/// extraction — absent, `null`, or a blank string.
///
/// The readiness gate before generation: in the "model as physicist" loop the
/// model must have identified every required variable before we ask it to build
/// the artefact. Generating with a required variable unfilled yields a
/// confidently wrong component, so the caller defers instead. (This is a
/// completeness check; a per-variable confidence from extraction logprobs would
/// be the richer signal — not yet wired.)
pub(crate) fn missing_required_variables(
    specs: &[Variable],
    extracted: &serde_json::Value,
) -> Vec<String> {
    specs
        .iter()
        .filter(|v| v.required)
        .filter(|v| is_unfilled(extracted.get(v.name.as_str())))
        .map(|v| v.name.clone())
        .collect()
}

/// A field counts as unfilled when it is absent, JSON `null`, or a string that
/// is empty once trimmed (the model emitted the key but found no value).
fn is_unfilled(value: Option<&serde_json::Value>) -> bool {
    match value {
        None | Some(serde_json::Value::Null) => true,
        Some(serde_json::Value::String(s)) => s.trim().is_empty(),
        Some(_) => false,
    }
}

/// Generate a React/TypeScript component from the extracted variables.
///
/// The final "physicist" step: with the equation (spore) and its variables
/// filled, produce the artefact. Returns the code (fences stripped) or `None`.
pub(crate) fn generate_component(
    handle: &Handle,
    client: &reqwest::Client,
    llm_url: &str,
    llm_model: &str,
    input: &str,
    variables: &serde_json::Value,
) -> Option<String> {
    let prompt = format!(
        "Generá un único componente React funcional en TypeScript para este pedido.\n\
         Pedido: \"{input}\"\n\
         Variables extraídas (JSON): {variables}\n\
         Requisitos: usá las variables; un solo componente exportado; sin imports \
         a librerías externas; devolvé SOLO el código, sin explicación ni markdown.",
    );
    let body = json!({
        "model": llm_model,
        "messages": [
            {"role": "system", "content": "Sos un generador de componentes React en TypeScript. Devolvés únicamente código válido, sin explicaciones."},
            {"role": "user", "content": prompt}
        ],
        "temperature": 0.2,
        "max_tokens": 600,
    });
    let value = chat_completion(handle, client, llm_url, body)?;
    Some(strip_code_fences(message_content(&value)?))
}

/// Strip a leading ```lang fence and trailing ``` if the model wrapped the code.
fn strip_code_fences(text: &str) -> String {
    let trimmed = text.trim();
    let Some(open) = trimmed.find("```") else {
        return trimmed.to_string();
    };
    // Drop the opening fence line (``` plus optional language tag).
    let after_open = &trimmed[open + 3..];
    let body = match after_open.find('\n') {
        Some(nl) => &after_open[nl + 1..],
        None => after_open,
    };
    match body.rfind("```") {
        Some(close) => body[..close].trim().to_string(),
        None => body.trim().to_string(),
    }
}

/// Pull the first `{...}` JSON object out of a model reply (tolerates code
/// fences or surrounding prose).
fn parse_json_object(text: &str) -> Option<serde_json::Value> {
    let start = text.find('{')?;
    let end = text.rfind('}')?;
    if end < start {
        return None;
    }
    serde_json::from_str(&text[start..=end]).ok()
}

#[cfg(test)]
mod tests {
    use super::{missing_required_variables, parse_json_object, strip_code_fences};
    use daimon_spore_core::Variable;
    use serde_json::json;

    fn var(name: &str, required: bool) -> Variable {
        Variable {
            name: name.to_string(),
            required,
            description: None,
        }
    }

    #[test]
    fn extracts_json_from_a_fenced_reply() {
        let reply = "Claro:\n```json\n{\"component_type\": \"button\", \"color\": \"yellow\"}\n```";
        let obj = parse_json_object(reply).expect("json object");
        assert_eq!(obj["component_type"], "button");
        assert_eq!(obj["color"], "yellow");
    }

    #[test]
    fn no_json_object_returns_none() {
        assert!(parse_json_object("no hay objeto acá").is_none());
    }

    #[test]
    fn strips_fences_and_passes_plain_code() {
        let fenced = "```tsx\nexport const A = () => <div/>;\n```";
        assert_eq!(strip_code_fences(fenced), "export const A = () => <div/>;");
        let plain = "export const B = () => <span/>;";
        assert_eq!(strip_code_fences(plain), plain);
    }

    #[test]
    fn readiness_gate_passes_when_required_vars_are_filled() {
        let specs = [var("component_type", true), var("label", false)];
        let extracted = json!({"component_type": "button", "label": null});
        // Required one present; the missing optional `label` must not block.
        assert!(missing_required_variables(&specs, &extracted).is_empty());
    }

    #[test]
    fn readiness_gate_flags_required_var_absent_null_or_blank() {
        let specs = [
            var("absent", true),
            var("null_val", true),
            var("blank", true),
            var("ok", true),
        ];
        let extracted = json!({"null_val": null, "blank": "   ", "ok": "x"});
        let missing = missing_required_variables(&specs, &extracted);
        assert_eq!(missing, vec!["absent", "null_val", "blank"]);
    }
}
