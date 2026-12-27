//! Orquesta del traje: `calibrar` (la escalera papel por papel, con guardado después de cada uno y
//! tope de 15 min), `estado` (qué hay y qué cambiaría) y `adoptar` (toma los archivos sin marca).
//! Python hace lo suyo (la escalera, bajar, escribir las variables); acá se decide el orden.

use std::cell::Cell;
use std::collections::{BTreeMap, HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use serde_json::Value;

use crate::TrajeError;
use crate::busqueda::{Escalon, FallaCarga, Medidor, Presupuesto, calibrar_papel};
use crate::equipo::Libre;
use crate::perfil::{Huella, Medicion, Papel, PapelPerfil, Perfil, Perillas, VERSION};

/// Tope de la calibración entera. Pasado, lo que falta recibe un perfil prudente.
pub const TOPE_CALIBRACION: Duration = Duration::from_secs(15 * 60);
/// Primera línea de los archivos que escribe el traje.
pub const MARCA: &str = "# Escrito por el traje";
/// Los archivos de variables de los dos motores.
pub const ARCHIVOS: [&str; 2] = ["nucleo.env", "local-model.codigo.env"];
pub const NOMBRE_PERFIL: &str = "perfil-maquina.json";
const CONTEXTO_PRUDENTE: u32 = 16384;
const UBATCH: u32 = 512;

/// Lo que necesita la orquesta: dónde está todo, qué papeles y si puede bajar modelos.
#[derive(Debug, Clone)]
pub struct Opciones {
    /// Directorio de configuración (donde van el perfil y los archivos de variables).
    pub config: PathBuf,
    /// Raíz del repo: los comandos de Python corren desde `services/host`.
    pub repo: PathBuf,
    pub python: String,
    /// `llama-server` con el que se mide.
    pub motor: PathBuf,
    pub carpeta_modelos: PathBuf,
    /// Vacío: todos los papeles.
    pub papeles: Vec<Papel>,
    pub puede_bajar: bool,
    pub tope: Duration,
}

impl Opciones {
    /// Opciones del entorno: `DAIMON_TRAJE_PYTHON` (por defecto `python3`), y modelos y motor como
    /// los pone `scripts/daimon-o` (`DAIMON_MODELS_ROOT`, `DAIMON_O_MOTOR_DIR`).
    pub fn desde_entorno(config: PathBuf, repo: PathBuf) -> Opciones {
        let home = std::env::var_os("HOME")
            .map(PathBuf::from)
            .unwrap_or_default();
        let modelos = std::env::var_os("DAIMON_MODELS_ROOT")
            .map(PathBuf::from)
            .unwrap_or_else(|| home.join("models/daimon"));
        let motor_dir = std::env::var_os("DAIMON_O_MOTOR_DIR")
            .map(PathBuf::from)
            .unwrap_or_else(|| modelos.join("motor"));
        Opciones {
            config,
            repo,
            python: std::env::var("DAIMON_TRAJE_PYTHON").unwrap_or_else(|_| "python3".into()),
            motor: motor_dir.join("bin/llama-server"),
            carpeta_modelos: modelos,
            papeles: Vec::new(),
            puede_bajar: false,
            tope: TOPE_CALIBRACION,
        }
    }

    pub fn ruta_perfil(&self) -> PathBuf {
        self.config.join(NOMBRE_PERFIL)
    }
}

/// Lo que se midió una vez al empezar: la huella del equipo y lo libre.
#[derive(Debug, Clone)]
pub struct Equipo {
    pub huella: Huella,
    pub libre: Libre,
}

pub type Escalera = BTreeMap<Papel, Vec<Escalon>>;

/// Lo que dice `estado`: el perfil, si cambió el equipo, qué puede subir y qué no tiene marca.
#[derive(Debug, Clone)]
pub struct Estado {
    pub calibrado: bool,
    /// Sólo si hay perfil: el equipo ya no es el que se calibró.
    pub huella_cambio: bool,
    pub puede_subir: Vec<Papel>,
    pub sin_marca: Vec<String>,
    pub perfil: Option<Perfil>,
    /// Las variables que escribiría el traje en los archivos sin marca (sólo con perfil).
    pub cambiaria: Option<Value>,
    /// Por qué no se pudo simular (un archivo que falta, por ejemplo). `None` si todo salió bien.
    pub aviso: Option<String>,
    /// La persona usa sólo la nube (`MARCA_SOLO_NUBE`): no se calibra al arrancar ni se propone nada.
    pub solo_nube: bool,
}

/// El archivo que marca, en la carpeta del traje, que la persona usa sólo la nube. Lo escribe
/// Cerebro (`POST /v1/traje/solo-nube`) y lo miran `scripts/daimon` y el vigía. No es el modo de la
/// charla (`cloud_always`): se puede charlar con la nube y programar con un motor local.
pub const MARCA_SOLO_NUBE: &str = "solo-nube";

/// ¿La persona eligió usar sólo la nube?
pub fn solo_nube(config: &Path) -> bool {
    config.join(MARCA_SOLO_NUBE).exists()
}

/// Dónde Cerebro guarda quién es el mecánico (`traje_cuidador.py`): `{"modelo": "ninguno"|"local"|"nube"}`.
pub const ARCHIVO_MECANICO: &str = "cuidador.json";

/// ¿La persona eligió «Mecánico: Nadie»? Entonces el vigía no repara nada por su cuenta (16/12).
/// Sin elección guardada, o con el archivo roto, las reparaciones siguen prendidas.
pub fn mecanico_apagado(config: &Path) -> bool {
    fs::read_to_string(config.join(ARCHIVO_MECANICO))
        .ok()
        .and_then(|texto| serde_json::from_str::<Value>(&texto).ok())
        .is_some_and(|dato| dato.get("modelo").and_then(Value::as_str) == Some("ninguno"))
}

/// Nombre del candado de calibración, dentro de la carpeta de configuración.
pub const CANDADO: &str = ".traje.lock";

/// Toma el candado exclusivo de la calibración (un `flock` no bloqueante): `Err` si otra calibración
/// lo tiene. Se suelta al cerrar el archivo que se devuelve.
pub fn tomar_candado(config: &Path) -> Result<fs::File, TrajeError> {
    tomar(config, CANDADO, "otra calibración en curso")
}

/// Candado del vigía (`<config>/.traje-vigia.lock`): uno solo por carpeta. Dos `daimon up` a la vez
/// (la app de escritorio corre el suyo al abrirse) dejaban dos vigías (15/12).
pub fn tomar_candado_vigia(config: &Path) -> Result<fs::File, TrajeError> {
    tomar(
        config,
        ".traje-vigia.lock",
        "ya hay un vigía en esta carpeta",
    )
}

fn tomar(config: &Path, nombre: &str, ocupado: &str) -> Result<fs::File, TrajeError> {
    let io = |e: std::io::Error| TrajeError::Io {
        ruta: config.display().to_string(),
        fuente: e,
    };
    fs::create_dir_all(config).map_err(io)?;
    let archivo = fs::OpenOptions::new()
        .create(true)
        .write(true)
        .truncate(false)
        .open(config.join(nombre))
        .map_err(io)?;
    match archivo.try_lock() {
        Ok(()) => Ok(archivo),
        Err(fs::TryLockError::WouldBlock) => Err(TrajeError::Orquesta(ocupado.to_string())),
        Err(fs::TryLockError::Error(e)) => Err(io(e)),
    }
}

pub fn nombre(papel: Papel) -> &'static str {
    match papel {
        Papel::Charla => "charla",
        Papel::Codigo => "codigo",
        Papel::Capturas => "capturas",
        Papel::Imagenes => "imagenes",
    }
}

