//! Medidor real: arranca `llama-server` aparte en un puerto de prueba, manda la prueba fija,
//! lee los tiempos y la memoria pico, y lo mata por PID. Un motor que no arranca o que se queda
//! sin memoria es una falla del escalón, no un error del traje.

use std::collections::{BTreeMap, VecDeque};
use std::fs;
use std::io::{BufRead, BufReader, Read};
use std::net::TcpListener;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant};

use reqwest::blocking::Client;
use serde_json::{Value, json};

use crate::busqueda::{CTX_CHARLA, CTX_VISION, Escalon, FallaCarga, Medidor};
use crate::equipo::{PLAZO_COMANDO, correr_con_plazo};
use crate::perfil::{Medicion, Papel, Perillas};

/// Rango de puertos de la medición: aparte de :8000, :8005 y :8180. Se prueban en orden desde el
/// preferido, saltando los ocupados (en esta máquina el 8091 lo usa el embed de Daimon).
pub const PUERTO_INICIO: u16 = 8090;
pub const PUERTO_FIN: u16 = 8099;
/// Puerto preferido de la medición.
pub const PUERTO_MEDICION: u16 = PUERTO_INICIO;
/// Una medición a la vez: dos cargas juntas se pisarían los puertos y la memoria.
static TURNO: Mutex<()> = Mutex::new(());
/// Tope de cada carga: `/health` y la prueba juntos. Pasado, el motor se mata y cuenta como caído.
pub const PLAZO_CARGA: Duration = Duration::from_secs(90);
/// Tope con todo en el procesador: Mellum así lee la prueba en 86 s y tarda 114 s en total, y
/// escribe a 11 tok/s, arriba del piso (1650 sin placa, 15/12). Con 90 s quedaba apagado.
pub const PLAZO_CARGA_PROCESADOR: Duration = Duration::from_secs(240);

/// El plazo de una carga según dónde corre.
pub fn plazo_de(perillas: &Perillas) -> Duration {
    if perillas.capas_placa == 0 {
        PLAZO_CARGA_PROCESADOR
    } else {
        PLAZO_CARGA
    }
}
/// Tokens de salida de la prueba: lo bastante para medir la escritura sin estirar la carga.
const TOKENS_PRUEBA: u32 = 256;
const PREGUNTA_TEXTO: &str = "Resumí el siguiente texto en un párrafo:\n\n";
const PREGUNTA_IMAGEN: &str = "Describí brevemente lo que ves en esta captura.";
const PRUEBA_FIJA: &str = include_str!("prueba_fija.txt");
const CAPTURA_PRUEBA: &[u8] = include_bytes!("../tests/fixtures/captura-prueba.png");
/// Tope de tokens de imagen por papel, como en `scripts/start-nucleo.sh` (OCR 512, vista 256).
const TOKENS_IMAGEN_CAPTURAS: u32 = 512;
const TOKENS_IMAGEN_IMAGENES: u32 = 256;
/// Líneas de la salida del motor que se guardan (la falla muestra las últimas 5).
const LINEAS_GUARDADAS: usize = 20;
const LINEAS_EN_FALLA: usize = 5;
const PAUSA_SONDEO: Duration = Duration::from_millis(250);

/// Mide un escalón levantando `llama-server` en `puerto`, con los modelos que están bajo
/// `carpeta_modelos` (en cualquier subcarpeta, por nombre de archivo).
pub struct MedidorReal {
    pub motor: PathBuf,
    pub carpeta_modelos: PathBuf,
    pub puerto: u16,
}

impl Medidor for MedidorReal {
    fn medir(
        &mut self,
        papel: Papel,
        escalon: &Escalon,
        perillas: &Perillas,
    ) -> Result<Medicion, FallaCarga> {
        let _turno = TURNO.lock().unwrap_or_else(|e| e.into_inner());
        let rutas = self.resolver(escalon)?;
        let puerto = elegir_puerto(self.puerto, puerto_libre).ok_or_else(|| {
            FallaCarga::NoArranca(format!("sin puerto libre en {PUERTO_INICIO}–{PUERTO_FIN}"))
        })?;
        let args = argumentos(papel, escalon, perillas, puerto, &rutas);
        let mut proceso = Proceso::arrancar(&self.motor, &args, puerto)?;
        let resultado = proceso.medir(papel, Instant::now() + plazo_de(perillas));
        // Se mata siempre, sea cual sea el resultado: el puerto tiene que quedar libre.
        proceso.detener();
        resultado
    }
}

