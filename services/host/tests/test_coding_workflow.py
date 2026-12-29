from __future__ import annotations

import os
import subprocess
import time
from pathlib import Path

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from pydantic import ValidationError

from daimon_host.agent_context import AgentContextStore
from daimon_host.agent_kernel import AgentKernelStore, LeaseRequest, TaskResult
from daimon_host.coding_workflow import (
    CodingCleanupRequest,
    CodingFinishRequest,
    CodingRunCreate,
    CodingWorkflowService,
    build_coding_workflow_router,
    external_roots_from_env,
)
from daimon_host.git_workflow import GitWorkflowError
from daimon_host.model_tags import MODEL_TAG_LABELS, MODEL_TAGS
from daimon_host.provider_connections import ProviderConnectionStore


def _git(cwd: Path, *args: str) -> str:
    result = subprocess.run(
        ["git", "-C", str(cwd), *args],
        check=True,
        capture_output=True,
        text=True,
    )
    return result.stdout.strip()


def _repo(root: Path) -> Path:
    repo = root / "repos" / "demo"
    repo.mkdir(parents=True)
    _git(repo, "init", "-b", "main")
    _git(repo, "config", "user.email", "test@daimon.local")
    _git(repo, "config", "user.name", "Daimon Test")
    (repo / "app.py").write_text("answer = 41\n", encoding="utf-8")
    _git(repo, "add", "app.py")
    _git(repo, "commit", "-m", "initial")
    return repo


def _request(key: str = "workflow-request-0001") -> CodingRunCreate:
    return CodingRunCreate(
        objective="Corregir y probar la respuesta",
        workspace="repos/demo",
        writer_agent="codex",
        # `qwen_review` ahora es False por defecto (Task 4: el equipo pasa a
        # `native-coder`); este archivo prueba específicamente el pipeline
        # codex + revisión Qwen, así que lo pide explícito.
        qwen_review=True,
        # Explícito para que estos tests (que no son sobre etiquetas) no
        # dependan de un registro de conexiones: sin `model_ref` ni
        # `model_tag`, la corrida resuelve por la etiqueta por defecto del
        # equipo (Task 3), y ninguno de los services de este archivo la monta.
        model_ref="local",
        idempotency_key=key,
    )


def _complete_run(store: AgentKernelStore, run_id: str) -> None:
    counter = 0
    while store.snapshot(run_id)["status"] != "completed":
        counter += 1
        worker = f"test-{counter}"
        task = store.lease_next(run_id, LeaseRequest(worker_id=worker))
        assert task is not None
        store.start_task(task["id"], worker)
        store.complete_task(task["id"], TaskResult(worker_id=worker, result={"ok": True}))


def test_coding_workflow_creates_one_isolated_idempotent_run(tmp_path):
    source = _repo(tmp_path)
    store = AgentKernelStore(tmp_path / "kernel.db")
    service = CodingWorkflowService(
        store,
        workspace_root=tmp_path,
        runtime_root=tmp_path / ".runtime" / "worktrees",
    )

    first = service.start(_request())
    repeated = service.start(_request())

    assert first["run"]["id"] == repeated["run"]["id"]
    assert first["session"]["id"] == repeated["session"]["id"]
    assert first["run"]["status"] == "running"
    assert first["run"]["policy"]["team_preset"] == "coding"
    assert first["run"]["policy"]["writer_agent"] == "codex"
    assert first["session"]["workspace"] == "repos/demo"
    assert len(first["run"]["tasks"]) == 6
    assert first["run"]["policy"]["qwen_review"] is True
    qwen = next(task for task in first["run"]["tasks"] if task["agent_id"] == "opencode-qwen-review")
    codex_review = next(task for task in first["run"]["tasks"] if task["agent_id"] == "codex-review")
    assert codex_review["depends"] == [qwen["id"]]
    assert Path(tmp_path / first["workflow"]["worktree"]).is_dir()
    assert _git(source, "status", "--short") == ""
    assert len(list((tmp_path / ".runtime" / "worktrees").iterdir())) == 1


def test_the_model_picked_for_claude_code_travels_in_the_policy(tmp_path):
    """30/11: en el desplegable se elige con qué modelo escribe Claude Code, sin ir a la terminal."""
    _repo(tmp_path)
    service = CodingWorkflowService(
        AgentKernelStore(tmp_path / "kernel.db"),
        workspace_root=tmp_path,
        runtime_root=tmp_path / ".runtime" / "worktrees",
    )
    request = CodingRunCreate(
        objective="Corregir y probar la respuesta",
        workspace="repos/demo",
        writer_agent="claude-code",
        writer_model="opus",
        writer_effort="high",
        reasoning_variant="max",
        model_ref="local",
        idempotency_key="workflow-request-claude-opus",
    )

    policy = service.start(request)["run"]["policy"]

    assert (policy["writer_agent"], policy["writer_model"]) == ("claude-code", "opus")
    # El esfuerzo del programa y el del modelo de Daimon viajan cada uno por su lado.
    assert (policy["writer_effort"], policy["reasoning_variant"]) == ("high", "max")
    # Sin elegir, no viaja ninguno: el programa usa el suyo.
    assert service.start(_request("workflow-request-sin-modelo"))["run"]["policy"]["writer_model"] is None


@pytest.mark.parametrize("model", ["--dangerously-skip-permissions", "opus --resume x", "", "a" * 90])
def test_a_writer_model_that_could_pass_for_a_flag_is_rejected(model):
    with pytest.raises(ValueError):
        CodingRunCreate(objective="x", workspace="repos/demo", writer_agent="claude-code", writer_model=model)


def test_a_request_with_no_writer_agent_defaults_to_the_native_writer(tmp_path):
    """A future edit could revert the whole point of Task 4 with a green suite
    unless something actually constructs `CodingRunCreate` with no `writer_agent`
    and checks what comes out. This also proves `max_steps` (a new policy
    field) reaches the run's policy, not just the model.

    Task 3 (etiquetas) changed what "no model_ref, no model_tag" means: it no
    longer falls back to the literal `local` — it resolves through the
    team's default tag (the Peón), same as if the caller had asked for it by
    name. So this request needs a connections registry with the Peón assigned,
    same as any other tagged run.
    """
    _repo(tmp_path)
    store = AgentKernelStore(tmp_path / "kernel.db")
    connections = ProviderConnectionStore(metadata_path=tmp_path / "pc.json", secrets_path=tmp_path / "pc-secrets.json")
    created = connections.create(provider="openrouter", label="or", base_url=None, default_model=None, api_key="k")
    connections.assign_tag("peon", created["id"], model="anthropic/claude-opus-5")
    service = CodingWorkflowService(
        store,
        workspace_root=tmp_path,
        runtime_root=tmp_path / ".runtime" / "worktrees",
        provider_connections=connections,
    )
    request = CodingRunCreate(
        objective="Corregir y probar la respuesta",
        workspace="repos/demo",
        idempotency_key="workflow-request-native-default",
    )
    assert request.writer_agent == "native-coder"
    assert request.qwen_review is False
    assert request.model_ref is None
    assert request.model_tag is None

    started = service.start(request)

    policy = started["run"]["policy"]
    assert policy["writer_agent"] == "native-coder"
    assert policy["model_ref"] == f"connection:{created['id']}/anthropic/claude-opus-5"
    assert policy["model_tag"] == "peon"
    assert policy["max_steps"] == 24
    assert policy["qwen_review"] is False
    implementation = next(task for task in started["run"]["tasks"] if task["title"] == "Implementar y probar")
    review = next(task for task in started["run"]["tasks"] if task["title"] == "Revisar cambios y verificaciones")
    assert implementation["agent_id"] == "native-coder"
    assert review["agent_id"] == "native-reviewer"


def test_a_request_with_no_model_source_and_no_registry_still_refuses_not_guesses(tmp_path):
    """The untagged default (the Peón) is exactly as loud about a missing
    registry or an unassigned target as an explicit `model_tag` — the whole
    point of Task 3 is that nothing starts on a guessed `local` model."""
    _repo(tmp_path)
    service = CodingWorkflowService(
        AgentKernelStore(tmp_path / "kernel.db"),
        workspace_root=tmp_path,
        runtime_root=tmp_path / ".runtime" / "worktrees",
    )

    with pytest.raises(ValueError, match="registro de conexiones"):
        service.start(
            CodingRunCreate(objective="x", workspace="repos/demo", idempotency_key="workflow-default-noreg-0001")
        )

    assert service.store.list_sessions("personal") == []
    assert not (tmp_path / ".runtime" / "worktrees").exists()


