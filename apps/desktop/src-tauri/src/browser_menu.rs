//! El menú «⋯» del Navegador: abrir afuera, abrir un HTML, capturar la página y sus cookies.
//! La página es ajena: nada de esto se le da a ella, y todo lo pide sólo la ventana principal.

use std::io::{Read, Write};
use std::net::{Ipv4Addr, SocketAddr, TcpStream};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::Duration;

use tauri::webview::Cookie;
use tauri::{AppHandle, Manager, Url};

use crate::browser::BROWSER_LABEL;
use crate::{commands, folder, screen};

/// Las carpetas de los HTML que la persona eligió en el diálogo, desde que se abrió Daimon.
static OPENED_FOLDERS: Mutex<Vec<PathBuf>> = Mutex::new(Vec::new());

/// La última foto de la página. Con el menú abierto la webview está escondida y no se puede
/// fotografiar: «Guardar captura» usa la que se sacó justo antes de abrirlo.
static LAST_SHOT: Mutex<Option<Vec<u8>>> = Mutex::new(None);

const NO_PAGE: &str = "No hay ninguna página abierta.";
const CAPTURE_TIMEOUT: Duration = Duration::from_secs(5);
/// Lo que puede pesar la respuesta del host con las cookies.
const MAX_COOKIES_ANSWER: u64 = 4 * 1024 * 1024;

fn is_html(path: &Path) -> bool {
    path.extension().and_then(|ext| ext.to_str()).is_some_and(|ext| matches!(ext.to_ascii_lowercase().as_str(), "html" | "htm" | "xhtml"))
}

/// Un archivo local se abre sólo si es un HTML de una carpeta elegida en el diálogo: escribir
/// `file:///…` en la barra, o que lo pida una página, sigue sin andar.
pub fn opened_file_url(raw: &str) -> Option<Url> {
    let url = Url::parse(raw.trim()).ok().filter(|url| url.scheme() == "file")?;
    // `canonicalize` resuelve `..` y enlaces: no se sale de la carpeta por ahí.
    let path = url.to_file_path().ok()?.canonicalize().ok()?;
    let folders = OPENED_FOLDERS.lock().ok()?;
    (is_html(&path) && folders.iter().any(|folder| path.starts_with(folder))).then_some(url)
}

fn remember_file(path: &Path) -> Result<Url, String> {
    let path = path.canonicalize().map_err(|error| format!("No se pudo abrir el archivo: {error}"))?;
    if !is_html(&path) {
        return Err("Sólo se abren archivos HTML.".into());
    }
    let folder = path.parent().ok_or("El archivo no tiene carpeta.")?.to_path_buf();
    let url = Url::from_file_path(&path).map_err(|_| "La ruta del archivo no es válida.".to_string())?;
    let mut folders = OPENED_FOLDERS.lock().map_err(|e| e.to_string())?;
    if !folders.contains(&folder) {
        folders.push(folder);
    }
    Ok(url)
}

fn home() -> Option<PathBuf> {
    std::env::var_os("HOME").or_else(|| std::env::var_os("USERPROFILE")).map(PathBuf::from)
}

/// Elegir un HTML de la compu. Devuelve su dirección `file://`, o `None` si se canceló.
#[tauri::command]
pub async fn browser_pick_html(webview: tauri::Webview) -> Result<Option<String>, String> {
    screen::only_from_main(webview.label())?;
    let mut dialog = rfd::AsyncFileDialog::new().set_title("Abrir archivo HTML").add_filter("HTML", &["html", "htm", "xhtml"]);
    if let Some(dir) = folder::starting_dir(None, home()) {
        dialog = dialog.set_directory(dir);
    }
    match dialog.pick_file().await {
        Some(file) => remember_file(file.path()).map(|url| Some(url.to_string())),
        None => Ok(None),
    }
}

