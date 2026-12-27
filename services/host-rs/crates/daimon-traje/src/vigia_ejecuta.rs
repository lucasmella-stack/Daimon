//! Ejecución de lo que decide el vigía: parar el motor, calibrar sólo ese papel (con su filtro de
//! rangos), guardar el perfil, reiniciar. Las operaciones van detrás de `Operaciones` para probar
//! el orden sin tocar un motor. Nunca se baja un modelo.

use std::collections::BTreeSet;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::thread;
use std::time::{Duration, Instant};

use serde_json::{Value, json};

use crate::TrajeError;
use crate::busqueda::{Escalon, MARGEN_RAM_MB, MARGEN_VRAM_MB};
use crate::equipo::{self, Libre};
use crate::medidor::{MedidorReal, PUERTO_MEDICION};
use crate::orquesta::{self, Equipo, Escalera, Filtro, Opciones, nombre};
use crate::perfil::{Medicion, Papel, PapelPerfil, Perfil, Perillas};
use crate::vigia::{
    Accion, Memoria, Senal, Senales, clave_perfil, decidir_explicado, nombre_accion, papel_de,
    promedio_ultimos, rol_de, todo_fijado_bajo_presion,
};

/// Plazo de cada orden a `scripts/daimon` (parar, reiniciar): cargar un modelo tarda. Cubre los 300 s
/// que `wait_secs` le da al código más los 30 s de `stop-one`, con margen.
pub const PLAZO_MOTOR: Duration = Duration::from_secs(360);
/// Plazo de `escribir-perfil`.
pub const PLAZO_ESCRIBIR: Duration = Duration::from_secs(120);
const CONTEXTO_PRUDENTE: u32 = 16384;
const UBATCH: u32 = 512;

/// Qué medir al calibrar un papel: el rango permitido y si se mide sin VRAM (procesador).
#[derive(Debug, Clone, PartialEq)]
pub struct Plan {
    pub papel: Papel,
    pub rank_minimo: Option<u32>,
    pub rank_maximo: Option<u32>,
    pub sin_vram: bool,
}

/// Lo que el vigía hace con el equipo. Real: `OperacionesReal`. Tests: un falso que anota.
pub trait Operaciones {
    /// Toma el candado de calibración antes de parar un motor o tocar el perfil. Por defecto no hay.
    fn tomar_candado(&mut self) -> Result<(), String> {
        Ok(())
    }
    /// Suelta el candado tomado por `tomar_candado`.
    fn soltar_candado(&mut self) {}
    /// Para el motor de ese rol (`llm` o `nucleo`) antes de medir o de tocar el perfil.
    fn parar(&mut self, rol: &str) -> Result<(), String>;
    /// Calibra sólo el papel del plan y devuelve el perfil resultante.
    fn calibrar(&mut self, plan: &Plan) -> Result<Perfil, String>;
    fn escalera(&mut self) -> Result<Escalera, String>;
    /// Guarda el perfil y corre `escribir-perfil`.
    fn guardar_perfil(&mut self, perfil: &Perfil) -> Result<(), String>;
    fn reiniciar(&mut self, rol: &str) -> Result<(), String>;
}

/// Lo que una acción deja: la medición nueva (si se midió) y el perfil nuevo (si cambió).
#[derive(Debug, Default)]
pub struct Efecto {
    pub despues: Option<Medicion>,
    pub perfil: Option<Perfil>,
    pub avisos: Vec<String>,
}

