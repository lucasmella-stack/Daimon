//! La calculadora de Daimon: cuentas exactas que no dependen del modelo (12/11/2026).
//!
//! Un modelo chico le erra a cuentas simples. Acá la cuenta la hace el host y el modelo sólo la
//! dice en castellano:
//!
//! - [`evaluate`] resuelve una expresión con una gramática cerrada: números, `+ - * / // % **`,
//!   paréntesis y unas pocas funciones. Lo que no está en la lista, falla.
//! - Las cuentas van con fracciones exactas (0,1 + 0,2 da 0,3); sólo las funciones como la raíz
//!   o el logaritmo pasan a decimal.
//! - [`format_number`] escribe el resultado como se lee en Argentina: 1.234.567,89.
//!
//! Topes: 400 caracteres, 120 nodos, exponentes de hasta 1000 y resultados de hasta 1000 dígitos.
//! Una cuenta que los pasa es un error, no un host colgado.
//!
//! Es `daimon_host/tools/calculator.py` pasado a Rust (29/11/2026): acá el núcleo, y en `find` la
//! otra mitad (encontrar la cuenta en una frase y escribir la respuesta). La usa el chat, por
//! `POST /v1/tools/detect` ([`detection`]); los bots y el Peón siguen con la de Python. La gramática es la de las expresiones de Python, que es la que
//! aceptaba el original (usaba su analizador).
//!
//! Una diferencia a propósito: la división entera (`7 // 2`) acá es exacta como las demás. En
//! Python devolvía un entero suelto que el resto del código tomaba por «no exacto» («Da
//! aproximadamente 3.»).

mod find;
mod number;
mod parse;

pub use find::{Found, answer_text, calculate, find_calculation, plain_numbers, to_expression};
pub use number::Number;

use num_bigint::BigInt;
use num_integer::Integer;
use num_rational::BigRational;
use num_traits::{One, Signed, ToPrimitive, Zero};
use serde::Serialize;

use parse::{Expr, NumLit, Op};

pub const NAME: &str = "calcular";

/// La calculadora como herramienta del chat: dispara si el mensaje pide una cuenta.
pub fn detection(text: &str) -> Option<crate::Detection> {
    let found = find_calculation(text)?;
    Some(crate::Detection {
        tool: NAME,
        // Una cuenta leída a medias es un dato para el modelo, no la respuesta.
        answer: match &found {
            Found::Solved { parcial: true, .. } => None,
            found => answer_text(found),
        },
        result: serde_json::to_value(&found)
            .expect("un resultado de la calculadora siempre es JSON"),
        say: String::new(),
    })
}

pub const MAX_CHARS: usize = 400;
pub const MAX_NODES: usize = 120;
pub const MAX_EXPONENT: u32 = 1000;
pub const MAX_DIGITS: usize = 1000;
/// Hasta cuántos decimales redondea: `round(1, 10**9)` pedía 10**(10**9) y colgaba el host (12/11).
const MAX_ROUND_DIGITS: i64 = 30;

/// Por qué una cuenta no se pudo hacer. El texto va al modelo tal cual.
#[derive(Debug, Clone, PartialEq)]
pub struct CalcError {
    pub message: String,
    /// La expresión no se pudo leer: en una frase quiere decir «esto no era una cuenta».
    pub malformed: bool,
    /// Falló por cómo se llamó a una función o por un tope de la máquina: lleva el nombre adelante.
    internal: bool,
}

impl CalcError {
    fn new(message: impl Into<String>) -> Self {
        Self {
            message: message.into(),
            malformed: false,
            internal: false,
        }
    }

    pub(crate) fn internal(message: impl Into<String>) -> Self {
        Self {
            internal: true,
            ..Self::new(message)
        }
    }

    pub(crate) fn malformed() -> Self {
        Self {
            message: "la cuenta no está bien escrita".to_string(),
            malformed: true,
            internal: false,
        }
    }
}

impl std::fmt::Display for CalcError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.message)
    }
}

impl std::error::Error for CalcError {}

type Calc = Result<Number, CalcError>;

