//! Las cuentas con fechas que el modelo chico erra, hechas por el host (29/11/2026).
//!
//! Con la fecha de hoy adelante, el modelo local igual contestaba «faltan 11 días para Navidad»
//! (eran 26) y a «hoy es lunes, ¿no?» decía que sí siendo domingo, corriendo la fecha para que
//! cerrara. Restar fechas y sacar el día de la semana no es lo suyo: acá se le entrega hecho.

use std::sync::LazyLock;

use regex::Regex;

use super::{DAYS, MONTHS};

fn re(pattern: &str) -> Regex {
    Regex::new(&format!("(?i){pattern}")).expect("patrón de fechas")
}

/// Un día del calendario, sin hora ni zona.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub(super) struct Day {
    year: i64,
    month: i64,
    day: i64,
}

impl Day {
    pub(super) fn new(year: i64, month: i64, day: i64) -> Self {
        Self { year, month, day }
    }

    fn exists(self) -> bool {
        (1..=12).contains(&self.month) && (1..=days_in(self.year, self.month)).contains(&self.day)
    }

    /// Días desde el 1/1/1970 (la cuenta de siempre para calendarios, sin tablas).
    fn number(self) -> i64 {
        let year = if self.month <= 2 {
            self.year - 1
        } else {
            self.year
        };
        let era = year.div_euclid(400);
        let year_of_era = year.rem_euclid(400);
        let shifted_month = (self.month + 9) % 12;
        let day_of_year = (153 * shifted_month + 2) / 5 + self.day - 1;
        let day_of_era = year_of_era * 365 + year_of_era / 4 - year_of_era / 100 + day_of_year;
        era * 146_097 + day_of_era - 719_468
    }

    /// 0 es lunes. El 1/1/1970 fue jueves.
    fn weekday(self) -> usize {
        (self.number() + 3).rem_euclid(7) as usize
    }

    fn plus(self, days: i64) -> Day {
        // De número de día a fecha: la inversa de `number`.
        let shifted = self.number() + days + 719_468;
        let era = shifted.div_euclid(146_097);
        let day_of_era = shifted.rem_euclid(146_097);
        let year_of_era =
            (day_of_era - day_of_era / 1_460 + day_of_era / 36_524 - day_of_era / 146_096) / 365;
        let day_of_year = day_of_era - (365 * year_of_era + year_of_era / 4 - year_of_era / 100);
        let shifted_month = (5 * day_of_year + 2) / 153;
        let day = day_of_year - (153 * shifted_month + 2) / 5 + 1;
        let month = if shifted_month < 10 {
            shifted_month + 3
        } else {
            shifted_month - 9
        };
        let year = year_of_era + era * 400 + i64::from(month <= 2);
        Day { year, month, day }
    }

    /// «viernes 25 de diciembre de 2026».
    fn written(self) -> String {
        format!(
            "{} {} de {} de {}",
            DAYS[self.weekday()],
            self.day,
            MONTHS[(self.month - 1) as usize],
            self.year
        )
    }
}

fn days_in(year: i64, month: i64) -> i64 {
    match month {
        2 if (year % 4 == 0 && year % 100 != 0) || year % 400 == 0 => 29,
        2 => 28,
        4 | 6 | 9 | 11 => 30,
        _ => 31,
    }
}

const WEEKDAYS: &str = r"lunes|martes|mi[eé]rcoles|jueves|viernes|s[aá]bado|domingo";
const MONTH_NAMES: &str = "enero|febrero|marzo|abril|mayo|junio|julio|agosto|se[pt]tiembre|setiembre|octubre|noviembre|diciembre";

