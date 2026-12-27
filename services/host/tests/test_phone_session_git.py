"""El panel Git de una sesión de Código desde el teléfono."""

from __future__ import annotations

import subprocess
from pathlib import Path

import pytest

from daimon_host.git_workflow import GitWorkflowError
from daimon_host.phone.session_git import commit, status, sync


def _git(cwd: Path, *args: str) -> str:
    return subprocess.run(["git", "-C", str(cwd), *args], check=True, capture_output=True, text=True).stdout


@pytest.fixture
def repo(tmp_path: Path) -> Path:
    root = tmp_path / "copia"
    root.mkdir()
    _git(root, "init", "-b", "daimon/login")
    _git(root, "config", "user.email", "test@daimon.local")
    _git(root, "config", "user.name", "Daimon Test")
    (root / "login.ts").write_text("export const tope = 8000;\n", encoding="utf-8")
    _git(root, "add", ".")
    _git(root, "commit", "-m", "base")
    return root


def _remote(tmp_path: Path, repo: Path) -> Path:
    bare = tmp_path / "remoto.git"
    subprocess.run(["git", "init", "--bare", "-b", "main", str(bare)], check=True, capture_output=True)
    _git(repo, "remote", "add", "origin", str(bare))
    return bare


def test_el_estado_trae_rama_cambios_e_historial(repo: Path) -> None:
    (repo / "login.ts").write_text("export const tope = 9000;\n", encoding="utf-8")
    (repo / "nuevo.ts").write_text("x\n", encoding="utf-8")

    got = status(repo)

    assert got["branch"] == "daimon/login"
    assert got["upstream"] is None
    assert {(c["path"], c["status"]) for c in got["changes"]} == {("login.ts", "M"), ("nuevo.ts", "?")}
    assert [c["subject"] for c in got["log"]] == ["base"]
    assert set(got["log"][0]) == {"hash", "short", "subject", "author", "date"}


def test_commit_agrega_todo_y_deja_la_copia_limpia(repo: Path) -> None:
    (repo / "login.ts").write_text("export const tope = 9000;\n", encoding="utf-8")
    (repo / "nuevo.ts").write_text("x\n", encoding="utf-8")

    head = commit(repo, "Tope a 9 segundos")

    assert len(head) == 40
    after = status(repo)
    assert after["changes"] == []
    assert after["log"][0]["subject"] == "Tope a 9 segundos"


@pytest.mark.parametrize("message", ["", "   ", "x" * 2001])
def test_un_mensaje_vacio_o_enorme_no_se_confirma(repo: Path, message: str) -> None:
    (repo / "login.ts").write_text("cambio\n", encoding="utf-8")
    with pytest.raises(GitWorkflowError):
        commit(repo, message)


def test_sin_cambios_no_hay_commit(repo: Path) -> None:
    with pytest.raises(GitWorkflowError, match="No hay cambios"):
        commit(repo, "nada")


def test_un_mensaje_con_comillas_y_punto_y_coma_es_texto_no_shell(repo: Path, tmp_path: Path) -> None:
    (repo / "login.ts").write_text("cambio\n", encoding="utf-8")
    commit(repo, 'arreglo"; touch ' + str(tmp_path / "pwned") + " #")
    assert not (tmp_path / "pwned").exists()
    assert status(repo)["log"][0]["subject"].startswith('arreglo"; touch')


def test_sin_remoto_sincronizar_lo_dice(repo: Path) -> None:
    with pytest.raises(GitWorkflowError, match="remoto"):
        sync(repo)


def test_sincronizar_sube_la_rama_y_despues_trae_lo_nuevo(repo: Path, tmp_path: Path) -> None:
    bare = _remote(tmp_path, repo)

    first = sync(repo)
    assert first["upstream"] == {"name": "origin/daimon/login", "ahead": 0, "behind": 0}
    assert _git(bare, "rev-parse", "daimon/login").strip() == _git(repo, "rev-parse", "HEAD").strip()

    # Alguien sube algo a la misma rama (desde la PC): sincronizar lo trae sin merge.
    other = tmp_path / "otra"
    subprocess.run(["git", "clone", "-q", "-b", "daimon/login", str(bare), str(other)], check=True, capture_output=True)
    _git(other, "config", "user.email", "otra@daimon.local")
    _git(other, "config", "user.name", "Otra")
    (other / "README.md").write_text("hola\n", encoding="utf-8")
    _git(other, "add", ".")
    _git(other, "commit", "-m", "desde la PC")
    _git(other, "push", "-q", "origin", "daimon/login")

    second = sync(repo)
    assert second["log"][0]["subject"] == "desde la PC"
    assert second["upstream"]["behind"] == 0


