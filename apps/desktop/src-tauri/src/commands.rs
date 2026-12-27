//! Los comandos que el shell invoca por IPC. Sus llamadores en el front: `screenoverlay/screenWindow.ts`
//! y `app/screenCapture.ts` (pantallita), `desktopScreenOverlay.ts` y `externalBrowser.ts`.

use std::ffi::OsStr;
use std::path::{Path, PathBuf};
use std::process::Command;

use tauri::{AppHandle, Manager};

use crate::actions::{
    custom_event_script, is_allowed_external_url, is_openable_terminal_link, ScreenAction, EVENT_EXTERNAL_SCREEN_ACTION,
    EVENT_SCREEN_CHAT, EVENT_SCREEN_FRAME,
};
use crate::layout::ScreenLayout;
use crate::screen::{self, ScreenOverlayState, MAIN_WINDOW};

/// Abre/cierra el panel de chat AL LADO de la pantallita: la ventana se estira a lo ancho y la
/// pantallita queda centrada en el bloque izquierdo, sin moverse de la pantalla.
#[tauri::command]
pub fn set_screen_chat_open(open: bool, webview: tauri::Webview, app: AppHandle) -> Result<(), String> {
    screen::only_from_screen(webview.label())?;
    screen::apply_layout(&app, ScreenLayout::toggled(open, ScreenLayout::chat()));
    Ok(())
}

/// La caja que abre la estela al terminar (spec 2026-10-18, §2.2) quiere el teclado, como la de
/// Alt+X. Sólo la pantallita lo pide.
#[tauri::command]
pub fn screen_want_keyboard(webview: tauri::Webview, app: AppHandle) -> Result<(), String> {
    screen::only_from_screen(webview.label())?;
    screen::want_keyboard(&app);
    Ok(())
}

/// Lo que escribís en la pantallita lo corre el chat NORMAL de la app (aunque esté oculta): mismo
/// Daimon, mismo historial, mismas herramientas. Reimplementarlo en la pantallita daría dos Daimons
/// con memorias separadas.
#[tauri::command]
pub fn send_screen_chat(text: String, webview: tauri::Webview, app: AppHandle) -> Result<(), String> {
    screen::only_from_screen(webview.label())?;
    let Some(main) = app.get_webview_window(MAIN_WINDOW) else {
        return Err("La ventana principal de Daimon no está disponible.".into());
    };
    let script = custom_event_script(EVENT_SCREEN_CHAT, Some(&text)).map_err(|e| e.to_string())?;
    main.eval(&script).map_err(|error| error.to_string())
}

/// Lo que la persona señaló en la pantallita, hacia el chat de la ventana principal.
///
/// La captura NO puede hacerse acá ni en la ventana principal: WebKit exige que
/// `getDisplayMedia` salga de un gesto REAL del usuario, y un evento que cruza de
/// una ventana a otra ya no lo es ("getDisplayMedia must be called from a user
/// gesture handler"). Por eso la pantallita captura en su propio webview —donde
/// el clic sí es un gesto— y manda el cuadro ya listo por acá.
#[tauri::command]
pub fn send_screen_frame(
    image: String,
    webview: tauri::Webview,
    app: AppHandle,
) -> Result<(), String> {
    screen::only_from_screen(webview.label())?;
    screen::only_while_out(app.state::<ScreenOverlayState>().is_enabled())?;
    let Some(main) = app.get_webview_window(MAIN_WINDOW) else {
        return Err("La ventana principal de Daimon no está disponible.".into());
    };
    let payload = pointed_payload(&image);
    let script = custom_event_script(EVENT_SCREEN_FRAME, Some(&payload)).map_err(|e| e.to_string())?;
    main.eval(&script).map_err(|error| error.to_string())
}

/// Lo señalado ("mirá esto") viaja con su canal delante del `|`, que es lo que la app
/// espera (`app/shell/externalScreen.ts`, `parsePointedFrame`). Es el único canal: la captura
/// suelta y el vivo de la pantallita se fueron con su tablero.
fn pointed_payload(image: &str) -> String {
    format!("point|{image}")
}

