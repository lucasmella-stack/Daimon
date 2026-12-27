"""La Carpeta de una sesión de Código desde el teléfono."""

from __future__ import annotations

import hashlib
import os
from pathlib import Path

import pytest

from daimon_host.phone.session_files import (
    SessionFileConflict,
    SessionFileError,
    list_dir,
    read_file,
    write_file,
)


@pytest.fixture
def copy(tmp_path: Path) -> Path:
    root = tmp_path / "copia"
    (root / "src").mkdir(parents=True)
    (root / "src" / "login.ts").write_text("export const tope = 8000;\n", encoding="utf-8")
    (root / "README.md").write_text("# Login\n", encoding="utf-8")
    (root / ".git").mkdir()
    (root / "node_modules").mkdir()
    return root


def test_lista_un_nivel_carpetas_primero_y_sin_lo_que_no_se_mira(copy: Path) -> None:
    entries = list_dir(copy, "")
    assert [(e["name"], e["type"]) for e in entries] == [("src", "dir"), ("README.md", "file")]
    assert list_dir(copy, "src") == [{"name": "login.ts", "path": "src/login.ts", "type": "file", "size": 26}]


def test_lee_texto_con_su_hash(copy: Path) -> None:
    got = read_file(copy, "src/login.ts")
    assert got["content"] == "export const tope = 8000;\n"
    assert got["sha256"] == hashlib.sha256(got["content"].encode()).hexdigest()


@pytest.mark.parametrize("bad", ["../afuera.txt", "src/../../afuera.txt", "/etc/passwd", "src\\..\\..\\x", "~/x"])
def test_ninguna_ruta_sale_de_la_copia(copy: Path, bad: str) -> None:
    (copy.parent / "afuera.txt").write_text("secreto", encoding="utf-8")
    with pytest.raises(SessionFileError):
        read_file(copy, bad)
    with pytest.raises(SessionFileError):
        write_file(copy, bad, "x", expected_sha256=None)


def test_un_enlace_que_apunta_afuera_no_se_sigue(copy: Path) -> None:
    (copy.parent / "afuera").mkdir()
    (copy.parent / "afuera" / "secreto.txt").write_text("no", encoding="utf-8")
    os.symlink(copy.parent / "afuera", copy / "enlace")
    # Se lista como enlace y no se recorre.
    assert {"name": "enlace", "path": "enlace", "type": "link", "size": 0} in list_dir(copy, "")
    with pytest.raises(SessionFileError):
        list_dir(copy, "enlace")
    with pytest.raises(SessionFileError):
        read_file(copy, "enlace/secreto.txt")
    with pytest.raises(SessionFileError):
        write_file(copy, "enlace/nuevo.txt", "x", expected_sha256=None)
    assert not (copy.parent / "afuera" / "nuevo.txt").exists()


def test_guardar_no_pisa_lo_que_cambio_mientras_se_editaba(copy: Path) -> None:
    leido = read_file(copy, "src/login.ts")
    (copy / "src" / "login.ts").write_text("lo cambió el agente\n", encoding="utf-8")
    with pytest.raises(SessionFileConflict):
        write_file(copy, "src/login.ts", "mi versión\n", expected_sha256=leido["sha256"])
    assert (copy / "src" / "login.ts").read_text(encoding="utf-8") == "lo cambió el agente\n"

    actual = read_file(copy, "src/login.ts")
    saved = write_file(copy, "src/login.ts", "mi versión\n", expected_sha256=actual["sha256"])
    assert (copy / "src" / "login.ts").read_text(encoding="utf-8") == "mi versión\n"
    assert saved["sha256"] == hashlib.sha256("mi versión\n".encode()).hexdigest()


def test_archivo_nuevo_en_una_carpeta_que_existe(copy: Path) -> None:
    write_file(copy, "src/nuevo.ts", "export {};\n", expected_sha256=None)
    assert (copy / "src" / "nuevo.ts").read_text(encoding="utf-8") == "export {};\n"
    with pytest.raises(SessionFileError):
        write_file(copy, "no/existe/x.ts", "x", expected_sha256=None)
    # Uno que ya existe no se pisa a ciegas, sin el hash de lo que se leyó.
    with pytest.raises(SessionFileConflict):
        write_file(copy, "src/nuevo.ts", "otra cosa\n", expected_sha256=None)
    assert (copy / "src" / "nuevo.ts").read_text(encoding="utf-8") == "export {};\n"


def test_no_lee_binarios_ni_archivos_grandes(copy: Path) -> None:
    (copy / "foto.png").write_bytes(b"\x89PNG\r\n\x1a\n\xff\xfe")
    with pytest.raises(SessionFileError, match="texto"):
        read_file(copy, "foto.png")
    (copy / "grande.txt").write_text("a" * (1024 * 1024 + 1), encoding="utf-8")
    with pytest.raises(SessionFileError, match="1 MB"):
        read_file(copy, "grande.txt")
    with pytest.raises(SessionFileError):
        read_file(copy, "src")


def test_las_rutas_usan_la_copia_de_la_sesion_y_dicen_cada_falla(tmp_path: Path) -> None:
    import shutil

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

    names = [entry["name"] for entry in client.get(f"{base}/files").json()["entries"]]
    assert "app.py" in names and ".git" not in names
    leido = client.get(f"{base}/file", params={"path": "app.py"}).json()
    ok = client.put(
        f"{base}/file", json={"path": "app.py", "content": "answer = 42\n", "expected_sha256": leido["sha256"]}
    )
    assert ok.status_code == 200
    # Lo escrito quedó en la copia de la sesión, no en el repo de origen.
    copia = service.session_copy(session_id)
    assert (copia / "app.py").read_text(encoding="utf-8") == "answer = 42\n"
    assert (tmp_path / "repos" / "demo" / "app.py").read_text(encoding="utf-8") == "answer = 41\n"

    pisar = client.put(f"{base}/file", json={"path": "app.py", "content": "x", "expected_sha256": leido["sha256"]})
    assert pisar.status_code == 409
    assert client.get(f"{base}/file", params={"path": "../kernel.db"}).status_code == 400
    assert client.get("/v1/agent-kernel/sessions/ses_nada/files").status_code == 404

    shutil.rmtree(copia)
    gone = client.get(f"{base}/files")
    assert gone.status_code == 409 and "ya no está" in gone.json()["detail"]
