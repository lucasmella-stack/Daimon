//! La estela: mientras Daimon mira, el mouse deja un trazo flúor y lo que se dibuja con el botón
//! apretado es lo que se le señala.
//!
//! La dibuja un ayudante, con una ventana transparente por pantalla. En Linux es
//! `scripts/estela_overlay.py` en XWayland, con ventanas override-redirect. Una ventana de Tauri
//! no sirve ahí: en GNOME sobre Wayland no se puede ubicar en otra pantalla, y pasarla a pantalla
//! completa se anima y esconde las barras. Las override-redirect no se animan, no piden foco y se
//! ubican exacto (probado con Lucas el 18/10/2026). En Windows el ayudante es `win_estela.rs`, que
//! hace lo mismo con ventanas Win32 por capas: el contrato de órdenes y eventos es el mismo, así
//! que todo lo de acá abajo —`order`, el `ready`, la pantallita y el «se fue -> cancel»— se
//! comparte.

#[cfg(target_os = "linux")]
use std::io::{BufRead, BufReader, Write};
#[cfg(any(target_os = "linux", test))]
use std::process::Command;
#[cfg(target_os = "linux")]
use std::process::{Child, ChildStdin, Stdio};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::mpsc;
use std::sync::Mutex;
use std::time::Duration;

use tauri::{AppHandle, Manager};

use crate::actions::{custom_event_script, EVENT_ESTELA};
use crate::screen::{self, ScreenOverlayState, SCREEN_WINDOW};

/// El ayudante de Linux es este script de Python; en Windows no hace falta (es Win32 de verdad).
#[cfg(any(target_os = "linux", test))]
const HELPER: &str = include_str!("../scripts/estela_overlay.py");
/// El amarillo flúor que Lucas eligió en el prototipo (18/10/2026). Lo usa también el shell al
/// dibujar los trazos sobre la captura (`app/estela.ts`): un test los mantiene iguales.
const ESTELA_COLOR: &str = "#e8ff2e";
/// Cómo le llega el color al ayudante en Linux.
#[cfg(any(target_os = "linux", test))]
const COLOR_ENV: &str = "DAIMON_ESTELA_COLOR";
/// Cuánto se espera a que el ayudante diga que está listo. Arranca en menos de medio segundo.
const READY_WAIT: Duration = Duration::from_secs(3);

/// El ayudante, vivo desde la primera vez que se mira hasta que se cierra la app.
pub struct EstelaHelper(Mutex<Option<Helper>>);

impl EstelaHelper {
    pub fn new() -> Self {
        Self(Mutex::new(None))
    }
}

/// El ayudante visto desde acá: algo a lo que se le escriben líneas y de lo que se leen líneas.
/// En Linux es el proceso Python; en Windows, el hilo Win32 de `win_estela`. Todo lo demás
/// —`order`, la espera del `ready`, el reparto a la pantallita y el «se fue -> cancel»— es igual
/// para los dos, y por eso vive una sola vez.
struct Helper {
    /// El proceso se guarda para que siga vivo mientras el ayudante esté en uso; no hace falta
    /// leerlo. El guion bajo es a propósito: nadie lo consulta, sólo se posee.
    #[cfg(target_os = "linux")]
    _child: Child,
    orders: Orders,
    /// Distingue a este ayudante de uno que lo reemplace: el hilo que lo lee no puede olvidar
    /// al nuevo cuando se muere el viejo.
    id: u64,
}

/// A dónde van las órdenes. En Linux al stdin del Python; en Windows al canal del hilo Win32.
#[cfg(target_os = "linux")]
type Orders = ChildStdin;
#[cfg(windows)]
type Orders = mpsc::Sender<String>;
#[cfg(not(any(target_os = "linux", windows)))]
type Orders = ();

/// Una orden, una línea. En Windows `send` falla cuando el ayudante ya terminó, que es el mismo
/// caso que un stdin roto en Linux.
#[cfg(target_os = "linux")]
fn write_order(orders: &mut Orders, line: &str) -> std::io::Result<()> {
    writeln!(orders, "{line}").and_then(|_| orders.flush())
}

#[cfg(windows)]
fn write_order(orders: &mut Orders, line: &str) -> std::io::Result<()> {
    orders.send(line.to_string()).map_err(|_| {
        std::io::Error::new(std::io::ErrorKind::BrokenPipe, "el ayudante de la estela terminó")
    })
}