/// Lo que se puede pasar al navegador del sistema: una página web sin usuario ni clave adelante
/// (`https://banco.com@malo.co` se lee como el banco), o un HTML elegido en el diálogo.
fn external_target(raw: &str) -> Result<Url, String> {
    if let Some(file) = opened_file_url(raw) {
        return Ok(file);
    }
    let url = crate::browser::normalize_url(raw)?;
    if !url.username().is_empty() || url.password().is_some() || url.host_str().is_none() {
        return Err("Esa dirección no se puede abrir afuera.".into());
    }
    Ok(url)
}

/// El botón ↗: la página que se está viendo, en el navegador del sistema.
#[tauri::command]
pub fn browser_open_external(url: String, webview: tauri::Webview) -> Result<(), String> {
    screen::only_from_main(webview.label())?;
    commands::open_in_system_browser(external_target(&url)?.as_str())
}

/// Lo que se ve de la página, en PNG.
#[cfg(target_os = "linux")]
async fn snapshot(app: &AppHandle) -> Result<Vec<u8>, String> {
    use webkit2gtk::{SnapshotOptions, SnapshotRegion, WebViewExt};
    let page = app.get_webview(BROWSER_LABEL).ok_or(NO_PAGE)?;
    let (send, receive) = std::sync::mpsc::channel::<Option<Vec<u8>>>();
    page.with_webview(move |webview| {
        webview.inner().snapshot(SnapshotRegion::Visible, SnapshotOptions::NONE, gtk::gio::Cancellable::NONE, move |shot| {
            let png = shot.ok().and_then(|surface| {
                // El tamaño real de lo dibujado, no el del widget: con escala 2 son distintos.
                let image = gtk::cairo::ImageSurface::try_from(surface).ok()?;
                let pixbuf = gtk::gdk::pixbuf_get_from_surface(&image, 0, 0, image.width(), image.height())?;
                pixbuf.save_to_bufferv("png", &[]).ok()
            });
            let _ = send.send(png);
        });
    })
    .map_err(|e| e.to_string())?;
    tauri::async_runtime::spawn_blocking(move || receive.recv_timeout(CAPTURE_TIMEOUT))
        .await
        .map_err(|e| e.to_string())?
        .ok()
        .flatten()
        .ok_or_else(|| "No se pudo capturar la página.".to_string())
}

#[cfg(not(target_os = "linux"))]
async fn snapshot(_app: &AppHandle) -> Result<Vec<u8>, String> {
    Err("Capturar la página todavía no anda en este sistema.".into())
}

/// La página en PNG (base64), para anotarla o para dejarla dibujada detrás del menú.
#[tauri::command]
pub async fn browser_capture(webview: tauri::Webview, app: AppHandle) -> Result<String, String> {
    screen::only_from_main(webview.label())?;
    *LAST_SHOT.lock().map_err(|e| e.to_string())? = None;
    let png = snapshot(&app).await?;
    *LAST_SHOT.lock().map_err(|e| e.to_string())? = Some(png.clone());
    encode(png)
}

#[cfg(any(target_os = "linux", target_os = "windows"))]
fn encode(png: Vec<u8>) -> Result<String, String> {
    use base64::Engine as _;
    Ok(base64::engine::general_purpose::STANDARD.encode(png))
}

#[cfg(not(any(target_os = "linux", target_os = "windows")))]
fn encode(_png: Vec<u8>) -> Result<String, String> {
    Err("Capturar la página todavía no anda en este sistema.".into())
}

/// `captura-localhost-5173.png`: del sitio, sólo letras, números y guiones.
fn capture_name(url: &str) -> String {
    let site = Url::parse(url).ok().and_then(|url| {
        let host = url.host_str()?.trim_start_matches("www.").to_string();
        Some(url.port().map_or(host.clone(), |port| format!("{host}-{port}")))
    });
    let clean: String = site.unwrap_or_else(|| "pagina".into()).chars().map(|c| if c.is_ascii_alphanumeric() { c } else { '-' }).take(60).collect();
    format!("captura-{clean}.png")
}

