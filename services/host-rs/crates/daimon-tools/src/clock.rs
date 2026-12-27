//! El reloj de Daimon: qué día y qué hora es, sin que el modelo lo adivine (28/11/2026).
//!
//! A la charla principal nunca se le decía la fecha: a «¿qué día es hoy?» el modelo local
//! contestaba «no tengo acceso a información en tiempo real», y con una fecha relativa («¿qué día
//! cae el viernes?») inventaba. Cuando el mensaje pregunta por el tiempo, el host pone la fecha y
//! la hora de la casa y el modelo sólo las dice.
//!
//! No va en la consigna de cada turno a propósito: algo que cambia cada minuto, puesto al
//! principio, obliga al modelo a releer toda la charla (medido el 20/11).

use std::sync::LazyLock;

use jiff::{ToSpan, Zoned, tz::TimeZone};
use regex::Regex;
use serde::Serialize;

use crate::{Context, Detection};

mod dates;

pub const NAME: &str = "reloj";

const DAYS: [&str; 7] = [
    "lunes",
    "martes",
    "miércoles",
    "jueves",
    "viernes",
    "sábado",
    "domingo",
];
const MONTHS: [&str; 12] = [
    "enero",
    "febrero",
    "marzo",
    "abril",
    "mayo",
    "junio",
    "julio",
    "agosto",
    "septiembre",
    "octubre",
    "noviembre",
    "diciembre",
];

fn re(pattern: &str) -> Regex {
    Regex::new(&format!("(?i){pattern}")).expect("patrón del reloj")
}

/// Lo que sigue a «qué día es» cuando se pregunta por OTRA cosa («la reunión», «mi turno»): ahí
/// el reloj no va, que con la hora de la casa adelante el modelo la daba por la de la reunión.
static OF_SOMETHING: LazyLock<Regex> = LazyLock::new(|| {
    re(
        r"^\s+(?:el|la|los|las|un|una|mi|mis|tu|tus|su|sus|nuestr[oa]s?|est[ea]|es[ea]|aquel(?:la)?)\b",
    )
});

/// Preguntas por el ahora que valen sólo si después NO viene otra cosa (ver `OF_SOMETHING`).
/// El crate `regex` no tiene «mirar adelante», así que esa condición se comprueba aparte.
static ASKS_NOW_UNLESS_OF_SOMETHING: LazyLock<[Regex; 3]> = LazyLock::new(|| {
    [
        re(r"\bqu[eé]\s+(?:d[ií]a|fecha|hora|mes|a[ñn]o)\s+(?:es|era|fue|ser[aá])\b"),
        re(r"\bqu[eé]\s+hora\s+(?:es|son)\b"),
        re(r"\bhoy\s+es\b"),
    ]
});

/// Preguntas por el ahora: el día, la fecha, la hora, el mes, el año, o una fecha relativa a hoy.
static ASKS_NOW: LazyLock<Regex> = LazyLock::new(|| {
    re(concat!(
        r"\bqu[eé]\s+(?:d[ií]a|fecha|hora|mes|a[ñn]o)\s+(?:cae|tenemos|estamos)\b",
        r"|\bqu[eé]\s+hora\s*[?!.]*\s*$",
        r"|\b(?:a\s+)?(?:cu[aá]nto|qu[eé]\s+(?:d[ií]a|fecha))\s+estamos\b",
        r"|\ben\s+qu[eé]\s+(?:d[ií]a|mes|a[ñn]o|fecha)\s+estamos\b",
        r"|\b(?:fecha|d[ií]a|hora)\s+(?:de\s+hoy|actual|es\s+hoy)\b",
        r"|\bhoy\s+qu[eé]\s+d[ií]a\b",
        r"|\bcu[aá]nt[oa]s?\s+(?:d[ií]as|semanas|meses|horas)\s+(?:faltan|quedan|pasaron)\b",
        r"|\bwhat\s+(?:day|date|time)\s+is\s+it\b",
        r"|\bwhat(?:'s| is)\s+(?:the\s+)?(?:date|time)\b",
        r"|\btoday'?s\s+date\b",
    ))
});

