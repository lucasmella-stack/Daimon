//! La ventana flotante de la pantallita: su estado, su tamaño/posición y el intercambio con la
//! ventana principal. Toda la matemática está en `layout`; acá solo se la aplicamos a Tauri.

use std::sync::{
    atomic::{AtomicBool, Ordering},
    Mutex,
};

use tauri::{AppHandle, LogicalSize, Manager, PhysicalPosition, WebviewWindow};

use crate::actions::{custom_event_script, EVENT_SCREEN_COLLAPSE, SUMMON_JS};
use crate::layout::{relayout, Parked, ScreenLayout, WorkArea};

pub const MAIN_WINDOW: &str = "main";
pub const SCREEN_WINDOW: &str = "screen";

/// ¿El pedido viene de la webview de la pantallita?
///
/// Capturar la pantalla, y mandar un cuadro o un mensaje al chat a nombre de la persona,
/// son cosas que sólo hace la pantallita. Sin esto cualquier JavaScript con el origen de la
/// app podía pedirlas —el HTML de un prototipo, por ejemplo—, y con el permiso de pantalla
/// ya dado la captura no muestra ningún diálogo.
pub fn only_from_screen(label: &str) -> Result<(), String> {
    if label == SCREEN_WINDOW {
        Ok(())
    } else {
        Err("Eso sólo lo puede pedir la pantallita de Daimon.".into())
    }
}

/// Lo que sólo pide la ventana principal (la clave de aprobación). Ni la pantallita, ni las ventanas
/// de sesión, ni el navegador. Los iframes de la principal (los prototipos del canvas) tampoco: el
/// puente de Tauri se inyecta sólo en el marco principal, y el iframe del canvas no tiene el origen de la app.
pub fn only_from_main(label: &str) -> Result<(), String> {
    if label == MAIN_WINDOW {
        Ok(())
    } else {
        Err("Eso sólo lo puede pedir la ventana principal de Daimon.".into())
    }
}

/// La pantalla sólo se mira mientras Daimon está afuera. La página de la pantallita sigue
/// viva con la ventana escondida: una cuenta para señalar que quedó corriendo capturaba la
/// pantalla y dejaba la captura lista para el próximo mensaje con Daimon ya guardado.
pub fn only_while_out(out: bool) -> Result<(), String> {
    if out {
        Ok(())
    } else {
        Err(PUT_AWAY.into())
    }
}

/// Lo que se dice cuando se pide la pantalla con Daimon guardado.
pub const PUT_AWAY: &str = "Daimon está guardado: no mira la pantalla.";

/// Qué hacer cuando cierran la ventana principal. No hay variante que la destruya: la app vive
/// en la bandeja y esa ventana es la que atiende todo (el chat, los atajos, la pantallita).
#[derive(Debug, PartialEq, Eq, Clone, Copy)]
pub enum MainClose {
    Hide,
    /// Con Daimon afuera, además se reafirma la pantallita: es lo único que queda a la vista.
    HideAndBringTheScreen,
}

pub fn on_main_close(overlay_active: bool) -> MainClose {
    if overlay_active {
        MainClose::HideAndBringTheScreen
    } else {
        MainClose::Hide
    }
}

/// ¿La pantallita del SO tiene que existir? Solo mientras haya una superficie real detrás
/// (compartir pantalla o un aviso proactivo): no es un lanzador permanente.
pub struct ScreenOverlayState(AtomicBool);

impl ScreenOverlayState {
    pub fn new() -> Self {
        Self(AtomicBool::new(false))
    }

    pub fn set(&self, enabled: bool) {
        self.0.store(enabled, Ordering::Relaxed);
    }

    pub fn is_enabled(&self) -> bool {
        self.0.load(Ordering::Relaxed)
    }
}

/// Trajeron a Daimon con el atajo: apenas aparezca, prende la estela para señalar.
pub struct ScreenSelectWanted(AtomicBool);

impl ScreenSelectWanted {
    pub fn new() -> Self {
        Self(AtomicBool::new(false))
    }

    pub fn ask(&self) {
        self.0.store(true, Ordering::Relaxed);
    }
}

/// La pantallita quiere el teclado (van a escribirle) y todavía no se
/// le pudo dar: ver `grant_keyboard`.
pub struct ScreenKeyboardWanted(AtomicBool);

