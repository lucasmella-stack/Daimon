//! Lectura barata de lo que mira el vigía: memoria, presión, carga, `/slots` por motor, los motores
//! (por `scripts/daimon pids`), el OOM en el log y `velocidad.jsonl`. Todo comando externo va con
//! plazo, y lo que no se puede leer no cuenta como sano: el vigía no actúa a ciegas.

use std::collections::BTreeMap;
use std::fs;
use std::io::{Read, Seek, SeekFrom};
use std::path::Path;
use std::time::{Duration, UNIX_EPOCH};

use serde_json::Value;

use crate::equipo::libre_con;
use crate::orquesta::nombre;
use crate::perfil::{Papel, Perfil};
use crate::vigia::{Memoria, Senales, rol_de};

/// Puertos de `/slots`: el `llama-server` del código y el núcleo (charla, capturas e imágenes).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Puertos {
    pub llm: u16,
    pub nucleo: u16,
}

impl Default for Puertos {
    fn default() -> Puertos {
        Puertos {
            llm: 8000,
            nucleo: 8005,
        }
    }
}

/// Un puerto de `--puerto-llm` o `--puerto-nucleo`: un número entre 1 y 65535.
pub fn parse_puerto(texto: &str) -> Result<u16, String> {
    texto
        .trim()
        .parse::<u16>()
        .ok()
        .filter(|p| *p > 0)
        .ok_or_else(|| format!("«{texto}» no es un puerto"))
}

/// Líneas del final del log que se miran por OOM.
pub const LINEAS_LOG: usize = 200;
/// Bytes del final del log que se leen para cubrir esas líneas.
const BYTES_LOG: u64 = 256 * 1024;
/// Turnos de velocidad que se guardan por papel (basta con la ventana de decidir).
const TURNOS_GUARDADOS: usize = 100;
/// Clock ticks por segundo de `/proc/<pid>/stat` en Linux (USER_HZ, casi siempre 100).
const CLK_TCK: f64 = 100.0;

/// Arma las señales de una vuelta. Los motores se buscan en `/proc` (ver `pids_de_proc`).
pub fn leer(
    run: &Path,
    perfil: &Perfil,
    mem: &Memoria,
    ahora: u64,
    puertos: &Puertos,
) -> Result<Senales, String> {
    let pids = pids_de_proc(Path::new("/proc"), puertos);
    Ok(leer_con_pids(&pids, puertos, run, perfil, mem, ahora))
}

/// Los PIDs de `llm` y `nucleo` en `proc_dir`, con la regla de `is_service_cmd` del lanzador: un
/// `llama-server` con `--port N` exacto. `scripts/daimon pids` hacía lo mismo para todos los
/// servicios y tardaba 17 s con la máquina del autor: el vigía le daba 5 y nunca leía (15/12).
pub fn pids_de_proc(proc_dir: &Path, puertos: &Puertos) -> BTreeMap<&'static str, Vec<u32>> {
    let mut por_rol: BTreeMap<&'static str, Vec<u32>> = BTreeMap::new();
    let Ok(entradas) = fs::read_dir(proc_dir) else {
        return por_rol;
    };
    let mut pids: Vec<u32> = entradas
        .filter_map(|e| e.ok()?.file_name().to_str()?.parse::<u32>().ok())
        .collect();
    pids.sort_unstable();
    for pid in pids {
        let Ok(crudo) = fs::read(proc_dir.join(pid.to_string()).join("cmdline")) else {
            continue;
        };
        let args: Vec<String> = crudo
            .split(|b| *b == 0)
            .filter(|a| !a.is_empty())
            .map(|a| String::from_utf8_lossy(a).into_owned())
            .collect();
        if !args.iter().any(|a| a.contains("llama-server")) {
            continue;
        }
        let puerto = args
            .windows(2)
            .find(|w| w[0] == "--port")
            .and_then(|w| w[1].parse::<u16>().ok());
        let rol = match puerto {
            Some(p) if p == puertos.llm => "llm",
            Some(p) if p == puertos.nucleo => "nucleo",
            _ => continue,
        };
        por_rol.entry(rol).or_default().push(pid);
    }
    por_rol
}

/// Las señales con la salida de `scripts/daimon pids` ya leída (así se prueba sin correr nada).
pub fn leer_con(
    salida_pids: &str,
    puertos: &Puertos,
    run: &Path,
    perfil: &Perfil,
    mem: &Memoria,
    ahora: u64,
) -> Senales {
    leer_con_pids(&pids_por_rol(salida_pids), puertos, run, perfil, mem, ahora)
}