impl MedidorReal {
    /// Ubica cada archivo del escalón bajo la carpeta de modelos. Si falta uno, `NoArranca`.
    fn resolver(&self, escalon: &Escalon) -> Result<BTreeMap<String, PathBuf>, FallaCarga> {
        let mut rutas = BTreeMap::new();
        for (clave, nombre) in &escalon.archivos {
            let ruta = buscar_archivo(&self.carpeta_modelos, nombre)
                .ok_or_else(|| FallaCarga::NoArranca(format!("falta {nombre}")))?;
            rutas.insert(clave.clone(), ruta);
        }
        Ok(rutas)
    }
}

/// Argumentos de `llama-server` para medir un escalón. Espeja las banderas de producción:
/// `scripts/start-llm.sh` (contexto, hilos, `-ub`, `-fa on`, MoE y MTP de Mellum) y
/// `scripts/start-nucleo.sh` (sin pensamiento en voz alta, prioridad baja y tokens de imagen de
/// la visión). Pura: los archivos ya vienen resueltos en `rutas` (clave de `archivos` → ruta).
pub fn argumentos(
    papel: Papel,
    escalon: &Escalon,
    perillas: &Perillas,
    puerto: u16,
    rutas: &BTreeMap<String, PathBuf>,
) -> Vec<String> {
    let imagen = matches!(papel, Papel::Capturas | Papel::Imagenes);
    let mut a: Vec<String> = Vec::new();
    if let Some(gguf) = clave_gguf(escalon).and_then(|k| rutas.get(k)) {
        par(&mut a, "--model", gguf.display().to_string());
    }
    par(&mut a, "--host", "127.0.0.1");
    par(&mut a, "--port", puerto);
    // El contexto no pasa del techo de producción de cada papel (ver `busqueda::ctx_inicial`).
    let ctx = match papel {
        Papel::Charla => perillas.ctx.min(CTX_CHARLA),
        Papel::Capturas | Papel::Imagenes => perillas.ctx.min(CTX_VISION),
        Papel::Codigo => perillas.ctx,
    };
    par(&mut a, "-c", ctx);
    par(&mut a, "-t", perillas.hilos);
    par(&mut a, "-ub", perillas.ubatch);
    par(&mut a, "-ngl", perillas.capas_placa);
    if perillas.capas_placa == 0 {
        // Como `device = none` de `start-nucleo.sh`: sin capas en placa no se abre CUDA, que
        // igual reserva 100–160 MB de VRAM que producción no gasta.
        par(&mut a, "-dev", "none");
    }
    if let Some(n) = perillas.n_cpu_moe {
        par(&mut a, "--n-cpu-moe", n);
    }
    par(&mut a, "-fa", "on");
    if papel == Papel::Codigo {
        // Como `start-llm.sh` para Mellum: KV cuantizado y unificado, dos slots.
        par(&mut a, "-ctk", "q8_0");
        par(&mut a, "-ctv", "q8_0");
        par(&mut a, "--parallel", 2);
        a.push("--kv-unified".to_string());
    } else {
        // Como `start-nucleo.sh` para charla y visión: un slot, sin polling y con plantilla Jinja.
        par(&mut a, "--parallel", 1);
        par(&mut a, "--poll", 0);
        a.push("--jinja".to_string());
    }
    // La prueba tiene que dar salida real: sin pensamiento en voz alta (como en producción).
    par(&mut a, "--reasoning-budget", 0);
    par(
        &mut a,
        "--chat-template-kwargs",
        r#"{"enable_thinking":false}"#,
    );
    if imagen {
        if let Some(mmproj) = clave_con_sufijo(escalon, "_MMPROJ").and_then(|k| rutas.get(k)) {
            par(&mut a, "--mmproj", mmproj.display().to_string());
        }
        a.push("--no-mmproj-offload".to_string());
        par(&mut a, "--prio", -1);
        par(&mut a, "--image-min-tokens", 64);
        let tokens = match papel {
            Papel::Capturas => TOKENS_IMAGEN_CAPTURAS,
            _ => TOKENS_IMAGEN_IMAGENES,
        };
        par(&mut a, "--image-max-tokens", tokens);
    }
    if papel == Papel::Codigo {
        // La cabeza MTP viene dentro de Mellum: adelanta de a una palabra (`daimon_o.py`).
        par(&mut a, "--spec-type", "draft-mtp,ngram-mod");
        par(&mut a, "--spec-draft-n-max", 1);
    }
    a
}