/// Calibra los papeles en orden de prioridad y deja el perfil guardado después de cada uno. Los
/// fijos a mano se copian sin medir. Al llegar al tope, lo que falta queda prudente. Al final, las
/// variables se escriben con `daimon_o escribir-perfil`.
pub fn calibrar(
    opts: &Opciones,
    equipo: &Equipo,
    medidor: &mut dyn Medidor,
    reloj: &dyn Fn() -> Duration,
    bajar: &dyn Fn(&str) -> bool,
) -> Result<Perfil, TrajeError> {
    calibrar_filtrado(opts, equipo, medidor, reloj, bajar, &Filtro::default())
}

/// Un filtro de rangos para la escalera: sólo cuentan los escalones con rank entre `minimo` y
/// `maximo` (inclusive; `None` no pone límite). El vigía lo usa para bajar de escalón.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct Filtro {
    pub minimo: Option<u32>,
    pub maximo: Option<u32>,
}

/// Deja en la escalera sólo los escalones que pasan el filtro.
pub fn filtrar_ranks(escalera: &mut Escalera, filtro: &Filtro) {
    for escalones in escalera.values_mut() {
        escalones.retain(|e| {
            filtro.minimo.is_none_or(|m| e.rank >= m) && filtro.maximo.is_none_or(|m| e.rank <= m)
        });
    }
}

