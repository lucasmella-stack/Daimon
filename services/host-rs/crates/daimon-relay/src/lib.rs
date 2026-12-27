//! El relevo de Daimon: el teléfono le habla a la PC a través de un servidor que no
//! puede leer nada. Acá está el protocolo que comparten los tres: el sobre del WebSocket entre la PC y el relevo, y el
//! cifrado de punta a punta entre el teléfono y la PC.

mod crypto;
mod frame;

#[cfg(feature = "client")]
pub mod client;

pub use crypto::{
    Identity, Request, ResponseOpener, ResponseSealer, b64, open_request, pc_id_of, seal_request,
    seal_request_with,
};
pub use frame::{KIND_CANCEL, KIND_DATA, KIND_END, KIND_OPEN, decode_ws, encode_ws};

#[derive(Debug, thiserror::Error)]
pub enum RelayError {
    /// No se pudo abrir: otra llave, un byte cambiado o basura.
    #[error("no se pudo descifrar")]
    Crypto,
    /// Un sobre del WebSocket más corto que su encabezado.
    #[error("sobre del relevo mal formado")]
    Frame,
    /// Lo descifrado no es el JSON de un pedido.
    #[error("pedido mal formado: {0}")]
    Request(String),
}
