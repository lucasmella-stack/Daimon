//! Convierte las señales crudas de un atajo global del sistema en "apretó" y "soltó" confiables,
//! para "mantener una tecla para hablar": apretar abre el micrófono y soltar lo cierra, así que
//! un atajo nunca puede quedar dado por apretado para siempre.
//!
//! El portal no es confiable para el soltado: el `Deactivated` a veces no llega. Lo que sí llega
//! mientras la tecla sigue apretada es la repetición automática del teclado (`Activated` una y
//! otra vez), así que la repetición funciona como latido y su silencio avisa que ya se soltó.
//!
//! Sin Tauri: los tiempos son milisegundos que pasa el llamador, así que se testean sin reloj.

use std::collections::BTreeMap;

/// Margen extra sobre el retardo de repetición para el primer latido. El retardo (500 ms medidos)
/// lo fija el sistema; 300 ms cubren el jitter del portal con holgura, y un toque cuyo
/// `Deactivated` se perdió se suelta en menos de un segundo.
const FIRST_REPEAT_MARGIN_MS: u64 = 300;

/// Entre repeticiones consecutivas el silencio admitido son `intervalo * factor + margen`. Con
/// factor 4 y margen 60, un intervalo de 30 ms corta entre 150 y 200 ms de silencio. El peor
/// hueco medido fue 60 ms, así que el margen sobra para el jitter y no se tarda en soltar.
const REPEAT_GAP_FACTOR: u64 = 4;
const REPEAT_GAP_MARGIN_MS: u64 = 60;

/// Tope para que el micrófono no quede abierto para siempre si nada avisa que se soltó. Vale
/// también con repetición: una repetición que no para tampoco es una tecla que se mantiene.
const MAX_HOLD_MS: u64 = 60_000;

/// Cómo repite el teclado del sistema. Hace falta para saber cuánto esperar antes de dar por
/// soltado un atajo al que dejaron de llegarle señales.
#[derive(Debug, PartialEq, Eq, Clone, Copy)]
pub struct Repeat {
    pub enabled: bool,
    pub delay_ms: u64,
    pub interval_ms: u64,
}

/// Un cambio confiable del atajo. El `String` es el id del atajo.
#[derive(Debug, PartialEq, Eq, Clone)]
pub enum Edge {
    Down(String),
    Up(String),
}

/// Lo que se sabe de un atajo apretado: cuándo se apretó, cuándo llegó la última señal y si ya
/// hubo repeticiones (que cambian cuánto hay que esperar antes de darlo por soltado).
#[derive(Debug, Clone, Copy)]
struct Held {
    pressed_at: u64,
    last_signal: u64,
    repeating: bool,
}

/// Los atajos apretados en este momento. El `BTreeMap` da un orden estable al soltar varios a la
/// vez: quien lo lee no depende del azar de un `HashMap`.
pub struct Holds {
    repeat: Repeat,
    held: BTreeMap<String, Held>,
}

impl Holds {
    pub fn new(repeat: Repeat) -> Self {
        Self {
            repeat,
            held: BTreeMap::new(),
        }
    }

    /// El ayudante avisa cómo repite el teclado recién al arrancar: lo que ya esté apretado
    /// sigue apretado, sólo cambia cuánto silencio se le tolera.
    pub fn set_repeat(&mut self, repeat: Repeat) {
        self.repeat = repeat;
    }

    /// Una repetición de un atajo ya apretado es latido, no un apretón nuevo: el micrófono sigue
    /// abierto y sólo se anota que la tecla sigue viva.
    pub fn activated(&mut self, id: &str, now_ms: u64) -> Option<Edge> {
        if let Some(held) = self.held.get_mut(id) {
            held.repeating = true;
            held.last_signal = now_ms;
            return None;
        }
        self.held.insert(
            id.to_string(),
            Held {
                pressed_at: now_ms,
                last_signal: now_ms,
                repeating: false,
            },
        );
        Some(Edge::Down(id.to_string()))
    }

