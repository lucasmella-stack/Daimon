//! Vigía: decide qué arreglar cuando un motor se cae, se queda sin memoria, va lento o aparece un
//! OOM en el log. `decidir` es puro: las señales entran y sale una acción. La escalera sube un
//! escalón por cada intento que no resolvió el síntoma. Ejecutar lo decidido está en
//! `vigia_ejecuta`; el estado va en `traje-vigia.json`.

use std::collections::BTreeMap;
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::time::Duration;

use serde::{Deserialize, Serialize};

use crate::TrajeError;
use crate::orquesta::nombre;
use crate::perfil::{Papel, PapelPerfil, Perfil};

/// Tiempo de gracia desde que arrancó el proceso del motor: no cuenta como caído.
pub const GRACIA_S: u64 = 120;
/// Espera mínima entre dos acciones sobre el mismo motor.
pub const ENFRIAMIENTO_S: u64 = 120;
/// Una recalibración por papel por hora, como mucho.
pub const UNA_HORA_S: u64 = 3600;
pub const CINCO_MIN_S: u64 = 300;
/// Presión sostenida: PSI `some avg60` por encima de esto, o memoria disponible por debajo.
pub const PSI_LIMITE: f64 = 10.0;
pub const MEM_MINIMA_MB: u64 = 6 * 1024;
/// Turnos que se miran para la velocidad (promedio de los últimos).
pub const TURNOS_VENTANA: usize = 10;
/// Velocidad caída: promedio por debajo de este porcentaje de lo calibrado.
pub const FRACCION_VELOCIDAD: f64 = 0.5;
pub const NOMBRE_MEMORIA: &str = "traje-vigia.json";
/// Pausa entre vueltas del vigía.
pub const PAUSA: Duration = Duration::from_secs(10);

/// Lo que el vigía lee del equipo en una vuelta. Lo arma `senales::leer`.
#[derive(Debug, Clone, Default)]
pub struct Senales {
    pub ahora: u64,
    pub motor_vivo: BTreeMap<Papel, bool>,
    /// Epoch en que arrancó el proceso de cada motor.
    pub motor_desde: BTreeMap<Papel, u64>,
    pub oom_en_log: BTreeMap<Papel, bool>,
    /// Velocidades de escritura de los turnos desde la última acción del papel.
    pub velocidad: BTreeMap<Papel, Vec<f64>>,
    pub mem_disponible_mb: u64,
    pub psi_avg60: f64,
    pub carga1: f64,
    pub nucleos: u32,
    /// `true` si está procesando, o si no se pudo consultar. El código va con la clave `"llm"`; cada
    /// papel del núcleo con su nombre (`"charla"`, `"capturas"`, `"imagenes"`), porque el núcleo
    /// procesa por modelo.
    pub slots_ocupados: BTreeMap<&'static str, bool>,
}

/// Estado contra la oscilación. Guarda por papel el último intento (epoch y escalón alcanzado:
/// 0 Reiniciar, 1 Recalibrar, 2 BajarEscalon, 3 AlProcesador, 4 Apagar), desde cuándo hay presión,
/// y la clave del perfil que ya se revirtió (para no volver a decidirlo).
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct Memoria {
    pub ultimo_intento: BTreeMap<Papel, (u64, u32)>,
    pub presion_desde: Option<u64>,
    #[serde(default)]
    pub ultimo_revertido: Option<String>,
    /// Ya se anotó en `traje.log` que la presión no tiene papel que bajar (todo fijado a mano).
    #[serde(default)]
    pub presion_anotada: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Accion {
    Nada,
    Reiniciar(Papel),
    Recalibrar(Papel),
    BajarEscalon(Papel),
    AlProcesador(Papel),
    Apagar(Papel),
    VolverAlAnterior,
}

/// El síntoma que disparó la acción.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Senal {
    Oom,
    Caido,
    Lenta,
    Presion,
}

/// La acción que corresponde ahora. Anota el intento en `mem`.
pub fn decidir(s: &Senales, perfil: &Perfil, mem: &mut Memoria) -> Accion {
    decidir_explicado(s, perfil, mem).0
}