impl ScreenKeyboardWanted {
    pub fn new() -> Self {
        Self(AtomicBool::new(false))
    }
}

/// ¿Se le puede dar el teclado ahora? Tiene que estar en pantalla, y no puede quedar ninguna
/// tecla de un atajo apretada: una ventana que recibe el teclado con una tecla abajo la ve
/// apretada, el sistema se guarda el "soltó" (era parte del atajo) y la tecla se repite sola
/// sin parar. Así Alt+X llenaba la caja de equis (9/10/2026).
pub fn keyboard_can_be_taken(wanted: bool, visible: bool, shortcut_keys_down: usize) -> bool {
    wanted && visible && shortcut_keys_down == 0
}

/// Dónde cae el centro de la pantallita dentro de la ventana, en px lógicos. Lo guardamos porque
/// es lo único que permite reposicionar sin que la pantallita salte (ver `layout::anchored_origin`).
pub struct ScreenCenter(Mutex<(f64, f64)>);

impl ScreenCenter {
    pub fn new() -> Self {
        let compact = ScreenLayout::compact();
        Self(Mutex::new((compact.center_x, compact.center_y)))
    }
}

/// Dónde volver cuando la ventana agrandada se achique (ver `layout::Parked`).
pub struct ScreenParked(Mutex<Option<Parked>>);

impl ScreenParked {
    pub fn new() -> Self {
        Self(Mutex::new(None))
    }
}

fn screen_window(app: &AppHandle) -> Option<WebviewWindow> {
    app.get_webview_window(SCREEN_WINDOW)
}

fn work_area(screen: &WebviewWindow) -> Option<WorkArea> {
    let monitor = screen.current_monitor().ok().flatten()?;
    let area = monitor.work_area();
    Some(WorkArea {
        x: area.position.x,
        y: area.position.y,
        width: area.size.width as i32,
        height: area.size.height as i32,
    })
}

/// Cambia el tamaño de la ventana de la pantallita DEJANDO LA PANTALLITA QUIETA en la pantalla.
///
/// No toca una ventana OCULTA: en GTK, redimensionar o mover una ventana que no
/// está en pantalla la MAPEA. Eso hacía que la pantallita apareciera sola al
/// llamar a Daimon: `summon_main` la esconde, enfoca la principal, y ese
/// `Focused(true)` dispara `collapse` -> `compact` -> y la volvía a mostrar.
/// Una ventana oculta no tiene layout que arreglar; `show` aplica el suyo antes
/// de mostrarla.
pub fn apply_layout(app: &AppHandle, layout: ScreenLayout) {
    let Some(screen) = screen_window(app) else {
        return;
    };
    if !screen.is_visible().unwrap_or(false) {
        return;
    }
    apply_layout_now(app, layout);
}

/// El reacomodo sin la guarda de visibilidad. Sólo para `show`, que está por
/// mostrarla y necesita el tamaño correcto ANTES para que no salte.
fn apply_layout_now(app: &AppHandle, layout: ScreenLayout) {
    let Some(screen) = screen_window(app) else {
        return;
    };
    let center = app.state::<ScreenCenter>();
    let old_center = *center.0.lock().expect("screen center poisoned");
    let scale = screen.scale_factor().unwrap_or(1.0);

    let parked = app.state::<ScreenParked>();
    let was_parked = *parked.0.lock().expect("screen parked poisoned");
    let origin = screen.outer_position().ok().map(|origin| ((origin.x, origin.y), work_area(&screen)));
    // Sin posición no hay de dónde volver: no se mueve y lo estacionado se olvida.
    let (moved, spot) = match origin {
        Some((origin, area)) => {
            let (next, spot) = relayout(origin, scale, old_center, layout, area, was_parked);
            (Some(next), spot)
        }
        None => (None, None),
    };
    *parked.0.lock().expect("screen parked poisoned") = spot;

    // La ventana es redimensionable SIEMPRE (`tauri.conf.json`). GTK ignora el pedido de tamaño
    // de una ventana con `resizable: false`, y habilitarla sólo para el cambio y volver a
    // fijarla en el acto es una carrera: a veces GTK la fija antes de aplicar el tamaño y el
    // pedido se pierde (visto el 6/10/2026: la caja de escribir se abría dentro de la ventana
    // compacta; la posición cambiaba y el tamaño no). No tiene bordes ni decoración, así que
    // tampoco hay de dónde estirarla a mano.
    let _ = screen.set_size(LogicalSize::new(layout.width, layout.height));
    if let Some((x, y)) = moved {
        let _ = screen.set_position(PhysicalPosition::new(x, y));
    }
    *center.0.lock().expect("screen center poisoned") = (layout.center_x, layout.center_y);
}

