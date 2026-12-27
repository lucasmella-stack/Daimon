"""Autonomous coding agent: observe the workspace → plan an action → apply → verify → repeat.

Cursor-style loop over Daimon's real repo, but local-first (brain = llama-server) and safe:
the agent reads files and runs read-only commands (tests/build/git status) freely, but
**file writes and destructive commands pause for user confirmation** (needs_confirm) unless
`allow_edits=true`. Approving resumes from there (`approved`): it runs that action only, and the
next sensitive one pauses again. Hard step cap + kill-switch (`stop()`). Reuses the same shape as
browser_agent.

Lo que ejecuta pasa por `agents.WorkspaceTools`, las mismas tools del agente nativo: sin shell,
con su allowlist, los argumentos confinados a la raíz, el entorno sin claves y bubblewrap cuando
hay. Antes corría `shell=True` sobre el repo con el entorno entero del host, y la confirmación
era una regex que dejaba pasar `find . -delete`.
"""

from __future__ import annotations

import asyncio
import json
import os
import re
from pathlib import Path
from typing import Any

import httpx

from .agent_modules import system_with_module
from .agents.workspace_tools import DEFAULT_COMMAND_ALLOWLIST, WorkspaceTools
from .local_model import local_endpoint

WORKSPACE = Path(os.environ.get("DAIMON_WORKSPACE", Path(__file__).resolve().parents[3]))
MAX_READ = 6000

# Commands safe to run without confirmation (observation / verification only).
_READONLY = re.compile(
    r"^\s*(ls|dir|cat|type|head|tail|grep|rg|find|git (status|diff|log|show|branch)|"
    r"pnpm (test|run build|exec tsc|lint)|npm (test|run build)|cargo (build|test|check|clippy)|"
    r"pytest|python -m pytest|node --version|tsc)\b",
    re.IGNORECASE,
)
# Commands that must never run without explicit confirmation.
_DESTRUCTIVE = re.compile(
    r"\b(rm|del|rmdir|rd|mv|move|git (push|reset|checkout|clean|rebase|revert)|"
    r"npm publish|docker push|dropdb|drop table|shutdown|format|mkfs|curl .*\| ?(sh|bash))\b",
    re.IGNORECASE,
)
# Operadores que encadenan, redirigen o sustituyen comandos. Aunque el comando
# empiece por un prefijo readonly (`ls`), lo que sigue corre en la misma shell.
_SHELL_SYNTAX = re.compile(r"[;&|<>]|\$\(|`|[\r\n]")

_SYSTEM = (
    "Sos el agente de código autónomo de Daimon. Trabajás sobre el repo real. En cada paso "
    "recibís la tarea, el árbol del workspace y el historial de acciones/observaciones. "
    "Respondé SOLO con un JSON:\n"
    '{"thought":"...","action":"read_file|write_file|run|done",'
    '"path":"rel/ruta","content":"...","command":"...","answer":"..."}\n'
    "- read_file: leé antes de editar. write_file: contenido COMPLETO del archivo. "
    "run: sólo estos comandos, sin shell ni operadores: " + ", ".join(DEFAULT_COMMAND_ALLOWLIST) + ". "
    "done: cuando terminaste, con answer.\n"
    "- Editá de a poco y verificá con tests/build. Un solo JSON, sin markdown."
)

_stop = asyncio.Event()


def stop() -> None:
    _stop.set()


def _tree(root: Path = WORKSPACE, limit: int = 60) -> str:
    out: list[str] = []
    ignored = {".git", "node_modules", ".venv", "target", "__pycache__", "dist", "build", ".daimon-runtime"}
    for p in sorted(root.rglob("*")):
        if len(out) >= limit:
            break
        if any(part in ignored or part.startswith(".venv") for part in p.relative_to(root).parts):
            continue
        if p.is_file():
            out.append(str(p.relative_to(root)).replace("\\", "/"))
    return "\n".join(out)


def _parse_action(content: str) -> dict[str, Any]:
    match = re.search(r"\{.*\}", content, re.DOTALL)
    if not match:
        return {"action": "done", "answer": content.strip()[:600], "thought": "(sin JSON)"}
    try:
        return json.loads(match.group(0))
    except json.JSONDecodeError:
        return {"action": "done", "answer": content.strip()[:600], "thought": "(JSON inválido)"}