/// Como `calibrar`, pero con la escalera filtrada por `filtro`.
pub fn calibrar_filtrado(
    opts: &Opciones,
    equipo: &Equipo,
    medidor: &mut dyn Medidor,
    reloj: &dyn Fn() -> Duration,
    bajar: &dyn Fn(&str) -> bool,
    filtro: &Filtro,
) -> Result<Perfil, TrajeError> {
    // Una sola calibración por carpeta: el vigía y `calibrar` no pueden pisarse el perfil.
    let _candado = tomar_candado(&opts.config)?;
    calibrar_con_candado_tomado(opts, equipo, medidor, reloj, bajar, filtro)
}

/// Como `calibrar_filtrado`, pero el candado de la carpeta ya lo tiene quien llama (el vigía lo toma
/// antes de parar el motor, para no pisar el perfil de otra calibración).
pub fn calibrar_con_candado_tomado(
    opts: &Opciones,
    equipo: &Equipo,
    medidor: &mut dyn Medidor,
    reloj: &dyn Fn() -> Duration,
    bajar: &dyn Fn(&str) -> bool,
    filtro: &Filtro,
) -> Result<Perfil, TrajeError> {
    // Lo que tarda una descarga no cuenta para el tope: se descuenta de lo transcurrido.
    let pausado = Cell::new(Duration::ZERO);
    let transcurrido = || reloj().saturating_sub(pausado.get());
    let ruta = opts.ruta_perfil();
    let previo = Perfil::cargar(&ruta)?;
    let mut real = leer_escalera(opts)?;
    filtrar_ranks(&mut real, filtro);
    let mut para_medir = real.clone();
    let faltan = marcar_faltantes(&mut para_medir, opts.puede_bajar);
    let mut bajados = HashMap::new();
    let mut perfil = perfil_base(&equipo.huella, previo);
    let nucleos = equipo.huella.nucleos;
    let mut presupuesto = Presupuesto::desde_libre(equipo.libre, nucleos);

    for papel in papeles_a_calibrar(opts) {
        if let Some(fijo) = perfil.papeles.get(&papel).filter(|e| e.fijo).cloned() {
            presupuesto = restar(presupuesto, gasto_de(&fijo));
            continue;
        }
        let escalones_reales = real.get(&papel).map(Vec::as_slice).unwrap_or(&[]);
        let mut entrada = if transcurrido() >= opts.tope {
            prudente(papel, escalones_reales, &presupuesto, nucleos)
        } else {
            let mut con_bajada = ConBajada {
                bajar,
                ahora: reloj,
                pausado: &pausado,
                dentro: &mut *medidor,
                faltan: faltan.get(&papel).cloned().unwrap_or_default(),
                bajados: &mut bajados,
            };
            let escalones = para_medir.get(&papel).map(Vec::as_slice).unwrap_or(&[]);
            let resultado = calibrar_papel(papel, escalones, &presupuesto, &mut con_bajada);
            presupuesto = restar(presupuesto, resultado.gasto);
            match resultado.perfil {
                Some(entrada) => entrada,
                None => PapelPerfil {
                    apagado: true,
                    ..prudente(papel, escalones_reales, &presupuesto, nucleos)
                },
            }
        };
        entrada.fecha = fecha_actual();
        perfil.papeles.insert(papel, entrada);
        perfil.guardar(&ruta)?;
    }

    let ruta_txt = ruta.display().to_string();
    let config_txt = opts.config.display().to_string();
    let (codigo, _) = correr(
        opts,
        &["escribir-perfil", &ruta_txt, "--config", &config_txt],
        false,
    )?;
    if codigo != 0 {
        return Err(TrajeError::Orquesta(format!(
            "escribir-perfil salió con {codigo}"
        )));
    }
    Ok(perfil)
}