def test_coding_workflow_binds_validated_attachments_to_session(tmp_path):
    _repo(tmp_path)
    context_store = AgentContextStore(tmp_path / ".runtime" / "context")
    attachment = context_store.put(
        filename="error.txt",
        content_type="text/plain",
        data=b"trace verificable",
        tenant_id="personal",
    )
    store = AgentKernelStore(tmp_path / "kernel.db")
    service = CodingWorkflowService(
        store,
        workspace_root=tmp_path,
        runtime_root=tmp_path / ".runtime" / "worktrees",
        context_store=context_store,
    )
    request = _request("workflow-with-context")
    request.attachment_ids = [attachment["id"]]

    started = service.start(request)

    metadata = started["session"]["metadata"]
    assert metadata["attachment_ids"] == [attachment["id"]]
    assert metadata["attachments"][0]["name"] == "error.txt"
    assert "path" not in metadata["attachments"][0]


def test_coding_workflow_rejects_dirty_or_escaping_workspace(tmp_path):
    source = _repo(tmp_path)
    store = AgentKernelStore(tmp_path / "kernel.db")
    service = CodingWorkflowService(
        store,
        workspace_root=tmp_path,
        runtime_root=tmp_path / ".runtime" / "worktrees",
    )
    (source / "dirty.txt").write_text("human work", encoding="utf-8")

    with pytest.raises(GitWorkflowError, match="cambios locales"):
        service.start(_request())
    with pytest.raises(GitWorkflowError, match="fuera"):
        service.start(
            CodingRunCreate(
                objective="No salir",
                workspace="../outside",
                model_ref="local",
                idempotency_key="workflow-request-0002",
            )
        )

    assert store.list_sessions() == []


def test_coding_workflow_http_contract(tmp_path):
    _repo(tmp_path)
    store = AgentKernelStore(tmp_path / "kernel.db")
    service = CodingWorkflowService(
        store,
        workspace_root=tmp_path,
        runtime_root=tmp_path / ".runtime" / "worktrees",
    )
    app = FastAPI()
    app.include_router(build_coding_workflow_router(service))

    response = TestClient(app).post("/v1/agent-kernel/coding-runs", json=_request().model_dump(mode="json"))

    assert response.status_code == 201
    payload = response.json()
    assert payload["run"]["mode"] == "team"
    assert payload["session"]["surface"] == "editor"
    assert payload["workflow"]["branch"].startswith("daimon/")

    diff = TestClient(app).get(f"/v1/agent-kernel/coding-runs/{payload['run']['id']}/diff")
    assert diff.status_code == 200
    assert diff.json()["diff"] == "Sin cambios."
    assert len(diff.json()["checksum"]) == 64


def test_finish_requires_reviewed_checksum_and_is_idempotent(tmp_path):
    source = _repo(tmp_path)
    store = AgentKernelStore(tmp_path / "kernel.db")
    service = CodingWorkflowService(
        store,
        workspace_root=tmp_path,
        runtime_root=tmp_path / ".runtime" / "worktrees",
    )
    started = service.start(_request())
    worktree = tmp_path / started["workflow"]["worktree"]
    (worktree / "app.py").write_text("answer = 42\n", encoding="utf-8")
    _complete_run(store, started["run"]["id"])
    reviewed = service.diff(started["run"]["id"])
    request = CodingFinishRequest(
        expected_diff_checksum=reviewed["checksum"],
        message="fix: answer",
        cleanup=True,
        idempotency_key="finish-request-0001",
    )

    first = service.finish(started["run"]["id"], request)
    repeated = service.finish(started["run"]["id"], request)

    assert first["merged_commit"] == repeated["merged_commit"]
    assert repeated["cleaned"] is True
    assert (source / "app.py").read_text(encoding="utf-8") == "answer = 42\n"
    assert not worktree.exists()
    artifacts = store.snapshot(started["run"]["id"])["artifacts"]
    assert len([item for item in artifacts if item["kind"] == "integration-receipt"]) == 1


def test_finish_rejects_stale_diff_and_cleanup_rejects_active_run(tmp_path):
    _repo(tmp_path)
    store = AgentKernelStore(tmp_path / "kernel.db")
    service = CodingWorkflowService(
        store,
        workspace_root=tmp_path,
        runtime_root=tmp_path / ".runtime" / "worktrees",
    )
    started = service.start(_request())
    worktree = tmp_path / started["workflow"]["worktree"]

    with pytest.raises(ValueError, match="terminal"):
        service.cleanup(
            started["run"]["id"],
            CodingCleanupRequest(idempotency_key="cleanup-request-0001"),
        )

    (worktree / "app.py").write_text("answer = 42\n", encoding="utf-8")
    reviewed = service.diff(started["run"]["id"])
    (worktree / "app.py").write_text("answer = 43\n", encoding="utf-8")
    _complete_run(store, started["run"]["id"])

    with pytest.raises(ValueError, match="changed after review"):
        service.finish(
            started["run"]["id"],
            CodingFinishRequest(
                expected_diff_checksum=reviewed["checksum"],
                message="fix: stale",
                idempotency_key="finish-request-0002",
            ),
        )


def test_failed_or_cancelled_worktree_requires_explicit_discard(tmp_path):
    _repo(tmp_path)
    store = AgentKernelStore(tmp_path / "kernel.db")
    service = CodingWorkflowService(
        store,
        workspace_root=tmp_path,
        runtime_root=tmp_path / ".runtime" / "worktrees",
    )
    started = service.start(_request())
    worktree = tmp_path / started["workflow"]["worktree"]
    (worktree / "app.py").write_text("answer = 99\n", encoding="utf-8")
    store.cancel_run(started["run"]["id"])

    with pytest.raises(GitWorkflowError, match="modified or untracked"):
        service.cleanup(
            started["run"]["id"],
            CodingCleanupRequest(idempotency_key="cleanup-with-review"),
        )

    result = service.cleanup(
        started["run"]["id"],
        CodingCleanupRequest(
            idempotency_key="cleanup-with-explicit-discard",
            discard_changes=True,
        ),
    )
    assert result["cleaned"] is True
    assert not worktree.exists()


def _external_repo(root: Path) -> Path:
    """Un repo git del usuario fuera de la instalación de Daimon (modo Work del chat)."""
    repo = root / "home" / "proyectos" / "mi-app"
    repo.mkdir(parents=True)
    _git(repo, "init", "-b", "main")
    _git(repo, "config", "user.email", "test@daimon.local")
    _git(repo, "config", "user.name", "Daimon Test")
    (repo / "main.py").write_text("print('hola')\n", encoding="utf-8")
    _git(repo, "add", "main.py")
    _git(repo, "commit", "-m", "initial")
    return repo


def _service_with_home(tmp_path: Path) -> CodingWorkflowService:
    daimon = tmp_path / "daimon"
    daimon.mkdir()
    return CodingWorkflowService(
        AgentKernelStore(tmp_path / "kernel.db"),
        workspace_root=daimon,
        runtime_root=daimon / ".runtime" / "worktrees",
        external_roots=(tmp_path / "home",),
    )


def test_work_mode_accepts_a_git_repo_anywhere_under_the_user_home(tmp_path):
    repo = _external_repo(tmp_path)
    service = _service_with_home(tmp_path)
    result = service.start(
        CodingRunCreate(objective="Agregar tests", workspace=str(repo), model_ref="local", idempotency_key="work-0001")
    )
    assert result["workflow"]["source_root"] == str(repo.resolve())
    worktree = Path(result["workflow"]["worktree"])
    assert not worktree.is_absolute() or worktree.is_relative_to(tmp_path / "daimon")
    assert service._source_path(result["workflow"]) == repo.resolve()


def test_work_mode_refuses_folders_outside_the_allowed_roots_or_missing(tmp_path):
    service = _service_with_home(tmp_path)
    elsewhere = tmp_path / "etc" / "secreto"
    elsewhere.mkdir(parents=True)
    with pytest.raises(GitWorkflowError, match="fuera"):
        service.start(
            CodingRunCreate(objective="No", workspace=str(elsewhere), model_ref="local", idempotency_key="work-0002")
        )
    missing = tmp_path / "home" / "no-existe"
    with pytest.raises(GitWorkflowError, match="no existe"):
        service.start(
            CodingRunCreate(objective="No", workspace=str(missing), model_ref="local", idempotency_key="work-0003")
        )
    assert not missing.exists()
    assert service.store.list_sessions() == []


def test_internal_repos_keep_the_merge_integration(tmp_path):
    _repo(tmp_path)
    service = CodingWorkflowService(
        AgentKernelStore(tmp_path / "kernel.db"),
        workspace_root=tmp_path,
        runtime_root=tmp_path / ".runtime" / "worktrees",
    )
    result = service.start(_request())
    assert result["workflow"]["integration"] == "merge"
    assert result["workflow"]["initialized_repo"] is False


