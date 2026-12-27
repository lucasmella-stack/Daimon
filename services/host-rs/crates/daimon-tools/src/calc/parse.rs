//! De texto a árbol. La gramática es la de las expresiones de Python, que es la que aceptaba la
//! calculadora original (usaba su analizador): `**` asocia a la derecha y manda sobre el signo
//! (`-2 ** 2` es -4), `1.` y `.5` son números, `012` no, y una coma suelta arma una tupla, que no
//! es una cuenta.

use num_bigint::BigInt;
use num_traits::Num;

use super::CalcError;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum Op {
    Add,
    Sub,
    Mul,
    Div,
    FloorDiv,
    Mod,
    Pow,
}

#[derive(Debug, Clone, PartialEq)]
pub(super) enum NumLit {
    Int(BigInt),
    Float(f64),
    /// `2j`: se lee, pero no es una cuenta de las que se hacen acá.
    Imaginary,
}

#[derive(Debug, Clone, PartialEq)]
pub(super) enum Expr {
    Num(NumLit),
    Name(String),
    Unary {
        negative: bool,
        operand: Box<Expr>,
    },
    Binary {
        op: Op,
        left: Box<Expr>,
        right: Box<Expr>,
    },
    Call {
        function: Box<Expr>,
        args: Vec<Expr>,
    },
    /// Bien escrito pero no es una cuenta (una tupla): se guarda sólo cuántos nodos ocupa.
    Other(usize),
}

impl Expr {
    /// Cuántos nodos tendría en el árbol de Python, que cuenta también el operador y el contexto
    /// de cada nombre. El tope de 120 se fijó con esa cuenta.
    pub(super) fn nodes(&self) -> usize {
        match self {
            Expr::Num(_) => 1,
            Expr::Name(_) => 2,
            Expr::Other(nodes) => *nodes,
            Expr::Unary { operand, .. } => 2 + operand.nodes(),
            Expr::Binary { left, right, .. } => 2 + left.nodes() + right.nodes(),
            Expr::Call { function, args } => {
                1 + function.nodes() + args.iter().map(Expr::nodes).sum::<usize>()
            }
        }
    }
}

