//! Los números de la calculadora: una fracción exacta o un decimal de máquina.
//!
//! Las reglas de mezcla son las de Python, que es donde nació: fracción con fracción da fracción;
//! si entra un decimal, la cuenta sigue en decimales.

use std::cmp::Ordering;

use num_bigint::BigInt;
use num_integer::Integer;
use num_rational::BigRational;
use num_traits::{One, Signed, ToPrimitive, Zero};

use super::parse::Op;
use super::{CalcError, MAX_EXPONENT};

#[derive(Debug, Clone, PartialEq)]
pub enum Number {
    Exact(BigRational),
    Float(f64),
}

impl Number {
    /// Cuántas cifras tiene escrito como fracción; un decimal no cuenta.
    pub(super) fn digits(&self) -> usize {
        match self {
            Number::Exact(exact) => exact
                .numer()
                .abs()
                .to_string()
                .len()
                .max(exact.denom().to_string().len()),
            Number::Float(_) => 0,
        }
    }

    pub(super) fn is_zero(&self) -> bool {
        match self {
            Number::Exact(exact) => exact.is_zero(),
            Number::Float(float) => *float == 0.0,
        }
    }

    pub(super) fn is_negative(&self) -> bool {
        match self {
            Number::Exact(exact) => exact.is_negative(),
            Number::Float(float) => *float < 0.0,
        }
    }

    pub(super) fn is_positive(&self) -> bool {
        match self {
            Number::Exact(exact) => exact.is_positive(),
            Number::Float(float) => *float > 0.0,
        }
    }

    pub(super) fn is_one(&self) -> bool {
        match self {
            Number::Exact(exact) => exact.is_one(),
            Number::Float(float) => *float == 1.0,
        }
    }

    pub(super) fn neg(self) -> Number {
        match self {
            Number::Exact(exact) => Number::Exact(-exact),
            Number::Float(float) => Number::Float(-float),
        }
    }

    pub(super) fn abs(&self) -> Number {
        match self {
            Number::Exact(exact) => Number::Exact(exact.abs()),
            Number::Float(float) => Number::Float(float.abs()),
        }
    }

    /// Si en valor absoluto pasa de `limit` (para el tope de exponentes).
    pub(super) fn abs_exceeds(&self, limit: u32) -> bool {
        debug_assert_eq!(limit, MAX_EXPONENT);
        match self {
            Number::Exact(exact) => exact.abs() > BigRational::from_integer(BigInt::from(limit)),
            Number::Float(float) => float.abs() > f64::from(limit),
        }
    }

    /// El decimal más cercano. Una fracción demasiado grande para un decimal es un error.
    pub(super) fn to_float(&self) -> Result<f64, CalcError> {
        match self {
            Number::Float(float) => Ok(*float),
            Number::Exact(exact) => match exact.to_f64() {
                Some(float) if float.is_finite() => Ok(float),
                _ => Err(CalcError::internal(
                    "el número es demasiado grande para seguir con decimales",
                )),
            },
        }
    }

    /// Comparación exacta, también entre una fracción y un decimal.
    pub(super) fn compare(&self, other: &Number) -> Ordering {
        match (self, other) {
            (Number::Float(a), Number::Float(b)) => a.partial_cmp(b).unwrap_or(Ordering::Equal),
            _ => self.as_exact().cmp(&other.as_exact()),
        }
    }

    fn as_exact(&self) -> BigRational {
        match self {
            Number::Exact(exact) => exact.clone(),
            Number::Float(float) => {
                BigRational::from_float(*float).unwrap_or_else(BigRational::zero)
            }
        }
    }
}

