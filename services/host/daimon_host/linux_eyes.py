"""Los ojos afuera en Linux: la ventana activa por accesibilidad (AT-SPI).

La spec del acompañante (§3.3, D1): el texto de las ventanas se lee en local, siempre,
y la imagen queda de respaldo. En Linux ese texto lo da AT-SPI, que vive en PyGObject;
el host no lo tiene ni lo suma (sigue con sus dependencias), así que la lectura la hace
un ayudante con el Python del sistema, igual que la captura y la estela del escritorio.

Lo que devuelve tiene la forma de `ComputerSession.snapshot` en Windows, con dos cosas
más: el lugar de cada control en el escritorio (para hacer clic) y `pointed`, el control
que la persona señaló con la estela.
"""

from __future__ import annotations

import json
import subprocess
from pathlib import Path
from typing import Any

SYSTEM_PYTHON = "/usr/bin/python3"
HELPER = Path(__file__).resolve().parent / "helpers" / "atspi_snapshot.py"
TIMEOUT_S = 10.0


def snapshot(point: tuple[int, int] | None = None) -> dict[str, Any]:
    """La ventana activa; con `point` (coordenadas de escritorio), también el control señalado."""
    args = ["--point", str(point[0]), str(point[1])] if point else []
    try:
        output = _run_helper(args)
    except (OSError, subprocess.SubprocessError) as exc:
        return _empty(f"no se pudo leer la ventana: {exc}")
    return parse_helper_output(output)


def parse_helper_output(stdout: str) -> dict[str, Any]:
    """La línea del ayudante, con los controles numerados (`ref` 1..n) en el orden en que vinieron."""
    text = stdout.strip()
    if text.startswith("ERROR"):
        return _empty(text[len("ERROR") :].strip())
    try:
        data = json.loads(text)
    except ValueError:
        return _empty("el ayudante de accesibilidad no devolvió nada legible")
    if not isinstance(data, dict):
        return _empty("el ayudante de accesibilidad devolvió algo inesperado")
    elements = [
        {"ref": index, **element}
        for index, element in enumerate(data.get("elements") or [], start=1)
        if isinstance(element, dict)
    ]
    return {
        "window": str(data.get("window") or ""),
        "app": str(data.get("app") or ""),
        "elements": elements,
        "pointed": data.get("pointed") if isinstance(data.get("pointed"), dict) else None,
        # El control con el foco: `computer_policy.refuses` no escribe en una contraseña.
        "focused": data.get("focused") if isinstance(data.get("focused"), dict) else None,
        "box": data.get("box") if isinstance(data.get("box"), dict) else None,
    }


def _empty(reason: str) -> dict[str, Any]:
    return {"window": "", "app": "", "elements": [], "pointed": None, "focused": None, "error": reason}


def _run_helper(args: list[str]) -> str:
    done = subprocess.run(
        [SYSTEM_PYTHON, "-I", str(HELPER), *args],
        capture_output=True,
        text=True,
        timeout=TIMEOUT_S,
        cwd="/",
        check=False,
    )
    return done.stdout
