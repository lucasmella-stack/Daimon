//! Captura de pantalla nativa para "señalar": se la pide al sistema por el portal
//! ScreenCast, sin pasar por `getDisplayMedia` de la ventana.
//!
//! En GNOME sobre Wayland la app corre en X11 (ver `main.rs`), y el diálogo del
//! sistema para compartir pantalla no se puede enganchar a una ventana X11: se
//! abría fuera de la vista y "señalar" no hacía nada (6/10/2026). El portal
//! llamado desde un proceso propio sí funciona, devuelve un token y con él no
//! vuelve a preguntar.
//!
//! El trabajo lo hace `scripts/screen_portal.py` con el Python del sistema, que
//! ya trae PyGObject y GStreamer en un escritorio GNOME. Va embebido en el
//! binario: no depende de dónde esté instalada la app.
//!
//! En Windows la captura es nativa (`win_capture.rs`) y lo del portal queda sin usar.
#![cfg_attr(windows, allow(dead_code, unused_imports))]

use std::io::Read;
use std::path::PathBuf;
use std::process::{Command, Stdio};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use tauri::{AppHandle, Manager};

use crate::screen::{only_from_screen, only_while_out, ScreenOverlayState, PUT_AWAY};

const HELPER: &str = include_str!("../scripts/screen_portal.py");
const FORGET_HELPER: &str = include_str!("../scripts/screen_forget.py");
/// Retirar el permiso es una sola llamada al sistema.
const FORGET_LIMIT: Duration = Duration::from_secs(15);
/// El cuadro viaja como texto por el puente nativo: 1920 de ancho alcanza para leer letra chica.
const MAX_WIDTH: u32 = 1920;
/// El permiso de pantalla guardado. Cambió de nombre al pasar a capturar todas las pantallas
/// (18/10/2026): con el nombre nuevo el sistema pregunta una vez más y deja elegir las dos.
const TOKEN_FILE: &str = "screen-portal-2.token";
/// El de antes, de una sola pantalla: al olvidar el permiso se retira también.
const OLD_TOKEN_FILE: &str = "screen-portal.token";
/// Una captura por vez. El token del sistema es de un solo uso: dos ayudantes a la vez leerían
/// el mismo, uno lo gastaría y el otro volvería a mostrar el diálogo.
static CAPTURING: Mutex<()> = Mutex::new(());
/// Lo que se dice cuando la captura termina bien pero no vino ninguna imagen.
pub(crate) const NO_IMAGES: &str = "La pantalla no mandó ninguna imagen.";

/// Cuánto puede tardar el ayudante entero. Él solo espera a la persona hasta dos minutos frente
/// al diálogo del sistema; esto es el techo por si se cuelga después.
const HELPER_LIMIT: Duration = Duration::from_secs(150);
/// Una captura de 1920 px en base64 pesa uno o dos megas. Más que esto no es una captura.
const MAX_OUTPUT_BYTES: usize = 16 * 1024 * 1024;
const POLL: Duration = Duration::from_millis(50);
/// Cuánto se espera lo que faltaba leer de un ayudante que ya terminó.
const DRAIN_GRACE: Duration = Duration::from_secs(2);

/// Lo que dejó un ayudante que terminó solo.
#[derive(Debug)]
pub struct Ran {
    pub code: Option<i32>,
    pub stdout: String,
    pub stderr: String,
}

/// Por qué un ayudante no llegó a terminar.
#[derive(Debug, PartialEq, Eq)]
pub enum Stopped {
    Launch(std::io::ErrorKind),
    TimedOut,
    Cancelled,
    TooBig,
}

/// Lee una tubería hasta el final en su propio hilo, guardando hasta `cap` bytes. Sigue leyendo
/// lo que sobra (sin guardarlo) para que quien escribe no se quede esperando lugar.
///
/// Lo leído se entrega por un canal y no esperando al hilo: si otro proceso heredó la tubería
/// y la tiene abierta, el "final" no llega aunque el ayudante haya terminado, y quien espera
/// tiene que poder dejar de esperar.
fn drain(pipe: Option<impl Read + Send + 'static>, cap: usize) -> std::sync::mpsc::Receiver<(Vec<u8>, bool)> {
    let (done, read) = std::sync::mpsc::channel();
    std::thread::spawn(move || {
        let mut kept = Vec::new();
        let mut overflowed = false;
        if let Some(mut pipe) = pipe {
            let _ = pipe.by_ref().take(cap as u64).read_to_end(&mut kept);
            overflowed = std::io::copy(&mut pipe, &mut std::io::sink()).map(|extra| extra > 0).unwrap_or(false);
        }
        // Si ya nadie espera, no hay a quién entregárselo.
        let _ = done.send((kept, overflowed));
    });
    read
}