#[cfg(not(any(target_os = "linux", windows)))]
fn write_order(_: &mut Orders, _: &str) -> std::io::Result<()> {
    Err(std::io::Error::new(std::io::ErrorKind::Unsupported, "la estela no está en este sistema"))
}

/// Los identificadores salen de acá y no de la plataforma: el `Child` de Linux tiene `id()` pero
/// el hilo de Windows no, y los dos necesitan el mismo trato.
static HELPER_IDS: AtomicU64 = AtomicU64::new(1);

fn next_helper_id() -> u64 {
    HELPER_IDS.fetch_add(1, Ordering::Relaxed)
}

/// Lo que cuenta el ayudante, una línea JSON por novedad.
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(tag = "ev", rename_all = "lowercase")]
pub enum EstelaEvent {
    Ready,
    Pointer { x: i32, y: i32 },
    Stroke { points: Vec<(i32, i32)> },
    Cancel,
    /// 20 s sin trazos: el ayudante ya escondió la capa. La cuenta es suya porque la pantallita
    /// queda tapada y WebKitGTK frena los relojes de una ventana tapada.
    Idle,
}

/// Una línea del ayudante. Lo que no se entiende se ignora; un trazo de un solo punto no es trazo.
pub fn parse_event(line: &str) -> Option<EstelaEvent> {
    match serde_json::from_str(line).ok()? {
        EstelaEvent::Stroke { points } if points.len() < 2 => None,
        event => Some(event),
    }
}

/// Cómo se mira: hablando (Alt+Z) o para escribir (Alt+C, el botón señalar).
fn estela_mode(mode: &str) -> Result<&'static str, String> {
    match mode {
        "voz" => Ok("voz"),
        "texto" => Ok("texto"),
        other => Err(format!("No hay una forma de mirar llamada «{other}».")),
    }
}

/// Posición, tamaño y escala de la ventana.
type WindowRect = ((i32, i32), (u32, u32), f64);

/// Dónde está la pantallita, para que la capa no tome el mouse ahí: con la estela prendida, el
/// dedo de la pantallita la apaga (la capa se comía el clic). En píxeles lógicos,
/// como los cuenta el ayudante; sin ventana, `hole` solo borra el hueco anterior.
fn hole_order(window: Option<WindowRect>) -> String {
    match window {
        Some(((x, y), (width, height), scale)) if scale > 0.0 => {
            let logical = |value: f64| (value / scale).round() as i64;
            format!(
                "hole {} {} {} {}",
                logical(x.into()),
                logical(y.into()),
                logical(width.into()),
                logical(height.into())
            )
        }
        _ => "hole".to_string(),
    }
}

/// La ventana de la pantallita en el escritorio: posición, tamaño (físicos) y escala.
fn screen_window_rect(app: &AppHandle) -> Option<WindowRect> {
    let screen = app.get_webview_window(SCREEN_WINDOW)?;
    let position = screen.outer_position().ok()?;
    let size = screen.outer_size().ok()?;
    let scale = screen.scale_factor().ok()?;
    Some(((position.x, position.y), (size.width, size.height), scale))
}

/// Lo que dijo el ayudante de Linux al no poder arrancar, para la persona.
#[cfg(any(target_os = "linux", test))]
pub fn helper_failure(stderr: &str) -> String {
    if stderr.contains("No module named 'gi'") {
        return "No se puede dibujar sobre la pantalla: falta PyGObject en el sistema (python3-gi).".into();
    }
    if stderr.contains("Namespace Gtk not available") || stderr.contains("Namespace Gdk not available") {
        return "No se puede dibujar sobre la pantalla: falta GTK 3 para Python (gir1.2-gtk-3.0).".into();
    }
    match stderr.lines().rev().map(str::trim).find(|line| !line.is_empty()) {
        Some(reason) => format!("No se puede dibujar sobre la pantalla: {reason}."),
        None => "No se puede dibujar sobre la pantalla: el ayudante de la estela no arrancó.".into(),
    }
}

/// Deja listo el ayudante, sin mostrar nada. Se pide ANTES del permiso de pantalla: si no se
/// puede dibujar, no se le pide la pantalla a la persona para nada.
#[tauri::command]
pub fn estela_ready(webview: tauri::Webview, app: AppHandle) -> Result<(), String> {
    screen::only_from_screen(webview.label())?;
    screen::only_while_out(app.state::<ScreenOverlayState>().is_enabled())?;
    order(&app, "ping")
}

