"""El encierro de los comandos del agente: sin red y sin ver las claves de la persona.

`run_command` confina los argumentos al worktree (`workspace_policy`), pero
`pytest`, `pnpm test` o `cargo test` ejecutan código que el propio agente escribió,
con los permisos de la persona. Sin encierro ese código podía:

- **Hablarle al host.** El host acepta sin clave a los procesos locales que no
  mandan `Origin` (`auth_middleware.py`), así que podía aprobar lo que el agente
  pidió, o cualquier otra cosa de la API.
- **Leer las claves** (las conexiones de proveedor, la sesión de GitHub, SSH) e
  imprimirlas en la salida, que vuelve al contexto del modelo, quizás de nube.

El encierro usa bubblewrap (`bwrap`, en Linux): una red propia sin nada (ni
siquiera el 127.0.0.1 de afuera), el sistema de sólo lectura, las carpetas de
claves tapadas con una vacía, `/tmp` y `~/.cache` propios, y el worktree como
única carpeta donde se escribe de verdad (ninguna, para el revisor).

La carpeta personal lleva una capa descartable: los tests pueden escribir ahí
(WCP crea `~/.wcp` y con la carpeta de sólo lectura no corría ni un test), pero
lo escrito se tira al salir. Leer no cambia: lo mismo de antes, menos las claves.

El paso que prepara el entorno de pruebas (`test_env.py`) es el único que pide
red y escribe además en sus carpetas (el entorno y la caché del instalador).

`DAIMON_AGENT_SANDBOX`:
- `auto` (por defecto): encierra si hay bubblewrap; si no, corre como antes y lo
  dice una vez en el log.
- `required`: sin bubblewrap, el comando no corre.
- `off`: sin encierro (para diagnosticar; no dejarlo así).
"""

from __future__ import annotations

import logging
import os
import re
import shutil
import subprocess
import sys
from pathlib import Path

from ..config import default_config_path
from ..paths import DAIMON_ROOT
from ..procesos import is_windows

logger = logging.getLogger(__name__)

SANDBOX_ENV = "DAIMON_AGENT_SANDBOX"

#: Lo que guarda la ventana (la sesión abierta): corrida desde el clon e instalada con el .deb.
WINDOW_PROFILES = ("com.daimon.desktop", "soy.daimon.app")
_warned = False


class SandboxUnavailable(RuntimeError):
    """Se pidió el encierro (`required`) y esta máquina no lo tiene."""


def _kernel_db_paths() -> list[Path]:
    """La base del kernel (y su WAL y memoria compartida): guarda el cuerpo de los correos propuestos.

    Import perezoso: el paquete del kernel carga el store entero y este módulo se importa antes.
    """
    from ..agent_kernel._base import default_kernel_path

    base = default_kernel_path()
    return [base, Path(f"{base}-wal"), Path(f"{base}-shm")]


def _data_dir_paths() -> list[Path]:
    """La carpeta de datos de la persona, entera: chats, bots, proyectos, teléfono, historial.

    Sólo cuando vive fuera del clon. Con los datos adentro (`.daimon-runtime`) ahí mismo están las
    copias de trabajo de los agentes: taparla entera les taparía su propio worktree, y de sus datos
    se tapa la base del kernel, como siempre.
    """
    from ..paths import DAIMON_RUNTIME, data_dir

    carpeta = data_dir()
    if DAIMON_RUNTIME.resolve().is_relative_to(carpeta.resolve()):
        return []
    return [carpeta]


#: Archivos que guardan claves: el agente no los lee (ni `file_read`, ni `grep_search`, ni `cat`, ni el
#: código que corre adentro del encierro). Para conectar una API, `conectar_proveedor` los lee del lado
#: del host y la clave no llega al modelo (14/12: buscando «aimlapi», la búsqueda le mostró la clave).
_SECRET_NAME = re.compile(
    r"(api[_-]?key|apikey|secret|credential|passw|\.pem$|\.key$|\.p12$|\.pfx$|\.jks$|^id_(rsa|ed25519|ecdsa)$"
    r"|^\.env$|^\.env\.|^\.netrc$|^\.npmrc$|^\.pgpass$|^\.git-credentials$)",
    re.IGNORECASE,
)
_NOT_SECRET = re.compile(r"\.(example|sample|template|dist)$|\.(py|ts|tsx|js|md|rs)$", re.IGNORECASE)
#: Carpetas que no se recorren buscando claves: dependencias y artefactos, enormes y ajenos.
_SKIP_DIRS = frozenset({".git", "node_modules", ".venv", "venv", "target", "dist", "build", "__pycache__", ".cache"})
#: Tope del recorrido: un worktree gigante no puede demorar cada comando.
MAX_SCANNED_ENTRIES = 20000


def is_secret_file(path: Path) -> bool:
    """Si el nombre dice que guarda una clave (`.env`, `*apikey*`, `*.pem`…); el código y los ejemplos no."""
    name = path.name
    return bool(_SECRET_NAME.search(name)) and not _NOT_SECRET.search(name)