/// Recoge la ventana al tamaño compacto (sin tocar la UI del front).
pub fn compact(app: &AppHandle) {
    apply_layout(app, ScreenLayout::compact());
}

/// Reafirma la pantallita cuando la app deja de estar al frente.
///
/// OJO con el detalle que la rompía: esto lo dispara `Focused(false)` de la ventana principal,
/// y la principal pierde el foco JUSTAMENTE cuando hacés clic DENTRO de la pantallita para
/// escribirle. Si acá compactáramos siempre, el acto de ir a escribir achicaba la ventana de
/// 520px al tamaño compacto y el panel de chat quedaba cortado: desaparecía al intentar usarlo.
/// Por eso solo compactamos al TRAERLA de vuelta (estaba oculta). Si ya está en pantalla,
/// respetamos el tamaño que tenga —la caja abierta— y no la tocamos.
pub fn show(app: &AppHandle) {
    let Some(screen) = screen_window(app) else {
        return;
    };
    if screen.is_visible().unwrap_or(false) {
        return; // ya está en pantalla: no le pisamos el tamaño.
    }
    apply_layout_now(app, ScreenLayout::compact());
    appear_without_the_keyboard(&screen);
    let _ = screen.show();
    allow_activation_again(&screen);
    if let Ok(script) = custom_event_script(crate::actions::EVENT_SCREEN_SHOWN, None) {
        let _ = screen.eval(&script);
    }
    // El atajo de escribirle la pidió estando guardada: ahora que está, el teclado es suyo.
    let later = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(KEYBOARD_AFTER_SHOW);
        let handle = later.clone();
        let _ = later.run_on_main_thread(move || grant_keyboard(&handle));
    });
    if app.state::<ScreenSelectWanted>().0.swap(false, Ordering::Relaxed) {
        if let Ok(script) = custom_event_script(crate::actions::EVENT_SCREEN_SELECT, None) {
            let _ = screen.eval(&script);
        }
    }
}

/// Le da el teclado a una ventana que la persona no acaba de tocar.
///
/// `set_focus` de Tauri pide el foco sin marca de tiempo, y GNOME se lo niega a una ventana
/// que no fue la última en recibir un clic o una tecla: es su protección contra apps que
/// roban el foco. El atajo global lo atiende el sistema, no esta ventana, así que la caja de
/// escribir se abría y había que hacerle clic igual. Con la hora actual del servidor X el
/// pedido es más nuevo que lo último que hizo la persona, y se concede.
#[cfg(target_os = "linux")]
fn take_keyboard(window: &WebviewWindow) {
    use gtk::prelude::{Cast, GtkWindowExt, WidgetExt};

    let Ok(gtk_window) = window.gtk_window() else {
        let _ = window.set_focus();
        return;
    };
    let now = gtk_window
        .window()
        .and_then(|inner| inner.downcast::<gdkx11::X11Window>().ok())
        .map(|inner| gdkx11::functions::x11_get_server_time(&inner));
    match now {
        Some(now) => gtk_window.present_with_time(now),
        // No es una ventana X11 (otro backend): queda el pedido común.
        None => {
            let _ = window.set_focus();
        }
    }
}

