//! Cifrado de punta a punta teléfono ↔ PC. El relevo ve sólo a qué PC va y cuánto pesa.
//!
//! - Llave por pedido: X25519 entre una llave efímera del teléfono y la estática de la PC, y
//!   HKDF-SHA256(salt = e_pub ‖ pc_pub, info = "daimon-relay v1").
//! - Pedido: `e_pub (32) ‖ nonce (12) ‖ ChaCha20-Poly1305(aad = "req")`.
//! - Respuesta: marcos `u32 BE largo ‖ ciphertext`, nonce `0000 ‖ contador u64 BE`, aad = "res".

use std::collections::BTreeMap;

use base64::Engine as _;
use chacha20poly1305::aead::{Aead, KeyInit, Payload};
use chacha20poly1305::{ChaCha20Poly1305, Key, Nonce};
use hkdf::Hkdf;
use rand_core::{OsRng, RngCore};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use x25519_dalek::{PublicKey, StaticSecret};

use crate::RelayError;

const INFO: &[u8] = b"daimon-relay v1";

/// La identidad de una PC en el relevo: su par X25519 y el id que se deriva de la pública.
#[derive(Clone)]
pub struct Identity {
    pub pc_id: String,
    pub public: [u8; 32],
    pub secret: [u8; 32],
}

impl Identity {
    pub fn generate() -> Self {
        let mut secret = [0u8; 32];
        OsRng.fill_bytes(&mut secret);
        Self::from_secret(secret)
    }

    pub fn from_secret(secret: [u8; 32]) -> Self {
        let public = PublicKey::from(&StaticSecret::from(secret)).to_bytes();
        Self {
            pc_id: pc_id_of(&public),
            public,
            secret,
        }
    }
}

/// Los primeros 16 bytes de SHA-256 de la llave pública, en hex.
pub fn pc_id_of(public: &[u8; 32]) -> String {
    hex::encode(&Sha256::digest(public)[..16])
}

/// Lo que pide el teléfono, tal como lo va a recibir la puerta de la PC.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Request {
    pub method: String,
    pub path: String,
    pub headers: BTreeMap<String, String>,
    #[serde(with = "b64")]
    pub body: Vec<u8>,
    /// Segundos unix al sellarlo: la PC rechaza los viejos.
    pub ts: u64,
    /// 16 bytes al azar en hex: la PC rechaza los repetidos.
    pub id: String,
}

mod b64 {
    use base64::Engine as _;
    use serde::{Deserialize, Deserializer, Serializer};

    pub fn serialize<S: Serializer>(bytes: &[u8], s: S) -> Result<S::Ok, S::Error> {
        s.serialize_str(&base64::engine::general_purpose::STANDARD.encode(bytes))
    }

    pub fn deserialize<'de, D: Deserializer<'de>>(d: D) -> Result<Vec<u8>, D::Error> {
        let text = String::deserialize(d)?;
        base64::engine::general_purpose::STANDARD
            .decode(text)
            .map_err(serde::de::Error::custom)
    }
}

fn derive(shared: &[u8; 32], e_pub: &[u8; 32], pc_pub: &[u8; 32]) -> ChaCha20Poly1305 {
    let mut salt = [0u8; 64];
    salt[..32].copy_from_slice(e_pub);
    salt[32..].copy_from_slice(pc_pub);
    let mut key = [0u8; 32];
    Hkdf::<Sha256>::new(Some(&salt), shared)
        .expand(INFO, &mut key)
        .expect("32 bytes entran en HKDF");
    ChaCha20Poly1305::new(Key::from_slice(&key))
}

/// Sella un pedido para la PC con esa llave pública. Devuelve lo que viaja y con qué se abre la respuesta.
pub fn seal_request(pc_pub: &[u8; 32], request: &Request) -> (Vec<u8>, ResponseOpener) {
    let mut e = [0u8; 32];
    let mut nonce = [0u8; 12];
    OsRng.fill_bytes(&mut e);
    OsRng.fill_bytes(&mut nonce);
    seal_request_with(pc_pub, request, e, nonce)
}

