"""La salida de Claude Code renglón por renglón (`--output-format stream-json`), leída como pasos.

Con `--output-format json` el programa trabaja en silencio y entrega todo al final: en el hilo del
Editor una corrida de minutos se veía quieta.
Con `stream-json` escribe un evento JSON por renglón; acá cada herramienta que usa se traduce al
mismo paso que deja el agente nativo («Leí precios.py», «Edité app.py» con lo que cambió), así el
hilo lo dibuja igual.

Eventos que importan (el resto se ignora, y un renglón que no es JSON también):

- `assistant`: `message.content` trae bloques `tool_use` (`id`, `name`, `input`) → el paso que
  arranca.
- `user`: bloques `tool_result` (`tool_use_id`, `is_error`, `content`) → el paso que terminó.
- `result`: la respuesta final, el uso y si falló.

La forma de los bloques es la de la API de mensajes; los nombres de los parámetros de cada
herramienta (`file_path`, `old_string`…) se comprobaron contra una transcripción local el
29/11/2026. No se probó contra una corrida en vivo.
"""

from __future__ import annotations

import json
from collections.abc import Callable
from pathlib import Path
from typing import Any

from ..agents.step_text import step_text, trace_entry

#: Lo que se guarda del error de una herramienta.
_ERROR_MAX = 600


def _relative(raw: Any, workspace: Path) -> str:
    """La ruta como la ve la persona: relativa a la carpeta de la sesión si está adentro."""
    text = str(raw or "").strip()
    # Una ruta relativa ya lo es a la carpeta de la sesión, que es donde corre el programa.
    if not text or not Path(text).is_absolute():
        return text
    try:
        return str(Path(text).resolve().relative_to(workspace.resolve()))
    except (ValueError, OSError):
        return text


def _as_int(value: Any) -> int | None:
    try:
        return int(value)
    except (TypeError, ValueError):
        return None


def _native_step(name: str, tool_input: dict[str, Any], workspace: Path) -> tuple[str, dict[str, Any]]:
    """La herramienta de Claude Code dicha como la del agente nativo, que es lo que el hilo dibuja."""
    path = _relative(tool_input.get("file_path") or tool_input.get("path"), workspace)
    if name == "Read":
        args: dict[str, Any] = {"path": path}
        offset, limit = _as_int(tool_input.get("offset")), _as_int(tool_input.get("limit"))
        if offset and offset > 0:
            args["start_line"] = offset
            if limit and limit > 0:
                args["end_line"] = offset + limit - 1
        elif limit and limit > 0:
            args["end_line"] = limit
        return "file_read", args
    if name == "Edit":
        return "file_edit", {
            "path": path,
            "old": str(tool_input.get("old_string") or ""),
            "new": str(tool_input.get("new_string") or ""),
        }
    if name == "Write":
        return "file_write", {"path": path, "content": str(tool_input.get("content") or "")}
    if name == "Grep":
        return "grep_search", {"pattern": str(tool_input.get("pattern") or "")}
    if name == "Glob":
        # Buscar archivos por nombre: en el hilo es una búsqueda con ese patrón.
        return "grep_search", {"pattern": str(tool_input.get("pattern") or "")}
    if name == "Bash":
        return "run_command", {"command": str(tool_input.get("command") or "")}
    if name.startswith("mcp__mismem__"):
        # En el hilo se lee «Usando misMEM», no el nombre interno de la herramienta.
        return "misMEM", {}
    if name in ("WebSearch", "WebFetch"):
        return "la web", {}
    return name, {}


def _result_text(content: Any) -> str:
    """El texto de un `tool_result`: viene como cadena o como lista de bloques de texto."""
    if isinstance(content, str):
        return content
    if isinstance(content, list):
        return "\n".join(str(block.get("text") or "") for block in content if isinstance(block, dict))
    return ""


class ClaudeStream:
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
        #: Si el modelo llegó a contestar algo (aunque después fallara): de ahí para atrás no se reintenta.
        self.started = False
        self.usage: dict[str, Any] = {}
        self.session_id: str | None = None
        self._pending: dict[str, tuple[str, dict[str, Any]]] = {}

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
        kind = event.get("type")
        if kind == "assistant":
            self.started = True
            self._started(event)
        elif kind == "user":
            self._ended(event)
        elif kind == "result" or (kind is None and "result" in event):
            # Sin `type` es el objeto único de `--output-format json`: se lee igual.
            self._result(event)
        if isinstance(event.get("session_id"), str):
            self.session_id = event["session_id"]

    def _blocks(self, event: dict[str, Any], block_type: str) -> list[dict[str, Any]]:
        message = event.get("message")
        content = message.get("content") if isinstance(message, dict) else None
        if not isinstance(content, list):
            return []
        return [block for block in content if isinstance(block, dict) and block.get("type") == block_type]

    def _started(self, event: dict[str, Any]) -> None:
        for block in self._blocks(event, "tool_use"):
            tool_input = block.get("input") if isinstance(block.get("input"), dict) else {}
            if block.get("name") == "ToolSearch":
                continue  # buscar una herramienta no es un paso que le diga algo a la persona
            name, args = _native_step(str(block.get("name") or ""), tool_input, self.workspace)
            self._pending[str(block.get("id") or "")] = (name, args)
            if self.on_report:
                self.on_report(step_text(name, args))

    def _ended(self, event: dict[str, Any]) -> None:
        for block in self._blocks(event, "tool_result"):
            started = self._pending.pop(str(block.get("tool_use_id") or ""), None)
            if started is None:
                continue
            name, args = started
            if block.get("is_error"):
                result = "error: " + _result_text(block.get("content"))[:_ERROR_MAX]
            elif name == "run_command":
                result = _result_text(block.get("content"))
            else:
                # Lo que leyó no se guarda: ya está en la carpeta y sólo engordaría la corrida.
                result = "ok"
            if self.on_step:
                self.on_step(trace_entry(name, args, result))

    def _result(self, event: dict[str, Any]) -> None:
        self.finished = True
        self.is_error = bool(event.get("is_error"))
        self.output = str(event.get("result") or "").strip()
        usage = event.get("usage")
        self.usage = usage if isinstance(usage, dict) else {}
