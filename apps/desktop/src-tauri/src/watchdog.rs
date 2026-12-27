//! Vigía del hilo principal.
//!
//! El 25/10 la ventana se congeló y un minuto después ya respondía: no quedó
//! rastro de qué la trabó. Los comandos síncronos de Tauri y todo GTK corren en
//! el hilo principal; si algo lo bloquea, la ventana no pinta ni atiende clics.
//! Este hilo le pide un turno cada tanto y, si tarda, lo deja en el registro
//! (que con la app abierta desde el menú es el journal) con el pid para mirar
//! `/proc/<pid>/task/<pid>/wchan` antes de cerrarla.

use std::sync::mpsc::{self, RecvTimeoutError};
use std::time::{Duration, Instant};

use tauri::AppHandle;

/// Desde cuánto sin respuesta se avisa: menos es ruido de un cuadro pesado.
pub const STALL_AFTER: Duration = Duration::from_secs(3);
/// Cada cuánto se mira la respuesta mientras se espera.
const POLL: Duration = Duration::from_millis(500);
/// Pausa entre pedidos. La traba se mide desde el pedido: una que empieza en
/// la pausa se ve recortada en hasta esto, así que es corta.
const PERIOD: Duration = Duration::from_millis(500);
// `notice` sólo avisa al vencer una espera: con esperas más largas que el
// umbral, una traba que termina antes de la primera no quedaría registrada.
const _: () = assert!(POLL.as_millis() < STALL_AFTER.as_millis());

#[derive(Debug, PartialEq, Eq)]
pub enum Notice {
    Stalled(Duration),
    Recovered(Duration),
}

/// Qué avisar sobre un pedido al hilo principal: una vez al pasar el umbral y
/// otra al volver, para que el registro diga cuánto duró.
pub fn notice(waited: Duration, answered: bool, reported: bool) -> Option<Notice> {
    match (answered, reported) {
        (false, false) if waited >= STALL_AFTER => Some(Notice::Stalled(waited)),
        (true, true) => Some(Notice::Recovered(waited)),
        _ => None,
    }
}

/// Qué mirar antes de cerrar una app trabada.
fn stall_hint(pid: u32) -> String {
    if cfg!(target_os = "linux") {
        format!("antes de cerrar la app, `cat /proc/{pid}/task/{pid}/wchan`")
    } else {
        format!("pid {pid}")
    }
}

pub fn spawn(app: AppHandle) {
    let hint = stall_hint(std::process::id());
    let started = std::thread::Builder::new()
        .name("daimon-vigia".into())
        .spawn(move || {
            // El primer turno incluye el arranque (ventanas, primera carga):
            // no es una traba y no se mide.
            let mut warming = true;
            loop {
                let (tx, rx) = mpsc::channel::<()>();
                let asked = Instant::now();
                if let Err(error) = app.run_on_main_thread(move || {
                    // Sólo falla si el vigía dejó de esperar: no hay a quién avisar.
                    let _ = tx.send(());
                }) {
                    eprintln!("[daimon] el vigía del hilo principal se detiene: {error}");
                    return;
                }
                let mut reported = false;
                loop {
                    let answered = match rx.recv_timeout(POLL) {
                        Ok(()) => true,
                        Err(RecvTimeoutError::Timeout) => false,
                        // El turno se descartó sin correr: la app está cerrando.
                        Err(RecvTimeoutError::Disconnected) => return,
                    };
                    let verdict = if warming {
                        None
                    } else {
                        notice(asked.elapsed(), answered, reported)
                    };
                    match verdict {
                        Some(Notice::Stalled(waited)) => {
                            reported = true;
                            eprintln!(
                                "[daimon] el hilo principal no responde hace {}s: {hint}",
                                waited.as_secs()
                            );
                        }
                        Some(Notice::Recovered(waited)) => eprintln!(
                            "[daimon] el hilo principal volvió tras {:.1}s trabado",
                            waited.as_secs_f32()
                        ),
                        None => {}
                    }
                    if answered {
                        break;
                    }
                }
                warming = false;
                std::thread::sleep(PERIOD);
            }
        });
    if let Err(error) = started {
        eprintln!("[daimon] no se pudo arrancar el vigía del hilo principal: {error}");
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const MS: fn(u64) -> Duration = Duration::from_millis;

    #[test]
    fn the_hint_names_the_process() {
        let hint = stall_hint(42);
        assert!(hint.contains("42"));
        assert_eq!(
            hint.contains("/proc/42/task/42/wchan"),
            cfg!(target_os = "linux")
        );
    }

    #[test]
    fn a_quick_answer_says_nothing() {
        assert_eq!(notice(MS(40), true, false), None);
    }

    #[test]
    fn waiting_under_the_threshold_says_nothing() {
        assert_eq!(notice(MS(2_999), false, false), None);
    }

    #[test]
    fn past_the_threshold_it_reports_once() {
        assert_eq!(
            notice(MS(3_000), false, false),
            Some(Notice::Stalled(MS(3_000)))
        );
        assert_eq!(notice(MS(9_000), false, true), None);
    }

    #[test]
    fn a_reported_stall_reports_how_long_it_lasted() {
        assert_eq!(
            notice(MS(7_500), true, true),
            Some(Notice::Recovered(MS(7_500)))
        );
    }
}
