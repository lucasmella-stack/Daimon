//! Los atajos GLOBALES: los Alt+letra del acompañante (Alt+Z hablar, Alt+X escribir, Alt+C
//! señalar: trae a Daimon si está guardado y prende la estela). El F2 de antes se retiró el 15/10/2026: repetía a Alt+C.

#[cfg(target_os = "linux")]
use std::io::{BufRead, BufReader};
use std::process::Child;
#[cfg(target_os = "linux")]
use std::process::Stdio;
use std::sync::mpsc::{self, RecvTimeoutError};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use tauri::{AppHandle, Manager};

use crate::actions::{custom_event_script, EVENT_SCREEN_SELECT, EVENT_SCREEN_WRITE, EVENT_SHORTCUT, EVENT_SHORTCUTS_STATE};
use crate::holds::{parse_line, Edge, Holds, Line, Repeat};
use crate::screen::{self, ScreenOverlayState, ScreenSelectWanted, MAIN_WINDOW, SCREEN_WINDOW};

// --- Los atajos del acompañante (Alt+letra) -------------------------------------------------
//
// En GNOME sobre Wayland una app no puede registrar teclas globales por su cuenta. Estos tres se
// le piden al sistema por su portal, que avisa también al soltar: es lo que necesita "mantener
// para hablar".
// El pedido lo hace un ayudante que queda corriendo (`scripts/shortcuts_portal.py`); acá se lee
// lo que escribe, se lo vuelve "apretó"/"soltó" confiables (`holds.rs`) y se despacha.

#[cfg(target_os = "linux")]
const HELPER: &str = include_str!("../scripts/shortcuts_portal.py");
/// El nombre con que Daimon se presenta ante el portal: el de su `.desktop`. Sin él, el sistema
/// lo identifica por quién lo lanzó y lo aprobado no se reconoce de un arranque al otro.
#[cfg(target_os = "linux")]
const APP_ID: &str = "daimon";
/// Id, tecla sugerida (la persona la puede cambiar en el diálogo del sistema) y descripción.
pub(crate) const SHORTCUTS: [(&str, &str, &str); 3] = [
    ("talk", "ALT+z", "Mantener para hablarle a Daimon"),
    ("write", "ALT+x", "Escribirle a Daimon"),
    ("toggle", "ALT+c", "Señalarle algo a Daimon"),
];
/// Cada cuánto se mira el reloj cuando no hay ninguna tecla apretada: sólo para notar que el
/// ayudante se fue.
const IDLE_WAIT: Duration = Duration::from_secs(3600);

/// El ayudante, vivo mientras viva la app. No se lo mata: tiene abierta la entrada que le dejó
/// la app y termina solo cuando se cierra.
pub struct ShortcutHelper(Mutex<Option<Child>>);

impl ShortcutHelper {
    pub fn new() -> Self {
        Self(Mutex::new(None))
    }
}

/// Cuántas teclas de atajo están apretadas ahora. Mientras quede alguna, la pantallita no
/// recibe el teclado (ver `screen::keyboard_can_be_taken`).
pub struct ShortcutKeysDown(std::sync::atomic::AtomicUsize);

impl ShortcutKeysDown {
    pub fn new() -> Self {
        Self(std::sync::atomic::AtomicUsize::new(0))
    }

    pub fn count(&self) -> usize {
        self.0.load(std::sync::atomic::Ordering::Relaxed)
    }

    // `try_update`, su nombre nuevo, no existe en los Rust de antes: con este compila en todos.
    #[allow(deprecated)]
    fn note(&self, edge: &Edge) {
        use std::sync::atomic::Ordering::Relaxed;
        match edge {
            Edge::Down(_) => {
                self.0.fetch_add(1, Relaxed);
            }
            // Nunca por debajo de cero: un "soltó" de más no puede dejar la cuenta rota.
            Edge::Up(_) => {
                let _ = self.0.fetch_update(Relaxed, Relaxed, |down| Some(down.saturating_sub(1)));
            }
        }
    }
}

