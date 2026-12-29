"""Piezas compartidas del runtime: resultado, alias de callbacks y estado base.

Acá vive lo que todas las capas del ejecutor necesitan y ninguna posee:
`AgentExecutionResult` (el contrato de salida de cualquier agente), los alias de
las funciones inyectables (handler, memoria, runner de CLI), el runner de
subprocesos por defecto y `_ExecutorBase`, que sólo guarda las dependencias que
recibe `AgentTaskExecutor`. Es la raíz de la cadena de herencia
`_base` -> `cli_agents` -> `model_agents` -> `executor`.
"""

from __future__ import annotations

import asyncio
from collections.abc import Awaitable, Callable
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

from ..agent_context import AgentContextStore
from ..app_state import AppState
from ..chat_support import _MISMEM
from ..procesos import kill_tree, runnable


@dataclass(frozen=True)
class AgentExecutionResult:
    output: str
    model_id: str
    prompt_tokens: int = 0
    completion_tokens: int = 0
    metadata: dict[str, Any] = field(default_factory=dict)


AgentHandler = Callable[[dict[str, Any]], Awaitable[AgentExecutionResult]]
RecallFn = Callable[[str], list[str]]
RememberFn = Callable[..., None]
CliRunner = Callable[
    [list[str], Path, dict[str, str], float],
    Awaitable[tuple[int, str, str]],
]


async def _default_cli_runner(args: list[str], cwd: Path, env: dict[str, str], timeout: float) -> tuple[int, str, str]:
    try:
        process = await asyncio.create_subprocess_exec(
            *runnable(args, env),
            cwd=cwd,
            env=env,
            # Sin entrada: Claude Code espera 3 s por si le llega algo por ahí antes de arrancar
            # (medido el 30/11 con el programa real), y ninguno de estos CLIs la usa.
            stdin=asyncio.subprocess.DEVNULL,
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.PIPE,
            start_new_session=True,
        )
    except FileNotFoundError as exc:
        raise RuntimeError(f"{args[0]} CLI is not installed") from exc
    except ValueError as exc:
        raise RuntimeError(str(exc)) from exc
    try:
        stdout, stderr = await asyncio.wait_for(process.communicate(), timeout=timeout)
    except (TimeoutError, asyncio.CancelledError):
        await asyncio.to_thread(kill_tree, process.pid)  # en Windows es otro programa, y tarda
        await process.wait()
        raise
    return (
        process.returncode or 0,
        stdout.decode(errors="replace")[-2_000_000:],
        stderr.decode(errors="replace")[-20_000:],
    )


#: Como `CliRunner`, pero avisa cada renglón de la salida apenas llega: `(código, stderr)`.
LineCallback = Callable[[str], None]
CliLineRunner = Callable[
    [list[str], Path, dict[str, str], float, LineCallback],
    Awaitable[tuple[int, str]],
]

#: Un renglón más largo que esto no es un evento que se pueda mostrar (un archivo entero adentro
#: de un resultado): asyncio corta la lectura y el renglón se descarta, no la corrida.
_MAX_LINE_BYTES = 8 * 1024 * 1024


async def _default_cli_line_runner(
    args: list[str], cwd: Path, env: dict[str, str], timeout: float, on_line: LineCallback
) -> tuple[int, str]:
    """Corre un CLI que escribe un evento por renglón y los entrega de a uno mientras trabaja.

    Mismo confinamiento que `_default_cli_runner`: sesión propia, y al vencer el tiempo o al
    cancelarse se mata el grupo entero.
    """
    try:
        process = await asyncio.create_subprocess_exec(
            *runnable(args, env),
            cwd=cwd,
            env=env,
            # Sin entrada: Claude Code espera 3 s por si le llega algo por ahí antes de arrancar
            # (medido el 30/11 con el programa real), y ninguno de estos CLIs la usa.
            stdin=asyncio.subprocess.DEVNULL,
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.PIPE,
            start_new_session=True,
            limit=_MAX_LINE_BYTES,
        )
    except FileNotFoundError as exc:
        raise RuntimeError(f"{args[0]} CLI is not installed") from exc
    except ValueError as exc:
        raise RuntimeError(str(exc)) from exc
    assert process.stdout is not None and process.stderr is not None

    async def read_lines() -> None:
        while True:
            try:
                raw = await process.stdout.readline()
            except ValueError:
                # Un renglón más largo que el tope: se saltea y se sigue leyendo.
                continue
            if not raw:
                return
            on_line(raw.decode(errors="replace"))

    async def read_errors() -> str:
        return (await process.stderr.read()).decode(errors="replace")[-20_000:]

    try:
        _, stderr = await asyncio.wait_for(asyncio.gather(read_lines(), read_errors()), timeout=timeout)
        await asyncio.wait_for(process.wait(), timeout=10)
    except (TimeoutError, asyncio.CancelledError):
        await asyncio.to_thread(kill_tree, process.pid)  # en Windows es otro programa, y tarda
        await process.wait()
        raise
    return process.returncode or 0, stderr


def _lines_from(runner: CliRunner) -> CliLineRunner:
    """Un `CliRunner` visto como lanzador por renglones: corre entero y después reparte."""

    async def run(
        args: list[str], cwd: Path, env: dict[str, str], timeout: float, on_line: LineCallback
    ) -> tuple[int, str]:
        code, stdout, stderr = await runner(args, cwd, env, timeout)
        for line in stdout.splitlines():
            on_line(line)
        return code, stderr

    return run


class _ExecutorBase:
    """Dependencias inyectables del ejecutor; no se instancia sola."""

    def __init__(
        self,
        state: AppState,
        *,
        handlers: dict[str, AgentHandler] | None = None,
        recall: RecallFn | None = None,
        remember: RememberFn | None = None,
        cli_runner: CliRunner | None = None,
        cli_line_runner: CliLineRunner | None = None,
        context_store: AgentContextStore | None = None,
    ) -> None:
        self.state = state
        self.handlers = handlers or {}
        self.recall = recall or _MISMEM.recall
        self.remember = remember or _MISMEM.remember_async
        self.cli_runner = cli_runner or _default_cli_runner
        # Con un `cli_runner` inyectado y sin el de renglones (las pruebas de antes), los renglones
        # salen de la salida entera de ése: nunca se lanza un proceso real por la puerta de atrás.
        self.cli_line_runner = cli_line_runner or (_lines_from(cli_runner) if cli_runner else _default_cli_line_runner)
        self.context_store = context_store or AgentContextStore()
