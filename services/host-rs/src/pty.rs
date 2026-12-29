//! GET /ws/pty: una terminal de verdad, para la pestaña Terminal del editor.
//!
//! El shell corre en una pseudoterminal y los bytes viajan tal cual; el shell del navegador
//! (xterm.js) los interpreta. La de tuberías (`/ws/terminal`: sin prompt, colores ni programas
//! interactivos) se sacó el 2/11/2026.
//!
//! El navegador manda JSON (`input`, `resize`); el host contesta en binario, porque la
//! salida puede cortar un carácter UTF-8 al medio entre dos lecturas.

use std::ffi::OsStr;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::time::Duration;

use axum::{
    extract::{
        Query, State, WebSocketUpgrade,
        ws::{Message, WebSocket},
    },
    http::{HeaderMap, StatusCode},
    response::{IntoResponse, Response},
};
use futures_util::{SinkExt, StreamExt};
use portable_pty::{Child, CommandBuilder, MasterPty, PtySize, native_pty_system};
use serde::Deserialize;

use crate::state::AppState;

const READ_BUFFER_BYTES: usize = 8 * 1024;
/// Muerto el shell, lo último que escribió todavía puede venir en camino.
const LAST_OUTPUT_GRACE: Duration = Duration::from_millis(200);
const OUTPUT_QUEUE: usize = 64;
const DEFAULT_COLS: u16 = 80;
const DEFAULT_ROWS: u16 = 24;
/// Cada terminal es un shell vivo: un cliente que reintenta sin parar no puede abrir infinitos.
const MAX_PTY_SESSIONS: usize = 16;

/// Un lugar entre las terminales abiertas; se devuelve al soltarlo, cuando la terminal cierra.
pub(crate) struct PtySlot(Arc<AtomicUsize>);

impl Drop for PtySlot {
    fn drop(&mut self) {
        self.0.fetch_sub(1, Ordering::AcqRel);
    }
}

/// `None` si ya hay `MAX_PTY_SESSIONS` abiertas.
// `try_update`, su nombre nuevo, no existe en los Rust de antes: con este compila en todos.
#[allow(deprecated)]
pub(crate) fn take_pty_slot(open: &Arc<AtomicUsize>) -> Option<PtySlot> {
    open.fetch_update(Ordering::AcqRel, Ordering::Acquire, |count| {
        (count < MAX_PTY_SESSIONS).then_some(count + 1)
    })
    .ok()
    .map(|_| PtySlot(Arc::clone(open)))
}

#[derive(Debug, Deserialize, PartialEq)]
#[serde(tag = "type", rename_all = "lowercase")]
enum ClientMessage {
    Input { data: String },
    Resize { cols: u16, rows: u16 },
}

/// Lo que no le corresponde a un shell: el host carga las claves de los proveedores en su
/// entorno, y cualquier `env` o script que corra la persona las vería.
pub(crate) fn is_secret_env(name: &str) -> bool {
    let name = name.to_ascii_uppercase();
    let contains = [
        "KEY",
        "TOKEN",
        "SECRET",
        "PASSWORD",
        "PASSWD",
        "CREDENTIAL",
        "COOKIE",
    ];
    // Por sufijo: `SSH_AUTH_SOCK`, `XAUTHORITY` y `PWD` no son secretos y el shell los necesita.
    let ends_with = ["_AUTH", "_PASS", "_PWD", "_DSN", "_DB_URL", "DATABASE_URL"];
    contains.iter().any(|word| name.contains(word))
        || ends_with.iter().any(|suffix| name.ends_with(suffix))
}

fn shell_program() -> String {
    if cfg!(target_os = "windows") {
        return "powershell.exe".to_string();
    }
    std::env::var("SHELL")
        .ok()
        .filter(|shell| !shell.is_empty())
        .unwrap_or_else(|| "bash".to_string())
}

/// Lo que tarda en contestar la bóveda, a lo sumo: una terminal sin claves es mejor que ninguna.
const VAULT_TIMEOUT: Duration = Duration::from_secs(5);