/// Lo que dice el perfil y el equipo, sin tocar nada.
pub fn estado(opts: &Opciones, huella: &Huella) -> Result<Estado, TrajeError> {
    let perfil = leer_perfil(&opts.ruta_perfil())?;
    let escalera = leer_escalera(opts)?;
    let sin_marca: Vec<String> = ARCHIVOS
        .iter()
        .filter(|archivo| {
            let ruta = opts.config.join(archivo);
            ruta.exists() && !tiene_marca(&ruta)
        })
        .map(|archivo| archivo.to_string())
        .collect();
    let solo_nube = solo_nube(&opts.config);
    let puede_subir = match &perfil {
        _ if solo_nube => Vec::new(),
        None => Vec::new(),
        Some(p) => Papel::PRIORIDAD
            .into_iter()
            .filter(|papel| {
                let Some(entrada) = p.papeles.get(papel) else {
                    return false;
                };
                // Lo que se fijó a mano no se sugiere subir.
                if entrada.fijo {
                    return false;
                }
                let mejor = escalera
                    .get(papel)
                    .into_iter()
                    .flatten()
                    .filter(|e| e.instalado)
                    .map(|e| e.rank)
                    .min();
                entrada.lento || mejor.is_some_and(|m| entrada.rank > m)
            })
            .collect(),
    };
    let huella_cambio = perfil.as_ref().is_some_and(|p| p.huella != *huella);
    let (cambiaria, aviso) = match &perfil {
        Some(_) if !sin_marca.is_empty() => match simular(opts)? {
            Ok(variables) => (Some(variables), None),
            Err(motivo) => (None, Some(motivo)),
        },
        _ => (None, None),
    };
    Ok(Estado {
        calibrado: perfil.is_some(),
        huella_cambio,
        puede_subir,
        sin_marca,
        perfil,
        cambiaria,
        aviso,
        solo_nube,
    })
}

/// Toma los archivos sin marca: Python guarda una copia de cada uno y escribe con la marca.
pub fn adoptar(opts: &Opciones) -> Result<(), TrajeError> {
    let config_txt = opts.config.display().to_string();
    let (codigo, _) = correr(opts, &["adoptar", "--config", &config_txt], false)?;
    if codigo != 0 {
        return Err(TrajeError::Orquesta(format!("adoptar salió con {codigo}")));
    }
    Ok(())
}

/// La escalera de cada papel, de Python (`daimon_o escalera`), ordenada por rank.
pub fn leer_escalera(opts: &Opciones) -> Result<Escalera, TrajeError> {
    let (codigo, salida) = correr(opts, &["escalera"], true)?;
    if codigo != 0 {
        return Err(TrajeError::Orquesta(format!("escalera salió con {codigo}")));
    }
    let valor: Value = serde_json::from_str(&salida)?;
    let mut escalera = Escalera::new();
    for papel in Papel::PRIORIDAD {
        let mut escalones: Vec<Escalon> = valor
            .get(nombre(papel))
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
            .filter_map(Escalon::desde_json)
            .collect();
        escalones.sort_by_key(|e| e.rank);
        escalera.insert(papel, escalones);
    }
    Ok(escalera)
}

/// Un escalón que no está en disco se baja antes de medirlo (con `--puede-bajar`). Si no baja, el
/// escalón cuenta como caído y la búsqueda sigue con el próximo.
struct ConBajada<'a> {
    bajar: &'a dyn Fn(&str) -> bool,
    ahora: &'a dyn Fn() -> Duration,
    /// Lo que se descontó del tope por las descargas: el tiempo de `bajar` no cuenta.
    pausado: &'a Cell<Duration>,
    dentro: &'a mut dyn Medidor,
    faltan: HashSet<u32>,
    bajados: &'a mut HashMap<String, bool>,
}