/// Sólo la pantallita: "voice" prende el micrófono, y la ventana principal corre el HTML de los
/// prototipos (ver `screen::only_from_screen`).
#[tauri::command]
pub fn dispatch_screen_action(action: String, webview: tauri::Webview, app: AppHandle) -> Result<(), String> {
    screen::only_from_screen(webview.label())?;
    let Some(action) = ScreenAction::parse(&action) else {
        return Err("La acción de la pantallita no está permitida.".into());
    };

    if !action.keeps_screen() {
        screen::compact(&app);
        screen::hide(&app);
    }

    if let Some(main) = app.get_webview_window(MAIN_WINDOW) {
        // El shell recibe el evento igual: `eval()` corre sobre una ventana oculta sin drama.
        let script = custom_event_script(EVENT_EXTERNAL_SCREEN_ACTION, Some(action.as_str()))
            .map_err(|error| error.to_string())?;
        let _ = main.eval(&script);
    }
    Ok(())
}

#[tauri::command]
pub fn set_screen_overlay_enabled(
    enabled: bool,
    app: AppHandle,
    state: tauri::State<'_, ScreenOverlayState>,
) {
    state.set(enabled);
    if enabled {
        // Compartiendo pantalla mandamos UNA sola pantallita a nivel SO, incluso con Daimon al
        // frente: el shell suprime su copia in-window.
        screen::show(&app);
    } else {
        screen::hide(&app);
    }
}

/// Recoge el `Child` del lanzador en un hilo aparte.
///
/// `spawn()` no espera al proceso y soltar el `Child` tampoco: el lanzador
/// (`xdg-open`/`open`/`rundll32`) quedaría `<defunct>` colgado de Daimon hasta que este muera,
/// y Daimon vive días en la bandeja. El lanzador es efímero, así que lo esperamos en un hilo
/// propio para no bloquear el comando.
fn reap_in_background(mut child: std::process::Child) {
    std::thread::spawn(move || {
        let _ = child.wait();
    });
}

/// Le pasa una dirección o un archivo al navegador del sistema. Quien llama ya decidió que se
/// puede abrir: acá sólo se elige el lanzador de cada sistema, siempre con argumentos y sin shell.
pub fn open_in_system_browser(target: impl AsRef<std::ffi::OsStr>) -> Result<(), String> {
    #[cfg(target_os = "windows")]
    let result = Command::new("rundll32.exe")
        .arg("url.dll,FileProtocolHandler")
        .arg(target)
        .spawn();
    #[cfg(target_os = "macos")]
    let result = Command::new("open").arg(target).spawn();
    #[cfg(target_os = "linux")]
    let result = Command::new("xdg-open").arg(target).spawn();
    result
        .map(reap_in_background)
        .map_err(|error| format!("No se pudo abrir el navegador: {error}"))
}

/// El login por dispositivo de GitHub tiene que abrirse en el navegador del SISTEMA: dentro
/// del WebView no hay sesión de GitHub y el flujo muere. La URL viene de la red, así que pasa
/// por el allowlist antes de tocar un `spawn`.
#[tauri::command]
pub fn open_external_url(url: String) -> Result<(), String> {
    if !is_allowed_external_url(&url) {
        return Err("La dirección externa no está permitida.".into());
    }
    open_in_system_browser(&url)
}

/// Un enlace tocado en la Terminal, al navegador del sistema (el inicio de sesión
/// de Claude Code quedaba atrapado adentro de la ventana de Daimon). Lo que se puede abrir lo
/// decide [`is_openable_terminal_link`]; la confirmación con el dominio la pide el shell.
#[tauri::command]
pub fn open_terminal_link(webview: tauri::Webview, url: String) -> Result<(), String> {
    // Sólo la ventana principal tiene Terminal: la pantallita y los prototipos no abren nada.
    if webview.label() != "main" {
        return Err("Esta ventana no puede abrir enlaces.".into());
    }
    if !is_openable_terminal_link(&url) {
        return Err("Sólo se abren enlaces https a un sitio.".into());
    }
    open_in_system_browser(&url)
}

