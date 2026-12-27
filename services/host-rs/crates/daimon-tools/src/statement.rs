//! Un enunciado con unidades mezcladas, llevado a una sola antes de que el modelo arme la cuenta.
//!
//! El modelo chico arma bien la estructura de la cuenta y no convierte unidades: a «Duermo 7 horas
//! por día. ¿Cuántas horas duermo en 3 semanas?» contesta `7*3` (medido el 29/11/2026: 11 de las 16
//! fallas sobre 80 enunciados eran esto, y ninguna consigna lo arregló sin romper otra cosa). Acá
//! la conversión la hace el host, sobre el texto: «3 semanas» pasa a «21 días» y el modelo recibe
//! un enunciado donde `7*21` es la cuenta correcta. Cambiar una cantidad por la misma cantidad en
//! otra unidad no cambia lo que dice el enunciado; por eso sólo se usan equivalencias exactas
//! (una semana son 7 días, un año 12 meses, un kilo 1000 g) y nunca las de costumbre (un mes «de
//! 30 días»).
//!
//! Las reglas, en este orden (el detalle y el porqué de cada límite, en [`normalize`]):
//!
//! 1. Con una tasa («por día», «la hora», «el kilo», «cada 8 horas»), la cantidad suelta de esa
//!    magnitud pasa a la unidad de la tasa («3 semanas» con «por día» → «21 días»).
//! 2. Si la pregunta pide una unidad («¿cuántas horas…?»), lo suelto más fino pasa a esa («clases
//!    de 90 minutos» → «1.5 horas»).
//! 3. Sin tasa ni unidad pedida, lo suelto va a la unidad más chica que haya («3 metros» y «25 cm»).
//! 4. Si lo que hay de la magnitud pedida es una tasa en otra unidad («300 g por día… ¿cuántos
//!    kilos?», «500 litros por hora… ¿cuántos días tarda?»), la pregunta se hace en la unidad de
//!    la tasa y el resultado se convierte después ([`Normalized::result`]).
//!
//! 5. Antes que todo eso: dos pagos con períodos distintos («40000 de expensas por mes y 25000 de
//!    luz por bimestre, ¿cuánto por año?») pasan al mismo período ([`same_period`]).
//!
//! 6. «¿Cuánto pago entre las dos?» pasa a «en total» si nada habla de repartir ([`total_wording`]).
//!
//! Y una salida directa: si sólo había que pasar una cantidad a otra unidad («135 minutos, ¿cuántas
//! horas?»), la cuenta la arma el host ([`Normalized::direct`]) y el modelo no hace falta.
//!
//! También escribe con cifras lo que viene en palabras: «3 horas y media» → «3.5 horas», «un año y
//! medio» → «1.5 años», «media hora» → «0.5 horas».

use std::sync::LazyLock;

use num_rational::BigRational;
use num_traits::{One, ToPrimitive, Zero};
use regex::Regex;
use serde::Serialize;

use crate::calc::{Number, format_number};

/// Una magnitud con equivalencias exactas entre sus unidades.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Chain {
    /// Segundos a semanas.
    Clock,
    /// Meses a años: no se cruza con `Clock` (un mes no tiene una cantidad fija de días).
    Calendar,
    Mass,
    Volume,
    Length,
}

#[derive(Debug, Clone, Copy, PartialEq)]
struct Unit {
    chain: Chain,
    /// Cuántas de la unidad más chica de su magnitud.
    size: i64,
    singular: &'static str,
    plural: &'static str,
    feminine: bool,
    /// Cómo se escribe, en minúsculas y sin el plural: alternativas de expresión regular.
    forms: &'static str,
}