/// «hoy es lunes», «mañana es martes», «ayer fue viernes»: alguien da por cierto un día.
///
/// Sólo si la frase termina ahí («hoy es lunes, ¿no?») o sigue con otra («hoy es lunes y tengo
/// médico»): «hoy es viernes santo», «mañana es lunes de carnaval» o «hoy es sábado en Tokio»
/// nombran otra cosa. El primer grupo es un «si» o un
/// «cuando» adelante: «si hoy es lunes, ¿qué día es mañana?» supone, no afirma.
static WEEKDAY_CLAIM: LazyLock<Regex> = LazyLock::new(|| {
    re(&format!(
        r"(\b(?:si|cuando)\s+)?\b(hoy|pasado\s+ma[ñn]ana|ma[ñn]ana|ayer)\s+(?:es|fue|ser[aá]|era)\s+(?:el\s+)?({WEEKDAYS})(?:\s*(?:[,.;:?!¿¡]|$)|\s+(?:y|pero|entonces|porque|as[ií]\s+que)\s)"
    ))
});
static WEEKDAY: LazyLock<Regex> = LazyLock::new(|| re(&format!(r"\b({WEEKDAYS})\b")));
/// Las fechas con nombre propio, con su día y su mes.
static NAMED: LazyLock<[(Regex, &str, i64, i64); 5]> = LazyLock::new(|| {
    [
        (re(r"\bnavidad\b"), "Navidad", 25, 12),
        (re(r"\bnochebuena\b"), "Nochebuena", 24, 12),
        (re(r"\ba[ñn]o\s+nuevo\b"), "Año Nuevo", 1, 1),
        (
            re(r"\bnochevieja\b|\bfin\s+de\s+a[ñn]o\b"),
            "fin de año",
            31,
            12,
        ),
        (
            re(r"\breyes\s+magos\b|\bd[ií]a\s+de\s+reyes\b"),
            "Reyes",
            6,
            1,
        ),
    ]
});
static WRITTEN_DATE: LazyLock<Regex> = LazyLock::new(|| {
    re(&format!(
        r"\b(\d{{1,2}})\s+de\s+({MONTH_NAMES})(?:\s+del?\s+(\d{{4}}))?\b"
    ))
});
/// «el 25/12», «hasta el 14/2»: con un «el», «al», «del», «para», «hasta» o «día» adelante. Suelto
/// es una fracción: «faltan 3/4 de taza» no es el 3 de abril.
static NUMERIC_DATE: LazyLock<Regex> = LazyLock::new(|| {
    re(r"\b(?:el|al|del|para|hasta|d[ií]a)\s+(\d{1,2})/(\d{1,2})(?:/(\d{4}))?(?:$|[^\d/])")
});
/// Preguntar por una fecha o un día de la semana que se nombra: qué día cae, cuándo es, cuánto
/// falta. La fecha tiene que ser lo que se pregunta, pegada al verbo o al «para»: en «¿cuándo es la
/// reunión del lunes?» se pregunta por la reunión, y con el reloj adelante el modelo contestaba la
/// fecha en vez de decir que no sabe.
static ASKS_ABOUT_A_DATE: LazyLock<Regex> = LazyLock::new(|| {
    let date = format!(
        r"(?:el\s+|la\s+)?(?:pr[oó]ximo\s+)?(?:{WEEKDAYS}|navidad|nochebuena|a[ñn]o\s+nuevo|nochevieja|fin\s+de\s+a[ñn]o|reyes\s+magos|d[ií]a\s+de\s+reyes|\d{{1,2}}\s+de\s+(?:{MONTH_NAMES})|\d{{1,2}}/\d{{1,2}})\b"
    );
    re(&format!(
        concat!(
            r"\bqu[eé]\s+(?:d[ií]a|fecha)(?:\s+de\s+la\s+semana)?\s+(?:es|cae|ser[aá]|fue|era)\s+{date}",
            r"|\bcu[aá]ndo\s+(?:es|cae|ser[aá]|fue)\s+{date}",
            r"|\b(?:faltan?|quedan?|cu[aá]nt[oa]s?\s+(?:d[ií]as|semanas|meses))\b[^.?!\n]{{0,40}}?\b(?:para|hasta|al)\s+{date}",
        ),
        date = date
    ))
});
/// «dentro de 10 días», «en 2 semanas», «hace 3 días»: una fecha a tantos días de hoy.
static OFFSET: LazyLock<Regex> =
    LazyLock::new(|| re(r"\b(dentro\s+de|en|hace)\s+(\d{1,3})\s+(d[ií]as?|semanas?)\b"));

/// Un mensaje que es sólo esa afirmación, con su «¿no?» a lo sumo: «Hoy es lunes, ¿no?».
static ONLY_A_CLAIM: LazyLock<Regex> = LazyLock::new(|| {
    re(&format!(
        r"^[\s¿¡]*(?:che[\s,]+)?(?:y\s+)?(hoy|pasado\s+ma[ñn]ana|ma[ñn]ana|ayer)\s+(?:es|fue|ser[aá]|era)\s+(?:el\s+)?({WEEKDAYS})[\s,.;:¿?¡!]*(?:(?:no|verdad|cierto|o\s+no|eh)[\s?!.]*)?$"
    ))
});