/// Corre un ayudante con plazo. Lo corta (a él: lo que él haya lanzado no) si pasa el plazo
/// o si `keep_going` dice que ya no hace falta: guardaron a Daimon mientras esperaba.
pub fn run_limited(
    command: &mut Command,
    limit: Duration,
    max_output: usize,
    keep_going: impl Fn() -> bool,
) -> Result<Ran, Stopped> {
    let mut child = command
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|error| Stopped::Launch(error.kind()))?;
    let stdout = drain(child.stdout.take(), max_output);
    let stderr = drain(child.stderr.take(), max_output);
    let deadline = Instant::now() + limit;
    let status = loop {
        match child.try_wait() {
            Ok(Some(status)) => break status,
            Ok(None) => {}
            Err(error) => {
                // No se sabe cómo está: no se lo deja corriendo.
                let _ = child.kill();
                let _ = child.wait();
                return Err(Stopped::Launch(error.kind()));
            }
        }
        let stop = if !keep_going() {
            Some(Stopped::Cancelled)
        } else if Instant::now() >= deadline {
            Some(Stopped::TimedOut)
        } else {
            None
        };
        if let Some(stop) = stop {
            // Lo que se estaba leyendo se abandona.
            let _ = child.kill();
            let _ = child.wait();
            return Err(stop);
        }
        std::thread::sleep(POLL);
    };
    // Terminó, pero puede haber quien tenga su salida abierta todavía (ver `drain`).
    let Ok((stdout, too_big)) = stdout.recv_timeout(DRAIN_GRACE) else {
        return Err(Stopped::TimedOut);
    };
    let (stderr, _) = stderr.recv_timeout(DRAIN_GRACE).unwrap_or_default();
    if too_big {
        return Err(Stopped::TooBig);
    }
    Ok(Ran {
        code: status.code(),
        stdout: String::from_utf8_lossy(&stdout).into_owned(),
        stderr: String::from_utf8_lossy(&stderr).into_owned(),
    })
}

/// Un ayudante cortado, dicho para la persona.
pub fn stopped_message(stopped: Stopped) -> String {
    match stopped {
        Stopped::Launch(kind) => launch_error(kind),
        Stopped::TimedOut => "La captura de pantalla tardó demasiado y se cortó. Probá de nuevo.".into(),
        Stopped::Cancelled => PUT_AWAY.into(),
        Stopped::TooBig => "La captura de pantalla llegó demasiado grande y se descartó.".into(),
    }
}

/// Una pantalla capturada: dónde está en el escritorio (en las unidades del escritorio de cada
/// sistema: físicas en Windows, lógicas en el ayudante de Linux; `width = 0` si el sistema no lo
/// dijo) y su imagen, JPEG en base64 con el puntero dibujado.
#[derive(Debug, PartialEq, Eq, Clone, serde::Serialize)]
pub struct CapturedScreen {
    pub x: i32,
    pub y: i32,
    pub width: u32,
    pub height: u32,
    pub image: String,
}

/// Lo que escribió el ayudante: una línea `frame x y ancho alto imagen` por pantalla (`- - - -`
/// si el sistema no dijo dónde está). Una línea rota se descarta sin tirar las otras.
pub fn split_frames(stdout: &str) -> Vec<CapturedScreen> {
    stdout
        .lines()
        .filter_map(|line| {
            let parts: Vec<&str> = line.split_whitespace().collect();
            let ["frame", x, y, width, height, image] = parts.as_slice() else {
                return None;
            };
            if [*x, *y, *width, *height] == ["-"; 4] {
                return Some(CapturedScreen { x: 0, y: 0, width: 0, height: 0, image: image.to_string() });
            }
            match (x.parse(), y.parse(), width.parse::<u32>(), height.parse::<u32>()) {
                (Ok(x), Ok(y), Ok(width), Ok(height)) if width > 0 && height > 0 => {
                    Some(CapturedScreen { x, y, width, height, image: image.to_string() })
                }
                _ => None,
            }
        })
        .collect()
}