const UNITS: [Unit; 20] = [
    Unit {
        chain: Chain::Clock,
        size: 1,
        singular: "segundo",
        plural: "segundos",
        feminine: false,
        forms: "segundos?|segs?",
    },
    Unit {
        chain: Chain::Clock,
        size: 60,
        singular: "minuto",
        plural: "minutos",
        feminine: false,
        forms: "minutos?|mins?",
    },
    Unit {
        chain: Chain::Clock,
        size: 3600,
        singular: "hora",
        plural: "horas",
        feminine: true,
        forms: "horas?|hs|h",
    },
    Unit {
        chain: Chain::Clock,
        size: 86_400,
        singular: "día",
        plural: "días",
        feminine: false,
        forms: "d[ií]as?",
    },
    Unit {
        chain: Chain::Clock,
        size: 604_800,
        singular: "semana",
        plural: "semanas",
        feminine: true,
        forms: "semanas?",
    },
    Unit {
        chain: Chain::Calendar,
        size: 1,
        singular: "mes",
        plural: "meses",
        feminine: false,
        forms: "mes(?:es)?",
    },
    Unit {
        chain: Chain::Calendar,
        size: 2,
        singular: "bimestre",
        plural: "bimestres",
        feminine: false,
        forms: "bimestres?",
    },
    Unit {
        chain: Chain::Calendar,
        size: 3,
        singular: "trimestre",
        plural: "trimestres",
        feminine: false,
        forms: "trimestres?",
    },
    Unit {
        chain: Chain::Calendar,
        size: 6,
        singular: "semestre",
        plural: "semestres",
        feminine: false,
        forms: "semestres?",
    },
    Unit {
        chain: Chain::Calendar,
        size: 12,
        singular: "año",
        plural: "años",
        feminine: false,
        forms: "años?",
    },
    Unit {
        chain: Chain::Mass,
        size: 1,
        singular: "g",
        plural: "g",
        feminine: false,
        forms: "gramos?|grs?|g",
    },
    Unit {
        chain: Chain::Mass,
        size: 1000,
        singular: "kilo",
        plural: "kilos",
        feminine: false,
        forms: "kilogramos?|kilos?|kgs?",
    },
    Unit {
        chain: Chain::Mass,
        size: 1_000_000,
        singular: "tonelada",
        plural: "toneladas",
        feminine: true,
        forms: "toneladas?",
    },
    Unit {
        chain: Chain::Volume,
        size: 1,
        singular: "ml",
        plural: "ml",
        feminine: false,
        forms: "mililitros?|ml|cc",
    },
    Unit {
        chain: Chain::Volume,
        size: 1000,
        singular: "litro",
        plural: "litros",
        feminine: false,
        forms: "litros?|lts?|l",
    },
    Unit {
        chain: Chain::Length,
        size: 1,
        singular: "mm",
        plural: "mm",
        feminine: false,
        forms: "mil[ií]metros?|mm",
    },
    Unit {
        chain: Chain::Length,
        size: 10,
        singular: "cm",
        plural: "cm",
        feminine: false,
        forms: "cent[ií]metros?|cm",
    },
    Unit {
        chain: Chain::Length,
        size: 1000,
        singular: "metro",
        plural: "metros",
        feminine: false,
        forms: "metros?|mts?|m",
    },
    Unit {
        chain: Chain::Length,
        size: 1_000_000,
        singular: "km",
        plural: "km",
        feminine: false,
        forms: "kil[oó]metros?|kms?",
    },
    // La docena no es de ninguna magnitud de arriba: queda afuera a propósito (no hay con qué mezclarla).
    Unit {
        chain: Chain::Clock,
        size: 1_209_600,
        singular: "quincena",
        plural: "quincenas",
        feminine: true,
        forms: "quincenas?",
    },
];

fn unit_named(word: &str) -> Option<Unit> {
    static EACH: LazyLock<Vec<Regex>> = LazyLock::new(|| {
        UNITS
            .iter()
            .map(|unit| Regex::new(&format!("^(?:{})$", unit.forms)).expect("fija"))
            .collect()
    });
    let word = word.to_lowercase();
    UNITS
        .iter()
        .zip(EACH.iter())
        .find(|(_, form)| form.is_match(&word))
        .map(|(unit, _)| *unit)
}

fn any_unit() -> String {
    // Las más largas primero: «kilogramos» antes que «kilo», «ml» antes que «m».
    let mut forms: Vec<&str> = UNITS
        .iter()
        .flat_map(|unit| unit.forms.split('|'))
        .collect();
    forms.sort_by_key(|form| std::cmp::Reverse(form.len()));
    forms.join("|")
}

