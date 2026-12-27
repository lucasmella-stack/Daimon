"""Bifurcar una respuesta: la sesión nueva arranca sabiendo de dónde viene."""

from __future__ import annotations

import subprocess
from pathlib import Path

from daimon_host.agent_kernel import AgentKernelStore
from daimon_host.agent_runtime.prompts import _execution_prompt
from daimon_host.coding_workflow import CodingRunCreate, CodingWorkflowService, ForkSeed


def _repo(root: Path) -> Path:
    repo = root / "repos" / "demo"
    repo.mkdir(parents=True)
    for args in (
        ["init", "-b", "main"],
        ["config", "user.email", "test@daimon.local"],
        ["config", "user.name", "Daimon Test"],
    ):
        subprocess.run(["git", *args], cwd=repo, check=True, capture_output=True)
    (repo / "app.py").write_text("answer = 41\n", encoding="utf-8")
    subprocess.run(["git", "add", "app.py"], cwd=repo, check=True, capture_output=True)
    subprocess.run(["git", "commit", "-m", "initial"], cwd=repo, check=True, capture_output=True)
    return repo


def _request(key: str, **extra) -> CodingRunCreate:
    return CodingRunCreate(
        objective="Agregá el test que falta", workspace="repos/demo", model_ref="local", idempotency_key=key, **extra
    )


def _service(tmp_path) -> CodingWorkflowService:
    _repo(tmp_path)
    store = AgentKernelStore(tmp_path / "kernel.db")
    return CodingWorkflowService(store, workspace_root=tmp_path, runtime_root=tmp_path / ".runtime" / "worktrees")


def test_la_sesion_bifurcada_nace_con_lo_que_se_pidio_y_se_contesto(tmp_path) -> None:
    service = _service(tmp_path)
    seed = ForkSeed(objective="¿Qué hace app.py?", answer="Define answer = 41. " + "x" * 9_000)

    started = service.start(_request("bifurcar-request-0001", fork_from=seed))

    forked = started["run"]["policy"]["forked_from"]
    assert forked["objective"] == "¿Qué hace app.py?"
    assert forked["answer"].startswith("Define answer = 41.")
    assert len(forked["answer"]) == 6_000  # acotado: viaja en el pedido de cada agente
    assert started["run"]["policy"]["previous_turns"] == []


def test_sin_bifurcar_no_viaja_nada(tmp_path) -> None:
    started = _service(tmp_path).start(_request("bifurcar-request-0002"))

    assert started["run"]["policy"]["forked_from"] is None


def test_una_sesion_que_sigue_no_toma_la_semilla(tmp_path) -> None:
    service = _service(tmp_path)
    first = service.start(_request("bifurcar-request-0003"))
    service.store.cancel_run(first["run"]["id"])

    seed = ForkSeed(objective="otra", answer="de otra sesión")
    second = service.start(_request("bifurcar-request-0004", session_id=first["session"]["id"], fork_from=seed))

    assert second["session"]["id"] == first["session"]["id"]
    assert second["run"]["policy"]["forked_from"] is None


def test_el_agente_lee_de_donde_viene_y_que_la_carpeta_es_nueva() -> None:
    context = {
        "task": {"title": "Implementar y probar", "instructions": "Implementá"},
        "run": {
            "objective": "Agregá el test que falta",
            "policy": {"forked_from": {"objective": "¿Qué hace app.py?", "answer": "Define answer = 41."}},
        },
    }

    prompt = _execution_prompt(context)

    assert prompt.startswith("# De dónde viene esta sesión")
    assert "NO tiene los cambios" in prompt
    assert "Se había pedido: ¿Qué hace app.py?" in prompt
    assert "Define answer = 41." in prompt
    assert prompt.index("Define answer = 41.") < prompt.index("Objetivo general: Agregá el test que falta")


def test_sin_semilla_el_pedido_no_cambia() -> None:
    context = {"task": {"title": "T", "instructions": "I"}, "run": {"objective": "O", "policy": {"forked_from": None}}}

    assert _execution_prompt(context).startswith("Objetivo general: O")


# ── «dale» después de una respuesta ──────────────────────────


def test_dale_despues_de_una_respuesta_hace_lo_propuesto(tmp_path) -> None:
    service = _service(tmp_path)
    first = service.start(_request("aceptar-request-0001", writer_agent="native-coder", short=True, run_mode="auto"))
    service.store.cancel_run(first["run"]["id"])

    second = service.start(
        CodingRunCreate(
            objective="dale",
            workspace="repos/demo",
            model_ref="local",
            writer_agent="native-coder",
            short=True,
            run_mode="auto",
            session_id=first["session"]["id"],
            accepts_previous=True,
            idempotency_key="aceptar-request-0002",
        )
    )

    assert second["session"]["id"] == first["session"]["id"]
    assert second["run"]["objective"] == "dale"  # el hilo muestra lo que la persona escribió
    assert second["run"]["policy"]["accepts_previous"] is True
    assert second["run"]["policy"]["run_mode"] == "auto"
    implement = next(task for task in second["run"]["tasks"] if task["agent_id"] == "native-coder")
    assert "acepta lo que propusiste" in implement["instructions"]
    assert "no cambies nada y decilo" in implement["instructions"]


def test_dale_sin_nada_antes_se_contesta_como_un_saludo(tmp_path) -> None:
    started = _service(tmp_path).start(
        CodingRunCreate(
            objective="dale",
            workspace="repos/demo",
            model_ref="local",
            run_mode="auto",
            accepts_previous=True,
            idempotency_key="aceptar-request-0003",
        )
    )

    assert started["run"]["policy"]["accepts_previous"] is False
    assert started["run"]["policy"]["run_mode"] == "talk"
    assert [task["agent_id"] for task in started["run"]["tasks"]] == ["talk"]


def test_un_pedido_comun_no_cambia(tmp_path) -> None:
    started = _service(tmp_path).start(
        _request("aceptar-request-0004", writer_agent="native-coder", short=True, run_mode="auto")
    )

    implement = next(task for task in started["run"]["tasks"] if task["agent_id"] == "native-coder")
    assert "Agregá el test que falta" in implement["instructions"]
    assert "acepta lo que propusiste" not in implement["instructions"]


def test_la_sesion_bifurcada_guarda_su_origen_para_seguir_mostrandolo(tmp_path):
    """Tras el primer pedido la pantalla ya no mostraba de dónde venía la sesión (23/11)."""
    service = _service(tmp_path)
    seed = {"objective": "¿Qué hace app.py?", "answer": "Define answer = 41."}
    forked = service.start(_request("bifurcar-origen-0001", fork_from=seed))
    plain = service.start(_request("bifurcar-origen-0002"))

    assert forked["session"]["metadata"]["forked_from"] == seed
    assert plain["session"]["metadata"]["forked_from"] is None
