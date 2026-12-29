//! Daimon instalado en Windows: lo que en Linux hace el lanzador del .deb (`scripts/paquete/deb/daimon`).
//!
//! El instalador deja el programa entero al lado de este ejecutable. Antes de abrir la ventana se prepara la
//! carpeta de la persona (la primera vez y en cada versión nueva), se prenden los servicios y se toman sus
//! puertos. Compilado desde el clon no hay `PAQUETE` al lado, y no se hace nada de esto.

use std::io::{Read, Write};
use std::net::TcpStream;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

const PYTHON: &str = "services/host/.venv/Scripts/python.exe";
const ENV_FILE: &str = "services/host/.env";
const RUN: &str = ".daimon-runtime/run";
/// La versión que ya quedó preparada. Se escribe al final: si se corta en el medio, se empieza de nuevo.
const READY: &str = ".daimon-runtime/VERSION";

/// La carpeta del programa, si `exe` es el instalado.
fn installed(exe: &Path) -> Option<PathBuf> {
    let root = exe.parent()?;
    (root.join("PAQUETE").is_file() && root.join("VERSION").is_file()).then(|| root.to_path_buf())
}

/// Los puertos del `.env`, y nada más: ahí también están las claves.
fn ports(env_file: &str) -> Vec<(&str, &str)> {
    env_file
        .lines()
        .filter_map(|line| line.split_once('='))
        .filter(|(key, value)| key.starts_with("DAIMON_") && key.ends_with("_PORT") && value.parse::<u16>().is_ok())
        .collect()
}

/// ¿Contesta el motor? Sin una biblioteca de HTTP: alcanza con que la respuesta empiece como una.
fn answers(port: u16) -> bool {
    let Ok(mut stream) = TcpStream::connect_timeout(&([127, 0, 0, 1], port).into(), Duration::from_secs(1)) else {
        return false;
    };
    let _ = stream.set_read_timeout(Some(Duration::from_secs(2)));
    let mut start = [0; 5];
    stream.write_all(b"GET /health HTTP/1.0\r\n\r\n").is_ok() && stream.read_exact(&mut start).is_ok() && &start == b"HTTP/"
}

/// Un comando sin ventana de consola, parado en el programa y con lo que diga en `log`.
fn hidden(program: impl AsRef<std::ffi::OsStr>, root: &Path, log: &str) -> std::io::Result<Command> {
    let run = root.join(RUN);
    std::fs::create_dir_all(&run)?;
    let log = std::fs::File::create(run.join(log))?;
    let mut command = Command::new(program);
    command.current_dir(root).stdin(Stdio::null()).stderr(log.try_clone()?).stdout(log);
    // Escribiendo en un archivo, Python usa en Windows la página de códigos del país: una «→» lo cortaba.
    command.env("PYTHONUTF8", "1");
    #[cfg(windows)]
    std::os::windows::process::CommandExt::creation_flags(&mut command, 0x0800_0000); // CREATE_NO_WINDOW
    Ok(command)
}

fn prepare(root: &Path, home: &Path) -> std::io::Result<()> {
    let env_file = root.join(ENV_FILE);
    if !env_file.exists() {
        let mut first = hidden(root.join(PYTHON), root, "puertos.log")?;
        first.arg("scripts/entorno-paquete.py").arg(env_file).arg(home);
        finish(first.arg(root.join("tools").join("whisper").join("Release").join("whisper-server.exe")))?;
    }
    finish(hidden(root.join(PYTHON), root, "preparar.log")?.args(["scripts/setup-workbench.py", "--no-prompt"]))?;
    std::fs::copy(root.join("VERSION"), root.join(READY)).map(|_| ())
}

fn finish(command: &mut Command) -> std::io::Result<()> {
    let status = command.status()?;
    if status.success() { Ok(()) } else { Err(std::io::Error::other(status.to_string())) }
}

/// Prende los servicios sin esperarlos. Con otro arranque en marcha no hace nada: dos a la vez se pisan.
fn start_services(root: &Path) -> std::io::Result<()> {
    std::fs::create_dir_all(root.join(RUN))?;
    let lock = std::fs::File::create(root.join(RUN).join("desktop-start.lock"))?;
    if matches!(lock.try_lock(), Err(std::fs::TryLockError::WouldBlock)) {
        return Ok(());
    }
    let mut up = hidden("powershell.exe", root, "desktop-start.log")?;
    up.args(["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", "scripts/daimon.ps1", "up"]);
    let mut child = up.spawn()?;
    std::thread::spawn(move || {
        let _ = child.wait();
        drop(lock);
    });
    Ok(())
}