/// Como `decidir`, pero dice también el síntoma que disparó la acción (para el registro).
pub fn decidir_explicado(
    s: &Senales,
    perfil: &Perfil,
    mem: &mut Memoria,
) -> (Accion, Option<Senal>) {
    actualizar_presion(s, mem);
    if volver_si_peor(s, perfil, mem) && !algun_ocupado(s, perfil) {
        return (Accion::VolverAlAnterior, None);
    }
    for papel in Papel::PRIORIDAD {
        let Some(pp) = perfil.papeles.get(&papel) else {
            continue;
        };
        if pp.apagado || ocupado(s, papel) {
            continue;
        }
        match senal_de(s, papel, pp) {
            Some(senal) => {
                if let Some(accion) = intentar(s, papel, pp, perfil, mem) {
                    return (accion, Some(senal));
                }
            }
            None => reset_si_sano(s, papel, mem),
        }
    }
    // Presión sostenida: se baja el papel de menor prioridad que está corriendo, sin medir.
    if let Some(desde) = mem.presion_desde
        && s.ahora.saturating_sub(desde) >= CINCO_MIN_S
        && let Some(papel) = menor_prioridad_corriendo(s, perfil)
        && !ocupado(s, papel)
        && let Some(accion) = intentar_presion(s, papel, mem)
    {
        return (accion, Some(Senal::Presion));
    }
    (Accion::Nada, None)
}

/// `true` si la máquina está cargada: carga de 1 min > núcleos/2, o la memoria disponible no
/// alcanza para el piso más lo que pide el modelo.
pub fn cargada(s: &Senales, pp: &PapelPerfil) -> bool {
    let pide = pp.medicion.as_ref().map_or(0, |m| m.ram_mb);
    s.carga1 > f64::from(s.nucleos) / 2.0 || s.mem_disponible_mb < MEM_MINIMA_MB + pide
}

/// El rol de `scripts/daimon` que corre cada papel: el código va en `llm`; charla, capturas e
/// imágenes viven en `nucleo`.
pub fn rol_de(papel: Papel) -> &'static str {
    match papel {
        Papel::Codigo => "llm",
        Papel::Charla | Papel::Capturas | Papel::Imagenes => "nucleo",
    }
}

/// La clave de `Senales::slots_ocupados` de un papel: `llm` para el código, y el nombre del papel
/// para los del núcleo.
pub fn clave_slots(papel: Papel) -> &'static str {
    match rol_de(papel) {
        "llm" => "llm",
        _ => nombre(papel),
    }
}

/// Un papel está ocupado si su motor está vivo y su `/slots` dice que procesa (o no respondió).
fn ocupado(s: &Senales, papel: Papel) -> bool {
    s.motor_vivo.get(&papel).copied().unwrap_or(true)
        && s.slots_ocupados
            .get(clave_slots(papel))
            .copied()
            .unwrap_or(false)
}

fn algun_ocupado(s: &Senales, perfil: &Perfil) -> bool {
    perfil
        .papeles
        .iter()
        .any(|(papel, pp)| !pp.apagado && ocupado(s, *papel))
}

fn actualizar_presion(s: &Senales, mem: &mut Memoria) {
    let presion = s.psi_avg60 > PSI_LIMITE || s.mem_disponible_mb < MEM_MINIMA_MB;
    if !presion {
        mem.presion_desde = None;
        mem.presion_anotada = false;
    } else if mem.presion_desde.is_none() {
        mem.presion_desde = Some(s.ahora);
    }
}

fn senal_de(s: &Senales, papel: Papel, pp: &PapelPerfil) -> Option<Senal> {
    if s.oom_en_log.get(&papel).copied().unwrap_or(false) {
        return Some(Senal::Oom);
    }
    let vivo = s.motor_vivo.get(&papel).copied().unwrap_or(true);
    let en_gracia = en_gracia(s, papel);
    if !vivo {
        return (!en_gracia).then_some(Senal::Caido);
    }
    if en_gracia {
        return None;
    }
    let turnos = s.velocidad.get(&papel)?;
    let promedio = promedio_ultimos(turnos)?;
    let calibrado = pp.medicion.as_ref()?.escribe_tps;
    (promedio < FRACCION_VELOCIDAD * calibrado).then_some(Senal::Lenta)
}

fn en_gracia(s: &Senales, papel: Papel) -> bool {
    s.motor_desde
        .get(&papel)
        .is_some_and(|desde| s.ahora.saturating_sub(*desde) < GRACIA_S)
}

/// Hubo una acción sobre algún papel del mismo motor hace menos de `ENFRIAMIENTO_S`.
fn en_enfriamiento(s: &Senales, papel: Papel, mem: &Memoria) -> bool {
    mem.ultimo_intento.iter().any(|(otro, (t, _))| {
        rol_de(*otro) == rol_de(papel) && s.ahora.saturating_sub(*t) < ENFRIAMIENTO_S
    })
}