/// Una cantidad con su unidad escrita en el enunciado, y dónde está.
#[derive(Debug, Clone)]
struct Quantity {
    start: usize,
    end: usize,
    value: BigRational,
    unit: Unit,
    /// Es lo que mide una tasa («7 horas» en «7 horas por día»): no se convierte.
    rate_numerator: bool,
    /// Es cada cuánto pasa algo («cada 8 horas»): hace de tasa y tampoco se convierte.
    interval: bool,
}

fn rational(text: &str) -> Option<BigRational> {
    let (whole, decimals) = text.split_once('.').unwrap_or((text, ""));
    let digits: num_bigint::BigInt = format!("{whole}{decimals}").parse().ok()?;
    let scale = num_bigint::BigInt::from(10).pow(u32::try_from(decimals.len()).ok()?);
    Some(BigRational::new(digits, scale))
}

fn half() -> BigRational {
    BigRational::new(1.into(), 2.into())
}

/// Lo que se le dice a quien llama, para mostrarlo junto a la cuenta.
#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct ResultConversion {
    /// `"/"` o `"*"`: qué hacerle al resultado de la cuenta.
    pub op: &'static str,
    pub by: String,
    /// En qué unidad sale la cuenta y en cuál se pidió.
    pub from: String,
    pub to: String,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct Normalized {
    /// El enunciado con una sola unidad por magnitud. Igual al original si no había nada que hacer.
    pub text: String,
    /// Cada cambio, en palabras: «3 semanas = 21 días».
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub notes: Vec<String>,
    /// Si la pregunta se hizo en otra unidad que la pedida, cómo volver.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub result: Option<ResultConversion>,
    /// La cuenta entera, cuando la pregunta es sólo pasar una cantidad a otra unidad («Una
    /// película dura 135 minutos. ¿Cuántas horas dura?» → `135/60`): no hace falta el modelo.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub direct: Option<String>,
}

static ANY_NUMBER: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"\d+(?:\.\d+)?").expect("fija"));

/// `135/60` si el enunciado trae un solo número, con una unidad de la magnitud que se pide.
fn direct_conversion(text: &str, all: &[Quantity], target: Unit) -> Option<String> {
    let [only] = all else { return None };
    if ANY_NUMBER.find_iter(text).count() != 1
        || only.unit.chain != target.chain
        || only.unit == target
    {
        return None;
    }
    let ratio = BigRational::new(only.unit.size.into(), target.size.into());
    Some(if ratio >= BigRational::one() {
        format!("{}*{}", written(&only.value), written(&ratio))
    } else {
        format!("{}/{}", written(&only.value), written(&ratio.recip()))
    })
}

fn written(value: &BigRational) -> String {
    // Con punto decimal y sin puntos de miles: es lo que lee el modelo y lo que entra en la cuenta.
    format_number(&Number::Exact(value.clone()), 6)
        .replace('.', "")
        .replace(',', ".")
}

fn spoken(value: &BigRational) -> String {
    format_number(&Number::Exact(value.clone()), 6)
}

fn amount(value: &BigRational, unit: Unit) -> String {
    let name = if value.is_one() {
        unit.singular
    } else {
        unit.plural
    };
    format!("{} {name}", written(value))
}

fn amount_spoken(value: &BigRational, unit: Unit) -> String {
    let name = if value.is_one() {
        unit.singular
    } else {
        unit.plural
    };
    format!("{} {name}", spoken(value))
}

fn convert(value: &BigRational, from: Unit, to: Unit) -> BigRational {
    value * BigRational::new(from.size.into(), to.size.into())
}