    /// Soltar siempre es soltar: el instante no cambia nada, aunque llegue tarde.
    pub fn deactivated(&mut self, id: &str, _now_ms: u64) -> Option<Edge> {
        self.held.remove(id).map(|_| Edge::Up(id.to_string()))
    }

    /// Suelta los atajos cuyo silencio ya venció, o cuyo tope se cumplió. Se llama en el instante
    /// que dice `next_deadline`; cada atajo sale una sola vez.
    pub fn tick(&mut self, now_ms: u64) -> Vec<Edge> {
        let due: Vec<String> = self
            .held
            .iter()
            .filter(|(_, held)| now_ms >= self.release_at(held))
            .map(|(id, _)| id.clone())
            .collect();
        due.into_iter()
            .map(|id| {
                self.held.remove(&id);
                Edge::Up(id)
            })
            .collect()
    }

    /// Cuándo conviene llamar a `tick` la próxima vez, para no despertarse en vano. `None` si no
    /// hay ningún atajo apretado.
    pub fn next_deadline(&self) -> Option<u64> {
        self.held.values().map(|held| self.release_at(held)).min()
    }

    /// El primer instante en que `tick` lo da por soltado: el límite de silencio contado desde la
    /// última señal, o el tope de seguridad si llega antes. El límite es "más de", así que se
    /// suma 1: `next_deadline` cae justo en el instante en que `tick` suelta.
    fn release_at(&self, held: &Held) -> u64 {
        let cap = held
            .pressed_at
            .saturating_add(MAX_HOLD_MS)
            .saturating_add(1);
        match self.silence_limit(held) {
            Some(limit) => held
                .last_signal
                .saturating_add(limit)
                .saturating_add(1)
                .min(cap),
            None => cap,
        }
    }

    /// Cuánto puede callarse el sistema antes de dar la tecla por soltada. `None` si no hay
    /// silencio que mirar: con la repetición apagada el silencio es lo normal, la tecla no repite.
    fn silence_limit(&self, held: &Held) -> Option<u64> {
        if !self.repeat.enabled {
            return None;
        }
        Some(if held.repeating {
            self.repeat
                .interval_ms
                .saturating_mul(REPEAT_GAP_FACTOR)
                .saturating_add(REPEAT_GAP_MARGIN_MS)
        } else {
            self.repeat.delay_ms.saturating_add(FIRST_REPEAT_MARGIN_MS)
        })
    }
}

/// Una línea que escribe el proceso ayudante por su salida, ya leída.
#[derive(Debug, PartialEq, Eq)]
pub enum Line {
    /// La configuración de repetición del teclado, al arrancar.
    Repeat(Repeat),
    /// El atajo quedó vinculado; el resto de la línea es el texto del atajo.
    Bound {
        id: String,
        trigger: String,
    },
    Activated(String),
    Deactivated(String),
    /// El sistema no aprobó los atajos; el resto de la línea dice por qué.
    Failed(String),
}

/// Lee una línea del ayudante. `None` para lo vacío, lo desconocido y lo mal formado: una línea
/// rara no tiene que tumbar la escucha de los atajos.
pub fn parse_line(line: &str) -> Option<Line> {
    let line = line.trim();
    let (keyword, rest) = match line.split_once(char::is_whitespace) {
        Some((keyword, rest)) => (keyword, rest.trim()),
        None => (line, ""),
    };
    match keyword {
        "repeat" => parse_repeat(rest).map(Line::Repeat),
        "bound" => parse_bound(rest),
        "activated" => single_word(rest).map(|id| Line::Activated(id.to_string())),
        "deactivated" => single_word(rest).map(|id| Line::Deactivated(id.to_string())),
        "failed" => Some(Line::Failed(rest.to_string())),
        _ => None,
    }
}

fn parse_repeat(rest: &str) -> Option<Repeat> {
    let words: Vec<&str> = rest.split_whitespace().collect();
    let [flag, delay, interval] = words.as_slice() else {
        return None;
    };
    let enabled = match *flag {
        "1" => true,
        "0" => false,
        _ => return None,
    };
    Some(Repeat {
        enabled,
        delay_ms: delay.parse().ok()?,
        interval_ms: interval.parse().ok()?,
    })
}