/// Qué atajos aprobó el sistema, para que la app sepa si puede dibujar Alt+Z / Alt+X
/// (el recorrido de Ajustes no muestra teclas que no andan).
#[derive(Debug, Default, Clone, PartialEq, Eq, serde::Serialize)]
pub struct ShortcutsStatus {
    /// Id del atajo y el texto con que quedó (la persona lo puede cambiar en el diálogo).
    pub bound: Vec<(String, String)>,
    /// Por qué el sistema no los aprobó, si no los aprobó.
    pub failed: Option<String>,
}

impl ShortcutsStatus {
    /// Suma lo que dijo el ayudante. Devuelve si cambió algo (para avisar sólo entonces).
    pub fn apply(&mut self, line: &Line) -> bool {
        match line {
            Line::Bound { id, trigger } => {
                self.bound.retain(|(known, _)| known != id);
                self.bound.push((id.clone(), trigger.clone()));
                self.failed = None;
                true
            }
            Line::Failed(reason) => {
                self.bound.clear();
                self.failed = Some(reason.clone());
                true
            }
            _ => false,
        }
    }
}

/// El estado de los atajos, para quien lo pregunte tarde (`shortcuts_state`).
pub struct ShortcutsState(pub Mutex<ShortcutsStatus>);

impl ShortcutsState {
    pub fn new() -> Self {
        Self(Mutex::new(ShortcutsStatus::default()))
    }
}

/// La app lo pregunta al abrir el recorrido: los atajos se aprueban al arrancar, antes de
/// que nadie escuche el evento.
#[tauri::command]
pub fn shortcuts_state(app: AppHandle) -> ShortcutsStatus {
    app.state::<ShortcutsState>().0.lock().unwrap_or_else(|p| p.into_inner()).clone()
}

/// Lo que un atajo le pide a Daimon.
#[derive(Debug, PartialEq, Eq, Clone, Copy)]
pub enum ShortcutAction {
    TalkStart,
    TalkEnd,
    Write,
    Toggle,
}

impl ShortcutAction {
    /// El nombre con que viaja a la ventana principal (`useGlobalShortcutActions`).
    pub fn as_str(self) -> &'static str {
        match self {
            Self::TalkStart => "talk-start",
            Self::TalkEnd => "talk-end",
            Self::Write => "write",
            Self::Toggle => "toggle",
        }
    }
}

/// Hablar dura lo que dura la tecla apretada; escribir y traer pasan al apretar, y soltar esas
/// teclas no es nada.
pub fn action_for(edge: &Edge) -> Option<ShortcutAction> {
    match edge {
        Edge::Down(id) if id == "talk" => Some(ShortcutAction::TalkStart),
        Edge::Up(id) if id == "talk" => Some(ShortcutAction::TalkEnd),
        Edge::Down(id) if id == "write" => Some(ShortcutAction::Write),
        Edge::Down(id) if id == "toggle" => Some(ShortcutAction::Toggle),
        _ => None,
    }
}

/// Pide los atajos al sistema y se queda escuchándolos. En Linux los pide al portal por el
/// ayudante; en Windows los toma con un hook nativo. En macOS sigue sin hacer nada.
pub fn listen_companion(app: &AppHandle) {
    #[cfg(target_os = "linux")]
    listen_linux(app);
    #[cfg(windows)]
    listen_windows(app);
    #[cfg(not(any(target_os = "linux", windows)))]
    let _ = app;
}

