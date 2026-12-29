# Adapted from hermes-agent (MIT) — original: agent/tools/sandbox.py, agent/tools/local.py
"""Tools del agente nativo, acotadas a un directorio.

Diferencias deliberadas con `engines/core/daimon_core/tools_local.py`, del que
sale el diseño:

- La raíz es un campo de la instancia, no `DAIMON_TOOLS_CWD`: cada ejecución
  trabaja sobre SU worktree. Una cwd global ya causó que el agente de código
  viejo editara el checkout en vez del worktree aislado.
- `run_command` usa `create_subprocess_exec` con la línea ya tokenizada, no una
  shell: el encadenamiento (`;`, `&&`, `|`, redirecciones) es imposible por
  construcción, no por una regex que hay que acordarse de mantener. Sus
  argumentos pasan por el mismo `_resolve` que las tools de ruta
  (`workspace_policy.validate_command`) y corre con el entorno saneado de
  `child_env`, así que no puede leer ni escribir fuera del worktree ni heredar
  las API keys del host.
- Suma `file_edit`: reemplazo exacto y no ambiguo. Reescribir el archivo entero
  (lo único que sabía hacer el agente viejo) pierde cambios concurrentes y
  gasta contexto.
"""

from __future__ import annotations

import asyncio
import contextlib
import fnmatch
import logging
import os
import re
import shlex
import signal
from collections.abc import Awaitable, Callable, Iterator
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

from ..child_env import sanitized_child_environment
from ..procesos import is_windows, kill_tree, quiet, runnable
from ..text_files import write_text
from . import memory_guard
from .close_tests import idle_test_run, source_hint, timeout_hint
from .command_translator import Hint, Internal, translate
from .quick_check import syntax_problem
from .sandbox import SandboxUnavailable, is_secret_file, sandbox_prefix
from .tolerant_edit import EditNotApplied, apply_edit
from .tool_schemas import openai_tool_schemas
from .workspace_policy import PYTHON_SCRIPT, WorkspaceToolError, validate_command
from .write_guard import duplicate_refusal, duplicated_definitions, lost_definitions, refusal

logger = logging.getLogger(__name__)

MAX_GREP_FILES = 2_000
SKIP_DIRS = frozenset(
    {".git", ".mypy_cache", ".pytest_cache", ".ruff_cache", ".venv", "__pycache__", "node_modules", "dist", "target"}
)
# Gracia para que el hijo confirme su salida después del SIGKILL. Es corta a
# propósito: si el proceso ya recibió SIGKILL y no lo confirma, esperar más no
# lo va a cambiar y bloquearía la cancelación de la corrida.
_KILL_GRACE_S = 5.0

DEFAULT_COMMAND_ALLOWLIST: tuple[str, ...] = (
    "git status",
    "git diff",
    "git log",
    "git show",
    "ls",
    "pwd",
    "cat",
    "head",
    "tail",
    "wc",
    "python -m pytest",
    "pytest",
    "uv run pytest",
    "pnpm test",
    "pnpm run build",
    "pnpm typecheck",
    "npm test",
    # Comprobar tipos y correr los scripts del package.json: no ejecutan nada que `npm test` no
    # ejecute ya (banco, 8/11: una tarea pedía TypeScript estricto y no había cómo comprobarlo).
    "npm run",
    "npx tsc",
    "npx tsgo",
    "npx vitest",
    # Lo mismo que `npm run` en un repo de pnpm (12/11: `pnpm build` y `pnpm typecheck:tsc` se bloqueaban).
    "pnpm run",
    "git ls-files",
    "python --version",
    "python3 --version",
    # Reproducir un error con un guion propio (8/11): el patrón de SWE-agent y de los datos de entrenamiento.
    PYTHON_SCRIPT,
    "cargo test",
    "cargo check",
)


# Lo que toca el workspace o ejecuta algo: en modo Manual, cada uno se pregunta.
GATED_TOOLS = frozenset({"file_write", "file_edit", "run_command", "conectar_proveedor"})
#: Archivos que guardan claves: el agente no los lee (ni `file_read`, ni `grep_search`, ni `cat`).
#: Para conectar una API, `conectar_proveedor` los lee del lado del host y la clave no llega al modelo
#: (14/12: buscando «aimlapi», la búsqueda le mostró al modelo la línea con la clave).
SECRET_REFUSAL = (
    "parece un archivo de claves y no se lee: la clave no tiene que pasar por la charla. "
    "Para conectar una API usá conectar_proveedor con la ruta de ese archivo"
)


#: Conectar una API de modelos a Daimon: sólo existe si el host le dio cómo hacerlo (`connect_provider`).
CONNECT_TOOL = "conectar_proveedor"
#: Mirar y arreglar los motores de Daimon (`traje_tool`): sólo existe si el host la cableó.
TRAJE_TOOL = "traje"
#: Elegir los modelos del selector (`model_choice`, 16/12): sólo existe si el host la cableó.
CHOOSE_TOOL = "elegir_modelos"
#: Las acciones de `traje` que cortan un motor: piden escritura y pasan por el permiso por paso.
TRAJE_ACCIONES_QUE_CORTAN = frozenset({"reiniciar", "recalibrar"})

#: Todas las tools del workspace, en el orden en que las ve el modelo.
ALL_TOOLS = ("file_read", "file_write", "file_edit", "list_dir", "grep_search", "run_command")
#: Las que cambian archivos: un agente de sólo lectura no las ve ni las puede llamar.
WRITE_TOOLS = frozenset({"file_write", "file_edit"})


