//! Un teléfono de prueba: sella un GET para la PC, lo manda por el relevo y muestra lo que contesta la puerta.
//!   cargo run -p daimon-relay --features client --example phone -- <https://relevo> <pc_id> <pk base64> <ruta>

use std::collections::BTreeMap;
use std::time::{SystemTime, UNIX_EPOCH};

use base64::Engine as _;
use daimon_relay::{Request, seal_request};

#[tokio::main]
async fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let [relay, pc_id, pk, path] = args.as_slice() else {
        eprintln!("uso: phone <relevo> <pc_id> <pk base64> <ruta>");
        std::process::exit(2);
    };
    let pk: [u8; 32] = base64::engine::general_purpose::STANDARD
        .decode(pk)
        .unwrap()
        .try_into()
        .unwrap();
    let request = Request {
        method: "GET".into(),
        path: path.clone(),
        headers: BTreeMap::new(),
        body: Vec::new(),
        ts: SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_secs(),
        id: format!(
            "{:032x}",
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ),
    };
    let (sealed, mut opener) = seal_request(&pk, &request);
    let resp = reqwest::Client::new()
        .post(format!("{relay}/v1/relay/{pc_id}"))
        .body(sealed)
        .send()
        .await
        .unwrap();
    println!("relevo: HTTP {}", resp.status());
    let mut data = &resp.bytes().await.unwrap()[..];
    while data.len() >= 4 {
        let len = u32::from_be_bytes(data[..4].try_into().unwrap()) as usize;
        let chunk = opener.open(&data[..4 + len]).expect("no abre");
        if chunk.is_empty() {
            println!("(fin)");
        } else {
            println!("{}", String::from_utf8_lossy(&chunk));
        }
        data = &data[4 + len..];
    }
}