/// Linux: el ayudante del portal escribe las líneas por su salida.
#[cfg(target_os = "linux")]
fn listen_linux(app: &AppHandle) {
    let mut helper = crate::python_helper::command(HELPER);
    helper.arg(APP_ID);
    for (id, trigger, description) in SHORTCUTS {
        helper.arg(id).arg(trigger).arg(description);
    }
    // El stderr va al de la app: sin él, un PyGObject ausente o una excepción del ayudante dejaba
    // los atajos mudos sin una sola línea que dijera por qué.
    let mut child = match helper.stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::inherit()).spawn() {
        Ok(child) => child,
        Err(error) => {
            eprintln!("[daimon] atajos del acompañante no disponibles ({error})");
            return;
        }
    };
    let Some(stdout) = child.stdout.take() else {
        return;
    };
    *app.state::<ShortcutHelper>().0.lock().unwrap_or_else(|poisoned| poisoned.into_inner()) = Some(child);

    let (lines, read) = mpsc::channel();
    std::thread::spawn(move || {
        for line in BufReader::new(stdout).lines().map_while(Result::ok) {
            if lines.send(line).is_err() {
                break;
            }
        }
    });

    listen_lines(app, read);
}

/// Windows: el hook nativo manda las mismas líneas de texto que el ayudante de Linux.
#[cfg(windows)]
fn listen_windows(app: &AppHandle) {
    let (lines, read) = mpsc::channel();
    crate::win_hotkeys::start(lines);
    listen_lines(app, read);
}

/// El bucle que consume líneas, igual para el ayudante de Linux y para el hook de Windows.
fn listen_lines(app: &AppHandle, read: mpsc::Receiver<String>) {
    let app = app.clone();
    std::thread::spawn(move || {
        let started = Instant::now();
        let now = || started.elapsed().as_millis() as u64;
        // Hasta que el ayudante diga cómo repite el teclado, no se usa el silencio.
        let mut holds = Holds::new(Repeat { enabled: false, delay_ms: 0, interval_ms: 0 });
        loop {
            let wait = holds
                .next_deadline()
                .map(|at| Duration::from_millis(at.saturating_sub(now())))
                .unwrap_or(IDLE_WAIT);
            let edges = match read.recv_timeout(wait) {
                Ok(line) => match parse_line(&line) {
                    Some(line @ (Line::Bound { .. } | Line::Failed(_))) => {
                        match &line {
                            Line::Bound { id, trigger } => eprintln!("[daimon] atajo {id}: {trigger}"),
                            Line::Failed(reason) => eprintln!("[daimon] atajos del acompañante no disponibles: {reason}"),
                            _ => {}
                        }
                        announce_status(&app, &line);
                        Vec::new()
                    }
                    Some(Line::Activated(id)) => holds.activated(&id, now()).into_iter().collect(),
                    Some(Line::Deactivated(id)) => holds.deactivated(&id, now()).into_iter().collect(),
                    Some(Line::Repeat(repeat)) => {
                        holds.set_repeat(repeat);
                        Vec::new()
                    }
                    None => Vec::new(),
                },
                Err(RecvTimeoutError::Timeout) => holds.tick(now()),
                // El ayudante se fue: lo que estuviera apretado se suelta, se dice y se termina.
                Err(RecvTimeoutError::Disconnected) => {
                    for edge in holds.tick(u64::MAX) {
                        dispatch(&app, &edge);
                    }
                    let helper = app.state::<ShortcutHelper>().0.lock().unwrap_or_else(|p| p.into_inner()).take();
                    let status = helper.and_then(|mut child| child.wait().ok());
                    eprintln!("{}", helper_gone_notice(status.and_then(|s| s.code())));
                    break;
                }
            };
            for edge in edges {
                dispatch(&app, &edge);
            }
        }
    });
}

/// Guarda lo que el sistema aprobó y se lo cuenta a la ventana principal.
fn announce_status(app: &AppHandle, line: &Line) {
    let status = {
        let state = app.state::<ShortcutsState>();
        let mut status = state.0.lock().unwrap_or_else(|p| p.into_inner());
        if !status.apply(line) {
            return;
        }
        status.clone()
    };
    let Ok(json) = serde_json::to_string(&status) else {
        return;
    };
    let handle = app.clone();
    let _ = app.run_on_main_thread(move || {
        if let Some(main) = handle.get_webview_window(MAIN_WINDOW) {
            if let Ok(script) = custom_event_script(EVENT_SHORTCUTS_STATE, Some(&json)) {
                let _ = main.eval(&script);
            }
        }
    });
}