/// Guarda la foto de la página: pregunta dónde guardarla. Devuelve dónde quedó, o `None` si se canceló.
#[tauri::command]
pub async fn browser_save_capture(webview: tauri::Webview, app: AppHandle) -> Result<Option<String>, String> {
    screen::only_from_main(webview.label())?;
    let page = app.get_webview(BROWSER_LABEL).ok_or(NO_PAGE)?;
    let name = capture_name(page.url().map(|url| url.to_string()).unwrap_or_default().as_str());
    let taken = LAST_SHOT.lock().map_err(|e| e.to_string())?.take();
    let png = match taken {
        Some(png) => png,
        None => snapshot(&app).await?,
    };
    let mut dialog = rfd::AsyncFileDialog::new().set_title("Guardar captura").set_file_name(name).add_filter("PNG", &["png"]);
    let pictures = app.path().picture_dir().ok();
    if let Some(dir) = folder::starting_dir(pictures.as_deref().and_then(Path::to_str), home()) {
        dialog = dialog.set_directory(dir);
    }
    let Some(file) = dialog.save_file().await else { return Ok(None) };
    std::fs::write(file.path(), png).map_err(|error| format!("No se pudo guardar la captura: {error}"))?;
    Ok(Some(file.path().display().to_string()))
}

/// Borra las cookies y lo guardado por las páginas. El Navegador tiene su propia carpeta de datos
/// (ver `browser::browser_open`): la sesión de Daimon no está ahí.
#[tauri::command]
pub fn browser_clear_data(webview: tauri::Webview, app: AppHandle) -> Result<(), String> {
    screen::only_from_main(webview.label())?;
    app.get_webview(BROWSER_LABEL).ok_or(NO_PAGE)?.clear_all_browsing_data().map_err(|e| e.to_string())
}

const MAX_COOKIE_AGE: i64 = 400 * 86_400;

/// Una cookie como la manda el host (`/v1/browser/cookies/values`).
#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct HostCookie {
    name: String,
    value: String,
    domain: String,
    path: String,
    expires: f64,
    http_only: bool,
    secure: bool,
    same_site: String,
}

#[derive(serde::Deserialize)]
struct HostCookies {
    cookies: Vec<HostCookie>,
}

/// La cookie para la webview. `None` si vence o trae algo que partiría la línea en otro atributo.
fn webview_cookie(cookie: &HostCookie, now: f64) -> Option<Cookie<'static>> {
    let texts = [&cookie.name, &cookie.value, &cookie.domain, &cookie.path];
    if texts.iter().any(|text| text.contains(';') || text.chars().any(char::is_control)) || cookie.name.contains('=') {
        return None;
    }
    // Como los navegadores, 400 días a lo sumo: más lejos, WebKit la cuenta como vencida.
    let left = ((cookie.expires - now) as i64).min(MAX_COOKIE_AGE);
    if left <= 0 {
        return None;
    }
    // El crate le saca un punto adelante al dominio al leerlo, y WebKit entiende ese punto como «y
    // sus subdominios»: va doble, así llega uno (`.google.com` tiene que valer en `mail.`).
    let domain = if cookie.domain.starts_with('.') { format!(".{}", cookie.domain) } else { cookie.domain.clone() };
    let mut line = format!("{}={}; Domain={domain}; Path={}; Max-Age={left}; SameSite={}", cookie.name, cookie.value, cookie.path, cookie.same_site);
    if cookie.secure {
        line.push_str("; Secure");
    }
    if cookie.http_only {
        line.push_str("; HttpOnly");
    }
    Cookie::parse(line).ok()
}

fn header_safe(text: &str) -> bool {
    text.len() <= 512 && text.chars().all(|c| c.is_ascii_graphic())
}

