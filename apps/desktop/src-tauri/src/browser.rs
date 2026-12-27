//! Navegador incrustado: una webview hija de la ventana principal, colocada
//! sobre el rectángulo del panel "Navegador". Un `<iframe>` no sirve como
//! navegador: la mayoría de los sitios prohíben ser embebidos
//! (X-Frame-Options / frame-ancestors) y se ven en blanco. La webview hija es
//! un navegador real: cookies, JS y navegación propias, sin restricciones de
//! framing. Requiere la feature `unstable` de Tauri (multi-webview).

use tauri::{AppHandle, Emitter, LogicalPosition, LogicalSize, Manager, Url, WebviewBuilder, WebviewUrl};

const MAIN_WINDOW: &str = "main";
pub const BROWSER_LABEL: &str = "browser";
/// Emitido a la ventana principal cada vez que la webview termina de cargar
/// una página, con la URL real (redirecciones incluidas).
pub const NAVIGATED_EVENT: &str = "browser:navigated";

#[derive(serde::Serialize, Clone)]
struct Navigated {
    url: String,
}

/// Convierte lo que la persona escribe en la barra en una URL navegable.
/// Sin esquema se asume https, salvo esta máquina (`localhost:5173`, sin certificado); un texto con espacios no es URL y se rechaza.
pub fn normalize_url(raw: &str) -> Result<Url, String> {
    let text = raw.trim();
    if text.is_empty() || text.contains(char::is_whitespace) {
        return Err("Escribí una dirección válida (por ejemplo: daimon.localhost).".into());
    }
    let candidate = if text.contains("://") { text.to_string() } else {
        let host = text.split([':', '/', '?', '#']).next().unwrap_or_default().to_ascii_lowercase();
        let scheme = if host == "localhost" || host == "127.0.0.1" { "http" } else { "https" };
        format!("{scheme}://{text}")
    };
    let url = Url::parse(&candidate).map_err(|e| format!("Dirección inválida: {e}"))?;
    match url.scheme() {
        "http" | "https" => Ok(url),
        other => Err(format!("Esquema no permitido en el navegador incrustado: {other}")),
    }
}

#[cfg(not(target_os = "linux"))]
fn bounds(x: f64, y: f64, width: f64, height: f64) -> tauri::Rect {
    tauri::Rect {
        position: LogicalPosition::new(x, y).into(),
        size: LogicalSize::new(width.max(1.0), height.max(1.0)).into(),
    }
}

/// Lleva la webview a su rectángulo. En Linux Tauri no lo hace (ver `linux_layers`).
fn place(webview: &tauri::Webview, x: f64, y: f64, width: f64, height: f64) -> Result<(), String> {
    #[cfg(target_os = "linux")]
    return webview.with_webview(move |page| crate::linux_layers::place(&page.inner(), x, y, width, height)).map_err(|e| e.to_string());
    #[cfg(not(target_os = "linux"))]
    webview.set_bounds(bounds(x, y, width, height)).map_err(|e| e.to_string())
}

/// Si las cookies de la webview abierta se guardan; `None`, sin webview todavía.
static KEEPS_COOKIES: std::sync::Mutex<Option<bool>> = std::sync::Mutex::new(None);

/// La página a abrir: una web, o un HTML que la persona eligió en el diálogo.
fn page_url(raw: &str) -> Result<Url, String> {
    match crate::browser_menu::opened_file_url(raw) {
        Some(file) => Ok(file),
        None => normalize_url(raw),
    }
}

