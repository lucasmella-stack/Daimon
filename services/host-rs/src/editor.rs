use std::path::{Component, Path, PathBuf};

use axum::{
    Json,
    extract::{Query, State},
    http::StatusCode,
    response::IntoResponse,
};
use serde::{Deserialize, Serialize};

use crate::state::AppState;

#[derive(Deserialize)]
pub(crate) struct FileReadQuery {
    path: String,
}

#[derive(Deserialize)]
pub(crate) struct FileWriteRequest {
    path: String,
    content: String,
}

#[derive(Serialize)]
struct FileNode {
    name: String,
    path: String,
    #[serde(rename = "isDir")]
    is_dir: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    children: Option<Vec<FileNode>>,
}

const IGNORED_DIRS: [&str; 11] = [
    ".git",
    "node_modules",
    ".venv",
    "__pycache__",
    ".pytest_cache",
    ".daimon-runtime",
    "dist",
    "build",
    "target", // Rust build artifacts — services/host-rs/target alone is ~5GB
    ".mypy_cache",
    "ignoredBuiltDependencies",
];

/// Join `rel` under `root`, rejecting absolute paths and any `..` component.
///
/// `Path::starts_with` is purely lexical — it does NOT collapse `..`, so a
/// naive `root.join(rel).starts_with(root)` check passes for `../../x` while
/// the filesystem call escapes the jail. Rejecting `ParentDir`/`RootDir`/
/// `Prefix` components up front closes that hole for read AND write (write
/// must be guarded before `create_dir_all` runs).
pub(crate) fn resolve_within_root(root: &Path, rel: &str) -> Option<PathBuf> {
    let rel_path = Path::new(rel);
    for component in rel_path.components() {
        match component {
            Component::Normal(_) | Component::CurDir => {}
            Component::ParentDir | Component::RootDir | Component::Prefix(_) => return None,
        }
    }
    Some(root.join(rel_path))
}

/// Devuelve el ancestro existente más cercano (incluida la propia ruta) ya
/// canonicalizado, o `None` si ninguno existe.
///
/// `resolve_within_root` es puramente léxico, así que un symlink dentro del
/// root (`link -> /etc`) lo pasa pero el SO lo sigue al abrir el archivo. Para
/// write el destino puede no existir todavía (los dirs padre se crean después),
/// así que hay que canonicalizar el prefijo que sí está en disco.
fn nearest_existing_ancestor(path: &Path) -> Option<PathBuf> {
    let mut current = Some(path);
    while let Some(p) = current {
        if let Ok(canonical) = p.canonicalize() {
            return Some(canonical);
        }
        // Existe como entrada pero no se puede canonicalizar: symlink colgante.
        // Subir al padre lo daría por bueno y la escritura lo seguiría fuera.
        if p.symlink_metadata().is_ok() {
            return None;
        }
        current = p.parent();
    }
    None
}

fn get_file_tree(dir: &Path, root: &Path) -> Vec<FileNode> {
    let mut tree = Vec::new();
    let Ok(entries) = std::fs::read_dir(dir) else {
        return tree;
    };

    let mut sorted_entries: Vec<_> = entries.filter_map(Result::ok).collect();
    sorted_entries.sort_by(|a, b| {
        // `file_type()` no sigue symlinks, así que un enlace se ordena como
        // fichero igual que se lista más abajo.
        let a_is_dir = a.file_type().is_ok_and(|t| t.is_dir());
        let b_is_dir = b.file_type().is_ok_and(|t| t.is_dir());
        if a_is_dir != b_is_dir {
            b_is_dir.cmp(&a_is_dir)
        } else {
            a.file_name()
                .to_string_lossy()
                .to_lowercase()
                .cmp(&b.file_name().to_string_lossy().to_lowercase())
        }
    });

    for entry in sorted_entries {
        let file_name = entry.file_name().to_string_lossy().into_owned();
        // Skip named build/cache dirs, plus any virtualenv (.venv, .venv-voice, …).
        if IGNORED_DIRS.contains(&file_name.as_str()) || file_name.starts_with(".venv") {
            continue;
        }

        let path = entry.path();
        let rel_path = path
            .strip_prefix(root)
            .unwrap_or(&path)
            .to_string_lossy()
            .into_owned()
            .replace('\\', "/");
        // `file_type()` es `lstat`: NO sigue el symlink. Antes se usaba
        // `path.is_dir()`, así que un `link -> /` dentro del root se recorría
        // entero y listaba fuera de la jaula (issue #207). Los symlinks se
        // listan como entradas, pero nunca se desciende por ellos.
        let is_dir = entry.file_type().is_ok_and(|t| t.is_dir());

        let children = is_dir.then(|| get_file_tree(&path, root));
        tree.push(FileNode {
            name: file_name,
            path: rel_path,
            is_dir,
            children,
        });
    }
    tree
}

