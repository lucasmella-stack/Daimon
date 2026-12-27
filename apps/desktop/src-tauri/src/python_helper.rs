//! Los ayudantes de Python (captura de pantalla, olvido del permiso, atajos, estela): un solo
//! dueño de cómo se lanzan. Antes cada módulo tenía su copia de la ruta y de los argumentos.

use std::process::Command;

/// El Python del sistema, por ruta fija: es el que trae PyGObject. Uno que aparezca antes en el
/// PATH (un entorno virtual, `~/.local/bin`) no lo trae, o no es el que uno cree.
pub const PYTHON: &str = "/usr/bin/python3";

/// Un ayudante embebido, listo para sumarle argumentos y lanzar.
pub fn command(script: &str) -> Command {
    let mut helper = Command::new(PYTHON);
    // `-I` y el directorio: ver el test.
    helper.arg("-I").arg("-c").arg(script).current_dir("/");
    helper
}

#[cfg(test)]
mod tests {
    use super::{command, PYTHON};

    /// `-I`: modo aislado. Con `-c`, Python importa primero desde el directorio de trabajo: un
    /// `base64.py` o un `gi/` ahí correría como la persona. Por eso también el directorio `/`.
    #[test]
    fn every_helper_runs_isolated_from_the_root() {
        let helper = command("print(1)");
        assert_eq!(helper.get_program(), PYTHON);
        let args: Vec<_> = helper.get_args().map(|arg| arg.to_string_lossy().into_owned()).collect();
        assert_eq!(args, ["-I", "-c", "print(1)"]);
        assert_eq!(helper.get_current_dir(), Some(std::path::Path::new("/")));
    }
}