/// Prende la estela. Sólo la pantallita la pide, y sólo con Daimon afuera.
#[tauri::command]
pub fn estela_start(mode: String, webview: tauri::Webview, app: AppHandle) -> Result<(), String> {
    screen::only_from_screen(webview.label())?;
    screen::only_while_out(app.state::<ScreenOverlayState>().is_enabled())?;
    let mode = estela_mode(&mode)?;
    order(&app, &hole_order(screen_window_rect(&app)))?;
    order(&app, &format!("start {mode}"))
}

/// Apaga la estela y borra lo dibujado.
#[tauri::command]
pub fn estela_stop(webview: tauri::Webview, app: AppHandle) -> Result<(), String> {
    screen::only_from_screen(webview.label())?;
    stop_now(&app);
    Ok(())
}

/// La apaga sin preguntar quién: al guardar a Daimon no puede quedar dibujando.
pub fn stop_now(app: &AppHandle) {
    let state = app.state::<EstelaHelper>();
    let mut helper = state.0.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    if let Some(helper) = helper.as_mut() {
        let _ = write_order(&mut helper.orders, "stop");
    }
}

/// Le da una orden al ayudante; si no está (o se fue), lo lanza primero.
fn order(app: &AppHandle, line: &str) -> Result<(), String> {
    let state = app.state::<EstelaHelper>();
    let mut helper = state.0.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    if let Some(existing) = helper.as_mut() {
        if write_order(&mut existing.orders, line).is_ok() {
            return Ok(());
        }
        // Se fue sin avisar: se lanza de nuevo.
        *helper = None;
    }
    let mut launched = launch(app)?;
    write_order(&mut launched.orders, line)
        .map_err(|error| format!("No se puede dibujar sobre la pantalla: {error}"))?;
    *helper = Some(launched);
    Ok(())
}

/// El ayudante de Linux, con el color que le toca.
#[cfg(any(target_os = "linux", test))]
fn helper_command() -> Command {
    let mut helper = crate::python_helper::command(HELPER);
    helper.env(COLOR_ENV, ESTELA_COLOR);
    helper
}

/// Lanza el ayudante de Linux y espera su "listo". Lo que cuenta después va a la pantallita.
#[cfg(target_os = "linux")]
fn launch(app: &AppHandle) -> Result<Helper, String> {
    let mut child = helper_command()
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|error| format!("No se puede dibujar sobre la pantalla: {error}"))?;
    let (Some(input), Some(output), Some(errors)) = (child.stdin.take(), child.stdout.take(), child.stderr.take()) else {
        let _ = child.kill();
        let _ = child.wait();
        return Err("No se puede dibujar sobre la pantalla.".into());
    };
    // Lo que dice por stderr va al registro de la app, y se guarda por si no llega a arrancar:
    // es el motivo que se le cuenta a la persona.
    let said = std::sync::Arc::new(Mutex::new(String::new()));
    let keep = said.clone();
    let reader = std::thread::spawn(move || {
        for line in BufReader::new(errors).lines().map_while(Result::ok) {
            eprintln!("[daimon] estela: {line}");
            let mut text = keep.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
            text.push_str(&line);
            text.push('\n');
        }
    });
    let (ready, is_ready) = mpsc::channel();
    let id = next_helper_id();
    listen(app, id, BufReader::new(output).lines().map_while(Result::ok), ready);
    if is_ready.recv_timeout(READY_WAIT).is_err() {
        let _ = child.kill();
        let _ = child.wait();
        let _ = reader.join();
        let said = said.lock().unwrap_or_else(|poisoned| poisoned.into_inner()).clone();
        return Err(helper_failure(&said));
    }
    Ok(Helper { _child: child, orders: input, id })
}

/// Lanza el ayudante de Windows (la capa Win32, en su propio hilo) y espera su "listo".
#[cfg(windows)]
fn launch(app: &AppHandle) -> Result<Helper, String> {
    // El color tiene un solo dueño, `ESTELA_COLOR`: el ayudante de Windows no lo lee del entorno
    // como el Python, se lo pasa estela.rs por acá.
    let (orders, events) = crate::win_estela::spawn(ESTELA_COLOR);
    let (ready, is_ready) = mpsc::channel();
    let id = next_helper_id();
    listen(app, id, events, ready);
    if is_ready.recv_timeout(READY_WAIT).is_err() {
        return Err("No se puede dibujar sobre la pantalla: la capa de la estela no arrancó.".into());
    }
    Ok(Helper { orders, id })
}