// GET /v1/editor/files
pub(crate) async fn list_files_handler(State(state): State<AppState>) -> impl IntoResponse {
    Json(get_file_tree(&state.daimon_root, &state.daimon_root))
}

// GET /v1/editor/read
pub(crate) async fn read_file_handler(
    State(state): State<AppState>,
    Query(query): Query<FileReadQuery>,
) -> Result<impl IntoResponse, (StatusCode, String)> {
    let Some(resolved) = resolve_within_root(&state.daimon_root, &query.path) else {
        return Err((StatusCode::FORBIDDEN, "Acceso denegado".to_string()));
    };
    // Canonicalizar el destino y exigir que siga colgando del root
    // canonicalizado cierra el escape por symlink que `resolve_within_root`
    // (léxico) no ve: `link -> /etc` pasaba el filtro y `read` abría fuera.
    let Ok(real) = resolved.canonicalize() else {
        return Err((StatusCode::NOT_FOUND, "Archivo no encontrado".to_string()));
    };
    let Ok(root) = state.daimon_root.canonicalize() else {
        return Err((StatusCode::FORBIDDEN, "Acceso denegado".to_string()));
    };
    if !real.starts_with(&root) {
        return Err((StatusCode::FORBIDDEN, "Acceso denegado".to_string()));
    }
    if !real.is_file() {
        return Err((StatusCode::NOT_FOUND, "Archivo no encontrado".to_string()));
    }

    // Lossy decode keeps binary/mixed-encoding files from turning into a 500:
    // the editor shows replacement chars instead.
    match std::fs::read(&real) {
        Ok(bytes) => Ok(Json(
            serde_json::json!({ "content": String::from_utf8_lossy(&bytes) }),
        )),
        Err(e) => Err((StatusCode::INTERNAL_SERVER_ERROR, format!("Error: {e}"))),
    }
}

// POST /v1/editor/write
pub(crate) async fn write_file_handler(
    State(state): State<AppState>,
    Json(req): Json<FileWriteRequest>,
) -> Result<impl IntoResponse, (StatusCode, String)> {
    let Some(resolved) = resolve_within_root(&state.daimon_root, &req.path) else {
        return Err((StatusCode::FORBIDDEN, "Acceso denegado".to_string()));
    };
    // El archivo destino puede no existir: canonicalizamos su ancestro
    // existente más cercano y exigimos que siga dentro del root, para que un
    // symlink intermedio (`link -> /etc`) no redirija la escritura fuera.
    let Ok(root) = state.daimon_root.canonicalize() else {
        return Err((StatusCode::FORBIDDEN, "Acceso denegado".to_string()));
    };
    match nearest_existing_ancestor(&resolved) {
        Some(ancestor) if ancestor.starts_with(&root) => {}
        _ => return Err((StatusCode::FORBIDDEN, "Acceso denegado".to_string())),
    }
    if let Some(parent) = resolved.parent() {
        let _ = std::fs::create_dir_all(parent);
    }

    match std::fs::write(&resolved, &req.content) {
        Ok(_) => Ok(Json(serde_json::json!({ "ok": true }))),
        Err(e) => Err((StatusCode::INTERNAL_SERVER_ERROR, format!("Error: {e}"))),
    }
}