/// Si `pattern` aparece en `text` sin que le siga «otra cosa». Se prueba cada aparición: en «¿qué
/// día es la fiesta? ¿y qué día es hoy?» la primera no vale y la segunda sí.
fn matches_unless_of_something(pattern: &Regex, text: &str) -> bool {
    let mut from = 0;
    while let Some(found) = pattern.find_at(text, from) {
        if !OF_SOMETHING.is_match(&text[found.end()..]) {
            return true;
        }
        // Se sigue desde el carácter siguiente al comienzo, sin partir uno de varios bytes.
        from = found.start()
            + text[found.start()..]
                .chars()
                .next()
                .map_or(1, char::len_utf8);
    }
    false
}

/// Si el mensaje pregunta por el día, la fecha o la hora de ahora, afirma qué día es («mañana es
/// martes, ¿verdad?») o pregunta cuánto falta para una fecha que nombra.
pub fn asks_time(text: &str) -> bool {
    ASKS_NOW.is_match(text)
        || ASKS_NOW_UNLESS_OF_SOMETHING
            .iter()
            .any(|pattern| matches_unless_of_something(pattern, text))
        || dates::claims_a_weekday(text)
        || dates::asks_about_a_named_date(text)
}

/// La fecha y la hora de la casa, dichas como las lee una persona.
#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct Facts {
    pub hoy: String,
    // El día de la semana de una fecha cercana el modelo chico lo saca mal de cabeza.
    #[serde(rename = "mañana")]
    pub manana: String,
    #[serde(rename = "pasado mañana")]
    pub pasado_manana: String,
    pub ayer: String,
    pub hora: String,
    pub fecha_iso: String,
    pub zona: String,
    /// Lo que el mensaje pide y sale de una cuenta con fechas: cuánto falta para una fecha que
    /// nombra, qué día de la semana es de verdad. El modelo chico esas cuentas las erra.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub cuentas: Vec<String>,
    /// La respuesta entera, ya escrita, cuando el host la sabe y el modelo la erra (ver
    /// `dates::correction`). Con esto el chat contesta sin pasar por el modelo.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub respuesta: Option<String>,
    /// Lo que el host le dice a la persona antes de la respuesta del modelo: la corrección de un
    /// día mal afirmado en un mensaje que además pide otra cosa (ver `dates::warning`).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub aviso: Option<String>,
}

fn day_label(local: &Zoned, offset: i64) -> String {
    // Un día de calendario, no 24 horas: con cambio de hora «mañana» sigue siendo mañana.
    let other = local
        .checked_add(offset.days())
        .unwrap_or_else(|_| local.clone());
    let weekday = usize::try_from(other.weekday().to_monday_zero_offset()).unwrap_or(0);
    let month = usize::try_from(other.month() - 1).unwrap_or(0);
    format!(
        "{} {} de {} de {}",
        DAYS[weekday],
        other.day(),
        MONTHS[month],
        other.year()
    )
}

/// Una zona que el sistema no conoce no rompe el reloj: queda en UTC y lo dice en `zona`.
pub fn now_facts(ctx: &Context) -> Facts {
    let (zone, name) = match TimeZone::get(&ctx.tz) {
        Ok(zone) => (zone, ctx.tz.clone()),
        Err(_) => (TimeZone::UTC, "UTC".to_string()),
    };
    let local = ctx.now.to_zoned(zone);
    Facts {
        hoy: day_label(&local, 0),
        manana: day_label(&local, 1),
        pasado_manana: day_label(&local, 2),
        ayer: day_label(&local, -1),
        hora: format!("{:02}:{:02}", local.hour(), local.minute()),
        fecha_iso: format!(
            "{:04}-{:02}-{:02}",
            local.year(),
            local.month(),
            local.day()
        ),
        zona: name,
        cuentas: Vec::new(),
        respuesta: None,
        aviso: None,
    }
}

