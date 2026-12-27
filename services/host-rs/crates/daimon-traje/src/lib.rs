//! Traje: el perfil de la máquina (huella, perillas y medición por papel) y el sondeo del
//! equipo. Lo lee y lo escribe el traje de Daimon; Python lo consume con estos mismos nombres.

pub mod busqueda;
pub mod equipo;
pub mod medidor;
pub mod nube;
pub mod orquesta;
pub mod perfil;
pub mod senales;
pub mod vigia;
pub mod vigia_ejecuta;

pub use equipo::Libre;
pub use perfil::{Huella, Medicion, Papel, PapelPerfil, Perfil, Perillas};

/// Errores del traje. Un perfil roto no es error: se aparta y se recalibra.
#[derive(Debug, thiserror::Error)]
pub enum TrajeError {
    #[error("no pude usar {ruta}: {fuente}")]
    Io {
        ruta: String,
        #[source]
        fuente: std::io::Error,
    },
    #[error("no pude convertir el perfil a JSON: {0}")]
    Json(#[from] serde_json::Error),
    #[error("{0}")]
    Orquesta(String),
}