/// Abre un prototipo del canvas en el navegador del sistema.
///
/// `window.open` con un blob no abre NADA en el WebView de escritorio (no crea
/// ventanas), así que el botón "abrir afuera" no hacía nada. Acá el HTML se
/// escribe en un archivo dentro del directorio de datos de la app y se abre con
/// el navegador de siempre. El HTML es local (lo genera el modelo del propio
/// Lucas), pero igual se guarda con nombre fijo y extensión .html: nunca una
/// ruta que venga del contenido.
#[tauri::command]
pub fn open_artifact_in_browser(html: String, app: AppHandle) -> Result<(), String> {
    let dir = app
        .path()
        .app_data_dir()
        .map_err(|error| format!("No se pudo resolver el directorio de datos: {error}"))?
        .join("artifacts");
    std::fs::create_dir_all(&dir)
        .map_err(|error| format!("No se pudo crear {}: {error}", dir.display()))?;
    let file = dir.join("prototipo.html");
    std::fs::write(&file, html)
        .map_err(|error| format!("No se pudo guardar el prototipo: {error}"))?;

    open_in_system_browser(&file)
}

/// La clave de aprobación, para aprobar un correo propuesto por un bot. Sólo la ventana principal la
/// pide: la pantallita, las ventanas de sesión y el navegador no llegan acá (ver `screen::only_from_main`).
/// Ni los prototipos del canvas: corren en un iframe sin el origen de la app.
#[tauri::command]
pub fn approval_secret(webview: tauri::Webview) -> Result<String, String> {
    screen::only_from_main(webview.label())?;
    leer_clave_del_entorno()
}

/// Si la clave de aprobación está lista, sin devolverla: la tarjeta sólo necesita saber si puede aprobar.
/// Mismo guarda que `approval_secret`.
#[tauri::command]
pub fn approval_available(webview: tauri::Webview) -> Result<(), String> {
    screen::only_from_main(webview.label())?;
    leer_clave_del_entorno().map(|_| ())
}

pub fn leer_clave_del_entorno() -> Result<String, String> {
    let home = std::env::var_os("HOME").or_else(|| std::env::var_os("USERPROFILE"));
    let appdata = std::env::var_os("APPDATA");
    let path = approval_key_path(appdata.as_deref(), home.as_deref().map(Path::new))
        .ok_or_else(|| "No hay carpeta de configuración para la clave de aprobación.".to_string())?;
    read_approval_key(&path)
}

/// Dónde está `approval.key`: al lado de `host.json`, como lo busca el host (`default_config_path()` en
/// `services/host/daimon_host/config.py`). La carpeta `APPDATA` si está puesta y no vacía; si no,
/// `~/.config`. Sin ninguna de las dos no hay adónde mirar.
pub fn approval_key_path(appdata: Option<&OsStr>, home: Option<&Path>) -> Option<PathBuf> {
    let base = match appdata.filter(|value| !value.is_empty()) {
        Some(value) => PathBuf::from(value),
        None => home?.join(".config"),
    };
    Some(base.join("daimon").join("approval.key"))
}

/// La clave tal como la escribe el host: 64 caracteres hex en minúsculas, con los espacios de los
/// bordes afuera. Cualquier otra cosa no es una clave y se rechaza entera (el host tampoco la aceptaría).
/// El error no repite lo que había en el archivo.
pub fn parse_approval_key(raw: &str) -> Result<String, String> {
    let clave = raw.trim();
    let valida = clave.len() == 64 && clave.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b));
    if valida {
        Ok(clave.to_string())
    } else {
        Err("La clave de aprobación está vacía o mal formada. Reiniciá Daimon para que la rehaga.".into())
    }
}