/// Lo mismo, más las cuentas con fechas que pide `text` ya hechas.
pub fn facts_for(text: &str, ctx: &Context) -> Facts {
    let mut facts = now_facts(ctx);
    let zone = TimeZone::get(&ctx.tz).unwrap_or(TimeZone::UTC);
    let local = ctx.now.to_zoned(zone);
    let today = dates::Day::new(
        i64::from(local.year()),
        i64::from(local.month()),
        i64::from(local.day()),
    );
    facts.cuentas = dates::worked_out(text, today);
    facts.respuesta = dates::correction(text, today);
    facts.aviso = dates::warning(text, today);
    facts
}

/// Al modelo se le dice en palabras: con el JSON adelante lo copiaba tal cual en la respuesta.
pub fn say(facts: &Facts) -> String {
    format!(
        "Dato del reloj de la casa: hoy es {} y son las {} (zona {}). \
         Ayer fue {}, mañana es {} y pasado mañana es {}. {}\
         Usá esta fecha y esta hora para contestar, con tus palabras; no digas que no sabés qué día es.{}",
        facts.hoy,
        facts.hora,
        facts.zona,
        facts.ayer,
        facts.manana,
        facts.pasado_manana,
        // Las cuentas ya hechas van como dato firme: el modelo las copia, no las rehace.
        match facts.cuentas.is_empty() {
            true => String::new(),
            false => format!("Cuentas ya hechas, exactas: {} ", facts.cuentas.join(" ")),
        },
        // El aviso lo garantiza el host (lo escribe adelante y saca la copia, `said_first.py`).
        // Al modelo se le pide que empiece con él para que lo que siga no lo contradiga.
        match &facts.aviso {
            Some(aviso) => format!(
                " La persona da por cierto un día equivocado. Empezá tu respuesta con este aviso, \
                 palabra por palabra: «{aviso}» Después contestá lo demás que pide. Si nombrás el \
                 día, usá el correcto; nunca repitas el día equivocado como si fuera cierto."
            ),
            None => String::new(),
        }
    )
}

