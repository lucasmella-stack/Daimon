"""Cada herramienta de un bot tiene su texto en la charla, en el escritorio y en el teléfono.

Sin texto, la charla decía «Pensando…» mientras el bot buscaba en el correo o programaba algo:
no se veía qué hacía (idea de OpenBot, los pasos del turno en palabras).
"""

from __future__ import annotations

import re
from pathlib import Path

import pytest

from daimon_host.bots.computer_tools import NOMBRES_PC
from daimon_host.bots.jobs import JobStore
from daimon_host.bots.mail_tools import NOMBRES_CORREO
from daimon_host.bots.server_tools import NOMBRES_SERVIDORES
from daimon_host.bots.store import CREATOR_THREAD, BotStore
from daimon_host.bots.tools import BotTools

ROOT = Path(__file__).resolve().parents[3]
VISTAS = [ROOT / "apps/shell/src/components/bots/BotChatView.tsx", ROOT / "apps/mobile/app/chat/[thread].tsx"]


def _labels(path: Path) -> set[str]:
    block = re.search(r"const STEP_LABELS: Record<string, string> = \{(.*?)\n\};", path.read_text(), re.S)
    assert block, f"{path} no tiene STEP_LABELS"
    return set(re.findall(r"^\s*([a-z_]+):", block.group(1), re.M))


def _bot_tools(tmp_path: Path) -> set[str]:
    store = BotStore(tmp_path / "bots.db")
    bot = store.create_bot(name="Ecobot", mission="Cuidar las plantas.")
    jobs = JobStore(store)
    names = set(BotTools(store, CREATOR_THREAD).names())
    names |= set(BotTools(store, bot["id"], jobs=jobs).names())
    return names | set(NOMBRES_CORREO) | set(NOMBRES_SERVIDORES) | set(NOMBRES_PC)


@pytest.mark.parametrize("vista", VISTAS, ids=["escritorio", "telefono"])
def test_cada_herramienta_de_bot_tiene_su_texto(vista: Path, tmp_path: Path) -> None:
    missing = _bot_tools(tmp_path) - _labels(vista)
    assert not missing, f"{vista.name}: falta el texto de {sorted(missing)} en STEP_LABELS"