def test_work_mode_initializes_a_code_folder_without_git(tmp_path):
    """Un proyecto de la persona que todavía no usa git: el equipo lo toma igual."""
    plain = tmp_path / "home" / "script"
    plain.mkdir(parents=True)
    (plain / "main.py").write_text("print('hola')\n", encoding="utf-8")
    service = _service_with_home(tmp_path)

    result = service.start(
        CodingRunCreate(objective="Ordenar", workspace=str(plain), model_ref="local", idempotency_key="work-0004")
    )

    workflow = result["workflow"]
    assert workflow["initialized_repo"] is True
    assert workflow["integration"] == "apply"
    assert workflow["source_root"] == str(plain.resolve())
    assert (plain / ".git").is_dir()
    assert "node_modules/" in (plain / ".git" / "info" / "exclude").read_text()
    assert _git(plain, "status", "--porcelain=v1") == ""
    worktree = service._worktree_path(workflow)
    assert (worktree / "main.py").read_text(encoding="utf-8") == "print('hola')\n"


def _descargas(tmp_path: Path) -> Path:
    folder = tmp_path / "home" / "Descargas"
    folder.mkdir(parents=True)
    (folder / "playa.png").write_bytes(b"\x89PNG")
    (folder / "notas.txt").write_text("hola\n", encoding="utf-8")
    return folder


def _listing(folder: Path) -> list[str]:
    return sorted(str(path.relative_to(folder)) for path in folder.rglob("*"))


def test_a_personal_folder_is_read_in_place_never_turned_into_a_repo(tmp_path):
    """Lucas, 8/12: en Descargas «fijate» hizo git init, una copia de 343 MB y un README."""
    folder = _descargas(tmp_path)
    before = _listing(folder)
    service = _service_with_home(tmp_path)

    result = service.start(
        CodingRunCreate(objective="fijate", workspace=str(folder), model_ref="local", idempotency_key="personal-0001")
    )

    workflow = result["workflow"]
    assert workflow["read_in_place"] is True
    assert workflow["integration"] == "read"
    assert workflow["initialized_repo"] is False
    assert "worktree" not in workflow
    run = result["run"]
    # Lo que se pida, se busca: ni equipo ni permiso para escribir.
    assert run["policy"]["run_mode"] == "ask"
    assert run["policy"]["read_in_place"] is True
    assert run["policy"]["team"] is None
    assert run["workspace"] == str(folder.resolve())
    assert [task["agent_id"] for task in run["tasks"]] == ["native-researcher"]
    assert "carpeta" in run["tasks"][0]["instructions"]
    assert _listing(folder) == before
    assert not service.runtime_root.exists() or list(service.runtime_root.iterdir()) == []


def test_small_talk_in_a_personal_folder_stays_small_talk(tmp_path):
    folder = _descargas(tmp_path)
    service = _service_with_home(tmp_path)

    result = service.start(
        CodingRunCreate(
            objective="hola", workspace=str(folder), model_ref="local", run_mode="talk", idempotency_key="personal-0002"
        )
    )

    assert result["run"]["policy"]["run_mode"] == "talk"


def test_nothing_in_the_session_lifecycle_touches_a_folder_read_in_place(tmp_path):
    folder = _descargas(tmp_path)
    before = _listing(folder)
    service = _service_with_home(tmp_path)
    started = service.start(
        CodingRunCreate(
            objective="buscame una imagen", workspace=str(folder), model_ref="local", idempotency_key="personal-0003"
        )
    )
    run_id = started["run"]["id"]
    session = started["session"]
    _complete_run(service.store, run_id)

    assert service.diff(run_id)["diff"] == ""
    assert service.release_idle_copy(run_id) is False
    assert service.release_idle_copies() == 0
    assert service.drop_leftovers() == 0
    assert service.session_copy_has_changes(session) is False
    assert service.discard_session_copy(session) is False
    assert service.cleanup(run_id, CodingCleanupRequest(idempotency_key="personal-clean-0003"))["cleaned"] is True
    with pytest.raises(ValueError, match="nada que integrar"):
        service.finish(
            run_id,
            CodingFinishRequest(expected_diff_checksum="0" * 64, message="no", idempotency_key="personal-finish-0003"),
        )
    with pytest.raises(ValueError):
        service.session_copy(session["id"])
    with pytest.raises(GitWorkflowError):
        service._worktree_path(started["workflow"])
    assert folder.is_dir()
    assert _listing(folder) == before


def test_a_thread_in_a_personal_folder_follows_without_writing_there(tmp_path):
    folder = _descargas(tmp_path)
    before = _listing(folder)
    service = _service_with_home(tmp_path)
    first = service.start(
        CodingRunCreate(
            objective="buscame una imagen", workspace=str(folder), model_ref="local", idempotency_key="personal-0004"
        )
    )
    _complete_run(service.store, first["run"]["id"])

    second = service.start(
        CodingRunCreate(
            objective="fijate",
            workspace=str(folder),
            model_ref="local",
            session_id=first["session"]["id"],
            idempotency_key="personal-0005",
        )
    )

    assert second["session"]["id"] == first["session"]["id"]
    policy = second["run"]["policy"]
    assert policy["run_mode"] == "ask"
    assert [turn["objective"] for turn in policy["previous_turns"]] == ["buscame una imagen"]
    # El hilo entero no se deja en la carpeta de la persona.
    assert policy["thread_file"] is None
    assert _listing(folder) == before


def test_an_old_session_with_a_copy_moves_to_reading_in_place(tmp_path):
    """La sesión de Descargas del 8/12 tenía copia; borrada la copia, sigue sin cortar otra."""
    folder = _descargas(tmp_path)
    service = _service_with_home(tmp_path)
    first = service.start(
        CodingRunCreate(
            objective="buscame una imagen", workspace=str(folder), model_ref="local", idempotency_key="personal-0006"
        )
    )
    old = {**first["workflow"], "read_in_place": False, "worktree": ".runtime/worktrees/ya-no-esta"}
    service.store.set_session_git(first["session"]["id"], old)
    _complete_run(service.store, first["run"]["id"])

    second = service.start(
        CodingRunCreate(
            objective="fijate",
            workspace=str(folder),
            model_ref="local",
            session_id=first["session"]["id"],
            idempotency_key="personal-0007",
        )
    )

    assert second["workflow"]["read_in_place"] is True
    assert not (folder / ".git").exists()


def test_an_old_session_whose_copy_is_still_there_reads_in_place_too(tmp_path):
    """Si la copia vieja sigue en disco, el pedido nuevo no trabaja en ella: lee la carpeta."""
    folder = _descargas(tmp_path)
    service = _service_with_home(tmp_path)
    first = service.start(
        CodingRunCreate(
            objective="buscame una imagen", workspace=str(folder), model_ref="local", idempotency_key="personal-0008"
        )
    )
    copy = service.runtime_root / "worktrees" / "daimon-fijate-vieja"
    copy.mkdir(parents=True)
    old = {
        **first["workflow"],
        "read_in_place": False,
        "integration": "apply",
        "worktree": str(copy.relative_to(service.workspace_root)),
        "branch": "daimon/fijate-vieja",
    }
    service.store.set_session_git(first["session"]["id"], old)
    _complete_run(service.store, first["run"]["id"])

    second = service.start(
        CodingRunCreate(
            objective="como ves",
            workspace=str(folder),
            model_ref="local",
            session_id=first["session"]["id"],
            idempotency_key="personal-0009",
        )
    )

    assert second["session"]["id"] == first["session"]["id"]
    assert second["workflow"]["read_in_place"] is True
    assert second["run"]["workspace"] == str(folder.resolve())
    assert second["run"]["policy"]["run_mode"] == "ask"


def test_descargas_with_a_leftover_git_is_still_read_in_place(tmp_path):
    """8/12 03:18: un host viejo dejó otro `.git` en Descargas y con eso pasaba por proyecto."""
    folder = _descargas(tmp_path)
    _git(folder.parent, "init", "-q", "-b", "main", str(folder))
    service = _service_with_home(tmp_path)
    # Como ~/Descargas en la PC: está en `user-dirs.dirs`.
    service.personal_folders = frozenset({folder.resolve()})

    result = service.start(
        CodingRunCreate(objective="fijate", workspace=str(folder), model_ref="local", idempotency_key="personal-0010")
    )

    assert result["workflow"]["read_in_place"] is True
    assert result["run"]["policy"]["run_mode"] == "ask"
    assert service.work_folder(str(folder))["personal"] is True


def test_the_folder_kind_endpoint_says_which_folders_are_personal(tmp_path):
    folder = _descargas(tmp_path)
    project = _external_repo(tmp_path)
    service = _service_with_home(tmp_path)
    app = FastAPI()
    app.include_router(build_coding_workflow_router(service))
    client = TestClient(app)

    assert client.get("/v1/agent-kernel/work-folder", params={"workspace": str(folder)}).json() == {
        "workspace": str(folder),
        "personal": True,
    }
    assert client.get("/v1/agent-kernel/work-folder", params={"workspace": str(project)}).json()["personal"] is False
    assert client.get("/v1/agent-kernel/work-folder", params={"workspace": "/etc"}).status_code == 409