/// Las señales con los PIDs de cada rol ya leídos.
pub fn leer_con_pids(
    pids: &BTreeMap<&'static str, Vec<u32>>,
    puertos: &Puertos,
    run: &Path,
    perfil: &Perfil,
    mem: &Memoria,
    ahora: u64,
) -> Senales {
    let mut s = Senales {
        ahora,
        mem_disponible_mb: mem_disponible_mb(),
        psi_avg60: fs::read_to_string("/proc/pressure/memory")
            .map(|t| psi_avg60(&t))
            .unwrap_or(0.0),
        carga1: fs::read_to_string("/proc/loadavg")
            .map(|t| carga1(&t))
            .unwrap_or(0.0),
        nucleos: perfil.huella.nucleos.max(1),
        ..Senales::default()
    };
    // Sólo se consulta /slots de los motores que están vivos: uno caído no está ocupado. El núcleo
    // es un enrutador: cada papel se pregunta por su modelo.
    let mut llm_vivo = false;
    let mut modelos_nucleo: Vec<(Papel, &'static str)> = Vec::new();
    for (papel, pp) in &perfil.papeles {
        if pp.apagado {
            continue;
        }
        let rol = rol_de(*papel);
        let del_rol = pids.get(rol).cloned().unwrap_or_default();
        let vivo = !del_rol.is_empty();
        s.motor_vivo.insert(*papel, vivo);
        if vivo && rol == "llm" {
            llm_vivo = true;
        }
        if vivo
            && rol == "nucleo"
            && let Some(alias) = alias_nucleo(*papel)
        {
            modelos_nucleo.push((*papel, alias));
        }
        if let Some(desde) = del_rol
            .iter()
            .filter_map(|pid| inicio_del_proceso(*pid, ahora))
            .min()
        {
            s.motor_desde.insert(*papel, desde);
        }
        let log = run.join(if rol == "llm" {
            "llm.log"
        } else {
            "nucleo.log"
        });
        s.oom_en_log
            .insert(*papel, oom_en_log(&log, s.motor_desde.get(papel).copied()));
    }
    // Lo que no responde cuenta como ocupado: no sé = no actuar.
    if llm_vivo {
        s.slots_ocupados
            .insert("llm", slots_ocupados_en(puertos.llm, None));
    }
    for (papel, alias) in modelos_nucleo {
        s.slots_ocupados.insert(
            nombre(papel),
            slots_ocupados_en(puertos.nucleo, Some(alias)),
        );
    }
    let desde: BTreeMap<Papel, u64> = mem
        .ultimo_intento
        .iter()
        .map(|(p, (t, _))| (*p, *t))
        .collect();
    s.velocidad = velocidad_por_papel(&run.join("velocidad.jsonl"), &desde);
    s
}

/// Los PIDs de cada rol, de la salida de `scripts/daimon pids`: en cada línea de un rol, los
/// números del final (un guion `—` significa que no hay ninguno).
pub fn pids_por_rol(salida: &str) -> BTreeMap<&'static str, Vec<u32>> {
    let mut por_rol: BTreeMap<&'static str, Vec<u32>> = BTreeMap::new();
    for linea in salida.lines() {
        let linea = linea.trim();
        let rol = if linea.starts_with("llama-server") || linea.starts_with("Ollama") {
            "llm"
        } else if linea.starts_with("núcleo local") {
            "nucleo"
        } else {
            continue;
        };
        let mut pids: Vec<u32> = linea
            .split_whitespace()
            .rev()
            .map_while(|tok| tok.parse::<u32>().ok())
            .collect();
        pids.reverse();
        por_rol.entry(rol).or_default().extend(pids);
    }
    por_rol
}

/// `avg60` de la línea `some` de `/proc/pressure/memory`. Cero si no está.
pub fn psi_avg60(texto: &str) -> f64 {
    texto
        .lines()
        .find(|l| l.starts_with("some"))
        .and_then(|l| {
            l.split_whitespace()
                .find_map(|tok| tok.strip_prefix("avg60="))
        })
        .and_then(|v| v.parse::<f64>().ok())
        .unwrap_or(0.0)
}

/// Carga de 1 minuto de `/proc/loadavg`. Cero si no se entiende.
pub fn carga1(texto: &str) -> f64 {
    texto
        .split_whitespace()
        .next()
        .and_then(|v| v.parse::<f64>().ok())
        .unwrap_or(0.0)
}

/// `true` si algún slot está procesando. Lo que no es una lista de slots cuenta como ocupado.
pub fn slots_ocupados_de(json: &Value) -> bool {
    match json.as_array() {
        Some(slots) => slots.iter().any(|s| {
            s.get("is_processing")
                .and_then(Value::as_bool)
                .unwrap_or(true)
        }),
        None => true,
    }
}

/// El alias fijo con que `start-nucleo.sh` registra cada papel del núcleo. El router no conoce los
/// `model_id` del catálogo (el perfil puede traer «gemma-4-e4b»), sólo estos alias.
pub fn alias_nucleo(papel: Papel) -> Option<&'static str> {
    match papel {
        Papel::Charla => Some("daimon-charla"),
        Papel::Capturas => Some("daimon-ocr"),
        Papel::Imagenes => Some("daimon-vista"),
        Papel::Codigo => None,
    }
}