impl Medidor for ConBajada<'_> {
    fn medir(
        &mut self,
        papel: Papel,
        escalon: &Escalon,
        perillas: &Perillas,
    ) -> Result<Medicion, FallaCarga> {
        if self.faltan.contains(&escalon.rank) {
            let bajar = self.bajar;
            let ahora = self.ahora;
            let pausado = self.pausado;
            let listo = *self
                .bajados
                .entry(escalon.model_id.clone())
                .or_insert_with(|| {
                    let antes = ahora();
                    let listo = bajar(&escalon.model_id);
                    pausado.set(pausado.get() + ahora().saturating_sub(antes));
                    listo
                });
            if !listo {
                return Err(FallaCarga::NoArranca(format!(
                    "no se pudo bajar {}",
                    escalon.model_id
                )));
            }
        }
        self.dentro.medir(papel, escalon, perillas)
    }
}

/// Con `--puede-bajar`, los puestos que faltan cuentan como instalados para la búsqueda (se bajan
/// al medirlos). Devuelve, por papel, los ranks que faltan.
fn marcar_faltantes(escalera: &mut Escalera, puede_bajar: bool) -> HashMap<Papel, HashSet<u32>> {
    let mut faltan: HashMap<Papel, HashSet<u32>> = HashMap::new();
    if !puede_bajar {
        return faltan;
    }
    for (papel, escalones) in escalera.iter_mut() {
        for escalon in escalones.iter_mut().filter(|e| !e.instalado) {
            escalon.instalado = true;
            faltan.entry(*papel).or_default().insert(escalon.rank);
        }
    }
    faltan
}

fn papeles_a_calibrar(opts: &Opciones) -> Vec<Papel> {
    Papel::PRIORIDAD
        .into_iter()
        .filter(|papel| opts.papeles.is_empty() || opts.papeles.contains(papel))
        .collect()
}

/// El perfil con el que se empieza: la misma máquina conserva sus papeles; otra sólo lo fijo a mano.
/// El perfil anterior queda como `anterior` (un nivel).
fn perfil_base(huella: &Huella, previo: Option<Perfil>) -> Perfil {
    let Some(anterior) = previo else {
        return Perfil::nuevo(huella.clone());
    };
    let misma = anterior.huella == *huella;
    let papeles: BTreeMap<Papel, PapelPerfil> = anterior
        .papeles
        .iter()
        .filter(|(_, e)| misma || e.fijo)
        .map(|(p, e)| (*p, e.clone()))
        .collect();
    let mut nuevo = anterior.con_anterior(Perfil::nuevo(huella.clone()));
    nuevo.papeles = papeles;
    nuevo
}

/// Perfil sin medir: sin capas en placa, contexto de 16384 y hilos del procesador. El modelo es el
/// primer puesto instalado que entra en RAM; si no hay ninguno, queda apagado.
fn prudente(
    papel: Papel,
    escalones: &[Escalon],
    presupuesto: &Presupuesto,
    nucleos: u32,
) -> PapelPerfil {
    let elegido = escalones
        .iter()
        .find(|e| e.instalado && e.ram_mb <= presupuesto.ram_mb);
    let (model_id, rank, apagado) = match (elegido, escalones.first()) {
        (Some(e), _) => (e.model_id.clone(), e.rank, false),
        (None, Some(primero)) => (primero.model_id.clone(), primero.rank, true),
        (None, None) => (String::new(), 0, true),
    };
    PapelPerfil {
        model_id,
        rank,
        perillas: Perillas {
            capas_placa: 0,
            n_cpu_moe: None,
            ctx: CONTEXTO_PRUDENTE,
            ubatch: UBATCH,
            hilos: hilos_prudentes(papel, nucleos),
        },
        medicion: None,
        lento: false,
        apagado,
        fijo: false,
        fecha: String::new(),
    }
}

/// Los hilos del procesador, con la misma proporción que `cpu_profile` de daimon_o.py.
fn hilos_prudentes(papel: Papel, nucleos: u32) -> u32 {
    match papel {
        Papel::Charla | Papel::Codigo => nucleos.clamp(2, 16),
        Papel::Capturas | Papel::Imagenes => (nucleos / 2).clamp(2, 8),
    }
}

fn restar(presupuesto: Presupuesto, gasto: Presupuesto) -> Presupuesto {
    Presupuesto {
        vram_mb: presupuesto.vram_mb.saturating_sub(gasto.vram_mb),
        ram_mb: presupuesto.ram_mb.saturating_sub(gasto.ram_mb),
        nucleos: presupuesto.nucleos,
    }
}