def secret_files_in(root: Path) -> list[Path]:
    """Los archivos de claves dentro del worktree (un `.env` del proyecto, `apikey.txt`…).

    `run_command` ya rechaza `cat .env`, pero `python x.py` o `pytest` corren código que puede
    abrirlo: dentro del encierro se tapan con un archivo vacío.
    """
    found: list[Path] = []
    seen = 0
    for current, dirs, files in os.walk(root):
        dirs[:] = [d for d in dirs if d not in _SKIP_DIRS]
        seen += len(dirs) + len(files)
        found += [Path(current) / f for f in files if is_secret_file(Path(f))]
        if seen > MAX_SCANNED_ENTRIES:
            logger.warning("encierro: el worktree %s es enorme; se taparon las claves de lo recorrido", root)
            break
    return found


def _windows_paths(config: Path) -> list[Path]:
    """La sesión de la ventana y la de GitHub, donde las guarda Windows."""
    if not is_windows():
        return []
    local = Path(os.environ.get("LOCALAPPDATA") or Path.home() / "AppData" / "Local")
    return [*(local / window for window in WINDOW_PROFILES), config / "GitHub CLI"]


def secret_paths() -> list[Path]:
    """Lo que el agente no tiene por qué ver: claves, sesiones, llaves y datos de la persona."""
    home = Path.home()
    config = Path(os.environ.get("APPDATA") or home / ".config")
    return [
        *_kernel_db_paths(),
        *_data_dir_paths(),
        default_config_path().parent,  # conexiones de proveedor, host.json, la llave de las aprobaciones
        config / "daimon",
        home / ".config" / "daimon",
        home / ".local" / "share" / "daimon",  # cuentas locales
        *(home / ".local" / "share" / window for window in WINDOW_PROFILES),
        home / ".config" / "gh",  # la sesión de GitHub
        *_windows_paths(config),
        home / ".ssh",
        home / ".gnupg",
        home / ".aws",
        home / ".git-credentials",
        home / ".netrc",
        home / ".docker" / "config.json",
        home / ".claude.json",
        DAIMON_ROOT / ".env",
        DAIMON_ROOT / "services" / "host" / ".env",
    ]


def sandbox_prefix(
    root: Path,
    *,
    allow_writes: bool,
    network: bool = False,
    writable: tuple[Path, ...] = (),
    chdir: Path | None = None,
    hidden: tuple[Path, ...] = (),
) -> list[str]:
    """Lo que va antes del comando para encerrarlo; vacío si no se encierra.

    Args:
        root: El worktree; la única carpeta donde se escribe (si `allow_writes`).
        allow_writes: False para el revisor: ni en su worktree.
        network: Sólo para preparar el entorno de pruebas (bajar dependencias).
        writable: Carpetas extra donde se escribe de verdad (el entorno, la caché
            del instalador). Se crean si no existen.
        chdir: Dónde arranca el comando, dentro de `root` (la carpeta de un subproyecto de un
            monorepo). Por defecto, `root`.
        hidden: Más rutas que el comando no tiene por qué ver, además de `secret_paths()` (la
            consola de Claude Code no ve la carpeta del propio programa, donde está su sesión).

    Raises:
        SandboxUnavailable: `DAIMON_AGENT_SANDBOX=required` y no hay bubblewrap, o está y el sistema no lo deja encerrar.
    """
    global _warned
    mode = os.environ.get(SANDBOX_ENV, "auto").strip().lower()
    if mode == "off":
        return []
    bwrap = shutil.which("bwrap") if sys.platform == "linux" else None
    if bwrap is None:
        if mode == "required":
            raise SandboxUnavailable("los comandos del agente piden encierro y esta máquina no tiene bubblewrap")
        if not _warned:
            logger.warning("comandos del agente SIN encierro: instalá bubblewrap (bwrap) para cerrarles la red")
            _warned = True
        return []

    if not _can_enclose(bwrap):
        raise SandboxUnavailable(
            "este sistema no deja encerrar los comandos del agente, y sin encierro no corren. En Ubuntu 24.04 se habilita con: "
            "sudo cp /usr/share/apparmor/extra-profiles/bwrap-userns-restrict /etc/apparmor.d/ && sudo systemctl reload apparmor"
        )

    home = Path.home()
    workdir = str(root.resolve())
    args = [
        bwrap,
        # Procesos propios: si se mata a bwrap (plazo vencido, corrida cancelada),
        # muere todo lo de adentro. Sin esto, el hijo quedaba huérfano y vivo.
        "--unshare-pid",
        "--die-with-parent",
        "--new-session",
        "--ro-bind",
        "/",
        "/",
        "--dev",
        "/dev",
        "--proc",
        "/proc",
        "--tmpfs",
        "/tmp",
    ]
    if not network:
        args.insert(1, "--unshare-net")  # una red propia, vacía: ni el host ni internet
    if home.is_dir():
        # Lo que escriba en la carpeta personal va a una capa que se tira al salir.
        if _supports_tmp_overlay(bwrap):
            args += ["--overlay-src", str(home), "--tmp-overlay", str(home)]
        else:
            args += _disposable_home(home)
    if (home / ".cache").is_dir():
        args += ["--tmpfs", str(home / ".cache")]
    masks: list[str] = []
    covered = [p for p in (*secret_paths(), *hidden) if p.is_dir()]
    # Las claves del worktree, salvo las que ya quedan adentro de una carpeta tapada entera: montar el
    # archivo vacío ahí lo haría aparecer en una carpeta que tiene que verse vacía.
    inner = [f for f in secret_files_in(root) if not any(f.is_relative_to(d) for d in covered)]
    for secret in (*secret_paths(), *hidden, *inner):
        if secret.is_dir():
            masks += ["--tmpfs", str(secret)]
        elif secret.exists():
            masks += ["--ro-bind", str(_empty_file()), str(secret)]
    for extra in writable:
        extra.mkdir(parents=True, exist_ok=True)
        args += ["--bind", str(extra.resolve()), str(extra.resolve())]
    # El worktree va antes que las máscaras. Bwrap aplica en orden y lo último manda: si una
    # clave vive dentro del worktree (el repo de Daimon mismo, o su .daimon-runtime), el bind
    # la destapaba. Con las máscaras después, queda tapada aunque esté adentro.
    args += ["--bind" if allow_writes else "--ro-bind", workdir, workdir]
    args += masks
    args += ["--chdir", str(chdir.resolve()) if chdir is not None else workdir, "--"]
    return args