/// Ejecuta una acción con el orden del plan: parar → (medir o cambiar el perfil) → guardar →
/// reiniciar. `por_presion` baja de escalón sin medir. Si algo falla después de parar, se restaura
/// el perfil anterior y se intenta levantar el motor igual.
pub fn ejecutar_accion(
    ops: &mut dyn Operaciones,
    accion: &Accion,
    perfil: &Perfil,
    por_presion: bool,
) -> Result<Efecto, String> {
    match *accion {
        Accion::Nada => Ok(Efecto::default()),
        Accion::Reiniciar(p) => {
            let mut avisos = Vec::new();
            reiniciar_con_reintento(ops, rol_de(p), &mut avisos)?;
            Ok(Efecto {
                avisos,
                ..Efecto::default()
            })
        }
        Accion::Recalibrar(p) => {
            let plan = plan(p, None, None, false);
            parado(ops, perfil, &[rol_de(p)], |ops: &mut dyn Operaciones| {
                recalibrar(ops, p, &plan)
            })
        }
        Accion::BajarEscalon(p) if por_presion => {
            parado(ops, perfil, &[rol_de(p)], |ops: &mut dyn Operaciones| {
                sin_medir_y_aplicar(ops, perfil, p, true)
            })
        }
        Accion::AlProcesador(p) if por_presion => {
            parado(ops, perfil, &[rol_de(p)], |ops: &mut dyn Operaciones| {
                sin_medir_y_aplicar(ops, perfil, p, false)
            })
        }
        Accion::BajarEscalon(p) => {
            let plan = plan(p, Some(rank_de(perfil, p)? + 1), None, false);
            parado(ops, perfil, &[rol_de(p)], |ops: &mut dyn Operaciones| {
                recalibrar(ops, p, &plan)
            })
        }
        Accion::AlProcesador(p) => {
            let rank = rank_de(perfil, p)?;
            let plan = plan(p, Some(rank), Some(rank), true);
            parado(ops, perfil, &[rol_de(p)], |ops: &mut dyn Operaciones| {
                recalibrar(ops, p, &plan)
            })
        }
        Accion::Apagar(p) => parado(ops, perfil, &[rol_de(p)], |ops: &mut dyn Operaciones| {
            apagar(ops, perfil, p)
        }),
        Accion::VolverAlAnterior => volver(ops, perfil),
    }
}

fn plan(papel: Papel, rank_minimo: Option<u32>, rank_maximo: Option<u32>, sin_vram: bool) -> Plan {
    Plan {
        papel,
        rank_minimo,
        rank_maximo,
        sin_vram,
    }
}

fn rank_de(perfil: &Perfil, papel: Papel) -> Result<u32, String> {
    perfil
        .papeles
        .get(&papel)
        .map(|pp| pp.rank)
        .ok_or_else(|| format!("no hay perfil para {}", nombre(papel)))
}

/// Corre el cuerpo de una acción con los motores de `roles` parados. Si el cuerpo sale bien, los
/// motores se reinician. Si el reinicio falla dos veces, o algo falla antes (parar, medir, guardar),
/// se restaura el perfil `previo`, se reescriben las variables y se intenta levantar de nuevo los
/// motores que se pararon: nunca se sale con un motor parado sin haber probado.
fn parado(
    ops: &mut dyn Operaciones,
    previo: &Perfil,
    roles: &[&str],
    cuerpo: impl FnOnce(&mut dyn Operaciones) -> Result<Efecto, String>,
) -> Result<Efecto, String> {
    // Con otra calibración en curso no se para nada: el candado se toma antes del primer `parar`.
    ops.tomar_candado()?;
    let resultado = parado_con_candado(ops, previo, roles, cuerpo);
    ops.soltar_candado();
    resultado
}

fn parado_con_candado(
    ops: &mut dyn Operaciones,
    previo: &Perfil,
    roles: &[&str],
    cuerpo: impl FnOnce(&mut dyn Operaciones) -> Result<Efecto, String>,
) -> Result<Efecto, String> {
    // Los motores tocados: los que se pararon, y el que falló al parar (puede haber quedado abajo).
    // Los que no se llegaron a tocar no se reinician.
    let mut tocados: Vec<&str> = Vec::new();
    let mut error_parar = None;
    for rol in roles.iter().copied() {
        tocados.push(rol);
        if let Err(e) = ops.parar(rol) {
            error_parar = Some(e);
            break;
        }
    }
    let resultado = match error_parar {
        Some(e) => Err(e),
        None => cuerpo(ops),
    };
    match resultado {
        Ok(mut efecto) => {
            let mut fallos = Vec::new();
            for rol in roles.iter().copied() {
                if let Err(e) = reiniciar_con_reintento(ops, rol, &mut efecto.avisos) {
                    fallos.push(e);
                }
            }
            if fallos.is_empty() {
                return Ok(efecto);
            }
            // El perfil nuevo ya está en disco y el motor no levanta: se vuelve al previo.
            let mut notas = fallos;
            restaurar(ops, previo, roles, &mut notas);
            Err(notas.join("; "))
        }
        Err(e) => {
            let mut notas = vec![e];
            restaurar(ops, previo, &tocados, &mut notas);
            Err(notas.join("; "))
        }
    }
}