fn gasto_de(entrada: &PapelPerfil) -> Presupuesto {
    let (vram_mb, ram_mb) = entrada
        .medicion
        .as_ref()
        .map_or((0, 0), |m| (m.vram_mb, m.ram_mb));
    Presupuesto {
        vram_mb,
        ram_mb,
        nucleos: 0,
    }
}

pub fn bajar_modelo(opts: &Opciones, modelo: &str) -> bool {
    matches!(correr(opts, &["bajar", modelo], false), Ok((0, _)))
}

/// Corre `<python> -m daimon_host.daimon_o <args>` desde `services/host`. Con `captura`, devuelve la
/// salida; si no, la deja pasar a la terminal (las barras de descarga). Devuelve el código de salida.
fn correr(opts: &Opciones, args: &[&str], captura: bool) -> Result<(i32, String), TrajeError> {
    let mut orden = Command::new(&opts.python);
    orden
        .arg("-m")
        .arg("daimon_host.daimon_o")
        .args(args)
        .current_dir(opts.repo.join("services/host"))
        .stdin(Stdio::null());
    let falla =
        |e: std::io::Error| TrajeError::Orquesta(format!("no pude correr {}: {e}", opts.python));
    if captura {
        let salida = orden
            .stdout(Stdio::piped())
            .stderr(Stdio::inherit())
            .output()
            .map_err(falla)?;
        let texto = String::from_utf8_lossy(&salida.stdout).into_owned();
        Ok((salida.status.code().unwrap_or(-1), texto))
    } else {
        let estado = orden.status().map_err(falla)?;
        Ok((estado.code().unwrap_or(-1), String::new()))
    }
}

/// Las variables que escribiría el perfil. Si Python no puede (un archivo que falta, por ejemplo),
/// el `Err` interior es su motivo: `estado` lo informa y sigue.
fn simular(opts: &Opciones) -> Result<Result<Value, String>, TrajeError> {
    let ruta_txt = opts.ruta_perfil().display().to_string();
    let config_txt = opts.config.display().to_string();
    let args = [
        "escribir-perfil",
        &ruta_txt,
        "--config",
        &config_txt,
        "--simular",
    ];
    let (codigo, salida) = correr(opts, &args, true)?;
    if codigo != 0 {
        let motivo = salida.trim().to_string();
        let motivo = if motivo.is_empty() {
            format!("escribir-perfil --simular salió con {codigo}")
        } else {
            motivo
        };
        return Ok(Err(motivo));
    }
    Ok(Ok(serde_json::from_str(&salida)?))
}

/// Lectura sin tocar nada: un perfil roto o de otra versión cuenta como sin perfil (el `cargar` de
/// calibrar es el que lo aparta).
fn leer_perfil(ruta: &Path) -> Result<Option<Perfil>, TrajeError> {
    match fs::read(ruta) {
        Ok(bytes) => Ok(serde_json::from_slice::<Perfil>(&bytes)
            .ok()
            .filter(|p| p.version == VERSION)),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(TrajeError::Io {
            ruta: ruta.display().to_string(),
            fuente: e,
        }),
    }
}

fn tiene_marca(ruta: &Path) -> bool {
    fs::read(ruta)
        .map(|bytes| String::from_utf8_lossy(&bytes).lines().next() == Some(MARCA))
        .unwrap_or(false)
}

/// Fecha UTC en ISO 8601 (`2026-12-14T10:00:00Z`), sin depender de una biblioteca de fechas.
fn fecha_actual() -> String {
    let segundos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| d.as_secs() as i64);
    let (dias, resto) = (segundos.div_euclid(86_400), segundos.rem_euclid(86_400));
    let (anio, mes, dia) = fecha_civil(dias);
    format!(
        "{anio:04}-{mes:02}-{dia:02}T{:02}:{:02}:{:02}Z",
        resto / 3600,
        resto % 3600 / 60,
        resto % 60
    )
}

/// Días desde 1970-01-01 a (año, mes, día), por el algoritmo de Howard Hinnant.
fn fecha_civil(dias: i64) -> (i64, i64, i64) {
    let z = dias + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let dia = doy - (153 * mp + 2) / 5 + 1;
    let mes = if mp < 10 { mp + 3 } else { mp - 9 };
    let anio = yoe + era * 400 + i64::from(mes <= 2);
    (anio, mes, dia)
}