def _needs_confirm(action: dict[str, Any]) -> bool:
    kind = action.get("action")
    if kind == "write_file":
        return True  # editing real files always confirms (unless allow_edits)
    if kind == "run":
        cmd = action.get("command", "")
        return bool(_SHELL_SYNTAX.search(cmd)) or bool(_DESTRUCTIVE.search(cmd)) or not _READONLY.search(cmd)
    return False


# La acción del JSON del modelo, como tool de `WorkspaceTools`.
_TOOL_FOR_ACTION = {
    "read_file": ("file_read", ("path",)),
    "write_file": ("file_write", ("path", "content")),
    "run": ("run_command", ("command",)),
}


async def _execute(action: dict[str, Any], *, workspace: Path, allow_edits: bool) -> str:
    """Perform the action through the confined tools, return an observation string."""
    mapping = _TOOL_FOR_ACTION.get(str(action.get("action")))
    if mapping is None:
        return ""
    name, keys = mapping
    tools = WorkspaceTools(root=workspace, allow_writes=allow_edits, max_bytes=MAX_READ)
    out = await tools.call(name, {key: str(action.get(key, "")) for key in keys})
    # `WorkspaceTools` avisa los fallos con `error: ...`; acá el modelo siempre leyó `ERROR:`.
    return f"ERROR: {out[len('error: ') :]}" if out.startswith("error: ") else out


def _history_line(i: int, action: dict[str, Any]) -> str:
    target = action.get("path") or action.get("command") or ""
    return f"\n{i}: {action.get('action')} {target} -> {str(action.get('observation', ''))[:160]}"


async def _apply(action: dict[str, Any], *, workspace: Path, allow_edits: bool) -> dict[str, Any]:
    """La acción ya ejecutada, con lo que devolvió."""
    observation = await _execute(action, workspace=workspace, allow_edits=allow_edits)
    return {**action, "observation": observation[:800]}


async def run_code_agent(
    task: str,
    *,
    max_steps: int = 12,
    model: str | None = None,
    allow_edits: bool = False,
    workspace: Path | None = None,
    approved: list[dict[str, Any]] | None = None,
) -> dict[str, Any]:
    # `model` queda por compatibilidad: contesta siempre el modelo local activo.
    endpoint = local_endpoint()
    root = workspace or WORKSPACE
    _stop.clear()
    steps = list(approved or [])
    if steps and steps[-1].get("needs_confirm"):
        # El permiso vale para la acción que la persona vio, no para lo que venga después.
        waiting = {key: value for key, value in steps.pop().items() if key != "needs_confirm"}
        steps.append(await _apply(waiting, workspace=root, allow_edits=True))
    history = "".join(_history_line(i, step) for i, step in enumerate(steps))
    async with httpx.AsyncClient(timeout=180.0) as client:
        for i in range(len(steps), max_steps):
            if _stop.is_set():
                steps.append({"action": "stopped", "thought": "kill-switch"})
                break
            user = (
                f"Tarea: {task}\n\nWorkspace:\n{_tree(root)}\n\n"
                f"Historial:{history or ' (vacío)'}\n\nPróxima acción (JSON):"
            )
            try:
                resp = await client.post(
                    endpoint.chat_url,
                    json=endpoint.payload(
                        messages=[
                            {"role": "system", "content": system_with_module("code", _SYSTEM)},
                            {"role": "user", "content": user},
                        ],
                        temperature=0.2,
                        max_tokens=1200,
                    ),
                )
                content = resp.json()["choices"][0]["message"]["content"]
            except Exception as exc:  # noqa: BLE001
                steps.append({"action": "error", "error": f"LLM: {exc}"})
                break

            action = _parse_action(content)
            if action.get("action") == "done":
                steps.append(action)
                break
            if _needs_confirm(action) and not allow_edits:
                action["needs_confirm"] = True
                steps.append(action)
                break  # pause for the user to approve the edit/command
            steps.append(await _apply(action, workspace=root, allow_edits=allow_edits))
            history += _history_line(i, steps[-1])
        else:
            steps.append(
                {
                    "action": "stopped",
                    "thought": f"Llegué al tope de {max_steps} pasos sin terminar: pedime lo que falta.",
                }
            )

    return {"task": task, "steps": steps}