static WORDS: LazyLock<[Regex; 4]> = LazyLock::new(|| {
    let unit = any_unit();
    [
        // «3 horas y media», «1.5 años y medio» no existe: el número va entero.
        Regex::new(&format!(r"(?i)\b(\d+)\s+({unit})\s+y\s+medi[oa]\b")).expect("fija"),
        // «un año y medio», «una hora y media».
        Regex::new(&format!(r"(?i)\b(?:un|una)\s+({unit})\s+y\s+medi[oa]\b")).expect("fija"),
        // «media hora», «medio kilo».
        Regex::new(&format!(r"(?i)\bmedi[oa]\s+({unit})\b")).expect("fija"),
        // «en un año», «durante una semana»: con la preposición, para no tocar «un día fui al cine».
        Regex::new(&format!(r"(?i)\b(en|durante)\s+(?:un|una)\s+({unit})\b")).expect("fija"),
    ]
});

/// Las cantidades dichas en palabras, con cifras: «3 horas y media» → «3.5 horas».
fn in_figures(text: &str) -> String {
    let out = WORDS[0].replace_all(text, |found: &regex::Captures<'_>| {
        match (rational(&found[1]), unit_named(&found[2])) {
            (Some(value), Some(unit)) => amount(&(value + half()), unit),
            _ => found[0].to_string(),
        }
    });
    let out = WORDS[1].replace_all(&out, |found: &regex::Captures<'_>| {
        match unit_named(&found[1]) {
            Some(unit) => amount(&BigRational::new(3.into(), 2.into()), unit),
            None => found[0].to_string(),
        }
    });
    let out = WORDS[2].replace_all(&out, |found: &regex::Captures<'_>| {
        match unit_named(&found[1]) {
            Some(unit) => amount(&half(), unit),
            None => found[0].to_string(),
        }
    });
    WORDS[3]
        .replace_all(&out, |found: &regex::Captures<'_>| {
            match unit_named(&found[2]) {
                Some(unit) => format!("{} {}", &found[1], amount(&BigRational::one(), unit)),
                None => found[0].to_string(),
            }
        })
        .into_owned()
}

static QUANTITY: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(&format!(r"(?i)(\d+(?:\.\d+)?)\s*({})\b", any_unit())).expect("fija")
});
/// «por día», «al mes», «cada semana», «la hora», «el kilo»: la unidad de una tasa. El artículo
/// solo vale pegado a un precio o después de «cuesta»: «la hora» suelta puede ser la del reloj.
static RATE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(&format!(
        r"(?i)(?:\b(?:por|x|al|a\s+la|cada)\s+|(?:\d\s+|\b(?:cuesta|sale|vale|cobro|cobra|pago|paga|est[aá])\s+)(?:el|la)\s+)({})\b",
        any_unit()
    ))
    .expect("fija")
});
static RATE_AFTER_QUANTITY: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?i)^\s*(?:por|x|al|a\s+la|cada)\s").expect("fija"));
/// Días de trabajo o de la semana nombrados: una semana ahí no vale 7 días de lo que se cuenta.
static WORKING_DAYS: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?i)\b(?:lunes|martes|mi[eé]rcoles|jueves|viernes|s[aá]bados?|domingos?|h[aá]biles|laborables|fin(?:es)?\s+de\s+semana|d[ií]as?\s+de\s+semana)\b")
        .expect("fija")
});
static EVERY_BEFORE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?i)\bcada\s+$").expect("fija"));
static TARGET: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(&format!(r"(?i)\bcu[aá]nt[oa]s\s+({})\b", any_unit())).expect("fija")
});

fn quantities(text: &str) -> Vec<Quantity> {
    QUANTITY
        .captures_iter(text)
        .filter_map(|found| {
            let whole = found.get(0)?;
            Some(Quantity {
                start: whole.start(),
                end: whole.end(),
                value: rational(&found[1])?,
                unit: unit_named(&found[2])?,
                rate_numerator: RATE_AFTER_QUANTITY.is_match(&text[whole.end()..]),
                interval: EVERY_BEFORE.is_match(&text[..whole.start()]),
            })
        })
        .collect()
}

/// «12.000 mensuales», «un sueldo anual»: la tasa dicha con un adjetivo.
static RATE_WORD: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?i)\b(diari[oa]s?|semanal(?:es)?|quincenal(?:es)?|mensual(?:es)?|bimestral(?:es)?|trimestral(?:es)?|semestral(?:es)?|anual(?:es)?)\b")
        .expect("fija")
});