/// Guarda el perfil previo (con sus variables) y reinicia los motores de `roles`. Las notas quedan
/// en `notas`; los avisos de reintento también.
fn restaurar(ops: &mut dyn Operaciones, previo: &Perfil, roles: &[&str], notas: &mut Vec<String>) {
    match ops.guardar_perfil(previo) {
        Ok(()) => notas.push("perfil anterior restaurado".to_string()),
        Err(g) => notas.push(format!("no pude restaurar el perfil anterior: {g}")),
    }
    let mut avisos = Vec::new();
    for rol in roles.iter().copied() {
        if let Err(g) = reiniciar_con_reintento(ops, rol, &mut avisos) {
            notas.push(g);
        }
    }
    notas.extend(avisos);
}

/// Reinicia un motor. Si falla la primera vez, se anota el aviso y se reintenta una vez.
fn reiniciar_con_reintento(
    ops: &mut dyn Operaciones,
    rol: &str,
    avisos: &mut Vec<String>,
) -> Result<(), String> {
    match ops.reiniciar(rol) {
        Ok(()) => Ok(()),
        Err(primero) => {
            avisos.push(format!("reiniciar {rol} falló y se reintenta: {primero}"));
            ops.reiniciar(rol)
                .map_err(|segundo| format!("reiniciar {rol} falló dos veces: {segundo}"))
        }
    }
}

fn recalibrar(ops: &mut dyn Operaciones, papel: Papel, plan: &Plan) -> Result<Efecto, String> {
    let nuevo = ops.calibrar(plan)?;
    let despues = nuevo.papeles.get(&papel).and_then(|pp| pp.medicion.clone());
    Ok(Efecto {
        despues,
        perfil: Some(nuevo),
        avisos: Vec::new(),
    })
}

fn apagar(ops: &mut dyn Operaciones, perfil: &Perfil, papel: Papel) -> Result<Efecto, String> {
    let mut nuevo = perfil.clone();
    nuevo
        .papeles
        .get_mut(&papel)
        .ok_or_else(|| format!("no hay perfil para {}", nombre(papel)))?
        .apagado = true;
    ops.guardar_perfil(&nuevo)?;
    Ok(Efecto {
        despues: None,
        perfil: Some(nuevo),
        avisos: Vec::new(),
    })
}

/// Baja de escalón sin medir: se elige un modelo ya instalado (si baja) o se queda el mismo, en
/// procesador y con perillas prudentes. La próxima calibración en frío lo mide.
fn sin_medir_y_aplicar(
    ops: &mut dyn Operaciones,
    perfil: &Perfil,
    papel: Papel,
    bajar: bool,
) -> Result<Efecto, String> {
    let actual = perfil
        .papeles
        .get(&papel)
        .ok_or_else(|| format!("no hay perfil para {}", nombre(papel)))?;
    let escalera = ops.escalera()?;
    let nuevo_pp = sin_medir(
        actual,
        escalera.get(&papel).map(Vec::as_slice).unwrap_or(&[]),
        bajar,
    );
    let mut nuevo = perfil.clone();
    nuevo.papeles.insert(papel, nuevo_pp);
    ops.guardar_perfil(&nuevo)?;
    Ok(Efecto {
        despues: None,
        perfil: Some(nuevo),
        avisos: Vec::new(),
    })
}