/// Lo mismo con la llave efímera y el nonce dados: para los vectores fijos.
pub fn seal_request_with(
    pc_pub: &[u8; 32],
    request: &Request,
    e_secret: [u8; 32],
    nonce: [u8; 12],
) -> (Vec<u8>, ResponseOpener) {
    let e = StaticSecret::from(e_secret);
    let e_pub = PublicKey::from(&e).to_bytes();
    let shared = e.diffie_hellman(&PublicKey::from(*pc_pub)).to_bytes();
    let cipher = derive(&shared, &e_pub, pc_pub);
    let plain = serde_json::to_vec(request).expect("un pedido siempre es JSON");
    let sealed = cipher
        .encrypt(
            Nonce::from_slice(&nonce),
            Payload {
                msg: &plain,
                aad: b"req",
            },
        )
        .expect("ChaCha20-Poly1305 no falla al cifrar");
    let mut out = Vec::with_capacity(44 + sealed.len());
    out.extend_from_slice(&e_pub);
    out.extend_from_slice(&nonce);
    out.extend_from_slice(&sealed);
    (out, ResponseOpener { cipher, counter: 0 })
}

/// Abre en la PC un pedido sellado. Devuelve el pedido y con qué sellar la respuesta.
pub fn open_request(pc: &Identity, sealed: &[u8]) -> Result<(Request, ResponseSealer), RelayError> {
    if sealed.len() < 44 + 16 {
        return Err(RelayError::Crypto);
    }
    let e_pub: [u8; 32] = sealed[..32].try_into().expect("32 bytes");
    let shared = StaticSecret::from(pc.secret)
        .diffie_hellman(&PublicKey::from(e_pub))
        .to_bytes();
    let cipher = derive(&shared, &e_pub, &pc.public);
    let plain = cipher
        .decrypt(
            Nonce::from_slice(&sealed[32..44]),
            Payload {
                msg: &sealed[44..],
                aad: b"req",
            },
        )
        .map_err(|_| RelayError::Crypto)?;
    let request =
        serde_json::from_slice(&plain).map_err(|err| RelayError::Request(err.to_string()))?;
    Ok((request, ResponseSealer { cipher, counter: 0 }))
}

fn response_nonce(counter: u64) -> [u8; 12] {
    let mut nonce = [0u8; 12];
    nonce[4..].copy_from_slice(&counter.to_be_bytes());
    nonce
}

/// En la PC: sella cada trozo de la respuesta, en orden.
pub struct ResponseSealer {
    cipher: ChaCha20Poly1305,
    counter: u64,
}

impl ResponseSealer {
    /// `u32 BE largo ‖ ciphertext`. Un trozo vacío es el final.
    pub fn seal(&mut self, chunk: &[u8]) -> Vec<u8> {
        let nonce = response_nonce(self.counter);
        self.counter += 1;
        let sealed = self
            .cipher
            .encrypt(
                Nonce::from_slice(&nonce),
                Payload {
                    msg: chunk,
                    aad: b"res",
                },
            )
            .expect("ChaCha20-Poly1305 no falla al cifrar");
        let mut out = Vec::with_capacity(4 + sealed.len());
        out.extend_from_slice(&(sealed.len() as u32).to_be_bytes());
        out.extend_from_slice(&sealed);
        out
    }
}

/// En el teléfono (o en las pruebas): abre los marcos de la respuesta, en orden.
pub struct ResponseOpener {
    cipher: ChaCha20Poly1305,
    counter: u64,
}

impl ResponseOpener {
    /// Abre un marco entero (`u32 BE largo ‖ ciphertext`).
    pub fn open(&mut self, frame: &[u8]) -> Result<Vec<u8>, RelayError> {
        if frame.len() < 4 {
            return Err(RelayError::Crypto);
        }
        let len = u32::from_be_bytes([frame[0], frame[1], frame[2], frame[3]]) as usize;
        if frame.len() != 4 + len {
            return Err(RelayError::Crypto);
        }
        let nonce = response_nonce(self.counter);
        self.counter += 1;
        self.cipher
            .decrypt(
                Nonce::from_slice(&nonce),
                Payload {
                    msg: &frame[4..],
                    aad: b"res",
                },
            )
            .map_err(|_| RelayError::Crypto)
    }
}

/// Base64 estándar, el que usan el archivo de identidad y el QR.
pub fn b64(bytes: &[u8]) -> String {
    base64::engine::general_purpose::STANDARD.encode(bytes)
}