/// Lo que devolvió el ayudante, traducido a lo que lee la persona.
pub fn outcome(code: Option<i32>, stdout: &str, stderr: &str) -> Result<Vec<CapturedScreen>, String> {
    let screens = split_frames(stdout);
    let reason = stderr.lines().rev().find(|line| !line.trim().is_empty()).unwrap_or("").trim();
    match code {
        Some(0) if !screens.is_empty() => Ok(screens),
        Some(0) => Err(NO_IMAGES.into()),
        Some(2) => Err("No aceptaste compartir la pantalla.".into()),
        Some(3) => Err(
            "El sistema te pidió permiso para compartir la pantalla y nadie lo aceptó. Buscá el diálogo «Compartición de pantalla» con Alt+Tab."
                .into(),
        ),
        _ if stderr.contains("No module named 'gi'") || stderr.contains("Namespace Gst not available") => Err(
            "Para ver la pantalla faltan PyGObject y GStreamer en el sistema (python3-gi, gstreamer1.0-pipewire).".into(),
        ),
        _ if stderr.contains("pipewiresrc") => {
            Err("Para ver la pantalla falta el complemento de PipeWire de GStreamer (gstreamer1.0-pipewire).".into())
        }
        Some(4) if !reason.is_empty() => Err(format!("No se pudo capturar la pantalla: {reason}.")),
        _ => Err("No se pudo capturar la pantalla.".into()),
    }
}

/// Por qué no arrancó el ayudante. Que falte Python y que el sistema no deje ejecutarlo no son lo mismo.
pub fn launch_error(kind: std::io::ErrorKind) -> String {
    match kind {
        std::io::ErrorKind::NotFound => format!("Para ver la pantalla hace falta {} en el sistema.", crate::python_helper::PYTHON),
        other => format!("No se pudo iniciar la captura de pantalla ({other})."),
    }
}

fn token_path(app: &AppHandle) -> Result<PathBuf, String> {
    token_file(app, TOKEN_FILE)
}

fn token_file(app: &AppHandle, name: &str) -> Result<PathBuf, String> {
    let dir = app.path().app_data_dir().map_err(|error| error.to_string())?;
    std::fs::create_dir_all(&dir).map_err(|error| error.to_string())?;
    Ok(dir.join(name))
}

/// ¿Esta plataforma captura nativa? Linux por el portal y Windows por GDI; macOS sigue con
/// `getDisplayMedia`.
#[tauri::command]
pub fn screen_capture_native() -> bool {
    cfg!(any(target_os = "linux", windows))
}

/// ¿El sistema ya dio permiso alguna vez? Con el token guardado no vuelve a preguntar.
/// En Windows no hay token ni diálogo que recordar: leer la pantalla no pide permiso.
#[tauri::command]
pub fn screen_capture_ready(webview: tauri::Webview, app: AppHandle) -> Result<bool, String> {
    only_from_screen(webview.label())?;
    #[cfg(windows)]
    {
        let _ = app;
        Ok(true)
    }
    #[cfg(not(windows))]
    {
        Ok(token_path(&app).map(|path| path.is_file()).unwrap_or(false))
    }
}

/// Si esta plataforma captura por el portal y si el sistema ya dio permiso. Lo puede preguntar
/// cualquier ventana: no dice nada de la pantalla, sólo si hay un permiso guardado.
#[derive(serde::Serialize)]
pub struct ScreenPermission {
    native: bool,
    granted: bool,
}

#[tauri::command]
pub fn screen_permission(app: AppHandle) -> ScreenPermission {
    // En Windows no hay permiso del sistema que olvidar: `native: false` esconde en Ajustes
    // "olvidar el permiso" (lo decide screenPermission.ts).
    #[cfg(windows)]
    {
        let _ = app;
        ScreenPermission { native: false, granted: false }
    }
    #[cfg(not(windows))]
    {
        let native = cfg!(target_os = "linux");
        ScreenPermission { native, granted: native && token_path(&app).map(|path| path.is_file()).unwrap_or(false) }
    }
}

/// Borra el token. `true` si había uno. Que no exista no es un error: ya estaba olvidado.
pub fn forget_token(path: &std::path::Path) -> Result<bool, String> {
    match std::fs::remove_file(path) {
        Ok(()) => Ok(true),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(false),
        Err(error) => Err(format!("No se pudo olvidar el permiso de pantalla ({}).", error.kind())),
    }
}

