"""El revisor nativo recibe el diff de lo que hizo quien programó, y Daimon avisa lo perdido.

En la corrida run_ca49433b (16/11) el pedido era ampliar un docstring y Mellum lo *reemplazó*; el
revisor dijo «fue correctamente añadido». Repetida con el diff delante, Mellum siguió diciendo «se
integra» 4 de 4: por eso, si el pedido era agregar y se borró algo que no vuelve, el aviso lo pone
Daimon arriba del veredicto, no el modelo.
"""

from __future__ import annotations

import asyncio
import subprocess
from pathlib import Path

import pytest

from daimon_host.agent_runtime import AgentTaskExecutor, model_agents
from daimon_host.agent_runtime.model_agents import _lost_lines
from daimon_host.agents.endpoints import AgentEndpoint
from daimon_host.agents.openai_agent import AgentOutcome
from daimon_host.agents.verify_env import VerifyEnvironment

ORIGINAL = '''def total_con_iva(items):
    """El subtotal con el IVA sumado, redondeado a 2 decimales."""
    return 0
'''
REEMPLAZADO = ORIGINAL.replace("El subtotal con el IVA sumado, redondeado a 2 decimales.", "iva va de 0 a 1.")


class _Estado:
    local = None
    cloud_backend = None
    provider_connections = None
    vision_captioner = None


def _git(ws: Path, *args: str) -> str:
    return subprocess.run(["git", "-C", str(ws), *args], check=True, capture_output=True, text=True).stdout.strip()


@pytest.fixture
def repo(tmp_path: Path, monkeypatch):
    monkeypatch.setenv("DAIMON_AGENT_SANDBOX", "off")
    ws = tmp_path / "ws"
    ws.mkdir()
    _git(ws, "init", "-q")
    _git(ws, "config", "user.email", "t@t")
    _git(ws, "config", "user.name", "t")
    (ws / "precios.py").write_text(ORIGINAL)
    _git(ws, "add", "precios.py")
    _git(ws, "commit", "-qm", "base")
    prompts: list[str] = []

    async def loop_falso(*, prompt, **_):
        prompts.append(prompt)
        return AgentOutcome(output="Se integra", model_id="mellum")

    async def preparar(workspace, timeout_s):
        return VerifyEnvironment(ready=True, verify_commands=())

    monkeypatch.setattr(model_agents, "_run_native_tool_loop", loop_falso)
    monkeypatch.setattr(
        model_agents,
        "_resolve_native_endpoint",
        lambda *_a, **_k: AgentEndpoint(base_url="http://local.test/v1", model="mellum"),
    )
    monkeypatch.setattr(model_agents, "prepare_test_environment", preparar)
    monkeypatch.setattr("daimon_host.agent_runtime.cli_agents._workspace_for_context", lambda context: ws)
    return ws, prompts


def _revisar(ws: Path, git_meta: dict | None):
    context = {
        "task": {"id": "t2", "title": "Revisar", "instructions": "Revisá", "agent_id": "native-reviewer"},
        "run": {
            "id": "r1",
            "objective": "Agregale a total_con_iva un docstring que diga que iva va de 0 a 1.",
            "workspace": str(ws),
            "policy": {"model_ref": "local", "max_steps": 6, "timeout_seconds": 120},
        },
        "session": {"metadata": {"git": git_meta} if git_meta else {}},
        "dependencies": [],
        "attachments": [],
        "is_terminal_node": True,
    }
    return asyncio.run(AgentTaskExecutor(_Estado())._run_native_reviewer(context))


def test_el_revisor_ve_la_linea_que_se_borro(repo):
    ws, prompts = repo
    base = _git(ws, "rev-parse", "HEAD")
    (ws / "precios.py").write_text(REEMPLAZADO)
    resultado = _revisar(ws, {"base_commit": base})
    (prompt,) = prompts
    assert '-    """El subtotal con el IVA sumado, redondeado a 2 decimales."""' in prompt
    assert '+    """iva va de 0 a 1."""' in prompt
    assert "se borraron y no vuelven" in prompt
    # El modelo dijo «Se integra»; el aviso va arriba igual, y no lo puede sacar.
    assert resultado.output.startswith("⚠ Aviso de Daimon")
    assert "El subtotal con el IVA sumado" in resultado.output
    assert resultado.output.endswith("Se integra")
    assert resultado.metadata["lost_lines"] == ['"""El subtotal con el IVA sumado, redondeado a 2 decimales."""']


def test_ampliar_el_docstring_no_avisa(repo):
    ws, prompts = repo
    base = _git(ws, "rev-parse", "HEAD")
    (ws / "precios.py").write_text(
        ORIGINAL.replace("redondeado a 2 decimales.", "redondeado a 2 decimales. iva va de 0 a 1.")
    )
    resultado = _revisar(ws, {"base_commit": base})
    assert "no vuelven" not in prompts[0]
    assert resultado.output == "Se integra"
    assert "lost_lines" not in resultado.metadata


def test_sin_cambios_el_revisor_lo_sabe(repo):
    ws, prompts = repo
    _revisar(ws, {"base_commit": _git(ws, "rev-parse", "HEAD")})
    assert "no dejó ningún cambio" in prompts[0]


def test_sin_punto_de_partida_no_inventa_un_diff(repo):
    ws, prompts = repo
    (ws / "precios.py").write_text(REEMPLAZADO)
    _revisar(ws, None)
    assert "Lo que cambió" not in prompts[0]


def _diff(antes: str, despues: str) -> str:
    return f"--- a/x.py\n+++ b/x.py\n@@ -1 +1 @@\n-{antes}\n+{despues}\n"


@pytest.mark.parametrize(
    ("pedido", "antes", "despues", "perdidas"),
    [
        ("Agregale un docstring", '"""Suma los ítems."""', '"""Otra cosa."""', ['"""Suma los ítems."""']),
        # Retocar la línea para agregar algo no es perderla.
        ("Agregá un parámetro x a f", "def f(a):", "def f(a, x):", []),
        ("Añadí la moneda", "return total", "return total, moneda", []),
        # Si el pedido es cambiar o arreglar, borrar es parte del trabajo.
        ("Cambiá el docstring", '"""Suma los ítems."""', '"""Otra cosa."""', []),
        ("Arreglá el IVA y agregá un test", "return a + IVA", "return a * (1 + IVA)", []),
        ("Explicame qué hace", '"""Suma los ítems."""', '"""Otra cosa."""', []),
    ],
)
def test_que_cuenta_como_perdido(pedido, antes, despues, perdidas):
    assert _lost_lines(pedido, _diff(antes, despues)) == perdidas
