"""Los tipos de Estudio son los mismos en el host y en el core del shell.

El host valida `kind` con su `StudyKind`; el shell arma el menú con el suyo. Si uno suma un tipo y el
otro no, el menú ofrece algo que el host rechaza con 422, o el host arma algo que el shell no sabe
dibujar.
"""

from __future__ import annotations

import re
from pathlib import Path
from typing import get_args

from daimon_host.project_study import _SHAPES, StudyKind

CORE = Path(__file__).resolve().parents[3] / "packages" / "core" / "src" / "projects.ts"


def _ts_kinds() -> set[str]:
    match = re.search(r"export type StudyKind\s*=\s*([^;]+);", CORE.read_text(encoding="utf-8"))
    assert match, f"no encontré `export type StudyKind` en {CORE}"
    return set(re.findall(r'"([a-z_]+)"', match.group(1)))


def test_el_core_y_el_host_tienen_los_mismos_tipos_de_estudio() -> None:
    assert _ts_kinds() == set(get_args(StudyKind))


def test_cada_tipo_tiene_su_forma_en_el_host() -> None:
    assert set(_SHAPES) == set(get_args(StudyKind))