/// Lo que dejó el ayudante que retira el permiso del sistema.
pub fn withdrawal(ran: Result<Ran, Stopped>) -> Result<(), String> {
    let ran = ran.map_err(|stopped| match stopped {
        // No es una captura lo que tardó.
        Stopped::TimedOut => "el sistema tardó demasiado en contestar".to_string(),
        other => stopped_message(other),
    })?;
    if ran.code == Some(0) {
        return Ok(());
    }
    let reason = ran.stderr.lines().rev().find(|line| !line.trim().is_empty()).unwrap_or("").trim();
    Err(if reason.is_empty() { "el sistema no dijo por qué".into() } else { reason.to_string() })
}

/// Le pide al sistema que retire el permiso guardado bajo el token de ese archivo.
fn withdraw_from_system(token: &std::path::Path) -> Result<(), String> {
    let mut helper = crate::python_helper::command(FORGET_HELPER);
    helper.arg(token);
    withdrawal(run_limited(&mut helper, FORGET_LIMIT, 64 * 1024, || true))
}

/// Olvida el permiso si no hay una captura en curso: lo retira del sistema (`withdraw`) y
/// borra el token de Daimon. Con una captura en curso no se espera (ver el test): se dice.
/// Borrarlo igual no serviría, la captura guardaría su token nuevo después.
///
/// Si el sistema no lo retira, el token se borra igual —Daimon deja de poder mirar sin
/// preguntar— y se cuenta lo que quedó sin hacer.
pub fn forget_when_idle(
    path: &std::path::Path,
    withdraw: impl FnOnce(&std::path::Path) -> Result<(), String>,
) -> Result<bool, String> {
    let _one_at_a_time = match CAPTURING.try_lock() {
        Ok(idle) => idle,
        // Un candado envenenado (una captura entró en pánico) no impide olvidar.
        Err(std::sync::TryLockError::Poisoned(poisoned)) => poisoned.into_inner(),
        Err(std::sync::TryLockError::WouldBlock) => {
            return Err("Daimon está mirando la pantalla ahora. Probá de nuevo en un momento.".into())
        }
    };
    if !path.is_file() {
        return Ok(false);
    }
    // Los dos pasos se intentan siempre, y si fallan los dos se dicen los dos.
    match (withdraw(path), forget_token(path)) {
        (Ok(()), forgot) => forgot,
        (Err(reason), Ok(_)) => Err(format!("Daimon ya no lo tiene, pero el sistema no retiró el permiso: {reason}.")),
        (Err(reason), Err(kept)) => Err(format!("{kept} El sistema tampoco retiró el permiso: {reason}.")),
    }
}

/// Olvida el permiso de pantalla: se lo retira al sistema y se borra el token de Daimon. La
/// próxima vez que se señale, el sistema vuelve a mostrar su diálogo.
#[tauri::command]
pub async fn forget_screen_permission(app: AppHandle) -> Result<bool, String> {
    // En Windows no queda nada guardado que retirar, y no hay ayudante que lanzar.
    #[cfg(windows)]
    {
        let _ = app;
        Ok(false)
    }
    #[cfg(not(windows))]
    {
        let token = token_path(&app)?;
        let old = token_file(&app, OLD_TOKEN_FILE)?;
        // Corre un ayudante: fuera del hilo de la interfaz. El permiso viejo (una sola pantalla) se
        // retira también, si quedó.
        tauri::async_runtime::spawn_blocking(move || {
            let forgot = forget_when_idle(&token, withdraw_from_system)?;
            Ok(forget_when_idle(&old, withdraw_from_system)? || forgot)
        })
        .await
        .map_err(|error| error.to_string())?
    }
}