/// Lo que queda en el log cuando el ayudante termina: sin esto los Alt+letra dejaban de andar
/// y nada decía que había que reiniciar la app.
#[cfg(not(windows))]
fn helper_gone_notice(exit_code: Option<i32>) -> String {
    let how = match exit_code {
        Some(code) => format!("salió con código {code}"),
        None => "terminó sin código de salida".to_string(),
    };
    format!("[daimon] el ayudante de atajos {how}: Alt+Z, Alt+X y Alt+C no responden hasta reiniciar Daimon")
}

/// En Windows no hay ayudante hijo: el que atiende es el hilo del hook y su fin no tiene código
/// de salida. Decir "el ayudante salió con código X" ahí sería inventar un proceso.
#[cfg(windows)]
fn helper_gone_notice(_exit_code: Option<i32>) -> String {
    "[daimon] el hook de atajos de Windows dejó de andar: Alt+Z, Alt+X y Alt+C no responden hasta reiniciar Daimon".to_string()
}

/// Lleva el atajo a quien lo atiende. Las ventanas sólo se tocan desde el hilo principal.
fn dispatch(app: &AppHandle, edge: &Edge) {
    app.state::<ShortcutKeysDown>().note(edge);
    if matches!(edge, Edge::Up(_)) {
        // Soltaron una tecla: si la pantallita esperaba el teclado, ahora se le puede dar.
        let handle = app.clone();
        let _ = app.run_on_main_thread(move || screen::grant_keyboard(&handle));
    }
    let Some(action) = action_for(edge) else {
        return;
    };
    let handle = app.clone();
    let _ = app.run_on_main_thread(move || {
        if action == ShortcutAction::Toggle {
            // Con Daimon afuera, Alt+C es de la pantallita (prende la estela), no de la app:
            // guardarlo queda para la cruz. Guardado, la app lo saca y la pantallita la prende
            // apenas aparece (`ScreenSelectWanted`).
            if handle.state::<ScreenOverlayState>().is_enabled() {
                if let Some(screen) = handle.get_webview_window(SCREEN_WINDOW) {
                    if let Ok(script) = custom_event_script(EVENT_SCREEN_SELECT, None) {
                        let _ = screen.eval(&script);
                    }
                }
                return;
            }
            // Traerlo con el atajo es traerlo para mostrarle algo: apenas aparezca, a señalar.
            handle.state::<ScreenSelectWanted>().ask();
        }
        if let Some(main) = handle.get_webview_window(MAIN_WINDOW) {
            if let Ok(script) = custom_event_script(EVENT_SHORTCUT, Some(action.as_str())) {
                let _ = main.eval(&script);
            }
        }
        if action == ShortcutAction::Write {
            // La caja vive en la pantallita: se le avisa a ella y se le da el teclado.
            if let Some(screen) = handle.get_webview_window(SCREEN_WINDOW) {
                if let Ok(script) = custom_event_script(EVENT_SCREEN_WRITE, None) {
                    let _ = screen.eval(&script);
                }
            }
            screen::want_keyboard(&handle);
        }
    });
}

#[cfg(test)]
mod tests {
    use super::{action_for, helper_gone_notice, ShortcutAction, ShortcutKeysDown, ShortcutsStatus, SHORTCUTS};
    use crate::holds::Line;