fn parse_bound(rest: &str) -> Option<Line> {
    let (id, trigger) = rest.split_once(char::is_whitespace)?;
    let trigger = trigger.trim();
    if trigger.is_empty() {
        return None;
    }
    Some(Line::Bound {
        id: id.to_string(),
        trigger: trigger.to_string(),
    })
}

/// Un id de atajo es una sola palabra: con espacios no es un id, es basura.
fn single_word(rest: &str) -> Option<&str> {
    if rest.is_empty() || rest.contains(char::is_whitespace) {
        None
    } else {
        Some(rest)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const REPEAT_ON: Repeat = Repeat {
        enabled: true,
        delay_ms: 500,
        interval_ms: 30,
    };

    const REPEAT_OFF: Repeat = Repeat {
        enabled: false,
        delay_ms: 500,
        interval_ms: 30,
    };

    fn down(id: &str) -> Option<Edge> {
        Some(Edge::Down(id.to_string()))
    }

    fn up(id: &str) -> Edge {
        Edge::Up(id.to_string())
    }

    /// El ayudante avisa cómo repite el teclado después de arrancar. Si en ese instante hay un
    /// atajo apretado, tiene que seguir apretado: perderlo dejaba la cuenta de teclas abajo en
    /// uno para siempre y la caja de escribir nunca volvía a recibir el teclado.
    #[test]
    fn learning_how_the_keyboard_repeats_keeps_what_is_held() {
        let mut holds = Holds::new(REPEAT_OFF);
        assert_eq!(holds.activated("write", 0), down("write"));

        holds.set_repeat(REPEAT_ON);

        assert_eq!(holds.deactivated("write", 40), Some(up("write")));
    }

    #[test]
    fn the_new_repeat_settings_decide_when_silence_means_released() {
        let mut holds = Holds::new(REPEAT_OFF);
        assert_eq!(holds.activated("talk", 0), down("talk"));
        assert_eq!(holds.tick(REPEAT_ON.delay_ms + 10_000), Vec::new(), "sin repetición el silencio no suelta");

        holds.set_repeat(REPEAT_ON);

        assert_eq!(holds.tick(REPEAT_ON.delay_ms + 10_000), vec![up("talk")]);
    }

    #[test]
    fn parses_the_repeat_settings_line() {
        assert_eq!(parse_line("repeat 1 500 30"), Some(Line::Repeat(REPEAT_ON)));
        assert_eq!(
            parse_line("repeat 0 500 30"),
            Some(Line::Repeat(REPEAT_OFF))
        );
    }

    #[test]
    fn rejects_malformed_repeat_lines() {
        for line in [
            "repeat",
            "repeat 2 500 30",
            "repeat 1 500",
            "repeat 1 500 30 9",
            "repeat 1 abc 30",
            "repeat 1 -5 30",
        ] {
            assert_eq!(parse_line(line), None, "{line:?} NO debería parsearse");
        }
    }

    #[test]
    fn parses_bound_with_a_trigger_that_has_spaces() {
        assert_eq!(
            parse_line("bound talk Pulse <Alt>z"),
            Some(Line::Bound {
                id: "talk".into(),
                trigger: "Pulse <Alt>z".into(),
            })
        );
    }

    #[test]
    fn rejects_bound_without_a_trigger() {
        assert_eq!(parse_line("bound"), None);
        assert_eq!(parse_line("bound talk"), None);
    }

    #[test]
    fn parses_press_and_release_lines() {
        assert_eq!(
            parse_line("activated talk"),
            Some(Line::Activated("talk".into()))
        );
        assert_eq!(
            parse_line("deactivated talk"),
            Some(Line::Deactivated("talk".into()))
        );
    }

    #[test]
    fn rejects_press_and_release_lines_with_no_id_or_extra_words() {
        for line in [
            "activated",
            "deactivated",
            "activated talk extra",
            "deactivated talk  x",
        ] {
            assert_eq!(parse_line(line), None, "{line:?} NO debería parsearse");
        }
    }

    #[test]
    fn parses_failed_with_its_reason_as_the_rest_of_the_line() {
        assert_eq!(
            parse_line("failed el sistema no aprobó los atajos"),
            Some(Line::Failed("el sistema no aprobó los atajos".into()))
        );
    }

    #[test]
    fn tolerates_surrounding_whitespace_and_line_endings() {
        assert_eq!(
            parse_line("activated talk\r\n"),
            Some(Line::Activated("talk".into()))
        );
        assert_eq!(
            parse_line("  deactivated talk  "),
            Some(Line::Deactivated("talk".into()))
        );
    }

    #[test]
    fn ignores_empty_and_unknown_lines() {
        for line in ["", "   ", "hola", "ACTIVATED talk", "activatedtalk"] {
            assert_eq!(parse_line(line), None, "{line:?}");
        }
    }

    /// Regla 1: el primer apretón de un atajo es un `Down`.
    #[test]
    fn first_press_is_a_down_edge() {
        let mut holds = Holds::new(REPEAT_ON);
        assert_eq!(holds.activated("talk", 0), down("talk"));
    }

    /// Regla 2: la repetición del teclado no es un apretón nuevo.
    #[test]
    fn repeated_activation_of_a_held_shortcut_is_not_a_new_press() {
        let mut holds = Holds::new(REPEAT_ON);
        holds.activated("talk", 0);
        assert_eq!(holds.activated("talk", 500), None);
        assert_eq!(holds.activated("talk", 530), None);
    }

    /// Regla 3: soltar un atajo apretado da el `Up`; soltar uno que no estaba apretado no
    /// inventa nada.
    #[test]
    fn deactivated_releases_a_held_shortcut() {
        let mut holds = Holds::new(REPEAT_ON);
        holds.activated("talk", 0);
        assert_eq!(holds.deactivated("talk", 100), Some(up("talk")));
        assert_eq!(holds.next_deadline(), None);
    }

    #[test]
    fn deactivated_without_a_press_invents_nothing() {
        let mut holds = Holds::new(REPEAT_ON);
        assert_eq!(holds.deactivated("talk", 100), None);
    }

    /// Regla 4, primer caso: un toque corto cuyo `Deactivated` se perdió. Sin ninguna repetición
    /// (la tecla no llegó a los 500 ms) se da por soltado después de delay más margen.
    #[test]
    fn a_short_tap_whose_release_was_lost_is_released_by_silence() {
        let mut holds = Holds::new(REPEAT_ON);
        holds.activated("talk", 0);
        assert!(holds.tick(800).is_empty(), "el margen todavía no venció");
        assert_eq!(holds.tick(801), vec![up("talk")]);
        assert!(holds.tick(900).is_empty(), "soltado una sola vez");
    }

    /// Regla 4, segundo caso: ya venía repitiendo. El corte cae a los ~180 ms de la última
    /// repetición, no a los 800 del primer caso.
    #[test]
    fn a_repeating_hold_is_released_by_the_silence_after_its_last_repeat() {
        let mut holds = Holds::new(REPEAT_ON);
        holds.activated("talk", 0);
        holds.activated("talk", 500);
        assert!(holds.tick(680).is_empty());
        assert_eq!(holds.tick(681), vec![up("talk")]);
    }

    /// Para un intervalo de 30 ms el corte tiene que caer entre 150 y 200 ms de silencio.
    #[test]
    fn repeat_gap_cut_lands_between_150_and_200_ms_for_a_30_ms_interval() {
        let mut holds = Holds::new(REPEAT_ON);
        holds.activated("talk", 0);
        holds.activated("talk", 500);
        assert!(
            holds.tick(650).is_empty(),
            "150 ms de silencio todavía no corta"
        );
        assert_eq!(
            holds.tick(700),
            vec![up("talk")],
            "200 ms de silencio ya corta"
        );
    }

    /// Las repeticiones reales llegaron entre 20 y 60 ms una de otra: ningún hueco de esos corta
    /// una tecla que sigue apretada.
    #[test]
    fn jittery_repeats_never_cut_the_hold_mid_press() {
        let gaps: [u64; 8] = [20, 60, 30, 60, 20, 60, 60, 20];
        let mut holds = Holds::new(REPEAT_ON);
        let mut now = 0;
        holds.activated("talk", now);
        now += 500;
        holds.activated("talk", now);
        for gap in gaps.iter().cycle().take(200) {
            now += gap;
            assert!(
                holds.tick(now).is_empty(),
                "cortó en {now} ms con un hueco de {gap}"
            );
            assert_eq!(holds.activated("talk", now), None);
        }
        assert_eq!(holds.deactivated("talk", now + 10), Some(up("talk")));
    }

    /// Una repetición que llega después del límite pero antes de que `tick` corra igual cuenta:
    /// la tecla sigue apretada, así que el atajo sigue vivo.
    #[test]
    fn a_repeat_that_arrives_before_tick_keeps_the_hold_alive() {
        let mut holds = Holds::new(REPEAT_ON);
        holds.activated("talk", 0);
        holds.activated("talk", 500);
        assert_eq!(holds.activated("talk", 900), None);
        assert!(holds.tick(900).is_empty());
    }

    /// Regla 5: con la repetición apagada no hay silencio que mirar. Sólo el `Deactivated` suelta,
    /// más el tope de seguridad.
    #[test]
    fn with_repeat_off_only_the_safety_cap_releases_without_a_deactivated() {
        let mut holds = Holds::new(REPEAT_OFF);
        holds.activated("talk", 0);
        assert!(
            holds.tick(10_000).is_empty(),
            "el silencio no cuenta sin repetición"
        );
        assert!(holds.tick(MAX_HOLD_MS).is_empty());
        assert_eq!(
            holds.tick(MAX_HOLD_MS + 1),
            vec![up("talk")],
            "tope de seguridad"
        );
        assert!(
            holds.tick(MAX_HOLD_MS + 2).is_empty(),
            "soltado una sola vez"
        );
    }

    #[test]
    fn with_repeat_off_a_deactivated_releases_before_the_cap() {
        let mut holds = Holds::new(REPEAT_OFF);
        holds.activated("talk", 0);
        assert_eq!(holds.deactivated("talk", 5_000), Some(up("talk")));
    }

    /// El tope también vale con repetición: una repetición que no para no puede dejar el micrófono
    /// abierto para siempre.
    #[test]
    fn endless_repeats_are_still_cut_by_the_safety_cap() {
        let mut holds = Holds::new(REPEAT_ON);
        holds.activated("talk", 0);
        let mut now = 0;
        while now < MAX_HOLD_MS {
            now += 30;
            holds.activated("talk", now);
        }
        assert!(holds.tick(MAX_HOLD_MS).is_empty());
        assert_eq!(holds.tick(MAX_HOLD_MS + 1), vec![up("talk")]);
    }

    /// Regla 6: el silencio ya lo soltó; un `Deactivated` que llega después no es un segundo
    /// soltado.
    #[test]
    fn a_late_deactivated_after_a_silence_release_is_ignored() {
        let mut holds = Holds::new(REPEAT_ON);
        holds.activated("talk", 0);
        holds.activated("talk", 500);
        assert_eq!(holds.tick(681), vec![up("talk")]);
        assert_eq!(holds.deactivated("talk", 700), None);
    }

    /// Regla 7: después de soltado, otra pulsación es un apretón nuevo.
    #[test]
    fn a_press_after_a_deactivated_release_is_a_new_down() {
        let mut holds = Holds::new(REPEAT_ON);
        holds.activated("talk", 0);
        holds.deactivated("talk", 100);
        assert_eq!(holds.activated("talk", 1_000), down("talk"));
    }

    #[test]
    fn a_press_after_a_silence_release_is_a_new_down() {
        let mut holds = Holds::new(REPEAT_ON);
        holds.activated("talk", 0);
        assert_eq!(holds.tick(801), vec![up("talk")]);
        assert_eq!(holds.activated("talk", 900), down("talk"));
    }

    /// Regla 8: cada atajo tiene su propio apretado; soltar uno no suelta al otro.
    #[test]
    fn releasing_one_shortcut_does_not_release_another() {
        let mut holds = Holds::new(REPEAT_ON);
        assert_eq!(holds.activated("talk", 0), down("talk"));
        assert_eq!(holds.activated("write", 10), down("write"));
        assert_eq!(holds.deactivated("write", 20), Some(up("write")));
        assert_eq!(holds.activated("talk", 500), None, "talk sigue apretado");
        assert_eq!(holds.deactivated("talk", 600), Some(up("talk")));
    }

    /// Regla 8, por silencio: un atajo que se calló se suelta sin llevarse al que todavía repite.
    #[test]
    fn silence_of_one_shortcut_does_not_release_another_that_still_repeats() {
        let mut holds = Holds::new(REPEAT_ON);
        holds.activated("write", 0);
        holds.activated("talk", 0);
        for now in (500..=890).step_by(30) {
            holds.activated("talk", now);
        }
        assert_eq!(holds.tick(801), vec![up("write")]);
        assert_eq!(holds.deactivated("talk", 900), Some(up("talk")));
    }

    /// Regla 9: `next_deadline` es el instante en que `tick` suelta, y cada atajo sale una sola vez.
    #[test]
    fn next_deadline_points_at_the_first_release_and_tick_releases_each_once() {
        let mut holds = Holds::new(REPEAT_ON);
        assert_eq!(holds.next_deadline(), None);
        holds.activated("talk", 0);
        holds.activated("write", 100);
        assert_eq!(holds.next_deadline(), Some(801));
        assert!(holds.tick(800).is_empty());
        assert_eq!(holds.tick(801), vec![up("talk")]);
        assert_eq!(holds.next_deadline(), Some(901));
        assert_eq!(holds.tick(901), vec![up("write")]);
        assert!(holds.tick(1_000).is_empty());
        assert_eq!(holds.next_deadline(), None);
    }

    #[test]
    fn tick_releases_every_expired_shortcut_in_one_call_in_id_order() {
        let mut holds = Holds::new(REPEAT_ON);
        holds.activated("write", 0);
        holds.activated("talk", 0);
        assert_eq!(holds.tick(801), vec![up("talk"), up("write")]);
    }

    /// Regla 10: dos señales en el mismo milisecond, un reloj que no avanza o uno que va para atrás
    /// no pueden desbordar ni soltar de más.
    #[test]
    fn signals_in_the_same_millisecond_and_a_stalled_clock_are_safe() {
        let mut holds = Holds::new(REPEAT_ON);
        assert_eq!(holds.activated("talk", 100), down("talk"));
        assert_eq!(holds.activated("talk", 100), None);
        assert_eq!(holds.deactivated("talk", 100), Some(up("talk")));
        holds.activated("talk", 100);
        assert!(
            holds.tick(0).is_empty(),
            "un reloj que va para atrás no suelta"
        );
        assert!(holds.tick(100).is_empty());
    }

    #[test]
    fn deadlines_near_the_end_of_u64_saturate_instead_of_overflowing() {
        let mut holds = Holds::new(REPEAT_ON);
        holds.activated("talk", u64::MAX - 10);
        assert_eq!(holds.next_deadline(), Some(u64::MAX));
        assert_eq!(holds.tick(u64::MAX), vec![up("talk")]);
    }

    /// La secuencia medida en la máquina real: Down a t=0, repeticiones desde los 500 ms cada
    /// 30 ms, y después ningún aviso más (faltó el `Deactivated`).
    #[test]
    fn measured_sequence_with_a_lost_deactivated_is_released_by_silence() {
        let mut holds = Holds::new(REPEAT_ON);
        assert_eq!(holds.activated("talk", 0), down("talk"));
        for now in (500..=3_000).step_by(30) {
            assert_eq!(holds.activated("talk", now), None);
        }
        assert!(
            holds.tick(3_050).is_empty(),
            "60 ms después de la última repetición no corta"
        );
        assert_eq!(holds.tick(3_400), vec![up("talk")]);
        assert!(holds.tick(3_401).is_empty(), "soltado una sola vez");
    }
}