#[cfg(not(any(target_os = "linux", windows)))]
fn launch(_app: &AppHandle) -> Result<Helper, String> {
    Err("La estela sólo está en Linux y Windows.".into())
}

/// El hilo que lee al ayudante, igual para el Python y para la capa Win32: el primer `ready`
/// despierta a quien lo lanzó, lo demás va a la pantallita y, cuando se cierra el canal, se
/// olvida al ayudante (sólo si sigue siendo éste) y se avisa `cancel` como hoy.
fn listen(app: &AppHandle, id: u64, lines: impl IntoIterator<Item = String> + Send + 'static, ready: mpsc::Sender<()>) {
    let handle = app.clone();
    std::thread::spawn(move || {
        let mut ready = Some(ready);
        for line in lines {
            match parse_event(&line) {
                Some(EstelaEvent::Ready) => {
                    if let Some(ready) = ready.take() {
                        let _ = ready.send(());
                    }
                }
                Some(event) => tell_screen(&handle, &event),
                None => {}
            }
        }
        // Se fue. Primero se suelta el "listo" (si nunca llegó, quien lo lanzó deja de esperar ya),
        // después se olvida, sólo si sigue siendo éste: uno nuevo pudo ocupar su lugar.
        drop(ready);
        {
            let state = handle.state::<EstelaHelper>();
            let mut helper = state.0.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
            if helper.as_ref().is_some_and(|helper| helper.id == id) {
                helper.take();
            }
        }
        // Si estaba dibujando, la pantallita se entera como si hubieran cancelado.
        tell_screen(&handle, &EstelaEvent::Cancel);
    });
}

