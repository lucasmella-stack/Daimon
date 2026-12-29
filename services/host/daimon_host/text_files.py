"""Guardar el texto de una persona sin cambiarle lo que no se tocó: los finales de línea de cada archivo."""

from __future__ import annotations

import os
from contextlib import suppress
from pathlib import Path


def write_text(path: Path, text: str, *, errors: str = "strict") -> None:
    """Escribe `text` con los finales de línea que el archivo ya tenía.

    `Path.write_text` pone los del sistema: en Windows volvía `\\r\\n` cada renglón (y `\\r\\r\\n` los que
    ya lo eran), y en Linux editar una línea de un archivo de Windows le cambiaba todas las demás.
    """
    before, saved_at = (path.read_bytes(), int(path.stat().st_mtime)) if path.is_file() else (b"", 0)
    if (endings := before.count(b"\r\n")) and endings == before.count(b"\n"):
        text = text.replace("\r\n", "\n").replace("\n", "\r\n")
    path.write_bytes(text.encode("utf-8", errors))
    if path.suffix == ".py" and int((now := path.stat()).st_mtime) <= saved_at:
        # Python mira los segundos y el tamaño para saber si un archivo cambió: con dos ediciones en el mismo segundo
        # corría la versión anterior, y una prueba ya arreglada seguía en rojo.
        with suppress(PermissionError):  # un archivo de otro dueño se deja escribir, pero no cambiarle la fecha
            os.utime(path, (now.st_atime, saved_at + 1))
