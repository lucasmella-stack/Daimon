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

/// Deja la carpeta lista para esta versión y devuelve la que había. De a una: con dos clics seguidos en el ícono,
/// la segunda espera y encuentra todo hecho, en vez de escribir otros puertos y otra clave encima.
fn prepare(root: &Path, home: &Path) -> std::io::Result<String> {
    let _turn = {
        let lock = lock_file(root, "preparar.lock")?;
        lock.lock()?;
        lock
    };
    let read = |name: &str| std::fs::read_to_string(root.join(name)).unwrap_or_default();
    let before = read(READY);
    if before == read("VERSION") {
        return Ok(before);
    }
    let env_file = root.join(ENV_FILE);
    if !env_file.exists() {
        let whisper = root.join("tools").join("whisper").join("Release").join("whisper-server.exe");
        finish(root, "puertos.log", |first| first.arg("scripts/entorno-paquete.py").arg(env_file).arg(home).arg(whisper))?;
    }
    finish(root, "preparar.log", |setup| setup.args(["scripts/setup-workbench.py", "--no-prompt"]))?;
    std::fs::copy(root.join("VERSION"), root.join(READY))?;
    Ok(before)
}

/// Corre un paso con el Python de Daimon. Si falla, el error es lo último que dijo.
fn finish(root: &Path, log: &str, step: impl FnOnce(&mut Command) -> &mut Command) -> std::io::Result<()> {
    let status = step(&mut hidden(root.join(PYTHON), root, log)?).status()?;
    if status.success() {
        return Ok(());
    }
    let said = std::fs::read(root.join(RUN).join(log)).unwrap_or_default();
    let last = String::from_utf8_lossy(&said).lines().map(str::trim).rfind(|line| !line.is_empty()).map(str::to_owned);
    Err(std::io::Error::other(last.unwrap_or_else(|| status.to_string())))
}

fn lock_file(root: &Path, name: &str) -> std::io::Result<std::fs::File> {
    std::fs::create_dir_all(root.join(RUN))?;
    // `read`: Windows no deja trabar un archivo abierto sólo para agregar.
    std::fs::File::options().create(true).read(true).append(true).open(root.join(RUN).join(name))
}

/// Prende los servicios sin esperarlos. Con otro arranque en marcha no hace nada: dos a la vez se pisan.
fn start_services(root: &Path) -> std::io::Result<()> {
    let lock = lock_file(root, "desktop-start.lock")?;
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
    let before = prepare(&root, home).unwrap_or_else(|error| {
        rfd::MessageDialog::new()
            .set_level(rfd::MessageLevel::Error)
            .set_title("Daimon")
            .set_description(format!(
                "Daimon no pudo prepararse ({error}). Abrilo de nuevo; si sigue igual, reinstalalo desde daimon.soy."
            ))
            .show();
        std::process::exit(1);
    });
    let read = |name: &str| std::fs::read_to_string(root.join(name)).unwrap_or_default();
    let env_file = read(ENV_FILE);
    let ports = ports(&env_file);
    for (key, port) in &ports {
        std::env::set_var(key, port);
    }
    if let Err(error) = start_services(&root) {
        eprintln!("No se pudieron prender los servicios: {error}");
    }
    // Recién actualizada, la ventana no recuerda qué modelo estaba elegido: sin el motor muestra otro.
    let host = ports.iter().find(|(key, _)| *key == "DAIMON_HOST_PYTHON_PORT").and_then(|(_, port)| port.parse().ok());
    if let (false, Some(port)) = (before.is_empty() || before == read("VERSION"), host) {
        let limit = Instant::now() + Duration::from_secs(20);
        while !answers(port) && Instant::now() < limit {
            std::thread::sleep(Duration::from_millis(200));
        }
    }
}

#[cfg(test)]
mod tests {
    #[cfg(unix)]
    use super::prepare;
    use super::{answers, hidden, installed, lock_file, ports};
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

    /// El programa instalado, con `sh` en el lugar de su Python: cada paso es un guion de mentira.
    #[cfg(unix)]
    fn mentira(name: &str, steps: &[(&str, &str)]) -> std::path::PathBuf {
        let root = std::env::temp_dir().join(format!("daimon-{name}-{}", std::process::id()));
        let python = root.join(super::PYTHON);
        std::fs::create_dir_all(python.parent().unwrap()).unwrap();
        std::fs::create_dir_all(root.join("scripts")).unwrap();
        std::os::unix::fs::symlink("/bin/sh", python).unwrap();
        std::fs::write(root.join("VERSION"), "2").unwrap();
        for (step, code) in steps {
            std::fs::write(root.join("scripts").join(step), code).unwrap();
        }
        root
    }

    #[cfg(unix)]
    #[test]
    fn con_dos_clics_seguidos_se_prepara_una_sola_vez() {
        let first = "echo puertos >> pasos; sleep 0.2; echo > \"$1\"";
        let root = mentira("dos-clics", &[("entorno-paquete.py", first), ("setup-workbench.py", "echo claves >> pasos; sleep 0.2")]);
        let mut before = std::thread::scope(|scope| {
            let clicks = [(); 2].map(|()| scope.spawn(|| prepare(&root, &root).unwrap()));
            clicks.map(|click| click.join().unwrap())
        });
        before.sort();
        assert_eq!(before, ["", "2"], "la segunda ya la encuentra lista");
        assert_eq!(std::fs::read_to_string(root.join("pasos")).unwrap(), "puertos\nclaves\n");
        std::fs::remove_dir_all(&root).unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn si_no_se_puede_preparar_dice_por_que() {
        let fails = "echo preparando; echo 'OSError: no queda lugar en el disco'; echo; exit 3";
        let root = mentira("sin-lugar", &[("entorno-paquete.py", fails)]);
        assert_eq!(prepare(&root, &root).unwrap_err().to_string(), "OSError: no queda lugar en el disco");
        std::fs::write(root.join("scripts/entorno-paquete.py"), "exit 3").unwrap();
        assert_eq!(prepare(&root, &root).unwrap_err().to_string(), "exit status: 3");
        std::fs::remove_dir_all(&root).unwrap();
    }

    /// Corre también en Windows: ahí el candado no se dejaba cerrar y Daimon no abría.
    #[test]
    fn el_candado_deja_pasar_de_a_uno() {
        let root = std::env::temp_dir().join(format!("daimon-candado-{}", std::process::id()));
        let first = lock_file(&root, "preparar.lock").unwrap();
        first.lock().unwrap();
        let second = lock_file(&root, "preparar.lock").unwrap();
        assert!(matches!(second.try_lock(), Err(std::fs::TryLockError::WouldBlock)));
        drop(first);
        second.try_lock().unwrap();
        drop(second);
        std::fs::remove_dir_all(&root).unwrap();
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