/// Lo que dijo el ayudante, a la pantallita, desde el hilo principal.
fn tell_screen(app: &AppHandle, event: &EstelaEvent) {
    let Ok(json) = serde_json::to_string(event) else {
        return;
    };
    let handle = app.clone();
    let _ = app.run_on_main_thread(move || {
        if let Some(screen) = handle.get_webview_window(SCREEN_WINDOW) {
            if let Ok(script) = custom_event_script(EVENT_ESTELA, Some(&json)) {
                let _ = screen.eval(&script);
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::{
        estela_mode, helper_command, helper_failure, hole_order, parse_event, EstelaEvent, COLOR_ENV, ESTELA_COLOR, HELPER,
    };

    #[test]
    fn the_layer_leaves_the_screen_window_free_in_logical_pixels() {
        assert_eq!(hole_order(Some(((100, 200), (172, 172), 1.0))), "hole 100 200 172 172");
        assert_eq!(hole_order(Some(((200, 400), (344, 344), 2.0))), "hole 100 200 172 172");
        assert_eq!(hole_order(Some(((-1920, 0), (172, 172), 1.0))), "hole -1920 0 172 172");
        assert_eq!(hole_order(None), "hole");
        assert_eq!(hole_order(Some(((0, 0), (10, 10), 0.0))), "hole");
    }

    #[test]
    fn the_helper_lines_become_events() {
        assert_eq!(parse_event(r#"{"ev":"ready"}"#), Some(EstelaEvent::Ready));
        assert_eq!(parse_event(r#"{"ev":"pointer","x":2020,"y":-5}"#), Some(EstelaEvent::Pointer { x: 2020, y: -5 }));
        assert_eq!(parse_event(r#"{"ev":"cancel"}"#), Some(EstelaEvent::Cancel));
        // 20 s sin trazos: la cuenta es del ayudante (revisión final, I1).
        assert_eq!(parse_event(r#"{"ev":"idle"}"#), Some(EstelaEvent::Idle));
        assert_eq!(
            parse_event(r#"{"ev":"stroke","points":[[1,2],[3,4]]}"#),
            Some(EstelaEvent::Stroke { points: vec![(1, 2), (3, 4)] })
        );
    }

    #[test]
    fn anything_else_from_the_helper_is_ignored() {
        assert_eq!(parse_event(r#"{"ev":"stroke","points":[[1,2]]}"#), None);
        assert_eq!(parse_event(r#"{"ev":"stroke","points":[[1.5,2],[3,4]]}"#), None);
        assert_eq!(parse_event(r#"{"ev":"nuevo"}"#), None);
        assert_eq!(parse_event(r#"{"ev":"pointer","x":1}"#), None);
        assert_eq!(parse_event("{roto"), None);
        assert_eq!(parse_event(""), None);
    }

    #[test]
    fn the_event_travels_as_the_same_json_the_helper_speaks() {
        let json = serde_json::to_string(&EstelaEvent::Stroke { points: vec![(1, 2), (3, 4)] }).unwrap();
        assert_eq!(json, r#"{"ev":"stroke","points":[[1,2],[3,4]]}"#);
        assert_eq!(serde_json::to_string(&EstelaEvent::Cancel).unwrap(), r#"{"ev":"cancel"}"#);
    }

    /// Revisión final, I2: lo que dijo el ayudante al no poder arrancar llega a la persona.
    #[test]
    fn a_helper_that_cannot_draw_says_why() {
        assert_eq!(
            helper_failure("aviso suelto\nno hay XWayland: no se puede dibujar sobre la pantalla\n"),
            "No se puede dibujar sobre la pantalla: no hay XWayland: no se puede dibujar sobre la pantalla."
        );
        let missing = "Traceback (most recent call last):\nModuleNotFoundError: No module named 'gi'\n";
        assert!(helper_failure(missing).contains("python3-gi"));
        assert!(helper_failure("Namespace Gtk not available\n").contains("gir1.2-gtk-3.0"));
        assert_eq!(helper_failure(""), "No se puede dibujar sobre la pantalla: el ayudante de la estela no arrancó.");
    }

    /// El color de la estela tiene un solo dueño: el ayudante lo recibe del Rust, y el Rust
    /// tiene que decir lo mismo que el shell, que dibuja los trazos sobre la captura.
    #[test]
    fn the_helper_draws_with_the_same_color_the_shell_marks_with() {
        let shell = include_str!("../../../shell/src/app/estela.ts");
        assert!(shell.contains(&format!("ESTELA_COLOR = '{ESTELA_COLOR}'")), "el shell usa otro color");
        let helper = helper_command();
        let color = helper.get_envs().find(|(key, _)| *key == COLOR_ENV).and_then(|(_, value)| value);
        assert_eq!(color.and_then(|value| value.to_str()), Some(ESTELA_COLOR));
    }

    /// El contrato con el ayudante, leído de su propio código: cada `say({"ev": ...})` que
    /// escribe tiene que entenderse acá, y cada evento de acá tiene que salir de allá. Si uno
    /// cambia el nombre de un evento sin el otro, la estela deja de andar sin un solo error.
    #[test]
    fn every_event_the_helper_says_is_understood_and_nothing_else() {
        let mut said: Vec<&str> = HELPER
            .split(r#"say({"ev": ""#)
            .skip(1)
            .filter_map(|rest| rest.split('"').next())
            .collect();
        said.sort_unstable();
        said.dedup();
        // Un ejemplo de cada evento del Rust. El `match` no compila si se agrega una variante
        // sin sumarla acá.
        let examples = [
            EstelaEvent::Ready,
            EstelaEvent::Pointer { x: 1, y: 2 },
            EstelaEvent::Stroke { points: vec![(1, 2), (3, 4)] },
            EstelaEvent::Cancel,
            EstelaEvent::Idle,
        ];
        for example in &examples {
            match example {
                EstelaEvent::Ready
                | EstelaEvent::Pointer { .. }
                | EstelaEvent::Stroke { .. }
                | EstelaEvent::Cancel
                | EstelaEvent::Idle => {}
            }
        }
        let mut understood: Vec<String> = Vec::new();
        for example in &examples {
            let line = serde_json::to_string(example).unwrap();
            assert_eq!(parse_event(&line).as_ref(), Some(example), "el Rust no relee su propio {line}");
            let name = serde_json::from_str::<serde_json::Value>(&line).unwrap()["ev"].as_str().unwrap().to_string();
            understood.push(name);
        }
        understood.sort_unstable();
        // Los dos sentidos: lo que dice el ayudante es lo que entiende el Rust, y nada más.
        assert_eq!(said, understood, "el ayudante y el Rust no hablan de los mismos eventos");
    }

    #[test]
    fn only_two_ways_of_looking() {
        assert_eq!(estela_mode("voz"), Ok("voz"));
        assert_eq!(estela_mode("texto"), Ok("texto"));
        assert!(estela_mode("x").is_err());
        assert!(estela_mode("").is_err());
    }
}