    /// La app dibuja Alt+Z / Alt+X sólo si el sistema los aprobó: el estado sigue al ayudante.
    #[test]
    fn the_status_follows_what_the_system_approved() {
        let mut status = ShortcutsStatus::default();
        assert!(status.apply(&Line::Bound { id: "talk".into(), trigger: "Alt+Z".into() }));
        assert!(status.apply(&Line::Bound { id: "write".into(), trigger: "Alt+X".into() }));
        assert!(status.apply(&Line::Bound { id: "talk".into(), trigger: "Alt+T".into() }));
        assert_eq!(
            status.bound,
            vec![("write".to_string(), "Alt+X".to_string()), ("talk".to_string(), "Alt+T".to_string())]
        );
        assert_eq!(status.failed, None);

        assert!(status.apply(&Line::Failed("la persona canceló".into())));
        assert!(status.bound.is_empty());
        assert_eq!(status.failed.as_deref(), Some("la persona canceló"));
        assert!(!status.apply(&Line::Activated("talk".into())));
    }

    /// Si el que atiende los atajos muere, el log tiene que decir qué dejó de andar y cómo se
    /// arregla. Linux tiene un ayudante hijo con código de salida; Windows, un hook sin proceso.
    #[test]
    fn a_dead_helper_leaves_a_line_saying_what_stopped_and_how_to_get_it_back() {
        let notice = helper_gone_notice(Some(4));
        assert!(notice.contains("reiniciar"), "{notice}");
        #[cfg(not(windows))]
        {
            assert!(notice.contains("código 4"), "{notice}");
            assert!(helper_gone_notice(None).contains("sin código"));
        }
        #[cfg(windows)]
        {
            assert!(notice.contains("hook"), "{notice}");
        }
    }

    /// La cuenta decide si la pantallita puede recibir el teclado: si se queda arriba de cero
    /// no lo recibe nunca más, y por debajo de cero no puede bajar.
    #[test]
    fn the_count_of_keys_down_follows_presses_and_releases_and_never_goes_below_zero() {
        let keys = ShortcutKeysDown::new();
        keys.note(&down("write"));
        keys.note(&down("talk"));
        assert_eq!(keys.count(), 2);
        keys.note(&up("write"));
        keys.note(&up("talk"));
        assert_eq!(keys.count(), 0);
        keys.note(&up("talk"));
        assert_eq!(keys.count(), 0);
    }
    use crate::holds::Edge;

    fn down(id: &str) -> Edge {
        Edge::Down(id.to_string())
    }
    fn up(id: &str) -> Edge {
        Edge::Up(id.to_string())
    }

    #[test]
    fn talking_lasts_as_long_as_the_key_is_held() {
        assert_eq!(action_for(&down("talk")), Some(ShortcutAction::TalkStart));
        assert_eq!(action_for(&up("talk")), Some(ShortcutAction::TalkEnd));
    }

    #[test]
    fn writing_and_summoning_happen_on_press_and_releasing_them_is_nothing() {
        assert_eq!(action_for(&down("write")), Some(ShortcutAction::Write));
        assert_eq!(action_for(&down("toggle")), Some(ShortcutAction::Toggle));
        assert_eq!(action_for(&up("write")), None);
        assert_eq!(action_for(&up("toggle")), None);
    }

    #[test]
    fn a_shortcut_nobody_asked_for_does_nothing() {
        assert_eq!(action_for(&down("otro")), None);
        assert_eq!(action_for(&up("")), None);
    }

    /// Cada atajo que se le pide al sistema tiene quién lo atienda: uno pedido y sin acción
    /// sería una tecla que el sistema le saca a las demás apps para nada.
    #[test]
    fn every_shortcut_asked_of_the_system_does_something_when_pressed() {
        for (id, _, _) in SHORTCUTS {
            assert!(action_for(&down(id)).is_some(), "{id}");
        }
    }

    /// Los nombres con que viajan a la app son los que espera `useGlobalShortcutActions`.
    #[test]
    fn actions_travel_under_the_names_the_shell_listens_for() {
        let names: Vec<_> = [ShortcutAction::TalkStart, ShortcutAction::TalkEnd, ShortcutAction::Write, ShortcutAction::Toggle]
            .iter()
            .map(|action| action.as_str())
            .collect();
        assert_eq!(names, ["talk-start", "talk-end", "write", "toggle"]);
    }
}
