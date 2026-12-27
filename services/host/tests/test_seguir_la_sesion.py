"""Seguir una sesión de código, como el segundo mensaje de una sesión de Claude (#19, 16/11).

Antes cada pedido de Work armaba una sesión y una copia nuevas: el segundo «reemplazaba» al
primero y no veía sus cambios. Con `session_id`, la corrida nueva va en la misma sesión, sobre la
misma copia, y sabe lo que se pidió antes.
"""

from __future__ import annotations

import shutil
import subprocess
from pathlib import Path

import pytest

from daimon_host.agent_kernel import AgentKernelStore, LeaseRequest, TaskResult
from daimon_host.agent_runtime.prompts import _execution_prompt
from daimon_host.coding_workflow import CodingRunCreate, CodingWorkflowService


def _git(cwd: Path, *args: str) -> str:
    return subprocess.run(["git", "-C", str(cwd), *args], check=True, capture_output=True, text=True).stdout.strip()


def _repo(path: Path) -> None:
    path.mkdir(parents=True)
    _git(path, "init", "-b", "main")
    _git(path, "config", "user.email", "t@daimon.local")
    _git(path, "config", "user.name", "t")
    (path / "app.py").write_text("answer = 41\n")
    _git(path, "add", "app.py")
    _git(path, "commit", "-m", "initial")


@pytest.fixture
def service(tmp_path: Path):
    _repo(tmp_path / "repos" / "demo")
    _repo(tmp_path / "repos" / "otro")
    store = AgentKernelStore(tmp_path / "kernel.db")
    return store, CodingWorkflowService(
        store, workspace_root=tmp_path, runtime_root=tmp_path / ".runtime" / "worktrees"
    )


def _pedido(key: str, objective: str, session_id: str | None = None, workspace: str = "repos/demo") -> CodingRunCreate:
    return CodingRunCreate(
        objective=objective, workspace=workspace, model_ref="local", idempotency_key=key, session_id=session_id
    )


def _terminar(store: AgentKernelStore, run_id: str, output: str) -> None:
    counter = 0
    while store.snapshot(run_id)["status"] != "completed":
        counter += 1
        worker = f"w-{counter}"
        task = store.lease_next(run_id, LeaseRequest(worker_id=worker))
        assert task is not None
        store.start_task(task["id"], worker)
        store.complete_task(task["id"], TaskResult(worker_id=worker, result={"output": output}))


def test_el_segundo_pedido_sigue_en_la_misma_sesion_y_la_misma_copia(service, tmp_path):
    store, flow = service
    first = flow.start(_pedido("pedido-uno-0001", "Agregá la función doble"))
    worktree = tmp_path / first["workflow"]["worktree"]
    (worktree / "app.py").write_text("answer = 41\n\ndef doble(x):\n    return 2 * x\n")
    _terminar(store, first["run"]["id"], "Agregué doble en app.py.")

    second = flow.start(_pedido("pedido-dos-0002", "Ahora agregale un test", first["session"]["id"]))

    assert second["session"]["id"] == first["session"]["id"]
    assert second["run"]["id"] != first["run"]["id"]
    assert second["workflow"]["worktree"] == first["workflow"]["worktree"]
    assert second["run"]["workspace"] == first["run"]["workspace"]
    assert "def doble" in (worktree / "app.py").read_text()
    assert len(list((tmp_path / ".runtime" / "worktrees").iterdir())) == 1
    assert second["run"]["policy"]["previous_turns"] == [
        {"objective": "Agregá la función doble", "status": "completed", "answer": "Agregué doble en app.py."}
    ]
    # Reintentar el mismo pedido no arma otra corrida.
    again = flow.start(_pedido("pedido-dos-0002", "Ahora agregale un test", first["session"]["id"]))
    assert again["run"]["id"] == second["run"]["id"]


def test_una_sesion_que_todavia_trabaja_no_se_sigue(service):
    _, flow = service
    first = flow.start(_pedido("pedido-uno-0001", "Agregá la función doble"))
    with pytest.raises(ValueError, match="todavía está trabajando"):
        flow.start(_pedido("pedido-dos-0002", "Y un test", first["session"]["id"]))