/// El papel sin medir: con `bajar`, el siguiente escalón instalado (rank mayor, el más chico);
/// si no hay, el mismo modelo. Siempre en procesador (`capas_placa` 0) y sin medición. Un papel
/// fijado a mano no cambia de modelo ni deja de estar fijo.
pub fn sin_medir(actual: &PapelPerfil, escalones: &[Escalon], bajar: bool) -> PapelPerfil {
    if actual.fijo {
        return actual.clone();
    }
    let elegido = if bajar {
        escalones
            .iter()
            .filter(|e| e.instalado && e.rank > actual.rank)
            .min_by_key(|e| e.rank)
    } else {
        None
    };
    let (model_id, rank) = match elegido {
        Some(e) => (e.model_id.clone(), e.rank),
        None => (actual.model_id.clone(), actual.rank),
    };
    PapelPerfil {
        model_id,
        rank,
        perillas: Perillas {
            capas_placa: 0,
            n_cpu_moe: None,
            ctx: CONTEXTO_PRUDENTE,
            ubatch: UBATCH,
            hilos: actual.perillas.hilos,
        },
        medicion: None,
        lento: false,
        apagado: false,
        fijo: actual.fijo,
        fecha: actual.fecha.clone(),
    }
}

/// Vuelve al perfil anterior: para los motores de los papeles que cambiaron, se para, se guarda el
/// anterior, y se reinician.
fn volver(ops: &mut dyn Operaciones, perfil: &Perfil) -> Result<Efecto, String> {
    let anterior = perfil
        .anterior
        .as_deref()
        .ok_or("no hay perfil anterior al que volver")?;
    let mut nuevo = anterior.clone();
    nuevo.anterior = None;
    let roles: BTreeSet<&'static str> = perfil
        .papeles
        .iter()
        .filter(|(p, pp)| anterior.papeles.get(p) != Some(*pp))
        .map(|(p, _)| rol_de(*p))
        .collect();
    let roles: Vec<&str> = roles.into_iter().collect();
    parado(ops, perfil, &roles, |ops: &mut dyn Operaciones| {
        ops.guardar_perfil(&nuevo)?;
        Ok(Efecto {
            despues: None,
            perfil: Some(nuevo.clone()),
            avisos: Vec::new(),
        })
    })
}

/// Una propuesta de bajar a un modelo mejor que no está instalado (sólo se propone, no se baja).
#[derive(Debug, Clone, PartialEq)]
pub struct Propuesta {
    pub papel: Papel,
    pub model_id: String,
    pub gb: f64,
}

/// Las propuestas nuevas: para cada papel cuyo mejor escalón (rank menor) está por encima del
/// actual y no está instalado. Cada papel se propone una sola vez (`ya`).
pub fn nuevas_propuestas(
    escalera: &Escalera,
    perfil: &Perfil,
    ya: &mut BTreeSet<Papel>,
) -> Vec<Propuesta> {
    let mut salida = Vec::new();
    if crate::nube::recomendacion(perfil).is_some() {
        // Lo local no alcanza en esta máquina: se recomienda la nube y no se propone nada local.
        return salida;
    }
    for (papel, pp) in &perfil.papeles {
        if pp.apagado || ya.contains(papel) {
            continue;
        }
        let Some(mejor) = escalera
            .get(papel)
            .and_then(|escalones| escalones.iter().min_by_key(|e| e.rank))
        else {
            continue;
        };
        if mejor.rank < pp.rank && !mejor.instalado && entra(mejor, *papel, perfil) {
            ya.insert(*papel);
            salida.push(Propuesta {
                papel: *papel,
                model_id: mejor.model_id.clone(),
                gb: (mejor.ram_mb as f64 / 1024.0 * 10.0).round() / 10.0,
            });
        }
    }
    salida
}