fn fail<T>(message: impl Into<String>) -> Result<T, CalcError> {
    Err(CalcError::new(message))
}

/// El valor exacto (o decimal, si hay funciones) de una expresión.
pub fn evaluate(expression: &str) -> Calc {
    let text = expression.trim().replace('^', "**").replace('√', "sqrt");
    if text.is_empty() {
        return fail("no hay ninguna cuenta");
    }
    if text.chars().count() > MAX_CHARS {
        return fail(format!("la cuenta pasa de {MAX_CHARS} caracteres"));
    }
    let tree = parse::parse(&text)?;
    // Uno más por la raíz del árbol: la cuenta de nodos es la que hacía el analizador de Python.
    if tree.nodes() + 1 > MAX_NODES {
        return fail("la cuenta es demasiado larga");
    }
    eval(&tree)
}

fn check(value: Number) -> Calc {
    if let Number::Float(float) = &value
        && !float.is_finite()
    {
        return fail("el resultado no es un número finito");
    }
    if value.digits() > MAX_DIGITS {
        return fail(format!("el resultado tiene más de {MAX_DIGITS} dígitos"));
    }
    Ok(value)
}

fn eval(node: &Expr) -> Calc {
    match node {
        Expr::Num(NumLit::Int(int)) => Ok(Number::Exact(BigRational::from_integer(int.clone()))),
        Expr::Num(NumLit::Float(float)) => {
            if !float.is_finite() {
                return fail("un número es demasiado grande"); // `1e999` llega como infinito
            }
            Ok(Number::Exact(number::shortest_decimal(*float)))
        }
        Expr::Name(name) => match name.as_str() {
            "pi" => Ok(Number::Float(std::f64::consts::PI)),
            "e" => Ok(Number::Float(std::f64::consts::E)),
            _ => fail(NOT_A_CALCULATION),
        },
        Expr::Unary { negative, operand } => {
            let value = eval(operand)?;
            Ok(if *negative { value.neg() } else { value })
        }
        Expr::Binary { op, left, right } => {
            let (left, right) = (eval(left)?, eval(right)?);
            if *op == Op::Pow {
                return check(power(&left, &right)?);
            }
            if matches!(op, Op::Div | Op::FloorDiv | Op::Mod) && right.is_zero() {
                return fail("no se puede dividir por cero");
            }
            check(number::binary(*op, &left, &right)?)
        }
        Expr::Call { function, args } => {
            let Expr::Name(name) = function.as_ref() else {
                return fail(NOT_A_CALCULATION);
            };
            if !FUNCTIONS.contains(&name.as_str()) {
                return fail(NOT_A_CALCULATION);
            }
            let args = args.iter().map(eval).collect::<Result<Vec<_>, _>>()?;
            // Lo que falla por cómo se llamó a la función dice a cuál: «sqrt: pide 1 número, no 2».
            check(call(name, &args).map_err(|err| match err.internal {
                true => CalcError::new(format!("{name}: {}", err.message)),
                false => err,
            })?)
        }
        Expr::Num(NumLit::Imaginary) | Expr::Other(_) => fail(NOT_A_CALCULATION),
    }
}

const NOT_A_CALCULATION: &str = "la expresión tiene algo que no es una cuenta";
const FUNCTIONS: [&str; 14] = [
    "sqrt",
    "raiz",
    "abs",
    "round",
    "redondear",
    "min",
    "max",
    "log",
    "ln",
    "log10",
    "sin",
    "cos",
    "tan",
    "sen",
];

fn power(base: &Number, exponent: &Number) -> Calc {
    if exponent.abs_exceeds(MAX_EXPONENT) {
        return fail(format!("el exponente pasa de {MAX_EXPONENT}"));
    }
    if let (Number::Exact(b), Number::Exact(e)) = (base, exponent)
        && e.is_integer()
    {
        let e = e.to_integer().to_i32().unwrap_or(0);
        if b.is_zero() && e < 0 {
            return fail("cero elevado a un número negativo no está definido");
        }
        if base.digits() * e.unsigned_abs() as usize > MAX_DIGITS * 2 {
            return fail(format!("el resultado tiene más de {MAX_DIGITS} dígitos"));
        }
        return Ok(Number::Exact(num_traits::pow::Pow::pow(b, e)));
    }
    if base.is_negative() {
        return fail("un número negativo elevado a un exponente con decimales no es real");
    }
    let (b, e) = (base.to_float()?, exponent.to_float()?);
    if b == 0.0 && e < 0.0 {
        return fail("cero elevado a un número negativo no está definido");
    }
    let result = b.powf(e);
    if result.is_infinite() {
        return fail("el resultado es demasiado grande");
    }
    Ok(Number::Float(result))
}