def published_tools(*, allow_writes: bool) -> tuple[str, ...]:
    """La lista única de lo que puede hacer un agente: de acá salen su menú, la puerta y su aviso.

    Un agente que no escribe ni siquiera ve las tools de escritura (como los bots, `bots/tools.py`):
    lo que no está en la lista no existe para él, en vez de existir y fallar al usarlo.
    """
    return tuple(name for name in ALL_TOOLS if allow_writes or name not in WRITE_TOOLS)


def tools_line(*, allow_writes: bool) -> str:
    """El aviso al agente, sacado de la misma lista: qué tiene y, si sólo lee, qué no puede."""
    line = f"Tus herramientas en esta tarea: {', '.join(published_tools(allow_writes=allow_writes))}."
    return line if allow_writes else f"{line} Sólo leés: no podés modificar archivos."


# Recibe (tool, args) y devuelve None si la persona aprobó, o el motivo del no.
StepGate = Callable[[str, dict[str, Any]], Awaitable[str | None]]


# `WorkspaceToolError` vive en `workspace_policy` (es la política la que decide
# qué se rechaza) y se re-exporta acá porque este módulo es su punto de entrada
# público desde siempre: `agents/__init__` y los tests lo importan de acá.
__all__ = [
    "ALL_TOOLS",
    "CONNECT_TOOL",
    "SECRET_REFUSAL",
    "is_secret_file",
    "DEFAULT_COMMAND_ALLOWLIST",
    "GATED_TOOLS",
    "MAX_GREP_FILES",
    "SKIP_DIRS",
    "StepGate",
    "WorkspaceToolError",
    "WorkspaceTools",
    "WRITE_TOOLS",
    "published_tools",
    "tools_line",
]


