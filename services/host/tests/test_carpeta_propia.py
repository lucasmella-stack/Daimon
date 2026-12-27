"""El Editor sobre una carpeta de afuera del repo de Daimon (experimento del 16/11).

Abrir `~/Documentos/daimon-experimento/tienda` en el Editor mostraba los archivos de Daimon: el
árbol sólo sabía listar dentro de la instalación. `/v1/workspace/*` lista, lee y guarda en una
carpeta propia, con las mismas raíces que el modo Work (`DAIMON_EXTERNAL_ROOTS`, por defecto la
carpeta personal) y sin dejar ver claves ni salir de la carpeta elegida.
"""

from __future__ import annotations

from pathlib import Path

import pytest


@pytest.fixture
def casa(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    home = tmp_path / "home"
    proyecto = home / "Documentos" / "tienda"
    (proyecto / "tests").mkdir(parents=True)
    (proyecto / "precios.py").write_text("IVA = 0.21\n", encoding="utf-8")
    (proyecto / "tests" / "test_precios.py").write_text("def test_x(): ...\n", encoding="utf-8")
    (proyecto / "node_modules" / "pkg").mkdir(parents=True)
    (proyecto / ".git").mkdir()
    (home / ".ssh").mkdir()
    (home / ".ssh" / "id_ed25519").write_text("CLAVE", encoding="utf-8")
    monkeypatch.setenv("HOME", str(home))
    monkeypatch.setenv("DAIMON_EXTERNAL_ROOTS", str(home))
    return proyecto


def test_lista_la_carpeta_sin_lo_pesado(client, casa: Path):
    response = client.get("/v1/workspace/files", params={"root": str(casa)})
    assert response.status_code == 200
    tree = response.json()
    names = [node["name"] for node in tree]
    assert names == ["tests", "precios.py"]  # carpetas primero; sin node_modules ni .git
    tests = tree[0]
    assert tests["isDir"] is True and tests["path"] == "tests"
    assert tests["children"][0] == {"name": "test_precios.py", "path": "tests/test_precios.py", "isDir": False}


def test_lee_y_guarda_dentro_de_la_carpeta(client, casa: Path):
    read = client.get("/v1/workspace/read", params={"root": str(casa), "path": "precios.py"})
    assert read.json() == {"content": "IVA = 0.21\n"}
    write = client.post("/v1/workspace/write", json={"root": str(casa), "path": "precios.py", "content": "IVA = 0.1\n"})
    assert write.status_code == 200
    assert (casa / "precios.py").read_text(encoding="utf-8") == "IVA = 0.1\n"


def test_no_sale_de_la_carpeta(client, casa: Path):
    for path in ("../../.ssh/id_ed25519", "/etc/passwd", "tests/../../.."):
        response = client.get("/v1/workspace/read", params={"root": str(casa), "path": path})
        assert response.status_code in (400, 403), path
    escape = casa / "atajo"
    escape.symlink_to(casa.parent.parent / ".ssh")
    response = client.get("/v1/workspace/read", params={"root": str(casa), "path": "atajo/id_ed25519"})
    assert response.status_code in (400, 403)


def test_no_abre_raices_fuera_de_las_permitidas_ni_las_claves(client, casa: Path, tmp_path: Path):
    afuera = tmp_path / "afuera"
    afuera.mkdir()
    assert client.get("/v1/workspace/files", params={"root": str(afuera)}).status_code == 403
    assert client.get("/v1/workspace/files", params={"root": "relativa"}).status_code == 400
    ssh = casa.parent.parent / ".ssh"
    assert client.get("/v1/workspace/files", params={"root": str(ssh)}).status_code == 403
    home = casa.parent.parent
    listing = client.get("/v1/workspace/files", params={"root": str(home)}).json()
    assert ".ssh" not in [node["name"] for node in listing]
    assert client.get("/v1/workspace/read", params={"root": str(home), "path": ".ssh/id_ed25519"}).status_code == 403


def test_un_binario_o_un_archivo_enorme_no_se_abren_como_texto(client, casa: Path):
    (casa / "logo.png").write_bytes(b"\x89PNG\r\n\x1a\n\x00\xff\xfe")
    assert client.get("/v1/workspace/read", params={"root": str(casa), "path": "logo.png"}).status_code == 415
    (casa / "grande.txt").write_text("x" * 2_000_001, encoding="utf-8")
    assert client.get("/v1/workspace/read", params={"root": str(casa), "path": "grande.txt"}).status_code == 413


# «los archivos png y eso no se abren».
def test_una_imagen_de_la_carpeta_llega_con_sus_bytes_y_su_tipo(client, casa: Path):
    pixel = b"\x89PNG\r\n\x1a\n" + b"\x00" * 16
    (casa / "logo.PNG").write_bytes(pixel)
    response = client.get("/v1/workspace/image", params={"root": str(casa), "path": "logo.PNG"})
    assert response.status_code == 200
    assert response.content == pixel
    assert response.headers["content-type"] == "image/png"
    assert response.headers["x-content-type-options"] == "nosniff"


def test_sin_carpeta_la_imagen_sale_del_repo_de_daimon(client, tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    from daimon_host.routes import workspace_routes

    (tmp_path / "icono.webp").write_bytes(b"RIFF")
    monkeypatch.setattr(workspace_routes, "DAIMON_ROOT", tmp_path)
    response = client.get("/v1/workspace/image", params={"path": "icono.webp"})
    assert response.status_code == 200 and response.content == b"RIFF"


def test_por_la_puerta_de_imagenes_no_sale_otra_cosa(client, casa: Path):
    assert client.get("/v1/workspace/image", params={"root": str(casa), "path": "precios.py"}).status_code == 415
    assert client.get("/v1/workspace/image", params={"root": str(casa), "path": "no-esta.png"}).status_code == 404
    assert client.get("/v1/workspace/image", params={"root": str(casa), "path": "../../.ssh/id.png"}).status_code == 400
    (casa.parent.parent / ".ssh" / "foto.png").write_bytes(b"x")
    oculta = client.get("/v1/workspace/image", params={"root": str(casa.parent.parent), "path": ".ssh/foto.png"})
    assert oculta.status_code == 403


def test_una_imagen_enorme_no_se_manda(client, casa: Path, monkeypatch: pytest.MonkeyPatch):
    from daimon_host.routes import workspace_routes

    monkeypatch.setattr(workspace_routes, "MAX_IMAGE_BYTES", 4)
    (casa / "grande.png").write_bytes(b"12345")
    assert client.get("/v1/workspace/image", params={"root": str(casa), "path": "grande.png"}).status_code == 413
