//! `RELAY_BIND` (0.0.0.0:8080) y `RELAY_PCS` (`<pc_id>:<sha256 hex del secreto>,…`). Con `RELAY_OPEN=1` entra
//! cualquier PC, con topes; `RELAY_IP_HEADER` dice en qué cabecera pone el proxy la dirección de quien llega.

use std::time::Duration;

use daimon_relay_server::{Config, Limits, serve};

#[tokio::main]
async fn main() {
    // Sólo lo del relevo en «info»: las librerías de WebSocket y HTTP en «trace» vuelcan los bytes (sellados, pero
    // igual no tienen por qué quedar en el registro).
    env_logger::Builder::from_env(
        env_logger::Env::default().default_filter_or("warn,daimon_relay_server=info"),
    )
    .init();
    let bind = std::env::var("RELAY_BIND").unwrap_or_else(|_| "0.0.0.0:8080".into());
    let mut config = Config::from_pcs(
        &std::env::var("RELAY_PCS").unwrap_or_default(),
        Duration::from_secs(120),
    )
    .unwrap_or_else(|err| panic!("RELAY_PCS: {err}"));
    if std::env::var("RELAY_OPEN").is_ok_and(|v| v.trim() == "1") {
        let ip_header = std::env::var("RELAY_IP_HEADER")
            .ok()
            .map(|h| h.trim().to_string())
            .filter(|h| !h.is_empty());
        if ip_header.is_none() {
            log::warn!("relevo abierto sin RELAY_IP_HEADER: no hay tope por dirección");
        }
        config = config.with_open(ip_header, Limits::default());
    }
    let listener = tokio::net::TcpListener::bind(&bind)
        .await
        .expect("no se pudo escuchar");
    log::info!("relevo escuchando en {bind}");
    serve(listener, config).await;
}
