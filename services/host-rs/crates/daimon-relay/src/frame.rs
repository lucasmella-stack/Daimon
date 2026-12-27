//! El sobre de cada mensaje del WebSocket entre la PC y el relevo: `kind (u8) ‖ req_id (u32 BE) ‖ payload`.

use crate::RelayError;

/// Relevo → PC: un pedido nuevo (payload = pedido sellado).
pub const KIND_OPEN: u8 = 1;
/// Relevo → PC: el teléfono se fue; dejar de mandar.
pub const KIND_CANCEL: u8 = 2;
/// PC → relevo: un marco de la respuesta.
pub const KIND_DATA: u8 = 3;
/// PC → relevo: la respuesta terminó.
pub const KIND_END: u8 = 4;

pub fn encode_ws(kind: u8, req_id: u32, payload: &[u8]) -> Vec<u8> {
    let mut out = Vec::with_capacity(5 + payload.len());
    out.push(kind);
    out.extend_from_slice(&req_id.to_be_bytes());
    out.extend_from_slice(payload);
    out
}

pub fn decode_ws(frame: &[u8]) -> Result<(u8, u32, &[u8]), RelayError> {
    if frame.len() < 5 {
        return Err(RelayError::Frame);
    }
    let req_id = u32::from_be_bytes([frame[1], frame[2], frame[3], frame[4]]);
    Ok((frame[0], req_id, &frame[5..]))
}