pub(crate) fn detection(text: &str, ctx: &Context) -> Detection {
    let facts = facts_for(text, ctx);
    Detection {
        tool: NAME,
        say: say(&facts),
        result: serde_json::to_value(&facts).unwrap_or_default(),
        answer: None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn at(now: &str, tz: &str) -> Context {
        Context {
            now: now.parse().expect("instante de prueba"),
            tz: tz.to_string(),
        }
    }

    #[test]
    fn una_pregunta_por_el_ahora_dispara_el_reloj() {
        for text in [
            "¿Qué día es hoy y qué hora es?",
            "que hora es",
            "¿qué hora?",
            "¿A cuánto estamos?",
            "¿En qué año estamos?",
            "Decime la fecha de hoy",
            "¿Cuántos días faltan para Navidad?",
            "hoy es viernes?",
            "¿Qué día cae mañana?",
            "¿Qué día fue ayer?",
            "¿qué fecha es?",
            "what time is it?",
            "¿Qué hora es ahora?",
            "¿Qué día es mañana?",
            "¿Qué día cae el 25 de diciembre?",
            "Hoy es lunes, ¿no?",
            "¿QUÉ DÍA ES HOY?",
            "¿qué hora?\n",
        ] {
            assert!(asks_time(text), "tenía que disparar: {text}");
        }
    }

    #[test]
    fn lo_que_no_pregunta_por_el_ahora_no_lo_dispara() {
        for text in [
            "Hola, ¿quién sos?",
            "¿Cuánto es 15 % de 48900?",
            "Explicame qué es Docker",
            "El día de la independencia fue en 1816",
            "Tardó una hora en llegar",
            "¿Qué hora tenía el reloj de la estación en la novela?",
            "Resumime este texto de hoy",
            "¿Cuál es la capital de Australia?",
            // Preguntan por otra cosa, no por el ahora: con el reloj adelante el modelo
            // contestaba la hora de la casa.
            "¿Qué hora es la reunión?",
            "¿A qué hora es el partido?",
            "¿Qué día es la fiesta de Ana?",
            "¿Qué día es mi turno con el dentista?",
            "Hoy es un buen día para salir",
            "¿Qué fecha fue la batalla de Maipú?",
        ] {
            assert!(!asks_time(text), "no tenía que disparar: {text}");
        }
    }

    #[test]
    fn una_pregunta_por_otra_cosa_no_tapa_la_que_viene_despues() {
        assert!(asks_time("¿Qué día es la fiesta? ¿Y qué día es hoy?"));
        assert!(asks_time("Hoy es un lío. Hoy es martes, ¿no?"));
    }

    #[test]
    fn dice_el_dia_y_la_hora_de_la_casa() {
        // 00:30 UTC es la 1:30 en Madrid: la hora de la casa, no la del servidor.
        let facts = now_facts(&at("2026-11-28T00:30:00Z", "Europe/Madrid"));
        assert_eq!(facts.hoy, "sábado 28 de noviembre de 2026");
        assert_eq!(facts.hora, "01:30");
        assert_eq!(facts.fecha_iso, "2026-11-28");
        assert_eq!(facts.zona, "Europe/Madrid");
        // Los días cercanos van hechos: el día de la semana no lo calcula el modelo.
        assert_eq!(facts.ayer, "viernes 27 de noviembre de 2026");
        assert_eq!(facts.manana, "domingo 29 de noviembre de 2026");
        assert_eq!(facts.pasado_manana, "lunes 30 de noviembre de 2026");
        // Al filo de la medianoche el día también es el de la casa.
        let late = now_facts(&at("2026-11-27T23:30:00Z", "Europe/Madrid"));
        assert_eq!(late.hoy, "sábado 28 de noviembre de 2026");
    }

    #[test]
    fn el_cambio_de_mes_y_de_anio_sale_bien() {
        let facts = now_facts(&at("2026-12-31T15:00:00Z", "UTC"));
        assert_eq!(facts.hoy, "jueves 31 de diciembre de 2026");
        assert_eq!(facts.manana, "viernes 1 de enero de 2027");
    }

    #[test]
    fn una_zona_rara_no_rompe_el_reloj() {
        let facts = now_facts(&at("2026-11-28T12:00:00Z", "Marte/Olympus"));
        assert_eq!(facts.zona, "UTC");
        assert_eq!(facts.hora, "12:00");
    }

    #[test]
    fn al_modelo_se_le_dice_en_palabras_y_no_en_json() {
        let said = say(&now_facts(&at("2026-11-28T00:30:00Z", "Europe/Madrid")));
        assert!(said.contains("hoy es sábado 28 de noviembre de 2026"));
        assert!(!said.contains('{'));
    }

    #[test]
    fn afirmar_un_dia_o_preguntar_por_una_fecha_nombrada_tambien_dispara() {
        for text in [
            "Mañana es martes, ¿verdad?",
            "¿Ayer fue viernes?",
            "¿Falta mucho para Navidad?",
            "¿Cuándo cae Año Nuevo?",
            "¿Qué fecha es el lunes que viene?",
            "Dentro de 10 días, ¿qué fecha es?",
            "¿Cuántos días faltan para mi cumpleaños, el 3 de marzo?",
        ] {
            assert!(asks_time(text), "tenía que disparar: {text}");
        }
        for text in [
            "Me encanta la Navidad",
            "Mañana es un gran día",
            "El martes fui al médico",
            // Preguntan por otra cosa, o no son fechas (repaso del 29/11).
            "¿Qué día es el partido del sábado?",
            "¿Cuándo es la reunión del 15 de enero?",
            "Faltan 3/4 de taza",
            "Mañana es lunes de carnaval",
        ] {
            assert!(!asks_time(text), "no tenía que disparar: {text}");
        }
    }

    #[test]
    fn las_cuentas_con_fechas_van_en_el_dato_y_en_lo_que_se_le_dice_al_modelo() {
        // Domingo 29 de noviembre de 2026, 01:01 en Madrid.
        let now = at("2026-11-29T00:01:00Z", "Europe/Madrid");
        let found = crate::detect("¿Cuántos días faltan para Navidad?", &now).expect("dispara");
        let line =
            "Para Navidad (viernes 25 de diciembre de 2026) faltan 26 días (3 semanas y 5 días).";
        assert_eq!(found.result["cuentas"], serde_json::json!([line]));
        assert!(found.say.contains(&format!(
            "Cuentas ya hechas, exactas: {line} Usá esta fecha"
        )));
        assert!(found.result.get("respuesta").is_none());

        // Sin nada que calcular, el dato y la frase quedan como siempre.
        let plain = crate::detect("¿Qué día es hoy?", &now).expect("dispara");
        assert!(plain.result.get("cuentas").is_none() && plain.result.get("respuesta").is_none());
        assert!(!plain.say.contains("Cuentas ya hechas"));
        assert!(
            plain
                .say
                .contains("pasado mañana es martes 1 de diciembre de 2026. Usá esta fecha")
        );
    }

    #[test]
    fn el_aviso_va_en_el_dato_y_al_modelo_se_le_pide_que_empiece_con_el() {
        let now = at("2026-11-29T00:01:00Z", "Europe/Madrid");
        let aviso = "Ojo: hoy no es lunes, es domingo 29 de noviembre de 2026.";
        let found = crate::detect("Como hoy es lunes, arranco la dieta. ¿Qué desayuno?", &now)
            .expect("dispara");
        assert_eq!(found.result["aviso"], aviso);
        assert!(found.result.get("respuesta").is_none());
        assert!(found.say.contains(&format!(
            "Empezá tu respuesta con este aviso, palabra por palabra: «{aviso}» Después contestá"
        )));
        // Sin nada que corregir, ni el dato ni la frase lo nombran.
        let plain =
            crate::detect("Como hoy es domingo, descanso. ¿Qué peli miro?", &now).expect("dispara");
        assert!(plain.result.get("aviso").is_none());
        assert!(!plain.say.contains("con este aviso"));
        // Y cuando el host contesta entero, no hay aviso aparte.
        let whole = crate::detect("Hoy es lunes, ¿no?", &now).expect("dispara");
        assert!(whole.result.get("aviso").is_none());
    }

    #[test]
    fn un_dia_afirmado_y_equivocado_trae_la_respuesta_escrita() {
        let now = at("2026-11-29T00:01:00Z", "Europe/Madrid");
        let wrong = crate::detect("Hoy es lunes, ¿no?", &now).expect("dispara");
        assert_eq!(
            wrong.result["respuesta"],
            "No: hoy es domingo 29 de noviembre de 2026."
        );
        let right = crate::detect("¿Hoy es domingo?", &now).expect("dispara");
        assert!(right.result.get("respuesta").is_none());
        // El día es el de la casa: a las 23:30 UTC del sábado en Madrid ya es domingo.
        let late = at("2026-11-28T23:30:00Z", "Europe/Madrid");
        assert!(
            crate::detect("¿Hoy es domingo?", &late)
                .expect("dispara")
                .result
                .get("respuesta")
                .is_none()
        );
        assert_eq!(
            crate::detect("¿Hoy es sábado?", &late)
                .expect("dispara")
                .result["respuesta"],
            "No: hoy es domingo 29 de noviembre de 2026."
        );
    }

    #[test]
    fn el_dato_sale_con_las_claves_que_espera_el_chat() {
        let found = crate::detect(
            "¿Qué día es hoy?",
            &at("2026-11-28T00:30:00Z", "Europe/Madrid"),
        )
        .expect("el reloj tenía que disparar");
        assert_eq!(found.tool, "reloj");
        for key in [
            "hoy",
            "mañana",
            "pasado mañana",
            "ayer",
            "hora",
            "fecha_iso",
            "zona",
        ] {
            assert!(found.result[key].is_string(), "falta {key}");
        }
        assert!(crate::detect("Hola, ¿cómo estás?", &at("2026-11-28T00:30:00Z", "UTC")).is_none());
        assert!(crate::run("reloj", &at("2026-11-28T00:30:00Z", "UTC")).is_some());
        assert!(crate::run("calcular", &at("2026-11-28T00:30:00Z", "UTC")).is_none());
    }
}
