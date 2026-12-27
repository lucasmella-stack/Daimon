//! Encontrar la cuenta en un mensaje en castellano y escribir su respuesta.
//!
//! Es la segunda mitad de `daimon_host/tools/calculator.py` pasada a Rust (29/11/2026): del
//! mensaje a la expresión ([`to_expression`]), la cuenta que pide ya resuelta
//! ([`find_calculation`]) y la respuesta escrita sin pasar por el modelo ([`answer_text`]).
//!
//! Las expresiones regulares son las del original, una por una. Usan miradas hacia atrás y hacia
//! adelante («un punto de miles no va seguido de otro dígito»), que `regex` no tiene: por eso van
//! con `fancy-regex`, que retrocede igual que el motor de Python. Un test del host compara las dos
//! implementaciones sobre los mismos mensajes mientras convivan.

use std::sync::LazyLock;

use fancy_regex::{Captures, Regex};
use num_bigint::BigInt;
use num_rational::BigRational;
use num_traits::{One, Signed};
use serde::Serialize;

use super::{Described, Number, describe, evaluate, format_number};

fn re(pattern: &str) -> Regex {
    Regex::new(pattern).expect("expresión regular fija")
}

/// `re.search`: si el motor se rinde (tope de retrocesos), cuenta como «no está».
fn found_in(regex: &Regex, text: &str) -> bool {
    regex.is_match(text).unwrap_or(false)
}