/// Windows no deja que un proceso de FONDO se lleve el foco con `SetForegroundWindow`: la llamada
/// devuelve fallo (o lo ignoran) salvo que el hilo que la pide esté adjunto al hilo de la ventana
/// que tiene el foco. Como el atajo global lo atiende un hook, la pantallita nunca fue la última
/// en recibir un clic y la caja de Alt+X se abría sin teclado.
///
/// El truco estándar: adjuntar el hilo en primer plano al nuestro, subir la ventana, pedir el foco
/// y desadjuntar SIEMPRE. Dejar dos hilos adjuntos mezcla sus colas de entrada (y sus estados de
/// teclado) hasta que uno muere; por eso el `AttachThreadInput(false)` va pase lo que pase.
#[cfg(windows)]
fn take_keyboard(window: &WebviewWindow) {
    use windows::Win32::System::Threading::{AttachThreadInput, GetCurrentThreadId};
    use windows::Win32::UI::Input::KeyboardAndMouse::SetFocus;
    use windows::Win32::UI::WindowsAndMessaging::{
        BringWindowToTop, GetForegroundWindow, GetWindowThreadProcessId, SetForegroundWindow,
    };

    let Ok(hwnd) = window.hwnd() else {
        let _ = window.set_focus();
        eprintln!("[daimon] teclado: la pantallita no tiene HWND; se pidió el foco por Tauri");
        return;
    };

    let our_thread = unsafe { GetCurrentThreadId() };
    let foreground = unsafe { GetForegroundWindow() };
    let foreground_thread = if foreground.0.is_null() {
        0
    } else {
        unsafe { GetWindowThreadProcessId(foreground, None) }
    };
    // Adjuntarse a uno mismo no tiene sentido y el sistema lo rechaza.
    let attached = foreground_thread != 0
        && foreground_thread != our_thread
        && unsafe { AttachThreadInput(our_thread, foreground_thread, true) }.as_bool();

    // Primero el z-order y después el foco: `SetForegroundWindow` no sube la ventana por sí solo.
    let _ = unsafe { BringWindowToTop(hwnd) };
    let foregrounded = unsafe { SetForegroundWindow(hwnd) }.as_bool();
    let focused = unsafe { SetFocus(Some(hwnd)) }.is_ok();

    if attached {
        let _ = unsafe { AttachThreadInput(our_thread, foreground_thread, false) };
    }

    // Con las restricciones de Windows, el pedido directo puede no alcanzar; `set_focus` de Tauri
    // al menos lo intenta por la vía normal y deja el motivo en el log.
    if !focused || !foregrounded {
        let _ = window.set_focus();
        eprintln!(
            "[daimon] teclado: Windows no dio el foco a la pantallita (SetForegroundWindow={foregrounded}, SetFocus={focused}); se pidió por Tauri"
        );
    }
}

/// Que la ventana no reciba el teclado por el solo hecho de aparecer. GNOME se lo da a toda
/// ventana recién mostrada, y con el atajo de traer a Daimon eso pasaba a los 15 ms, con la
/// tecla todavía apretada: la C quedó repitiéndose 11 segundos dentro de la caja (9/10/2026).
/// El teclado se le da después, cuando corresponde (`grant_keyboard`).
#[cfg(target_os = "linux")]
fn appear_without_the_keyboard(window: &WebviewWindow) {
    use gtk::prelude::GtkWindowExt;

    if let Ok(gtk_window) = window.gtk_window() {
        gtk_window.set_focus_on_map(false);
    }
}

/// Windows: `show()` de Tauri activa la ventana al mapearla y le entrega el teclado por el solo
/// hecho de aparecer, que es exactamente lo que `set_focus_on_map(false)` evita en GNOME. Una
/// ventana `WS_EX_NOACTIVATE` no se activa al mostrarse; el teclado se lo pide después
/// `take_keyboard` a propósito, y un clic de la persona la activa cuando el estilo ya no está
/// (`allow_activation_again`). Es el mismo par que usan las capas de la estela (`win_estela.rs`),
/// sin llamar a `ShowWindow` por fuera de Tauri: así tao sigue sabiendo si la ventana está
/// visible y `hide()` la esconde de verdad.
#[cfg(windows)]
fn appear_without_the_keyboard(window: &WebviewWindow) {
    use windows::Win32::UI::WindowsAndMessaging::{
        GetWindowLongPtrW, SetWindowLongPtrW, GWL_EXSTYLE, WS_EX_NOACTIVATE,
    };

    if let Ok(hwnd) = window.hwnd() {
        let style = unsafe { GetWindowLongPtrW(hwnd, GWL_EXSTYLE) };
        unsafe { SetWindowLongPtrW(hwnd, GWL_EXSTYLE, style | WS_EX_NOACTIVATE.0 as isize) };
    }
}

