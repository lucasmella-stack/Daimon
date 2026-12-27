use std::process::ExitStatus;

use axum::{Json, extract::State, response::IntoResponse};
use serde::{Deserialize, Serialize};
use tokio::process::Command;

use crate::state::AppState;

#[derive(Deserialize)]
pub(crate) struct TerminalRequest {
    command: String,
    /// Optional per-request timeout; clamped to [1, 30] so a request can
    /// shorten the window but never extend it past the security contract.
    #[serde(default)]
    timeout_secs: Option<u64>,
    /// La carpeta de la sesión del Editor (relativa a la raíz o absoluta bajo una raíz
    /// permitida), resuelta como la de la terminal. Sin ella, la raíz de Daimon: el panel Git
    /// corría ahí aunque la sesión estuviera en `~/Documentos/tienda` y mostraba otro repo.
    #[serde(default)]
    cwd: Option<String>,
}

/// Hard ceiling for one-shot terminal commands (matches the Python host).
const TERMINAL_TIMEOUT_SECS: u64 = 30;

#[derive(Serialize)]
struct TerminalResponse {
    stdout: String,
    stderr: String,
    exit_code: i32,
}

/// PowerShell emits its banner and pipes in the legacy codepage; forcing UTF-8
/// on the codepage (input) and both output encodings keeps accents intact
/// through from_utf8_lossy. InputEncoding can throw with redirected stdin,
/// hence the try/catch.
const PWSH_UTF8_PRELUDE: &str = "try { chcp 65001 | Out-Null; [Console]::InputEncoding=[System.Text.Encoding]::UTF8 } catch {}; [Console]::OutputEncoding=[System.Text.Encoding]::UTF8; $OutputEncoding=[System.Text.Encoding]::UTF8";

/// Código de salida efectivo de un proceso.
///
/// En Unix `ExitStatus::code()` es None cuando el proceso murió por señal, y
/// antes caíamos en `unwrap_or(0)`: un `kill -9` se reportaba como éxito.
/// La convención del shell es 128+señal (SIGKILL(9) => 137); si tampoco hay
/// señal, -1 (issue #177).
fn exit_code_of(status: &ExitStatus) -> i32 {
    if let Some(code) = status.code() {
        return code;
    }
    #[cfg(unix)]
    {
        use std::os::unix::process::ExitStatusExt;
        if let Some(signal) = status.signal() {
            return 128 + signal;
        }
    }
    -1
}

// POST /v1/editor/terminal — run a single command and return its output.
pub(crate) async fn run_terminal_handler(
    State(state): State<AppState>,
    Json(req): Json<TerminalRequest>,
) -> impl IntoResponse {
    let cmd = req.command.trim();
    if cmd.is_empty() {
        return Json(TerminalResponse {
            stdout: String::new(),
            stderr: "Comando vacío".to_string(),
            exit_code: -1,
        });
    }

    // Una carpeta pedida que no sirve es un error: correr en la raíz mostraría otro repo.
    let dir = match req
        .cwd
        .as_deref()
        .map(str::trim)
        .filter(|cwd| !cwd.is_empty())
    {
        None => state.daimon_root.clone(),
        Some(cwd) => match crate::pty::shell_directory(
            &state.daimon_root,
            &crate::pty::external_roots(),
            cwd,
        ) {
            Ok(dir) => dir,
            Err(_) => {
                return Json(TerminalResponse {
                    stdout: String::new(),
                    stderr: format!(
                        "No existe la carpeta {cwd:?} o queda fuera de las raíces permitidas."
                    ),
                    exit_code: -1,
                });
            }
        },
    };

    let mut cmd_proc = if cfg!(target_os = "windows") {
        let mut c = Command::new("powershell.exe");
        let wrapped = format!("{PWSH_UTF8_PRELUDE}; {cmd}");
        c.args(["-NoLogo", "-NoProfile", "-Command", &wrapped]);
        c
    } else {
        let mut c = Command::new("bash");
        c.args(["-c", cmd]);
        c
    };

    let timeout_secs = req
        .timeout_secs
        .unwrap_or(TERMINAL_TIMEOUT_SECS)
        .clamp(1, TERMINAL_TIMEOUT_SECS);

    // Without a bound, a hanging command holds the request (and the shell
    // process) forever; kill_on_drop reaps the child when the timeout fires.
    cmd_proc.current_dir(&dir).kill_on_drop(true);
    for (name, _) in std::env::vars_os() {
        if crate::pty::is_secret_env(&name.to_string_lossy()) {
            cmd_proc.env_remove(&name);
        }
    }
    match tokio::time::timeout(
        std::time::Duration::from_secs(timeout_secs),
        cmd_proc.output(),
    )
    .await
    {
        Ok(Ok(out)) => Json(TerminalResponse {
            stdout: String::from_utf8_lossy(&out.stdout).into_owned(),
            stderr: String::from_utf8_lossy(&out.stderr).into_owned(),
            exit_code: exit_code_of(&out.status),
        }),
        Ok(Err(e)) => Json(TerminalResponse {
            stdout: String::new(),
            stderr: format!("Error al ejecutar comando: {e}"),
            exit_code: -1,
        }),
        Err(_) => Json(TerminalResponse {
            stdout: String::new(),
            stderr: format!("Error: Comando excedió el tiempo límite de {timeout_secs}s"),
            exit_code: -1,
        }),
    }
}