/// Se llama antes de armar la app: los puertos viajan a la ventana por el entorno.
pub fn open() {
    let Some(root) = std::env::current_exe().ok().and_then(|exe| installed(&exe)) else { return };
    let home = root.parent().unwrap_or(&root);
    std::env::set_var("DAIMON_PIPER_MODELS_DIR", home.join("voces"));
    let read = |name: &str| std::fs::read_to_string(root.join(name)).unwrap_or_default();
    let (version, before) = (read("VERSION"), read(READY));
    if before != version {
        if let Err(error) = prepare(&root, home) {
            rfd::MessageDialog::new()
                .set_level(rfd::MessageLevel::Error)
                .set_title("Daimon")
                .set_description(format!(
                    "Daimon no pudo prepararse ({error}). Abrilo de nuevo; si sigue igual, reinstalalo desde daimon.soy."
                ))
                .show();
            std::process::exit(1);
        }
    }
    if let Err(error) = start_services(&root) {
        eprintln!("No se pudieron prender los servicios: {error}");
    }
    let env_file = read(ENV_FILE);
    let ports = ports(&env_file);
    for (key, port) in &ports {
        std::env::set_var(key, port);
    }
    // Recién actualizada, la ventana no recuerda qué modelo estaba elegido: sin el motor muestra otro.
    let host = ports.iter().find(|(key, _)| *key == "DAIMON_HOST_PYTHON_PORT").and_then(|(_, port)| port.parse().ok());
    if let (false, Some(port)) = (before.is_empty() || before == version, host) {
        let limit = Instant::now() + Duration::from_secs(20);
        while !answers(port) && Instant::now() < limit {
            std::thread::sleep(Duration::from_millis(200));
        }
    }
}

#[cfg(test)]
mod tests {
    use super::{answers, hidden, installed, ports};
    use std::io::{Read, Write};

    #[test]
    fn desde_el_clon_no_hace_nada() {
        let folder = std::env::temp_dir().join(format!("daimon-paquete-{}", std::process::id()));
        std::fs::create_dir_all(&folder).unwrap();
        let exe = folder.join("Daimon.exe");
        assert_eq!(installed(&exe), None);
        std::fs::write(folder.join("PAQUETE"), "").unwrap();
        assert_eq!(installed(&exe), None, "sin versión, la instalación quedó a medias");
        std::fs::write(folder.join("VERSION"), "1").unwrap();
        assert_eq!(installed(&exe).as_deref(), Some(folder.as_path()));
        std::fs::remove_dir_all(&folder).unwrap();
    }

    #[test]
    fn lo_que_prende_escribe_en_utf8() {
        let folder = std::env::temp_dir().join(format!("daimon-utf8-{}", std::process::id()));
        std::fs::create_dir_all(&folder).unwrap();
        let command = hidden("python", &folder, "preparar.log").unwrap();
        assert!(command.get_envs().any(|(key, value)| key == "PYTHONUTF8" && value == Some("1".as_ref())));
        std::fs::remove_dir_all(&folder).unwrap();
    }

    #[test]
    fn del_env_salen_los_puertos_y_ninguna_clave() {
        let text = "DAIMON_API_KEY=123\r\nDAIMON_HOST_PORT=18180\r\nDAIMON_VOICE_PORT=abc\nOTRO_PORT=1\n# DAIMON_LLM_PORT=2\nDAIMON_LLM_PORT=19000";
        assert_eq!(ports(text), [("DAIMON_HOST_PORT", "18180"), ("DAIMON_LLM_PORT", "19000")]);
    }

    #[test]
    fn espera_a_que_el_motor_conteste_y_no_a_que_abra_el_puerto() {
        let server = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let port = server.local_addr().unwrap().port();
        let serve = std::thread::spawn(move || {
            drop(server.accept().unwrap()); // abre y corta: todavía no está
            let (mut stream, _) = server.accept().unwrap();
            let _ = stream.read(&mut [0; 64]);
            stream.write_all(b"HTTP/1.1 200 OK\r\n\r\n").unwrap();
        });
        assert!(!answers(port));
        assert!(answers(port));
        serve.join().unwrap();
        assert!(!answers(port), "ya no hay nadie");
    }
}