#[derive(Debug, Clone, PartialEq)]
enum Token {
    Num(NumLit),
    Name(String),
    Sym(&'static str),
}

type Parsed<T> = Result<T, CalcError>;

fn malformed<T>() -> Parsed<T> {
    Err(CalcError::malformed())
}

pub(super) fn parse(text: &str) -> Parsed<Expr> {
    let tokens = lex(text)?;
    let mut parser = Parser { tokens, at: 0 };
    let tree = parser.list()?;
    if parser.at != parser.tokens.len() {
        return malformed();
    }
    Ok(tree)
}

fn lex(text: &str) -> Parsed<Vec<Token>> {
    let chars: Vec<char> = text.chars().collect();
    let mut tokens = Vec::new();
    let mut depth = 0usize;
    let mut i = 0;
    while i < chars.len() {
        let c = chars[i];
        match c {
            ' ' | '\t' | '\x0c' => i += 1,
            // Un salto de línea sólo vale adentro de un paréntesis.
            '\n' | '\r' => {
                if depth == 0 {
                    return malformed();
                }
                i += 1;
            }
            '0'..='9' => i = number(&chars, i, &mut tokens)?,
            '.' if chars.get(i + 1).is_some_and(char::is_ascii_digit) => {
                i = number(&chars, i, &mut tokens)?
            }
            _ if c.is_alphabetic() || c == '_' => {
                let start = i;
                while i < chars.len() && (chars[i].is_alphanumeric() || chars[i] == '_') {
                    i += 1;
                }
                tokens.push(Token::Name(chars[start..i].iter().collect()));
            }
            _ => {
                let two = chars.get(i + 1).copied();
                let sym = match (c, two) {
                    ('*', Some('*')) => "**",
                    ('/', Some('/')) => "//",
                    ('+', _) => "+",
                    ('-', _) => "-",
                    ('*', _) => "*",
                    ('/', _) => "/",
                    ('%', _) => "%",
                    ('(', _) => "(",
                    (')', _) => ")",
                    (',', _) => ",",
                    _ => return malformed(),
                };
                match sym {
                    "(" => depth += 1,
                    ")" => depth = depth.checked_sub(1).ok_or_else(CalcError::malformed)?,
                    _ => {}
                }
                tokens.push(Token::Sym(sym));
                i += sym.len();
            }
        }
    }
    if depth != 0 {
        return malformed();
    }
    Ok(tokens)
}

/// Dígitos con guiones bajos sólo entre dígitos (`1_000`), como en Python. Devuelve dónde termina.
fn digits(
    chars: &[char],
    mut i: usize,
    is_digit: fn(&char) -> bool,
    out: &mut String,
) -> Parsed<usize> {
    let start = i;
    while i < chars.len() && (is_digit(&chars[i]) || chars[i] == '_') {
        if chars[i] == '_' {
            let between =
                i > start && chars[i - 1] != '_' && chars.get(i + 1).is_some_and(is_digit);
            if !between {
                return malformed();
            }
        } else {
            out.push(chars[i]);
        }
        i += 1;
    }
    Ok(i)
}

fn number(chars: &[char], start: usize, tokens: &mut Vec<Token>) -> Parsed<usize> {
    let mut i = start;
    let mut literal = NumLit::Imaginary;
    let prefixed = chars[i] == '0'
        && chars
            .get(i + 1)
            .is_some_and(|c| matches!(c.to_ascii_lowercase(), 'x' | 'o' | 'b'));
    if prefixed {
        let (radix, is_digit): (u32, fn(&char) -> bool) = match chars[i + 1].to_ascii_lowercase() {
            'x' => (16, |c| c.is_ascii_hexdigit()),
            'o' => (8, |c| ('0'..='7').contains(c)),
            _ => (2, |c| matches!(c, '0' | '1')),
        };
        let mut text = String::new();
        // Después del prefijo puede ir un guion bajo (`0x_ff`).
        i += 2;
        if chars.get(i) == Some(&'_') {
            i += 1;
        }
        i = digits(chars, i, is_digit, &mut text)?;
        literal =
            NumLit::Int(BigInt::from_str_radix(&text, radix).map_err(|_| CalcError::malformed())?);
    } else {
        let mut whole = String::new();
        i = digits(chars, i, char::is_ascii_digit, &mut whole)?;
        let mut text = whole.clone();
        let mut is_float = false;
        if chars.get(i) == Some(&'.') {
            is_float = true;
            text.push('.');
            i = digits(chars, i + 1, char::is_ascii_digit, &mut text)?;
        }
        if chars.get(i).is_some_and(|c| matches!(c, 'e' | 'E')) {
            let mut j = i + 1;
            let mut exponent = String::from("e");
            if let Some(sign) = chars.get(j).filter(|c| matches!(c, '+' | '-')) {
                exponent.push(*sign);
                j += 1;
            }
            if !chars.get(j).is_some_and(char::is_ascii_digit) {
                return malformed();
            }
            i = digits(chars, j, char::is_ascii_digit, &mut exponent)?;
            text.push_str(&exponent);
            is_float = true;
        }
        let imaginary = chars.get(i).is_some_and(|c| matches!(c, 'j' | 'J'));
        if imaginary {
            i += 1;
        } else if is_float {
            literal = NumLit::Float(text.parse::<f64>().map_err(|_| CalcError::malformed())?);
        } else {
            // Un entero no empieza con cero, salvo que sea todo ceros.
            if whole.len() > 1 && whole.starts_with('0') && whole.chars().any(|c| c != '0') {
                return malformed();
            }
            literal = NumLit::Int(whole.parse().map_err(|_| CalcError::malformed())?);
        }
    }
    // Pegado a un número no puede venir una letra ni otro número (`2x`, `1.5.2`).
    if chars
        .get(i)
        .is_some_and(|c| c.is_alphanumeric() || *c == '_' || *c == '.')
    {
        return malformed();
    }
    tokens.push(Token::Num(literal));
    Ok(i)
}

struct Parser {
    tokens: Vec<Token>,
    at: usize,
}

impl Parser {
    fn peek(&self) -> Option<&Token> {
        self.tokens.get(self.at)
    }