fn par(a: &mut Vec<String>, clave: &str, valor: impl ToString) {
    a.push(clave.to_string());
    a.push(valor.to_string());
}

fn clave_gguf(escalon: &Escalon) -> Option<&String> {
    escalon
        .archivos
        .keys()
        .find(|k| k.ends_with("_GGUF") && !k.ends_with("_MMPROJ"))
}

fn clave_con_sufijo<'a>(escalon: &'a Escalon, sufijo: &str) -> Option<&'a String> {
    escalon.archivos.keys().find(|k| k.ends_with(sufijo))
}

/// Busca un archivo por nombre bajo `raiz`, en anchura: gana el que está más cerca de la raíz.
/// No sigue enlaces simbólicos (un ciclo no cuelga la búsqueda).
fn buscar_archivo(raiz: &Path, nombre: &str) -> Option<PathBuf> {
    let mut cola = VecDeque::from([raiz.to_path_buf()]);
    while let Some(dir) = cola.pop_front() {
        let Ok(entradas) = fs::read_dir(&dir) else {
            continue;
        };
        let mut subcarpetas = Vec::new();
        for entrada in entradas.flatten() {
            let Ok(tipo) = entrada.file_type() else {
                continue;
            };
            if tipo.is_dir() {
                subcarpetas.push(entrada.path());
            } else if tipo.is_file() && entrada.file_name() == nombre {
                return Some(entrada.path());
            }
        }
        cola.extend(subcarpetas);
    }
    None
}

#[derive(Default)]
struct Registro {
    ultimas: VecDeque<String>,
    sin_memoria: bool,
}

/// Lee la salida del motor línea por línea: guarda las últimas y marca la falla de memoria.
fn vigilar(fuente: impl Read + Send + 'static, registro: Arc<Mutex<Registro>>) {
    thread::spawn(move || {
        for linea in BufReader::new(fuente).lines().map_while(Result::ok) {
            let mut r = registro.lock().unwrap_or_else(|e| e.into_inner());
            if linea.contains("out of memory") || linea.contains("cudaMalloc failed") {
                r.sin_memoria = true;
            }
            if r.ultimas.len() == LINEAS_GUARDADAS {
                r.ultimas.pop_front();
            }
            r.ultimas.push_back(linea);
        }
    });
}

/// Un `llama-server` levantado por la medición. Al soltarlo se mata por PID.
struct Proceso {
    hijo: Child,
    registro: Arc<Mutex<Registro>>,
    puerto: u16,
    vram_pico_mb: u64,
}

impl Proceso {
    fn arrancar(motor: &Path, args: &[String], puerto: u16) -> Result<Proceso, FallaCarga> {
        let mut hijo = Command::new(motor)
            .args(args)
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .map_err(|e| {
                FallaCarga::NoArranca(format!("no pude arrancar {}: {e}", motor.display()))
            })?;
        let registro = Arc::new(Mutex::new(Registro::default()));
        if let Some(salida) = hijo.stdout.take() {
            vigilar(salida, registro.clone());
        }
        if let Some(errores) = hijo.stderr.take() {
            vigilar(errores, registro.clone());
        }
        Ok(Proceso {
            hijo,
            registro,
            puerto,
            vram_pico_mb: 0,
        })
    }

    /// Espera `/health`, manda la prueba y devuelve la medición. Todo dentro de `limite`.
    fn medir(&mut self, papel: Papel, limite: Instant) -> Result<Medicion, FallaCarga> {
        let cliente = Client::builder()
            .no_proxy()
            .build()
            .map_err(|e| FallaCarga::NoArranca(format!("no pude abrir HTTP: {e}")))?;
        self.esperar_salud(&cliente, limite)?;
        let (respuesta, segundos) = self.prueba(&cliente, papel, limite)?;
        self.muestrear_vram();
        let ram_mb = vmhwm_mb(
            &fs::read_to_string(format!("/proc/{}/status", self.pid())).unwrap_or_default(),
        );
        let segundos_imagen =
            matches!(papel, Papel::Capturas | Papel::Imagenes).then_some(segundos);
        medicion_de(&respuesta, self.vram_pico_mb, ram_mb, segundos_imagen)
    }