/// Consulta `/slots` del puerto. Con `modelo`, pregunta por ese modelo: el núcleo es un enrutador y
/// sin `?model=` responde 400. Si falla, cuenta como ocupado (no sé = no actuar).
fn slots_ocupados_en(puerto: u16, modelo: Option<&str>) -> bool {
    let Ok(cliente) = reqwest::blocking::Client::builder()
        .timeout(Duration::from_secs(3))
        .build()
    else {
        return true;
    };
    let url = match modelo {
        Some(modelo) => format!("http://127.0.0.1:{puerto}/slots?model={modelo}"),
        None => format!("http://127.0.0.1:{puerto}/slots"),
    };
    match cliente.get(url).send().and_then(|r| r.json::<Value>()) {
        Ok(json) => slots_ocupados_de(&json),
        Err(_) => true,
    }
}

/// Memoria disponible (MemAvailable) en MB, de `/proc/meminfo`.
fn mem_disponible_mb() -> u64 {
    let meminfo = fs::read_to_string("/proc/meminfo").unwrap_or_default();
    libre_con(|_, _| None, &meminfo).ram_mb
}

/// Epoch en que arrancó el proceso, a partir de `/proc/<pid>/stat` y `/proc/uptime`.
pub fn inicio_del_proceso(pid: u32, ahora: u64) -> Option<u64> {
    let stat = fs::read_to_string(format!("/proc/{pid}/stat")).ok()?;
    // El nombre va entre paréntesis y puede tener espacios: se corta después del último ')'.
    let resto = stat.rsplit_once(')')?.1;
    // starttime es el campo 22; después del ')' el primero es el 3 (estado), así que el índice 19.
    let ticks: f64 = resto.split_whitespace().nth(19)?.parse().ok()?;
    let uptime: f64 = fs::read_to_string("/proc/uptime")
        .ok()?
        .split_whitespace()
        .next()?
        .parse()
        .ok()?;
    let hace = uptime - ticks / CLK_TCK;
    Some(ahora.saturating_sub(hace.max(0.0) as u64))
}

/// `true` si el log tiene un OOM en sus últimas líneas. Con `desde`, sólo cuenta si el log se
/// tocó después de que arrancó el motor (un OOM de antes de un reinicio ya no vale).
pub fn oom_en_log(ruta: &Path, desde: Option<u64>) -> bool {
    let Ok(mut archivo) = fs::File::open(ruta) else {
        return false;
    };
    if let (Some(desde), Ok(meta)) = (desde, archivo.metadata()) {
        let tocado = meta
            .modified()
            .ok()
            .and_then(|m| m.duration_since(UNIX_EPOCH).ok())
            .map_or(0, |d| d.as_secs());
        if tocado < desde {
            return false;
        }
    }
    let Ok(largo) = archivo.metadata().map(|m| m.len()) else {
        return false;
    };
    let _ = archivo.seek(SeekFrom::Start(largo.saturating_sub(BYTES_LOG)));
    let mut texto = String::new();
    if archivo.read_to_string(&mut texto).is_err() {
        // Un log con bytes que no son UTF-8: no se puede mirar, así que no cuenta.
        return false;
    }
    texto.lines().rev().take(LINEAS_LOG).any(|l| {
        let l = l.to_lowercase();
        l.contains("out of memory")
            || l.contains("cudamalloc failed")
            || l.contains("failed to allocate")
    })
}

/// Velocidades de `velocidad.jsonl` por papel, desde el epoch de la última acción de cada papel
/// (`desde`; sin entrada, todo). Las líneas que no se entienden se saltan.
pub fn velocidad_por_papel(ruta: &Path, desde: &BTreeMap<Papel, u64>) -> BTreeMap<Papel, Vec<f64>> {
    let mut salida: BTreeMap<Papel, Vec<f64>> = BTreeMap::new();
    let Ok(texto) = fs::read_to_string(ruta) else {
        return salida;
    };
    for linea in texto.lines() {
        let Ok(v) = serde_json::from_str::<Value>(linea) else {
            continue;
        };
        let (Some(t), Some(modelo), Some(tps)) = (
            v.get("t").and_then(Value::as_u64),
            v.get("model").and_then(Value::as_str),
            v.get("escribe_tps").and_then(Value::as_f64),
        ) else {
            continue;
        };
        let Some(papel) = papel_de_modelo(modelo) else {
            continue;
        };
        if t < desde.get(&papel).copied().unwrap_or(0) {
            continue;
        }
        let turnos = salida.entry(papel).or_default();
        turnos.push(tps);
        if turnos.len() > TURNOS_GUARDADOS {
            turnos.remove(0);
        }
    }
    salida
}

fn papel_de_modelo(modelo: &str) -> Option<Papel> {
    match modelo {
        "daimon-charla" => Some(Papel::Charla),
        "mellum2.1" => Some(Papel::Codigo),
        "daimon-ocr" => Some(Papel::Capturas),
        "daimon-vista" => Some(Papel::Imagenes),
        _ => None,
    }
}
