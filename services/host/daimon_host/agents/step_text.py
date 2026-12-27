"""Lo que el agente está haciendo, dicho en castellano para la persona que mira.

Una línea por herramienta («Leyendo precios.py», «Corriendo pytest»): con el modelo local cada
paso tarda, y un «trabajando…» quieto durante minutos parece colgado.
"""

from __future__ import annotations

import re
from typing import Any

from .redact import redact

#: Mientras el modelo piensa la próxima jugada (no hay herramienta corriendo).
THINKING = "Pensando el siguiente paso…"

_MAX = 80


def _short(text: str) -> str:
    text = " ".join(text.split())
    return text if len(text) <= _MAX else text[: _MAX - 1] + "…"


def _line_number(value: Any) -> int | None:
    try:
        number = int(value)
    except (TypeError, ValueError):
        return None
    return number if number > 0 else None


def _lines(args: dict[str, Any]) -> str:
    """Qué tramo del archivo se pidió («, líneas 231–300»), o nada si se pidió entero.

    Un archivo largo se lee por tramos y cada tramo es un paso: sin el tramo, la lista repetía
    «Leí tests/test_api.py» y parecía que releía lo mismo.
    """
    first, last = _line_number(args.get("start_line")), _line_number(args.get("end_line"))
    if first and last:
        return f", líneas {first}–{last}"
    if first and first > 1:
        return f", desde la línea {first}"
    if last:
        return f", hasta la línea {last}"
    return ""


def step_text(name: str, args: dict[str, Any]) -> str:
    """El paso que está por correr, en una línea."""
    path = str(args.get("path") or "").strip()
    if name == "file_read":
        return _short(f"Leyendo {path or 'un archivo'}{_lines(args)}")
    if name == "file_edit":
        return _short(f"Editando {path or 'un archivo'}")
    if name == "file_write":
        return _short(f"Escribiendo {path or 'un archivo'}")
    if name == "list_dir":
        return _short(f"Mirando la carpeta {path or '.'}")
    if name == "grep_search":
        return _short(f"Buscando «{str(args.get('pattern') or '').strip()}»")
    if name == "run_command":
        return _short(f"Corriendo {str(args.get('command') or '').strip()}")
    return _short(f"Usando {name}")


def done_text(name: str, args: dict[str, Any]) -> str:
    """El paso que acaba de terminar, en pasado («Leí precios.py»)."""
    path = str(args.get("path") or "").strip()
    if name == "file_read":
        return _short(f"Leí {path or 'un archivo'}{_lines(args)}")
    if name == "file_edit":
        return _short(f"Edité {path or 'un archivo'}")
    if name == "file_write":
        return _short(f"Escribí {path or 'un archivo'}")
    if name == "list_dir":
        return _short(f"Miré la carpeta {path or '.'}")
    if name == "grep_search":
        return _short(f"Busqué «{str(args.get('pattern') or '').strip()}»")
    if name == "run_command":
        return _short(f"Corrí {str(args.get('command') or '').strip()}")
    return _short(f"Usé {name}")


def thinking_after(done: str | None) -> str:
    """Lo que se ve mientras el modelo piensa: leer tarda milisegundos y la app mira cada 2 s, así
    que el «pensando» es lo que la persona alcanza a ver y dice qué acaba de hacer."""
    return f"{done} · pensando el siguiente paso…" if done else THINKING


#: Lo que se guarda de la salida de un comando, y de un error, para mostrarlo en el chat.
_OUTPUT_MAX = 1500
_ERROR_MAX = 600
_BODY_MAX = 1200
#: El comando, el patrón o la ruta de un paso: un `python -c` de 20 KB viajaba entero en cada consulta.
_DETAIL_MAX = 600


def _exit_code(result: str) -> int | None:
    """El código con que terminó un comando, o None si el resultado no lo trae.

    Va en el primer renglón, o en el segundo si adelante hay una nota (`command_translator`). Más
    abajo es contenido: un log con una línea «exit=1» marcaba como fallido un `cat` que salió bien.
    """
    for line in result.split("\n", 2)[:2]:
        match = re.fullmatch(r"exit=(-?\d+)", line.strip())
        if match:
            return int(match.group(1))
    return None


def _clip(text: str, limit: int) -> str:
    # Los secretos se tapan antes de cortar: una clave partida por el tope ya no se reconoce.
    text = redact(text)
    return text if len(text) <= limit else text[:limit] + "\n… (sigue)"


def trace_entry(name: str, args: dict[str, Any], result: str) -> dict[str, Any]:
    """Un paso terminado, para la persona: qué hizo, sobre qué y qué salió.

    Es lo que el Editor dibuja en el hilo (el comando con su salida, el archivo que cambió). No
    lleva el contenido de lo que leyó: eso ya lo tiene en su carpeta y sólo engordaría la corrida.
    """
    ok = not result.startswith("error")
    if name == "run_command":
        # Corrió y terminó mal (un test que falla, un programa que no existe): se marca. El código
        # de salida va en su renglón; adelante puede haber una nota (`command_translator`).
        ok = ok and _exit_code(result) in (None, 0)
    entry: dict[str, Any] = {"tool": name, "text": done_text(name, args), "ok": ok}
    if name == "run_command":
        entry["detail"] = _clip(str(args.get("command") or "").strip(), _DETAIL_MAX)
        entry["output"] = _clip(result, _OUTPUT_MAX)
    elif name == "grep_search":
        entry["detail"] = _clip(str(args.get("pattern") or "").strip(), _DETAIL_MAX)
    else:
        entry["detail"] = _clip(str(args.get("path") or "").strip(), _DETAIL_MAX)
    if name == "file_edit" and ok:
        entry["old"] = _clip(str(args.get("old") or ""), _BODY_MAX)
        entry["new"] = _clip(str(args.get("new") or ""), _BODY_MAX)
    elif name == "file_write" and ok:
        entry["new"] = _clip(str(args.get("content") or ""), _BODY_MAX)
    if not ok and "output" not in entry:
        entry["output"] = _clip(result, _ERROR_MAX)
    return entry


#: Lo que se ve de un paso en su renglón. El comando entero y lo que salió se piden aparte.
_LINE_MAX = 160
_HEAVY = ("output", "old", "new")


def light_step(step: dict[str, Any]) -> dict[str, Any]:
    """El renglón de un paso, sin lo que salió: es lo que viaja en cada consulta de la corrida.

    La corrida se consulta cada 2 s mientras trabaja y llevaba la salida de todos los pasos de
    todas las tareas; ahora lleva el renglón y `more` dice si hay algo más para pedir
    (`GET /tasks/{id}/steps`).
    """
    light = {key: value for key, value in step.items() if key not in _HEAVY}
    detail = light.get("detail")
    clipped = isinstance(detail, str) and len(detail) > _LINE_MAX
    if clipped:
        light["detail"] = detail[:_LINE_MAX] + "…"
    if clipped or any(step.get(key) for key in _HEAVY):
        light["more"] = True
    return light


def light_steps(steps: Any) -> list[dict[str, Any]]:
    """Los renglones de una lista de pasos; lo que no es un paso se descarta."""
    if not isinstance(steps, list):
        return []
    return [light_step(step) for step in steps if isinstance(step, dict)]