/// Deshace lo anterior apenas la ventana está mapeada: desde acá el teclado se pide a propósito
/// (`take_keyboard`) y un clic de la persona también la puede activar. Sin este paso la
/// pantallita quedaría sin poder recibir el teclado nunca, que es el fallo contrario.
#[cfg(windows)]
fn allow_activation_again(window: &WebviewWindow) {
    use windows::Win32::UI::WindowsAndMessaging::{
        GetWindowLongPtrW, SetWindowLongPtrW, GWL_EXSTYLE, WS_EX_NOACTIVATE,
    };

    if let Ok(hwnd) = window.hwnd() {
        let style = unsafe { GetWindowLongPtrW(hwnd, GWL_EXSTYLE) };
        unsafe { SetWindowLongPtrW(hwnd, GWL_EXSTYLE, style & !(WS_EX_NOACTIVATE.0 as isize)) };
    }
}

/// Fuera de Linux y Windows no hace falta: el `show()` de Tauri comporta como en GNOME.
#[cfg(not(any(target_os = "linux", windows)))]
fn appear_without_the_keyboard(_window: &WebviewWindow) {}

#[cfg(not(windows))]
fn allow_activation_again(_window: &WebviewWindow) {}

/// La reserva para los sistemas que no son Linux ni Windows: el pedido común de Tauri.
#[cfg(not(any(target_os = "linux", windows)))]
fn take_keyboard(window: &WebviewWindow) {
    let _ = window.set_focus();
}

/// El teclado para la pantallita: van a escribirle. Se anota el
/// pedido y se le da apenas se pueda (ver `keyboard_can_be_taken`).
pub fn want_keyboard(app: &AppHandle) {
    app.state::<ScreenKeyboardWanted>().0.store(true, Ordering::Relaxed);
    grant_keyboard(app);
}

/// Le da el teclado a la pantallita si lo pidió y ya se puede. Se vuelve a intentar cuando
/// aparece y cada vez que se suelta la tecla de un atajo.
pub fn grant_keyboard(app: &AppHandle) {
    let Some(screen) = screen_window(app) else {
        return;
    };
    let wanted = app.state::<ScreenKeyboardWanted>();
    let keys_down = app.state::<crate::shortcuts::ShortcutKeysDown>().count();
    if !keyboard_can_be_taken(wanted.0.load(Ordering::Relaxed), screen.is_visible().unwrap_or(false), keys_down) {
        return;
    }
    wanted.0.store(false, Ordering::Relaxed);
    take_keyboard(&screen);
}

/// Cuánto se espera, después de mostrar la ventana, para darle el teclado: pedírselo en el
/// mismo instante se pierde, el sistema todavía no terminó de ponerla en pantalla.
const KEYBOARD_AFTER_SHOW: std::time::Duration = std::time::Duration::from_millis(180);

pub fn hide(app: &AppHandle) {
    // Guardada, ya nadie le va a escribir ni a marcar nada, ni a señalarle con la estela.
    crate::estela::stop_now(app);
    app.state::<ScreenKeyboardWanted>().0.store(false, Ordering::Relaxed);
    app.state::<ScreenSelectWanted>().0.store(false, Ordering::Relaxed);
    if let Some(screen) = screen_window(app) {
        // Esconderla no reinicia su página: se le avisa para que corte lo que tenía en marcha.
        if let Ok(script) = custom_event_script(crate::actions::EVENT_SCREEN_RESET, None) {
            let _ = screen.eval(&script);
        }
        let _ = screen.hide();
    }
}

/// La app volvió al frente. Durante el screen-share la pantallita SIGUE viva (es la única a nivel
/// SO), pero no puede quedarse agrandada: la caja te tapa la app.
/// La recogemos y le avisamos al front que pliegue lo que tenga abierto.
pub fn collapse(app: &AppHandle) {
    // La estela toma el mouse: con la app al frente no puede quedar tapándola (revisión final, I1).
    crate::estela::stop_now(app);
    if let Some(screen) = screen_window(app) {
        if let Ok(script) = custom_event_script(EVENT_SCREEN_COLLAPSE, None) {
            let _ = screen.eval(&script);
        }
    }
    compact(app);
}

/// Trae la app al frente, nada más. La pantallita no se toca: si Daimon está de
/// acompañante sigue afuera (al tomar el foco, `collapse` la pliega).
pub fn show_main(app: &AppHandle) {
    crate::estela::stop_now(app);
    if let Some(main) = app.get_webview_window(MAIN_WINDOW) {
        let _ = main.unminimize();
        let _ = main.show();
        let _ = main.set_focus();
    }
}