#: Donde los programas crean su carpeta: se arman de nuevo, con lo que ya había adentro.
_SHARED_DIRS = (".config", ".local", ".local/share", ".local/state")


def _disposable_home(home: Path) -> list[str]:
    """La carpeta personal descartable sin `--tmp-overlay` (el bubblewrap 0.9 de Ubuntu 24.04).

    Una carpeta vacía en memoria con lo de la persona montado encima, de sólo lectura. Lo nuevo se
    puede crear y se tira al salir. A diferencia de la capa, lo que ya existía no se puede pisar.
    """
    real = home.resolve()
    shared = [home / name for name in _SHARED_DIRS if (home / name).is_dir()]
    # Una llevada a otro lado con un enlace se deja como enlace: no se monta a través de él.
    rebuilt = [home, *(folder for folder in shared if folder.resolve() == real / folder.relative_to(home))]
    args = ["--tmpfs", str(home)]
    for folder in rebuilt:
        try:
            entries = sorted(folder.iterdir())
        except OSError:
            logger.warning("encierro: no se pudo leer %s; los comandos del agente la ven vacía", folder, exc_info=True)
            continue
        for entry in entries:
            if entry.is_symlink():
                args += ["--symlink", os.readlink(entry), str(entry)]
            elif entry not in rebuilt:
                # `-try`: puede irse entre que se lista y se monta.
                args += ["--ro-bind-try", str(entry), str(entry)]
            else:
                args += ["--dir", str(entry)]
    return args


def _empty_file() -> Path:
    """Un archivo vacío para tapar claves: `/dev/null` en una carpeta `nodev` daba «permiso denegado»,
    y un test del proyecto que abre su `.env` se caía en vez de leerlo vacío."""
    import tempfile

    empty = Path(tempfile.gettempdir()) / f"daimon-encierro-vacio-{os.getuid() if hasattr(os, 'getuid') else 0}"
    if not empty.is_file() or empty.stat().st_size:
        empty.unlink(missing_ok=True)
        empty.touch(mode=0o444)
    return empty


_enclosing: set[str] = set()


def _can_enclose(bwrap: str) -> bool:
    """Ubuntu 24.04 trae bubblewrap y le prohíbe crear el encierro: cada comando moría con un error de namespaces.
    Sólo se recuerda el sí, así al habilitarlo no hace falta reiniciar."""
    if bwrap not in _enclosing:
        try:
            probe = [bwrap, "--unshare-pid", "--unshare-net", "--ro-bind", "/", "/", "--", "true"]
            done = subprocess.run(probe, capture_output=True, timeout=5, check=False)
        except (OSError, subprocess.SubprocessError):
            return False
        if done.returncode != 0:
            return False
        _enclosing.add(bwrap)
    return True


_overlay_support: dict[str, bool] = {}


def _supports_tmp_overlay(bwrap: str) -> bool:
    """`--tmp-overlay` llegó en bubblewrap 0.11; sin él, la arma `_disposable_home`."""
    if bwrap not in _overlay_support:
        try:
            help_text = subprocess.run([bwrap, "--help"], capture_output=True, text=True, timeout=5).stdout
        except (OSError, subprocess.SubprocessError):
            help_text = ""
        _overlay_support[bwrap] = "--tmp-overlay" in help_text
    return _overlay_support[bwrap]
