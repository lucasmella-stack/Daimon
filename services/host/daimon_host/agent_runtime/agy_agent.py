"""Gemini con la suscripción de Google: Antigravity CLI (`agy`) corriendo una tarea, como Claude Code.

«integremos como integramos la suscripción de claude». Gemini CLI ya no sirve con
cuentas personales (Google lo cortó el 18/6/2026); `agy` es su reemplazo y entra con la cuenta de
Google AI Pro. Lo que se hizo igual que con Claude (`cli_agents._run_claude_code`):

- **Sin pantalla y paso a paso**: `agy -p … --output-format stream-json`, leído por `AgyStream`.
- **El modelo y el esfuerzo** del desplegable (`--model`, `--effort`).
- **La misma conversación por sesión**: `agy` le pone el id (no se le puede dar uno), así que se
  guarda cuál es en `<datos>/gemini/conversaciones.json` y se retoma con `--conversation`.
  Probado el 13/12: retoma desde otra carpeta.
- **El encierro**: el propio de `agy` no arranca en Ubuntu (el comando vio `~/.ssh`, la red y los
  Documentos), así que el gancho `agy_hook.py` mete cada comando en el de Daimon. Los permisos de
  `agy` (`--settings`) cuidan lo demás: modo `accept-edits` (fuera de la copia, leer o escribir
  pide permiso y sin pantalla se niega), las claves negadas aunque estén adentro, la web abierta
  (como Claude, 30/11) y nada de navegador ni de MCP.

Lo que no se pudo copiar: Claude arranca con misMEM; `agy` todavía no (sus MCP son aparte).
"""

from __future__ import annotations

import json
import logging
import shlex
import shutil
import sys
from functools import partial
from pathlib import Path
from typing import Any

from ..agent_kernel import progress
from ..agents.redact import redact
from ..agents.sandbox import sandbox_prefix, secret_paths
from ..paths import data_dir
from ..procesos import swap
from . import agy_hook
from ._base import AgentExecutionResult
from .agy_stream import AgyStream
from .cli_agents import (
    _CodingCliMixin,
    _read_in_place,
    _subscription_cli_environment,
    _workspace_for_context,
    _workspace_label,
)
from .cli_catalog import CLI_MODEL, cli_info
from .prompts import _execution_prompt

logger = logging.getLogger(__name__)

#: El archivo global de ganchos de `agy`. El de la carpeta (`.agents/hooks.json`) no sirve: el
#: agente puede escribir en la carpeta, y los ganchos corren fuera de todo encierro.
_AGY_HOOKS_FILE = Path.home() / ".gemini" / "config" / "hooks.json"
_AGY_HOOK_NAME = "daimon-encierro"
#: Donde `agy` busca ganchos y reglas de la carpeta: el agente no puede escribirlos.
_AGY_WORKSPACE_CONFIG = (".agents", ".agent", "_agents", "_agent")


def _hook_entry() -> dict[str, Any]:
    command = shlex.join([sys.executable, "-I", str(Path(agy_hook.__file__).resolve())])
    return {
        "PreToolUse": [{"matcher": "run_command", "hooks": [{"type": "command", "command": command, "timeout": 10}]}]
    }


def ensure_agy_hook(hooks_file: Path | None = None) -> bool:
    """Deja el gancho de Daimon en el archivo global de `agy`, sin tocar los de la persona.

    Returns:
        Si el gancho quedó puesto. Un archivo que no se entiende no se pisa: sin gancho, la corrida
        va sin comandos (`_agy_settings`).
    """
    target = hooks_file or _AGY_HOOKS_FILE
    try:
        current = json.loads(target.read_text(encoding="utf-8")) if target.exists() else {}
    except (OSError, ValueError):
        logger.warning("agy: %s no se entiende; Gemini corre sin consola", target)
        return False
    if not isinstance(current, dict):
        return False
    entry = _hook_entry()
    if current.get(_AGY_HOOK_NAME) == entry:
        return True
    try:
        target.parent.mkdir(parents=True, exist_ok=True)
        temp = target.with_suffix(".daimon.tmp")
        temp.write_text(json.dumps({**current, _AGY_HOOK_NAME: entry}, indent=2), encoding="utf-8")
        swap(temp, target)
    except OSError as exc:
        logger.warning("agy: no se pudo poner el gancho (%s); Gemini corre sin consola", type(exc).__name__)
        return False
    return True


def _agy_settings(workspace: Path, *, read_only: bool, commands: bool) -> dict[str, Any]:
    """Los permisos de una corrida (`--settings`, sólo para ésta; no se guardan).

    Args:
        commands: Si la consola puede correr: sólo con el gancho puesto y el encierro armado.
            `agy` revisa el permiso antes del gancho; permitir comandos sin gancho los dejaría abiertos.
    """
    home = Path.home()
    own = [home / ".gemini", data_dir() / "gemini"]
    deny = [f"read_file({path})" for path in (*secret_paths(), *own)]
    deny += [f"write_file({workspace / name})" for name in _AGY_WORKSPACE_CONFIG]
    if read_only:
        deny.append("write_file(*)")
    allow = ["read_url(*)"]
    if commands:
        allow.insert(0, "command(*)")
    return {
        "agentMode": "accept-edits",
        "toolPermission": "request-review",
        "permissions": {"allow": allow, "deny": deny},
    }