/// Trae Daimon al frente y le manda el evento de «llamar a Daimon» (`SUMMON_JS`), que el shell
/// ya sabe atender (el hotkey global es justo lo que una PWA no puede hacer). La pantallita se esconde: la app ya está a la vista.
pub fn summon_main(app: &AppHandle) {
    hide(app);
    if let Some(main) = app.get_webview_window(MAIN_WINDOW) {
        let _ = main.unminimize();
        let _ = main.show();
        let _ = main.set_focus();
        let _ = main.eval(SUMMON_JS);
    }
}

#[cfg(test)]
mod tests {
    use super::{keyboard_can_be_taken, on_main_close, only_from_main, only_from_screen, only_while_out, MainClose};

    /// Los comandos que puede llamar cualquier ventana con el origen de la app (la principal,
    /// la de una sesión): Ajustes, el navegador del editor, sacar a Daimon, elegir carpeta,
    /// abrir una sesión afuera. No capturan la pantalla ni hablan a nombre de la persona;
    /// algunos sí lanzan procesos o escriben (abrir en otro programa, una ventana de sesión,
    /// el prototipo en el navegador): por eso cada uno valida lo que recibe. Todo comando que
    /// no esté acá tiene que empezar con `only_from_screen`.
    const FROM_ANY_WINDOW: &[&str] = &[
        "browser_open",
        "browser_set_bounds",
        "browser_close",
        "browser_history",
        "browser_set_visible",
        "browser_pick",
        "browser_pick_stop",
        "browser_set_zoom",
        "screen_capture_native",
        "screen_permission",
        "forget_screen_permission",
        "set_screen_overlay_enabled",
        "open_external_url",
        // Valida la dirección y sólo atiende a la ventana principal.
        "open_terminal_link",
        "open_artifact_in_browser",
        "pick_folder",
        "shortcuts_state",
        // Abrir una sesión de Código afuera (menú de la sesión, ventana principal y la de la
        // sesión). Estos SÍ lanzan procesos: un programa de una lista cerrada con una carpeta
        // que ya existe como único argumento, o una ventana de Daimon. El HTML de los
        // prototipos no llega acá: corre en un iframe sin el origen de la app.
        "installed_programs",
        "open_folder_in",
        "open_session_window",
        // Pegar una imagen (28/10): WebKitGTK no la pasa al evento `paste`. Lee SÓLO una
        // imagen del portapapeles y la página lo pide sólo cuando se pegó y no llegó nada.
        // Igual que arriba, el HTML de los prototipos corre sin el origen de la app.
        "read_clipboard_image",
    ];

    /// Los comandos que registra la app (`generate_handler!` de `main.rs`), sin el módulo.
    fn registered_commands() -> Vec<String> {
        let main = include_str!("main.rs");
        let start = main.find("generate_handler![").expect("main.rs registra comandos");
        let list = &main[start + "generate_handler![".len()..];
        let list = &list[..list.find(']').expect("la lista de comandos cierra")];
        list.split(',')
            .map(|item| item.trim().rsplit("::").next().unwrap_or("").to_string())
            .filter(|name| !name.is_empty())
            .collect()
    }

    /// Cada función marcada como comando en el Rust de la app, con su cuerpo.
    fn every_command() -> Vec<(&'static str, String, String)> {
        // Armado en tiempo de ejecución: escrito entero, este test se encontraría a sí mismo.
        let marker = format!("#[tauri::{}]", "command");
        let sources = [
            ("browser.rs", include_str!("browser.rs")),
            ("browser_menu.rs", include_str!("browser_menu.rs")),
            ("capture.rs", include_str!("capture.rs")),
            ("clipboard.rs", include_str!("clipboard.rs")),
            ("commands.rs", include_str!("commands.rs")),
            ("estela.rs", include_str!("estela.rs")),
            ("folder.rs", include_str!("folder.rs")),
            ("open_in.rs", include_str!("open_in.rs")),
            ("screen.rs", include_str!("screen.rs")),
            ("shortcuts.rs", include_str!("shortcuts.rs")),
        ];
        let mut found = Vec::new();
        for (file, source) in sources {
            for block in source.split(marker.as_str()).skip(1) {
                let Some(start) = block.find("fn ") else { continue };
                let name: String = block[start + 3..].chars().take_while(|c| c.is_alphanumeric() || *c == '_').collect();
                // El cuerpo llega hasta la primera llave que cierra en la columna 0.
                let body = block.split("\n}\n").next().unwrap_or(block).to_string();
                found.push((file, name, body));
            }
        }
        found
    }

