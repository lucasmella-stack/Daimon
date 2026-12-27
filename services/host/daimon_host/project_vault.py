"""La bóveda de cada proyecto: las claves que su código espera como variables (STRIPE_KEY, DATABASE_URL).

La persona las escribe una vez en la app y quedan cifradas (la misma bóveda que el correo, AES-GCM,
`project-vault.json/.key`). Quién ve qué:

- **La Terminal de la persona** las recibe como variables al abrirse en la carpeta del proyecto, y con
  ella todo lo que corra ahí: también un `claude` abierto a mano.
- **La app** lista los nombres. El valor entra y no vuelve a salir: ninguna ruta lo devuelve.
- **El agente** conoce los nombres y puede pedir una que falte, pero no el valor: sus comandos corren
  encerrados, sin red (la clave casi no le serviría), y lo que imprimen vuelve a un modelo que puede
  ser de la nube. Tapar la salida no alcanza: `base64` o darla vuelta ya la dejan pasar.

`python -m daimon_host.project_vault <carpeta>` escribe las variables en la salida, separadas con NUL.
Lo corre host-rs al abrir una terminal: así el valor no pasa por una ruta HTTP, que cualquier programa
de esta compu podría pedir.
"""

from __future__ import annotations

import hashlib
import json
import re
import sys
import threading
from pathlib import Path

from .config import default_config_path
from .paths import DAIMON_ROOT

MAX_KEYS = 60
MAX_VALUE = 16_000
_NAME = re.compile(r"[A-Za-z_][A-Za-z0-9_]{0,99}")
#: Cambian cómo arranca cualquier programa: como «clave» sólo sirven para romper la Terminal, o para
#: que un agente convenza a la persona de cargar algo que ejecuta código.
_RESERVED = frozenset({
    "PATH", "HOME", "SHELL", "USER", "PWD", "TERM", "IFS", "ENV", "BASH_ENV", "ZDOTDIR", "PROMPT_COMMAND",
    "PS1", "PYTHONPATH", "PYTHONSTARTUP", "PYTHONHOME", "NODE_OPTIONS", "NODE_PATH", "PERL5LIB", "PERL5OPT",
    "RUBYOPT", "RUBYLIB", "JAVA_TOOL_OPTIONS", "GIT_SSH", "GIT_SSH_COMMAND", "GIT_ASKPASS", "SSH_ASKPASS", "GIT_EXEC_PATH",
    "GIT_EDITOR", "GIT_PAGER", "GIT_EXTERNAL_DIFF", "SHELLOPTS", "BASHOPTS", "EDITOR", "VISUAL", "PAGER", "BROWSER",
})  # fmt: skip


class ProjectVaultError(ValueError):
    """Un dato que no se puede guardar. El texto va a la pantalla tal cual."""


def valid_name(name: object) -> str:
    if not isinstance(name, str) or not _NAME.fullmatch(name.strip()):
        raise ProjectVaultError("El nombre va como una variable: letras, números y guion bajo, por ejemplo STRIPE_KEY.")
    clean = name.strip()
    if clean.upper() in _RESERVED or clean.upper().startswith(("LD_", "DYLD_", "GIT_CONFIG")):
        raise ProjectVaultError(f"{clean} es una variable del sistema: usá otro nombre.")
    return clean


def project_folder(workspace: str) -> Path:
    """La carpeta real de un proyecto del Editor, que es lo que identifica a su bóveda.

    Vacío es Daimon mismo; relativa, un repo clonado adentro; absoluta, una carpeta de la persona.
    """
    if workspace.startswith("local:"):
        raise ProjectVaultError("Esta carpeta está abierta desde el navegador: no tiene bóveda.")
    folder = (DAIMON_ROOT / workspace).resolve()
    if not Path(workspace).is_absolute() and not folder.is_relative_to(DAIMON_ROOT.resolve()):
        raise ProjectVaultError("Esa carpeta queda fuera de Daimon.")
    if not folder.is_dir():
        raise ProjectVaultError("No existe la carpeta del proyecto.")
    return folder


class ProjectVault:
    def __init__(self, config_path: Path | None = None) -> None:
        from .mail.vault import MailVault

        base = config_path or default_config_path()
        self._vault = MailVault(base.with_name("project-vault.json"), base.with_name("project-vault.key"))
        self._lock = threading.Lock()

    @staticmethod
    def _account(folder: Path) -> str:
        # La bóveda de correo pasa sus nombres a minúsculas: dos carpetas que sólo difieren en eso
        # compartirían claves.
        return hashlib.sha256(str(folder).encode()).hexdigest()

    def values(self, folder: Path) -> dict[str, str]:
        """Los valores. Sólo para la Terminal de la persona: no los devuelvas por una ruta ni a un agente."""
        try:
            return dict(json.loads(self._vault.refresh_token(self._account(folder)))["keys"])
        except KeyError:
            return {}

    def names(self, folder: Path) -> list[str]:
        return sorted(self.values(folder))

    def put(self, folder: Path, name: object, value: object) -> str:
        clean = valid_name(name)
        if not isinstance(value, str) or not value.strip() or len(value) > MAX_VALUE or "\0" in value:
            raise ProjectVaultError(f"La clave tiene que ser texto, de hasta {MAX_VALUE} caracteres.")
        with self._lock:
            keys = self.values(folder)
            if clean not in keys and len(keys) >= MAX_KEYS:
                raise ProjectVaultError(f"La bóveda de un proyecto guarda hasta {MAX_KEYS} claves.")
            # Un pegado trae casi siempre el salto de línea de más; adentro (un certificado) sí cuenta.
            keys[clean] = value.strip("\r\n")
            self._vault.put_account(self._account(folder), json.dumps({"keys": keys}))
        return clean

    def delete(self, folder: Path, name: str) -> bool:
        with self._lock:
            keys = self.values(folder)
            if keys.pop(name, None) is None:
                return False
            if keys:
                self._vault.put_account(self._account(folder), json.dumps({"keys": keys}))
            else:
                self._vault.delete_account(self._account(folder))
            return True


def main(argv: list[str]) -> int:
    from .mail.vault import VaultLocked

    if len(argv) != 1:
        print("uso: python -m daimon_host.project_vault <carpeta>", file=sys.stderr)
        return 2
    try:
        values = ProjectVault().values(Path(argv[0]).resolve())
    except VaultLocked as exc:
        print(exc, file=sys.stderr)
        return 1
    sys.stdout.buffer.write(b"".join(f"{name}={value}\0".encode() for name, value in values.items()))
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