fn unit_of_rate_word(word: &str) -> Option<Unit> {
    let word = word.to_lowercase();
    let name = [
        ("diari", "día"),
        ("semanal", "semana"),
        ("quincenal", "quincena"),
        ("mensual", "mes"),
        ("bimestral", "bimestre"),
        ("trimestral", "trimestre"),
        ("semestral", "semestre"),
        ("anual", "año"),
    ]
    .into_iter()
    .find(|(stem, _)| word.starts_with(stem))?
    .1;
    unit_named(name)
}

/// Las unidades de las tasas de una magnitud: «por día», «la hora», «mensuales» y los «cada 8 horas».
fn rate_units(text: &str, all: &[Quantity], chain: Chain) -> Vec<Unit> {
    let mut found: Vec<Unit> = RATE
        .captures_iter(text)
        .filter_map(|rate| unit_named(&rate[1]))
        .chain(
            RATE_WORD
                .captures_iter(text)
                .filter_map(|rate| unit_of_rate_word(&rate[1])),
        )
        .chain(all.iter().filter(|q| q.interval).map(|q| q.unit))
        .filter(|unit| unit.chain == chain)
        .collect();
    found.sort_by_key(|unit| unit.size);
    found.dedup();
    found
}

/// El número al que se refiere una tasa, justo antes de ella: «40000 de expensas» en «40000 de
/// expensas por mes». Hasta cuatro palabras en el medio y ningún signo.
static BOUND_NUMBER: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(\d+(?:\.\d+)?)((?:\s+[^\s\d,;:.?¿!()]+){0,4})\s*$").expect("fija")
});
/// Una palabra que corta: lo que sigue ya es otra cosa («tengo 3 hijos y pago por mes…»).
static JOINER: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?i)^(?:y|e|o|u|ni|pero|más|mas|menos)$").expect("fija"));

/// Una tasa escrita en el enunciado: su unidad, dónde está y, si lo tiene, el número que mide.
struct RateMention {
    start: usize,
    end: usize,
    unit: Unit,
    /// Dónde está y cuánto vale el número: «40000» en «40000 de expensas por mes».
    number: Option<(usize, usize, BigRational)>,
}

/// Las tasas de tiempo del enunciado, o `None` si alguna no se puede leer con seguridad (mide
/// otra unidad, como «8 horas por día», o viene con artículo, como «500 la hora»).
fn rate_mentions(text: &str) -> Option<Vec<RateMention>> {
    let by_marker = RATE.captures_iter(text).map(|found| {
        let whole = found.get(0)?;
        let unit = unit_named(&found[1])?;
        Some((
            whole.start(),
            whole.end(),
            unit,
            RATE_AFTER_QUANTITY.is_match(&format!(" {}", whole.as_str())),
        ))
    });
    let by_word = RATE_WORD.captures_iter(text).map(|found| {
        let whole = found.get(0)?;
        Some((
            whole.start(),
            whole.end(),
            unit_of_rate_word(&found[1])?,
            true,
        ))
    });
    let mut mentions = Vec::new();
    for found in by_marker.chain(by_word) {
        let (start, end, unit, readable) = found?;
        if !matches!(unit.chain, Chain::Clock | Chain::Calendar) {
            continue;
        }
        if !readable {
            return None;
        }
        let number = BOUND_NUMBER.captures(&text[..start]).and_then(|bound| {
            let digits = bound.get(1)?;
            let mut words = bound[2].split_whitespace();
            if words.clone().any(|word| JOINER.is_match(word)) {
                return None;
            }
            // «8 horas por día»: lo que mide ya tiene unidad. Se avisa con un número sin valor.
            let measured = words.next().and_then(unit_named).is_some();
            Some((
                digits.start(),
                digits.end(),
                (!measured).then(|| rational(digits.as_str()))?,
            ))
        });
        let number = match number {
            Some((_, _, None)) => return None,
            Some((from, to, Some(value))) => Some((from, to, value)),
            None => None,
        };
        mentions.push(RateMention {
            start,
            end,
            unit,
            number,
        });
    }
    Some(mentions)
}