fn arity(args: &[Number], min: usize, max: usize) -> Result<(), CalcError> {
    if args.len() < min || args.len() > max {
        let expected = match max {
            _ if min == max => format!("{min}"),
            usize::MAX => format!("al menos {min}"),
            _ => format!("de {min} a {max}"),
        };
        return Err(CalcError::internal(format!(
            "pide {expected} {}, no {}",
            if max == 1 { "número" } else { "números" },
            args.len()
        )));
    }
    Ok(())
}

fn call(name: &str, args: &[Number]) -> Calc {
    match name {
        "sqrt" | "raiz" => {
            arity(args, 1, 1)?;
            sqrt(&args[0])
        }
        "abs" => {
            arity(args, 1, 1)?;
            Ok(args[0].abs())
        }
        "round" | "redondear" => {
            arity(args, 1, 2)?;
            round(&args[0], args.get(1))
        }
        "min" | "max" => {
            arity(args, 2, usize::MAX)?;
            let mut best = &args[0];
            for other in &args[1..] {
                // Como en Python: entre iguales gana el primero.
                let ordering = other.compare(best);
                let better = if name == "min" {
                    ordering.is_lt()
                } else {
                    ordering.is_gt()
                };
                if better {
                    best = other;
                }
            }
            Ok(best.clone())
        }
        "log" => {
            arity(args, 1, 2)?;
            log(&args[0], args.get(1))
        }
        "ln" => {
            arity(args, 1, 1)?;
            log(&args[0], None)
        }
        "log10" => {
            arity(args, 1, 1)?;
            log(
                &args[0],
                Some(&Number::Exact(BigRational::from_integer(BigInt::from(10)))),
            )
        }
        "sin" | "sen" | "cos" | "tan" => {
            arity(args, 1, 1)?;
            let x = args[0].to_float()?;
            Ok(Number::Float(match name {
                "cos" => x.cos(),
                "tan" => x.tan(),
                _ => x.sin(),
            }))
        }
        _ => fail(NOT_A_CALCULATION),
    }
}

fn sqrt(x: &Number) -> Calc {
    if x.is_negative() {
        return fail("no hay raíz cuadrada real de un número negativo");
    }
    if let Number::Exact(exact) = x {
        let (num, den) = (exact.numer().sqrt(), exact.denom().sqrt());
        if &(&num * &num) == exact.numer() && &(&den * &den) == exact.denom() {
            return Ok(Number::Exact(BigRational::new(num, den))); // raíz exacta: √(9/4) = 3/2
        }
    }
    Ok(Number::Float(x.to_float()?.sqrt()))
}

fn log(x: &Number, base: Option<&Number>) -> Calc {
    let bad_base = base.is_some_and(|b| !b.is_positive() || b.is_one());
    if !x.is_positive() || bad_base {
        return fail("el logaritmo pide un número positivo y una base positiva distinta de 1");
    }
    let ln = x.to_float()?.ln();
    Ok(Number::Float(match base {
        None => ln,
        Some(base) => ln / base.to_float()?.ln(),
    }))
}