/// ¿Entra `escalon` en la máquina, al lado de los otros papeles? Mismos márgenes que la calibración
/// (`busqueda::MARGEN_*`). La placa sólo cuenta para un denso con placa: un MoE o una máquina sin
/// placa corren en el procesador. Sin esto se proponía Gemma E4B (4 GB de placa) en la 1650 (15/12).
fn entra(escalon: &Escalon, papel: Papel, perfil: &Perfil) -> bool {
    let (mut vram_otros, mut ram_otros) = (0u64, 0u64);
    for (otro, pp) in &perfil.papeles {
        if *otro == papel || pp.apagado {
            continue;
        }
        if let Some(m) = &pp.medicion {
            vram_otros += m.vram_mb;
            ram_otros += m.ram_mb;
        }
    }
    let huella = &perfil.huella;
    let ram_libre = huella
        .ram_mb
        .saturating_sub(MARGEN_RAM_MB)
        .saturating_sub(ram_otros);
    let vram_libre = huella
        .vram_mb
        .saturating_sub(MARGEN_VRAM_MB)
        .saturating_sub(vram_otros);
    let pide_placa = !escalon.moe && huella.vram_mb > 0;
    escalon.ram_mb <= ram_libre && (!pide_placa || escalon.vram_mb <= vram_libre)
}

/// Lo que el vigía ve del síntoma, para el registro.
pub fn detalle_senal(
    accion: &Accion,
    senal: Option<Senal>,
    s: &Senales,
    perfil: &Perfil,
) -> String {
    let papel = papel_de(accion);
    match senal {
        Some(Senal::Oom) => {
            let log = if papel.map(rol_de) == Some("llm") {
                "llm.log"
            } else {
                "nucleo.log"
            };
            format!("oom en {log}")
        }
        Some(Senal::Caido) => "motor caído".to_string(),
        Some(Senal::Lenta) => {
            let promedio = papel
                .and_then(|p| s.velocidad.get(&p))
                .and_then(|t| promedio_ultimos(t));
            let calibrado = papel
                .and_then(|p| perfil.papeles.get(&p))
                .and_then(|pp| pp.medicion.as_ref())
                .map(|m| m.escribe_tps);
            format!(
                "tps promedio {} contra {} calibrado",
                fmt_opcional(promedio),
                fmt_opcional(calibrado)
            )
        }
        Some(Senal::Presion) => format!(
            "memoria disponible {} MB, psi {:.1}",
            s.mem_disponible_mb, s.psi_avg60
        ),
        None => "los últimos 10 turnos salieron peores que el perfil anterior".to_string(),
    }
}

fn fmt_opcional(v: Option<f64>) -> String {
    v.map_or("sin dato".to_string(), |v| format!("{v:.1}"))
}

/// Una vuelta del vigía: decide con las señales, ejecuta, y anota en `traje.log`. Devuelve el
/// perfil nuevo si la acción lo cambió. `Err` si la ejecución falló (ya quedó anotado).
pub fn paso(
    config: &Path,
    ahora: u64,
    s: &Senales,
    perfil: &Perfil,
    mem: &mut Memoria,
    ops: &mut dyn Operaciones,
) -> Result<Option<Perfil>, String> {
    let (accion, senal) = decidir_explicado(s, perfil, mem);
    if accion == Accion::Nada {
        if todo_fijado_bajo_presion(s, perfil, mem) {
            mem.presion_anotada = true;
            let detalle = "presión sostenida: todo lo que corre está fijado a mano";
            anotar(config, ahora, detalle, &accion, None, None, None, None)
                .map_err(|e| e.to_string())?;
        }
        return Ok(None);
    }
    if accion == Accion::VolverAlAnterior {
        mem.ultimo_revertido = Some(clave_perfil(perfil));
    }
    let detalle = detalle_senal(&accion, senal, s, perfil);
    let por_presion = senal == Some(Senal::Presion);
    ejecutar_y_anotar(config, ahora, &detalle, &accion, perfil, ops, por_presion)
}

/// Lo que pide el agente de Daimon (`daimon-traje actuar`): sólo reiniciar o recalibrar un papel,
/// por el mismo camino que el vigía y anotado con la señal «a pedido». Bajar de escalón, apagar o
/// volver atrás los decide el vigía con sus señales, no se piden de afuera.
pub fn a_pedido(
    config: &Path,
    ahora: u64,
    accion: &Accion,
    perfil: &Perfil,
    ops: &mut dyn Operaciones,
) -> Result<Option<Perfil>, String> {
    if !matches!(accion, Accion::Reiniciar(_) | Accion::Recalibrar(_)) {
        return Err(format!(
            "«{}» no se pide de afuera: sólo reiniciar o recalibrar",
            nombre_accion(accion)
        ));
    }
    ejecutar_y_anotar(config, ahora, "a pedido", accion, perfil, ops, false)
}