/// Sube la escalera para el papel, si corresponde. `None` si no toca (enfriamiento del motor,
/// máquina cargada, recalibración de la misma hora, fijo reiniciado hace menos de una hora).
fn intentar(
    s: &Senales,
    papel: Papel,
    pp: &PapelPerfil,
    perfil: &Perfil,
    mem: &mut Memoria,
) -> Option<Accion> {
    if en_enfriamiento(s, papel, mem) || cargada(s, pp) {
        return None;
    }
    let previo = mem.ultimo_intento.get(&papel).copied();
    let escalon = if pp.fijo {
        // Un papel elegido a mano no baja de escalón ni cambia de modelo: sólo se reinicia, y como
        // mucho una vez por hora (si vuelve a caer después, no queda mudo para siempre).
        if previo.is_some_and(|(t, _)| s.ahora.saturating_sub(t) < UNA_HORA_S) {
            return None;
        }
        0
    } else {
        let escalon = previo.map_or(0, |(_, lvl)| lvl + 1);
        if (1..=3).contains(&escalon)
            && let Some((t, lvl)) = previo
        {
            // Un escalón de recalibración ya se usó: la siguiente espera la hora.
            if lvl >= 1 && s.ahora.saturating_sub(t) < UNA_HORA_S {
                return None;
            }
        }
        escalon
    };
    let accion = accion_de(escalon, papel)?;
    mem.ultimo_intento.insert(papel, (s.ahora, escalon));
    if escalon == 0 {
        // Reiniciar es del motor: los demás papeles del mismo motor cuentan este reinicio como su
        // intento, así que no se reinicia el motor tres veces por el mismo OOM.
        for otro in Papel::PRIORIDAD {
            let del_mismo_motor = rol_de(otro) == rol_de(papel);
            let en_perfil = perfil.papeles.get(&otro).is_some_and(|q| !q.apagado);
            if del_mismo_motor && en_perfil && !mem.ultimo_intento.contains_key(&otro) {
                mem.ultimo_intento.insert(otro, (s.ahora, 0));
            }
        }
    }
    Some(accion)
}

/// Presión sostenida: primero baja de escalón (sin medir), después va al procesador. Sin
/// enfriamiento del motor no se repite: la memoria se mira cada 5 minutos como mucho.
fn intentar_presion(s: &Senales, papel: Papel, mem: &mut Memoria) -> Option<Accion> {
    if en_enfriamiento(s, papel, mem) {
        return None;
    }
    let (accion, escalon) = match mem.ultimo_intento.get(&papel).map(|(_, l)| *l) {
        Some(lvl) if lvl >= 3 => return None,
        Some(lvl) if lvl >= 2 => (Accion::AlProcesador(papel), 3),
        _ => (Accion::BajarEscalon(papel), 2),
    };
    mem.ultimo_intento.insert(papel, (s.ahora, escalon));
    Some(accion)
}

fn accion_de(escalon: u32, papel: Papel) -> Option<Accion> {
    match escalon {
        0 => Some(Accion::Reiniciar(papel)),
        1 => Some(Accion::Recalibrar(papel)),
        2 => Some(Accion::BajarEscalon(papel)),
        3 => Some(Accion::AlProcesador(papel)),
        4 => Some(Accion::Apagar(papel)),
        _ => None,
    }
}

/// Si el papel anduvo sano una hora desde su último intento, la escalera vuelve a empezar.
fn reset_si_sano(s: &Senales, papel: Papel, mem: &mut Memoria) {
    if let Some((t, _)) = mem.ultimo_intento.get(&papel).copied()
        && s.ahora.saturating_sub(t) >= UNA_HORA_S
    {
        mem.ultimo_intento.remove(&papel);
    }
}

/// Una recalibración reciente hizo peor los últimos 10 turnos que el perfil anterior. Cada perfil
/// se revierte una sola vez (`ultimo_revertido`).
fn volver_si_peor(s: &Senales, perfil: &Perfil, mem: &Memoria) -> bool {
    let Some(anterior) = perfil.anterior.as_deref() else {
        return false;
    };
    if mem.ultimo_revertido.as_deref() == Some(clave_perfil(perfil).as_str()) {
        return false;
    }
    Papel::PRIORIDAD.into_iter().any(|papel| {
        let Some((t, escalon)) = mem.ultimo_intento.get(&papel).copied() else {
            return false;
        };
        if escalon == 0 || s.ahora.saturating_sub(t) >= UNA_HORA_S {
            return false;
        }
        let antes = anterior
            .papeles
            .get(&papel)
            .and_then(|p| p.medicion.as_ref());
        let (Some(antes), Some(turnos)) = (antes, s.velocidad.get(&papel)) else {
            return false;
        };
        promedio_ultimos(turnos).is_some_and(|despues| despues < antes.escribe_tps)
    })
}

