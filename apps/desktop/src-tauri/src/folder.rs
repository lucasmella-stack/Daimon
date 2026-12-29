//! Elegir una carpeta del ordenador con el diálogo nativo del sistema.
//! WebKitGTK no implementa `showDirectoryPicker`, y aunque lo hiciera el host
//! necesita una RUTA (no un handle del navegador) para trabajar sobre ella.

use std::path::PathBuf;
use std::time::{Duration, Instant};

/// Bajo este umbral, un `None` de `rfd` se interpreta como "no hay portal /
/// diálogo disponible" en vez de "la persona canceló": cancelar a mano tarda
/// al menos el tiempo de mirar la pantalla y clickear; un portal ausente
/// (falta `xdg-desktop-portal`, sesión sin backend de archivos) devuelve
/// `None` casi al instante.
const NO_PORTAL_THRESHOLD: Duration = Duration::from_millis(200);

/// Dónde se abre el diálogo. GTK recuerda por su cuenta la última carpeta
/// visitada y, si ya no existe (se movió a la papelera), abre con un error
/// "No se pudo encontrar «…»" encima del selector. Fijar SIEMPRE una carpeta
/// inicial que exista evita esa memoria rota: la última elegida si sigue ahí,
/// si no la carpeta personal, y si no hay ninguna se deja decidir a GTK.
pub fn starting_dir(candidate: Option<&str>, home: Option<PathBuf>) -> Option<PathBuf> {
    if let Some(raw) = candidate {
        let path = PathBuf::from(raw.trim());
        if !raw.trim().is_empty() && path.is_absolute() && path.is_dir() {
            return Some(path);
        }
    }
    home.filter(|path| path.is_dir())
}

/// Devuelve la ruta absoluta elegida, o `None` si la persona canceló.
/// `start_in`: carpeta donde abrir (la última elegida); se ignora si no existe.
#[tauri::command]
pub async fn pick_folder(title: Option<String>, start_in: Option<String>) -> Result<Option<String>, String> {
    let mut dialog = rfd::AsyncFileDialog::new().set_title(title.unwrap_or_else(|| "Elegí una carpeta".into()));
    let home = std::env::var_os("HOME").or_else(|| std::env::var_os("USERPROFILE"));
    if let Some(dir) = starting_dir(start_in.as_deref(), home.map(PathBuf::from)) {
        dialog = dialog.set_directory(dir);
    }
    let started = Instant::now();
    let picked: Option<PathBuf> = dialog.pick_folder().await.map(|handle| handle.path().to_path_buf());
    match picked {
        Some(path) => {
            let text = path.to_str().ok_or("La ruta contiene caracteres no representables")?.to_string();
            Ok(Some(text))
        }
        None if started.elapsed() < NO_PORTAL_THRESHOLD => Err(
            "No se pudo abrir el diálogo de carpetas del sistema (¿falta xdg-desktop-portal?)".into(),
        ),
        None => Ok(None),
    }
}

#[cfg(test)]
mod tests {
    use super::starting_dir;
    use std::path::PathBuf;

    #[test]
    fn the_last_folder_wins_while_it_still_exists() {
        let dir = std::env::temp_dir();
        let home = Some(PathBuf::from("/definitely/not/here"));
        assert_eq!(starting_dir(Some(dir.to_str().unwrap()), home), Some(dir));
    }

    #[test]
    fn a_vanished_folder_falls_back_to_home() {
        let home = std::env::temp_dir();
        assert_eq!(
            starting_dir(Some("/home/ana/Documentos/Mi tienda"), Some(home.clone())),
            Some(home)
        );
    }

    #[test]
    fn relative_or_blank_candidates_never_count() {
        let home = std::env::temp_dir();
        assert_eq!(starting_dir(Some("repos/daimon"), Some(home.clone())), Some(home.clone()));
        assert_eq!(starting_dir(Some("   "), Some(home.clone())), Some(home));
    }

    #[test]
    fn without_anything_valid_gtk_decides() {
        assert_eq!(starting_dir(None, Some(PathBuf::from("/nope"))), None);
        assert_eq!(starting_dir(Some("/nope/either"), None), None);
    }
}