fn exact(value: &BigRational) -> bool {
    rational(&written(value)).as_ref() == Some(value)
}

/// Dos pagos con períodos distintos, llevados al mismo: «40000 de expensas por mes y 25000 de luz
/// por bimestre. ¿Cuánto pago por año?» → «480000 de expensas por año y 150000 de luz por año».
///
/// El modelo chico suma las dos cifras como vienen o multiplica las dos por lo mismo (medido el
/// 29/11/2026: la única clase que quedaba fallando en los bancos a ciegas). Cambiar «40000 por
/// mes» por «480000 por año» es la misma tasa, así que el enunciado dice lo mismo.
///
/// El período común es el que pide la pregunta («por año», «en 2 años»); si no pide ninguno, el
/// más chico de los que haya y, si con ese no da exacto, el más grande. No se toca nada si alguna
/// tasa mide una unidad («8 horas por día, 5 días por semana»: ésas se multiplican entre sí), si
/// a menos de dos tasas se les encuentra el número, o si algo no da exacto.
fn same_period(text: &str) -> (String, Vec<String>) {
    let unchanged = || (text.to_string(), Vec::new());
    let all = quantities(text);
    let Some(mentions) = rate_mentions(text) else {
        return unchanged();
    };
    let mut notes = Vec::new();
    let mut edits: Vec<(usize, usize, String)> = Vec::new();
    for chain in [Chain::Clock, Chain::Calendar] {
        let of_chain = || mentions.iter().filter(move |m| m.unit.chain == chain);
        let mut priced: Vec<Unit> = of_chain()
            .filter(|m| m.number.is_some())
            .map(|m| m.unit)
            .collect();
        priced.sort_by_key(|unit| unit.size);
        priced.dedup();
        if priced.len() < 2 {
            continue;
        }
        // Lo que pide la pregunta: una tasa sin número («por año») o una duración («en 2 años»).
        let mut asked: Vec<Unit> = of_chain()
            .filter(|m| m.number.is_none())
            .map(|m| m.unit)
            .chain(
                all.iter()
                    .filter(|q| q.unit.chain == chain && !q.rate_numerator && !q.interval)
                    .map(|q| q.unit),
            )
            .collect();
        asked.sort_by_key(|unit| unit.size);
        asked.dedup();
        let candidates = match asked.as_slice() {
            [] => vec![priced[0], priced[priced.len() - 1]],
            [one] => vec![*one],
            _ => continue,
        };
        let fits = |to: &Unit| {
            of_chain()
                .filter_map(|m| {
                    m.number
                        .as_ref()
                        .map(|(_, _, value)| convert_rate(value, m.unit, *to))
                })
                .all(|value| exact(&value))
        };
        let Some(to) = candidates.into_iter().find(fits) else {
            continue;
        };
        for mention in of_chain() {
            let Some((from, until, value)) = &mention.number else {
                continue;
            };
            if mention.unit == to {
                continue;
            }
            let converted = convert_rate(value, mention.unit, to);
            notes.push(format!(
                "{} por {} = {} por {}",
                spoken(value),
                mention.unit.singular,
                spoken(&converted),
                to.singular
            ));
            edits.push((*from, *until, written(&converted)));
            edits.push((mention.start, mention.end, format!("por {}", to.singular)));
        }
    }
    edits.sort_by_key(|(start, _, _)| std::cmp::Reverse(*start));
    let mut out = text.to_string();
    for (start, end, replacement) in edits {
        out.replace_range(start..end, &replacement);
    }
    (out, notes)
}

/// «entre las dos», «entre los tres», «entre ambos», «entre todos», dentro de la pregunta.
static AMONG: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(
        r"(?i)\bentre\s+(?:(?:las|los)\s+(?:dos|tres|cuatro|cinco|seis|\d+)|amb[oa]s|tod[oa]s)\b",
    )
    .expect("fija")
});
/// Señales de que de verdad se reparte algo: ahí «entre los dos» es una división.
static SHARED: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?i)\b(?:repart\w*|divid\w*|cada\s+un[oa]|por\s+cabeza|por\s+persona|a\s+medias|mitad(?:es)?|le\s+toca\w*|nos\s+toca\w*|me\s+toca\w*|compart\w*|promedio)\b")
        .expect("fija")
});