    /// Revisión /optimus (18/10/2026): `dispatch_screen_action` y `set_screen_chat_open` no
    /// tenían la guarda, y desde la ventana principal (donde corre el HTML de los prototipos)
    /// se podía prender el micrófono. Esto recorre TODOS los comandos registrados: uno nuevo
    /// sin guarda, o sin decidir que lo llame cualquiera, rompe acá.
    #[test]
    fn every_command_is_screen_only_unless_listed() {
        let registered = registered_commands();
        let commands = every_command();
        // Todo lo registrado se encontró (un archivo nuevo con comandos tiene que sumarse a
        // `sources`), y nada de lo encontrado sobra.
        for name in &registered {
            assert!(commands.iter().any(|(_, known, _)| known == name), "{name} está registrado pero no se revisó");
        }
        for (file, name, _) in &commands {
            assert!(registered.contains(name), "{file}: {name} no está registrado");
        }
        let unguarded: Vec<String> = commands
            .iter()
            .filter(|(_, name, body)| {
                !FROM_ANY_WINDOW.contains(&name.as_str()) && !body.contains("only_from_screen(") && !body.contains("only_from_main(")
            })
            .map(|(file, name, _)| format!("{file}: {name}"))
            .collect();
        assert!(unguarded.is_empty(), "comandos sin `only_from_screen` ni lugar en la lista: {unguarded:?}");
        // La lista no puede nombrar comandos que ya no existen.
        for name in FROM_ANY_WINDOW {
            assert!(registered.iter().any(|known| known == name), "{name} ya no es un comando");
        }
    }

    #[test]
    fn the_keyboard_waits_for_the_window_to_be_there_and_the_shortcut_keys_to_be_up() {
        assert!(keyboard_can_be_taken(true, true, 0));
        assert!(!keyboard_can_be_taken(true, true, 1), "con una tecla del atajo abajo, se repetiría sola");
        assert!(!keyboard_can_be_taken(true, false, 0), "escondida no hay a quién dárselo");
        assert!(!keyboard_can_be_taken(false, true, 0), "nadie lo pidió");
    }

    /// Cerrar la ventana con Daimon guardado la destruía, y la app seguía viva en la bandeja
    /// sin ventana: «Abrir Daimon», el lanzador y los atajos ya no tenían qué mostrar ni quién
    /// los atendiera (9/10/2026). Cerrar nunca la destruye; salir es «Salir», en la bandeja.
    #[test]
    fn closing_the_main_window_only_ever_hides_it() {
        assert_eq!(on_main_close(false), MainClose::Hide);
        assert_eq!(on_main_close(true), MainClose::HideAndBringTheScreen);
    }

    #[test]
    fn the_screen_is_only_looked_at_while_daimon_is_out() {
        assert!(only_while_out(true).is_ok());
        assert!(only_while_out(false).is_err());
    }

    /// La clave de aprobación sólo la lee la ventana principal: ni la pantallita, ni la de una
    /// sesión, ni el navegador incrustado. Los prototipos corren en un iframe sin el origen de la
    /// app (la ventana principal los aloja con el mismo label): el puente de Tauri sólo se inyecta
    /// en el marco principal, así que un iframe no llega acá.
    #[test]
    fn only_the_main_window_may_read_the_approval_secret() {
        assert!(only_from_main("main").is_ok());
        assert!(only_from_main("screen").is_err());
        assert!(only_from_main("session-abc").is_err());
        assert!(only_from_main("browser").is_err());
        assert!(only_from_main("").is_err());
    }

    #[test]
    fn only_the_screen_webview_may_capture_or_speak_for_the_person() {
        assert!(only_from_screen("screen").is_ok());
        // La ventana principal aloja el HTML que escribe el modelo, y el navegador incrustado páginas ajenas.
        assert!(only_from_screen("main").is_err());
        assert!(only_from_screen("browser").is_err());
        assert!(only_from_screen("").is_err());
    }
}