    fn eat(&mut self, sym: &str) -> bool {
        let found = matches!(self.peek(), Some(Token::Sym(s)) if *s == sym);
        if found {
            self.at += 1;
        }
        found
    }

    fn starts_expr(&self) -> bool {
        match self.peek() {
            Some(Token::Num(_) | Token::Name(_)) => true,
            Some(Token::Sym(sym)) => matches!(*sym, "+" | "-" | "("),
            None => false,
        }
    }

    /// Una expresión o, si hay comas, una tupla (`1, 2`), que se lee pero no es una cuenta.
    fn list(&mut self) -> Parsed<Expr> {
        let first = self.sum()?;
        if !matches!(self.peek(), Some(Token::Sym(","))) {
            return Ok(first);
        }
        // La tupla y su contexto son dos nodos, más los de cada elemento.
        let mut nodes = 2 + first.nodes();
        while self.eat(",") {
            if !self.starts_expr() {
                break;
            }
            nodes += self.sum()?.nodes();
        }
        Ok(Expr::Other(nodes))
    }

    fn sum(&mut self) -> Parsed<Expr> {
        let mut left = self.term()?;
        loop {
            let op = if self.eat("+") {
                Op::Add
            } else if self.eat("-") {
                Op::Sub
            } else {
                return Ok(left);
            };
            left = Expr::Binary {
                op,
                left: Box::new(left),
                right: Box::new(self.term()?),
            };
        }
    }

    fn term(&mut self) -> Parsed<Expr> {
        let mut left = self.factor()?;
        loop {
            let op = if self.eat("*") {
                Op::Mul
            } else if self.eat("//") {
                Op::FloorDiv
            } else if self.eat("/") {
                Op::Div
            } else if self.eat("%") {
                Op::Mod
            } else {
                return Ok(left);
            };
            left = Expr::Binary {
                op,
                left: Box::new(left),
                right: Box::new(self.factor()?),
            };
        }
    }

    fn factor(&mut self) -> Parsed<Expr> {
        let negative = if self.eat("-") {
            true
        } else if self.eat("+") {
            false
        } else {
            return self.power();
        };
        Ok(Expr::Unary {
            negative,
            operand: Box::new(self.factor()?),
        })
    }

    fn power(&mut self) -> Parsed<Expr> {
        let base = self.primary()?;
        if !self.eat("**") {
            return Ok(base);
        }
        // A la derecha de `**` vale un signo (`2 ** -1`) y otra potencia (`2 ** 3 ** 2`).
        Ok(Expr::Binary {
            op: Op::Pow,
            left: Box::new(base),
            right: Box::new(self.factor()?),
        })
    }

    fn primary(&mut self) -> Parsed<Expr> {
        let mut value = self.atom()?;
        while self.eat("(") {
            let mut args = Vec::new();
            while !self.eat(")") {
                if !args.is_empty() && !self.eat(",") {
                    return malformed();
                }
                // Coma final permitida: `max(1, 2,)`.
                if !args.is_empty() && self.eat(")") {
                    break;
                }
                args.push(self.sum()?);
            }
            value = Expr::Call {
                function: Box::new(value),
                args,
            };
        }
        Ok(value)
    }

    fn atom(&mut self) -> Parsed<Expr> {
        match self.tokens.get(self.at).cloned() {
            Some(Token::Num(literal)) => {
                self.at += 1;
                Ok(Expr::Num(literal))
            }
            Some(Token::Name(name)) => {
                self.at += 1;
                Ok(Expr::Name(name))
            }
            Some(Token::Sym("(")) => {
                self.at += 1;
                if self.eat(")") {
                    return Ok(Expr::Other(2)); // `()`: la tupla vacía
                }
                let inner = self.list()?;
                if !self.eat(")") {
                    return malformed();
                }
                Ok(inner)
            }
            _ => malformed(),
        }
    }
}