/// Ejecuta la acción y deja su línea en `traje.log`, haya salido bien o no.
fn ejecutar_y_anotar(
    config: &Path,
    ahora: u64,
    detalle: &str,
    accion: &Accion,
    perfil: &Perfil,
    ops: &mut dyn Operaciones,
    por_presion: bool,
) -> Result<Option<Perfil>, String> {
    let accion = *accion;
    let antes = papel_de(&accion)
        .and_then(|p| perfil.papeles.get(&p))
        .and_then(|pp| pp.medicion.clone());
    let resultado = ejecutar_accion(ops, &accion, perfil, por_presion);
    // Una acción que salió bien puede traer avisos de reintento; sólo una que falló trae `error`.
    let (despues, error, avisos) = match &resultado {
        Ok(ef) => (
            ef.despues.clone(),
            None,
            (!ef.avisos.is_empty()).then(|| ef.avisos.join("; ")),
        ),
        Err(e) => (None, Some(e.clone()), None),
    };
    anotar(
        config,
        ahora,
        detalle,
        &accion,
        antes.as_ref(),
        despues.as_ref(),
        error.as_deref(),
        avisos.as_deref(),
    )
    .map_err(|e| e.to_string())?;
    match resultado {
        Ok(efecto) => Ok(efecto.perfil),
        Err(e) => Err(format!("{}: {e}", nombre_accion(&accion))),
    }
}

/// Una línea de `traje.log` por acción: `{"t","papel","senal","accion","antes","despues","error","avisos"}`.
#[allow(clippy::too_many_arguments)] // Una por columna de la línea del log: agruparlas sólo movería el problema.
pub fn anotar(
    config: &Path,
    t: u64,
    senal: &str,
    accion: &Accion,
    antes: Option<&Medicion>,
    despues: Option<&Medicion>,
    error: Option<&str>,
    avisos: Option<&str>,
) -> Result<(), TrajeError> {
    let linea = json!({
        "t": t,
        "papel": papel_de(accion).map(nombre),
        "senal": senal,
        "accion": nombre_accion(accion),
        "antes": antes,
        "despues": despues,
        "error": error,
        "avisos": avisos,
    });
    escribir_linea(config, &linea)
}

/// Una línea de propuesta en `traje.log`: `{"propuesta":"bajar","papel","model_id","gb"}`.
pub fn anotar_propuesta(config: &Path, t: u64, p: &Propuesta) -> Result<(), TrajeError> {
    let linea = json!({
        "t": t,
        "propuesta": "bajar",
        "papel": nombre(p.papel),
        "model_id": p.model_id,
        "gb": p.gb,
    });
    escribir_linea(config, &linea)
}

fn escribir_linea(config: &Path, linea: &Value) -> Result<(), TrajeError> {
    let ruta = config.join("traje.log");
    let io = |e: std::io::Error| TrajeError::Io {
        ruta: ruta.display().to_string(),
        fuente: e,
    };
    std::fs::create_dir_all(config).map_err(io)?;
    let mut archivo = std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(&ruta)
        .map_err(io)?;
    writeln!(archivo, "{linea}").map_err(io)
}

/// Las opciones de calibrar un solo papel. El vigía nunca baja modelos.
pub fn opciones_de_calibrar(base: &Opciones, plan: &Plan) -> Opciones {
    let mut o = base.clone();
    o.papeles = vec![plan.papel];
    o.puede_bajar = false;
    o
}

/// Corre una orden externa con plazo, por proceso: si vence, se mata por su handle.
fn correr_codigo(
    programa: &str,
    args: &[&str],
    cwd: Option<&Path>,
    plazo: Duration,
) -> Result<(), String> {
    let mut orden = Command::new(programa);
    orden
        .args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::inherit());
    if let Some(dir) = cwd {
        orden.current_dir(dir);
    }
    let mut hijo = orden
        .spawn()
        .map_err(|e| format!("no pude correr {programa}: {e}"))?;
    let inicio = Instant::now();
    loop {
        match hijo.try_wait() {
            Ok(Some(estado)) if estado.success() => return Ok(()),
            Ok(Some(estado)) => return Err(format!("{programa} salió con {estado}")),
            Ok(None) if inicio.elapsed() < plazo => thread::sleep(Duration::from_millis(100)),
            _ => {
                let _ = hijo.kill();
                let _ = hijo.wait();
                return Err(format!("{programa} no terminó a tiempo"));
            }
        }
    }
}