/// Las pantallas, en este momento, cada una con su lugar en el escritorio.
///
/// En Linux las entrega el portal (la primera vez el sistema muestra su diálogo y esto espera
/// a la persona); en Windows las copia GDI sin preguntar nada.
#[tauri::command]
pub async fn capture_screens(webview: tauri::Webview, app: AppHandle) -> Result<Vec<CapturedScreen>, String> {
    only_from_screen(webview.label())?;
    let out = || app.state::<ScreenOverlayState>().is_enabled();
    only_while_out(out())?;

    #[cfg(target_os = "linux")]
    {
        let token = token_path(&app)?;
        let watcher = app.clone();
        let ran = tauri::async_runtime::spawn_blocking(move || {
            // Un candado envenenado (otra captura entró en pánico) no impide capturar.
            let _one_at_a_time = CAPTURING.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
            let mut helper = crate::python_helper::command(HELPER);
            helper.arg(token).arg(MAX_WIDTH.to_string());
            // La primera vez el ayudante espera a la persona en el diálogo del sistema: si mientras
            // tanto guardó a Daimon se lo corta ahí, y el diálogo se va con él.
            run_limited(&mut helper, HELPER_LIMIT, MAX_OUTPUT_BYTES, || watcher.state::<ScreenOverlayState>().is_enabled())
        })
        .await
        .map_err(|error| error.to_string())?
        .map_err(stopped_message)?;
        // Terminó justo cuando lo guardaban: lo capturado no se entrega.
        only_while_out(out())?;
        outcome(ran.code, &ran.stdout, &ran.stderr)
    }

    #[cfg(windows)]
    {
        let screens = tauri::async_runtime::spawn_blocking(move || {
            // Un candado envenenado (otra captura entró en pánico) no impide capturar.
            let _one_at_a_time = CAPTURING.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
            crate::win_capture::capture_all(MAX_WIDTH)
        })
        .await
        .map_err(|error| error.to_string())??;
        // Terminó justo cuando lo guardaban: lo capturado no se entrega.
        only_while_out(out())?;
        Ok(screens)
    }

    #[cfg(not(any(target_os = "linux", windows)))]
    {
        Err("La captura nativa sólo está en Linux y Windows.".into())
    }
}

#[cfg(test)]
mod tests {
    use super::{
        forget_token, forget_when_idle, launch_error, outcome, split_frames, stopped_message, withdrawal, CapturedScreen, Ran, Stopped,
        CAPTURING,
    };

    /// Los tests que olvidan el permiso comparten el candado de captura, que es global: uno
    /// que lo toma a propósito le hacía decir "está mirando la pantalla" a los otros.
    static ONE_FORGET_TEST_AT_A_TIME: std::sync::Mutex<()> = std::sync::Mutex::new(());

    fn alone() -> std::sync::MutexGuard<'static, ()> {
        ONE_FORGET_TEST_AT_A_TIME.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    #[test]
    fn a_helper_that_was_cut_says_why() {
        assert!(stopped_message(Stopped::TimedOut).contains("tardó demasiado"));
        assert!(stopped_message(Stopped::Cancelled).contains("guardado"));
        assert!(stopped_message(Stopped::TooBig).contains("demasiado grande"));
        assert!(stopped_message(Stopped::Launch(std::io::ErrorKind::NotFound)).contains("/usr/bin/python3"));
    }

    /// El ayudante se corría con `Command::output()`: sin plazo y sin forma de cortarlo. Si se
    /// colgaba (GStreamer trabado al parar, un portal que no contesta) el candado de captura
    /// quedaba tomado para siempre y "señalar" no hacía nada ni decía nada.
    #[cfg(unix)]
    mod running_the_helper {
        use std::process::Command;
        use std::time::{Duration, Instant};

        use super::super::{run_limited, Stopped};

        const ROOMY: Duration = Duration::from_secs(20);
        const MEGABYTE: usize = 1024 * 1024;

        fn sh(script: &str) -> Command {
            let mut command = Command::new("/bin/sh");
            command.arg("-c").arg(script);
            command
        }

        #[test]
        fn a_helper_that_finishes_hands_back_what_it_wrote_and_how_it_ended() {
            let ran = run_limited(&mut sh("printf hola; printf motivo >&2; exit 3"), ROOMY, MEGABYTE, || true).unwrap();

            assert_eq!((ran.code, ran.stdout.as_str(), ran.stderr.as_str()), (Some(3), "hola", "motivo"));
        }

        #[test]
        fn a_helper_that_never_comes_back_is_cut_at_the_limit() {
            let started = Instant::now();
            let stopped = run_limited(&mut sh("exec sleep 30"), Duration::from_millis(150), MEGABYTE, || true);

            assert_eq!(stopped.unwrap_err(), Stopped::TimedOut);
            assert!(started.elapsed() < Duration::from_secs(5), "no espera a que el ayudante termine solo");
        }