def test_the_folder_endpoint_says_which_folder_the_request_names(tmp_path):
    """«en descargas» con otra carpeta elegida: el pedido va a Descargas."""
    folder = _descargas(tmp_path)
    project = _external_repo(tmp_path)
    service = _service_with_home(tmp_path)
    service.personal_folders = frozenset({folder.resolve()})
    app = FastAPI()
    app.include_router(build_coding_workflow_router(service))
    client = TestClient(app)

    named = client.get(
        "/v1/agent-kernel/work-folder",
        params={"workspace": str(project), "text": "buscame una imagen random en descargas"},
    ).json()
    plain = client.get(
        "/v1/agent-kernel/work-folder", params={"workspace": str(project), "text": "arreglá el login"}
    ).json()

    assert named == {"workspace": str(project), "personal": False, "named": str(folder.resolve())}
    assert plain["named"] is None


def test_work_mode_accepts_a_dirty_repo_under_home_and_snapshots_it(tmp_path):
    repo = _external_repo(tmp_path)
    (repo / "main.py").write_text("print('editado')\n", encoding="utf-8")
    (repo / "suelto.txt").write_text("sin confirmar\n", encoding="utf-8")
    status_before = _git(repo, "status", "--porcelain=v1", "--untracked-files=all")
    head_before = _git(repo, "rev-parse", "HEAD")
    service = _service_with_home(tmp_path)

    result = service.start(
        CodingRunCreate(objective="Sobre sucio", workspace=str(repo), model_ref="local", idempotency_key="work-0005")
    )

    workflow = result["workflow"]
    assert workflow["integration"] == "apply"
    assert workflow["initialized_repo"] is False
    assert workflow["base_branch"] == "main"
    assert workflow["base_commit"] != head_before
    worktree = service._worktree_path(workflow)
    assert (worktree / "main.py").read_text(encoding="utf-8") == "print('editado')\n"
    assert (worktree / "suelto.txt").read_text(encoding="utf-8") == "sin confirmar\n"
    # La carpeta de la persona quedó exactamente igual.
    assert _git(repo, "rev-parse", "HEAD") == head_before
    assert _git(repo, "status", "--porcelain=v1", "--untracked-files=all") == status_before
    assert service.diff(result["run"]["id"])["diff"] == "Sin cambios."


def test_finish_in_apply_mode_lands_uncommitted_changes_in_the_users_folder(tmp_path):
    repo = _external_repo(tmp_path)
    (repo / "propio.txt").write_text("de la persona\n", encoding="utf-8")
    service = _service_with_home(tmp_path)
    store = service.store
    started = service.start(
        CodingRunCreate(objective="Cambiar saludo", workspace=str(repo), model_ref="local", idempotency_key="work-0006")
    )
    workflow = started["workflow"]
    worktree = service._worktree_path(workflow)
    (worktree / "main.py").write_text("print('chau')\n", encoding="utf-8")
    (worktree / "nuevo.py").write_text("x = 1\n", encoding="utf-8")
    # Mientras tanto la persona siguió con lo suyo, sin conflicto.
    (repo / "propio.txt").write_text("de la persona, más\n", encoding="utf-8")
    head_before = _git(repo, "rev-parse", "HEAD")
    _complete_run(store, started["run"]["id"])
    reviewed = service.diff(started["run"]["id"])
    request = CodingFinishRequest(
        expected_diff_checksum=reviewed["checksum"],
        message="feat: chau",
        cleanup=True,
        idempotency_key="finish-work-0006",
    )

    first = service.finish(started["run"]["id"], request)
    repeated = service.finish(started["run"]["id"], request)

    assert first["integration"] == "apply"
    assert first["applied_to"] == str(repo.resolve())
    assert first["merged_commit"] is None
    assert first["commit"] == repeated["commit"]
    assert repeated["cleaned"] is True
    assert (repo / "main.py").read_text(encoding="utf-8") == "print('chau')\n"
    assert (repo / "nuevo.py").read_text(encoding="utf-8") == "x = 1\n"
    assert (repo / "propio.txt").read_text(encoding="utf-8") == "de la persona, más\n"
    # Sin confirmar, sin tocar su rama ni su índice.
    assert _git(repo, "rev-parse", "HEAD") == head_before
    assert _git(repo, "rev-parse", "--abbrev-ref", "HEAD") == "main"
    assert _git(repo, "diff", "--cached", "--name-only") == ""
    assert _git(repo, "diff", "--name-only").splitlines() == ["main.py"]
    assert sorted(_git(repo, "ls-files", "--others", "--exclude-standard").splitlines()) == [
        "nuevo.py",
        "propio.txt",
    ]
    assert not worktree.exists()
    assert _git(repo, "branch", "--list", workflow["branch"]) == ""
    artifacts = store.snapshot(started["run"]["id"])["artifacts"]
    assert len([item for item in artifacts if item["kind"] == "integration-receipt"]) == 1


def test_finish_in_apply_mode_fails_clearly_when_the_folder_drifted(tmp_path):
    repo = _external_repo(tmp_path)
    service = _service_with_home(tmp_path)
    started = service.start(
        CodingRunCreate(objective="Conflicto", workspace=str(repo), model_ref="local", idempotency_key="work-0007")
    )
    worktree = service._worktree_path(started["workflow"])
    (worktree / "main.py").write_text("print('equipo')\n", encoding="utf-8")
    (repo / "main.py").write_text("print('persona')\n", encoding="utf-8")
    _complete_run(service.store, started["run"]["id"])
    reviewed = service.diff(started["run"]["id"])

    with pytest.raises(GitWorkflowError, match=r"cambió desde la instantánea.*main\.py"):
        service.finish(
            started["run"]["id"],
            CodingFinishRequest(
                expected_diff_checksum=reviewed["checksum"],
                message="feat: equipo",
                idempotency_key="finish-work-0007",
            ),
        )
    assert (repo / "main.py").read_text(encoding="utf-8") == "print('persona')\n"
    assert worktree.exists()


def test_external_roots_from_env_defaults_to_home_when_unset(monkeypatch):
    monkeypatch.delenv("DAIMON_EXTERNAL_ROOTS", raising=False)
    assert external_roots_from_env() == (Path.home(),)


def test_external_roots_from_env_narrows_to_the_configured_paths(monkeypatch, tmp_path):
    allowed_a = tmp_path / "proyectos"
    allowed_b = tmp_path / "otros"
    monkeypatch.setenv("DAIMON_EXTERNAL_ROOTS", f"{allowed_a}{os.pathsep}{allowed_b}")
    assert external_roots_from_env() == (allowed_a, allowed_b)


def test_external_roots_from_env_drops_relative_entries_and_falls_back_to_home_if_none_remain(monkeypatch):
    monkeypatch.setenv("DAIMON_EXTERNAL_ROOTS", f"repos/demo{os.pathsep}otra/relativa")
    assert external_roots_from_env() == (Path.home(),)


def test_env_var_narrows_which_external_repos_work_mode_accepts(tmp_path, monkeypatch):
    allowed = tmp_path / "solo-esta"
    allowed.mkdir()
    outside_env_but_under_home = tmp_path / "home" / "otra-carpeta"
    monkeypatch.setenv("DAIMON_EXTERNAL_ROOTS", str(allowed))
    daimon = tmp_path / "daimon"
    daimon.mkdir()
    service = CodingWorkflowService(
        AgentKernelStore(tmp_path / "kernel.db"),
        workspace_root=daimon,
        runtime_root=daimon / ".runtime" / "worktrees",
        external_roots=external_roots_from_env(),
    )
    repo = _external_repo(allowed)
    result = service.start(
        CodingRunCreate(objective="Agregar tests", workspace=str(repo), model_ref="local", idempotency_key="env-0001")
    )
    assert result["workflow"]["source_root"] == str(repo.resolve())

    outside_env_but_under_home.mkdir(parents=True)
    (outside_env_but_under_home / ".git").mkdir()
    with pytest.raises(GitWorkflowError, match="fuera"):
        service.start(
            CodingRunCreate(
                objective="No",
                workspace=str(outside_env_but_under_home),
                model_ref="local",
                idempotency_key="env-0002",
            )
        )


# --- Etiquetas (plan 2) -------------------------------------------------------
#
# La corrida nace con el `model_ref` que produce su etiqueta. Sin destino, no
# nace: ni sesión, ni worktree, y el motivo nombra la etiqueta.
#
# B7 (2026-09-12, commit 9cf1754) le dio al editor un selector de modelo que
# manda un `model_ref` concreto: sigue funcionando, y gana sobre cualquier
# etiqueta. `model_tag` y `model_ref` son excluyentes; sin ninguno de los
# dos, la corrida entera resuelve por la etiqueta por defecto del equipo
# (el Peón) — ver `test_a_request_with_no_model_source_and_no_registry_still_refuses_not_guesses`
# y el test de defaults más arriba para ese caso.


def _connections(tmp_path: Path) -> ProviderConnectionStore:
    return ProviderConnectionStore(metadata_path=tmp_path / "pc.json", secrets_path=tmp_path / "pc-secrets.json")