/// Las cuatro operaciones, la división entera y el resto. El divisor ya se sabe distinto de cero.
pub(super) fn binary(op: Op, left: &Number, right: &Number) -> Result<Number, CalcError> {
    if let (Number::Exact(a), Number::Exact(b)) = (left, right) {
        return Ok(Number::Exact(match op {
            Op::Add => a + b,
            Op::Sub => a - b,
            Op::Mul => a * b,
            Op::Div => a / b,
            Op::FloorDiv => (a / b).floor(),
            // El resto lleva el signo del divisor, como en Python.
            Op::Mod => a - b * (a / b).floor(),
            Op::Pow => unreachable!("la potencia se resuelve aparte"),
        }));
    }
    let (a, b) = (left.to_float()?, right.to_float()?);
    Ok(Number::Float(match op {
        Op::Add => a + b,
        Op::Sub => a - b,
        Op::Mul => a * b,
        Op::Div => a / b,
        Op::FloorDiv => float_divmod(a, b).0,
        Op::Mod => float_divmod(a, b).1,
        Op::Pow => unreachable!("la potencia se resuelve aparte"),
    }))
}

/// División entera y resto de decimales, con el mismo procedimiento que CPython (`float_divmod`).
fn float_divmod(x: f64, y: f64) -> (f64, f64) {
    let mut rest = x % y;
    let mut div = (x - rest) / y;
    if rest != 0.0 {
        if (y < 0.0) != (rest < 0.0) {
            rest += y;
            div -= 1.0;
        }
    } else {
        rest = 0.0f64.copysign(y);
    }
    let floor = if div != 0.0 {
        let floor = div.floor();
        if div - floor > 0.5 {
            floor + 1.0
        } else {
            floor
        }
    } else {
        0.0f64.copysign(x / y)
    };
    (floor, rest)
}

/// 10 elevado a `exponent`, que puede ser negativo.
pub(super) fn power_of_ten(exponent: i64) -> BigRational {
    let power = BigRational::from_integer(BigInt::from(10).pow(exponent.unsigned_abs() as u32));
    if exponent < 0 { power.recip() } else { power }
}

/// El valor de un número con decimales tal como se escribe: `0.1` es un décimo justo, no el
/// decimal de máquina que lo aproxima. Se toma la escritura más corta que identifica al decimal.
pub(super) fn shortest_decimal(float: f64) -> BigRational {
    let written = format!("{float:e}");
    let (mantissa, exponent) = written.split_once('e').unwrap_or((&written, "0"));
    let exponent: i64 = exponent.parse().unwrap_or(0);
    let negative = mantissa.starts_with('-');
    let mantissa = mantissa.trim_start_matches('-');
    let (whole, frac) = mantissa.split_once('.').unwrap_or((mantissa, ""));
    let digits: BigInt = format!("{whole}{frac}")
        .parse()
        .unwrap_or_else(|_| BigInt::zero());
    let value = BigRational::from_integer(digits) * power_of_ten(exponent - frac.len() as i64);
    if negative { -value } else { value }
}

/// La fracción más cercana con denominador de hasta `max`. Es `Fraction.limit_denominator` de
/// Python: se usa para escribir un decimal de máquina sin arrastrar su ruido (0,30000000000000004).
pub(super) fn limit_denominator(value: &BigRational, max: &BigInt) -> BigRational {
    if value.denom() <= max {
        return value.clone();
    }
    let (mut p0, mut q0, mut p1, mut q1) =
        (BigInt::zero(), BigInt::one(), BigInt::one(), BigInt::zero());
    let (mut n, mut d) = (value.numer().clone(), value.denom().clone());
    loop {
        let a = n.div_floor(&d);
        let q2 = &q0 + &a * &q1;
        if &q2 > max {
            break;
        }
        let p2 = &p0 + &a * &p1;
        (p0, q0, p1, q1) = (p1, q1, p2, q2);
        (n, d) = (d.clone(), n - &a * &d);
    }
    let k = (max - &q0).div_floor(&q1);
    let bound = BigInt::from(2) * &d * (&q0 + &k * &q1);
    if &bound <= value.denom() {
        BigRational::new(p1, q1)
    } else {
        BigRational::new(&p0 + &k * &p1, &q0 + &k * &q1)
    }
}
