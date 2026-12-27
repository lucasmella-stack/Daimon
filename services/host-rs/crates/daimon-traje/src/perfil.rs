use std::collections::BTreeMap;
use std::fs;
use std::io::{ErrorKind, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

use serde::{Deserialize, Serialize};

use crate::TrajeError;

/// Versión del formato de `perfil-maquina.json`. Otra versión se aparta y se recalibra en frío.
pub const VERSION: u32 = 1;

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Papel {
    Charla,
    Codigo,
    Capturas,
    Imagenes,
}

impl Papel {
    /// Orden de reparto: primero la charla, después el código, las capturas y las imágenes.
    pub const PRIORIDAD: [Papel; 4] = [
        Papel::Charla,
        Papel::Codigo,
        Papel::Capturas,
        Papel::Imagenes,
    ];
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Huella {
    pub placa: Option<String>,
    pub vram_mb: u64,
    pub ram_mb: u64,
    pub nucleos: u32,
    pub motor: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Perillas {
    pub capas_placa: u32,
    pub n_cpu_moe: Option<u32>,
    pub ctx: u32,
    pub ubatch: u32,
    pub hilos: u32,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Medicion {
    pub escribe_tps: f64,
    pub lee_tps: f64,
    pub vram_mb: u64,
    pub ram_mb: u64,
    pub segundos_imagen: Option<f64>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct PapelPerfil {
    pub model_id: String,
    pub rank: u32,
    pub perillas: Perillas,
    pub medicion: Option<Medicion>,
    pub lento: bool,
    pub apagado: bool,
    /// Elegido a mano (`usar-modelo`): el traje no lo mueve.
    pub fijo: bool,
    pub fecha: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Perfil {
    pub version: u32,
    pub huella: Huella,
    pub papeles: BTreeMap<Papel, PapelPerfil>,
    pub anterior: Option<Box<Perfil>>,
}

impl Perfil {
    /// Un perfil vacío para esta huella, en la versión vigente.
    pub fn nuevo(huella: Huella) -> Perfil {
        Perfil {
            version: VERSION,
            huella,
            papeles: BTreeMap::new(),
            anterior: None,
        }
    }

    /// Lee el perfil. Si no existe, `Ok(None)`. Si está roto o es de otra versión, lo aparta como
    /// `perfil-maquina.json.roto` y también da `Ok(None)`: se recalibra en frío.
    pub fn cargar(ruta: &Path) -> Result<Option<Perfil>, TrajeError> {
        let bytes = match fs::read(ruta) {
            Ok(bytes) => bytes,
            Err(e) if e.kind() == ErrorKind::NotFound => return Ok(None),
            Err(e) => return Err(error_io(ruta, e)),
        };
        // from_slice valida UTF-8 y JSON juntos: cualquier contenido inválido cae en el apartado.
        match serde_json::from_slice::<Perfil>(&bytes) {
            Ok(perfil) if perfil.version == VERSION => Ok(Some(perfil)),
            // Roto o de otra versión: se aparta para no pisarlo y se recalibra en frío.
            _ => {
                fs::rename(ruta, sufijo(ruta, ".roto")).map_err(|e| error_io(ruta, e))?;
                Ok(None)
            }
        }
    }

    /// Escribe el perfil de forma atómica: un temporal con nombre único (el vigía escribe también),
    /// `fsync` y `rename`. Si algo falla, el temporal no queda tirado.
    pub fn guardar(&self, ruta: &Path) -> Result<(), TrajeError> {
        if let Some(dir) = ruta.parent() {
            fs::create_dir_all(dir).map_err(|e| error_io(dir, e))?;
        }
        let texto = serde_json::to_string_pretty(self)?;
        let (temporal, mut archivo) = temporal_unico(ruta).map_err(|e| error_io(ruta, e))?;
        let escrito = archivo
            .write_all(texto.as_bytes())
            .and_then(|()| archivo.sync_all());
        drop(archivo);
        let resultado = escrito.and_then(|()| fs::rename(&temporal, ruta));
        if resultado.is_err() {
            let _ = fs::remove_file(&temporal);
        }
        resultado.map_err(|e| error_io(ruta, e))
    }

    /// `self` pasa a ser el anterior de `nuevo`. Sólo se guarda un nivel: el anterior de `self`
    /// se descarta.
    pub fn con_anterior(mut self, mut nuevo: Perfil) -> Perfil {
        self.anterior = None;
        nuevo.anterior = Some(Box::new(self));
        nuevo
    }
}

/// Crea un archivo temporal junto a `ruta` con un nombre que no existe: `<ruta>.<pid>.<n>.tmp`.
fn temporal_unico(ruta: &Path) -> std::io::Result<(PathBuf, fs::File)> {
    static SIGUIENTE: AtomicU64 = AtomicU64::new(0);
    loop {
        let n = SIGUIENTE.fetch_add(1, Ordering::Relaxed);
        let candidato = sufijo(ruta, &format!(".{}.{n}.tmp", std::process::id()));
        match fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&candidato)
        {
            Ok(archivo) => return Ok((candidato, archivo)),
            Err(e) if e.kind() == ErrorKind::AlreadyExists => continue,
            Err(e) => return Err(e),
        }
    }
}

fn error_io(ruta: &Path, fuente: std::io::Error) -> TrajeError {
    TrajeError::Io {
        ruta: ruta.display().to_string(),
        fuente,
    }
}

/// `perfil-maquina.json` + `.roto` -> `perfil-maquina.json.roto`.
fn sufijo(ruta: &Path, extra: &str) -> PathBuf {
    let mut nombre = ruta.as_os_str().to_os_string();
    nombre.push(extra);
    PathBuf::from(nombre)
}