/// Las claves guardadas para este proyecto, como variables (`daimon_host/project_vault.py`). Las lee
/// el programa del host directo del archivo cifrado: no hay ruta HTTP que las devuelva, porque la
/// podría pedir cualquier programa de esta compu.
async fn vault_env(daimon_root: &Path, cwd: &Path) -> Vec<(String, String)> {
    let host = daimon_root.join("services/host");
    let python = host.join(if cfg!(windows) {
        ".venv/Scripts/python.exe"
    } else {
        ".venv/bin/python"
    });
    let output = tokio::process::Command::new(python)
        .args(["-m", "daimon_host.project_vault"])
        .arg(cwd)
        .current_dir(&host)
        .stdin(std::process::Stdio::null())
        .kill_on_drop(true)
        .output();
    match tokio::time::timeout(VAULT_TIMEOUT, output).await {
        Ok(Ok(done)) if done.status.success() => parse_vault(&done.stdout),
        Ok(Ok(done)) => {
            log::warn!(
                "terminal sin las claves del proyecto: {}",
                String::from_utf8_lossy(&done.stderr).trim()
            );
            Vec::new()
        }
        Ok(Err(err)) => {
            log::warn!("terminal sin las claves del proyecto: {err}");
            Vec::new()
        }
        Err(_) => {
            log::warn!("terminal sin las claves del proyecto: la bóveda no contestó");
            Vec::new()
        }
    }
}

/// `NOMBRE=valor` separados con NUL, como `/proc/<pid>/environ`: un valor puede tener renglones.
fn parse_vault(raw: &[u8]) -> Vec<(String, String)> {
    String::from_utf8_lossy(raw)
        .split('\0')
        .filter_map(|entry| entry.split_once('='))
        .map(|(name, value)| (name.to_string(), value.to_string()))
        .collect()
}

fn shell_builder(
    cwd: &Path,
    inherited: impl Iterator<Item = String>,
    vault: &[(String, String)],
) -> CommandBuilder {
    let mut command = CommandBuilder::new(shell_program());
    command.cwd(cwd);
    command.env("TERM", "xterm-256color");
    command.env("COLORTERM", "truecolor");
    for name in inherited.filter(|name| is_secret_env(name)) {
        command.env_remove(OsStr::new(&name));
    }
    // Después de sacar las del host: la persona guardó éstas para que su programa las reciba.
    for (name, value) in vault {
        command.env(name, value);
    }
    command
}

struct ShellSession {
    master: Box<dyn MasterPty + Send>,
    child: Box<dyn Child + Send + Sync>,
}

fn pty_size(cols: u16, rows: u16) -> PtySize {
    PtySize {
        rows: rows.max(1),
        cols: cols.max(1),
        pixel_width: 0,
        pixel_height: 0,
    }
}

fn spawn_shell(
    cwd: &Path,
    size: PtySize,
    vault: &[(String, String)],
) -> Result<ShellSession, String> {
    let pair = native_pty_system()
        .openpty(size)
        .map_err(|e| e.to_string())?;
    let names = std::env::vars_os().filter_map(|(name, _)| name.into_string().ok());
    let child = pair
        .slave
        .spawn_command(shell_builder(cwd, names, vault))
        .map_err(|e| e.to_string())?;
    // Con el extremo del shell abierto acá, la lectura nunca vería el fin al salir el shell.
    drop(pair.slave);
    Ok(ShellSession {
        master: pair.master,
        child,
    })
}

#[derive(Debug, Deserialize)]
pub(crate) struct PtyQuery {
    #[serde(default)]
    cwd: String,
    /// Con el tamaño real desde el arranque: cambiarlo después hace que el shell redibuje el
    /// prompt y deja una línea de más.
    cols: Option<u16>,
    rows: Option<u16>,
}

/// Dónde puede vivir una carpeta propia: las mismas raíces que el modo Work y el Editor
/// (`DAIMON_EXTERNAL_ROOTS`, separadas como el PATH: `:`, o `;` en Windows; por defecto la carpeta
/// personal). Una entrada relativa se descarta: querría decir «cualquier lado».
pub(crate) fn external_roots() -> Vec<PathBuf> {
    roots_from(
        &std::env::var("DAIMON_EXTERNAL_ROOTS").unwrap_or_default(),
        std::env::home_dir(),
    )
}

fn roots_from(raw: &str, home: Option<PathBuf>) -> Vec<PathBuf> {
    let roots: Vec<PathBuf> = std::env::split_paths(raw)
        .map(|part| PathBuf::from(part.to_string_lossy().trim()))
        .filter(|path| path.is_absolute())
        .collect();
    if !roots.is_empty() {
        return roots;
    }
    home.filter(|home| home.is_absolute()).into_iter().collect()
}