@dataclass(frozen=True)
class WorkspaceTools:
    """Ejecuta las tools del agente dentro de `root` y nada más.

    Attributes:
        root: Directorio raíz; toda ruta se resuelve y se exige adentro.
        allow_writes: False para el agente revisor (mismas tools, sin escritura).
        command_allowlist: Prefijos de comando permitidos, ya tokenizables.
        timeout_s: Techo por comando.
        max_bytes: Tope de bytes devueltos por lectura, búsqueda o comando.
        memory_limit_mb: Lo que puede ocupar en memoria un comando con sus hijos antes de que
            se lo mate (`memory_guard`); None lo apaga. Sale de `DAIMON_AGENT_MEMORY_MB`.
        step_gate: Modo Manual; un no vuelve al modelo como `error: ...`.
    """

    root: Path
    allow_writes: bool = True
    command_allowlist: tuple[str, ...] = DEFAULT_COMMAND_ALLOWLIST
    timeout_s: float = 180.0
    max_bytes: int = 100_000
    memory_limit_mb: int | None = field(default_factory=memory_guard.limit_mb_from_env)
    # Modo Manual: se consulta antes de cada tool de GATED_TOOLS.
    step_gate: StepGate | None = None
    # El entorno de pruebas de la corrida (`verify_env.py`): PATH y variables del entorno instalado.
    extra_env: dict[str, str] = field(default_factory=dict)
    # El entorno de cada subproyecto de un monorepo (`verify_env`): carpeta relativa → variables.
    # Un comando que corre en esa carpeta (o más adentro) usa el de la carpeta más honda.
    env_by_dir: dict[str, dict[str, str]] = field(default_factory=dict)
    # Los archivos que escribió esta corrida (relativos a `root`, en orden): las pruebas del cierre
    # salen de acá (`close_tests.py`).
    touched: list[str] = field(default_factory=list, repr=False)
    # Los archivos que CREÓ esta corrida: los únicos que puede borrar (`rm` de su archivo de prueba).
    created: list[str] = field(default_factory=list, repr=False)
    # Conectar una API de modelos (`provider_connect_tool`): recibe los argumentos con la ruta del
    # archivo de la clave ya resuelta dentro del workspace y devuelve el resumen o `error: ...`.
    connect_provider: Callable[[dict[str, Any]], str] | None = field(default=None, repr=False)
    # Mirar y arreglar los motores de Daimon (`traje_tool.traje_call`): recibe los argumentos y
    # devuelve el resumen o `error: ...`. Mirar lo puede cualquiera; reiniciar o recalibrar, quien escribe.
    traje: Callable[[dict[str, Any]], str] | None = field(default=None, repr=False)
    # Elegir los modelos del selector (`model_choice.choose_models`): toca la configuración de Daimon,
    # no archivos, así que también la tiene quien sólo lee (Work en una carpeta personal).
    choose_models: Callable[[dict[str, Any]], str] | None = field(default=None, repr=False)

    def names(self) -> tuple[str, ...]:
        """Nombres que esta instancia despacha: `published_tools`, más las del host que estén cableadas."""
        base = published_tools(allow_writes=self.allow_writes)
        # Conectar cambia la configuración de Daimon: sólo quien escribe, y sólo si el host lo cableó.
        if self.allow_writes and self.connect_provider is not None:
            base = (*base, CONNECT_TOOL)
        if self.traje is not None:
            base = (*base, TRAJE_TOOL)
        return (*base, CHOOSE_TOOL) if self.choose_models is not None else base

    def line(self) -> str:
        """El aviso al agente de lo que tiene, de la misma lista que su menú."""
        if {CONNECT_TOOL, TRAJE_TOOL, CHOOSE_TOOL} & set(self.names()):
            line = f"Tus herramientas en esta tarea: {', '.join(self.names())}."
            return line if self.allow_writes else f"{line} Sólo leés: no podés modificar archivos."
        return tools_line(allow_writes=self.allow_writes)

    def schemas(self) -> list[dict[str, Any]]:
        """Los contratos que ve el modelo."""
        return openai_tool_schemas(self.names())

    async def call(self, name: str, args: dict[str, Any]) -> str:
        """Ejecuta una tool por nombre.

        Args:
            name: Nombre publicado (uno de `names()`).
            args: Argumentos tal cual los mandó el modelo.

        Returns:
            Siempre texto: un fallo se transmite como `error: ...` para que el
            modelo pueda corregirse. Nunca lanza — el que decide si la tarea
            fracasó es el loop, no una tool suelta.
        """
        if name not in self.names():
            # La puerta: lo que no está en la lista no corre, aunque haya código que lo haría.
            return f"error: la herramienta {name} no está disponible para este agente"
        if self.step_gate is not None and name in GATED_TOOLS:
            try:
                denial = await self.step_gate(name, args)
            except Exception as exc:  # noqa: BLE001 - call() nunca lanza: el paso no corre
                logger.warning("no se pudo pedir permiso para %s: %s", name, exc)
                denial = f"no se pudo pedir permiso a la persona ({exc}); el paso no se ejecutó"
            if denial is not None:
                return f"error: {denial}"
        if name == TRAJE_TOOL and self.traje is not None:
            return await self._traje(args)
        if name == CHOOSE_TOOL and self.choose_models is not None:
            return await asyncio.to_thread(self.choose_models, args)
        try:
            if name == "file_read":
                return self._file_read(
                    str(args.get("path", "")), _line(args.get("start_line")), _line(args.get("end_line"))
                )
            if name == "file_write":
                return self._file_write(
                    str(args.get("path", "")), str(args.get("content", "")), _names(args.get("borrar"))
                )
            if name == "file_edit":
                return self._file_edit(
                    str(args.get("path", "")),
                    str(args.get("old", "")),
                    str(args.get("new", "")),
                    _names(args.get("borrar")),
                )
            if name == "list_dir":
                return self._list_dir(str(args.get("path", ".")))
            if name == "grep_search":
                return self._grep_search(
                    str(args.get("pattern", "")),
                    str(args.get("path", ".")),
                    _bounded(args.get("max_matches"), default=50, upper=200),
                )
            if name == "run_command":
                return await self._run_command(str(args.get("command", "")), str(args.get("cwd") or ""))
            if name == CONNECT_TOOL and self.connect_provider is not None:
                # La clave se lee dentro del workspace, como cualquier archivo; lo que vuelve nunca la trae.
                raw_key_path = str(args.get("archivo_clave") or "").strip()
                resolved = {**args, "archivo_clave": str(self._resolve(raw_key_path)) if raw_key_path else ""}
                connect = self.connect_provider
                return await asyncio.to_thread(connect, resolved)
        except WorkspaceToolError as exc:
            return f"error: {exc}"
        except OSError as exc:
            # Un permiso o un disco lleno es un fallo del paso, no de la corrida.
            return f"error: {type(exc).__name__}: {exc}"
        return f"error: tool desconocida: {name}"

    async def _traje(self, args: dict[str, Any]) -> str:
        """Mirar pasa directo; reiniciar o recalibrar corta un motor: escritura y permiso por paso."""
        traje = self.traje
        assert traje is not None
        if str(args.get("accion") or "estado").strip() in TRAJE_ACCIONES_QUE_CORTAN:
            if not self.allow_writes:
                return "error: sólo leés: podés mirar el traje pero no reiniciar ni recalibrar motores"
            if self.step_gate is not None:
                try:
                    denial = await self.step_gate(TRAJE_TOOL, args)
                except Exception as exc:  # noqa: BLE001 - call() nunca lanza: el paso no corre
                    logger.warning("no se pudo pedir permiso para %s: %s", TRAJE_TOOL, exc)
                    denial = f"no se pudo pedir permiso a la persona ({exc}); el paso no se ejecutó"
                if denial is not None:
                    return f"error: {denial}"
        return await asyncio.to_thread(traje, args)

    # --- resolución de rutas ------------------------------------------------

    def _resolve(self, raw: str) -> Path:
        """Ruta absoluta dentro de `root`, o `WorkspaceToolError`.

        `resolve()` sigue los symlinks ANTES de comparar: sin eso, un enlace
        dentro del worktree apuntando afuera pasaba el chequeo.
        """
        candidate = Path(raw.strip() or ".")
        base = self.root.resolve()
        resolved = (base / candidate).resolve() if not candidate.is_absolute() else candidate.resolve()
        if not resolved.is_relative_to(base):
            raise WorkspaceToolError(f"la ruta queda fuera del workspace: {raw}")
        return resolved

    def _subproject_env(self, workdir: Path) -> dict[str, str]:
        """El entorno del subproyecto más hondo que contiene `workdir`, o nada."""
        relative = workdir.relative_to(self.root.resolve()).as_posix()
        owners = [d for d in self.env_by_dir if relative == d or relative.startswith(d.rstrip("/") + "/")]
        return dict(self.env_by_dir[max(owners, key=len)]) if owners else {}

    def _relative(self, path: Path) -> str:
        return path.relative_to(self.root.resolve()).as_posix()

    def _touch(self, path: Path) -> None:
        relative = self._relative(path)
        if relative not in self.touched:
            self.touched.append(relative)

    def _require_writes(self) -> None:
        if not self.allow_writes:
            raise WorkspaceToolError("este agente es de sólo lectura: no puede modificar archivos")

    # --- implementaciones ---------------------------------------------------

    def _file_read(self, raw_path: str, start_line: int | None = None, end_line: int | None = None) -> str:
        """El archivo, o el tramo de líneas pedido, en líneas enteras y diciendo cómo seguir.

        Al modelo le llegan `MAX_TOOL_RESULT_CHARS` por resultado y un archivo real de Daimon tiene
        11–15 KB: sin tramos veía la mitad y no tenía cómo pedir el resto (banco de la historia,
        10/11). Un archivo que entra se devuelve tal cual, como siempre.
        """
        path = self._resolve(raw_path)
        if not path.is_file():
            raise WorkspaceToolError(f"no es un archivo: {raw_path}")
        if is_secret_file(path):
            raise WorkspaceToolError(f"{raw_path} {SECRET_REFUSAL}")
        payload = path.read_bytes()
        budget = min(self.max_bytes, FILE_READ_CHARS)
        if start_line is None and end_line is None and len(payload) <= budget:
            return self._capped(payload)
        lines = payload.decode("utf-8", errors="replace").splitlines(keepends=True)
        total = len(lines)
        first = start_line or 1
        if not total:
            return f"[{raw_path}: archivo vacío]"
        if end_line is not None and end_line < first:
            return f"error: end_line={end_line} queda antes de start_line={first}"
        if first > total:
            return f"error: {raw_path} tiene {total} líneas; start_line={first} queda después del final"
        last = min(end_line or total, total)
        shown: list[str] = []
        size = 0
        for line in lines[first - 1 : last]:
            if shown and size + len(line) > budget:
                break
            shown.append(line)
            size += len(line)
        upto = first + len(shown) - 1
        header = f"[{raw_path}: líneas {first}–{upto} de {total}]\n"
        if size > budget:  # una sola línea más larga que el tramo (un archivo minificado): se corta ahí
            text = header + shown[0][:budget] + f"\n[truncado: la línea {first} sigue más allá de {budget} caracteres]"
        else:
            text = header + "".join(shown)
        if upto < last:
            text += f"\n[sigue en la línea {upto + 1}: file_read con start_line={upto + 1}]"
        return text

    def _capped(self, payload: bytes) -> str:
        """Decodifica `payload` recortado a `max_bytes`, DICIENDO si lo recortó.

        Un recorte silencioso se lee igual que el contenido completo, y el
        modelo concluye que lo que falta no existe.
        """
        text = payload[: self.max_bytes].decode("utf-8", errors="replace")
        if len(payload) <= self.max_bytes:
            return text
        return f"{text}\n{_truncated(f'se cortó en {self.max_bytes} bytes de {len(payload)}')}"

    def _command_output(self, payload: bytes) -> str:
        """La salida de un comando como la va a leer el modelo: sin colores y, si es larga, con su final.

        Un archivo se corta por el final; la salida de un comando no puede: el resumen de las
        pruebas y el error que importa están al final. El 10/11, 176 de 888 corridas de comandos
        del banco pasaban de lo que el agente le muestra al modelo, todas en rojo, y el modelo
        vio sólo el principio: depuraba sin ver qué había fallado. Queda el arranque, una marca
        con lo que se omitió, y el final con más lugar.
        """
        text = _ANSI.sub("", payload.decode("utf-8", errors="replace"))
        limit = min(self.max_bytes, COMMAND_OUTPUT_CHARS)
        if len(text) <= limit:
            return text
        head = limit // 4
        tail = limit - head
        omitted = len(text) - head - tail
        note = _truncated(f"se omitieron {omitted} caracteres del medio de la salida; abajo está el final")
        return f"{text[:head]}\n{note}\n{text[-tail:]}"

    def _refuse_losses(self, path: Path, before: str, after: str, deliberate: frozenset[str]) -> None:
        """Rechaza el cambio si borra definiciones que no se nombraron en `borrar` (ver `write_guard`)."""
        lost = [item for item in lost_definitions(path.name, before, after) if not _named(item, deliberate)]
        if lost:
            raise WorkspaceToolError(refusal(self._relative(path), lost))
        duplicated = duplicated_definitions(path.name, before, after)
        if duplicated:
            raise WorkspaceToolError(duplicate_refusal(self._relative(path), duplicated))

    def _file_write(self, raw_path: str, content: str, deliberate: frozenset[str] = frozenset()) -> str:
        self._require_writes()
        if raw_path.rstrip().endswith(("/", "\\")):
            # Antes escribía un archivo vacío con el nombre de la carpeta y decía "ok" (banco, 7/11).
            raise WorkspaceToolError(
                f"`{raw_path}` es una carpeta: file_write necesita la ruta del archivo, y las carpetas que "
                "falten se crean solas"
            )
        path = self._resolve(raw_path)
        if path.is_dir():
            raise WorkspaceToolError(f"es un directorio, no un archivo: {raw_path}")
        payload = content.encode("utf-8")
        if len(payload) > self.max_bytes:
            # Antes se escribían los primeros `max_bytes` y se contestaba "ok": un
            # archivo roto que el modelo creía entero.
            raise WorkspaceToolError(
                f"el contenido pesa {len(payload)} bytes y el tope es {self.max_bytes}: "
                "escribí un archivo más chico o cambiá partes con file_edit"
            )
        existed = path.exists()
        if path.is_file():
            self._refuse_losses(path, path.read_text(encoding="utf-8", errors="surrogateescape"), content, deliberate)
        try:
            path.parent.mkdir(parents=True, exist_ok=True)
            write_text(path, content)
        except OSError as exc:
            raise WorkspaceToolError(f"{type(exc).__name__}: {exc}") from exc
        self._touch(path)
        if not existed and self._relative(path) not in self.created:
            self.created.append(self._relative(path))
        return _checked(f"ok: {len(payload)} bytes escritos en {self._relative(path)}", path, content)

    def _file_edit(self, raw_path: str, old: str, new: str, deliberate: frozenset[str] = frozenset()) -> str:
        self._require_writes()
        path = self._resolve(raw_path)
        if not old:
            # `old` vacío es "agregá al final": Gemma lo intentó solo en 2 de 5 corridas
            # (21/10) y el error le costaba un paso. Para crear un archivo sigue file_write.
            if not path.is_file():
                raise WorkspaceToolError(
                    "`old` vacío agrega al final de un archivo que ya existe: para crearlo usá file_write"
                )
            text = path.read_text(encoding="utf-8", errors="surrogateescape")
            appended = _appended(path.name, text, new)
            self._refuse_losses(path, text, appended, deliberate)
            write_text(path, appended, errors="surrogateescape")
            self._touch(path)
            return _checked(
                f"ok: agregado al final de {self._relative(path)}",
                path,
                path.read_text(encoding="utf-8", errors="surrogateescape"),
                before=text,
            )
        if not path.is_file():
            raise WorkspaceToolError(f"no es un archivo: {raw_path}")
        # `surrogateescape` conserva los bytes no UTF-8 como surrogates y los
        # devuelve intactos al escribir: `replace` los volvía U+FFFD y la
        # edición corrompía el resto del archivo.
        text = path.read_text(encoding="utf-8", errors="surrogateescape")
        try:
            done = apply_edit(text, old, new)
        except EditNotApplied as exc:
            raise WorkspaceToolError(f"{self._relative(path)}: {exc}") from exc
        self._refuse_losses(path, text, done.text, deliberate)
        write_text(path, done.text, errors="surrogateescape")
        self._touch(path)
        result = f"ok: editado {self._relative(path)}"
        if done.how:
            # Que el modelo sepa que no fue exacto, y lo relea si le importa el detalle.
            result += f" (coincidió {done.how})"
        return _checked(result, path, done.text, before=text)

    def _list_dir(self, raw_path: str) -> str:
        path = self._resolve(raw_path)
        if not path.exists():
            # Gemma lo leía como "hay que crearla" y pedía `mkdir`, que no está permitido.
            raise WorkspaceToolError(f"no existe: {raw_path} (file_write crea las carpetas que falten)")
        if not path.is_dir():
            raise WorkspaceToolError(f"no es un directorio: {raw_path}")
        entries = sorted(path.iterdir(), key=lambda item: (not item.is_dir(), item.name.lower()))
        lines = [
            f"{'dir ' if entry.is_dir() else 'file'} {self._relative(entry)}"
            for entry in entries
            if entry.name not in SKIP_DIRS
        ]
        return "\n".join(lines) if lines else "(directorio vacío)"

    def _grep_search(self, pattern: str, raw_path: str, max_matches: int) -> str:
        if not pattern.strip():
            raise WorkspaceToolError("`pattern` vacío")
        target = self._resolve(raw_path)
        if not target.exists():
            raise WorkspaceToolError(f"la ruta no existe: {raw_path}")
        # Un patrón como `def run(` es texto, no una regex rota: se busca tal cual y se avisa. Antes era un
        # error y el turno siguiente casi siempre repetía la búsqueda arreglada (banco, 22/11: 13 % de las
        # búsquedas de Mellum).
        matches: list[str] = []
        try:
            expression = re.compile(pattern)
        except re.error as exc:
            expression = re.compile(re.escape(pattern))
            matches.append(f"[la regex no es válida ({exc}): busqué el texto literal]")
        preamble = len(matches)

        walk = _FileWalk(self.root.resolve())
        hidden = 0
        for file in walk.iter_files(target):
            if is_secret_file(file):
                hidden += 1
                continue
            try:
                text = file.read_bytes()[: self.max_bytes].decode("utf-8", errors="replace")
            except OSError as exc:
                logger.warning("grep_search: no se pudo leer %s: %s", file, exc)
                continue
            for number, line in enumerate(text.splitlines(), start=1):
                if expression.search(line):
                    matches.append(f"{self._relative(file)}:{number}: {line[:500]}")
                    if len(matches) - preamble >= max_matches:
                        matches.append(_truncated(f"se alcanzó el tope de {max_matches} coincidencias"))
                        return "\n".join(matches)
        # Sin este aviso, "sin resultados" con el tope de archivos alcanzado es
        # una conclusión falsa: la coincidencia puede estar en el archivo 2001.
        if walk.hit_file_cap:
            matches.append(_truncated(f"sólo se recorrieron los primeros {MAX_GREP_FILES} archivos"))
        if len(matches) == preamble:
            matches.append("sin resultados")
        if hidden:
            matches.append(
                f"[salteé {hidden} archivo(s) de claves: no se leen; para conectar una API, conectar_proveedor]"
            )
        return "\n".join(matches)

    async def _run_command(self, command: str, cwd: str = "") -> str:
        """Corre `command` desde la raíz o desde la subcarpeta `cwd`, siempre adentro del workspace.

        En un monorepo las pruebas de un subproyecto se corren desde su carpeta (11/11: el host de
        Daimon vive en services/host). Las rutas del comando se leen desde esa carpeta y tampoco
        pueden salir del workspace.
        """
        base = self.root.resolve()
        workdir = self._resolve(cwd) if cwd.strip() else base
        if not workdir.is_dir():
            raise WorkspaceToolError(f"cwd tiene que ser una carpeta del workspace: {cwd}")

        def resolve(raw: str) -> Path:
            # Absoluta desde `workdir`, y `_resolve` la resuelve como el sistema: primero los enlaces,
            # después los `..`. Normalizarla como texto (`relpath`) dejaba salir por un enlace (11/11).
            return self._resolve(raw if Path(raw).is_absolute() else str(workdir / raw))

        note = ""
        try:
            tokens = validate_command(
                command, allowlist=self.command_allowlist, resolve=resolve, allow_writes=self.allow_writes
            )
        except WorkspaceToolError as exc:
            # Bloqueado por la lista: si hay un camino permitido para lo mismo, se toma (`command_translator`).
            translation = translate(command) if "allowlist" in str(exc) else None
            if translation is None:
                raise
            if isinstance(translation, Hint):
                raise WorkspaceToolError(f"{exc}. En vez: {translation.text}") from exc
            if isinstance(translation, Internal):
                return self._internal(translation, workdir)
            tokens = validate_command(
                shlex.join(translation.tokens),
                allowlist=self.command_allowlist,
                resolve=resolve,
                allow_writes=self.allow_writes,
            )
            note = f"[{translation.note} en vez de `{command.strip()}`]\n"
        for token in tokens[1:]:
            # `cat .env` o `head apikey.txt`: la misma traba que `file_read`. Y `git show HEAD:.env`,
            # que nombra el archivo después de los dos puntos aunque no exista en el árbol.
            if is_secret_file(Path(token.rsplit(":", 1)[-1])) and not token.startswith("-"):
                raise WorkspaceToolError(f"{token} {SECRET_REFUSAL}")
            try:
                candidate = resolve(token)
            except WorkspaceToolError:
                continue
            if candidate.is_file() and is_secret_file(candidate):
                raise WorkspaceToolError(f"{token} {SECRET_REFUSAL}")
        # Encerrado: sin red y sin las claves de la persona (ver `sandbox.py`). Lo que
        # corre acá es código que el agente escribió.
        try:
            prefix = sandbox_prefix(self.root, allow_writes=self.allow_writes, chdir=workdir)
        except SandboxUnavailable as exc:
            raise WorkspaceToolError(f"sin encierro no corre: {exc}") from exc
        # Sin `env` el hijo hereda `os.environ` entero, con las API keys
        # de los proveedores. `pytest`/`pnpm test` de la allowlist
        # ejecutan código DEL worktree —que el coder nativo escribe—, así
        # que un `conftest.py` que imprima el entorno devolvía esas keys
        # como salida de tool, y de ahí al contexto del modelo cloud.
        env = {**sanitized_child_environment(), **_NO_COLOR, **self.extra_env, **self._subproject_env(workdir)}
        try:
            process = await asyncio.create_subprocess_exec(
                *prefix,
                *runnable(tokens, env),
                cwd=str(workdir),
                env=env,
                stdin=asyncio.subprocess.DEVNULL,
                stdout=asyncio.subprocess.PIPE,
                stderr=asyncio.subprocess.PIPE,
                **quiet(),
            )
        except (OSError, ValueError) as exc:
            raise WorkspaceToolError(f"{type(exc).__name__}: {exc}") from exc
        try:
            stdout, stderr = await asyncio.wait_for(
                _communicate_within_memory(process, self.memory_limit_mb), timeout=self.timeout_s
            )
        except TimeoutError:
            hint = timeout_hint(self.root, tokens, self.touched)
            raise WorkspaceToolError(
                f"el comando venció tras {self.timeout_s}s y fue terminado" + (f"\n[pista] {hint}" if hint else "")
            ) from None
        except _OverMemory as over:
            raise WorkspaceToolError(
                f"el comando pasó de {self.memory_limit_mb} MB de memoria (iba por {over.used_mb} MB) y fue "
                "terminado. Casi siempre es un bucle que no termina y va acumulando datos: revisá el código "
                "que corre (por ejemplo, un `while` que no avanza) antes de volver a correrlo."
            ) from None
        except OSError as exc:
            # Un pipe roto no puede escaparse de `call()`, que promete no lanzar.
            raise WorkspaceToolError(f"{type(exc).__name__}: {exc}") from exc
        finally:
            # `wait_for` cancela la espera, no el proceso. Y el presupuesto de la
            # corrida (y `worker.cancel_run`) inyectan `CancelledError`, que
            # hereda de `BaseException`: no la agarra ningún `except TimeoutError`
            # ni `except Exception`. Sólo un `finally` cubre TODAS las salidas —
            # sin él un `pytest` o un `pnpm build` sobrevive a la tarea que lo
            # lanzó y `timeout_s` deja de acotar nada.
            await _kill_if_running(process)
        body = self._command_output(stdout + b"\n" + stderr)
        result = f"exit={process.returncode}\n{body}"
        # A vitest le pasaron el archivo fuente en vez de su prueba: cuál es (ver `close_tests`).
        source = source_hint(self.root, workdir, tokens, body) if process.returncode else None
        idle = idle_test_run(workdir, tokens) if process.returncode == 0 else None
        return note + "\n".join([result, *(f"[pista] {hint}" for hint in (source, idle) if hint)])

    def _internal(self, translation: Internal, workdir: Path) -> str:
        """Un comando bloqueado resuelto con una herramienta propia, desde la carpeta del comando."""
        args = dict(translation.args)
        here = lambda raw: str(workdir / raw) if not Path(raw).is_absolute() else raw  # noqa: E731
        if translation.tool == "delete_created":
            return self._delete_created([here(p) for p in args["paths"]])
        note = f"[{translation.note}]\n"
        if translation.tool == "grep_search":
            return note + self._grep_search(args["pattern"], here(args["path"]), 50)
        if translation.tool == "find_files":
            return note + self._find_files(here(args["path"]), args["glob"], insensitive=args["insensitive"])
        if translation.tool == "file_read":
            return note + self._file_read(here(args["path"]), args["start_line"], args["end_line"])
        raise WorkspaceToolError(f"traducción desconocida: {translation.tool}")

    def _find_files(self, raw_path: str, glob: str, *, insensitive: bool = False, limit: int = 200) -> str:
        """Los archivos bajo `raw_path` cuyo nombre coincide con `glob`, como `find -name`."""
        target = self._resolve(raw_path)
        if not target.exists():
            raise WorkspaceToolError(f"la ruta no existe: {raw_path}")
        wanted = glob.lower() if insensitive else glob
        found: list[str] = []
        for file in _FileWalk(self.root.resolve()).iter_files(target):
            name = file.name.lower() if insensitive else file.name
            if fnmatch.fnmatchcase(name, wanted):
                found.append(self._relative(file))
                if len(found) >= limit:
                    found.append(_truncated(f"se alcanzó el tope de {limit} archivos"))
                    break
        return "\n".join(found) if found else "sin resultados"

    def _delete_created(self, raw_paths: list[str]) -> str:
        """Borra archivos que creó esta corrida (su prueba descartable); ninguno más."""
        self._require_writes()
        paths = [self._resolve(raw) for raw in raw_paths]
        foreign = [self._relative(p) for p in paths if self._relative(p) not in self.created]
        if foreign:
            raise WorkspaceToolError(
                f"sólo se borran archivos que creaste en esta corrida; {', '.join(foreign)} no es uno "
                "(si sobra en la tarea, decilo al cerrar)"
            )
        for path in paths:
            if path.is_file():
                path.unlink()
            rel = self._relative(path)
            self.created.remove(rel)
            if rel in self.touched:
                self.touched.remove(rel)
        return f"ok: borrado {', '.join(self._relative(p) for p in paths)}"