def test_en_otra_carpeta_arranca_una_sesion_nueva(service):
    store, flow = service
    first = flow.start(_pedido("pedido-uno-0001", "Agregá la función doble"))
    _terminar(store, first["run"]["id"], "listo")

    other = flow.start(_pedido("pedido-otro-0003", "Algo en otra carpeta", first["session"]["id"], "repos/otro"))
    assert other["session"]["id"] != first["session"]["id"]


# Prueba en la app del 17/11: después de Integrar, el pedido siguiente arrancaba otra sesión y el
# hilo desaparecía de la pantalla. Como en Claude, la sesión sigue: con una copia nueva de la carpeta.
def test_despues_de_integrar_sigue_la_misma_sesion_con_una_copia_nueva(service, tmp_path):
    store, flow = service
    first = flow.start(_pedido("pedido-uno-0001", "Agregá la función doble"))
    _terminar(store, first["run"]["id"], "Agregué doble.")
    old_worktree = first["workflow"]["worktree"]
    shutil.rmtree(tmp_path / old_worktree)

    second = flow.start(_pedido("pedido-dos-0002", "Seguí", first["session"]["id"]))

    assert second["session"]["id"] == first["session"]["id"]
    assert second["workflow"]["worktree"] != old_worktree
    assert (tmp_path / second["workflow"]["worktree"]).is_dir()
    assert second["run"]["policy"]["previous_turns"][0]["objective"] == "Agregá la función doble"
    # Cada corrida guarda su copia: la sesión pasó a la nueva, la corrida vieja no la sigue.
    assert second["run"]["policy"]["git"]["worktree"] == second["workflow"]["worktree"]
    _run, old_git = flow._run_git(first["run"]["id"])
    assert old_git["worktree"] == old_worktree
    _run, new_git = flow._run_git(second["run"]["id"])
    assert new_git["worktree"] == second["workflow"]["worktree"]


def test_una_sesion_que_no_existe_se_rechaza(service):
    _, flow = service
    with pytest.raises(KeyError):
        flow.start(_pedido("pedido-uno-0001", "Hola", "ses_no_existe"))


def test_quien_sigue_recibe_lo_que_se_pidio_antes():
    context = {
        "task": {"title": "Implementar", "instructions": "Hacelo"},
        "run": {
            "objective": "Ahora agregale un test",
            "policy": {"previous_turns": [{"objective": "Agregá doble", "answer": "Agregué doble en app.py."}]},
        },
    }
    prompt = _execution_prompt(context)
    assert prompt.startswith("# Lo que ya se hizo en esta sesión")
    assert "1. Pedido: Agregá doble" in prompt
    assert "Respuesta: Agregué doble en app.py." in prompt
    assert "Objetivo general: Ahora agregale un test" in prompt
    assert "Lo que ya se hizo" not in _execution_prompt({**context, "run": {"objective": "x", "policy": {}}})


# ── El hilo entero, para el modelo que sea ─────────────────────────────────────────
# «Si uno cambia de modelo, elija el que elija, que pueda tomar contexto de todo ese historial».
# Cada modelo recibía un resumen de los últimos cuatro pedidos, con las respuestas cortadas. El
# hilo completo queda en un archivo dentro de la copia, que cualquiera lee con sus herramientas.


def test_la_sesion_que_sigue_deja_el_hilo_entero_en_la_copia(service, tmp_path):
    store, flow = service
    largo = ("Agregué doble en app.py. " + "detalle " * 400).strip()  # más que lo que entra en el resumen
    session_id = None
    for number in range(1, 7):
        started = flow.start(_pedido(f"pedido-hilo-{number:04d}", f"Pedido número {number}", session_id))
        session_id = started["session"]["id"]
        _terminar(store, started["run"]["id"], f"Respuesta {number}. {largo}")

    seventh = flow.start(_pedido("pedido-hilo-0007", "¿Qué hicimos al principio?", session_id))
    worktree = tmp_path / seventh["workflow"]["worktree"]
    thread = (worktree / ".daimon" / "hilo.md").read_text(encoding="utf-8")

    # Todos los pedidos, no los últimos cuatro, y las respuestas sin cortar.
    for number in range(1, 7):
        assert f"Pedido número {number}" in thread and f"Respuesta {number}. {largo}" in thread
    assert thread.index("Pedido número 1") < thread.index("Pedido número 6")
    # El pedido de ahora no va: es el que se está por contestar.
    assert "¿Qué hicimos al principio?" not in thread
    assert seventh["run"]["policy"]["thread_file"] == ".daimon/hilo.md"
    # El resumen corto sigue viajando en el pedido, como siempre.
    assert len(seventh["run"]["policy"]["previous_turns"]) == 4