/// La clave de un perfil para recordar que ya se revirtió: sus papeles, serializados.
pub fn clave_perfil(perfil: &Perfil) -> String {
    serde_json::to_string(&perfil.papeles).unwrap_or_default()
}

fn menor_prioridad_corriendo(s: &Senales, perfil: &Perfil) -> Option<Papel> {
    Papel::PRIORIDAD.into_iter().rev().find(|papel| {
        perfil
            .papeles
            .get(papel)
            .is_some_and(|pp| !pp.apagado && !pp.fijo)
            && s.motor_vivo.get(papel).copied().unwrap_or(false)
    })
}

/// Presión sostenida y todo lo que corre está fijado a mano: no hay papel que bajar. Se anota una
/// sola vez por episodio de presión.
pub fn todo_fijado_bajo_presion(s: &Senales, perfil: &Perfil, mem: &Memoria) -> bool {
    let Some(desde) = mem.presion_desde else {
        return false;
    };
    if s.ahora.saturating_sub(desde) < CINCO_MIN_S || mem.presion_anotada {
        return false;
    }
    let corriendo: Vec<&PapelPerfil> = Papel::PRIORIDAD
        .iter()
        .filter(|p| s.motor_vivo.get(p).copied().unwrap_or(false))
        .filter_map(|p| perfil.papeles.get(p))
        .filter(|pp| !pp.apagado)
        .collect();
    !corriendo.is_empty() && corriendo.iter().all(|pp| pp.fijo)
}

/// Promedio de los últimos `TURNOS_VENTANA` turnos. `None` si todavía no hay tantos.
pub fn promedio_ultimos(turnos: &[f64]) -> Option<f64> {
    if turnos.len() < TURNOS_VENTANA {
        return None;
    }
    let ultimos = &turnos[turnos.len() - TURNOS_VENTANA..];
    Some(ultimos.iter().sum::<f64>() / TURNOS_VENTANA as f64)
}

/// Lee `traje-vigia.json`. Si no existe o está roto, arranca de cero (no es un error).
pub fn cargar_memoria(ruta: &Path) -> Memoria {
    match fs::read(ruta) {
        Ok(bytes) => serde_json::from_slice(&bytes).unwrap_or_default(),
        Err(_) => Memoria::default(),
    }
}

/// Escribe la memoria de forma atómica: temporal junto al archivo, `rename`.
pub fn guardar_memoria(ruta: &Path, mem: &Memoria) -> Result<(), TrajeError> {
    let io = |e: std::io::Error| TrajeError::Io {
        ruta: ruta.display().to_string(),
        fuente: e,
    };
    if let Some(dir) = ruta.parent() {
        fs::create_dir_all(dir).map_err(io)?;
    }
    let texto = serde_json::to_string_pretty(mem)?;
    let temporal = PathBuf::from(format!("{}.{}.tmp", ruta.display(), std::process::id()));
    let escrito = fs::File::create(&temporal).and_then(|mut f| {
        f.write_all(texto.as_bytes())?;
        f.sync_all()
    });
    let resultado = escrito.and_then(|()| fs::rename(&temporal, ruta));
    if resultado.is_err() {
        let _ = fs::remove_file(&temporal);
    }
    resultado.map_err(io)
}

pub fn nombre_accion(accion: &Accion) -> &'static str {
    match accion {
        Accion::Nada => "nada",
        Accion::Reiniciar(_) => "reiniciar",
        Accion::Recalibrar(_) => "recalibrar",
        Accion::BajarEscalon(_) => "bajar_escalon",
        Accion::AlProcesador(_) => "al_procesador",
        Accion::Apagar(_) => "apagar",
        Accion::VolverAlAnterior => "volver_al_anterior",
    }
}

/// El papel al que apunta la acción, si apunta a uno.
pub fn papel_de(accion: &Accion) -> Option<Papel> {
    match accion {
        Accion::Reiniciar(p)
        | Accion::Recalibrar(p)
        | Accion::BajarEscalon(p)
        | Accion::AlProcesador(p)
        | Accion::Apagar(p) => Some(*p),
        Accion::Nada | Accion::VolverAlAnterior => None,
    }
}