/// `re.sub` con una función: cada coincidencia, de izquierda a derecha y sin solaparse.
fn sub(regex: &Regex, text: &str, replacement: impl Fn(&Captures<'_, str>) -> String) -> String {
    let mut out = String::with_capacity(text.len());
    let mut last = 0;
    for found in regex.captures_iter(text) {
        let Ok(found) = found else { break };
        let whole = found.get(0).expect("el grupo 0 siempre está");
        out.push_str(&text[last..whole.start()]);
        out.push_str(&replacement(&found));
        last = whole.end();
    }
    out.push_str(&text[last..]);
    out
}

static CUE: LazyLock<Regex> = LazyLock::new(|| {
    re(concat!(
        r"(?i)cu[aá]nto\s+(?:es|da|son|sale|queda|dan|serían?|ser[aá])|calcul|resultado|",
        r"\bsum[aá]|\brest[aá]|multiplic|divid|porcentaje|%|por\s*ciento|ra[ií]z|elevado|al\s+(?:cuadrado|cubo)|=\s*\?",
    ))
});
/// Un número a la argentina: 1.500.000,25 · 3,5 · 1500 · 0.25 (el punto con grupos de 3 es de
/// miles). Los miles van en grupos de 3 justos y no empiezan con 0: «3.14159» y «0.333» son
/// decimales (antes «3.14159 * 2» daba 628.318, 12/11/2026).
static NUMBER: LazyLock<Regex> =
    LazyLock::new(|| re(r"[1-9]\d{0,2}(?:\.\d{3})+(?![\d.])(?:,\d+)?|\d+,\d+|\d+\.\d+|\d+"));
static THOUSANDS: LazyLock<Regex> = LazyLock::new(|| re(r"^[1-9]\d{0,2}(?:\.\d{3})+$"));

fn plain_number(raw: &str) -> String {
    if raw.contains(',') {
        raw.replace('.', "").replace(',', ".")
    } else if found_in(&THOUSANDS, raw) {
        raw.replace('.', "")
    } else {
        raw.to_string()
    }
}

/// El mensaje con los números en punto decimal y sin puntos de miles («1.500,25» → «1500.25»).
pub fn plain_numbers(text: &str) -> String {
    sub(&NUMBER, text, |found| plain_number(&found[0]))
}

const AMOUNT: &str = r"\d+(?:\.\d+)?";
/// «23 por 7650 menos el 9 %»: el porcentaje se aplica sobre lo que viene antes. Sólo si eso es un
/// número o un producto y no hay una suma antes («100 más 50 menos el 10 %» se lee de dos
/// maneras), y no si el porcentaje es de otra cosa («menos el 10 % de 50»).
static PERCENT_OVER: LazyLock<Regex> = LazyLock::new(|| {
    re(&format!(
        r"({AMOUNT}(?:\s*(?:por|x|×|\*|/)\s*{AMOUNT})*)\s+(m[aá]s|menos)\s+(?:(?:el|un)\s+)?({AMOUNT})\s*(?:%|por\s*ciento)(?!\s*(?:de|del)\b)"
    ))
});
static ADDS_BEFORE: LazyLock<Regex> = LazyLock::new(|| re(r"(?:m[aá]s|menos|[+\-])\s*$"));
/// «15 % de 200 más 10 %»: ese 200 ya es de otro porcentaje; tomarlo de base hacía desaparecer el 15 %.
static PERCENT_OF_BEFORE: LazyLock<Regex> =
    LazyLock::new(|| re(r"(?:%|por\s*ciento)\s*(?:de|del)\s*$"));

fn percent_over(text: &str) -> String {
    sub(&PERCENT_OVER, text, |found| {
        let before = &text[..found.get(0).expect("grupo 0").start()];
        if found_in(&ADDS_BEFORE, before) || found_in(&PERCENT_OF_BEFORE, before) {
            return found[0].to_string();
        }
        let sign = if &found[2] == "menos" { "-" } else { "+" };
        format!("({})*(1{sign}{}/100)", &found[1], &found[3])
    })
}

/// Las palabras de cuentas, en el orden en que se reemplazan: el grupo 1 y el 2 van como `{1}` y `{2}`.
static WORDS: LazyLock<Vec<(Regex, &str)>> = LazyLock::new(|| {
    [
        (r"\s+al\s+cuadrado", "**2"),
        (r"\s+al\s+cubo", "**3"),
        (r"\s+elevado\s+(?:a\s+)?(?:la\s+)?", "**"),
        (r"\s+dividido\s+(?:(?:por|en|entre)\s+)?", "/"),
        (r"\s+(?:m[aá]s)\s+", "+"),
        (r"\s+menos\s+", "-"),
        (r"(?<=[\d)])\s*(?:por|x|×)\s*(?=[\d(])", "*"),
        (r"(?<=[\d)])\s+sobre\s+(?=[\d(])", "/"),
        (r"÷", "/"),
    ]
    .into_iter()
    .map(|(pattern, replacement)| (re(pattern), replacement))
    .collect()
});
static ROOT: LazyLock<Regex> =
    LazyLock::new(|| re(r"ra[ií]z\s+(?:cuadrada\s+)?(?:de\s+)?([\d.]+|\([^()]*\))"));
static PERCENT_OF: LazyLock<Regex> =
    LazyLock::new(|| re(r"([\d.]+)\s*(?:%|por\s*ciento)\s+(?:de|del)\s+([\d.]+)"));

/// El mensaje con los números en punto decimal y las palabras de cuentas como operadores.
pub fn to_expression(text: &str) -> String {
    // La coma es la de los decimales («2,3»): entre argumentos va «;» (`min(2; 3)`).
    let out = plain_numbers(&text.to_lowercase()).replace(';', ",");
    let out = sub(&ROOT, &out, |found| format!("√({})", &found[1]));
    let out = percent_over(&out);
    let mut out = sub(&PERCENT_OF, &out, |found| {
        format!("({}/100*{})", &found[1], &found[2])
    });
    for (pattern, replacement) in WORDS.iter() {
        out = sub(pattern, &out, |_| (*replacement).to_string());
    }
    out
}

/// Con su signo, si lo trae suelto adelante («-5 + 3» contestaba 8); el guion de «fase-2» no es signo.
static EXPRESSION: LazyLock<Regex> =
    LazyLock::new(|| re(r"(?:(?<![\w)])-)?[\d(√][\d\s.+\-*/%()^,√]*[\d)]"));
/// «12/11» o «12/11/2026» pegados: una fecha. «11-2345-6789»: un teléfono. Con «resultado» en el
/// mensaje los dos se tomaban por cuentas y el modelo recibía un dato falso (12/11/2026). Sin
/// año, cuenta sí si va justo después de «cuánto es» o «calculá» («cuánto es 10/3»); con año, nunca.
static DATE: LazyLock<Regex> =
    LazyLock::new(|| re(r"(?<![\d/])(\d{1,2})/(\d{1,2})(/\d{2,4})?(?![\d/])"));
static PHONE: LazyLock<Regex> = LazyLock::new(|| re(r"(?<![\d-])\d+(?:-\d+){2,}(?![\d-])"));
static ASKED_RIGHT_BEFORE: LazyLock<Regex> =
    LazyLock::new(|| re(r"(?i)(?:cu[aá]nto\s+(?:es|da|son|sale|queda|dan)|calcul[aá]\w*)\s*$"));

/// Las fechas y teléfonos escritos tal cual en el mensaje, salvo los que se piden como cuenta.
fn dates_and_phones(text: &str) -> Vec<String> {
    let mut out = Vec::new();
    for found in DATE.captures_iter(text).map_while(Result::ok) {
        let (Ok(day), Ok(month)) = (found[1].parse::<u32>(), found[2].parse::<u32>()) else {
            continue;
        };
        if !((1..=31).contains(&day) && (1..=12).contains(&month)) {
            continue;
        }
        let whole = found.get(0).expect("grupo 0");
        // Con el año es una fecha siempre: «¿cuánto es 12/11/2026?» contestaba 0,0005384546.
        if found.get(3).is_some() || !found_in(&ASKED_RIGHT_BEFORE, &text[..whole.start()]) {
            out.push(whole.as_str().to_string());
        }
    }
    out.extend(
        PHONE
            .find_iter(text)
            .map_while(Result::ok)
            .map(|phone| phone.as_str().to_string()),
    );
    out
}

/// Lo que queda del mensaje al sacarle la cuenta resuelta y todavía es cuenta: otro número, un
/// porcentaje, «el doble de». Con algo de esto afuera, lo resuelto es un pedazo y no la respuesta.
static LEFT_OUT: LazyLock<Regex> =
    LazyLock::new(|| re(r"\d|%|por\s*ciento|\bdoble\b|\btriple\b|\bmitad\b"));
static HAS_OPERATION: LazyLock<Regex> = LazyLock::new(|| re(r"[+\-*/%√^]"));
static ONLY_A_NUMBER: LazyLock<Regex> = LazyLock::new(|| re(r"^-?[\d.]+$"));

/// Lo que entrega la calculadora por una cuenta encontrada en un mensaje.
#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(untagged)]
pub enum Found {
    /// Resuelta. Con `parcial` si en el mensaje quedó cuenta afuera de lo que se resolvió («23 por
    /// 7.650 menos el 9 %» resuelve `23*7650`): sirve de dato, no de respuesta (el 20/11/2026
    /// salió «Da 175.950.» en la app).
    Solved {
        expresion: String,
        #[serde(flatten)]
        described: Described,
        #[serde(skip_serializing_if = "std::ops::Not::not")]
        parcial: bool,
    },
    /// Bien escrita pero no se puede hacer (dividir por cero): se le dice al modelo, para que no
    /// invente un resultado.
    Failed { expresion: String, error: String },
}

/// La cuenta que pide un mensaje, ya resuelta, o `None` si no pide ninguna.
///
/// Determinista a propósito: sin pista de cuenta no dispara, y entre los pedazos que parecen
/// cuentas elige el más largo que se pueda resolver y que tenga al menos una operación.
pub fn find_calculation(text: &str) -> Option<Found> {
    if !found_in(&CUE, text) {
        return None;
    }
    let not_calculations = dates_and_phones(text);
    let expression = to_expression(text);
    let mut candidates: Vec<&str> = EXPRESSION
        .find_iter(&expression)
        .map_while(Result::ok)
        .map(|found| found.as_str().trim())
        .collect();
    // El más largo primero y, a igual largo, el que aparece antes.
    candidates.sort_by_key(|candidate| {
        (
            std::cmp::Reverse(candidate.chars().count()),
            expression.find(candidate),
        )
    });
    candidates.dedup();
    let mut failed = None;
    for candidate in candidates {
        // El signo de adelante no es una operación: «-5» solo no es una cuenta.
        if !found_in(&HAS_OPERATION, candidate.trim_start_matches('-'))
            || found_in(&ONLY_A_NUMBER, candidate)
        {
            continue;
        }
        if not_calculations.iter().any(|other| other == candidate) {
            continue;
        }
        match evaluate(candidate) {
            Ok(value) => {
                let rest = expression.replacen(candidate, " ", 1);
                return Some(Found::Solved {
                    expresion: candidate.to_string(),
                    described: describe(&value),
                    parcial: found_in(&LEFT_OUT, &rest),
                });
            }
            // Una mal escrita es que no era una cuenta.
            Err(error) if error.malformed => {}
            Err(error) => {
                failed.get_or_insert(Found::Failed {
                    expresion: candidate.to_string(),
                    error: error.to_string(),
                });
            }
        }
    }
    failed
}

/// El ejecutor de la herramienta: una expresión, o un mensaje en castellano con una cuenta.
pub fn calculate(raw: &str) -> Result<Found, super::CalcError> {
    match evaluate(&to_expression(raw)) {
        Ok(value) => Ok(Found::Solved {
            expresion: raw.trim().to_string(),
            described: describe(&value),
            parcial: false,
        }),
        Err(error) => find_calculation(raw).ok_or(error),
    }
}

/// Un decimal escrito con punto («-1234.5678») como fracción exacta; `None` si no es eso.
///
/// No pasa por `evaluate`: ahí un literal con decimales se lee como lo lee Python, con la precisión
/// de un `float`, y un número de veinte cifras perdía las últimas.
fn exact_decimal(text: &str) -> Option<BigRational> {
    let (negative, digits) = match text.strip_prefix('-') {
        Some(rest) => (true, rest),
        None => (false, text),
    };
    let (whole, decimals) = digits.split_once('.')?;
    if whole.is_empty()
        || decimals.is_empty()
        || !whole
            .bytes()
            .chain(decimals.bytes())
            .all(|b| b.is_ascii_digit())
    {
        return None;
    }
    let numerator: BigInt = format!("{whole}{decimals}").parse().ok()?;
    let denominator = BigInt::from(10).pow(u32::try_from(decimals.len()).ok()?);
    let value = BigRational::new(numerator, denominator);
    Some(if negative { -value } else { value })
}

/// Un número ya escrito a la argentina, a dos decimales; `None` si es chico (0,0004 daría 0,00).
fn two_decimals(written: &str) -> Option<String> {
    let (whole, decimals) = written.split_once(',')?;
    if decimals.chars().count() <= 2 {
        return None;
    }
    let value = exact_decimal(&format!("{}.{decimals}", whole.replace('.', "")))?;
    (value.abs() >= BigRational::one()).then(|| format_number(&Number::Exact(value), 2))
}

/// La respuesta de una cuenta ya resuelta, escrita sin pasar por el modelo.
///
/// El modelo chico copia mal el número que la calculadora le entrega: medido el 19/11/2026 con la
/// charla del núcleo, 57 de 72 con la consigna de entonces y 60 de 72 con la mejor que se probó
/// (en la app, «5.781» salió «6.781» dos veces seguidas). El resultado se escribe acá, tal cual.
///
/// `None` si la cuenta falló: ahí contesta el modelo.
pub fn answer_text(found: &Found) -> Option<String> {
    let Found::Solved {
        expresion,
        described,
        ..
    } = found
    else {
        return None;
    };
    let value = described.resultado.trim();
    if value.is_empty() {
        return None;
    }
    let mut lead = if described.exacto {
        format!("Da {value}.")
    } else {
        format!("Da aproximadamente {value}.")
    };
    let mut notes = Vec::new();
    let short = described.redondeado.then(|| two_decimals(value)).flatten();
    if let Some(short) = &short {
        // Decimales que no terminan: primero el número que se usa (a dos decimales), después el largo.
        lead = format!("Da {short} (con más decimales, {value}).");
    }
    if let (Some(fraction), true) = (&described.fraccion, described.redondeado) {
        // Con un decimal que termina («160.114,5») la fracción no agrega nada.
        notes.push(format!("Como fracción, {fraction}."));
    }
    if described.redondeado && short.is_none() {
        notes.push("Está redondeado: los decimales siguen.".to_string());
    }
    let expression = expresion.trim();
    // La cuenta que se hizo, a la vista: si el enunciado se leyó mal, se nota acá.
    let shown = if expression.is_empty() {
        String::new()
    } else {
        format!("\n\n`{expression} = {value}`")
    };
    let mut parts = vec![lead];
    parts.extend(notes);
    Some(parts.join(" ") + &shown)
}

#[cfg(test)]
#[path = "find_tests.rs"]
mod tests;