fn round(x: &Number, digits: Option<&Number>) -> Calc {
    let digits = match digits {
        None => 0,
        Some(Number::Exact(d)) if d.is_integer() => {
            let d = d.to_integer();
            if d.abs() > BigInt::from(MAX_ROUND_DIGITS) {
                return fail(format!(
                    "redondear acepta de -{MAX_ROUND_DIGITS} a {MAX_ROUND_DIGITS} decimales"
                ));
            }
            d.to_i64().unwrap_or(0)
        }
        Some(_) => return fail("redondear pide una cantidad entera de decimales"),
    };
    let scale = number::power_of_ten(digits);
    match x {
        // La mitad se redondea hacia afuera, como en la escuela (2,345 → 2,35).
        Number::Exact(exact) => {
            let half = BigRational::new(BigInt::one(), BigInt::from(2));
            let magnitude =
                BigRational::from_integer((exact.abs() * &scale + half).floor().to_integer())
                    / &scale;
            Ok(Number::Exact(if exact.is_negative() {
                -magnitude
            } else {
                magnitude
            }))
        }
        // Un decimal se redondea como lo hace la máquina: al más cercano y, en el empate justo, al par.
        Number::Float(float) => {
            let Some(exact) = BigRational::from_float(*float) else {
                return Ok(Number::Float(*float));
            };
            let scaled = exact * &scale;
            let floor = scaled.floor().to_integer();
            let rest = scaled - BigRational::from_integer(floor.clone());
            let half = BigRational::new(BigInt::one(), BigInt::from(2));
            let rounded = match rest.cmp(&half) {
                std::cmp::Ordering::Less => floor,
                std::cmp::Ordering::Greater => floor + 1,
                std::cmp::Ordering::Equal => {
                    if floor.is_even() {
                        floor
                    } else {
                        floor + 1
                    }
                }
            };
            Number::Exact(BigRational::from_integer(rounded) / scale)
                .to_float()
                .map(Number::Float)
        }
    }
}

/// Como se escribe en Argentina: miles con punto y decimales con coma (1.234,5).
pub fn format_number(value: &Number, max_decimals: u32) -> String {
    let exact = match value {
        Number::Exact(exact) => exact.clone(),
        // Un decimal de máquina arrastra ruido (0,30000000000000004): se escribe la fracción más
        // cercana con denominador de hasta un billón. A un entero no le cambia nada.
        Number::Float(float) => number::limit_denominator(
            &BigRational::from_float(*float).unwrap_or_else(BigRational::zero),
            &BigInt::from(10u64.pow(12)),
        ),
    };
    let negative = exact.is_negative();
    let scale = BigInt::from(10).pow(max_decimals);
    // La mitad redondea hacia arriba, como se enseña.
    let half = BigRational::new(BigInt::one(), BigInt::from(2));
    let scaled = (exact.abs() * BigRational::from_integer(scale.clone()) + half)
        .floor()
        .to_integer();
    let (whole, frac) = scaled.div_rem(&scale);
    let frac_text = format!(
        "{:0>width$}",
        frac.to_string(),
        width = max_decimals as usize
    );
    let frac_text = frac_text.trim_end_matches('0');
    let digits = whole.to_string();
    let mut whole_text = String::with_capacity(digits.len() + digits.len() / 3);
    for (index, digit) in digits.chars().enumerate() {
        if index > 0 && (digits.len() - index) % 3 == 0 {
            whole_text.push('.');
        }
        whole_text.push(digit);
    }
    let text = if frac_text.is_empty() {
        whole_text
    } else {
        format!("{whole_text},{frac_text}")
    };
    if negative && text != "0" {
        format!("-{text}")
    } else {
        text
    }
}

/// El resultado para el modelo: el número escrito, si es exacto, y la fracción si no es entera.
#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct Described {
    pub resultado: String,
    pub exacto: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub fraccion: Option<String>,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub redondeado: bool,
}

pub fn describe(value: &Number) -> Described {
    let resultado = format_number(value, 10);
    let fraction = match value {
        Number::Exact(exact) if !exact.is_integer() => Some(exact),
        _ => None,
    };
    Described {
        exacto: matches!(value, Number::Exact(_)),
        fraccion: fraction
            .filter(|exact| exact.denom() <= &BigInt::from(1000))
            .map(|exact| format!("{}/{}", exact.numer(), exact.denom())),
        redondeado: fraction.is_some() && resultado != format_number(value, 30),
        resultado,
    }
}

#[cfg(test)]
mod tests;
