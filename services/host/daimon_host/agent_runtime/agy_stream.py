"""La salida de Gemini (Antigravity CLI, `agy -p --output-format stream-json`) leída como pasos.

Lo mismo que `claude_stream` para Claude Code: cada herramienta queda como el paso del agente
nativo («Leí calc.py», «Edité app.py»), así el hilo del Editor lo dibuja igual.

Eventos (comprobados con el programa real, 1.5.30, el 13/12/2026; el resto se ignora):

- `init`: `conversation_id`, con el que la sesión retoma la conversación (`--conversation`).
- `step_update` con `step_type: tool`: `state` ACTIVE cuando arranca y DONE cuando termina;
  `tool_name` y `tool_info.parameters` (`Path`, `CommandLine`, `query`…). La salida sólo viene en
  `run_command` (`tool_info.output`).
- `step_update` con `step_type: agent_response`: el texto, en pedazos (`text_delta`).
- `result`: `status` (`SUCCESS` si anduvo), `response`, `usage` y `denied_actions`: lo que pidió y
  no tenía permiso. Una acción negada termina la corrida con la respuesta vacía.
"""

from __future__ import annotations

import json
import re
from collections.abc import Callable
from pathlib import Path
from typing import Any

from ..agents.step_text import step_text, trace_entry

#: El aviso que `agy` antepone a la salida cuando el gancho de Daimon cambió el comando.
_HOOK_NOTICE = "A pre-tool hook changed the arguments of this tool call before it ran."


def _relative(raw: Any, workspace: Path) -> str:
    text = str(raw or "").strip()
    if not text or not Path(text).is_absolute():
        return text
    try:
        return Path(text).resolve().relative_to(workspace.resolve()).as_posix()
    except (ValueError, OSError):
        return text


def _native_step(name: str, params: dict[str, Any], workspace: Path) -> tuple[str, dict[str, Any]]:
    """La herramienta de `agy` dicha como la del agente nativo, que es lo que el hilo dibuja."""
    path = _relative(params.get("Path") or params.get("AbsolutePath") or params.get("TargetFile"), workspace)
    if name in ("read_file", "view_file"):
        return "file_read", {"path": path}
    if name in ("edit_file", "replace_file_content", "multi_replace_file_content", "sed_file"):
        # `agy` no manda qué cambió: el diff de la corrida lo muestra entero.
        return "file_edit", {"path": path, "old": "", "new": ""}
    if name in ("write_file", "write_to_file"):
        return "file_write", {"path": path, "content": ""}
    if name in ("list_dir",):
        return "list_dir", {"path": path}
    if name in ("grep_search", "find_by_name"):
        return "grep_search", {
            "pattern": str(params.get("Query") or params.get("Pattern") or params.get("query") or "")
        }
    if name == "run_command":
        return "run_command", {"command": str(params.get("CommandLine") or "")}
    if name in ("search_web", "read_url_content"):
        return "la web", {}
    return name, {}


_EXIT = re.compile(r"Command exited with code (-?\d+)\.\s*(?:Command output:\n)?", re.DOTALL)


def _command_output(raw: Any) -> str:
    """La salida como la deja el agente nativo: `exit=N` arriba (así un comando fallido sale en rojo)."""
    text = str(raw or "")
    if text.startswith(_HOOK_NOTICE):
        # El aviso sigue con «Changed: CommandLine.» y una línea en blanco: es de Daimon, no del comando.
        text = text.split("\n\n", 1)[1] if "\n\n" in text else ""
    match = _EXIT.match(text)
    if match:
        text = f"exit={match.group(1)}\n{text[match.end() :]}"
    return text.replace("\r\n", "\n").strip()


class AgyStream:
    """Lee los renglones de una corrida y avisa cada paso. Al final tiene la respuesta y el uso."""

    def __init__(
        self,
        workspace: Path,
        *,
        on_report: Callable[[str], None] | None = None,
        on_step: Callable[[dict[str, Any]], None] | None = None,
    ) -> None:
        self.workspace = workspace
        self.on_report = on_report
        self.on_step = on_step
        self.output = ""
        self.is_error = False
        self.finished = False
        #: Si el modelo llegó a hacer algo: de ahí para atrás no se reintenta sin la conversación.
        self.started = False
        self.usage: dict[str, Any] = {}
        self.conversation_id: str | None = None
        self._text: list[str] = []

    def feed(self, line: str) -> None:
        """Un renglón de la salida. Lo que no se entiende se ignora: el programa suma eventos nuevos."""
        line = line.strip()
        if not line:
            return
        try:
            event = json.loads(line)
        except json.JSONDecodeError:
            return
        if not isinstance(event, dict):
            return
        kind = event.get("event")
        if kind == "init" and isinstance(event.get("conversation_id"), str):
            self.conversation_id = event["conversation_id"]
        elif kind == "step_update" and isinstance(event.get("step_update"), dict):
            self._step(event["step_update"])
        elif kind == "result" and isinstance(event.get("result"), dict):
            self._result(event["result"])

    def _step(self, step: dict[str, Any]) -> None:
        kind = step.get("step_type")
        if kind == "agent_response":
            self.started = True
            if isinstance(step.get("text_delta"), str):
                self._text.append(step["text_delta"])
            return
        if kind != "tool":
            return
        self.started = True
        info = step.get("tool_info") if isinstance(step.get("tool_info"), dict) else {}
        params = info.get("parameters") if isinstance(info.get("parameters"), dict) else {}
        name, args = _native_step(str(step.get("tool_name") or info.get("name") or ""), params, self.workspace)
        if step.get("state") == "ACTIVE":
            if self.on_report:
                self.on_report(step_text(name, args))
        elif step.get("state") == "DONE" and self.on_step:
            # Lo que leyó no se guarda: ya está en la carpeta y sólo engordaría la corrida.
            result = _command_output(info.get("output")) if name == "run_command" else "ok"
            self.on_step(trace_entry(name, args, result))

    def _result(self, result: dict[str, Any]) -> None:
        self.finished = True
        if isinstance(result.get("conversation_id"), str):
            self.conversation_id = result["conversation_id"]
        usage = result.get("usage")
        self.usage = usage if isinstance(usage, dict) else {}
        self.output = str(result.get("response") or "").strip() or "".join(self._text).strip()
        self.is_error = result.get("status") != "SUCCESS"
        denied = [
            str(item.get("action") or "") for item in result.get("denied_actions") or [] if isinstance(item, dict)
        ]
        if denied and not self.output:
            # Sin esto la corrida terminaba «bien» y muda: Gemini quiso algo que no se le permite.
            self.is_error = True
            self.output = f"Gemini quiso usar {', '.join(sorted(set(denied)))} y no tiene permiso acá; no siguió."