def _tagged_service(tmp_path: Path, connections: ProviderConnectionStore | None) -> CodingWorkflowService:
    return CodingWorkflowService(
        AgentKernelStore(tmp_path / "kernel.db"),
        workspace_root=tmp_path,
        runtime_root=tmp_path / ".runtime" / "worktrees",
        provider_connections=connections,
    )


def test_a_run_born_from_a_tag_carries_the_tags_model_ref_in_its_policy(tmp_path):
    _repo(tmp_path)
    connections = _connections(tmp_path)
    created = connections.create(provider="openrouter", label="or", base_url=None, default_model=None, api_key="k")
    connections.assign_tag("arquitecto", created["id"], model="anthropic/claude-opus-5")
    service = _tagged_service(tmp_path, connections)

    started = service.start(
        CodingRunCreate(
            objective="Corregir y probar la respuesta",
            workspace="repos/demo",
            model_tag="arquitecto",
            idempotency_key="workflow-tag-arquitecto-0001",
        )
    )

    policy = started["run"]["policy"]
    assert policy["model_ref"] == f"connection:{created['id']}/anthropic/claude-opus-5"
    assert policy["model_tag"] == "arquitecto"
    assert policy["writer_agent"] == "native-coder"


@pytest.mark.parametrize("tag", MODEL_TAGS)
def test_every_tag_starts_on_the_local_model_out_of_the_box(tmp_path, tag):
    _repo(tmp_path)
    service = _tagged_service(tmp_path, _connections(tmp_path))

    started = service.start(
        CodingRunCreate(
            objective="x", workspace="repos/demo", model_tag=tag, idempotency_key=f"workflow-tag-fresh-{tag}"
        )
    )

    assert started["run"]["policy"]["model_ref"] == "local"
    assert started["run"]["policy"]["model_tag"] == tag


def test_a_fresh_install_runs_on_the_local_model_without_choosing_anything(tmp_path):
    """El camino feliz de una instalación nueva: el compositor del Modo Work y
    `scripts/daimon-agent team` no eligen modelo ni nivel, así que la corrida
    resuelve por el Peón. Antes de las etiquetas eso era el modelo local, y con
    la semilla de `DEFAULT_LOCAL_TAGS` lo sigue siendo: nadie ve un 409 por no
    haber configurado nada todavía."""
    _repo(tmp_path)
    service = _tagged_service(tmp_path, _connections(tmp_path))

    started = service.start(
        CodingRunCreate(objective="x", workspace="repos/demo", idempotency_key="workflow-fresh-install-01")
    )

    assert started["run"]["policy"]["model_ref"] == "local"
    assert started["run"]["policy"]["model_tag"] == "peon"


@pytest.mark.parametrize("tag", MODEL_TAGS)
def test_a_tag_without_a_target_refuses_to_start_and_leaves_nothing_behind(tmp_path, tag):
    _repo(tmp_path)
    connections = _connections(tmp_path)
    connections.clear_tag(tag)  # el Peón nace en local; para recorrer el universo entero se suelta
    service = _tagged_service(tmp_path, connections)

    with pytest.raises(ValueError, match=MODEL_TAG_LABELS[tag]):
        service.start(
            CodingRunCreate(
                objective="x", workspace="repos/demo", model_tag=tag, idempotency_key=f"workflow-tag-unassigned-{tag}"
            )
        )

    assert service.store.list_sessions("personal") == []
    assert not (tmp_path / ".runtime" / "worktrees").exists()


def test_a_tag_in_a_profile_without_connections_is_refused_not_guessed(tmp_path):
    _repo(tmp_path)
    service = _tagged_service(tmp_path, None)

    with pytest.raises(ValueError, match="registro de conexiones"):
        service.start(
            CodingRunCreate(
                objective="x", workspace="repos/demo", model_tag="peon", idempotency_key="workflow-tag-nostore-01"
            )
        )


def test_an_empty_model_ref_is_rejected_instead_of_meaning_two_things():
    """`""` no es `None`: le ganaría a la etiqueta y resolvería al local, así que
    la misma cadena diría "no elegí nada" y "elegí el local". El editor nunca la
    manda; un llamador directo de la API tampoco puede."""
    with pytest.raises(ValidationError):
        CodingRunCreate(objective="x", workspace="repos/demo", model_ref="", idempotency_key="workflow-ref-empty-0001")


def test_a_tag_and_an_explicit_model_ref_together_are_rejected():
    with pytest.raises(ValidationError, match="no los dos"):
        CodingRunCreate(
            objective="x",
            workspace="repos/demo",
            model_tag="arquitecto",
            model_ref="local",
            idempotency_key="workflow-tag-both-0001",
        )


def test_without_a_tag_the_explicit_model_ref_still_rules(tmp_path):
    _repo(tmp_path)
    service = _tagged_service(tmp_path, _connections(tmp_path))

    started = service.start(
        CodingRunCreate(
            objective="x", workspace="repos/demo", model_ref="cloud", idempotency_key="workflow-ref-cloud-0001"
        )
    )

    assert started["run"]["policy"]["model_ref"] == "cloud"
    assert started["run"]["policy"]["model_tag"] is None


def test_http_refuses_a_run_whose_tag_has_no_target_and_says_which(tmp_path):
    _repo(tmp_path)
    connections = _connections(tmp_path)
    connections.clear_tag("arquitecto")  # las dos nacen en local; para probar el 409 se suelta
    app = FastAPI()
    app.include_router(build_coding_workflow_router(_tagged_service(tmp_path, connections)))

    response = TestClient(app).post(
        "/v1/agent-kernel/coding-runs",
        json={
            "objective": "x",
            "workspace": "repos/demo",
            "model_tag": "arquitecto",
            "idempotency_key": "http-tag-0001",
        },
    )

    assert response.status_code == 409
    assert "Arquitecto" in response.json()["detail"]
    assert "Cerebro" in response.json()["detail"]
    assert not (tmp_path / ".runtime" / "worktrees").exists()


def test_an_old_client_asking_for_sensei_starts_a_peon_run_instead_of_a_422(tmp_path):
    """La app de escritorio y el APK instalados antes del 27/9/2026 mandan
    `model_tag: "sensei"` en cada corrida del editor. Sensei ya no existe, pero
    esa corrida tiene que arrancar (como el Peón), no morir en un 422 hasta que
    alguien recompile la app."""
    _repo(tmp_path)
    app = FastAPI()
    app.include_router(build_coding_workflow_router(_tagged_service(tmp_path, _connections(tmp_path))))

    response = TestClient(app).post(
        "/v1/agent-kernel/coding-runs",
        json={
            "objective": "x",
            "workspace": "repos/demo",
            "model_tag": "sensei",
            "idempotency_key": "http-tag-sensei-01",
        },
    )

    assert response.status_code == 201, response.text
    assert response.json()["run"]["policy"]["model_tag"] == "peon"


def test_a_team_run_carries_both_models_and_starts_with_the_arquitecto_spec(tmp_path):
    """El Equipo: la corrida nace con el modelo del Arquitecto, el del Peón va
    aparte, y la única tarea inicial es la spec. Sin modo, aprueba en Plan."""
    _repo(tmp_path)
    connections = _connections(tmp_path)
    created = connections.create(provider="deepseek", label="ds", base_url=None, default_model=None, api_key="k")
    connections.assign_tag("arquitecto", created["id"], model="deepseek-v4-pro")
    service = _tagged_service(tmp_path, connections)

    started = service.start(
        CodingRunCreate(objective="x", workspace="repos/demo", team=True, idempotency_key="workflow-team-0001")
    )

    policy = started["run"]["policy"]
    assert policy["team"] == "equipo"
    assert policy["model_ref"] == f"connection:{created['id']}/deepseek-v4-pro"
    assert policy["peon_ref"] == "local"
    assert policy["run_mode"] == "plan"
    assert [task["agent_id"] for task in started["run"]["tasks"]] == ["arquitecto"]


def test_asking_with_the_team_chosen_answers_with_the_arquitecto_and_writes_no_spec(tmp_path):
    """Una consulta no tiene nada que especificar ni que aprobar, aunque el Equipo esté elegido:
    contesta el modelo que piensa, y no hace falta que el Peón tenga uno."""
    _repo(tmp_path)
    connections = _connections(tmp_path)
    created = connections.create(provider="deepseek", label="ds", base_url=None, default_model=None, api_key="k")
    connections.assign_tag("arquitecto", created["id"], model="deepseek-v4-pro")
    connections.clear_tag("peon")
    service = _tagged_service(tmp_path, connections)

    started = service.start(
        CodingRunCreate(
            objective="¿cómo está el repo?",
            workspace="repos/demo",
            team=True,
            run_mode="ask",
            idempotency_key="workflow-team-ask-0001",
        )
    )

    policy = started["run"]["policy"]
    assert policy["run_mode"] == "ask"
    assert policy["team"] is None and policy["peon_ref"] is None
    assert policy["model_ref"] == f"connection:{created['id']}/deepseek-v4-pro"
    assert [task["agent_id"] for task in started["run"]["tasks"]] == ["native-researcher"]