/// Las cookies importadas, del host de ESTA máquina. HTTP/1.0 para que conteste de una y cierre.
fn fetch_cookies(port: u16, api_key: &str, approval: &str, domains: &[String]) -> Result<Vec<HostCookie>, String> {
    let valid = |domain: &String| !domain.is_empty() && domain.chars().all(|c| c.is_ascii_alphanumeric() || c == '.' || c == '-');
    if domains.is_empty() || domains.len() > 20 || !domains.iter().all(valid) || !header_safe(api_key) {
        return Err("Los sitios a traer no son válidos.".into());
    }
    let failed = |_| "El host no contestó al traer las sesiones.".to_string();
    let mut stream = TcpStream::connect_timeout(&SocketAddr::from((Ipv4Addr::LOCALHOST, port)), Duration::from_secs(3)).map_err(failed)?;
    stream.set_read_timeout(Some(Duration::from_secs(10))).map_err(failed)?;
    let key = if api_key.is_empty() { String::new() } else { format!("X-Daimon-Key: {api_key}\r\n") };
    let request = format!(
        "GET /v1/browser/cookies/values?domains={} HTTP/1.0\r\nHost: 127.0.0.1:{port}\r\nx-daimon-approval: {approval}\r\n{key}\r\n",
        domains.join(",")
    );
    stream.write_all(request.as_bytes()).map_err(failed)?;
    let mut answer = Vec::new();
    stream.take(MAX_COOKIES_ANSWER).read_to_end(&mut answer).map_err(failed)?;
    let split = answer.windows(4).position(|w| w == b"\r\n\r\n").ok_or("El host contestó algo que no se entiende.")?;
    let status = String::from_utf8_lossy(&answer[..split]).split_whitespace().nth(1).unwrap_or_default().to_string();
    match status.as_str() {
        "200" => serde_json::from_slice::<HostCookies>(&answer[split + 4..])
            .map(|body| body.cookies)
            // El detalle del error podría citar un valor: no va.
            .map_err(|_| "El host contestó algo que no se entiende.".to_string()),
        "404" => Err("Este host todavía no pasa las sesiones al Navegador: actualizá y reiniciá Daimon.".into()),
        other => Err(format!("El host no entregó las sesiones ({other}).")),
    }
}