/// `canonicalize` en Windows contesta `\\?\C:\…`, y `\\?\UNC\servidor\…` si es de la red: así PowerShell no abre la
/// carpeta como la de un disco.
fn without_prefix(folder: PathBuf) -> PathBuf {
    let Some(plain) = folder.to_str().and_then(|text| text.strip_prefix(r"\\?\")) else {
        return folder;
    };
    match plain.strip_prefix(r"UNC\") {
        Some(share) => PathBuf::from(format!(r"\\{share}")),
        None if plain.get(1..2) == Some(":") => PathBuf::from(plain),
        None => folder,
    }
}

/// La carpeta del proyecto: relativa a la raíz de Daimon, o absoluta si es una carpeta propia
/// (`~/Documentos/tienda`) bajo una raíz permitida. No es una barrera (el shell puede hacer
/// `cd`): si no sirve, se abre en la raíz y se avisa, para que nadie crea que está en el
/// proyecto. El aviso va a la terminal y al log: `:?` escapa lo que venga en la URL.
pub(crate) fn shell_directory(
    root: &Path,
    external: &[PathBuf],
    requested: &str,
) -> Result<PathBuf, String> {
    let notice = || format!("No existe la carpeta {requested:?}: abriendo en la raíz.");
    if Path::new(requested).is_absolute() {
        let folder = Path::new(requested).canonicalize().map_err(|_| notice())?;
        let allowed = std::iter::once(root)
            .chain(external.iter().map(PathBuf::as_path))
            .filter_map(|base| base.canonicalize().ok())
            .any(|base| folder.starts_with(&base));
        return if allowed && folder.is_dir() {
            Ok(without_prefix(folder))
        } else {
            Err(notice())
        };
    }
    crate::editor::resolve_within_root(root, requested)
        .filter(|path| path.is_dir())
        .ok_or_else(notice)
}

// La key ya la validó `auth::require_api_key`; falta confirmar el subprotocolo pedido, o el
// navegador cierra el socket apenas se abre.
pub(crate) async fn pty_ws_handler(
    ws: WebSocketUpgrade,
    headers: HeaderMap,
    Query(query): Query<PtyQuery>,
    State(state): State<AppState>,
) -> Response {
    let Some(slot) = take_pty_slot(&state.pty_sessions) else {
        log::warn!("Terminal rechazada: ya hay {MAX_PTY_SESSIONS} abiertas");
        return (
            StatusCode::TOO_MANY_REQUESTS,
            format!("Ya hay {MAX_PTY_SESSIONS} terminales abiertas: cerrá alguna."),
        )
            .into_response();
    };
    let requested = crate::auth::requested_ws_protocols(&headers);
    let ws = if requested.is_empty() {
        ws
    } else {
        ws.protocols(requested)
    };
    let (cwd, notice) = match shell_directory(&state.daimon_root, &external_roots(), &query.cwd) {
        Ok(cwd) => (cwd, None),
        Err(notice) => {
            log::warn!("{notice}");
            (state.daimon_root.clone(), Some(notice))
        }
    };
    let size = pty_size(
        query.cols.unwrap_or(DEFAULT_COLS),
        query.rows.unwrap_or(DEFAULT_ROWS),
    );
    ws.on_upgrade(move |socket| async move {
        let _slot = slot;
        let vault = vault_env(&state.daimon_root, &cwd).await;
        handle_pty_socket(socket, cwd, size, notice, vault).await;
    })
    .into_response()
}

async fn handle_pty_socket(
    socket: WebSocket,
    cwd: PathBuf,
    size: PtySize,
    notice: Option<String>,
    vault: Vec<(String, String)>,
) {
    let ShellSession { master, child } = match spawn_shell(&cwd, size, &vault) {
        Ok(session) => session,
        Err(error) => {
            log::error!("No se pudo abrir la terminal: {error}");
            return;
        }
    };
    let (reader, writer) = match (master.try_clone_reader(), master.take_writer()) {
        (Ok(reader), Ok(writer)) => (reader, writer),
        _ => {
            log::error!("No se pudo conectar con la terminal");
            let mut killer = child.clone_killer();
            if let Err(error) = killer.kill() {
                log::warn!("No se pudo cerrar el shell: {error}");
            }
            reap_in_background(child);
            return;
        }
    };
    let mut killer = child.clone_killer();
    let shell_exited = reap_in_background(child);

    let (mut sink, mut stream) = socket.split();
    if let Some(notice) = notice {
        let _ = sink
            .send(Message::Text(format!("\x1b[2m{notice}\x1b[0m\r\n")))
            .await;
    }

    let (output_tx, mut output_rx) = tokio::sync::mpsc::channel::<Vec<u8>>(OUTPUT_QUEUE);
    tokio::task::spawn_blocking(move || read_shell_output(reader, output_tx));

    // Escribir puede bloquear si el programa no lee: en su propio hilo, no frena al host.
    let (input_tx, input_rx) = std::sync::mpsc::channel::<Vec<u8>>();
    tokio::task::spawn_blocking(move || write_shell_input(writer, input_rx));

    let forward_output = async {
        while let Some(bytes) = output_rx.recv().await {
            if sink.send(Message::Binary(bytes)).await.is_err() {
                return;
            }
        }
        // El shell terminó (`exit`): se cierra para que el navegador abra otro.
        let _ = sink.close().await;
    };

    // `async move`: MasterPty no es Sync, así que este futuro tiene que ser su dueño.
    let forward_input = async move {
        while let Some(Ok(message)) = stream.next().await {
            let text = match message {
                Message::Text(text) => text,
                Message::Close(_) => return,
                _ => continue,
            };
            match serde_json::from_str::<ClientMessage>(&text) {
                Ok(ClientMessage::Input { data }) => {
                    if input_tx.send(data.into_bytes()).is_err() {
                        return;
                    }
                }
                Ok(ClientMessage::Resize { cols, rows }) => {
                    if let Err(error) = master.resize(pty_size(cols, rows)) {
                        log::warn!("No se pudo cambiar el tamaño de la terminal: {error}");
                    }
                }
                Err(error) => log::warn!("Mensaje de terminal inválido: {error}"),
            }
        }
    };

    // Un trabajo en segundo plano mantiene abierta la pseudoterminal: la lectura no ve el fin
    // aunque el shell ya no esté, y sin esto la pantalla quedaría congelada.
    let last_output = async {
        // Un error acá significa que el hilo que espera ya no está: tampoco hay más shell.
        let _ = shell_exited.await;
        tokio::time::sleep(LAST_OUTPUT_GRACE).await;
    };

    tokio::select! {
        () = forward_output => {}
        () = last_output => {
            let _ = sink.close().await;
        }
        () = forward_input => {
            if let Err(error) = killer.kill() {
                log::warn!("No se pudo cerrar el shell: {error}");
            }
        }
    }
}

/// Esperarlo bloquea hasta que termine: en su propio hilo, no frena al host.
fn reap_in_background(
    mut child: Box<dyn Child + Send + Sync>,
) -> tokio::sync::oneshot::Receiver<()> {
    let (exited_tx, exited_rx) = tokio::sync::oneshot::channel();
    tokio::task::spawn_blocking(move || {
        if let Err(error) = child.wait() {
            log::warn!("No se pudo esperar al shell: {error}");
        }
        let _ = exited_tx.send(());
    });
    exited_rx
}

fn read_shell_output(mut reader: Box<dyn Read + Send>, output: tokio::sync::mpsc::Sender<Vec<u8>>) {
    let mut buffer = [0_u8; READ_BUFFER_BYTES];
    loop {
        match reader.read(&mut buffer) {
            // En Linux, leer de la terminal con el shell ya muerto da error (EIO): también es el fin.
            Ok(0) | Err(_) => return,
            Ok(read) => {
                if output.blocking_send(buffer[..read].to_vec()).is_err() {
                    return;
                }
            }
        }
    }
}

fn write_shell_input(mut writer: Box<dyn Write + Send>, input: std::sync::mpsc::Receiver<Vec<u8>>) {
    while let Ok(bytes) = input.recv() {
        if writer.write_all(&bytes).is_err() || writer.flush().is_err() {
            return;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn there_is_a_cap_on_open_terminals_and_closing_one_frees_its_place() {
        let open = Arc::new(AtomicUsize::new(0));
        let mut slots: Vec<_> = (0..MAX_PTY_SESSIONS)
            .map(|_| take_pty_slot(&open).unwrap())
            .collect();
        assert!(take_pty_slot(&open).is_none());
        slots.pop();
        let again = take_pty_slot(&open);
        assert!(again.is_some());
        assert!(take_pty_slot(&open).is_none());
        assert_eq!(open.load(Ordering::Acquire), MAX_PTY_SESSIONS);
    }

    #[test]
    fn recognizes_the_provider_keys_and_keeps_the_rest() {
        for name in [
            "DAIMON_API_KEY",
            "DEEPSEEK_API_KEY",
            "GITHUB_TOKEN",
            "client_secret",
            "DB_PASSWORD",
            "DAIMON_MISMEM_AUTH",
            "DAIMON_MEMORY_AUTH",
            "DAIMON_COMPANY_DB_URL",
            "DATABASE_URL",
            "SENTRY_DSN",
            "SESSION_COOKIE",
            "SMTP_PASS",
            "MYSQL_PWD",
        ] {
            assert!(is_secret_env(name), "{name}");
        }
        for name in [
            "PATH",
            "HOME",
            "LANG",
            "EDITOR",
            "PWD",
            "OLDPWD",
            "SSH_AUTH_SOCK",
            "XAUTHORITY",
        ] {
            assert!(!is_secret_env(name), "{name}");
        }
    }

    #[test]
    fn the_shell_environment_has_no_secrets_and_knows_it_has_colors() {
        // SAFETY: este test es el único que toca esta variable, con un nombre propio.
        unsafe { std::env::set_var("PTY_TEST_API_KEY", "no-se-ve") };
        let builder = shell_builder(
            Path::new("/"),
            ["PTY_TEST_API_KEY".to_string()].into_iter(),
            &[],
        );
        assert_eq!(builder.get_env("PTY_TEST_API_KEY"), None);
        assert_eq!(builder.get_env("TERM"), Some(OsStr::new("xterm-256color")));
    }

    #[test]
    fn the_keys_of_the_project_reach_the_shell_even_if_the_host_has_one_with_the_same_name() {
        let vault = parse_vault(b"STRIPE_KEY=a=b\0CERT=uno\ndos\0");
        let builder = shell_builder(
            Path::new("/"),
            ["STRIPE_KEY".to_string()].into_iter(),
            &vault,
        );
        assert_eq!(builder.get_env("STRIPE_KEY"), Some(OsStr::new("a=b")));
        assert_eq!(builder.get_env("CERT"), Some(OsStr::new("uno\ndos")));
        assert!(parse_vault(b"").is_empty());
    }

    #[tokio::test]
    async fn without_a_vault_to_ask_the_terminal_still_opens() {
        assert!(
            vault_env(Path::new("/no/existe"), Path::new("/"))
                .await
                .is_empty()
        );
    }

    #[test]
    fn the_shell_opens_in_the_project_folder_only_if_it_exists_inside_the_root() {
        let root = std::env::temp_dir().join(format!("pty-cwd-{}", std::process::id()));
        std::fs::create_dir_all(root.join("repos/uno")).unwrap();
        std::fs::write(root.join("archivo"), "x").unwrap();
        assert_eq!(shell_directory(&root, &[], "").unwrap(), root.join(""));
        assert_eq!(
            shell_directory(&root, &[], "repos/uno").unwrap(),
            root.join("repos/uno")
        );
        for wrong in ["../afuera", "/etc", "no-existe", "archivo"] {
            let notice = shell_directory(&root, &[], wrong).unwrap_err();
            assert!(notice.contains(wrong), "{notice}");
        }
        let injected = shell_directory(&root, &[], "x\x1b]52;c;aG9sYQ==\x07").unwrap_err();
        assert!(!injected.chars().any(char::is_control), "{injected}");
        std::fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    fn the_allowed_roots_are_split_like_the_path_of_each_system() {
        let (one, two) = if cfg!(windows) {
            (r"C:\Users\Ana", r"D:\trabajo")
        } else {
            ("/home/ana", "/mnt/trabajo")
        };
        let raw = std::env::join_paths([one, "relativa", two]).unwrap();
        let home = Some(PathBuf::from(one));
        assert_eq!(
            roots_from(raw.to_str().unwrap(), None),
            [PathBuf::from(one), PathBuf::from(two)]
        );
        assert_eq!(roots_from("", home.clone()), [PathBuf::from(one)]);
        assert_eq!(roots_from("relativa", home), [PathBuf::from(one)]);
    }

    #[test]
    fn a_windows_folder_loses_the_prefix_of_its_long_form() {
        let plain = |text: &str| without_prefix(PathBuf::from(text));
        assert_eq!(plain(r"\\?\C:\Users\Ana"), PathBuf::from(r"C:\Users\Ana"));
        assert_eq!(
            plain(r"\\?\UNC\casa\fotos"),
            PathBuf::from(r"\\casa\fotos")
        );
        let volume = r"\\?\Volume{9b1f}\fotos";
        assert_eq!(plain(volume), PathBuf::from(volume));
        assert_eq!(plain("/home/ana"), PathBuf::from("/home/ana"));
    }

    #[test]
    fn the_shell_opens_in_an_own_folder_only_under_an_allowed_root() {
        // Experimento del 16/11: la sesión de `~/Documentos/tienda` abría la terminal en Daimon.
        let base = std::env::temp_dir().join(format!("pty-propia-{}", std::process::id()));
        let root = base.join("daimon");
        let home = base.join("casa");
        std::fs::create_dir_all(&root).unwrap();
        std::fs::create_dir_all(home.join("tienda")).unwrap();
        std::fs::create_dir_all(base.join("ajena")).unwrap();
        let external = [home.clone()];
        let tienda = home.join("tienda");
        assert_eq!(
            shell_directory(&root, &external, tienda.to_str().unwrap()).unwrap(),
            without_prefix(tienda.canonicalize().unwrap())
        );
        let root_abs = without_prefix(root.canonicalize().unwrap());
        assert_eq!(
            shell_directory(&root, &[], root_abs.to_str().unwrap()).unwrap(),
            root_abs
        );
        let escapes = [
            base.join("ajena"),
            home.join("tienda/../../ajena"),
            home.join("no-existe"),
        ];
        for wrong in escapes {
            assert!(
                shell_directory(&root, &external, wrong.to_str().unwrap()).is_err(),
                "{wrong:?}"
            );
        }
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(base.join("ajena"), home.join("atajo")).unwrap();
            let link = home.join("atajo");
            assert!(shell_directory(&root, &external, link.to_str().unwrap()).is_err());
        }
        std::fs::remove_dir_all(&base).unwrap();
    }

    #[test]
    fn parses_the_browser_messages() {
        assert_eq!(
            serde_json::from_str::<ClientMessage>(r#"{"type":"input","data":"ls\r"}"#).unwrap(),
            ClientMessage::Input {
                data: "ls\r".to_string()
            },
        );
        assert_eq!(
            serde_json::from_str::<ClientMessage>(r#"{"type":"resize","cols":120,"rows":30}"#)
                .unwrap(),
            ClientMessage::Resize {
                cols: 120,
                rows: 30
            },
        );
        assert!(serde_json::from_str::<ClientMessage>(r#"{"type":"otra"}"#).is_err());
    }

    #[cfg(unix)]
    #[test]
    fn the_shell_runs_in_a_real_terminal() {
        let cwd = std::env::temp_dir();
        let ShellSession { master, mut child } =
            spawn_shell(&cwd, pty_size(DEFAULT_COLS, DEFAULT_ROWS), &[]).unwrap();
        let mut reader = master.try_clone_reader().unwrap();
        let mut writer = master.take_writer().unwrap();
        writer
            .write_all(b"test -t 1 && echo termi$((40+2)); exit\n")
            .unwrap();
        writer.flush().unwrap();
        let (done_tx, done_rx) = std::sync::mpsc::channel();
        std::thread::spawn(move || {
            let mut text = String::new();
            let mut buffer = [0_u8; 1024];
            while let Ok(read) = reader.read(&mut buffer) {
                if read == 0 {
                    break;
                }
                text.push_str(&String::from_utf8_lossy(&buffer[..read]));
                if text.contains("termi42") {
                    break;
                }
            }
            let _ = done_tx.send(text);
        });
        let text = done_rx
            .recv_timeout(std::time::Duration::from_secs(15))
            .unwrap_or_default();
        let _ = child.kill();
        assert!(text.contains("termi42"), "salida: {text}");
    }
}
