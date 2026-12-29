"""El chat con un programa de suscripción: Claude Code o Gemini por Antigravity (`agy`).

«debo poder usar los modelos en todas partes, los de suscripción también en el chat». El Editor y
Work ya los corrían como escritores (`agent_runtime/cli_agents.py`, `agy_agent.py`); en el chat contestan una
charla: sólo con la web, en una carpeta vacía y sin guardar la conversación en el programa. La charla entera
viaja en el pedido, como con cualquier modelo.

El desplegable manda `program:<programa>[:<modelo>]` como modelo de la nube (`programChoice.ts`).
"""

from __future__ import annotations

import json
import logging
import shutil
import subprocess
import tempfile
from collections.abc import Callable
from pathlib import Path

from ..agent_runtime.cli_catalog import CLI_MODEL
from ..child_env import sanitized_child_environment
from ..procesos import quiet, runnable
from .base import BackendResult, ChatMessage, message_text

logger = logging.getLogger("daimon-host.subscription")

PROGRAM_PREFIX = "program:"
PROGRAMS = {"claude-code": "claude", "antigravity": "agy"}
_TIMEOUT_S = 300.0
WEB_TOOLS = "WebSearch,WebFetch"

#: (args, carpeta, entorno, tope, entrada) → (código, stdout, stderr). Se reemplaza en las pruebas.
Runner = Callable[[list[str], Path, dict[str, str], float, str | None], tuple[int, str, str]]


def parse_program_ref(requested: str | None) -> tuple[str, str | None] | None:
    """`program:claude-code:opus` → ("claude-code", "opus"). `None` si no es un programa conocido."""
    if not requested or not requested.startswith(PROGRAM_PREFIX):
        return None
    program, _, model = requested[len(PROGRAM_PREFIX) :].partition(":")
    if program not in PROGRAMS:
        return None
    return program, (model if model and CLI_MODEL.match(model) else None)


def _run(
    args: list[str], cwd: Path, env: dict[str, str], timeout: float, stdin: str | None = None
) -> tuple[int, str, str]:
    done = subprocess.run(
        runnable(args, env),
        cwd=cwd,
        env=env,
        input=stdin,
        capture_output=True,
        encoding="utf-8",
        errors="replace",
        timeout=timeout,
        check=False,
        **quiet(),
    )
    return done.returncode, done.stdout, done.stderr


def _conversation(messages: list[ChatMessage]) -> tuple[str, str]:
    """El system aparte y la charla como texto: el programa recibe un solo pedido por vez."""
    system = "\n\n".join(message_text(m.content) for m in messages if m.role == "system").strip()
    turns = [m for m in messages if m.role in ("user", "assistant")]
    if len(turns) == 1:
        return system, message_text(turns[0].content)
    names = {"user": "Persona", "assistant": "Vos"}
    history = "\n\n".join(f"{names[m.role]}: {message_text(m.content)}" for m in turns[:-1])
    last = message_text(turns[-1].content) if turns else ""
    return system, f"Lo que venimos hablando:\n\n{history}\n\nContestá esto, siguiendo la charla:\n\n{last}"


class SubscriptionCliBackend:
    """Un `Backend` del chat que contesta con el programa de suscripción de la persona."""

    def __init__(
        self, program: str, model: str | None, *, runner: Runner | None = None, workdir: Path | None = None
    ) -> None:
        self.program = program
        self.model = model
        self.name = f"subscription:{program}"
        self.model_id = f"{program}:{model}" if model else program
        self.provider_id = program
        self._runner = runner or _run
        self._workdir = workdir

    def _args(self, system_file: Path | None, system: str, prompt: str) -> list[str]:
        model = ["--model", self.model] if self.model else []
        if self.program == "claude-code":
            # El pedido va por stdin: en la línea, «--version» escrito en el chat se leía como opción de claude.
            return [
                "claude",
                "-p",
                "--output-format",
                "json",
                # En el chat sólo la web (20/12: «buscá en internet» lo hace el modelo elegido); ni archivos
                # ni la consola. `--allowedTools` las deja correr sin pedir permiso, que con -p no hay a quién.
                "--tools",
                WEB_TOOLS,
                "--allowedTools",
                WEB_TOOLS,
                "--no-session-persistence",
                *model,
                # En un archivo: el contexto de Daimon pasa los 128 KB que Linux deja a un argumento (20/12).
                *(["--system-prompt-file", str(system_file)] if system_file else []),
            ]
        # Antigravity no tiene system aparte: va adelante del pedido. «plan» no cambia nada y el sandbox encierra.
        full = f"{system}\n\n{prompt}" if system else prompt
        return ["agy", "-p", full, "--output-format", "text", "--mode", "plan", "--sandbox", *model]

    def generate(
        self,
        messages: list[ChatMessage],
        max_tokens: int | None = None,
        temperature: float | None = None,
    ) -> BackendResult:
        # La escalada a la nube pasa tope y temperatura a cualquier backend. El programa de
        # suscripción no tiene esas perillas: se aceptan y no se usan. Sin esto cada turno con
        # Claude elegido caía al local con «nube falló» (20/12).
        del max_tokens, temperature
        binary = PROGRAMS[self.program]
        if self._runner is _run and shutil.which(binary) is None:
            logger.warning("chat con %s: no está instalado «%s»", self.program, binary)
            raise RuntimeError(f"No está instalado «{binary}»: instalalo para usar tu suscripción en el chat.")
        system, prompt = _conversation(messages)
        env = sanitized_child_environment()
        with tempfile.TemporaryDirectory(prefix="daimon-charla-") as empty:
            cwd = self._workdir or Path(empty)
            system_file = None
            if system and self.program == "claude-code":
                system_file = Path(empty) / "system.md"
                system_file.write_text(system, encoding="utf-8")
            stdin = prompt if self.program == "claude-code" else None
            try:
                code, stdout, stderr = self._runner(
                    self._args(system_file, system, prompt), cwd, env, _TIMEOUT_S, stdin
                )
            except subprocess.TimeoutExpired as hung:
                logger.warning("chat con %s no contestó en %.0f s", self.program, _TIMEOUT_S)
                raise RuntimeError(f"{binary}: no contestó en {_TIMEOUT_S:.0f} s.") from hung
            except (OSError, ValueError) as broken:
                # Sin esto la falla no dejaba rastro: el chat decía «nube falló» y contestaba el local.
                why = getattr(broken, "strerror", None) or broken
                logger.warning("chat con %s no arrancó: %s", self.program, why)
                raise RuntimeError(f"{binary}: no arrancó ({why}).") from broken
        content, failure = self._read(stdout)
        if code != 0 or failure or not content:
            said = (failure or stderr or stdout).strip()[:400] or f"terminó con código {code}"
            logger.warning("chat con %s falló (código %s)", self.program, code)
            raise RuntimeError(f"{binary}: {said}")
        return BackendResult(content=content, model_id=self.model_id)

    def _read(self, stdout: str) -> tuple[str, str | None]:
        """El texto de la respuesta y, si el programa avisó un error, cuál."""
        if self.program != "claude-code":
            return stdout.strip(), None
        try:
            data = json.loads(stdout)
        except ValueError:
            return "", stdout.strip() or None
        result = str(data.get("result") or "").strip()
        return ("", result or "error") if data.get("is_error") else (result, None)
