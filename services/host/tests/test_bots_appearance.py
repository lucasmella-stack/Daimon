"""El vocabulario de apariencia de los bots es el mismo que dibuja el shell.

Un id que el host acepte y el shell no sepa dibujar deja un bot sin cara; por
eso el test lee los `.ts` del shell en vez de repetir la lista.
"""

from __future__ import annotations

import random
import re
from pathlib import Path

from daimon_host.bots.appearance import EYE_STYLE_IDS, SHELL_COLOR_IDS, random_look

AVATAR = Path(__file__).resolve().parents[3] / "apps" / "shell" / "src" / "components" / "avatar"


def _ts_string_list(source: str, name: str) -> tuple[str, ...]:
    match = re.search(rf"export const {name}\b[^=]*=\s*\[(.*?)\]", source, re.S)
    assert match, f"no encontré {name} en el shell"
    return tuple(re.findall(r'"([^"]+)"', match.group(1)))


def test_las_carcasas_son_las_del_shell():
    shell = _ts_string_list((AVATAR / "shells.ts").read_text(encoding="utf-8"), "SHELL_COLOR_IDS")
    assert len(shell) == 13
    assert shell == SHELL_COLOR_IDS


def test_los_ojos_son_los_del_shell():
    shell = _ts_string_list((AVATAR / "eyes.ts").read_text(encoding="utf-8"), "EYE_STYLE_IDS")
    assert len(shell) == 3
    assert shell == EYE_STYLE_IDS


def test_el_aspecto_al_azar_es_valido_y_varia():
    looks = {random_look(random.Random(seed)) for seed in range(200)}
    assert all(eyes in EYE_STYLE_IDS and shell in SHELL_COLOR_IDS for eyes, shell in looks)
    assert len({eyes for eyes, _ in looks}) > 1
    assert len({shell for _, shell in looks}) > 1
