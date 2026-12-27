"""16/12: en Work y el Editor el modelo interpreta el pedido del selector y la herramienta lo aplica.

Probado en la app con Daimon-O como agente: en Work buscó cuatro minutos en Descargas y leyó un .md, y
en el Editor el modo Auto armó cuatro tareas y a los cinco minutos no había tildado nada. Lucas pidió
un flujo híbrido: «que el modelo interprete el mensaje y se active la herramienta». El modelo devuelve
un JSON (¿es del selector?, ¿qué sumar y sacar?) y lo hace la herramienta, sin bucle de agente.
"""

from __future__ import annotations

import asyncio
import json
import subprocess
from pathlib import Path
from types import SimpleNamespace

import pytest

from daimon_host.agent_kernel import AgentKernelStore, LeaseRequest, TaskResult
from daimon_host.agent_runtime.executor import AgentTaskExecutor
from daimon_host.coding_workflow import CodingRunCreate, CodingWorkflowService
from daimon_host.provider_connections import ProviderConnectionStore
from daimon_host.tools.choose_models import interpret_work_request

PEDIDO = "agregá muse ember de aimlapi al selector de modelos"
#: Sin «selector» ni nada que diga dónde: el modelo lo entiende; el detector necesita el nombre de la API.
SUELTO = "poneme el grok 4.5 de aimlapi en mi lista de modelos"


def _store(tmp_path: Path) -> ProviderConnectionStore:
    store = ProviderConnectionStore(config_path=tmp_path / "host.json")
    created = store.create(
        provider="aimlapi",
        label="aimlapi",
        base_url="https://api.aimlapi.com/v1",
        default_model="openai/gpt-6.3-astra",
        api_key="k" * 20,
    )
    store.update_catalog(created["id"], ["meta/muse-ember", "openai/gpt-6.3-astra", "x-ai/grok-4-5"])
    return store


def _modelo(asked: list[str]):
    """Un modelo de mentira que entiende los pedidos de estas pruebas."""
    answers = {
        PEDIDO: {"es_del_selector": True, "conexion": "aimlapi", "agregar": ["muse ember"], "quitar": []},
        SUELTO: {"es_del_selector": True, "conexion": "aimlapi", "agregar": ["grok 4.5"], "quitar": []},
    }

    def ask(system: str, text: str) -> str:
        assert "aimlapi" in system  # sabe qué APIs hay conectadas
        asked.append(text)
        return json.dumps(answers.get(text, {"es_del_selector": False, "conexion": "", "agregar": [], "quitar": []}))

    return ask


def _caido(system: str, text: str) -> str:
    raise TimeoutError("el modelo local está ocupado")


def _service(tmp_path: Path, store: ProviderConnectionStore, ask) -> tuple[CodingWorkflowService, Path]:
    daimon = tmp_path / "daimon"
    daimon.mkdir()
    folder = tmp_path / "home" / "Descargas"
    folder.mkdir(parents=True)
    (folder / "notas.txt").write_text("hola\n", encoding="utf-8")
    service = CodingWorkflowService(
        AgentKernelStore(tmp_path / "kernel.db"),
        workspace_root=daimon,
        runtime_root=daimon / ".runtime" / "worktrees",
        external_roots=(tmp_path / "home",),
        provider_connections=store,
    )
    service.selector_ask = ask
    return service, folder


def _start(service: CodingWorkflowService, folder: Path, objective: str, key: str, **extra) -> dict:
    extra = {"model_ref": "local", **extra} if not extra.get("team") else extra
    return service.start(CodingRunCreate(objective=objective, workspace=str(folder), idempotency_key=key, **extra))


def _complete_run(store: AgentKernelStore, run_id: str) -> None:
    for number in range(1, 10):
        if store.snapshot(run_id)["status"] == "completed":
            return
        worker = f"prueba-{number}"
        task = store.lease_next(run_id, LeaseRequest(worker_id=worker))
        assert task is not None
        store.start_task(task["id"], worker)
        store.complete_task(task["id"], TaskResult(worker_id=worker, result={"ok": True}))
    assert store.snapshot(run_id)["status"] == "completed"


def _agents(result: dict) -> list[str]:
    return [task["agent_id"] for task in result["run"]["tasks"]]


def test_el_modelo_interpreta_y_la_corrida_es_una_sola_tarea_de_la_herramienta(tmp_path) -> None:
    asked: list[str] = []
    service, folder = _service(tmp_path, _store(tmp_path), _modelo(asked))

    result = _start(service, folder, SUELTO, "selector-0001")

    assert asked == [SUELTO]
    assert result["run"]["policy"]["run_mode"] == "selector"
    assert _agents(result) == ["elegir-modelos"]
    plan = result["run"]["policy"]["selector_plan"]
    assert (plan["conexion"], plan["agregar"], plan["via"]) == ("aimlapi", ["grok 4.5"], "modelo")


def test_en_el_editor_tambien_en_auto_con_el_equipo_o_en_consulta(tmp_path) -> None:
    service, folder = _service(tmp_path, _store(tmp_path), _modelo([]))

    for number, extra in enumerate(({"run_mode": "auto"}, {"team": True}, {"run_mode": "ask"})):
        result = _start(service, folder, PEDIDO, f"selector-001{number}", **extra)
        assert _agents(result) == ["elegir-modelos"], extra