/// Pasa al Navegador las sesiones recién importadas. Los valores van del host a la webview por
/// acá: el JavaScript de la app no los ve. Devuelve cuántas entraron; `None`, sin página abierta.
#[tauri::command]
pub async fn browser_load_cookies(port: u16, api_key: String, domains: Vec<String>, webview: tauri::Webview, app: AppHandle) -> Result<Option<usize>, String> {
    screen::only_from_main(webview.label())?;
    let Some(page) = app.get_webview(BROWSER_LABEL) else { return Ok(None) };
    let approval = commands::leer_clave_del_entorno()?;
    let cookies = tauri::async_runtime::spawn_blocking(move || fetch_cookies(port, &api_key, &approval, &domains)).await.map_err(|e| e.to_string())??;
    let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs_f64()).unwrap_or_default();
    let ready: Vec<_> = cookies.iter().filter_map(|cookie| webview_cookie(cookie, now)).collect();
    let mut loaded = 0;
    for cookie in ready {
        page.set_cookie(cookie).map_err(|_| "El Navegador no aceptó las sesiones.".to_string())?;
        loaded += 1;
    }
    Ok(Some(loaded))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn cookie(domain: &str, value: &str, expires: f64) -> HostCookie {
        HostCookie {
            name: "sid".into(),
            value: value.into(),
            domain: domain.into(),
            path: "/".into(),
            expires,
            http_only: true,
            secure: true,
            same_site: "Lax".into(),
        }
    }

    #[test]
    fn a_cookie_keeps_its_subdomains_and_its_guards() {
        let wide = webview_cookie(&cookie(".example.com", "a=b", 1100.0), 1000.0).unwrap();
        assert_eq!(wide.domain(), Some(".example.com"));
        assert_eq!((wide.value(), wide.http_only(), wide.secure()), ("a=b", Some(true), Some(true)));
        assert_eq!(wide.max_age().unwrap().whole_seconds(), 100);
        assert_eq!(webview_cookie(&cookie("example.com", "x", 1100.0), 1000.0).unwrap().domain(), Some("example.com"));
    }

    #[test]
    fn a_cookie_cannot_smuggle_attributes_nor_come_back_expired() {
        assert!(webview_cookie(&cookie("example.com", "x; Domain=otro.com", 1100.0), 1000.0).is_none());
        assert!(webview_cookie(&cookie("example.com", "x\r\n", 1100.0), 1000.0).is_none());
        assert!(webview_cookie(&cookie("example.com", "x", 900.0), 1000.0).is_none());
        let far = webview_cookie(&cookie("example.com", "x", 9e9), 1000.0).unwrap();
        assert_eq!(far.max_age().unwrap().whole_days(), 400);
    }

    #[test]
    fn a_local_file_opens_only_from_a_chosen_folder() {
        let base = std::env::temp_dir().join(format!("daimon-html-{}", std::process::id()));
        let (chosen, other) = (base.join("elegida"), base.join("otra"));
        std::fs::create_dir_all(&chosen).unwrap();
        std::fs::create_dir_all(&other).unwrap();
        for file in [chosen.join("a.html"), chosen.join("b.html"), chosen.join("clave.txt"), other.join("c.html")] {
            std::fs::write(file, "x").unwrap();
        }
        let url = |path: PathBuf| format!("file://{}", path.display());
        assert!(opened_file_url(&url(chosen.join("a.html"))).is_none(), "antes de elegirlo");
        assert!(remember_file(&chosen.join("clave.txt")).is_err());
        remember_file(&chosen.join("a.html")).unwrap();
        assert!(opened_file_url(&url(chosen.join("a.html"))).is_some());
        assert!(opened_file_url(&url(chosen.join("b.html"))).is_some(), "una página enlazada al lado");
        assert!(opened_file_url(&url(chosen.join("clave.txt"))).is_none());
        assert!(opened_file_url(&url(chosen.join("../otra/c.html"))).is_none());
        assert!(external_target(&url(chosen.join("a.html"))).is_ok());
        assert!(external_target(&url(other.join("c.html"))).is_err());
        std::fs::remove_dir_all(&base).unwrap();
    }

    #[test]
    fn only_a_plain_web_page_goes_to_the_system_browser() {
        assert_eq!(external_target("http://localhost:5173/a?b=1").unwrap().as_str(), "http://localhost:5173/a?b=1");
        for bad in ["https://banco.com@malo.co/", "javascript:alert(1)", "file:///etc/passwd", "--help me"] {
            assert!(external_target(bad).is_err(), "{bad}");
        }
    }

    #[test]
    fn the_capture_is_named_after_the_site() {
        assert_eq!(capture_name("https://www.example.com/x/../y"), "captura-example-com.png");
        assert_eq!(capture_name("http://localhost:5173/"), "captura-localhost-5173.png");
        assert_eq!(capture_name(""), "captura-pagina.png");
    }

    fn host_that_says(answer: &'static str) -> (u16, std::thread::JoinHandle<String>) {
        let listener = std::net::TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).unwrap();
        let port = listener.local_addr().unwrap().port();
        let seen = std::thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            let mut buffer = [0u8; 2048];
            let read = stream.read(&mut buffer).unwrap();
            stream.write_all(answer.as_bytes()).unwrap();
            String::from_utf8_lossy(&buffer[..read]).into_owned()
        });
        (port, seen)
    }

    #[test]
    fn the_cookies_come_from_the_host_with_the_approval_key() {
        let (port, seen) = host_that_says(
            "HTTP/1.1 200 OK\r\ncontent-type: application/json\r\n\r\n{\"cookies\":[{\"name\":\"sid\",\"value\":\"v\",\"domain\":\".example.com\",\"path\":\"/\",\"expires\":9e9,\"httpOnly\":true,\"secure\":true,\"sameSite\":\"Lax\"}]}",
        );
        let cookies = fetch_cookies(port, "", "clave", &["example.com".into()]).unwrap();
        assert_eq!((cookies.len(), cookies[0].domain.as_str()), (1, ".example.com"));
        let request = seen.join().unwrap();
        assert!(request.starts_with("GET /v1/browser/cookies/values?domains=example.com HTTP/1.0\r\n"));
        assert!(request.contains("x-daimon-approval: clave\r\n"));
    }

    #[test]
    fn an_old_host_or_a_bad_answer_says_so_without_the_content() {
        let one = ["example.com".to_string()];
        let (port, _) = host_that_says("HTTP/1.1 404 Not Found\r\n\r\n");
        assert!(fetch_cookies(port, "", "k", &one).err().unwrap().contains("reiniciá Daimon"));
        let (port, _) = host_that_says("HTTP/1.1 200 OK\r\n\r\n{\"cookies\":\"secreto\"}");
        assert!(!fetch_cookies(port, "", "k", &one).err().unwrap().contains("secreto"));
        assert!(fetch_cookies(1, "", "k", &["a b\r\n".into()]).is_err());
        assert!(fetch_cookies(1, "x\r\ny: z", "k", &one).is_err());
    }
}