    fn esperar_salud(&mut self, cliente: &Client, limite: Instant) -> Result<(), FallaCarga> {
        let url = format!("http://127.0.0.1:{}/health", self.puerto);
        loop {
            if let Some(falla) = self.caida() {
                return Err(falla);
            }
            // Un motor que ya escribió «out of memory» no va a cargar: no se espera el tope.
            if self.sin_memoria() {
                return Err(FallaCarga::SinMemoria);
            }
            let restante = limite
                .checked_duration_since(Instant::now())
                .ok_or(FallaCarga::Tiempo)?;
            let sano = cliente
                .get(&url)
                .timeout(restante.min(Duration::from_secs(2)))
                .send()
                .is_ok_and(|r| r.status().is_success());
            if sano {
                return Ok(());
            }
            self.muestrear_vram();
            thread::sleep(PAUSA_SONDEO);
        }
    }

    /// La prueba con su reloj. Devuelve la respuesta cruda y los segundos de pared.
    fn prueba(
        &mut self,
        cliente: &Client,
        papel: Papel,
        limite: Instant,
    ) -> Result<(Value, f64), FallaCarga> {
        let contenido = if matches!(papel, Papel::Capturas | Papel::Imagenes) {
            json!([
                {"type": "text", "text": PREGUNTA_IMAGEN},
                {"type": "image_url", "image_url": {
                    "url": format!("data:image/png;base64,{}", base64(CAPTURA_PRUEBA))
                }}
            ])
        } else {
            json!(format!("{PREGUNTA_TEXTO}{PRUEBA_FIJA}"))
        };
        let cuerpo = json!({
            "messages": [{"role": "user", "content": contenido}],
            "max_tokens": TOKENS_PRUEBA,
            "temperature": 0,
            "stream": false,
        });
        let restante = limite
            .checked_duration_since(Instant::now())
            .ok_or(FallaCarga::Tiempo)?;
        let url = format!("http://127.0.0.1:{}/v1/chat/completions", self.puerto);
        let inicio = Instant::now();
        let enviado = cliente.post(&url).timeout(restante).json(&cuerpo).send();
        let segundos = inicio.elapsed().as_secs_f64();
        let respuesta = match enviado {
            Ok(r) if r.status().is_success() => r,
            Ok(r) => return Err(self.falla_de_respuesta(format!("respuesta HTTP {}", r.status()))),
            Err(e) if e.is_timeout() => return Err(FallaCarga::Tiempo),
            Err(e) => return Err(self.falla_de_respuesta(e.to_string())),
        };
        let valor: Value = respuesta
            .json()
            .map_err(|e| FallaCarga::NoArranca(format!("respuesta ilegible: {e}")))?;
        Ok((valor, segundos))
    }

    /// Si el motor ya murió: su falla. Si no, `None`.
    fn caida(&mut self) -> Option<FallaCarga> {
        match self.hijo.try_wait() {
            Ok(Some(_)) => Some(self.falla_de_salida()),
            _ => None,
        }
    }

    /// Falla de una respuesta mala: si el motor murió, su causa; si no, la del texto.
    fn falla_de_respuesta(&mut self, detalle: String) -> FallaCarga {
        self.caida().unwrap_or_else(|| {
            if self.sin_memoria() {
                FallaCarga::SinMemoria
            } else {
                FallaCarga::NoArranca(detalle)
            }
        })
    }

    fn falla_de_salida(&self) -> FallaCarga {
        if self.sin_memoria() {
            return FallaCarga::SinMemoria;
        }
        let r = self.registro.lock().unwrap_or_else(|e| e.into_inner());
        let inicio = r.ultimas.len().saturating_sub(LINEAS_EN_FALLA);
        let cola: Vec<&str> = r.ultimas.iter().skip(inicio).map(String::as_str).collect();
        FallaCarga::NoArranca(format!("el motor salió: {}", cola.join(" | ")))
    }

    fn sin_memoria(&self) -> bool {
        self.registro
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .sin_memoria
    }

    fn pid(&self) -> u32 {
        self.hijo.id()
    }

    fn muestrear_vram(&mut self) {
        let salida = correr_con_plazo(
            "nvidia-smi",
            &[
                "--query-compute-apps=pid,used_memory",
                "--format=csv,noheader,nounits",
            ],
            PLAZO_COMANDO,
        );
        if let Some(salida) = salida {
            self.vram_pico_mb = self.vram_pico_mb.max(vram_del_pid(&salida, self.pid()));
        }
    }