def _checked(result: str, path: Path, text: str, *, before: str | None = None) -> str:
    """El `ok:` de una escritura, con el error de sintaxis que haya dejado (si se sabe juzgar)."""
    problem = syntax_problem(path.name, text)
    if problem is None:
        return result
    if before is not None and syntax_problem(path.name, before) is not None:
        return f"{result}\n\n[aviso de Daimon] el archivo tiene un error de sintaxis (ya estaba antes de este cambio): {problem}"
    return (
        f"{result}\n\n[aviso de Daimon] el archivo quedó con un error de sintaxis; corregilo antes de seguir: {problem}"
    )


def _appended(name: str, text: str, new: str) -> str:
    """`text` con `new` al final, separado como corresponde: en Python, dos líneas antes de una definición."""
    body = new if new.endswith("\n") else new + "\n"
    if not text.strip():
        return body
    head = text.rstrip("\n") + "\n"
    defines = name.endswith((".py", ".pyi")) and new.lstrip().startswith(("def ", "async def ", "class ", "@"))
    return head + ("\n\n" if defines else "") + body


def _names(raw: Any) -> frozenset[str]:
    """El argumento `borrar`: una lista de nombres (o un texto separado por comas, como lo manda alguno)."""
    if isinstance(raw, str):
        raw = raw.split(",")
    if not isinstance(raw, list):
        return frozenset()
    return frozenset(str(item).strip().strip("`") for item in raw if str(item).strip())


