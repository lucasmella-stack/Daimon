//! Abrir una sesión de Código afuera de la ventana principal: su carpeta en otro
//! programa (Cursor, VS Code, el administrador de archivos) o la sesión sola en
//! una ventana nueva de Daimon.
//!
//! La lista de programas es cerrada y la carpeta va como un único argumento: el
//! shell no puede pedir que se corra otra cosa. Por eso esto vive acá y no en la
//! terminal del host, que corre cualquier comando.

use std::ffi::OsStr;
use std::path::{Path, PathBuf};
use std::process::Command;

use tauri::{AppHandle, Manager, WebviewUrl, WebviewWindowBuilder};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Program {
    Cursor,
    Code,
    Files,
}

impl Program {
    pub fn parse(name: &str) -> Option<Program> {
        match name {
            "cursor" => Some(Program::Cursor),
            "code" => Some(Program::Code),
            "files" => Some(Program::Files),
            _ => None,
        }
    }

    fn id(self) -> &'static str {
        match self {
            Program::Cursor => "cursor",
            Program::Code => "code",
            Program::Files => "files",
        }
    }
}

/// Busca un ejecutable en las carpetas de `path_var` (el `PATH`). En Windows,
/// `code` y `cursor` son `.cmd`, así que también se prueban esas extensiones.
pub fn find_in_path(name: &str, path_var: &OsStr) -> Option<PathBuf> {
    let names = candidate_names(name, cfg!(windows));
    std::env::split_paths(path_var)
        .filter(|dir| dir.is_absolute())
        .flat_map(|dir| names.iter().map(move |file| dir.join(file)).collect::<Vec<_>>())
        .find(|path| is_executable(path))
}

/// Los nombres de archivo a probar, en orden.
pub fn candidate_names(name: &str, windows: bool) -> Vec<String> {
    if windows {
        vec![format!("{name}.cmd"), format!("{name}.exe"), name.to_string()]
    } else {
        vec![name.to_string()]
    }
}

/// La carpeta que se va a abrir: absoluta (así nunca empieza con `-` ni se lee
/// como una opción del programa), existente y carpeta.
pub fn checked_folder(raw: &str) -> Result<PathBuf, String> {
    let path = PathBuf::from(raw);
    if !path.is_absolute() {
        return Err("La carpeta tiene que ser una ruta completa.".into());
    }
    if !path.is_dir() {
        return Err(format!("La carpeta «{raw}» no existe."));
    }
    Ok(path)
}

/// La etiqueta de la ventana de una sesión. El id va en la etiqueta y en la URL,
/// así que sólo se aceptan letras, números, `_` y `-`.
pub fn session_window_label(session_id: &str) -> Option<String> {
    let safe = !session_id.is_empty()
        && session_id.len() <= 80
        && session_id.chars().all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-');
    safe.then(|| format!("session-{session_id}"))
}

/// La sesión que muestra una ventana, leída de su URL (`?window=session&session=<id>`).
/// La ventana la actualiza cuando un pedido nuevo la pasa a otra sesión, así que
/// es la verdad; la etiqueta queda con la sesión con la que se abrió.
pub fn session_in_url(url: &str) -> Option<String> {
    let parsed = tauri::Url::parse(url).ok()?;
    let mut pairs = parsed.query_pairs();
    pairs.find(|(key, _)| key == "session").map(|(_, value)| value.into_owned()).filter(|id| !id.is_empty())
}

/// Una etiqueta libre a partir de `base`: la misma, o `base-2`, `base-3`…
pub fn free_label(base: &str, taken: impl Fn(&str) -> bool) -> String {
    if !taken(base) {
        return base.to_string();
    }
    (2..)
        .map(|n| format!("{base}-{n}"))
        .find(|label| !taken(label))
        .expect("siempre hay un número libre")
}

fn is_executable(path: &Path) -> bool {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        path.metadata().map(|meta| meta.is_file() && meta.permissions().mode() & 0o111 != 0).unwrap_or(false)
    }
    #[cfg(not(unix))]
    {
        path.is_file()
    }
}

/// Qué programas se pueden ofrecer. El administrador de archivos está siempre.
#[tauri::command]
pub fn installed_programs() -> Vec<String> {
    let path_var = std::env::var_os("PATH").unwrap_or_default();
    let mut programs: Vec<String> = [Program::Cursor, Program::Code]
        .into_iter()
        .filter(|program| find_in_path(program.id(), &path_var).is_some())
        .map(|program| program.id().to_string())
        .collect();
    programs.push(Program::Files.id().to_string());
    programs
}

#[tauri::command]
pub fn open_folder_in(program: String, path: String) -> Result<(), String> {
    let program = Program::parse(&program).ok_or("Ese programa no está en la lista.")?;
    let folder = checked_folder(&path)?;
    let mut command = match program {
        Program::Files => file_manager(),
        Program::Cursor | Program::Code => {
            let path_var = std::env::var_os("PATH").unwrap_or_default();
            let found = find_in_path(program.id(), &path_var)
                .ok_or_else(|| format!("No encontré «{}» instalado.", program.id()))?;
            Command::new(found)
        }
    };
    command
        .arg(&folder)
        .spawn()
        .map(reap_in_background)
        .map_err(|error| format!("No se pudo abrir la carpeta: {error}"))
}

fn file_manager() -> Command {
    #[cfg(target_os = "windows")]
    return Command::new("explorer");
    #[cfg(target_os = "macos")]
    return Command::new("open");
    #[cfg(not(any(target_os = "windows", target_os = "macos")))]
    return Command::new("xdg-open");
}