def test_una_carpeta_que_no_es_repo_propio_no_toca_el_repo_que_la_contiene(repo: Path) -> None:
    """Si la copia no fuera su propio repo, git subiría y operaría sobre el de la instalación."""
    adentro = repo / "sub"
    adentro.mkdir()
    (adentro / "x.ts").write_text("x\n", encoding="utf-8")
    with pytest.raises(GitWorkflowError, match="no es un repositorio propio"):
        status(adentro)
    with pytest.raises(GitWorkflowError, match="no es un repositorio propio"):
        commit(adentro, "no")
    assert [c["subject"] for c in status(repo)["log"]] == ["base"]


def test_las_rutas_de_git_usan_la_copia_de_la_sesion(tmp_path: Path) -> None:
    from fastapi import FastAPI
    from fastapi.testclient import TestClient
    from test_coding_workflow import _complete_run, _repo, _request, _service

    from daimon_host.agent_kernel import AgentKernelStore
    from daimon_host.phone.session_routes import build_session_tools_router

    _repo(tmp_path)
    store = AgentKernelStore(tmp_path / "kernel.db")
    service = _service(tmp_path, store)
    started = service.start(_request())
    _complete_run(store, started["run"]["id"])
    session_id = started["session"]["id"]
    app = FastAPI()
    app.include_router(build_session_tools_router(service))
    client = TestClient(app)
    base = f"/v1/agent-kernel/sessions/{session_id}"
    copia = service.session_copy(session_id)
    (copia / "app.py").write_text("answer = 42\n", encoding="utf-8")

    estado = client.get(f"{base}/git").json()
    assert estado["branch"] == started["workflow"]["branch"]
    assert estado["changes"] == [{"path": "app.py", "status": "M"}]
    hecho = client.post(f"{base}/git/commit", json={"message": "La respuesta es 42"})
    assert hecho.status_code == 200 and hecho.json()["status"]["changes"] == []
    # El commit quedó en la rama de la copia, no en la del repo de origen.
    origen = subprocess.run(
        ["git", "-C", str(tmp_path / "repos" / "demo"), "log", "-1", "--format=%s", "main"],
        capture_output=True,
        text=True,
    ).stdout
    assert origen.strip() == "initial"
    assert client.post(f"{base}/git/commit", json={"message": ""}).status_code == 422
    assert client.post(f"{base}/git/sync").status_code == 409


def test_si_no_se_puede_subir_dice_el_motivo_de_git_y_no_la_ultima_linea(repo: Path, tmp_path: Path) -> None:
    _git(repo, "remote", "add", "origin", str(tmp_path / "no-existe.git"))
    with pytest.raises(GitWorkflowError) as caught:
        sync(repo)
    message = str(caught.value)
    assert message.startswith("No se pudo subir:")
    assert "does not appear to be a git repository" in message
    assert "repository exists" not in message


def test_si_la_rama_se_separo_del_remoto_no_mezcla_y_lo_dice(repo: Path, tmp_path: Path) -> None:
    bare = _remote(tmp_path, repo)
    sync(repo)
    other = tmp_path / "otra"
    subprocess.run(["git", "clone", "-q", "-b", "daimon/login", str(bare), str(other)], check=True, capture_output=True)
    _git(other, "config", "user.email", "otra@daimon.local")
    _git(other, "config", "user.name", "Otra")
    (other / "a.txt").write_text("de la PC\n", encoding="utf-8")
    _git(other, "add", ".")
    _git(other, "commit", "-m", "desde la PC")
    _git(other, "push", "-q", "origin", "daimon/login")
    (repo / "b.txt").write_text("del teléfono\n", encoding="utf-8")
    commit(repo, "desde el teléfono")
    antes = _git(repo, "rev-parse", "HEAD")

    with pytest.raises(GitWorkflowError, match="se separó"):
        sync(repo)
    assert _git(repo, "rev-parse", "HEAD") == antes