def _named(item: str, deliberate: frozenset[str]) -> bool:
    """`Calc.doble` se cuenta como nombrada con `Calc.doble`, con `doble` o con toda la clase `Calc`."""
    return item in deliberate or item.rsplit(".", 1)[-1] in deliberate or item.split(".", 1)[0] in deliberate


def _line(raw: Any) -> int | None:
    """Un número de línea que mandó el modelo (desde 1), o None si no mandó o no es un número."""
    try:
        value = int(raw)
    except (TypeError, ValueError):
        return None
    return max(value, 1)


def _bounded(raw: Any, *, default: int, upper: int) -> int:
    """Convierte `raw` a un entero acotado en `[1, upper]`, o `default`.

    `raw is None` es el caso normal (el modelo no mandó `max_matches`): usa el
    default en silencio. Cualquier otro valor que no se pueda convertir a
    entero SÍ es una entrada inválida, y se loguea — no se sustituye por el
    default sin dejar rastro.
    """
    if raw is None:
        return default
    try:
        return max(1, min(int(raw), upper))
    except (TypeError, ValueError):
        logger.warning("max_matches inválido (%r): uso el default %d", raw, default)
        return default


#: Lo que se le muestra al modelo de la salida de un comando: entra entero en lo que el agente
#: le pasa de cada herramienta (`openai_agent.MAX_TOOL_RESULT_CHARS`), con lugar para las pistas.
COMMAND_OUTPUT_CHARS = 6_000
# Un archivo se lee de a tramos de hasta esto, en líneas enteras: entra con su encabezado en el tope
# de un resultado (`openai_agent.MAX_TOOL_RESULT_CHARS`, 8000).
FILE_READ_CHARS = 7_000
#: Secuencias de terminal (colores, borrar línea, mover el cursor): ruido para quien lee texto.
_ANSI = re.compile(r"\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)")
#: Se les pide a los comandos que no coloreen; `extra_env` puede pedir otra cosa.
_NO_COLOR = {"NO_COLOR": "1", "FORCE_COLOR": "0"}


