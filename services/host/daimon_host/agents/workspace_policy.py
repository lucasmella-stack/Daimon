"""Las reglas que decide la política antes de que una tool toque el sistema.

`workspace_tools.py` hace; este módulo decide. La separación nació de un
hallazgo del review de rama: `run_command` era la única tool que NO resolvía
sus rutas, así que con la allowlist por defecto (`cat`, `git diff`) un agente
de sólo lectura podía leer cualquier archivo del disco y escribir fuera del
worktree con `git diff --output=<ruta absoluta>`. La corrección —confinar cada
token que nombra una ruta— es demasiado material para dejarlo mezclado con las
implementaciones de las tools.

La invariante que sostiene: **ningún argumento de un comando puede nombrar algo
fuera de `root`**, y se comprueba con el MISMO `_resolve` que usan `file_read`,
`file_write`, `file_edit`, `list_dir` y `grep_search`. No hay una lista negra
de banderas peligrosas: una lista negra sólo cubre las que ya conocemos.
"""

from __future__ import annotations

import re
import shlex
from collections.abc import Callable
from pathlib import Path

from ..procesos import is_windows

# Tokens que sólo tienen sentido en una shell. `create_subprocess_exec` ya los
# hace inertes, pero un comando que los trae es señal de que el modelo quiso
# una shell: se rechaza con un motivo en vez de ejecutar algo distinto de lo
# que pidió. Se compara POR TOKEN, no por substring del texto crudo: `pytest -k
# "a>b"` es un patrón legítimo y con el chequeo viejo se rechazaba con un
# motivo que no explicaba nada.
_CHAINING_TOKENS = frozenset({";", "&", "&&", "|", "||"})
_REDIRECTION_STARTS = (">", "<")
_SUBSTITUTION_MARKERS = ("`", "$(")

# Opciones con las que un comando de la allowlist elige a qué archivo escribir.
# NO son la defensa contra el escape —de eso se ocupa el confinamiento de rutas,
# que es exhaustivo— sino la lectura de la intención: un agente con
# `allow_writes=False` no debe poder dirigir la salida a un archivo, ni siquiera
# adentro del worktree, porque ensuciaría el diff que está revisando.
_WRITING_OPTIONS = frozenset(
    {
        "-o",
        "--out",
        "--out-file",
        "--output",
        "--output-file",
        "--junitxml",
        "--junit-xml",
        "--log-file",
        "--result-log",
        "--report-file",
    }
)

# Separadores internos de un argumento que igual pueden esconder una ruta:
# `git show HEAD:src/x.py`, o un `--flag=a:/etc/passwd`.
_ARGUMENT_SEPARATORS = re.compile(r"[:,]")
#: `D:clave.txt` en Windows: un disco. Sin barra es «donde esté parado ese disco», nunca la raíz de la corrida.
_DRIVE = re.compile(r"[A-Za-z]:")


class WorkspaceToolError(RuntimeError):
    """Una ruta o un comando que la política no permite."""


def validate_command(
    command: str,
    *,
    allowlist: tuple[str, ...],
    resolve: Callable[[str], Path],
    allow_writes: bool,
) -> list[str]:
    """Tokeniza un comando y lo valida entero, o falla con un motivo.

    Args:
        command: La línea tal como la mandó el modelo.
        allowlist: Prefijos permitidos. Son configuración del operador, no
            entrada del modelo: los tokens que forman el prefijo se aceptan tal
            cual (por eso un prefijo puede nombrar un intérprete por ruta
            absoluta). Lo que se confina son los argumentos que vienen después.
        resolve: `WorkspaceTools._resolve`, que lanza si la ruta queda fuera de
            la raíz. Se recibe inyectado para que la política no necesite saber
            cuál es la raíz de esta ejecución.
        allow_writes: False para el agente revisor.

    Returns:
        Los tokens listos para `create_subprocess_exec`.

    Raises:
        WorkspaceToolError: Comando vacío, mal formado, fuera de la allowlist,
            con sintaxis de shell, con un argumento que nombra algo fuera de la
            raíz, o con una opción de escritura en un agente de sólo lectura.
    """
    tokens = _tokenize(command)
    arguments = _arguments_after_allowlisted_prefix(tokens, allowlist)
    for token in arguments:
        _reject_shell_syntax(token)
        if not allow_writes:
            _reject_writing_option(token)
        for candidate in _path_candidates(token):
            _require_inside_root(candidate, resolve)
    return tokens


def _tokenize(command: str) -> list[str]:
    """Parte la línea en tokens, o falla."""
    text = command.strip()
    if not text:
        raise WorkspaceToolError("`command` vacío")
    try:
        tokens = split_command(text)
    except ValueError as exc:
        raise WorkspaceToolError(f"comando mal formado: {exc}") from exc
    if not tokens:
        raise WorkspaceToolError("`command` vacío")
    return tokens


def split_command(text: str) -> list[str]:
    """`shlex.split`, salvo que en Windows la barra invertida separa carpetas: no escapa nada."""
    lexer = shlex.shlex(text, posix=True)
    lexer.whitespace_split = True
    lexer.commenters = ""
    if is_windows():
        lexer.escape = ""
    return list(lexer)