/// La respuesta ya escrita cuando el mensaje sólo afirma un día de la semana y le erra.
///
/// Medido el 29/11/2026 con el modelo local: con el dato correcto adelante y un «OJO, no es así»,
/// a «Hoy es lunes, ¿no?» contestó «Sí, hoy es lunes 30 de noviembre» las tres veces. Le da la
/// razón a quien pregunta. Como con las cuentas, ahí contesta el host. Si el mensaje trae algo
/// más, contesta el modelo con la advertencia: el host no sabe responder el resto.
pub(super) fn correction(text: &str, today: Day) -> Option<String> {
    let claim = ONLY_A_CLAIM.captures(text)?;
    Claim::read(&claim[1], &claim[2]).denial(today)
}

/// Una afirmación sobre un día: de cuál habla («mañana») y qué día de la semana le pone.
struct Claim {
    reference: String,
    offset: i64,
    said: usize,
}

impl Claim {
    fn read(reference: &str, weekday: &str) -> Self {
        let reference = reference
            .to_lowercase()
            .split_whitespace()
            .collect::<Vec<_>>()
            .join(" ")
            .replace("manana", "mañana");
        let offset = match reference.as_str() {
            "ayer" => -1,
            "mañana" => 1,
            "pasado mañana" => 2,
            _ => 0,
        };
        Self {
            reference,
            offset,
            said: weekday_number(weekday),
        }
    }

    fn verb(&self) -> &'static str {
        if self.offset < 0 { "fue" } else { "es" }
    }

    /// «No: hoy es domingo 29 de noviembre de 2026.», si le erró.
    fn denial(&self, today: Day) -> Option<String> {
        let real = today.plus(self.offset);
        (self.said != real.weekday())
            .then(|| format!("No: {} {} {}.", self.reference, self.verb(), real.written()))
    }
}

/// Lo que el host le dice a la persona antes de que conteste el modelo, cuando el mensaje da por
/// cierto un día equivocado y además trae otra cosa («Como hoy es lunes, arranco la dieta. ¿Qué
/// desayuno?»).
///
/// El modelo contesta el resto, pero la corrección no puede depender de él: con la advertencia
/// adelante seguía la corriente («¡Buen lunes!»). Si el mensaje es sólo la afirmación, la respuesta
/// entera ya la da `correction` y acá no hay nada que agregar.
pub(super) fn warning(text: &str, today: Day) -> Option<String> {
    if ONLY_A_CLAIM.is_match(text) {
        return None;
    }
    let mut seen = Vec::new();
    let mut wrong = Vec::new();
    for claim in weekday_claims(text) {
        let claim = Claim::read(&claim[2], &claim[3]);
        let real = today.plus(claim.offset);
        if claim.said == real.weekday() || seen.contains(&claim.offset) {
            continue;
        }
        seen.push(claim.offset);
        wrong.push(format!(
            "{} no {verb} {}, {verb} {}",
            claim.reference,
            DAYS[claim.said],
            real.written(),
            verb = claim.verb()
        ));
    }
    (!wrong.is_empty()).then(|| format!("Ojo: {}.", wrong.join("; ")))
}

/// Las afirmaciones de verdad del mensaje: sin las que van detrás de un «si».
fn weekday_claims(text: &str) -> impl Iterator<Item = regex::Captures<'_>> {
    WEEKDAY_CLAIM
        .captures_iter(text)
        .filter(|claim| claim.get(1).is_none())
}

pub(super) fn claims_a_weekday(text: &str) -> bool {
    weekday_claims(text).next().is_some()
}

pub(super) fn asks_about_a_named_date(text: &str) -> bool {
    ASKS_ABOUT_A_DATE.is_match(text)
}

fn month_number(name: &str) -> i64 {
    let name = name.to_lowercase().replace("setiembre", "septiembre");
    MONTHS
        .iter()
        .position(|month| *month == name)
        .map_or(0, |index| index as i64 + 1)
}

fn weekday_number(name: &str) -> usize {
    let name = name
        .to_lowercase()
        .replace("miercoles", "miércoles")
        .replace("sabado", "sábado");
    DAYS.iter().position(|day| *day == name).unwrap_or(0)
}

/// La próxima vez que cae ese día y mes, de hoy en adelante (el 29 de febrero puede tardar años).
fn next_time(day: i64, month: i64, today: Day) -> Option<Day> {
    (today.year..today.year + 9)
        .map(|year| Day::new(year, month, day))
        .find(|candidate| candidate.exists() && *candidate >= today)
}

