use std::collections::{BTreeSet, HashMap};
use std::fs;
use std::path::Path;
use std::process::{Command, Stdio};
use std::thread;
use std::time::{Duration, Instant};

use crate::Huella;

/// Lo que está libre ahora mismo: VRAM según `nvidia-smi` y RAM según `MemAvailable`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Libre {
    pub vram_mb: u64,
    pub ram_mb: u64,
}

/// Huella de este equipo. Corre `nvidia-smi` y `llama-server --version` de verdad.
pub fn huella(motor: &Path) -> Huella {
    let meminfo = fs::read_to_string("/proc/meminfo").unwrap_or_default();
    let cpuinfo = fs::read_to_string("/proc/cpuinfo").unwrap_or_default();
    let permitidos = permitidos_del_proceso();
    huella_con(correr_real, motor, &meminfo, &cpuinfo, permitidos.as_ref())
}

/// Huella con las fuentes inyectadas: `correr(comando, args)` da la salida, o `None` si falló;
/// `meminfo` y `cpuinfo` son el contenido de `/proc/meminfo` y `/proc/cpuinfo`; `permitidos` son
/// los procesadores que el proceso puede usar (`None` si no se sabe).
pub fn huella_con(
    correr: impl Fn(&str, &[&str]) -> Option<String>,
    motor: &Path,
    meminfo: &str,
    cpuinfo: &str,
    permitidos: Option<&BTreeSet<usize>>,
) -> Huella {
    let (placa, vram_mb) = gpu(&correr, "name,memory.total")
        .map(|(nombre, mb)| (Some(nombre), mb))
        .unwrap_or((None, 0));
    let motor = correr(&motor.to_string_lossy(), &["--version"])
        .and_then(|salida| {
            salida
                .lines()
                .map(str::trim)
                .find(|l| !l.is_empty())
                .map(String::from)
        })
        .unwrap_or_default();
    let nucleos = nucleos_fisicos(cpuinfo, permitidos).unwrap_or_else(|| {
        permitidos
            .map(BTreeSet::len)
            .filter(|n| *n > 0)
            .or_else(|| std::thread::available_parallelism().ok().map(|n| n.get()))
            .unwrap_or(1) as u32
    });
    Huella {
        placa,
        vram_mb,
        ram_mb: meminfo_mb(meminfo, "MemTotal"),
        nucleos: nucleos.max(1),
        motor,
    }
}

/// VRAM y RAM libres ahora mismo.
pub fn libre() -> Libre {
    let meminfo = fs::read_to_string("/proc/meminfo").unwrap_or_default();
    libre_con(correr_real, &meminfo)
}

/// VRAM y RAM libres con las fuentes inyectadas (mismo criterio que `huella_con`).
pub fn libre_con(correr: impl Fn(&str, &[&str]) -> Option<String>, meminfo: &str) -> Libre {
    Libre {
        vram_mb: vram_libre_con(correr).unwrap_or(0),
        ram_mb: meminfo_mb(meminfo, "MemAvailable"),
    }
}

/// La VRAM libre según `nvidia-smi`: total menos usada. No `memory.free`, que ya descuenta la
/// reserva del driver (~380 MB en la 1650): con el margen de 600 MB encima se contaba dos veces y
/// el código no entraba al lado de la charla. `None` si no respondió: una máquina sin placa y un
/// nvidia-smi que falló un momento no son lo mismo.
pub fn vram_libre_con(correr: impl Fn(&str, &[&str]) -> Option<String>) -> Option<u64> {
    let salida = correr(
        "nvidia-smi",
        &[
            "--query-gpu=memory.total,memory.used",
            "--format=csv,noheader,nounits",
        ],
    )?;
    let (total, usada) = salida.lines().next()?.split_once(',')?;
    let total: u64 = total.trim().parse().ok()?;
    let usada: u64 = usada.trim().parse().ok()?;
    Some(total.saturating_sub(usada))
}

/// `true` si nvidia-smi responde ahora. Sin placa también es `false`: lo que importa es la placa del
/// perfil guardado (ver `exigir_placa`).
pub fn gpu_responde() -> bool {
    vram_libre_con(correr_real).is_some()
}

/// Recalibrar con la placa del perfil guardado y nvidia-smi sin responder mediría la máquina sin
/// GPU: el perfil quedaría con el procesador. Por eso no se recalibra.
pub fn exigir_placa(placa_guardada: Option<&str>, gpu_responde: bool) -> Result<(), String> {
    match (placa_guardada, gpu_responde) {
        (Some(_), false) => Err("nvidia-smi no responde, no recalibro".to_string()),
        _ => Ok(()),
    }
}