/// Operaciones de verdad: `scripts/daimon`, la calibración con `MedidorReal` y `escribir-perfil`.
pub struct OperacionesReal {
    pub opts: Opciones,
    /// El candado de la carpeta mientras el vigía para, calibra o guarda.
    candado: Option<std::fs::File>,
}

impl OperacionesReal {
    pub fn nuevo(opts: Opciones) -> OperacionesReal {
        OperacionesReal {
            opts,
            candado: None,
        }
    }

    fn script(&self) -> PathBuf {
        self.opts.repo.join("scripts/daimon")
    }
}

impl Operaciones for OperacionesReal {
    fn tomar_candado(&mut self) -> Result<(), String> {
        self.candado = Some(orquesta::tomar_candado(&self.opts.config).map_err(|e| e.to_string())?);
        Ok(())
    }

    fn soltar_candado(&mut self) {
        self.candado = None;
    }

    fn parar(&mut self, rol: &str) -> Result<(), String> {
        let script = self.script().to_string_lossy().into_owned();
        correr_codigo(&script, &["stop-one", rol], None, PLAZO_MOTOR)
    }

    fn calibrar(&mut self, plan: &Plan) -> Result<Perfil, String> {
        // Con la placa guardada y nvidia-smi caído, la medición sería del procesador: no se recalibra.
        let previo = Perfil::cargar(&self.opts.ruta_perfil()).map_err(|e| e.to_string())?;
        let placa_guardada = previo.as_ref().and_then(|p| p.huella.placa.as_deref());
        equipo::exigir_placa(placa_guardada, equipo::gpu_responde())?;
        let opts = opciones_de_calibrar(&self.opts, plan);
        let mut medidor = MedidorReal {
            motor: opts.motor.clone(),
            carpeta_modelos: opts.carpeta_modelos.clone(),
            puerto: PUERTO_MEDICION,
        };
        let libre = equipo::libre();
        let libre = if plan.sin_vram {
            Libre {
                vram_mb: 0,
                ram_mb: libre.ram_mb,
            }
        } else {
            libre
        };
        let equipo = Equipo {
            huella: equipo::huella(&opts.motor),
            libre,
        };
        let inicio = Instant::now();
        let reloj = move || inicio.elapsed();
        let bajar = |_: &str| false;
        let filtro = Filtro {
            minimo: plan.rank_minimo,
            maximo: plan.rank_maximo,
        };
        orquesta::calibrar_con_candado_tomado(&opts, &equipo, &mut medidor, &reloj, &bajar, &filtro)
            .map_err(|e| e.to_string())
    }

    fn escalera(&mut self) -> Result<Escalera, String> {
        orquesta::leer_escalera(&self.opts).map_err(|e| e.to_string())
    }

    fn guardar_perfil(&mut self, perfil: &Perfil) -> Result<(), String> {
        let ruta = self.opts.ruta_perfil();
        perfil.guardar(&ruta).map_err(|e| e.to_string())?;
        let ruta_txt = ruta.display().to_string();
        let config_txt = self.opts.config.display().to_string();
        let python = self.opts.python.clone();
        let host = self.opts.repo.join("services/host");
        correr_codigo(
            &python,
            &[
                "-m",
                "daimon_host.daimon_o",
                "escribir-perfil",
                &ruta_txt,
                "--config",
                &config_txt,
            ],
            Some(&host),
            PLAZO_ESCRIBIR,
        )
    }

    fn reiniciar(&mut self, rol: &str) -> Result<(), String> {
        let script = self.script().to_string_lossy().into_owned();
        correr_codigo(&script, &["restart-one", rol], None, PLAZO_MOTOR)
    }
}