/// Los comandos de verdad contra WebKitGTK. Necesita un display: en uno aislado y con carpetas
/// propias, para no tocar la app de nadie. Ver el comando en la prueba.
#[cfg(all(test, target_os = "linux"))]
mod real {
    use super::*;
    use crate::browser::{browser_open, browser_set_bounds, browser_set_zoom};
    use std::sync::mpsc::channel;

    fn read(app: &AppHandle, js: &str) -> String {
        read_from(app, BROWSER_LABEL, js)
    }

    fn read_from(app: &AppHandle, label: &str, js: &str) -> String {
        let (send, receive) = channel();
        app.get_webview(label).unwrap().eval_with_callback(js, move |answer| drop(send.send(answer))).unwrap();
        // Cargando no contesta: quien espera vuelve a preguntar.
        receive.recv_timeout(Duration::from_secs(5)).unwrap_or_default()
    }

    /// Hasta que la página diga lo esperado: carga, borrado y zoom son asincrónicos.
    fn wait(app: &AppHandle, js: &str, wanted: &str) {
        wait_in(app, BROWSER_LABEL, js, wanted);
    }

    fn wait_in(app: &AppHandle, label: &str, js: &str, wanted: &str) {
        let mut last = String::new();
        for _ in 0..50 {
            last = read_from(app, label, js);
            if last == wanted {
                return;
            }
            std::thread::sleep(Duration::from_millis(100));
        }
        panic!("{js}: {last}, se esperaba {wanted}");
    }