def _conversations_file() -> Path:
    return data_dir() / "gemini" / "conversaciones.json"


def _session_key(context: dict[str, Any]) -> str | None:
    session = str((context.get("session") or {}).get("id") or context["run"].get("session_id") or "")
    return session or None


def _saved_conversation(session: str) -> str | None:
    try:
        saved = json.loads(_conversations_file().read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None
    value = saved.get(session) if isinstance(saved, dict) else None
    return value if isinstance(value, str) and CLI_MODEL.match(value) else None


def _save_conversation(session: str, conversation: str) -> None:
    target = _conversations_file()
    try:
        saved = json.loads(target.read_text(encoding="utf-8")) if target.exists() else {}
        saved = saved if isinstance(saved, dict) else {}
        target.parent.mkdir(parents=True, exist_ok=True)
        temp = target.with_suffix(".tmp")
        temp.write_text(json.dumps({**saved, session: conversation}), encoding="utf-8")
        swap(temp, target)
    except (OSError, ValueError) as exc:
        logger.warning("agy: no se pudo guardar la conversación (%s)", type(exc).__name__)


class _AntigravityMixin(_CodingCliMixin):
    """Gemini (`agy`) sobre la copia de la sesión, con la suscripción de Google."""

    async def _run_antigravity(self, context: dict[str, Any], *, read_only: bool = False) -> AgentExecutionResult:
        """Una tarea con Gemini. `read_only`: contesta leyendo; la consola corre sin poder escribir."""
        if shutil.which("agy") is None:
            raise RuntimeError("agy (Antigravity CLI) is not installed")
        workspace = (_read_in_place(context) if read_only else None) or _workspace_for_context(context)
        env = _subscription_cli_environment()
        task_id = str((context.get("task") or {}).get("id") or "")

        prefix = sandbox_prefix(
            workspace,
            allow_writes=not read_only,
            hidden=(
                Path.home() / ".gemini",
                data_dir() / "gemini",
                *([] if read_only else self._agy_config_dirs(workspace)),
            ),
        )
        commands = bool(prefix) and ensure_agy_hook(_AGY_HOOKS_FILE)
        if commands:
            env[agy_hook.SANDBOX_ENV] = json.dumps(prefix)
        settings = _agy_settings(workspace, read_only=read_only, commands=commands)

        policy = context["run"].get("policy") or {}
        model = str(policy.get("writer_model") or "")
        effort = str(policy.get("writer_effort") or "")
        model_args = ["--model", model] if CLI_MODEL.match(model) else []
        agy = cli_info("antigravity")
        if agy is not None and effort in agy.efforts:
            model_args += ["--effort", effort]

        session = _session_key(context)
        saved = _saved_conversation(session) if session else None
        prompt = _execution_prompt(context)

        async def attempt(conversation: str | None) -> tuple[int, AgyStream]:
            args = [
                "agy",
                "-p",
                prompt,
                "--output-format",
                "stream-json",
                "--mode",
                "accept-edits",
                "--settings",
                json.dumps(settings),
                *model_args,
                *(["--conversation", conversation] if conversation else []),
            ]
            stream = AgyStream(
                workspace,
                on_report=partial(progress.report, task_id) if task_id else None,
                on_step=partial(progress.record, task_id) if task_id else None,
            )
            code, _stderr = await self.cli_line_runner(args, workspace, env, self._cli_timeout(context), stream.feed)
            return code, stream

        code, stream = await attempt(saved)
        if saved and not stream.started and (code != 0 or stream.is_error or not stream.finished):
            # La conversación guardada no arrancó (borrada, de otra cuenta): se prueba una vez sin ella.
            logger.warning("agy: la conversación %s no arrancó (código %s); se sigue sin ella", saved, code)
            code, stream = await attempt(None)
        if session and stream.conversation_id:
            _save_conversation(session, stream.conversation_id)
        if code != 0 or stream.is_error:
            if stream.output:
                raise RuntimeError(f"agy unavailable: {redact(stream.output)[:500]}")
            raise RuntimeError(f"agy exited with code {code}")
        if not stream.finished:
            raise RuntimeError("agy returned no result")
        if not stream.output:
            raise RuntimeError("agy returned an empty response")
        return AgentExecutionResult(
            output=stream.output,
            model_id="antigravity-subscription",
            prompt_tokens=int(stream.usage.get("input_tokens", 0)),
            completion_tokens=int(stream.usage.get("output_tokens", 0)),
            metadata={
                "provider": "antigravity",
                "billing": "google-subscription",
                "workspace": _workspace_label(workspace),
                "terminal_allowed": commands and not read_only,
                "model": model if "--model" in model_args else None,
                "effort": effort if "--effort" in model_args else None,
                "continued": saved is not None and stream.conversation_id == saved,
            },
        )

    @staticmethod
    def _agy_config_dirs(workspace: Path) -> list[Path]:
        """Las carpetas de configuración de `agy` en la copia, creadas vacías para que el encierro las tape.

        El encierro sólo tapa lo que existe: sin esto, un comando podía crear `.agents/hooks.json` y
        la próxima herramienta lo corría fuera de todo encierro. Git no guarda carpetas vacías.
        """
        found: list[Path] = []
        for name in _AGY_WORKSPACE_CONFIG:
            path = workspace / name
            try:
                path.mkdir(exist_ok=True)
            except OSError:
                continue
            found.append(path)
        return found
