"""Guardar un archivo de la persona no le cambia los finales de línea (29/12: Daimon se instala en Windows)."""

from __future__ import annotations

import asyncio
from pathlib import Path

import pytest

from daimon_host.agents.workspace_tools import WorkspaceTools
from daimon_host.text_files import write_text


@pytest.mark.parametrize(
    ("before", "text", "after"),
    [
        (b"a\r\nb\r\n", "a\nc\n", b"a\r\nc\r\n"),  # uno de Windows sigue siendo de Windows
        (b"a\r\nb\r\n", "a\r\nc\r\n", b"a\r\nc\r\n"),  # y no se le duplica el retorno
        (b"a\nb\n", "a\nc\n", b"a\nc\n"),  # uno de Linux, en Windows también queda igual
        (b"a\r\nb\n", "a\nc\n", b"a\nc\n"),  # mezclado: como venga el texto
        (None, "a\nb\n", b"a\nb\n"),  # nuevo: como lo escribieron, en cualquier sistema
        (b"", "a\n", b"a\n"),
    ],
)
def test_cada_archivo_conserva_sus_finales_de_linea(
    tmp_path: Path, before: bytes | None, text: str, after: bytes
) -> None:
    path = tmp_path / "x.txt"
    if before is not None:
        path.write_bytes(before)
    write_text(path, text)
    assert path.read_bytes() == after


@pytest.mark.parametrize(
    ("tool", "args", "after"),
    [
        ("file_edit", {"old": "dos", "new": "DOS"}, b"uno\r\nDOS\r\ntres\r\n"),
        ("file_edit", {"old": "", "new": "cuatro\n"}, b"uno\r\ndos\r\ntres\r\ncuatro\r\n"),
        ("file_write", {"content": "uno\ndos\ntres\ncuatro\n"}, b"uno\r\ndos\r\ntres\r\ncuatro\r\n"),
    ],
)
def test_el_agente_no_cambia_las_lineas_que_no_toca(tmp_path: Path, tool: str, args: dict, after: bytes) -> None:
    # Antes una edición de un renglón pasaba todo el archivo a los finales de Linux: el diff lo mostraba entero.
    path = tmp_path / "notas.txt"
    path.write_bytes(b"uno\r\ndos\r\ntres\r\n")
    said = asyncio.run(WorkspaceTools(root=tmp_path).call(tool, {"path": "notas.txt", **args}))
    assert said.startswith("ok"), said
    assert path.read_bytes() == after
