"""Todo el código de services/host tiene que compilar.

`ruff check` no ve esta clase de error: `retrain_trigger.py` llevaba tiempo
sin poder importarse por un `global` declarado después de usar el nombre, y
ruff lo daba por limpio — es un error de compilación, no de parseo. Como el
único trabajo automático que corre sobre este árbol es ruff, el script del
Sensei podía estar roto sin que nadie se enterara hasta ejecutarlo.
"""

from __future__ import annotations

import py_compile
from pathlib import Path

import pytest

HOST = Path(__file__).resolve().parents[1]
EXCLUIDOS = {".venv", "__pycache__", "build", "dist", ".ruff_cache"}

ARCHIVOS = sorted(path for path in HOST.rglob("*.py") if not EXCLUIDOS & set(path.relative_to(HOST).parts))


def test_hay_archivos_que_revisar():
    assert len(ARCHIVOS) > 50


@pytest.mark.parametrize("path", ARCHIVOS, ids=lambda p: str(p.name))
def test_el_archivo_compila(path: Path):
    py_compile.compile(str(path), cfile=str(path.with_suffix(".pyc-test")), doraise=True)
    path.with_suffix(".pyc-test").unlink(missing_ok=True)