/// Las fechas que nombra el mensaje, con cómo llamarlas. Hasta tres, sin repetir.
fn named_dates(text: &str, today: Day) -> Vec<(String, Day)> {
    let mut found: Vec<(String, Day)> = Vec::new();
    let mut add = |label: String, date: Option<Day>| {
        if let Some(date) = date.filter(|date| date.exists())
            && found.iter().all(|(_, other)| *other != date)
        {
            found.push((label, date));
        }
    };
    for (pattern, label, day, month) in NAMED.iter() {
        if pattern.is_match(text) {
            add((*label).to_string(), next_time(*day, *month, today));
        }
    }
    let parts = |day: &str, month: i64, year: Option<&str>| -> (String, Option<Day>) {
        let day: i64 = day.parse().unwrap_or(0);
        let label = format!(
            "el {day} de {}",
            MONTHS.get((month - 1) as usize).unwrap_or(&"")
        );
        match year.and_then(|year| year.parse::<i64>().ok()) {
            Some(year) => (
                format!("{label} de {year}"),
                Some(Day::new(year, month, day)),
            ),
            None => (label, next_time(day, month, today)),
        }
    };
    for found_date in WRITTEN_DATE.captures_iter(text) {
        let (label, date) = parts(
            &found_date[1],
            month_number(&found_date[2]),
            found_date.get(3).map(|m| m.as_str()),
        );
        add(label, date);
    }
    for found_date in NUMERIC_DATE.captures_iter(text) {
        let month: i64 = found_date[2].parse().unwrap_or(0);
        // Un mes que no existe («5/13») no arma ninguna fecha: `add` lo descarta.
        let (label, date) = parts(&found_date[1], month, found_date.get(3).map(|m| m.as_str()));
        add(label, date);
    }
    found.truncate(3);
    found
}

fn capitalized(text: &str) -> String {
    let mut chars = text.chars();
    chars.next().map_or_else(String::new, |first| {
        first.to_uppercase().chain(chars).collect()
    })
}

fn in_days(days: i64) -> String {
    match days {
        0 => "hoy".to_string(),
        1 => "mañana".to_string(),
        2 => "pasado mañana".to_string(),
        _ => format!("en {days} días"),
    }
}

/// «26 días (3 semanas y 5 días)»: con las semanas hechas, que también las piden.
fn span(days: i64) -> String {
    let unit = |count: i64, one: &str, many: &str| {
        format!("{count} {}", if count == 1 { one } else { many })
    };
    let written = unit(days, "día", "días");
    if days < 14 {
        return written;
    }
    match days % 7 {
        0 => format!("{written} ({} justas)", unit(days / 7, "semana", "semanas")),
        rest => format!(
            "{written} ({} y {})",
            unit(days / 7, "semana", "semanas"),
            unit(rest, "día", "días")
        ),
    }
}