fn reap_in_background(mut child: std::process::Child) {
    std::thread::spawn(move || {
        let _ = child.wait();
    });
}

/// Abre la sesión sola en su ventana. Si ya está abierta, la trae al frente: una
/// ventana por sesión. Al cerrarla se destruye (sólo la principal se esconde).
/// `async`: crear una ventana desde un comando síncrono se traba en Windows.
#[tauri::command]
pub async fn open_session_window(session_id: String, title: Option<String>, app: AppHandle) -> Result<(), String> {
    let base = session_window_label(&session_id).ok_or("El id de la sesión no es válido.")?;
    // La que ya muestra esa sesión, por su URL: un pedido nuevo cambia la sesión de una
    // ventana y su etiqueta queda con la del principio.
    let showing = app.webview_windows().into_iter().find(|(label, window)| {
        label.starts_with("session-")
            && window.url().ok().and_then(|url| session_in_url(url.as_str())).as_deref() == Some(session_id.as_str())
    });
    if let Some((_, window)) = showing {
        let _ = window.unminimize();
        return window.set_focus().map_err(|error| format!("No se pudo traer la ventana: {error}"));
    }
    let label = free_label(&base, |label| app.get_webview_window(label).is_some());
    let url = WebviewUrl::App(PathBuf::from(format!("/?window=session&session={session_id}")));
    WebviewWindowBuilder::new(&app, &label, url)
        .title(title.filter(|text| !text.trim().is_empty()).unwrap_or_else(|| "Daimon".into()))
        .inner_size(900.0, 760.0)
        .min_inner_size(480.0, 400.0)
        // La barra la dibuja la app (WindowFrame), como en la ventana principal.
        .decorations(false)
        // Nace oculta y se muestra ya sin marco: a la vista, GNOME le deja uno huérfano y la
        // ventana no se puede mover (ver `setup` en `main.rs`).
        .visible(false)
        .build()
        .and_then(|window| window.show())
        .map_err(|error| format!("No se pudo abrir la ventana: {error}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_the_closed_list_parses() {
        assert_eq!(Program::parse("cursor"), Some(Program::Cursor));
        assert_eq!(Program::parse("code"), Some(Program::Code));
        assert_eq!(Program::parse("files"), Some(Program::Files));
        for other in ["bash", "Code", "", "code --new-window"] {
            assert_eq!(Program::parse(other), None, "{other:?} no está en la lista");
        }
    }

    #[test]
    fn a_program_is_found_only_when_its_file_is_on_the_path() {
        let dir = std::env::temp_dir().join(format!("daimon-open-in-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let path_var = std::env::join_paths([dir.clone()]).unwrap();
        assert_eq!(find_in_path("cursor", &path_var), None);

        let exe = dir.join(if cfg!(windows) { "cursor.cmd" } else { "cursor" });
        std::fs::write(&exe, "").unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(&exe, std::fs::Permissions::from_mode(0o755)).unwrap();
        }
        assert_eq!(find_in_path("cursor", &path_var), Some(exe));
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn folders_must_be_absolute_and_exist() {
        let file = std::env::temp_dir().join(format!("daimon-open-in-file-{}", std::process::id()));
        std::fs::write(&file, "").unwrap();
        for bad in ["-rf", "relativa/carpeta", "", "/no/existe/de/verdad", file.to_str().unwrap()] {
            assert!(checked_folder(bad).is_err(), "{bad:?} no se tiene que abrir");
        }
        std::fs::remove_file(&file).unwrap();
        let dir = std::env::temp_dir();
        assert_eq!(checked_folder(dir.to_str().unwrap()), Ok(dir));
    }

    #[test]
    fn the_session_comes_from_the_window_url() {
        assert_eq!(
            session_in_url("http://localhost:5188/?window=session&session=ses_new"),
            Some("ses_new".into())
        );
        assert_eq!(session_in_url("tauri://localhost/?session=ses_1&window=session"), Some("ses_1".into()));
        assert_eq!(session_in_url("http://localhost:5188/?window=screen"), None);
        assert_eq!(session_in_url("no es una url"), None);
    }

    #[test]
    fn on_windows_the_cmd_wins_over_the_bare_script() {
        // VS Code y Cursor dejan en `bin` un `code` sin extensión (script de shell) junto al
        // `code.cmd`: el pelado no se puede lanzar en Windows.
        assert_eq!(candidate_names("code", true), ["code.cmd", "code.exe", "code"]);
        assert_eq!(candidate_names("code", false), ["code"]);
    }

    /// Tauri: crear una ventana desde un comando síncrono se traba en Windows (WebView2).
    #[test]
    fn the_session_window_is_opened_from_an_async_command() {
        let source = include_str!("open_in.rs");
        let wanted = format!("pub {} fn open_session_window(", "async");
        assert!(source.contains(&wanted), "open_session_window tiene que ser async");
    }

    #[test]
    fn a_taken_label_gets_a_number() {
        assert_eq!(free_label("session-a", |_| false), "session-a");
        let taken = ["session-a", "session-a-2"];
        assert_eq!(free_label("session-a", |label| taken.contains(&label)), "session-a-3");
    }

    #[test]
    fn session_labels_only_from_safe_ids() {
        assert_eq!(session_window_label("ses_ab12-CD"), Some("session-ses_ab12-CD".into()));
        for bad in ["../x", "a b", "?q=", "", "ses/1", &"x".repeat(81)] {
            assert_eq!(session_window_label(bad), None, "{bad:?} no arma etiqueta");
        }
    }
}