    /// Mata por PID y espera (acotado) a que el puerto quede libre.
    fn detener(&mut self) {
        let _ = self.hijo.kill();
        let _ = self.hijo.wait();
        let fin = Instant::now() + Duration::from_secs(10);
        while !puerto_libre(self.puerto) && Instant::now() < fin {
            thread::sleep(PAUSA_SONDEO);
        }
    }
}

impl Drop for Proceso {
    fn drop(&mut self) {
        // Red de seguridad por si hubo pánico antes de `detener`: sigue siendo por PID.
        let _ = self.hijo.kill();
        let _ = self.hijo.wait();
    }
}

fn puerto_libre(puerto: u16) -> bool {
    TcpListener::bind(("127.0.0.1", puerto)).is_ok()
}

/// El primer puerto libre del rango, empezando por `preferido` y dando la vuelta. `None` si no
/// queda ninguno. `libre` dice si un puerto está libre (en producción, un bind de prueba).
pub fn elegir_puerto(preferido: u16, libre: impl Fn(u16) -> bool) -> Option<u16> {
    let n = PUERTO_FIN - PUERTO_INICIO + 1;
    let desde = if (PUERTO_INICIO..=PUERTO_FIN).contains(&preferido) {
        preferido - PUERTO_INICIO
    } else {
        0
    };
    (0..n)
        .map(|i| PUERTO_INICIO + (desde + i) % n)
        .find(|p| libre(*p))
}

/// VRAM que usa `pid` según la salida de `nvidia-smi --query-compute-apps=pid,used_memory`.
/// Cero si el proceso no aparece (sólo procesador, o el driver no lo lista).
pub fn vram_del_pid(salida: &str, pid: u32) -> u64 {
    salida
        .lines()
        .filter_map(|linea| {
            let (p, mb) = linea.split_once(',')?;
            (p.trim().parse::<u32>().ok()? == pid).then(|| mb.trim().parse::<u64>().ok())?
        })
        .max()
        .unwrap_or(0)
}

/// Memoria residente pico (`VmHWM` de `/proc/<pid>/status`), en MB. Cero si no está.
pub fn vmhwm_mb(estado: &str) -> u64 {
    estado
        .lines()
        .find_map(|linea| {
            let kb: u64 = linea
                .strip_prefix("VmHWM:")?
                .split_whitespace()
                .next()?
                .parse()
                .ok()?;
            Some(kb / 1024)
        })
        .unwrap_or(0)
}

/// La medición a partir de la respuesta de `llama-server`: `timings` trae la velocidad de
/// lectura (`prompt_per_second`) y de escritura (`predicted_per_second`).
pub fn medicion_de(
    respuesta: &Value,
    vram_mb: u64,
    ram_mb: u64,
    segundos_imagen: Option<f64>,
) -> Result<Medicion, FallaCarga> {
    let timings = respuesta
        .get("timings")
        .ok_or_else(|| FallaCarga::NoArranca("la respuesta no trae timings".to_string()))?;
    let escribe_tps = timings
        .get("predicted_per_second")
        .and_then(Value::as_f64)
        .ok_or_else(|| FallaCarga::NoArranca("falta predicted_per_second".to_string()))?;
    let lee_tps = timings
        .get("prompt_per_second")
        .and_then(Value::as_f64)
        .ok_or_else(|| FallaCarga::NoArranca("falta prompt_per_second".to_string()))?;
    Ok(Medicion {
        escribe_tps,
        lee_tps,
        vram_mb,
        ram_mb,
        segundos_imagen,
    })
}

/// Base64 estándar (para mandar la captura como `data:` en el pedido).
fn base64(datos: &[u8]) -> String {
    const TABLA: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut salida = String::with_capacity(datos.len().div_ceil(3) * 4);
    for bloque in datos.chunks(3) {
        let b = [
            bloque[0],
            *bloque.get(1).unwrap_or(&0),
            *bloque.get(2).unwrap_or(&0),
        ];
        let n = (u32::from(b[0]) << 16) | (u32::from(b[1]) << 8) | u32::from(b[2]);
        for i in 0..4 {
            if i <= bloque.len() {
                salida.push(TABLA[((n >> (18 - 6 * i)) & 63) as usize] as char);
            } else {
                salida.push('=');
            }
        }
    }
    salida
}

#[cfg(test)]
mod tests {
    use super::base64;

    #[test]
    fn base64_con_relleno() {
        assert_eq!(base64(b"Man"), "TWFu");
        assert_eq!(base64(b"Ma"), "TWE=");
        assert_eq!(base64(b"M"), "TQ==");
    }
}