        #[test]
        fn putting_daimon_away_cuts_the_helper_right_there() {
            let started = Instant::now();
            let stopped = run_limited(&mut sh("exec sleep 30"), ROOMY, MEGABYTE, || false);

            assert_eq!(stopped.unwrap_err(), Stopped::Cancelled);
            assert!(started.elapsed() < Duration::from_secs(5));
        }

        /// Una captura pesa más que el búfer de una tubería (64 KiB): si nadie la va leyendo
        /// mientras el ayudante escribe, los dos se quedan esperándose.
        #[test]
        fn an_image_bigger_than_a_pipe_buffer_arrives_whole() {
            let ran = run_limited(&mut sh("head -c 300000 /dev/zero | tr '\\0' A"), ROOMY, MEGABYTE, || true).unwrap();

            assert_eq!(ran.stdout.len(), 300_000);
        }

        /// El ayudante terminó pero un proceso que él lanzó heredó su salida y la tiene abierta:
        /// leerla "hasta el final" esperaba a ESE proceso, sin plazo y con el candado tomado.
        #[test]
        fn a_helper_that_left_someone_holding_its_output_does_not_hang_the_caller() {
            let started = Instant::now();
            let stopped = run_limited(&mut sh("sleep 30 & printf hola"), ROOMY, MEGABYTE, || true);

            assert_eq!(stopped.unwrap_err(), Stopped::TimedOut);
            assert!(started.elapsed() < Duration::from_secs(10));
        }

        #[test]
        fn output_past_the_cap_is_refused_instead_of_filling_memory() {
            let stopped = run_limited(&mut sh("head -c 300000 /dev/zero | tr '\\0' A"), ROOMY, 1000, || true);

            assert_eq!(stopped.unwrap_err(), Stopped::TooBig);
        }

        #[test]
        fn a_missing_program_is_a_launch_failure() {
            let mut missing = Command::new("/no/existe/daimon-ayudante");

            assert_eq!(run_limited(&mut missing, ROOMY, MEGABYTE, || true).unwrap_err(), Stopped::Launch(std::io::ErrorKind::NotFound));
        }
    }

    /// "Olvidar el permiso" se toca en la ventana principal. Esperar a que termine una captura
    /// —que la primera vez espera a la persona en el diálogo del sistema, hasta dos minutos—
    /// congelaba toda la app.
    #[test]
    fn forgetting_during_a_capture_says_so_instead_of_waiting() {
        let _alone = alone();
        let path = std::env::temp_dir().join(format!("daimon-token-busy-{}", std::process::id()));
        std::fs::write(&path, "token").unwrap();

        let capturing = CAPTURING.lock().unwrap();
        let refused = forget_when_idle(&path, |_| panic!("con una captura en curso no se retira nada"));
        drop(capturing);

        assert!(refused.unwrap_err().contains("mirando la pantalla"));
        assert!(path.exists(), "el token no se borra con una captura en curso");
        assert_eq!(forget_when_idle(&path, |_| Ok(())), Ok(true));
        assert!(!path.exists());
    }

    /// Borrar sólo el token de Daimon dejaba el permiso vivo en el sistema: quien tuviera una
    /// copia del token podía seguir mirando sin diálogo. Olvidar es también retirarlo allá, y
    /// para eso el token tiene que seguir en su archivo mientras se lo retira.
    #[test]
    fn forgetting_withdraws_the_permission_from_the_system_before_dropping_the_token() {
        let _alone = alone();
        let path = std::env::temp_dir().join(format!("daimon-token-revoke-{}", std::process::id()));
        std::fs::write(&path, "token").unwrap();
        let seen = std::cell::Cell::new(false);

        let forgot = forget_when_idle(&path, |token| {
            seen.set(token.exists());
            Ok(())
        });

        assert_eq!(forgot, Ok(true));
        assert!(seen.get(), "el sistema se entera mientras el token todavía está");
        assert!(!path.exists());
    }

    #[test]
    fn if_the_system_does_not_withdraw_it_daimon_forgets_anyway_and_says_so() {
        let _alone = alone();
        let path = std::env::temp_dir().join(format!("daimon-token-stuck-{}", std::process::id()));
        std::fs::write(&path, "token").unwrap();

        let forgot = forget_when_idle(&path, |_| Err("el almacén de permisos no contesta".into()));

        let reason = forgot.unwrap_err();
        assert!(reason.contains("el almacén de permisos no contesta"));
        assert!(reason.contains("Daimon ya no lo tiene"));
        assert!(!path.exists(), "Daimon deja de poder usarlo igual");
    }