def _truncated(reason: str) -> str:
    """Marca que el resultado está incompleto, con el motivo.

    Es una línea, no un log: el destinatario es el modelo, y una búsqueda que
    calla que se quedó corta le entrega una conclusión plausible y falsa
    ("ese símbolo no existe") sobre la que después escribe código.
    """
    return f"(truncado: {reason})"


class _OverMemory(Exception):
    """El comando, con sus hijos, pasó del tope de memoria."""

    def __init__(self, used_bytes: int) -> None:
        super().__init__(used_bytes)
        self.used_mb = used_bytes // (1024 * 1024)


async def _communicate_within_memory(process: asyncio.subprocess.Process, limit_mb: int | None) -> tuple[bytes, bytes]:
    """La salida del comando, vigilando que su árbol de procesos no pase de `limit_mb`.

    Raises:
        _OverMemory: Se pasó del tope. Antes de avisar mata a los descendientes (sin encierro,
            matar sólo al hijo directo dejaría vivos a sus workers); al hijo lo mata quien llama.
    """
    if limit_mb is None:
        return await process.communicate()
    output = asyncio.ensure_future(process.communicate())
    watch = asyncio.ensure_future(memory_guard.wait_until_over(process.pid, limit_mb * 1024 * 1024))
    try:
        await asyncio.wait({output, watch}, return_when=asyncio.FIRST_COMPLETED)
        if output.done():
            return output.result()
        used = watch.result()
        if not is_windows():  # ahí quien llama corta el árbol entero
            for pid in memory_guard.tree_pids(process.pid):
                if pid != process.pid:
                    with contextlib.suppress(OSError):
                        os.kill(pid, signal.SIGKILL)
        raise _OverMemory(used)
    finally:
        for task in (output, watch):
            if not task.done():
                task.cancel()
        await asyncio.gather(output, watch, return_exceptions=True)