def test_a_team_run_can_be_all_cloud(tmp_path):
    """Sin modelo local: Arquitecto y Peón en la nube, cada uno con el suyo."""
    _repo(tmp_path)
    connections = _connections(tmp_path)
    created = connections.create(provider="deepseek", label="ds", base_url=None, default_model=None, api_key="k")
    connections.assign_tag("arquitecto", created["id"], model="deepseek-v4-pro")
    connections.assign_tag("peon", created["id"], model="deepseek-flash")
    service = _tagged_service(tmp_path, connections)

    policy = service.start(
        CodingRunCreate(objective="x", workspace="repos/demo", team=True, idempotency_key="workflow-team-cloud-01")
    )["run"]["policy"]

    assert policy["model_ref"] == f"connection:{created['id']}/deepseek-v4-pro"
    assert policy["peon_ref"] == f"connection:{created['id']}/deepseek-flash"


def test_el_equipo_corre_con_el_esfuerzo_de_cada_puesto(tmp_path):
    """Lucas, 1/12: el esfuerzo elegido no viajaba con el Equipo. Se configura por puesto en Cerebro,
    lo guarda el host junto al modelo del puesto y la corrida nace con los dos."""
    _repo(tmp_path)
    connections = _connections(tmp_path)
    created = connections.create(provider="deepseek", label="ds", base_url=None, default_model=None, api_key="k")
    connections.assign_tag("arquitecto", created["id"], model="deepseek-v4-pro")
    connections.assign_tag("peon", created["id"], model="deepseek-flash")
    connections.set_tag_effort("arquitecto", "max")
    connections.set_tag_effort("peon", "low")
    service = _tagged_service(tmp_path, connections)

    team = service.start(
        CodingRunCreate(objective="x", workspace="repos/demo", team=True, idempotency_key="workflow-team-effort-01")
    )["run"]["policy"]
    assert (team["reasoning_variant"], team["peon_reasoning_variant"]) == ("max", "low")

    # Fuera del Equipo manda lo que viaja con el pedido (el esfuerzo elegido al lado del modelo).
    solo = service.start(
        CodingRunCreate(
            objective="y",
            workspace="repos/demo",
            model_ref="local",
            reasoning_variant="high",
            idempotency_key="workflow-team-effort-02",
        )
    )["run"]["policy"]
    assert (solo["reasoning_variant"], solo["peon_reasoning_variant"]) == ("high", None)


@pytest.mark.parametrize("tag", MODEL_TAGS)
def test_a_team_without_either_model_refuses_to_start_and_says_which(tmp_path, tag):
    _repo(tmp_path)
    connections = _connections(tmp_path)
    connections.clear_tag(tag)
    service = _tagged_service(tmp_path, connections)

    with pytest.raises(ValueError, match=MODEL_TAG_LABELS[tag]):
        service.start(
            CodingRunCreate(objective="x", workspace="repos/demo", team=True, idempotency_key=f"workflow-team-no-{tag}")
        )
    assert not (tmp_path / ".runtime" / "worktrees").exists()


@pytest.mark.parametrize("extra", [{"model_ref": "local"}, {"model_tag": "peon"}])
def test_a_team_run_does_not_take_another_model_source(extra):
    with pytest.raises(ValueError, match="Equipo"):
        CodingRunCreate(
            objective="x", workspace="repos/demo", team=True, idempotency_key="workflow-team-both-01", **extra
        )


# ── las copias no se acumulan (24/11) ────────────────────────────────────────
def _service(tmp_path, store):
    return CodingWorkflowService(store, workspace_root=tmp_path, runtime_root=tmp_path / ".runtime" / "worktrees")


def test_una_corrida_que_no_cambio_nada_suelta_su_copia_y_su_rama(tmp_path):
    source = _repo(tmp_path)
    store = AgentKernelStore(tmp_path / "kernel.db")
    service = _service(tmp_path, store)
    started = service.start(_request())
    worktree = tmp_path / started["workflow"]["worktree"]
    assert worktree.is_dir()

    # Mientras trabaja, la copia no se toca.
    assert service.release_idle_copy(started["run"]["id"]) is False
    assert worktree.is_dir()

    _complete_run(store, started["run"]["id"])
    assert service.release_idle_copy(started["run"]["id"]) is True
    assert not worktree.exists()
    assert started["workflow"]["branch"] not in _git(source, "branch", "--list")
    # Sin copia no hay diff: antes git subía hasta otro repo y devolvía el suyo.
    assert service.diff(started["run"]["id"])["diff"] == ""


def test_una_copia_con_cambios_no_se_suelta(tmp_path):
    _repo(tmp_path)
    store = AgentKernelStore(tmp_path / "kernel.db")
    service = _service(tmp_path, store)
    started = service.start(_request())
    worktree = tmp_path / started["workflow"]["worktree"]
    (worktree / "app.py").write_text("answer = 42\n", encoding="utf-8")
    _complete_run(store, started["run"]["id"])

    assert service.release_idle_copy(started["run"]["id"]) is False
    assert service.release_idle_copies() == 0
    assert (worktree / "app.py").read_text(encoding="utf-8") == "answer = 42\n"

    # Con el cambio commiteado en la copia, tampoco: es trabajo sin integrar.
    _git(worktree, "-c", "user.email=t@t", "-c", "user.name=t", "commit", "-am", "cambio")
    assert service.release_idle_copy(started["run"]["id"]) is False
    assert worktree.is_dir()


def test_al_arrancar_se_sueltan_las_copias_intactas_y_los_restos(tmp_path):
    _repo(tmp_path)
    store = AgentKernelStore(tmp_path / "kernel.db")
    service = _service(tmp_path, store)
    started = service.start(_request())
    _complete_run(store, started["run"]["id"])
    resto = service.runtime_root / "resto-viejo"
    (resto / "__pycache__").mkdir(parents=True)

    assert service.release_idle_copies() == 1
    assert service.drop_leftovers() == 1
    assert not resto.exists()
    assert not (tmp_path / started["workflow"]["worktree"]).exists()


def test_la_sesion_sigue_con_una_copia_nueva_despues_de_soltarla(tmp_path):
    _repo(tmp_path)
    store = AgentKernelStore(tmp_path / "kernel.db")
    service = _service(tmp_path, store)
    first = service.start(_request())
    _complete_run(store, first["run"]["id"])
    assert service.release_idle_copy(first["run"]["id"]) is True

    again = service.start(_request("workflow-request-0002").model_copy(update={"session_id": first["session"]["id"]}))
    assert again["session"]["id"] == first["session"]["id"]
    assert (tmp_path / again["workflow"]["worktree"]).is_dir()


def test_borrar_la_sesion_se_lleva_su_copia_aunque_tenga_cambios(tmp_path):
    source = _repo(tmp_path)
    store = AgentKernelStore(tmp_path / "kernel.db")
    service = _service(tmp_path, store)
    started = service.start(_request())
    worktree = tmp_path / started["workflow"]["worktree"]
    (worktree / "app.py").write_text("answer = 42\n", encoding="utf-8")
    _complete_run(store, started["run"]["id"])

    from daimon_host.agent_kernel.routes import build_agent_kernel_router

    app = FastAPI()
    app.include_router(
        build_agent_kernel_router(
            store,
            on_session_deleted=service.discard_session_copy,
            session_has_unintegrated_changes=service.session_copy_has_changes,
        )
    )
    client = TestClient(app)
    # Con cambios sin integrar, primero avisa y no borra nada.
    warned = client.delete(f"/v1/agent-kernel/sessions/{started['session']['id']}")
    assert warned.status_code == 409
    assert "cambios sin integrar" in warned.json()["detail"]
    assert (worktree / "app.py").read_text(encoding="utf-8") == "answer = 42\n"
    assert store.get_session(started["session"]["id"]) is not None

    response = client.delete(
        f"/v1/agent-kernel/sessions/{started['session']['id']}", params={"discard_changes": "true"}
    )

    assert response.status_code == 204
    assert not worktree.exists()
    assert started["workflow"]["branch"] not in _git(source, "branch", "--list")


