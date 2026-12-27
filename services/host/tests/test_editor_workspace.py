"""El shell necesita saber cuál es la raíz de la instalación.

Sin este dato, el panel de repositorios trata la ruta absoluta del checkout
como si fuera otro repositorio y dibuja dos grupos para el mismo proyecto.
"""

from __future__ import annotations

from daimon_host import paths


def test_workspace_endpoint_returns_the_install_root(client):
    response = client.get("/v1/editor/workspace")

    assert response.status_code == 200
    body = response.json()
    assert body["install_root"] == str(paths.DAIMON_ROOT)
    assert body["name"] == paths.DAIMON_ROOT.name


def test_workspace_endpoint_returns_an_absolute_path(client):
    body = client.get("/v1/editor/workspace").json()

    assert body["install_root"].startswith("/") or ":" in body["install_root"]
