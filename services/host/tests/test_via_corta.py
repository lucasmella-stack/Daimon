"""La vía corta: con el modelo local, una corrida de código es programar y revisar.

Medido el 13/11/2026 en la PC con Mellum: un arreglo de una línea tardó 974 s y 775 de ellos fueron
del investigador leyendo el repo; el programador tardó 74 s. El banco que mide a Mellum (22 % de la
historia resuelta) corre al programador solo, sin investigador ni planificador: la vía corta es la
configuración medida. Con la nube, o en Plan y Consulta, nada cambia. `short` en el pedido la fuerza
en cualquiera de los dos sentidos.

Sin coordinador (16/11/2026): en tareas chicas con Mellum tardaba 60–66 s en repetir lo que ya
dicen el programador (qué tocó, qué verificó) y el revisor (si conviene integrar).
"""

from __future__ import annotations

from pathlib import Path

import pytest
from test_coding_workflow import _repo

from daimon_host.agent_kernel import AgentKernelStore
from daimon_host.agent_kernel.presets import _coding_team_tasks
from daimon_host.coding_workflow import CodingRunCreate, CodingWorkflowService

LARGA = ["native-researcher", "native-planner", "native-coder", "native-reviewer", "coordinator"]
CORTA = ["native-coder", "native-reviewer"]


def _start(tmp_path: Path, **kwargs) -> dict:
    _repo(tmp_path)
    service = CodingWorkflowService(
        AgentKernelStore(tmp_path / "kernel.db"),
        workspace_root=tmp_path,
        runtime_root=tmp_path / ".runtime" / "worktrees",
    )
    request = {
        "objective": "Arreglar la cuenta",
        "workspace": "repos/demo",
        "writer_agent": "native-coder",
        "model_ref": "local",
        "idempotency_key": "via-corta-0001",
        **kwargs,
    }
    return service.start(CodingRunCreate(**request))["run"]


def test_con_el_modelo_local_la_corrida_es_programar_y_revisar(tmp_path):
    run = _start(tmp_path)
    assert sorted(t["agent_id"] for t in run["tasks"]) == sorted(CORTA)
    assert run["policy"]["short"] is True


def test_en_la_via_corta_el_programador_no_espera_a_nadie(tmp_path):
    run = _start(tmp_path)
    coder = next(t for t in run["tasks"] if t["agent_id"] == "native-coder")
    assert coder["depends"] == []
    assert "dependencias" not in coder["instructions"], "no hay hallazgos previos que usar"


@pytest.mark.parametrize("model_ref", ["cloud", "connection:pc_1/deepseek-flash"])
def test_con_la_nube_sigue_la_corrida_larga(tmp_path, model_ref):
    run = _start(tmp_path, model_ref=model_ref)
    assert sorted(t["agent_id"] for t in run["tasks"]) == sorted(LARGA)
    assert run["policy"]["short"] is False


def test_plan_necesita_al_planificador(tmp_path):
    run = _start(tmp_path, run_mode="plan")
    assert "native-planner" in [t["agent_id"] for t in run["tasks"]]
    assert run["policy"]["short"] is False


def test_se_puede_pedir_la_larga_con_el_local(tmp_path):
    run = _start(tmp_path, short=False)
    assert sorted(t["agent_id"] for t in run["tasks"]) == sorted(LARGA)


def test_se_puede_pedir_la_corta_con_la_nube(tmp_path):
    run = _start(tmp_path, model_ref="cloud", short=True)
    assert sorted(t["agent_id"] for t in run["tasks"]) == sorted(CORTA)


def test_un_escritor_de_consola_no_toma_la_via_corta(tmp_path):
    """Codex o Claude Code no leen el repo con las herramientas del host: el investigador sí les sirve."""
    run = _start(tmp_path, writer_agent="codex")
    assert run["policy"]["short"] is False
    assert "researcher" in [t["agent_id"] for t in run["tasks"]]


def test_la_plantilla_corta_sin_qwen():
    tasks = _coding_team_tasks("objetivo", "native-coder", short=True)
    assert [t.client_id for t in tasks] == ["implementation", "review"]


def test_la_plantilla_corta_con_qwen_tampoco_cierra_con_el_coordinador():
    tasks = _coding_team_tasks("objetivo", "native-coder", short=True, qwen_review=True)
    assert [t.client_id for t in tasks] == ["implementation", "qwen-review", "review"]
