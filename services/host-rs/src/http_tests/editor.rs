//! Superficie de editor/terminal.
//!
//! Contrato de seguridad:
//! - `GET /v1/editor/read` y `POST /v1/editor/write` están enjaulados en
//!   `daimon_root`. `Path::starts_with` es LÉXICO y NO colapsa `..`, así que los
//!   handlers usan `resolve_within_root`, que rechaza cualquier componente
//!   `..`/absoluto/prefijo. Un path rechazado devuelve 403 y NUNCA contenido de
//!   afuera de la raíz; un write rechazado no crea archivo.
//! - `POST /v1/editor/terminal` es un runner de comandos arbitrarios a
//!   propósito (es la terminal del editor local); el contrato es el techo de 30s,
//!   clampeado para que un request pueda acortar la ventana pero nunca estirarla.

use std::path::Path;

use axum::http::StatusCode;
use serde_json::json;

use super::{rooted_state, send};

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn read_rejects_path_traversal_variants() {
    // Backslash and mixed-separator variants; the encoded one is decoded by the
    // Query extractor before it reaches the handler.
    let evil = [
        "/v1/editor/read?path=../outside_secret.env",
        "/v1/editor/read?path=..%2f..%2f.env",
        "/v1/editor/read?path=..%5c..%5c.env",
        "/v1/editor/read?path=foo/../../outside_secret.env",
    ];
    for uri in evil {
        let (status, body) = send(rooted_state().0, "GET", uri, None).await;
        assert!(
            status == StatusCode::FORBIDDEN || status == StatusCode::NOT_FOUND,
            "traversal {uri} not rejected: {status}"
        );
        assert!(
            !body.to_string().contains("leaked"),
            "traversal {uri} leaked outside content"
        );
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn read_rejects_absolute_path_outside_root() {
    let (state, _root, secret) = rooted_state();
    let uri = format!(
        "/v1/editor/read?path={}",
        secret.to_string_lossy().replace('\\', "%5c")
    );
    let (status, body) = send(state, "GET", &uri, None).await;
    assert!(
        status == StatusCode::FORBIDDEN || status == StatusCode::NOT_FOUND,
        "absolute path served: {status}"
    );
    assert!(!body.to_string().contains("leaked"));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn read_serves_legit_in_root_file() {
    let (state, root, _secret) = rooted_state();
    std::fs::write(root.join("hello.txt"), "hi there").unwrap();
    let (status, body) = send(state, "GET", "/v1/editor/read?path=hello.txt", None).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["content"], "hi there");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn read_invalid_utf8_does_not_500() {
    let (state, root, _secret) = rooted_state();
    // BOM + invalid bytes + a valid tail: lossy decode must keep it a 200.
    std::fs::write(root.join("bin.dat"), b"\xef\xbb\xbf\xff\xfevalid_tail").unwrap();
    let (status, body) = send(state, "GET", "/v1/editor/read?path=bin.dat", None).await;
    assert_eq!(status, StatusCode::OK);
    assert!(body["content"].as_str().unwrap().contains("valid_tail"));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn write_rejects_traversal_and_creates_no_file() {
    let (state, root, _secret) = rooted_state();
    let body = json!({ "path": "../pwned.txt", "content": "pwned" });
    let (status, _resp) = send(state, "POST", "/v1/editor/write", Some(body)).await;
    assert_eq!(status, StatusCode::FORBIDDEN);
    // The lexical target one level up must not exist.
    assert!(
        !root.parent().unwrap().join("pwned.txt").exists(),
        "rejected write escaped the jail"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn write_serves_legit_in_root_file() {
    let (state, root, _secret) = rooted_state();
    let body = json!({ "path": "sub/dir/note.txt", "content": "ok" });
    let (status, resp) = send(state, "POST", "/v1/editor/write", Some(body)).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(resp["ok"], true);
    assert_eq!(
        std::fs::read_to_string(root.join("sub/dir/note.txt")).unwrap(),
        "ok"
    );
}

#[cfg(unix)]
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn symlink_escape_is_rejected_for_read_and_write() {
    use std::os::unix::fs::symlink;

    // `resolve_within_root` solo mira la ruta léxicamente, así que un symlink
    // dentro del root (`link -> base`, el padre) pasa el filtro pero el SO lo
    // sigue. Leer `link/outside_secret.env` filtraría el secreto de fuera y
    // escribir `link/…` escribiría fuera de la jaula.
    let (state, root, _secret) = rooted_state();
    let outside = root.parent().unwrap().to_path_buf();
    symlink(&outside, root.join("link")).unwrap();

    let (status, body) = send(
        state.clone(),
        "GET",
        "/v1/editor/read?path=link/outside_secret.env",
        None,
    )
    .await;
    assert_eq!(status, StatusCode::FORBIDDEN, "read siguió el symlink");
    assert!(
        !body.to_string().contains("leaked"),
        "read filtró el secreto"
    );

    let escaped = outside.join("pwned_symlink.txt");
    let body = json!({ "path": "link/pwned_symlink.txt", "content": "pwned" });
    let (status, _resp) = send(state.clone(), "POST", "/v1/editor/write", Some(body)).await;
    assert_eq!(status, StatusCode::FORBIDDEN, "write siguió el symlink");
    assert!(!escaped.exists(), "write escapó la jaula por el symlink");

    // Symlink colgante: el destino aún no existe, así que no se canonicaliza.
    let dangling = outside.join("pwned_dangling.txt");
    symlink(&dangling, root.join("dangling")).unwrap();
    let body = json!({ "path": "dangling", "content": "pwned" });
    let (status, _resp) = send(state, "POST", "/v1/editor/write", Some(body)).await;
    assert_eq!(
        status,
        StatusCode::FORBIDDEN,
        "write siguió el symlink colgante"
    );
    assert!(
        !dangling.exists(),
        "write escapó la jaula por el symlink colgante"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn files_lists_the_tree_and_skips_ignored_dirs() {
    let (state, root, _secret) = rooted_state();
    std::fs::write(root.join("visible.txt"), "x").unwrap();
    std::fs::create_dir_all(root.join("node_modules/pkg")).unwrap();
    std::fs::write(root.join("node_modules/pkg/index.js"), "x").unwrap();
    std::fs::create_dir_all(root.join(".venv-voice")).unwrap();

    let (status, body) = send(state, "GET", "/v1/editor/files", None).await;
    assert_eq!(status, StatusCode::OK);
    let names: Vec<&str> = body
        .as_array()
        .unwrap()
        .iter()
        .map(|n| n["name"].as_str().unwrap())
        .collect();
    assert!(names.contains(&"visible.txt"));
    // node_modules/target/.venv* son gigantes: si se cuelan, el árbol tarda
    // minutos y el editor se cuelga.
    assert!(
        !names.contains(&"node_modules"),
        "listó node_modules: {names:?}"
    );
    assert!(!names.contains(&".venv-voice"), "listó un venv: {names:?}");
}

#[cfg(unix)]
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn files_no_desciende_por_symlinks_fuera_del_root() {
    use std::os::unix::fs::symlink;

    // Issue #207: `get_file_tree` usaba `path.is_dir()` (que sigue el symlink)
    // y recursaba sin comprobar que siguiera bajo la raíz. Un `link -> fuera`
    // listaba el contenido de fuera de la jaula y, con `link -> /`, recorría
    // todo el sistema de ficheros.
    let (state, root, _secret) = rooted_state();
    let outside_dir = root.parent().unwrap().join("outside_dir");
    std::fs::create_dir_all(&outside_dir).unwrap();
    std::fs::write(
        outside_dir.join("outside_secret.env"),
        "SECRET_TOKEN=leaked",
    )
    .unwrap();
    symlink(&outside_dir, root.join("link")).unwrap();

    let (status, body) = send(state, "GET", "/v1/editor/files", None).await;
    assert_eq!(status, StatusCode::OK);
    assert!(
        !body.to_string().contains("outside_secret.env"),
        "GET /v1/editor/files listó fuera del root: {body}"
    );
    // El symlink puede aparecer como entrada, pero nunca como directorio con
    // hijos: descender por él es justo el fallo.
    if let Some(node) = body
        .as_array()
        .unwrap()
        .iter()
        .find(|n| n["name"] == "link")
    {
        assert!(
            node.get("children").is_none_or(|c| c.is_null()),
            "descendió por el symlink fuera del root: {node}"
        );
    }
}

#[test]
fn resolve_within_root_unit() {
    let root = Path::new("/srv/app");
    assert!(crate::editor::resolve_within_root(root, "src/main.rs").is_some());
    assert!(crate::editor::resolve_within_root(root, "./a/b").is_some());
    // Escapes are rejected.
    assert!(crate::editor::resolve_within_root(root, "../etc/passwd").is_none());
    assert!(crate::editor::resolve_within_root(root, "a/../../b").is_none());
    #[cfg(windows)]
    assert!(crate::editor::resolve_within_root(root, "C:\\Windows\\win.ini").is_none());
    #[cfg(not(windows))]
    assert!(crate::editor::resolve_within_root(root, "/etc/passwd").is_none());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn terminal_honors_short_timeout() {
    // A 60s sleep capped at 1s must return promptly via the timeout branch,
    // proving no command can hang the host past its (capped) window.
    let (state, _root, _secret) = rooted_state();
    let sleep_cmd = if cfg!(target_os = "windows") {
        "Start-Sleep -Seconds 60"
    } else {
        "sleep 60"
    };
    let body = json!({ "command": sleep_cmd, "timeout_secs": 1 });

    let start = std::time::Instant::now();
    let (status, resp) = send(state, "POST", "/v1/editor/terminal", Some(body)).await;
    let elapsed = start.elapsed();

    assert_eq!(status, StatusCode::OK);
    assert_eq!(resp["exit_code"], -1);
    assert!(
        resp["stderr"].as_str().unwrap().contains("tiempo límite"),
        "expected timeout message, got {}",
        resp["stderr"]
    );
    assert!(
        elapsed.as_secs() < 30,
        "timeout not enforced, took {elapsed:?}"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn terminal_rejects_an_empty_command() {
    let (state, _root, _secret) = rooted_state();
    let body = json!({ "command": "   " });
    let (status, resp) = send(state, "POST", "/v1/editor/terminal", Some(body)).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(resp["exit_code"], -1);
    assert_eq!(resp["stderr"], "Comando vacío");
}

#[cfg(unix)]
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn terminal_maps_signal_death_to_128_plus_signal() {
    // Issue #177: en Unix `ExitStatus::code()` devuelve None cuando el proceso
    // muere por señal, y el handler hacía `unwrap_or(0)`, así que `kill -9`
    // respondía exit_code 0 (éxito). La convención del shell es 128+señal:
    // SIGKILL(9) => 137.
    let (state, _root, _secret) = rooted_state();
    let body = json!({ "command": "kill -9 $$" });
    let (status, resp) = send(state, "POST", "/v1/editor/terminal", Some(body)).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(resp["exit_code"], 137);
}

#[cfg(unix)]
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn terminal_runs_in_the_session_folder() {
    // El panel Git del Editor corría `git status` en la raíz de Daimon aunque la sesión estuviera
    // en otra carpeta: mostraba (y commiteaba en) el repo equivocado. Con `cwd`, corre ahí.
    let (state, root, _secret) = rooted_state();
    let folder = root.join("proyecto");
    std::fs::create_dir_all(&folder).unwrap();
    let canonical = folder.canonicalize().unwrap();
    for cwd in [
        "proyecto".to_string(),
        folder.to_string_lossy().into_owned(),
    ] {
        let body = json!({ "command": "pwd", "cwd": cwd });
        let (status, resp) = send(state.clone(), "POST", "/v1/editor/terminal", Some(body)).await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(resp["exit_code"], 0, "{resp}");
        assert_eq!(
            resp["stdout"].as_str().unwrap().trim(),
            canonical.to_string_lossy()
        );
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn terminal_with_a_missing_folder_fails_instead_of_running_at_the_root() {
    let (state, root, _secret) = rooted_state();
    let marker = if cfg!(target_os = "windows") {
        "New-Item corrio.txt"
    } else {
        "touch corrio.txt"
    };
    let body = json!({ "command": marker, "cwd": "no-existe" });
    let (status, resp) = send(state, "POST", "/v1/editor/terminal", Some(body)).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(resp["exit_code"], -1);
    assert!(
        resp["stderr"].as_str().unwrap().contains("no-existe"),
        "{resp}"
    );
    assert!(
        !root.join("corrio.txt").exists(),
        "el comando corrió en la raíz"
    );
}