/// «¿Cuánto pago por año entre las dos?» → «¿Cuánto pago por año en total?».
///
/// El modelo chico lee ese «entre» como un reparto y divide por 2 una cuenta bien armada (medido el
/// 29/11/2026: 3 de 16 enunciados de dos pagos, y decírselo en la consigna no lo cambió). Sólo se
/// toca dentro de la pregunta y si en todo el enunciado nada habla de repartir.
fn total_wording(text: &str) -> String {
    let Some(question) = text.rfind('¿') else {
        return text.to_string();
    };
    if SHARED.is_match(text) {
        return text.to_string();
    }
    format!(
        "{}{}",
        &text[..question],
        AMONG.replace_all(&text[question..], "en total")
    )
}

/// Una tasa en otro período: 40000 por mes son 480000 por año (al revés que una cantidad).
fn convert_rate(value: &BigRational, from: Unit, to: Unit) -> BigRational {
    value * BigRational::new(to.size.into(), from.size.into())
}

/// El enunciado listo para que el modelo arme la cuenta. El texto tiene que venir con los números
/// en punto decimal (`calc::plain_numbers`).
pub fn normalize(text: &str) -> Normalized {
    let (text, mut notes) = same_period(&total_wording(&in_figures(text)));
    let target = TARGET
        .captures(&text)
        .and_then(|found| Some((found.get(1)?, unit_named(&found[1])?)));
    let all = quantities(&text);
    if let Some(direct) = target.and_then(|(_, unit)| direct_conversion(&text, &all, unit)) {
        return Normalized {
            text,
            notes,
            result: None,
            direct: Some(direct),
        };
    }
    // De atrás para adelante, así cambiar un pedazo no corre los que faltan.
    let mut edits: Vec<(usize, usize, String)> = Vec::new();
    let standalone: Vec<&Quantity> = all
        .iter()
        .filter(|q| !q.rate_numerator && !q.interval)
        .collect();
    for quantity in &standalone {
        let chain = quantity.unit.chain;
        let rates = rate_units(&text, &all, chain);
        let timed = matches!(chain, Chain::Clock | Chain::Calendar);
        let alone = standalone.iter().filter(|q| q.unit.chain == chain).count() == 1;
        let asked = target
            .map(|(_, unit)| unit)
            .filter(|unit| unit.chain == chain);
        // 1. A la unidad de la tasa, si hay una sola. En el tiempo sólo lo más grueso (lo más fino
        //    mide otra cosa) y sólo si es la única cantidad suelta de tiempo: con otra («trabajo 8
        //    horas… en 4 semanas, a 5.000 la hora») esa duración multiplica otra cosa. Con dos
        //    tasas («8 horas por día, 5 días por semana») no se toca nada.
        let to_rate = (rates.len() == 1).then(|| rates[0]).filter(|rate| {
            *rate != quantity.unit
                && (!timed || (quantity.unit.size > rate.size && alone))
                // «9 horas por día de lunes a sábado… en 2 semanas»: esas semanas no son de 7 días.
                && !(chain == Chain::Clock && WORKING_DAYS.is_match(&text))
        });
        // 2. A la unidad que pide la pregunta. En el tiempo, sólo lo más fino que lo pedido
        //    («clases de 90 minutos», «¿cuántas horas?»): lo más grueso es una duración que
        //    multiplica algo («8 horas de lunes a viernes… ¿cuántas horas en 4 semanas?»). En
        //    peso, volumen y largo, sin tasa, todo va a lo pedido («2 km y 500 m, ¿cuántos metros?»).
        let to_target = asked.filter(|unit| {
            *unit != quantity.unit
                && rates.len() <= 1
                && (quantity.unit.size < unit.size || (!timed && rates.is_empty()))
        });
        // 3. Sin tasa ni unidad pedida, las cantidades sueltas van a la más chica que haya («una
        //    soga de 3 metros… pedazos de 25 cm», «tengo 2 horas y cada tarea lleva 15 minutos»).
        let to_smallest = (rates.is_empty() && asked.is_none())
            .then(|| {
                standalone
                    .iter()
                    .filter(|q| q.unit.chain == chain)
                    .map(|q| q.unit)
                    .min_by_key(|unit| unit.size)
            })
            .flatten()
            .filter(|unit| *unit != quantity.unit);
        let Some(to) = to_rate.or(to_target).or(to_smallest) else {
            continue;
        };
        let value = convert(&quantity.value, quantity.unit, to);
        // Sólo si se escribe exacta: «40 minutos» no pasa a «0.666667 horas».
        if rational(&written(&value)).as_ref() != Some(&value) {
            continue;
        }
        notes.push(format!(
            "{} = {}",
            amount_spoken(&quantity.value, quantity.unit),
            amount_spoken(&value, to)
        ));
        edits.push((quantity.start, quantity.end, amount(&value, to)));
    }
    // 4. La pregunta pide una unidad y lo que hay de esa magnitud es una tasa en otra: la pregunta
    //    se hace en la unidad de la tasa y el resultado se convierte después. Vale para lo que la
    //    tasa mide («300 g por día… ¿cuántos kilos?») y, si no hay ninguna cantidad suelta, para
    //    su período («500 litros por hora… ¿cuántos días tarda?»).
    let mut result = None;
    if let Some((span, unit)) = target {
        let mut measured: Vec<Unit> = all
            .iter()
            .filter(|q| q.rate_numerator && q.unit.chain == unit.chain)
            .map(|q| q.unit)
            .collect();
        measured.sort_by_key(|unit| unit.size);
        measured.dedup();
        let rates = rate_units(&text, &all, unit.chain);
        let none_loose = !standalone.iter().any(|q| q.unit.chain == unit.chain);
        let from = match (measured.as_slice(), rates.as_slice()) {
            ([one], _) if *one != unit => Some(*one),
            ([], [one]) if *one != unit && none_loose => Some(*one),
            _ => None,
        };
        if let Some(from) = from {
            let ratio = BigRational::new(unit.size.into(), from.size.into());
            let (op, by) = if ratio >= BigRational::one() {
                ("/", ratio)
            } else {
                ("*", ratio.recip())
            };
            // «¿Cuántos horas…?»: la concordancia la arregla `agreement`, más abajo.
            edits.push((span.start(), span.end(), from.plural.to_string()));
            notes.push(format!(
                "la cuenta sale en {} y se pasa a {}",
                from.plural, unit.plural
            ));
            result = Some(ResultConversion {
                op,
                by: written(&by),
                from: from.plural.to_string(),
                to: unit.plural.to_string(),
            });
        }
    }
    edits.sort_by_key(|(start, _, _)| std::cmp::Reverse(*start));
    let mut out = text.clone();
    for (start, end, replacement) in edits {
        out.replace_range(start..end, &replacement);
    }
    Normalized {
        text: agreement(&out),
        notes,
        result,
        direct: None,
    }
}

/// «¿Cuántos horas…?» → «¿Cuántas horas…?», después de cambiar la unidad de la pregunta.
fn agreement(text: &str) -> String {
    TARGET
        .replace_all(text, |found: &regex::Captures<'_>| {
            let Some(unit) = unit_named(&found[1]) else {
                return found[0].to_string();
            };
            let whole = &found[0];
            let (lead, rest) = whole.split_at(whole.len() - found[1].len());
            let lead = lead.trim_end();
            let fixed = if unit.feminine {
                lead.strip_suffix("os").map(|stem| format!("{stem}as"))
            } else {
                lead.strip_suffix("as").map(|stem| format!("{stem}os"))
            };
            format!("{} {rest}", fixed.unwrap_or_else(|| lead.to_string()))
        })
        .into_owned()
}

impl ResultConversion {
    /// El factor como número, para quien quiera aplicarlo sin pasar por la calculadora.
    pub fn factor(&self) -> Option<f64> {
        rational(&self.by).filter(|by| !by.is_zero())?.to_f64()
    }
}

#[cfg(test)]
#[path = "statement_tests.rs"]
mod tests;
