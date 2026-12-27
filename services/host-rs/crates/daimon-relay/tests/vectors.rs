//! El protocolo del relevo (plan del relevo etapa 1). Los vectores fijos los usa
//! también la app del teléfono: si el cifrado cambia de un lado, fallan los dos.

use std::collections::BTreeMap;

use daimon_relay::{
    Identity, RelayError, Request, decode_ws, encode_ws, open_request, pc_id_of, seal_request,
    seal_request_with,
};

fn request() -> Request {
    let mut headers = BTreeMap::new();
    headers.insert(
        "authorization".to_string(),
        "Bearer llave-del-telefono".to_string(),
    );
    Request {
        method: "POST".into(),
        path: "/v1/chats/abc/messages".into(),
        headers,
        body: b"{\"text\":\"hola\"}".to_vec(),
        ts: 1_797_760_000,
        id: "00112233445566778899aabbccddeeff".into(),
    }
}

#[test]
fn sella_y_abre_un_pedido() {
    let pc = Identity::generate();
    let (sealed, mut opener) = seal_request(&pc.public, &request());
    let (opened, mut sealer) = open_request(&pc, &sealed).unwrap();
    assert_eq!(opened, request());
    for chunk in [
        &b"{\"status\":200,\"headers\":{}}"[..],
        b"data: hola\n\n",
        b"",
    ] {
        assert_eq!(opener.open(&sealer.seal(chunk)).unwrap(), chunk);
    }
}

#[test]
fn un_byte_cambiado_no_abre() {
    let pc = Identity::generate();
    let (mut sealed, _) = seal_request(&pc.public, &request());
    let last = sealed.len() - 1;
    sealed[last] ^= 1;
    assert!(matches!(
        open_request(&pc, &sealed),
        Err(RelayError::Crypto)
    ));
}

#[test]
fn otra_pc_no_lo_puede_abrir() {
    let (sealed, _) = seal_request(&Identity::generate().public, &request());
    assert!(matches!(
        open_request(&Identity::generate(), &sealed),
        Err(RelayError::Crypto)
    ));
}

#[test]
fn pc_id_son_32_hex() {
    let id = pc_id_of(&[7u8; 32]);
    assert_eq!(id.len(), 32);
    assert!(id.chars().all(|c| c.is_ascii_hexdigit()));
    assert_eq!(Identity::generate().pc_id.len(), 32);
}

#[test]
fn ws_ida_y_vuelta() {
    let frame = encode_ws(3, 42, b"marco");
    assert_eq!(decode_ws(&frame).unwrap(), (3, 42, &b"marco"[..]));
}

#[test]
fn ws_corto_es_error() {
    assert!(matches!(decode_ws(&[1, 0, 0]), Err(RelayError::Frame)));
}

#[derive(serde::Deserialize)]
struct Vectors {
    pc_secret: String,
    phone_ephemeral_secret: String,
    nonce: String,
    request_json: String,
    sealed_request: String,
    response_chunks: Vec<String>,
    sealed_response: Vec<String>,
}

fn hexd(s: &str) -> Vec<u8> {
    hex::decode(s).unwrap()
}

#[test]
fn los_vectores_fijos_dan_lo_mismo() {
    let v: Vectors = serde_json::from_str(include_str!("vectors.json")).unwrap();
    let pc = Identity::from_secret(hexd(&v.pc_secret).try_into().unwrap());
    let e: [u8; 32] = hexd(&v.phone_ephemeral_secret).try_into().unwrap();
    let nonce: [u8; 12] = hexd(&v.nonce).try_into().unwrap();
    let req: Request = serde_json::from_str(&v.request_json).unwrap();
    let (sealed, _) = seal_request_with(&pc.public, &req, e, nonce);
    assert_eq!(hex::encode(&sealed), v.sealed_request);
    let (opened, mut sealer) = open_request(&pc, &sealed).unwrap();
    assert_eq!(opened, req);
    for (chunk, expected) in v.response_chunks.iter().zip(&v.sealed_response) {
        assert_eq!(hex::encode(sealer.seal(&hexd(chunk))), *expected);
    }
}

/// Regenera `vectors.json` (sólo si cambia el protocolo a propósito): `cargo test -p daimon-relay -- --ignored`.
#[test]
#[ignore]
fn regenerar_vectores() {
    let pc = Identity::from_secret([1u8; 32]);
    let req = request();
    let (sealed, _) = seal_request_with(&pc.public, &req, [2u8; 32], [3u8; 12]);
    let (_, mut sealer) = open_request(&pc, &sealed).unwrap();
    let chunks: Vec<&[u8]> = vec![
        b"{\"status\":200,\"headers\":{\"content-type\":\"text/event-stream\"}}",
        b"data: hola\n\n",
        b"",
    ];
    let out = serde_json::json!({
        "pc_secret": hex::encode([1u8; 32]),
        "pc_public": hex::encode(pc.public),
        "pc_id": pc.pc_id,
        "phone_ephemeral_secret": hex::encode([2u8; 32]),
        "nonce": hex::encode([3u8; 12]),
        "request_json": serde_json::to_string(&req).unwrap(),
        "sealed_request": hex::encode(&sealed),
        "response_chunks": chunks.iter().map(hex::encode).collect::<Vec<_>>(),
        "sealed_response": chunks.iter().map(|c| hex::encode(sealer.seal(c))).collect::<Vec<_>>(),
    });
    std::fs::write(
        concat!(env!("CARGO_MANIFEST_DIR"), "/tests/vectors.json"),
        serde_json::to_string_pretty(&out).unwrap() + "\n",
    )
    .unwrap();
}