async def _kill_if_running(process: asyncio.subprocess.Process) -> None:
    """Mata al hijo si todavía vive y espera su salida, para no dejar zombies.

    Args:
        process: El hijo que lanzó `run_command`.
    """
    if process.returncode is not None:
        return
    if is_windows():
        # `npm` es un .cmd que abre a node: matar sólo al primero deja vivo lo que se estaba corriendo.
        await asyncio.to_thread(kill_tree, process.pid)
    try:
        process.kill()
    except ProcessLookupError:
        return  # terminó solo entre el chequeo y la señal
    try:
        await asyncio.wait_for(process.wait(), timeout=_KILL_GRACE_S)
    except (TimeoutError, asyncio.CancelledError):
        # El SIGKILL ya salió. Si además nos están cancelando, seguir esperando
        # bloquearía la cancelación; queda el aviso en el log en vez del silencio.
        logger.warning("run_command: el hijo pid=%s no confirmó su salida tras SIGKILL", process.pid)


class _FileWalk:
    """Enumera archivos reales bajo un objetivo, y recuerda si se quedó corta.

    `target.rglob("*")` + `Path.is_file()` seguía symlinks: un enlace sentado
    adentro de un directorio que se está buscando devolvía contenido de fuera
    de `root` aunque `target` ya hubiera pasado `_resolve`. `os.walk(...,
    followlinks=False)` no desciende a subdirectorios symlink, y cada archivo
    se descarta si es symlink él mismo.

    Es una clase y no una función porque `MAX_GREP_FILES` puede cortar el
    recorrido, y quien busca necesita ENTERARSE: con el tope alcanzado, "sin
    resultados" no significa que no haya coincidencias.

    Attributes:
        root: Raíz de la ejecución, para recortar rutas contra `SKIP_DIRS`.
        hit_file_cap: True si el recorrido se cortó por `MAX_GREP_FILES`.
    """

    def __init__(self, root: Path) -> None:
        self.root = root
        self.hit_file_cap = False

    def iter_files(self, target: Path) -> Iterator[Path]:
        """Archivos bajo `target`, hasta `MAX_GREP_FILES`."""
        if target.is_file():
            yield target
            return
        seen = 0
        for dirpath, dirnames, filenames in os.walk(target, followlinks=False):
            current = Path(dirpath)
            if any(part in SKIP_DIRS for part in current.relative_to(self.root).parts):
                dirnames[:] = []
                continue
            dirnames[:] = sorted(name for name in dirnames if name not in SKIP_DIRS)
            for filename in sorted(filenames):
                if seen >= MAX_GREP_FILES:
                    self.hit_file_cap = True
                    return
                candidate = current / filename
                if candidate.is_symlink() or not candidate.is_file():
                    continue
                seen += 1
                yield candidate