/// Abre (o reutiliza) la webview hija y la lleva a `url`, en el rectángulo dado
/// en píxeles lógicos relativos a la ventana principal.
///
/// `keep_cookies` en falso: nada de lo que guarden las páginas llega al disco ni sobrevive a la
/// webview. Eso se decide al crearla, así que cambiarlo la cierra y abre otra.
#[tauri::command]
pub fn browser_open(url: String, x: f64, y: f64, width: f64, height: f64, keep_cookies: bool, app: AppHandle) -> Result<String, String> {
    let target = page_url(&url)?;
    let mut keeps = KEEPS_COOKIES.lock().map_err(|e| e.to_string())?;
    if let Some(existing) = app.get_webview(BROWSER_LABEL) {
        if *keeps == Some(keep_cookies) {
            place(&existing, x, y, width, height)?;
            existing.show().map_err(|e| e.to_string())?;
            existing.navigate(target.clone()).map_err(|e| e.to_string())?;
            return Ok(target.to_string());
        }
        existing.close().map_err(|e| e.to_string())?;
    }
    let window = app.get_window(MAIN_WINDOW).ok_or("La ventana principal no existe")?;
    // Carpeta propia: con la de la ventana principal, «Borrar datos de navegación» se llevaba
    // también la sesión y los ajustes de Daimon (WebKit limpia la carpeta entera).
    let data = app.path().app_local_data_dir().map_err(|e| e.to_string())?.join("navegador");
    let handle = app.clone();
    let builder = WebviewBuilder::new(BROWSER_LABEL, WebviewUrl::External(target.clone()))
        .data_directory(data)
        .incognito(!keep_cookies)
        .on_page_load(move |webview, payload| {
            // Sólo al terminar la carga: así la barra muestra la URL final, no la pedida.
            if payload.event() == tauri::webview::PageLoadEvent::Finished {
                let _ = handle.emit_to(MAIN_WINDOW, NAVIGATED_EVENT, Navigated { url: payload.url().to_string() });
            }
            let _ = webview;
        });
    let webview = window
        .add_child(builder, LogicalPosition::new(x, y), LogicalSize::new(width.max(1.0), height.max(1.0)))
        .map_err(|e| format!("No se pudo crear la webview: {e}"))?;
    place(&webview, x, y, width, height)?;
    *keeps = Some(keep_cookies);
    Ok(target.to_string())
}

/// Achica la página para que entre un viewport más grande que el panel (escritorio, tablet).
#[tauri::command]
pub fn browser_set_zoom(zoom: f64, app: AppHandle) -> Result<(), String> {
    if !(0.1..=1.0).contains(&zoom) {
        return Err("Ese tamaño de página no es válido.".into());
    }
    let Some(webview) = app.get_webview(BROWSER_LABEL) else { return Ok(()) };
    webview.set_zoom(zoom).map_err(|e| e.to_string())
}

/// El panel cambió de tamaño o de lugar (split, ventana, scroll): la webview lo sigue.
#[tauri::command]
pub fn browser_set_bounds(x: f64, y: f64, width: f64, height: f64, app: AppHandle) -> Result<(), String> {
    let Some(webview) = app.get_webview(BROWSER_LABEL) else { return Ok(()) };
    place(&webview, x, y, width, height)
}

#[tauri::command]
pub fn browser_close(app: AppHandle) -> Result<(), String> {
    let Some(webview) = app.get_webview(BROWSER_LABEL) else { return Ok(()) };
    webview.close().map_err(|e| e.to_string())
}

/// El panel quedó detrás de otro (o volvió al frente): la webview se esconde o se muestra. Antes
/// quedaba un cuadrado de 1 px en la esquina, y sobre otro panel no la tapaba nada.
#[tauri::command]
pub fn browser_set_visible(visible: bool, app: AppHandle) -> Result<(), String> {
    let Some(webview) = app.get_webview(BROWSER_LABEL) else { return Ok(()) };
    if visible { webview.show() } else { webview.hide() }.map_err(|e| e.to_string())
}

/// `back`, `forward` o `reload`: la historia vive en la webview, no en React.
#[tauri::command]
pub fn browser_history(action: String, app: AppHandle) -> Result<(), String> {
    let Some(webview) = app.get_webview(BROWSER_LABEL) else { return Ok(()) };
    let js = match action.as_str() {
        "back" => "history.back()",
        "forward" => "history.forward()",
        "reload" => "location.reload()",
        other => return Err(format!("Acción de historial desconocida: {other}")),
    };
    webview.eval(js).map_err(|e| e.to_string())
}