def test_el_hilo_no_ensucia_la_copia_ni_el_diff_ni_impide_soltarla(service, tmp_path):
    store, flow = service
    first = flow.start(_pedido("pedido-limpio-0001", "hola"))
    _terminar(store, first["run"]["id"], "Hola.")
    second = flow.start(_pedido("pedido-limpio-0002", "¿y eso?", first["session"]["id"]))
    worktree = tmp_path / second["workflow"]["worktree"]
    assert (worktree / ".daimon" / "hilo.md").is_file()

    # Para git no existe: ni cambio sin guardar, ni parte del diff de la corrida.
    assert _git(worktree, "status", "--porcelain") == ""
    assert flow.diff(second["run"]["id"])["diff"] == "Sin cambios."
    # Y el repositorio de la persona no cambió: la regla va en lo privado de git, no en su .gitignore.
    assert _git(tmp_path / "repos" / "demo", "status", "--porcelain") == ""
    _terminar(store, second["run"]["id"], "Eso.")
    assert flow.release_idle_copy(second["run"]["id"]) is True
    assert not worktree.exists()


def test_el_primer_pedido_no_tiene_hilo_que_dejar(service, tmp_path):
    _, flow = service
    first = flow.start(_pedido("pedido-solo-0001", "Agregá la función doble"))
    assert first["run"]["policy"]["thread_file"] is None
    assert not (tmp_path / first["workflow"]["worktree"] / ".daimon").exists()


def test_el_hilo_dice_quien_contesto_cada_pedido():
    from daimon_host.coding_workflow import _thread_text

    runs = [
        {
            "created_at": "2026-12-01T10:00:00",
            "objective": "uno",
            "status": "completed",
            "tasks": [{"agent_id": "native-coder", "result": {"output": "hecho", "model_id": "deepseek-flash"}}],
        },
        {
            "created_at": "2026-12-01T10:05:00",
            "objective": "dos",
            "status": "failed",
            "tasks": [{"agent_id": "claude-code", "result": None}],
        },
        {
            "created_at": "2026-12-01T10:09:00",
            "objective": "tres",
            "status": "completed",
            "tasks": [
                {
                    "agent_id": "claude-code",
                    "result": {"output": "listo", "model": "opus", "model_id": "claude-code-subscription"},
                }
            ],
        },
    ]
    text = _thread_text(runs)
    assert "## 1. uno" in text and "Contestó deepseek-flash" in text and "hecho" in text
    # Un pedido que no llegó a contestarse también es parte de lo que pasó.
    assert "## 2. dos" in text and "No se contestó (failed)" in text
    assert "Contestó opus (claude-code)" in text


def test_quien_sigue_sabe_donde_esta_el_hilo_entero():
    context = {
        "task": {"title": "Implementar", "instructions": "Hacelo"},
        "run": {
            "objective": "Seguí",
            "policy": {
                "previous_turns": [{"objective": "Agregá doble", "answer": "Listo."}],
                "thread_file": ".daimon/hilo.md",
            },
        },
    }
    prompt = _execution_prompt(context)
    assert ".daimon/hilo.md" in prompt and "los haya contestado el modelo que sea" in prompt
    # Sin archivo (una sesión de antes, o no se pudo escribir) no se promete nada.
    context["run"]["policy"]["thread_file"] = None
    assert ".daimon/hilo.md" not in _execution_prompt(context)
