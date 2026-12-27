//! El relevo (etapa 1): con `DAIMON_RELAY_URL`, la PC sale sola a
//! `relevo.daimon.soy` y el teléfono le habla desde cualquier red sin Tailscale. La identidad vive en
//! `<datos>/relay/identity.json`, la misma carpeta de datos que el host de Python.

use std::path::{Path, PathBuf};
use std::time::Duration;

use daimon_relay::client::{ClientConfig, load_or_create_identity, registration_line, run_client};

const DEFAULT_PHONE_PORT: u16 = 8190;
const MAX_BACKOFF: Duration = Duration::from_secs(15);
/// El relevo manda ping cada 10 s: esto sin oír nada es una línea muerta. Es lo que tarda en volver una PC
/// que se suspendió: nadie le avisa que la conexión vieja ya no existe.
const IDLE_TIMEOUT: Duration = Duration::from_secs(25);

/// Cada cuánto se mira si ya se puede salir: es lo que tarda el QR recién pedido en andar.
const ALLOWED_EVERY: Duration = Duration::from_secs(1);

/// `DAIMON_DATA_DIR` si el lanzador la pasa; si no, `.daimon-runtime` del repo, como el host de Python.
pub fn data_dir(data_env: Option<String>, daimon_root: &Path) -> PathBuf {
    match data_env
        .map(|d| d.trim().to_string())
        .filter(|d| !d.is_empty())
    {
        Some(dir) => PathBuf::from(dir),
        None => daimon_root.join(".daimon-runtime"),
    }
}

/// Adónde está la puerta del teléfono: donde escucha (`DAIMON_PHONE_BIND`, que puede ser sólo la IP de Tailscale)
/// y su puerto. Si escucha en todas, por 127.0.0.1.
pub fn door_url(bind: Option<String>, port: Option<String>) -> String {
    let port = port
        .and_then(|p| p.trim().parse::<u16>().ok())
        .unwrap_or(DEFAULT_PHONE_PORT);
    let host = match bind.as_deref().map(str::trim) {
        None | Some("") | Some("0.0.0.0") | Some("::") | Some("[::]") => "127.0.0.1".to_string(),
        Some(ip) if ip.contains(':') && !ip.starts_with('[') => format!("[{ip}]"),
        Some(ip) => ip.to_string(),
    };
    format!("http://{host}:{port}")
}

/// `host-rs relay-registration`: imprime la línea para `RELAY_PCS` del servidor (sin el secreto).
pub fn print_registration(daimon_root: &Path) -> std::io::Result<()> {
    let dir = data_dir(std::env::var("DAIMON_DATA_DIR").ok(), daimon_root);
    println!("{}", registration_line(&load_or_create_identity(&dir)?));
    Ok(())
}

/// Lanza el cliente si hay `DAIMON_RELAY_URL`. Sin ella, nada cambia.
pub fn spawn_if_configured(daimon_root: &Path) {
    let Some(relay_url) = std::env::var("DAIMON_RELAY_URL")
        .ok()
        .filter(|u| !u.trim().is_empty())
    else {
        return;
    };
    let dir = data_dir(std::env::var("DAIMON_DATA_DIR").ok(), daimon_root);
    let identity = match load_or_create_identity(&dir) {
        Ok(identity) => identity,
        Err(err) => {
            eprintln!(
                "[WARN] relevo apagado: no se pudo leer ni crear {}/relay/identity.json: {err}",
                dir.display()
            );
            return;
        }
    };
    let door = door_url(
        std::env::var("DAIMON_PHONE_BIND").ok(),
        std::env::var("DAIMON_PHONE_PORT").ok(),
    );
    tokio::spawn(async move {
        wait_until_allowed(&dir, ALLOWED_EVERY).await;
        println!(
            "Relevo: PC {} saliendo a {relay_url}",
            identity.identity.pc_id
        );
        run_client(ClientConfig {
            relay_url,
            identity,
            door_url: door,
            max_backoff: MAX_BACKOFF,
            idle_timeout: IDLE_TIMEOUT,
        })
        .await;
    });
}

/// Espera a que la persona quiera usar el teléfono: el host de Python deja `<datos>/relay/enabled` al pedir el
/// primer QR, o al arrancar si ya hay un teléfono enlazado. Antes de eso esta PC no se conecta a ningún lado.
async fn wait_until_allowed(dir: &Path, every: Duration) {
    let mark = dir.join("relay").join("enabled");
    while !mark.exists() {
        tokio::time::sleep(every).await;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn no_sale_al_relevo_hasta_que_se_lo_deja() {
        let dir = std::env::temp_dir().join(format!("daimon-relay-{}", std::process::id()));
        // Lo que haya quedado de una corrida cortada tendría el permiso ya puesto.
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let every = Duration::from_millis(5);
        let early =
            tokio::time::timeout(Duration::from_millis(60), wait_until_allowed(&dir, every));
        assert!(early.await.is_err(), "salió sin permiso");
        std::fs::create_dir(dir.join("relay")).unwrap();
        std::fs::write(dir.join("relay/enabled"), "").unwrap();
        let after = tokio::time::timeout(Duration::from_secs(2), wait_until_allowed(&dir, every));
        assert!(after.await.is_ok(), "no salió con permiso");
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn la_puerta_es_donde_escucha() {
        assert_eq!(door_url(None, None), "http://127.0.0.1:8190");
        assert_eq!(
            door_url(Some("0.0.0.0".into()), Some("8195".into())),
            "http://127.0.0.1:8195"
        );
        assert_eq!(
            door_url(Some("100.64.0.10".into()), Some("8195".into())),
            "http://100.64.0.10:8195"
        );
        assert_eq!(
            door_url(Some("fd7a::1".into()), None),
            "http://[fd7a::1]:8190"
        );
    }

    #[test]
    fn la_carpeta_es_la_del_lanzador_o_la_del_repo() {
        let root = Path::new("/repo");
        assert_eq!(
            data_dir(Some("/datos".into()), root),
            PathBuf::from("/datos")
        );
        assert_eq!(
            data_dir(Some("  ".into()), root),
            PathBuf::from("/repo/.daimon-runtime")
        );
        assert_eq!(data_dir(None, root), PathBuf::from("/repo/.daimon-runtime"));
    }
}