    /// `broadwayd :7 &` y `HOME=$(mktemp -d) XDG_DATA_HOME= GDK_BACKEND=broadway BROADWAY_DISPLAY=:7
    /// WEBKIT_DISABLE_COMPOSITING_MODE=1 WEBKIT_DISABLE_DMABUF_RENDERER=1 cargo test the_real_webview -- --ignored`
    #[test]
    #[ignore]
    fn the_real_webview_keeps_its_own_data() {
        let listener = std::net::TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).unwrap();
        let site = format!("http://127.0.0.1:{}/", listener.local_addr().unwrap().port());
        let home = site.clone();
        std::thread::spawn(move || {
            for stream in listener.incoming().flatten() {
                let mut stream = stream;
                let _ = stream.read(&mut [0u8; 4096]);
                let _ = stream.write_all(b"HTTP/1.1 200 OK\r\nContent-Type: text/html\r\nConnection: close\r\n\r\n<body style='margin:0;background:#f00'>hola");
            }
        });
        // Sin las ventanas de la configuración: una vacía alcanza y no carga la app.
        let mut context = tauri::generate_context!();
        context.config_mut().app.windows.clear();
        let app = tauri::Builder::default()
            .any_thread()
            .setup(move |app| {
                let blank = tauri::WebviewUrl::External(home.parse().unwrap());
                let main = tauri::WebviewWindowBuilder::new(app, "main", blank).inner_size(900.0, 700.0).build()?;
                // Sin pantalla de verdad no hay DPI, y con -1 WebKit da medidas negativas.
                gtk::prelude::GtkSettingsExt::set_gtk_xft_dpi(&gtk::Settings::default().unwrap(), 96 * 1024);
                crate::linux_layers::install(&main)?;
                Ok(())
            })
            .build(context)
            .unwrap();
        let handle = app.handle().clone();
        let test = std::thread::spawn(move || {
            let app = handle;
            let end = app.clone();
            let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
                std::thread::sleep(Duration::from_millis(500));
                let open = |keep| {
                    browser_open(site.clone(), 0.0, 0.0, 640.0, 400.0, keep, app.clone()).unwrap();
                    wait(&app, "document.body?.textContent.trim()", "\"hola\"");
                };
                let data = app.path().app_local_data_dir().unwrap().join("navegador");
                assert!(data.starts_with(std::env::var("HOME").unwrap()) && !data.exists(), "hace falta un HOME vacío");
                open(true);
                assert!(data.is_dir(), "la webview tiene su carpeta");
                read(&app, "document.cookie='a=1; max-age=9999'; localStorage.setItem('b','2'); 1");
                wait(&app, "document.cookie+localStorage.getItem('b')", "\"a=12\"");

                // Cada una con su tamaño: el Navegador va encima, no se reparte la ventana con la app.
                wait(&app, "innerWidth+'x'+innerHeight", "\"640x400\"");
                wait_in(&app, "main", "innerWidth+'x'+innerHeight", "\"900x700\"");
                browser_set_bounds(100.0, 50.0, 375.0, 500.0, app.clone()).unwrap();
                wait(&app, "innerWidth+'x'+innerHeight", "\"375x500\"");
                browser_set_bounds(0.0, 0.0, 640.0, 400.0, app.clone()).unwrap();
                wait(&app, "innerWidth", "640");

                browser_set_zoom(0.5, app.clone()).unwrap();
                wait(&app, "innerWidth", "1280");

                let png = tauri::async_runtime::block_on(snapshot(&app)).unwrap();
                assert_eq!(&png[..8], b"\x89PNG\r\n\x1a\n");
                assert_eq!(&png[16..24], &[0, 0, 2, 128, 0, 0, 1, 144], "640 × 400");

                // Sin conservar: otra webview, sin lo de antes y sin dejar nada.
                open(false);
                wait(&app, "document.cookie+localStorage.getItem('b')", "\"null\"");
                read(&app, "document.cookie='c=3; max-age=9999'; 1");
                open(true);
                wait(&app, "document.cookie", "\"a=1\"");

                let imported = HostCookie {
                    name: "sid".into(),
                    value: "v".into(),
                    domain: ".example.com".into(),
                    path: "/".into(),
                    expires: 9e9,
                    http_only: true,
                    secure: true,
                    same_site: "Lax".into(),
                };
                let page = app.get_webview(BROWSER_LABEL).unwrap();
                page.set_cookie(webview_cookie(&imported, 1.8e9).unwrap()).unwrap();
                let names = |url: &str| page.cookies_for_url(Url::parse(url).unwrap()).unwrap().len();
                assert_eq!((names("https://mail.example.com/"), names("https://otro.com/")), (1, 0), "vale en los subdominios");

                page.clear_all_browsing_data().unwrap();
                wait(&app, "document.cookie", "\"\"");
                assert_eq!(names("https://mail.example.com/"), 0);
            }));
            end.exit(0);
            result
        });
        app.run_return(|_, _| {});
        if let Err(panic) = test.join().unwrap() {
            std::panic::resume_unwind(panic);
        }
    }
}