/// El puntero del modo selección (23/12): se evalúa en la página, que es ajena.
const PICKER_JS: &str = include_str!("picker.js");
/// Lo que se le acepta a la página en una respuesta: doce elementos descriptos entran holgados.
const MAX_PICK_ANSWER: usize = 64 * 1024;
const PICK_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(3);

/// El guion que pone el puntero (si falta) y le pregunta qué hay de nuevo. Los ids vuelven a una página
/// ajena dentro de un guion: sólo letras y números, y van como JSON.
fn pick_script(ids: &[String]) -> Result<String, String> {
    if ids.len() > 50 || ids.iter().any(|id| id.len() > 40 || !id.chars().all(|c| c.is_ascii_alphanumeric())) {
        return Err("La lista de elementos marcados no es válida.".into());
    }
    let ids = serde_json::to_string(ids).map_err(|e| e.to_string())?;
    Ok(format!("{PICKER_JS}\n;window.__daimonPicker.sync({ids})"))
}

/// Prende el modo selección y trae lo marcado desde la última vez, como JSON. La app lo llama cada
/// tanto mientras el modo está prendido: la página no tiene ningún comando para llamar por su cuenta.
/// Si la página cambió, el guion se vuelve a poner solo.
#[tauri::command]
pub async fn browser_pick(ids: Vec<String>, app: AppHandle) -> Result<String, String> {
    let script = pick_script(&ids)?;
    let webview = app.get_webview(BROWSER_LABEL).ok_or("No hay ninguna página abierta.")?;
    let (send, receive) = std::sync::mpsc::channel::<String>();
    webview
        .eval_with_callback(script, move |answer| {
            let _ = send.send(answer);
        })
        .map_err(|e| e.to_string())?;
    let answer = tauri::async_runtime::spawn_blocking(move || receive.recv_timeout(PICK_TIMEOUT))
        .await
        .map_err(|e| e.to_string())?
        .map_err(|_| "La página no contestó al modo selección.".to_string())?;
    if answer.len() > MAX_PICK_ANSWER {
        return Err("La página mandó demasiado: marcá algo más chico.".into());
    }
    Ok(answer)
}

/// Apaga el modo selección: la página vuelve a andar normal.
#[tauri::command]
pub fn browser_pick_stop(app: AppHandle) -> Result<(), String> {
    let Some(webview) = app.get_webview(BROWSER_LABEL) else { return Ok(()) };
    webview.eval("window.__daimonPicker?.stop()").map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::{normalize_url, pick_script};

    #[test]
    fn the_marked_ids_cannot_carry_code_into_the_page() {
        assert!(pick_script(&["abc123".into()]).unwrap().ends_with(r#".sync(["abc123"])"#));
        assert!(pick_script(&["a\"]);alert(1);//".into()]).is_err());
        assert!(pick_script(&["</script>".into()]).is_err());
        assert!(pick_script(&vec!["a".to_string(); 51]).is_err());
    }

    #[test]
    fn a_bare_host_becomes_https() {
        assert_eq!(normalize_url("localhost:5173/bots").unwrap().as_str(), "http://localhost:5173/bots");
        assert_eq!(normalize_url("localhost.example.com").unwrap().as_str(), "https://localhost.example.com/");
        assert_eq!(normalize_url("daimon.localhost").unwrap().as_str(), "https://daimon.localhost/");
        assert_eq!(normalize_url("  www.mitienda.com  ").unwrap().as_str(), "https://www.mitienda.com/");
    }

    #[test]
    fn an_explicit_scheme_is_kept() {
        assert_eq!(normalize_url("http://127.0.0.1:5173/").unwrap().as_str(), "http://127.0.0.1:5173/");
    }

    #[test]
    fn spaces_and_foreign_schemes_are_refused() {
        assert!(normalize_url("hola mundo").is_err());
        assert!(normalize_url("").is_err());
        assert!(normalize_url("file:///etc/passwd").is_err());
        assert!(normalize_url("javascript:alert(1)").is_err());
    }
}
