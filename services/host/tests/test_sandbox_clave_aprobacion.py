"""La clave de aprobación no la lee un comando del agente, cuando hay bubblewrap (spec §8).

Sin bubblewrap en modo `auto` el encierro no existe y la clave queda legible para un comando del agente:
eso se documenta en ARCHITECTURE. Este test sólo corre donde hay `bwrap`.
"""

from __future__ import annotations

import shutil
import subprocess

import pytest

from daimon_host.agents.sandbox import sandbox_prefix
from daimon_host.config import default_config_path

pytestmark = pytest.mark.skipif(shutil.which("bwrap") is None, reason="sin bubblewrap: no hay encierro que probar")


def test_un_comando_del_agente_no_lee_la_clave_de_aprobacion(tmp_path, monkeypatch):
    home = tmp_path / "home"
    appdata = tmp_path / "appdata"
    home.mkdir()
    (appdata / "daimon").mkdir(parents=True)
    monkeypatch.setenv("HOME", str(home))
    monkeypatch.setenv("APPDATA", str(appdata))
    monkeypatch.setenv("DAIMON_AGENT_SANDBOX", "auto")
    clave = default_config_path().with_name("approval.key")
    assert clave.parent == appdata / "daimon"
    clave.write_text("a" * 64, encoding="utf-8")
    root = tmp_path / "worktree"
    root.mkdir()

    prefijo = sandbox_prefix(root, allow_writes=True, network=True)
    assert prefijo, "con bubblewrap tiene que haber encierro"
    if subprocess.run([*prefijo, "true"], capture_output=True, timeout=60).returncode != 0:
        pytest.skip("bubblewrap está instalado pero no puede armar el encierro en esta máquina")

    lectura = subprocess.run([*prefijo, "cat", str(clave)], capture_output=True, text=True, timeout=60)

    assert "a" * 64 not in lectura.stdout
    assert lectura.returncode != 0