/// Primera GPU según `nvidia-smi`: nombre y VRAM total. `None` si no hay placa usable (comando
/// caído, salida rara o VRAM en cero).
fn gpu(correr: &impl Fn(&str, &[&str]) -> Option<String>, consulta: &str) -> Option<(String, u64)> {
    let formato = format!("--query-gpu={consulta}");
    let salida = correr(
        "nvidia-smi",
        &[formato.as_str(), "--format=csv,noheader,nounits"],
    )?;
    let linea = salida.lines().next()?;
    let (nombre, memoria) = linea.rsplit_once(',')?;
    let mb: u64 = memoria.trim().parse().ok()?;
    let nombre = nombre.trim();
    (!nombre.is_empty() && mb > 0).then(|| (nombre.to_string(), mb))
}

/// Núcleos físicos (pares físico-núcleo distintos), mirando sólo los procesadores permitidos.
/// Igual que `physical_cores` de daimon_o.py. `None` si no hay datos.
fn nucleos_fisicos(cpuinfo: &str, permitidos: Option<&BTreeSet<usize>>) -> Option<u32> {
    let mut vistos = BTreeSet::new();
    for bloque in cpuinfo.split("\n\n") {
        let campos: HashMap<&str, &str> = bloque
            .lines()
            .filter_map(|linea| linea.split_once(':'))
            .map(|(clave, valor)| (clave.trim(), valor.trim()))
            .collect();
        let Some(nucleo) = campos.get("core id") else {
            continue;
        };
        if let (Some(permitidos), Some(procesador)) = (permitidos, campos.get("processor"))
            && procesador
                .parse::<usize>()
                .is_ok_and(|p| !permitidos.contains(&p))
        {
            continue;
        }
        let fisico = campos.get("physical id").copied().unwrap_or("0");
        vistos.insert((fisico.to_string(), nucleo.to_string()));
    }
    (!vistos.is_empty()).then_some(vistos.len() as u32)
}

/// `MemTotal`, `MemAvailable`... de `/proc/meminfo`, en MB. Cero si no está.
fn meminfo_mb(meminfo: &str, clave: &str) -> u64 {
    meminfo
        .lines()
        .find_map(|linea| {
            let (k, valor) = linea.split_once(':')?;
            if k.trim() != clave {
                return None;
            }
            let kb: u64 = valor.split_whitespace().next()?.parse().ok()?;
            Some(kb / 1024)
        })
        .unwrap_or(0)
}

/// CPUs permitidos al proceso, de `Cpus_allowed_list` en `/proc/self/status` (p. ej. `0-3,6`).
fn permitidos_del_proceso() -> Option<BTreeSet<usize>> {
    let estado = fs::read_to_string("/proc/self/status").ok()?;
    let lista = estado
        .lines()
        .find_map(|l| l.strip_prefix("Cpus_allowed_list:"))?;
    let permitidos = parse_lista(lista.trim());
    (!permitidos.is_empty()).then_some(permitidos)
}

fn parse_lista(texto: &str) -> BTreeSet<usize> {
    let mut salida = BTreeSet::new();
    for parte in texto.split(',').map(str::trim).filter(|p| !p.is_empty()) {
        match parte.split_once('-') {
            Some((desde, hasta)) => {
                if let (Ok(desde), Ok(hasta)) =
                    (desde.trim().parse::<usize>(), hasta.trim().parse::<usize>())
                {
                    salida.extend(desde..=hasta);
                }
            }
            None => {
                if let Ok(n) = parte.parse::<usize>() {
                    salida.insert(n);
                }
            }
        }
    }
    salida
}

/// Plazo de cada comando del equipo. Si vence, el comando se mata y cuenta como caído: un
/// `nvidia-smi` colgado no puede trabar al vigía.
pub const PLAZO_COMANDO: Duration = Duration::from_secs(5);

/// Corre el comando de verdad con el plazo de `PLAZO_COMANDO`.
fn correr_real(comando: &str, args: &[&str]) -> Option<String> {
    correr_con_plazo(comando, args, PLAZO_COMANDO)
}

/// Corre el comando y espera su salida. `None` si no existe, falla, no dice nada o no termina
/// antes de `plazo`; en ese último caso el hijo se mata por su handle y se espera.
pub fn correr_con_plazo(comando: &str, args: &[&str], plazo: Duration) -> Option<String> {
    let mut hijo = Command::new(comando)
        .args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .ok()?;
    let inicio = Instant::now();
    loop {
        match hijo.try_wait() {
            Ok(Some(_)) => break,
            Ok(None) if inicio.elapsed() < plazo => thread::sleep(Duration::from_millis(20)),
            _ => {
                let _ = hijo.kill();
                let _ = hijo.wait();
                return None;
            }
        }
    }
    let salida = hijo.wait_with_output().ok()?;
    if !salida.status.success() {
        return None;
    }
    let out = String::from_utf8_lossy(&salida.stdout).into_owned();
    if out.trim().is_empty() {
        let err = String::from_utf8_lossy(&salida.stderr).into_owned();
        return (!err.trim().is_empty()).then_some(err);
    }
    Some(out)
}