/// Lee y valida el archivo. Si no está, dice dónde buscó y qué hacer.
pub fn read_approval_key(path: &Path) -> Result<String, String> {
    match std::fs::read_to_string(path) {
        Ok(raw) => parse_approval_key(&raw),
        Err(_) => Err(format!(
            "No se pudo leer la clave de aprobación en {}. Abrí Daimon para que la cree.",
            path.display()
        )),
    }
}

#[cfg(test)]
mod tests {
    use super::{approval_key_path, parse_approval_key, read_approval_key};
    use super::pointed_payload;
    use std::ffi::OsStr;
    use std::path::{Path, PathBuf};

    /// El otro lado (`parsePointedFrame`) no deja entrar nada que no venga por este canal.
    #[test]
    fn what_was_pointed_at_travels_on_its_own_channel() {
        assert_eq!(pointed_payload("/9j/AAAA"), "point|/9j/AAAA");
    }

    const CLAVE: &str = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

    #[test]
    fn la_clave_esta_donde_la_pone_el_host() {
        // Igual que `default_config_path()` del host: APPDATA si está, si no ~/.config; y el archivo al lado de host.json.
        let appdata = Path::new("/win/appdata");
        let home = Path::new("/home/ana");
        assert_eq!(
            approval_key_path(Some(OsStr::new("/win/appdata")), Some(home)),
            Some(appdata.join("daimon").join("approval.key"))
        );
        assert_eq!(
            approval_key_path(None, Some(home)),
            Some(home.join(".config").join("daimon").join("approval.key"))
        );
    }

    #[test]
    fn appdata_vacio_cuenta_como_no_puesto() {
        let home = Path::new("/home/ana");
        assert_eq!(
            approval_key_path(Some(OsStr::new("")), Some(home)),
            Some(home.join(".config").join("daimon").join("approval.key"))
        );
    }

    #[test]
    fn sin_appdata_ni_home_no_hay_adonde_mirar() {
        assert_eq!(approval_key_path(None, None), None::<PathBuf>);
    }

    #[test]
    fn la_clave_se_recorta_y_tiene_que_ser_64_hex_en_minusculas() {
        assert_eq!(parse_approval_key(&format!("{CLAVE}\n")), Ok(CLAVE.to_string()));
        assert_eq!(parse_approval_key(&format!("  {CLAVE}\r\n")), Ok(CLAVE.to_string()));
        assert!(parse_approval_key("").is_err());
        assert!(parse_approval_key(&CLAVE[..63]).is_err());
        assert!(parse_approval_key(&format!("{CLAVE}0")).is_err());
        assert!(parse_approval_key(&CLAVE.to_uppercase()).is_err(), "el host compara en minúsculas");
        assert!(parse_approval_key(&"g".repeat(64)).is_err());
    }

    #[test]
    fn el_error_nunca_repite_lo_que_leyo() {
        let error = parse_approval_key("secreto-mal-formado").unwrap_err();
        assert!(!error.contains("secreto-mal-formado"));
    }

    /// Lee de verdad un archivo: el caso feliz, el que no existe (dice qué hacer) y el mal formado.
    #[test]
    fn lee_la_clave_del_archivo_y_falla_claro_si_falta() {
        let dir = std::env::temp_dir().join(format!("daimon-approval-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let con_clave = dir.join("approval.key");
        std::fs::write(&con_clave, format!("{CLAVE}\n")).unwrap();
        assert_eq!(read_approval_key(&con_clave), Ok(CLAVE.to_string()));

        let falta = dir.join("no-esta.key");
        let error = read_approval_key(&falta).unwrap_err();
        assert!(error.contains("Abrí Daimon"), "dice qué hacer: {error}");
        assert!(error.contains("no-esta.key"), "dice dónde buscó: {error}");

        std::fs::write(&con_clave, "corta").unwrap();
        assert!(read_approval_key(&con_clave).is_err());
        let _ = std::fs::remove_dir_all(&dir);
    }
}