def test_si_el_modelo_dice_que_no_es_del_selector_va_al_agente_como_siempre(tmp_path) -> None:
    asked: list[str] = []
    service, folder = _service(tmp_path, _store(tmp_path), _modelo(asked))

    result = _start(service, folder, "agregá un modelo Usuario a la base de aimlapi", "selector-0020")

    assert asked  # lo pensó el modelo
    assert _agents(result) == ["native-researcher"]
    assert result["run"]["policy"]["selector_plan"] is None


def test_un_pedido_comun_o_de_codigo_no_le_pregunta_al_modelo(tmp_path) -> None:
    asked: list[str] = []
    service, folder = _service(tmp_path, _store(tmp_path), _modelo(asked))
    pedidos = (
        "buscá el modelo 3D del soporte",
        "agregá los modelos de aimlapi al selector en ModelSelect.tsx",
        "sacá muse ember del selector en `apps/shell/src/app/models.ts`",
        "conectate a aimlapi",
    )
    for number, pedido in enumerate(pedidos):
        assert _agents(_start(service, folder, pedido, f"codigo-000{number}")) == ["native-researcher"], pedido
    assert asked == []


def test_con_el_modelo_caido_decide_el_detector_de_palabras(tmp_path) -> None:
    service, folder = _service(tmp_path, _store(tmp_path), _caido)

    assert _agents(_start(service, folder, PEDIDO, "selector-0030")) == ["elegir-modelos"]
    # El detector es más estricto: sin nombrar una API conectada, va al agente.
    sin_api = "poneme el grok 4.5 en mi lista de modelos"
    assert _agents(_start(service, folder, sin_api, "selector-0031")) == ["native-researcher"]


@pytest.mark.parametrize("raw", ["no soy json", "[1, 2]", '{"es_del_selector": "quizás"}'])
def test_una_respuesta_rota_del_modelo_no_inventa_un_pedido(tmp_path, raw: str) -> None:
    store = _store(tmp_path)

    plan = interpret_work_request(store, PEDIDO, ask=lambda _s, _t: raw)

    # JSON roto → decide el detector (PEDIDO sí es del selector); un «quizás» no es un sí.
    if raw.startswith("{"):
        assert plan is None
    else:
        assert plan is not None and plan["via"] == "detector" and plan["agregar"] == ["muse ember"]


def test_la_tarea_aplica_lo_interpretado_sin_llamar_a_ningun_modelo(tmp_path) -> None:
    store = _store(tmp_path)

    class NoMeLlames:
        name = "no-me-llames"

        def generate(self, *_args, **_kwargs):
            raise AssertionError("el pedido del selector no pasa por un modelo")

    state = SimpleNamespace(
        local=NoMeLlames(), cloud_backend=NoMeLlames(), vision_captioner=None, provider_connections=store
    )
    plan = {"conexion": "aimlapi", "agregar": ["grok 4.5", "muse ember"], "quitar": [], "via": "modelo"}
    context = {
        "task": {"id": "t1", "agent_id": "elegir-modelos", "title": "Elegir modelos", "instructions": SUELTO},
        "run": {
            "id": "r1",
            "objective": SUELTO,
            "workspace": "",
            "policy": {"run_mode": "selector", "selector_plan": plan},
        },
        "dependencies": [],
        "is_terminal_node": True,
    }

    result = asyncio.run(AgentTaskExecutor(state).execute(context))  # type: ignore[arg-type]

    assert result.output == "Sumé al selector de «aimlapi»: x-ai/grok-4-5, meta/muse-ember."
    assert sorted(store.list()[0]["chosen_models"]) == ["meta/muse-ember", "x-ai/grok-4-5"]


def test_seguir_la_sesion_despues_del_selector_no_hereda_el_modo(tmp_path) -> None:
    """Optimus 16/12: el teléfono sigue una sesión sin elegir modo y se repetía el de la última corrida.

    Después de «agregá muse ember…», «buscá el informe de octubre» volvía a ser del selector y contestaba
    la herramienta en vez de buscar.
    """
    service, _folder = _service(tmp_path, _store(tmp_path), _modelo([]))
    # En un repo: en una carpeta personal el modo se pisa con «ask» y el error no se ve.
    repo = tmp_path / "home" / "proyecto"
    repo.mkdir()
    (repo / "README.md").write_text("hola\n", encoding="utf-8")
    for args in (
        ["init", "-q", "-b", "main"],
        ["add", "."],
        ["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "x"],
    ):
        subprocess.run(["git", *args], cwd=repo, check=True)
    first = _start(service, repo, PEDIDO, "selector-0040")
    assert _agents(first) == ["elegir-modelos"]
    session_id = first["session"]["id"]
    _complete_run(service.store, first["run"]["id"])

    result = service.continue_session(session_id, "buscá el informe de octubre", idempotency_key="sigue-00001")

    assert result["run"]["policy"]["run_mode"] != "selector"
    assert "elegir-modelos" not in _agents(result)