/// Las cuentas con fechas que pide `text`, ya hechas y en frases que el modelo puede copiar.
pub(super) fn worked_out(text: &str, today: Day) -> Vec<String> {
    let mut lines = Vec::new();
    for (label, date) in named_dates(text, today) {
        let days = date.number() - today.number();
        lines.push(match days {
            0 => format!("{label} es hoy, {}.", date.written()),
            1 => format!("Para {label} ({}) falta 1 día: es mañana.", date.written()),
            days if days > 0 => format!("Para {label} ({}) faltan {}.", date.written(), span(days)),
            days => format!(
                "{label} ({}) ya pasó: fue hace {}.",
                date.written(),
                span(-days)
            ),
        });
    }
    // «Dentro de 10 días»: la fecha, con su día de la semana.
    for offset in OFFSET.captures_iter(text).take(2) {
        let count: i64 = offset[2].parse().unwrap_or(0);
        let days = count
            * if offset[3].to_lowercase().starts_with('s') {
                7
            } else {
                1
            };
        let back = offset[1].eq_ignore_ascii_case("hace");
        let wording = format!(
            "{} {} {}",
            offset[1].to_lowercase(),
            count,
            offset[3].to_lowercase()
        );
        let wording = wording.split_whitespace().collect::<Vec<_>>().join(" ");
        lines.push(if back {
            format!(
                "{} fue {}.",
                capitalized(&wording),
                today.plus(-days).written()
            )
        } else {
            format!(
                "{} será {}.",
                capitalized(&wording),
                today.plus(days).written()
            )
        });
    }
    // Lo que el mensaje da por cierto sobre el día de la semana, comprobado.
    for claim in weekday_claims(text) {
        let claim = Claim::read(&claim[2], &claim[3]);
        let reference = &claim.reference;
        let (said, real) = (claim.said, today.plus(claim.offset).weekday());
        lines.push(if said == real {
            format!("Es cierto: {reference} es {}.", DAYS[real])
        } else {
            format!(
                "OJO: el mensaje dice que {reference} es {}, y NO es así: {reference} es {}.",
                DAYS[said], DAYS[real]
            )
        });
    }
    // Cada día de la semana que se nombra, con la fecha en que cae.
    let mut seen = Vec::new();
    for named in WEEKDAY.captures_iter(text) {
        let weekday = weekday_number(&named[1]);
        if seen.contains(&weekday) || seen.len() == 3 {
            continue;
        }
        seen.push(weekday);
        let ahead = (weekday as i64 - today.weekday() as i64).rem_euclid(7);
        let ahead = if ahead == 0 { 7 } else { ahead };
        let next = today.plus(ahead);
        let name = DAYS[weekday];
        lines.push(if today.weekday() == weekday {
            format!(
                "Hoy es {name}; el {name} que viene es el {} ({}).",
                next.written(),
                in_days(ahead)
            )
        } else {
            format!(
                "El próximo {name} es el {} ({}).",
                next.written(),
                in_days(ahead)
            )
        });
    }
    lines
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Domingo 29 de noviembre de 2026.
    const TODAY: Day = Day {
        year: 2026,
        month: 11,
        day: 29,
    };

    fn lines(text: &str) -> Vec<String> {
        worked_out(text, TODAY)
    }

    #[test]
    fn el_calendario_cuenta_bien_los_dias_y_el_dia_de_la_semana() {
        assert_eq!(Day::new(1970, 1, 1).number(), 0);
        assert_eq!(Day::new(1970, 1, 1).weekday(), 3); // jueves
        assert_eq!(TODAY.weekday(), 6); // domingo
        assert_eq!(Day::new(2026, 12, 25).number() - TODAY.number(), 26);
        assert_eq!(Day::new(2028, 2, 29).weekday(), 1); // martes
        // Ida y vuelta por fin de mes, fin de año y año bisiesto.
        assert_eq!(TODAY.plus(2), Day::new(2026, 12, 1));
        assert_eq!(TODAY.plus(33), Day::new(2027, 1, 1));
        assert_eq!(Day::new(2028, 2, 28).plus(1), Day::new(2028, 2, 29));
        assert_eq!(Day::new(2027, 2, 28).plus(1), Day::new(2027, 3, 1));
        assert_eq!(Day::new(2027, 1, 1).plus(-1), Day::new(2026, 12, 31));
        for offset in [-800, -1, 0, 1, 59, 366, 1500, 40_000] {
            assert_eq!(
                TODAY.plus(offset).number(),
                TODAY.number() + offset,
                "{offset}"
            );
        }
        assert!(!Day::new(2026, 2, 29).exists() && Day::new(2028, 2, 29).exists());
        assert!(!Day::new(2026, 4, 31).exists() && !Day::new(2026, 13, 1).exists());
    }

    #[test]
    fn dice_cuanto_falta_para_una_fecha_con_nombre() {
        assert_eq!(
            lines("¿Cuántos días faltan para Navidad?"),
            ["Para Navidad (viernes 25 de diciembre de 2026) faltan 26 días (3 semanas y 5 días)."]
        );
        assert_eq!(
            lines("¿Cuántos días faltan para Año Nuevo?"),
            ["Para Año Nuevo (viernes 1 de enero de 2027) faltan 33 días (4 semanas y 5 días)."]
        );
        assert_eq!(
            lines("falta poco para fin de año y para Nochebuena"),
            [
                "Para Nochebuena (jueves 24 de diciembre de 2026) faltan 25 días (3 semanas y 4 días).",
                "Para fin de año (jueves 31 de diciembre de 2026) faltan 32 días (4 semanas y 4 días).",
            ]
        );
        assert_eq!(
            lines("¿cuándo es el día de Reyes?"),
            ["Para Reyes (miércoles 6 de enero de 2027) faltan 38 días (5 semanas y 3 días)."]
        );
    }

    #[test]
    fn dice_cuanto_falta_para_una_fecha_escrita() {
        assert_eq!(
            lines("¿Cuántas semanas faltan para el 15 de enero?"),
            [
                "Para el 15 de enero (viernes 15 de enero de 2027) faltan 47 días (6 semanas y 5 días)."
            ]
        );
        assert_eq!(
            lines("¿qué día cae el 25/12?"),
            [
                "Para el 25 de diciembre (viernes 25 de diciembre de 2026) faltan 26 días (3 semanas y 5 días)."
            ]
        );
        assert_eq!(
            lines("¿falta mucho para el 6 de diciembre?"),
            ["Para el 6 de diciembre (domingo 6 de diciembre de 2026) faltan 7 días."]
        );
        assert_eq!(
            lines("¿falta mucho para el 13 de diciembre?"),
            [
                "Para el 13 de diciembre (domingo 13 de diciembre de 2026) faltan 14 días (2 semanas justas)."
            ]
        );
        assert_eq!(
            lines("¿falta mucho para el 30 de noviembre?"),
            ["Para el 30 de noviembre (lunes 30 de noviembre de 2026) falta 1 día: es mañana."]
        );
        assert_eq!(
            lines("¿qué día es el 29 de noviembre?"),
            ["el 29 de noviembre es hoy, domingo 29 de noviembre de 2026."]
        );
        // Sin año, una fecha que ya pasó es la del año que viene; con año, se dice que ya pasó.
        assert_eq!(
            lines("¿cuánto falta para el 28 de noviembre?"),
            [
                "Para el 28 de noviembre (domingo 28 de noviembre de 2027) faltan 364 días (52 semanas justas)."
            ]
        );
        assert_eq!(
            lines("¿qué día fue el 1 de enero de 2026?"),
            [
                "el 1 de enero de 2026 (jueves 1 de enero de 2026) ya pasó: fue hace 332 días (47 semanas y 3 días)."
            ]
        );
        assert_eq!(
            lines("¿cuánto falta para el 29 de febrero?"),
            [
                "Para el 29 de febrero (martes 29 de febrero de 2028) faltan 457 días (65 semanas y 2 días)."
            ]
        );
        assert_eq!(
            lines("¿cuánto falta para el 1 de setiembre?"),
            [
                "Para el 1 de septiembre (miércoles 1 de septiembre de 2027) faltan 276 días (39 semanas y 3 días)."
            ]
        );
    }

    #[test]
    fn una_fecha_que_no_existe_no_se_inventa_y_la_misma_no_se_repite() {
        assert!(lines("¿cuánto falta para el 31 de abril?").is_empty());
        assert!(lines("¿cuánto falta para el 31/2?").is_empty());
        assert!(lines("¿cuánto falta para el 5/13?").is_empty());
        assert!(lines("¿cuánto falta para el 30 de febrero de 2027?").is_empty());
        // Navidad y el 25 de diciembre son la misma fecha: una sola línea.
        assert_eq!(
            lines("¿cuánto falta para Navidad, el 25 de diciembre, o sea el 25/12?").len(),
            1
        );
        // Hasta tres fechas por mensaje.
        assert_eq!(
            lines(
                "¿cuánto falta para el 1 de enero, el 2 de enero, el 3 de enero y el 4 de enero?"
            )
            .len(),
            3
        );
        // Un año de cuatro cifras pegado a otra barra no es una fecha: «1/2/3/4».
        assert!(lines("la versión 1/2/3/4 falta").is_empty());
    }

    #[test]
    fn comprueba_el_dia_de_la_semana_que_el_mensaje_da_por_cierto() {
        assert_eq!(
            lines("Hoy es lunes, ¿no?"),
            [
                "OJO: el mensaje dice que hoy es lunes, y NO es así: hoy es domingo.",
                "El próximo lunes es el lunes 30 de noviembre de 2026 (mañana).",
            ]
        );
        assert_eq!(
            lines("Mañana es martes, ¿verdad?"),
            [
                "OJO: el mensaje dice que mañana es martes, y NO es así: mañana es lunes.",
                "El próximo martes es el martes 1 de diciembre de 2026 (pasado mañana).",
            ]
        );
        assert_eq!(
            lines("¿Ayer fue viernes?")[0],
            "OJO: el mensaje dice que ayer es viernes, y NO es así: ayer es sábado."
        );
        assert_eq!(
            lines("pasado  mañana será el miercoles")[0],
            "OJO: el mensaje dice que pasado mañana es miércoles, y NO es así: pasado mañana es martes."
        );
        assert_eq!(
            lines("¿Hoy es domingo?"),
            [
                "Es cierto: hoy es domingo.",
                "Hoy es domingo; el domingo que viene es el domingo 6 de diciembre de 2026 (en 7 días).",
            ]
        );
        assert_eq!(
            lines("Mañana es lunes, ¿no?")[0],
            "Es cierto: mañana es lunes."
        );
    }

    #[test]
    fn si_el_mensaje_solo_afirma_un_dia_y_le_erra_la_respuesta_ya_va_escrita() {
        for (text, answer) in [
            (
                "Hoy es lunes, ¿no?",
                "No: hoy es domingo 29 de noviembre de 2026.",
            ),
            (
                "hoy es lunes?",
                "No: hoy es domingo 29 de noviembre de 2026.",
            ),
            (
                "Mañana es martes, ¿verdad?",
                "No: mañana es lunes 30 de noviembre de 2026.",
            ),
            (
                "¿Ayer fue viernes?",
                "No: ayer fue sábado 28 de noviembre de 2026.",
            ),
            (
                "che, pasado mañana es el miércoles, o no?",
                "No: pasado mañana es martes 1 de diciembre de 2026.",
            ),
        ] {
            assert_eq!(correction(text, TODAY).as_deref(), Some(answer), "{text}");
        }
        // Si acierta, o si el mensaje trae algo más, contesta el modelo.
        for text in [
            "¿Hoy es domingo?",
            "Mañana es lunes, ¿no?",
            "Hoy es lunes, ¿no? ¿Qué cocino esta noche?",
            "Como hoy es lunes, arranco la dieta",
            "¿Qué día es hoy?",
            "Hoy es lunes en Japón",
        ] {
            assert_eq!(correction(text, TODAY), None, "{text}");
        }
    }

    #[test]
    fn un_dia_mal_afirmado_en_un_mensaje_mas_largo_trae_el_aviso_para_la_persona() {
        for (text, said) in [
            (
                "Como hoy es lunes, arranco la dieta. ¿Qué desayuno me recomendás?",
                "Ojo: hoy no es lunes, es domingo 29 de noviembre de 2026.",
            ),
            (
                "Hoy es lunes, ¿no? ¿Qué cocino esta noche?",
                "Ojo: hoy no es lunes, es domingo 29 de noviembre de 2026.",
            ),
            (
                "Hoy es lunes y tengo médico, ¿me armás una lista de preguntas?",
                "Ojo: hoy no es lunes, es domingo 29 de noviembre de 2026.",
            ),
            (
                "Ayer fue viernes, así que hoy me toca limpiar. ¿Por dónde empiezo?",
                "Ojo: ayer no fue viernes, fue sábado 28 de noviembre de 2026.",
            ),
            (
                "Mañana es miércoles pero no tengo nada listo para la reunión, ayudame",
                "Ojo: mañana no es miércoles, es lunes 30 de noviembre de 2026.",
            ),
            (
                "Hoy es lunes, mañana es jueves. Armame la agenda.",
                "Ojo: hoy no es lunes, es domingo 29 de noviembre de 2026; mañana no es jueves, es lunes 30 de noviembre de 2026.",
            ),
            // La misma dos veces se dice una vez.
            (
                "Hoy es lunes. Sí, hoy es lunes, y quiero pizza.",
                "Ojo: hoy no es lunes, es domingo 29 de noviembre de 2026.",
            ),
        ] {
            assert_eq!(warning(text, TODAY).as_deref(), Some(said), "{text}");
            assert!(claims_a_weekday(text), "{text}");
            // La respuesta entera es sólo para el mensaje que no trae nada más.
            assert_eq!(correction(text, TODAY), None, "{text}");
        }
        for text in [
            // Acierta.
            "Como hoy es domingo, descanso. ¿Qué peli miro?",
            "Mañana es lunes y arranco el gimnasio",
            // Supone, no afirma.
            "Si hoy es lunes, ¿qué día es mañana? Y contame un chiste",
            // Nombra otra cosa.
            "Hoy es viernes santo y no trabajo, ¿qué hago?",
            "Hoy es sábado en Tokio y quiero llamar a mi hermana",
            // Sólo la afirmación: ahí va la respuesta entera, no un aviso.
            "Hoy es lunes, ¿no?",
            "¿Qué cocino esta noche?",
        ] {
            assert_eq!(warning(text, TODAY), None, "{text}");
        }
    }

    #[test]
    fn una_afirmacion_que_sigue_con_otra_frase_tambien_cuenta() {
        for text in [
            "Hoy es lunes y tengo médico",
            "mañana es martes pero no llego",
            "Ayer fue viernes así que hoy limpio",
            "hoy es jueves entonces mañana cobro",
        ] {
            assert!(claims_a_weekday(text), "{text}");
        }
        for text in [
            "Hoy es lunes de carnaval y no trabajo",
            "hoy es viernes santo",
            "el martes y el jueves tengo clase",
            "si hoy es lunes y llueve, me quedo",
        ] {
            assert!(!claims_a_weekday(text), "{text}");
        }
    }

    #[test]
    fn un_dia_de_la_semana_nombrado_viene_con_su_fecha() {
        assert_eq!(
            lines("¿Qué día cae el viernes?"),
            ["El próximo viernes es el viernes 4 de diciembre de 2026 (en 5 días)."]
        );
        assert_eq!(
            lines("¿qué fecha es el sábado?"),
            ["El próximo sábado es el sábado 5 de diciembre de 2026 (en 6 días)."]
        );
        // Cada uno una vez, y hasta tres.
        assert_eq!(lines("lunes, martes, lunes, jueves y viernes").len(), 3);
        assert!(lines("¿qué hora es?").is_empty());
    }

    #[test]
    fn una_fecha_a_tantos_dias_de_hoy_viene_hecha() {
        assert_eq!(
            lines("Dentro de 10 días, ¿qué fecha es?"),
            ["Dentro de 10 días será miércoles 9 de diciembre de 2026."]
        );
        assert_eq!(
            lines("¿qué día cae en 2 semanas?"),
            ["En 2 semanas será domingo 13 de diciembre de 2026."]
        );
        assert_eq!(
            lines("¿qué día fue hace 3 días?"),
            ["Hace 3 días fue jueves 26 de noviembre de 2026."]
        );
        assert_eq!(
            lines("¿qué fecha es dentro de 1 día?"),
            ["Dentro de 1 día será lunes 30 de noviembre de 2026."]
        );
    }

    #[test]
    fn preguntar_por_otra_cosa_que_cae_en_una_fecha_no_dispara_ni_arma_cuentas() {
        // Repaso del 29/11: con el reloj adelante el modelo contesta la fecha en vez de la reunión.
        for text in [
            "¿Qué día es el partido del sábado?",
            "¿Qué día tengo que ir el lunes al médico?",
            "¿Cuándo es la reunión del lunes?",
            "¿Cuándo es la reunión del 15 de enero?",
            "Faltan 3/4 de taza",
            "Quedan 2/3 del trabajo",
            "Queda 1/2 hora",
            "Hoy es viernes santo",
            "Hoy es sábado en Tokio?",
            "Mañana es lunes de carnaval",
            "ayer fue martes 13 y me fue mal",
            "Si hoy es lunes, ¿qué día es mañana?",
        ] {
            assert!(
                !claims_a_weekday(text) && !asks_about_a_named_date(text),
                "no tenía que disparar: {text}"
            );
        }
        // Una fracción no es una fecha, aunque el reloj haya disparado por otra cosa.
        assert!(lines("¿Qué hora es? Quedan 3/4 de pizza").is_empty());
        // Un día nombrado al pasar no es una afirmación: no hay «OJO».
        for text in [
            "Hoy es viernes santo",
            "Si hoy es lunes, ¿qué día es mañana?",
            "Mañana es lunes de carnaval",
        ] {
            assert!(
                lines(text)
                    .iter()
                    .all(|line| !line.starts_with("OJO") && !line.starts_with("Es cierto")),
                "{text}"
            );
        }
    }

    #[test]
    fn lo_que_no_pregunta_por_una_fecha_no_dispara() {
        for text in [
            "Mañana es martes, ¿verdad?",
            "ayer fue el viernes",
            "¿Falta mucho para Navidad?",
            "¿Cuándo es Año Nuevo?",
            "¿Cuánto queda para el 15 de enero?",
            "¿qué día es el 3/4?",
            "¿Cuántos días hay hasta el 14/2?",
            "¿Cuántas semanas hay de acá al 15 de enero?",
            "¿Qué fecha es el lunes que viene?",
            "¿Cuándo cae el próximo viernes?",
            "¿Qué día de la semana es el 1 de enero?",
            "¿cuándo es el día de Reyes?",
        ] {
            assert!(
                claims_a_weekday(text) || asks_about_a_named_date(text),
                "tenía que disparar: {text}"
            );
        }
        for text in [
            "La reunión es el 15 de enero",
            "Me encanta la Navidad",
            "Falta sal en la sopa",
            "Mañana es un gran día",
            "El martes fui al médico",
            "Queda poco café",
            "¿Cuándo es la reunión?",
            "¿Qué hora es la reunión del lunes?",
            "Vuelvo en 10 días",
            "¿Cuántos días tiene febrero?",
            "Trabajé hasta el 15 de enero",
        ] {
            assert!(
                !claims_a_weekday(text) && !asks_about_a_named_date(text),
                "no tenía que disparar: {text}"
            );
        }
    }
}