    /// Los dos pasos pueden fallar a la vez, y el aviso tiene que decir los dos: antes el
    /// del token tapaba al del sistema.
    #[cfg(unix)]
    #[test]
    fn when_neither_the_system_nor_the_token_gives_way_both_are_told() {
        use std::os::unix::fs::PermissionsExt;
        let _alone = alone();
        let dir = std::env::temp_dir().join(format!("daimon-token-locked-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("token");
        std::fs::write(&path, "token").unwrap();
        // De un directorio sin permiso de escritura no se puede borrar nada.
        std::fs::set_permissions(&dir, std::fs::Permissions::from_mode(0o555)).unwrap();

        let forgot = forget_when_idle(&path, |_| Err("el almacén de permisos no contesta".into()));

        std::fs::set_permissions(&dir, std::fs::Permissions::from_mode(0o755)).unwrap();
        let _ = std::fs::remove_dir_all(&dir);
        let reason = forgot.unwrap_err();
        assert!(reason.contains("No se pudo olvidar"), "{reason}");
        assert!(reason.contains("el almacén de permisos no contesta"), "{reason}");
    }

    #[test]
    fn with_nothing_saved_there_is_nothing_to_withdraw() {
        let _alone = alone();
        let path = std::env::temp_dir().join(format!("daimon-token-none-{}", std::process::id()));

        assert_eq!(forget_when_idle(&path, |_| panic!("no hay nada que retirar")), Ok(false));
    }

    #[test]
    fn the_withdrawal_helper_is_read_by_its_exit_code() {
        assert_eq!(withdrawal(Ok(Ran { code: Some(0), stdout: String::new(), stderr: String::new() })), Ok(()));
        let failed = withdrawal(Ok(Ran { code: Some(4), stdout: String::new(), stderr: "aviso\nel sistema no contestó\n".into() }));
        assert_eq!(failed.unwrap_err(), "el sistema no contestó");
        assert!(withdrawal(Ok(Ran { code: Some(1), stdout: String::new(), stderr: String::new() })).is_err());
        // No es una captura lo que tardó: el aviso no puede hablar de capturar.
        let slow = withdrawal(Err(Stopped::TimedOut)).unwrap_err();
        assert!(slow.contains("tardó demasiado") && !slow.contains("captura"), "{slow}");
    }

    /// Con dos pantallas compartidas llegan dos imágenes, cada una con su lugar en el escritorio:
    /// la estela dibuja los trazos encima de la que corresponde.
    #[test]
    fn every_shared_screen_arrives_with_its_place() {
        let frames = split_frames("frame 0 359 1920 1080 /9j/AAAA\nframe 1920 0 1920 1080 /9j/BBBB\n");
        assert_eq!(
            frames,
            vec![
                CapturedScreen { x: 0, y: 359, width: 1920, height: 1080, image: "/9j/AAAA".into() },
                CapturedScreen { x: 1920, y: 0, width: 1920, height: 1080, image: "/9j/BBBB".into() },
            ]
        );
    }

    #[test]
    fn a_screen_without_a_place_is_still_a_capture() {
        assert_eq!(
            split_frames("frame - - - - /9j/AAAA\n"),
            vec![CapturedScreen { x: 0, y: 0, width: 0, height: 0, image: "/9j/AAAA".into() }]
        );
        // Una pantalla a la izquierda o arriba de la principal tiene coordenadas negativas.
        assert_eq!(split_frames("frame -1920 -200 1920 1080 /9j/AAAA")[0].x, -1920);
    }

    #[test]
    fn a_broken_line_is_dropped_and_the_others_survive() {
        let frames = split_frames("frame uno dos 3 4 /9j/AAAA\nframe 0 0 1920 1080\naviso suelto\nframe 0 0 1920 1080 /9j/BBBB\n");
        assert_eq!(frames.len(), 1);
        assert_eq!(frames[0].image, "/9j/BBBB");
        assert!(split_frames("").is_empty());
        assert!(split_frames("  \n").is_empty());
    }

    /// El contrato con el ayudante, leído de su propio código: la línea que escribe por
    /// pantalla (con lugar o con `- - - -`) es la que `split_frames` lee. Si cambia el formato
    /// de un lado y no del otro, la captura sale vacía.
    #[test]
    fn the_portal_helper_writes_what_split_frames_reads() {
        // Se compara el texto del ayudante a propósito: si cambió sólo la forma (comillas,
        // espacios), actualizá acá el texto; si cambió el formato, también `split_frames`.
        assert!(super::HELPER.contains(r#"sys.stdout.write(f"frame {where} {image}\n")"#), "cambió cómo escribe cada pantalla");
        assert!(
            super::HELPER.contains(r#"where = f"{place[0]} {place[1]} {size[0]} {size[1]}" if place and size else "- - - -""#),
            "cambió cómo escribe el lugar de cada pantalla"
        );
        // Las dos formas de la línea, armadas como las arma el ayudante.
        let with_place = format!("frame {} {}\n", "0 359 1920 1080", "/9j/AAAA");
        let without_place = format!("frame {} {}\n", "- - - -", "/9j/BBBB");
        let screens = split_frames(&(with_place + &without_place));
        assert_eq!(screens.len(), 2);
        assert_eq!((screens[0].x, screens[0].y, screens[0].width), (0, 359, 1920));
        assert_eq!(screens[1].width, 0);
    }

    #[test]
    fn a_good_capture_returns_the_screens() {
        let screens = outcome(Some(0), "frame 0 0 1920 1080 /9j/AAAA\n", "").unwrap();
        assert_eq!(screens.len(), 1);
        assert_eq!(screens[0].image, "/9j/AAAA");
    }

    #[test]
    fn exiting_ok_without_an_image_is_not_a_success() {
        assert!(outcome(Some(0), "  \n", "").is_err());
        assert!(outcome(Some(0), "frame 0 0 1920 1080\n", "").is_err());
    }

    #[test]
    fn every_reason_has_its_own_message() {
        assert_eq!(outcome(Some(2), "", "la persona no aceptó").unwrap_err(), "No aceptaste compartir la pantalla.");
        assert!(outcome(Some(3), "", "").unwrap_err().contains("Alt+Tab"));
        assert_eq!(
            outcome(Some(4), "", "aviso de gstreamer\nla pantalla no mandó ninguna imagen\n").unwrap_err(),
            "No se pudo capturar la pantalla: la pantalla no mandó ninguna imagen."
        );
    }

    #[test]
    fn a_system_missing_the_pieces_says_which_ones() {
        let missing = "Traceback (most recent call last):\nModuleNotFoundError: No module named 'gi'\n";
        assert!(outcome(Some(1), "", missing).unwrap_err().contains("python3-gi"));
        assert!(outcome(Some(1), "", "no element \"pipewiresrc\"").unwrap_err().contains("gstreamer1.0-pipewire"));
    }

    #[test]
    fn a_failure_without_a_reason_does_not_invent_one() {
        assert_eq!(outcome(None, "", "").unwrap_err(), "No se pudo capturar la pantalla.");
        assert_eq!(outcome(Some(1), "", "").unwrap_err(), "No se pudo capturar la pantalla.");
    }

    #[test]
    fn a_missing_python_is_told_apart_from_a_launch_that_failed() {
        assert!(launch_error(std::io::ErrorKind::NotFound).contains("/usr/bin/python3"));
        let denied = launch_error(std::io::ErrorKind::PermissionDenied);
        assert!(denied.starts_with("No se pudo iniciar la captura") && !denied.contains("hace falta"));
    }

    #[test]
    fn forgetting_removes_the_token_and_doing_it_twice_is_not_an_error() {
        let path = std::env::temp_dir().join(format!("daimon-token-test-{}", std::process::id()));
        std::fs::write(&path, "token").unwrap();

        assert_eq!(forget_token(&path), Ok(true));
        assert!(!path.exists());
        assert_eq!(forget_token(&path), Ok(false));
    }

    #[test]
    fn a_token_that_cannot_be_removed_says_so() {
        // Un directorio no se borra con `remove_file`: el permiso NO quedó olvidado y hay que decirlo.
        let dir = std::env::temp_dir().join(format!("daimon-token-dir-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();

        assert!(forget_token(&dir).unwrap_err().starts_with("No se pudo olvidar"));
        std::fs::remove_dir(&dir).unwrap();
    }
}
