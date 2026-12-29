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
- `system`: `init` trae cómo quedó cada conector; `api_retry`, que no pudo hablar con su servidor.
- `stream_event` (cada pedacito que escribe) y `system/thinking_tokens` (mientras piensa) son la señal
  de que Claude contesta. Sin ellas y sin una herramienta trabajando, está callado (`tick`).

La forma de los bloques es la de la API de mensajes; los nombres de los parámetros de cada
herramienta (`file_path`, `old_string`…) se comprobaron contra una transcripción local el
29/11/2026. No se probó contra una corrida en vivo.
"""

from __future__ import annotations

import asyncio
import json
import time
from collections.abc import Callable
from pathlib import Path
from typing import Any

from ..agents.step_text import step_text, thinking_after, trace_entry

#: Lo que se guarda del error de una herramienta.
_ERROR_MAX = 600
#: Los segundos de silencio que se aguantan sin decir nada, y cada cuánto se mira. Con la señal colgada
#: (sin cortarse) el programa calla hasta diez minutos (2.1.354, 28/12) y parecía que trabajaba en bucle.
SILENCE_S = 30.0
CHECK_S = 5.0


def _relative(raw: Any, workspace: Path) -> str:
    """La ruta como la ve la persona: relativa a la carpeta de la sesión si está adentro."""
    text = str(raw or "").strip()
    # Una ruta relativa ya lo es a la carpeta de la sesión, que es donde corre el programa.
    if not text or not Path(text).is_absolute():
        return text
    try:
        return Path(text).resolve().relative_to(workspace.resolve()).as_posix()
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
    if name.startswith("mcp__"):
        server, _, tool = name.removeprefix("mcp__").partition("__")
        return f"{tool} de {server}", {}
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
        clock: Callable[[], float] = time.monotonic,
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
        self._clock = clock
        self._heard = clock()
        self._last_done: str | None = None
        #: El cartel habla de una espera; con `_silent`, de que no contesta (ese se actualiza solo).
        self._waiting = self._silent = False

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
        self._heard = self._clock()
        kind = event.get("type")
        if kind == "system":
            self._system(event)
        elif kind == "stream_event":
            self._alive()
        elif kind == "assistant":
            self.started = True
            self._alive()
            self._started(event)
        elif kind == "user":
            self._ended(event)
        elif kind == "result" or (kind is None and "result" in event):
            # Sin `type` es el objeto único de `--output-format json`: se lee igual.
            self._result(event)
        if isinstance(event.get("session_id"), str):
            self.session_id = event["session_id"]

    def _system(self, event: dict[str, Any]) -> None:
        subtype = event.get("subtype")
        if subtype == "init":
            self._connected(event)
            self._think()
        elif subtype == "api_retry":
            self._retrying(event)
        elif subtype == "thinking_tokens":
            self._alive()
        elif subtype == "status" and event.get("status") == "compacting":
            self._wait("Resumiendo lo charlado para hacer lugar")

    def connecting(self) -> None:
        """Lanzado con conectores: hasta que contestan, el programa no dice nada (medido: 20 s con uno caído)."""
        self._wait("Conectando con tus conectores")

    async def watch(self) -> None:
        """Mira el reloj mientras el programa corre; se cancela al terminar."""
        while True:
            await asyncio.sleep(CHECK_S)
            self.tick()

    def tick(self) -> None:
        """Si hace rato que no llega nada y no hay con qué explicarlo, se dice."""
        silent = self._clock() - self._heard
        explained = self.finished or self._pending or (self._waiting and not self._silent)
        if explained or silent < SILENCE_S:
            return
        how_long = f"{int(silent)} s" if silent < 60 else f"{int(silent // 60)} min"
        self._wait(f"Claude no contesta hace {how_long}: puede ser la conexión", silent=True)

    def _say(self, text: str) -> None:
        if self.on_report:
            self.on_report(text)

    def _wait(self, text: str, *, silent: bool = False) -> None:
        self._waiting, self._silent = True, silent
        self._say(text)

    def _think(self) -> None:
        self._waiting = self._silent = False
        self._say(thinking_after(self._last_done))

    def _alive(self) -> None:
        """Llegó algo del modelo: si el cartel hablaba de una espera, se va."""
        if self._waiting:
            self._think()

    def _connected(self, event: dict[str, Any]) -> None:
        """Los que no anduvieron quedan como un paso: sin eso, Claude dice que no los tiene y no se sabe por qué."""
        for server in event.get("mcp_servers") or []:
            name, status = (server.get("name"), server.get("status")) if isinstance(server, dict) else (None, None)
            if not self.on_step or not name or status == "connected":
                continue
            if status == "pending":
                text = f"{name} tarda en conectarse: arranqué sin esperarlo"
            else:
                text = f"Conexión con {name}"
            self.on_step({"tool": "connector", "text": text, "ok": status == "pending"})

    def _retrying(self, event: dict[str, Any]) -> None:
        """No pudo hablar con su servidor y prueba de nuevo solo, hasta diez veces y cada vez más espaciado.

        Sin decirlo, con poca señal son minutos de «trabajando» que parecen colgados.
        """
        attempt, most = _as_int(event.get("attempt")), _as_int(event.get("max_retries"))
        count = f" ({attempt} de {most})" if attempt and most else ""
        # Con código, el servidor contestó: no es la señal.
        cause = "Claude está con problemas" if event.get("error_status") else "Sin conexión con Claude"
        self._wait(f"{cause}, probando de nuevo{count}")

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
            self._say(step_text(name, args))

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
            entry = trace_entry(name, args, result)
            self._last_done = entry["text"]
            if self.on_step:
                self.on_step(entry)
            if self._pending:
                self._say(step_text(*list(self._pending.values())[-1]))
            else:
                self._think()

    def _result(self, event: dict[str, Any]) -> None:
        self.finished = True
        self.is_error = bool(event.get("is_error"))
        self.output = str(event.get("result") or "").strip()
        usage = event.get("usage")
        self.usage = usage if isinstance(usage, dict) else {}