def test_al_arrancar_se_va_la_copia_que_ninguna_sesion_reclama_si_no_guarda_trabajo(tmp_path):
    source = _repo(tmp_path)
    viejo = AgentKernelStore(tmp_path / "viejo.db")
    antes = _service(tmp_path, viejo)
    limpia = antes.start(_request("workflow-huerfana-0001"))
    con_trabajo = antes.start(_request("workflow-huerfana-0002"))
    copia_con_trabajo = tmp_path / con_trabajo["workflow"]["worktree"]
    (copia_con_trabajo / "app.py").write_text("answer = 42\n", encoding="utf-8")
    # Un resto cuyo `.git` apunta a una copia que git ya olvidó.
    muerto = antes.runtime_root / "muerto"
    muerto.mkdir()
    (muerto / ".git").write_text("gitdir: /no/existe/worktrees/muerto\n", encoding="utf-8")

    # Otro arranque, con una base que no conoce esas sesiones (se borraron).
    service = _service(tmp_path, AgentKernelStore(tmp_path / "nuevo.db"))
    # Recién quedó sin repo: puede guardar cambios sin integrar, se conserva.
    assert service.drop_leftovers() == 1
    assert muerto.is_dir()
    viejo_de = time.time() - 15 * 86400
    os.utime(muerto, (viejo_de, viejo_de))
    assert service.drop_leftovers() == 1

    assert not (tmp_path / limpia["workflow"]["worktree"]).exists()
    assert limpia["workflow"]["branch"] not in _git(source, "branch", "--list")
    assert not muerto.exists()
    assert (copia_con_trabajo / "app.py").read_text(encoding="utf-8") == "answer = 42\n"


def test_una_copia_sin_sesion_con_commits_propios_o_en_una_rama_ajena_no_se_toca(tmp_path):
    source = _repo(tmp_path)
    antes = _service(tmp_path, AgentKernelStore(tmp_path / "viejo.db"))
    con_commit = antes.start(_request("workflow-propia-0001"))
    copia = tmp_path / con_commit["workflow"]["worktree"]
    (copia / "app.py").write_text("answer = 42\n", encoding="utf-8")
    _git(copia, "-c", "user.email=t@t", "-c", "user.name=t", "commit", "-am", "trabajo sin integrar")
    # Una copia limpia pero parada en una rama que no cortó Daimon.
    ajena = antes.start(_request("workflow-propia-0002"))
    copia_ajena = tmp_path / ajena["workflow"]["worktree"]
    _git(copia_ajena, "switch", "-c", "mi-rama")

    service = _service(tmp_path, AgentKernelStore(tmp_path / "nuevo.db"))
    assert service.drop_leftovers() == 0

    assert (copia / "app.py").read_text(encoding="utf-8") == "answer = 42\n"
    assert copia_ajena.is_dir()
    assert "mi-rama" in _git(source, "branch", "--list")


def test_borrar_una_sesion_cuya_copia_ya_no_esta_no_falla(tmp_path):
    _repo(tmp_path)
    store = AgentKernelStore(tmp_path / "kernel.db")
    service = _service(tmp_path, store)
    started = service.start(_request())
    _complete_run(store, started["run"]["id"])
    assert service.release_idle_copy(started["run"]["id"]) is True

    assert service.discard_session_copy(store.get_session(started["session"]["id"])) is False


def test_borrar_una_sesion_sin_cambios_no_pide_confirmar(tmp_path):
    _repo(tmp_path)
    store = AgentKernelStore(tmp_path / "kernel.db")
    service = _service(tmp_path, store)
    started = service.start(_request())
    _complete_run(store, started["run"]["id"])

    from daimon_host.agent_kernel.routes import build_agent_kernel_router

    app = FastAPI()
    app.include_router(
        build_agent_kernel_router(
            store,
            on_session_deleted=service.discard_session_copy,
            session_has_unintegrated_changes=service.session_copy_has_changes,
        )
    )
    assert TestClient(app).delete(f"/v1/agent-kernel/sessions/{started['session']['id']}").status_code == 204
    assert not (tmp_path / started["workflow"]["worktree"]).exists()


def test_seguir_una_sesion_repite_lo_de_la_ultima_corrida_con_el_pedido_nuevo(tmp_path):
    """Lo que usa el teléfono: sólo manda el pedido."""
    _repo(tmp_path)
    store = AgentKernelStore(tmp_path / "kernel.db")
    service = _service(tmp_path, store)
    first = service.start(_request())
    _complete_run(store, first["run"]["id"])

    again = service.continue_session(first["session"]["id"], "Ahora sumale un test")

    assert again["session"]["id"] == first["session"]["id"]
    assert again["run"]["id"] != first["run"]["id"]
    assert again["run"]["objective"] == "Ahora sumale un test"
    policy = again["run"]["policy"]
    assert policy["writer_agent"] == first["run"]["policy"]["writer_agent"]
    assert policy["model_ref"] == first["run"]["policy"]["model_ref"]
    # Los pedidos anteriores viajan, como cuando se sigue desde el escritorio.
    assert [turn["objective"] for turn in policy["previous_turns"]] == ["Corregir y probar la respuesta"]


def test_seguir_una_sesion_que_trabaja_o_que_no_existe_se_rechaza_por_http(tmp_path):
    _repo(tmp_path)
    store = AgentKernelStore(tmp_path / "kernel.db")
    service = _service(tmp_path, store)
    first = service.start(_request())
    app = FastAPI()
    app.include_router(build_coding_workflow_router(service))
    client = TestClient(app)

    busy = client.post(f"/v1/agent-kernel/sessions/{first['session']['id']}/continue", json={"objective": "otra"})
    assert busy.status_code == 409
    assert "todavía está trabajando" in busy.json()["detail"]
    assert client.post("/v1/agent-kernel/sessions/ses_nada/continue", json={"objective": "otra"}).status_code == 404
    assert (
        client.post(f"/v1/agent-kernel/sessions/{first['session']['id']}/continue", json={"objective": ""}).status_code
        == 422
    )

    _complete_run(store, first["run"]["id"])
    ok = client.post(f"/v1/agent-kernel/sessions/{first['session']['id']}/continue", json={"objective": "otra"})
    assert ok.status_code == 201
    assert ok.json()["session"]["id"] == first["session"]["id"]


def test_una_sesion_que_no_es_de_codigo_no_se_sigue(tmp_path):
    from daimon_host.agent_kernel import SessionCreate

    store = AgentKernelStore(tmp_path / "kernel.db")
    service = _service(tmp_path, store)
    # Tiene carpeta, pero no es del flujo de Código: seguirla armaría otra sesión sin decirlo.
    chat = store.create_session(
        SessionCreate(title="charla", workspace=".", surface="editor", metadata={"source_workspace": "repos/demo"})
    )

    with pytest.raises(ValueError, match="no es de Código"):
        service.continue_session(chat["id"], "hola")


def test_seguir_desde_el_telefono_nunca_hereda_auto_y_lo_que_escribe_vuelve_a_pedir_permiso(tmp_path):
    """En Auto lo que escribe no pide permiso: ese permiso es de la ventana y no viaja al teléfono."""
    from daimon_host.agent_runtime.worker import AgentKernelWorker

    _repo(tmp_path)
    store = AgentKernelStore(tmp_path / "kernel.db")
    service = _service(tmp_path, store)
    first = service.start(_request().model_copy(update={"run_mode": "auto"}))
    assert first["run"]["policy"]["run_mode"] == "auto"
    _complete_run(store, first["run"]["id"])

    again = service.continue_session(first["session"]["id"], "seguí")

    assert again["run"]["policy"]["run_mode"] is None
    writer = next(task for task in again["run"]["tasks"] if task["agent_id"] == "codex")
    gate = AgentKernelWorker._pending_gate(type("W", (), {"store": store})(), writer)
    assert gate is not None and gate.action_type == "workspace:write"


def test_seguir_con_la_misma_clave_no_arma_otra_corrida(tmp_path):
    _repo(tmp_path)
    store = AgentKernelStore(tmp_path / "kernel.db")
    service = _service(tmp_path, store)
    first = service.start(_request())
    _complete_run(store, first["run"]["id"])

    once = service.continue_session(first["session"]["id"], "seguí", idempotency_key="telefono-0001")
    twice = service.continue_session(first["session"]["id"], "seguí", idempotency_key="telefono-0001")

    assert once["run"]["id"] == twice["run"]["id"]
    assert len(store.list_runs(first["session"]["id"])) == 2


def test_la_sesion_de_otra_cuenta_no_se_sigue(tmp_path):
    _repo(tmp_path)
    store = AgentKernelStore(tmp_path / "kernel.db")
    service = _service(tmp_path, store)
    first = service.start(_request())
    _complete_run(store, first["run"]["id"])

    with pytest.raises(KeyError):
        service.continue_session(first["session"]["id"], "seguí", tenant_id="otra")


def test_la_clave_del_telefono_no_devuelve_la_corrida_de_otra_sesion(tmp_path):
    _repo(tmp_path)
    store = AgentKernelStore(tmp_path / "kernel.db")
    service = _service(tmp_path, store)
    otra = service.start(_request("clave-que-elige-el-telefono"))
    _complete_run(store, otra["run"]["id"])
    mia = service.start(_request("workflow-request-0002"))
    _complete_run(store, mia["run"]["id"])

    seguida = service.continue_session(mia["session"]["id"], "seguí", idempotency_key="clave-que-elige-el-telefono")

    assert seguida["session"]["id"] == mia["session"]["id"]
    assert seguida["run"]["id"] not in {otra["run"]["id"], mia["run"]["id"]}