#: Entrada especial de la allowlist: `python <guion>.py [args]` con el guion dentro del workspace.
PYTHON_SCRIPT = "python <guion>.py"


def _is_script(token: str) -> bool:
    return token.endswith(".py") and not token.startswith("-")


def _arguments_after_allowlisted_prefix(tokens: list[str], allowlist: tuple[str, ...]) -> list[str]:
    """Los tokens que siguen al prefijo permitido, o `WorkspaceToolError`.

    Compara por tokens, no por substring: `git statusX` no pasa como
    `git status`.
    """
    for prefix in allowlist:
        if prefix == PYTHON_SCRIPT:
            # Un guion del workspace: el intérprete y un .py como primer argumento, que pasa por el
            # control de rutas como cualquier otro argumento. Nada de -c, -m ni -i.
            if tokens[0] in ("python", "python3") and len(tokens) > 1 and _is_script(tokens[1]):
                return tokens[1:]
            continue
        expected = split_command(prefix)
        if expected and tokens[: len(expected)] == expected:
            return tokens[len(expected) :]
    hint = _blocked_hint(tokens)
    raise WorkspaceToolError(
        f"comando bloqueado por la allowlist{f': {hint}' if hint else ''} (permitidos: {', '.join(allowlist)})"
    )


#: Qué hacer en vez de los comandos que más se piden y no se permiten (banco, 8/11: 128 de 225
#: corridas de Gemma chocaron con la lista, casi siempre por instalar o crear carpetas).
_INSTALLERS = {("npm", "install"), ("npm", "i"), ("npm", "ci"), ("pnpm", "install"), ("pnpm", "i"), ("pip", "install")}


def _blocked_hint(tokens: list[str]) -> str:
    """Una línea con la alternativa para un comando bloqueado conocido, o ""."""
    if tuple(tokens[:2]) in _INSTALLERS or tokens[:3] == ["uv", "pip", "install"]:
        return "no hace falta, las dependencias ya están instaladas (el entorno de pruebas se armó antes de empezar)"
    if tokens[:1] == ["mkdir"]:
        return "no hace falta, file_write crea las carpetas que falten"
    return ""


def _reject_shell_syntax(token: str) -> None:
    """Rechaza un token que sólo tendría sentido pasando por una shell."""
    if token in _CHAINING_TOKENS or token.startswith(_REDIRECTION_STARTS):
        raise WorkspaceToolError(f"el comando no puede encadenar ni redirigir: {token!r}")
    if any(marker in token for marker in _SUBSTITUTION_MARKERS):
        raise WorkspaceToolError(f"el comando no puede sustituir comandos: {token!r}")


def _reject_writing_option(token: str) -> None:
    """Rechaza `--output=...` y parientes cuando el agente es de sólo lectura."""
    option = token.split("=", 1)[0]
    if option in _WRITING_OPTIONS:
        raise WorkspaceToolError(f"este agente es de sólo lectura: {option} escribiría un archivo")


def _path_candidates(token: str) -> list[str]:
    """Los pedazos de un argumento que podrían nombrar una ruta.

    Un flag (`-q`, `--oneline`, `--`) no nombra ninguna; `--output=X` nombra a
    `X`; un argumento suelto (`src/add.py`, `HEAD~1`, `5`) se trata entero como
    candidato, porque distinguir "ruta" de "no ruta" sin ejecutar el comando no
    se puede. Que `5` o `HEAD~1` pasen por el resolvedor no cuesta nada: caen
    adentro de la raíz y no existen.

    Un flag con barra y sin `=` (`-o/tmp/x`) es el caso que no se puede separar
    sin saber cuántas letras tiene la opción, así que se rechaza: un rechazo
    falso es una molestia visible, una aceptación falsa es el agujero.

    Raises:
        WorkspaceToolError: El token no se puede clasificar con confianza.
    """
    if token.startswith("-"):
        name, separator, value = token.partition("=")
        if not separator:
            if "/" in name or "~" in name or (is_windows() and "\\" in name):
                raise WorkspaceToolError(f"opción con forma de ruta que no se puede separar del valor: {token!r}")
            return []
        token = value
    pieces = [piece for piece in _ARGUMENT_SEPARATORS.split(token) if piece]
    return [token, *pieces] if is_windows() and _DRIVE.match(token) else pieces


def _require_inside_root(candidate: str, resolve: Callable[[str], Path]) -> None:
    """Exige que `candidate` caiga adentro de la raíz de la ejecución.

    Raises:
        WorkspaceToolError: Es absoluta, escapa por `..` o por un symlink, o
            arranca con `~` (la expansión de tilde la hace la shell o el propio
            comando, fuera de nuestro alcance).
    """
    if candidate.startswith("~"):
        raise WorkspaceToolError(f"el argumento no puede empezar con `~`: {candidate!r}")
    try:
        resolve(candidate)
    except ValueError as exc:  # rutas imposibles (p. ej. con NUL)
        raise WorkspaceToolError(f"argumento inválido: {candidate!r} ({exc})") from exc
    except OSError as exc:
        raise WorkspaceToolError(f"no se pudo resolver el argumento {candidate!r}: {exc}") from exc
