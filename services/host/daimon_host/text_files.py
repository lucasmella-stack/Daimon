"""Guardar el texto de una persona sin cambiarle lo que no se tocó: los finales de línea de cada archivo."""

from __future__ import annotations

from pathlib import Path


def write_text(path: Path, text: str, *, errors: str = "strict") -> None:
    """Escribe `text` con los finales de línea que el archivo ya tenía.

    `Path.write_text` pone los del sistema: en Windows volvía `\\r\\n` cada renglón (y `\\r\\r\\n` los que
    ya lo eran), y en Linux editar una línea de un archivo de Windows le cambiaba todas las demás.
    """
    before = path.read_bytes() if path.is_file() else b""
    if (endings := before.count(b"\r\n")) and endings == before.count(b"\n"):
        text = text.replace("\r\n", "\n").replace("\n", "\r\n")
    path.write_bytes(text.encode("utf-8", errors))