def _context_service(tmp_path, store):
    context_store = AgentContextStore(tmp_path / ".runtime" / "context")
    service = CodingWorkflowService(
        store,
        workspace_root=tmp_path,
        runtime_root=tmp_path / ".runtime" / "worktrees",
        context_store=context_store,
    )
    return service, context_store


def test_seguir_desde_el_telefono_con_modo_y_modelo_elegidos_a_la_vista(tmp_path):
    """La caja del teléfono es la del escritorio: lo que se elige ahí manda, Auto incluido."""
    from daimon_host.coding_workflow import CodingContinue

    _repo(tmp_path)
    store = AgentKernelStore(tmp_path / "kernel.db")
    service = _service(tmp_path, store)
    first = service.start(_request().model_copy(update={"run_mode": "plan"}))
    _complete_run(store, first["run"]["id"])

    choice = CodingContinue(objective="seguí", run_mode="auto", model_ref="local")
    again = service.continue_session(first["session"]["id"], "seguí", choice=choice)

    assert again["run"]["policy"]["run_mode"] == "auto"
    assert again["run"]["policy"]["model_ref"] == "local"
    assert again["run"]["policy"]["model_tag"] is None


def test_sin_elegir_nada_el_telefono_sigue_heredando_y_auto_no_viaja(tmp_path):
    from daimon_host.coding_workflow import CodingContinue

    _repo(tmp_path)
    store = AgentKernelStore(tmp_path / "kernel.db")
    service = _service(tmp_path, store)
    first = service.start(_request().model_copy(update={"run_mode": "auto"}))
    _complete_run(store, first["run"]["id"])

    again = service.continue_session(first["session"]["id"], "seguí", choice=CodingContinue(objective="seguí"))

    assert again["run"]["policy"]["run_mode"] is None
    assert again["run"]["policy"]["model_ref"] == first["run"]["policy"]["model_ref"]


def test_dos_fuentes_de_modelo_a_la_vez_se_rechazan():
    from daimon_host.coding_workflow import CodingContinue

    with pytest.raises(ValidationError):
        CodingContinue(objective="x", model_ref="local", team=True)
    with pytest.raises(ValidationError):
        CodingContinue(objective="x", model_ref="local", model_tag="arquitecto")


def test_los_adjuntos_de_un_pedido_que_sigue_la_sesion_no_se_pierden(tmp_path):
    """Antes sólo contaban los del primer pedido: los de un pedido siguiente se perdían sin aviso."""
    _repo(tmp_path)
    store = AgentKernelStore(tmp_path / "kernel.db")
    service, context_store = _context_service(tmp_path, store)
    first = service.start(_request())
    _complete_run(store, first["run"]["id"])
    foto = context_store.put(
        filename="pantalla.png", content_type="image/png", data=b"\x89PNG\r\n\x1a\n" + b"0" * 64, tenant_id="personal"
    )

    request = _request("workflow-request-0002").model_copy(
        update={"session_id": first["session"]["id"], "attachment_ids": [foto["id"]]}
    )
    again = service.start(request)

    assert again["run"]["policy"]["attachment_ids"] == [foto["id"]]
    # Los del primer pedido siguen en la sesión; la corrida nueva no los duplica.
    assert first["run"]["policy"]["attachment_ids"] == []


def test_un_adjunto_que_no_existe_frena_el_pedido_que_sigue(tmp_path):
    _repo(tmp_path)
    store = AgentKernelStore(tmp_path / "kernel.db")
    service, _ = _context_service(tmp_path, store)
    first = service.start(_request())
    _complete_run(store, first["run"]["id"])

    request = _request("workflow-request-0002").model_copy(
        update={"session_id": first["session"]["id"], "attachment_ids": ["ctx_no_existe"]}
    )
    with pytest.raises(ValueError):
        service.start(request)
    assert len(store.list_runs(first["session"]["id"])) == 1


def test_seguir_por_http_lleva_modo_modelo_y_adjuntos(tmp_path):
    _repo(tmp_path)
    store = AgentKernelStore(tmp_path / "kernel.db")
    service, context_store = _context_service(tmp_path, store)
    first = service.start(_request())
    _complete_run(store, first["run"]["id"])
    nota = context_store.put(filename="nota.txt", content_type="text/plain", data=b"mirar esto", tenant_id="personal")
    app = FastAPI()
    app.include_router(build_coding_workflow_router(service))
    client = TestClient(app)

    response = client.post(
        f"/v1/agent-kernel/sessions/{first['session']['id']}/continue",
        json={"objective": "seguí", "run_mode": "manual", "model_ref": "local", "attachment_ids": [nota["id"]]},
    )

    assert response.status_code == 201
    policy = response.json()["run"]["policy"]
    assert (policy["run_mode"], policy["model_ref"], policy["attachment_ids"]) == ("manual", "local", [nota["id"]])
    bad = client.post(
        f"/v1/agent-kernel/sessions/{first['session']['id']}/continue",
        json={"objective": "seguí", "run_mode": "cualquiera"},
    )
    assert bad.status_code == 422


def test_el_telefono_arma_una_sesion_nueva_solo_en_un_repo_ya_usado(tmp_path):
    from daimon_host.coding_workflow import CodingPhoneStart

    _repo(tmp_path)
    store = AgentKernelStore(tmp_path / "kernel.db")
    service = _service(tmp_path, store)
    first = service.start(_request())
    _complete_run(store, first["run"]["id"])
    usado = first["session"]["metadata"]["source_workspace"]
    assert service.known_workspaces() == [usado]

    nueva = service.start_from_phone(
        CodingPhoneStart(
            objective="Arreglá el tope", workspace=usado, idempotency_key="tel-0001", run_mode="plan", model_ref="local"
        )
    )

    assert nueva["session"]["id"] != first["session"]["id"]
    assert nueva["run"]["policy"]["run_mode"] == "plan"
    assert nueva["run"]["policy"]["model_ref"] == "local"
    # Otra carpeta (aunque exista) no: el teléfono no elige rutas.
    with pytest.raises(ValueError, match="todavía no se usó"):
        service.start_from_phone(CodingPhoneStart(objective="x", workspace=str(tmp_path), idempotency_key="tel-0002"))


def test_crear_desde_el_telefono_lleva_el_modo_elegido_auto_incluido_y_sin_elegir_no_es_auto(tmp_path):
    """Auto se elige a la vista en la caja del teléfono; sin elegir nunca lo es."""
    from daimon_host.coding_workflow import CodingPhoneStart

    _repo(tmp_path)
    store = AgentKernelStore(tmp_path / "kernel.db")
    service = _service(tmp_path, store)
    first = service.start(_request())
    _complete_run(store, first["run"]["id"])
    usado = first["session"]["metadata"]["source_workspace"]

    elegido = service.start_from_phone(
        CodingPhoneStart(
            objective="Hacelo solo", workspace=usado, idempotency_key="tel-auto-1", run_mode="auto", model_ref="local"
        )
    )
    sin_elegir = service.start_from_phone(
        CodingPhoneStart(objective="Mirá esto", workspace=usado, idempotency_key="tel-auto-2", model_ref="local")
    )

    assert elegido["run"]["policy"]["run_mode"] == "auto"
    assert sin_elegir["run"]["policy"].get("run_mode") != "auto"


def test_crear_desde_el_telefono_por_http(tmp_path):
    _repo(tmp_path)
    store = AgentKernelStore(tmp_path / "kernel.db")
    service = _service(tmp_path, store)
    first = service.start(_request())
    _complete_run(store, first["run"]["id"])
    app = FastAPI()
    app.include_router(build_coding_workflow_router(service))
    client = TestClient(app)
    usado = first["session"]["metadata"]["source_workspace"]

    ok = client.post(
        "/v1/agent-kernel/coding-sessions",
        json={"objective": "Sumale un test", "workspace": usado, "idempotency_key": "tel-0003", "model_ref": "local"},
    )
    assert ok.status_code == 201
    assert ok.json()["run"]["policy"]["model_ref"] == "local"
    otra = client.post(
        "/v1/agent-kernel/coding-sessions",
        json={"objective": "x", "workspace": "/etc", "idempotency_key": "tel-0004"},
    )
    assert otra.status_code == 409


def test_la_actividad_de_codigo_da_la_ultima_corrida_de_cada_sesion(tmp_path):
    from daimon_host.agent_kernel import SessionCreate

    _repo(tmp_path)
    store = AgentKernelStore(tmp_path / "kernel.db")
    service = _service(tmp_path, store)
    first = service.start(_request())
    _complete_run(store, first["run"]["id"])
    again = service.continue_session(first["session"]["id"], "seguí")
    # Una sesión que no es de Código no aparece.
    store.create_session(SessionCreate(title="charla", workspace=".", surface="editor", metadata={}))

    activity = service.activity()

    assert len(activity) == 1
    item = activity[0]
    assert item["session_id"] == first["session"]["id"]
    assert item["run_id"] == again["run"]["id"]
    assert item["status"] not in ("completed",)
    assert set(item) == {"session_id", "title", "run_id", "status", "updated_at"}
