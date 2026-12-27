"""La bóveda de un proyecto: la Terminal recibe la clave; la app y el agente, sólo el nombre."""

from __future__ import annotations

import os
import subprocess
import sys
from pathlib import Path

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from daimon_host import project_vault
from daimon_host.agent_runtime.prompts import _execution_prompt
from daimon_host.project_vault import ProjectVault, ProjectVaultError, project_folder
from daimon_host.routes.project_vault_routes import build_project_vault_router

VALUE = "valor-secreto-9f3a=con espacios"


@pytest.fixture
def home(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    """Una carpeta de configuración propia: la de verdad no se toca."""
    monkeypatch.setenv("APPDATA", str(tmp_path / "config"))
    (tmp_path / "tienda").mkdir()
    (tmp_path / "Tienda").mkdir()
    return tmp_path


@pytest.fixture
def client(home: Path) -> TestClient:
    app = FastAPI()
    app.include_router(build_project_vault_router(ProjectVault()))
    return TestClient(app, base_url="http://127.0.0.1")


def test_the_value_goes_in_encrypted_and_never_comes_back(home: Path, client: TestClient) -> None:
    shop = {"workspace": str(home / "tienda")}
    saved = client.put("/v1/project-vault", params=shop, json={"name": " STRIPE_KEY ", "value": VALUE + "\n"})
    listed = client.get("/v1/project-vault", params=shop)
    assert (saved.json(), listed.json()) == ({"name": "STRIPE_KEY"}, {"names": ["STRIPE_KEY"]})
    for path in (home / "config" / "daimon").iterdir():
        assert VALUE.encode() not in path.read_bytes(), path.name
        if os.name == "posix":
            assert path.stat().st_mode & 0o077 == 0, path.name
    assert ProjectVault().values(home / "tienda") == {"STRIPE_KEY": VALUE}


def test_each_project_has_its_own_even_if_only_the_case_differs(home: Path, client: TestClient) -> None:
    client.put("/v1/project-vault", params={"workspace": str(home / "tienda")}, json={"name": "A", "value": VALUE})
    assert client.get("/v1/project-vault", params={"workspace": str(home / "Tienda")}).json() == {"names": []}


def test_saving_again_replaces_and_deleting_the_last_one_leaves_nothing(home: Path, client: TestClient) -> None:
    shop = {"workspace": str(home / "tienda")}
    for value in ("vieja", "nueva"):
        client.put("/v1/project-vault", params=shop, json={"name": "A", "value": value})
    assert ProjectVault().values(home / "tienda") == {"A": "nueva"}
    assert client.delete("/v1/project-vault/A", params=shop).status_code == 200
    assert client.delete("/v1/project-vault/A", params=shop).status_code == 404
    assert client.get("/v1/project-vault", params=shop).json() == {"names": []}


@pytest.mark.parametrize(
    "name",
    ["", "con espacio", "1A", "A=B", "A;rm", "PATH", "ld_preload", "NODE_OPTIONS", "GIT_ASKPASS", "SHELLOPTS", None, 3],
)
def test_a_name_that_would_break_or_take_over_the_terminal_is_refused(home: Path, name: object) -> None:
    with pytest.raises(ProjectVaultError):
        ProjectVault().put(home / "tienda", name, VALUE)


@pytest.mark.parametrize("value", ["", "  \n", "a\0b", "x" * 16_001, None])
def test_a_value_that_is_not_a_value_is_refused(home: Path, value: object) -> None:
    with pytest.raises(ProjectVaultError):
        ProjectVault().put(home / "tienda", "A", value)


def test_only_the_window_of_daimon_can_ask(home: Path, client: TestClient) -> None:
    shop = {"workspace": str(home / "tienda")}
    foreign = {"Origin": "https://malo.example"}
    assert client.get("/v1/project-vault", params=shop, headers=foreign).status_code == 403
    assert (
        client.put("/v1/project-vault", params=shop, headers=foreign, json={"name": "A", "value": "b"}).status_code
        == 403
    )
    assert client.get("/v1/project-vault", params=shop, headers={"Host": "malo.example"}).status_code == 403
    assert client.put("/v1/project-vault", params=shop, content='{"name":"A","value":"b"}').status_code == 415


def test_a_folder_that_is_not_a_project_says_so(client: TestClient) -> None:
    for workspace in ("/no/existe", "../..", "local:123"):
        assert client.get("/v1/project-vault", params={"workspace": workspace}).status_code == 400


def test_a_vault_without_its_key_is_closed_and_not_overwritten(home: Path, client: TestClient) -> None:
    shop = {"workspace": str(home / "tienda")}
    client.put("/v1/project-vault", params=shop, json={"name": "A", "value": VALUE})
    key = home / "config" / "daimon" / "project-vault.key"
    kept = key.read_bytes()
    key.unlink()
    assert client.get("/v1/project-vault", params=shop).status_code == 409
    assert client.put("/v1/project-vault", params=shop, json={"name": "B", "value": VALUE}).status_code == 409
    key.write_bytes(kept)
    assert client.get("/v1/project-vault", params=shop).json() == {"names": ["A"]}


def _terminal(folder: Path) -> subprocess.CompletedProcess[bytes]:
    return subprocess.run([sys.executable, "-m", project_vault.__name__, str(folder)], capture_output=True, check=False)


def test_the_terminal_gets_the_values_as_they_are(home: Path) -> None:
    vault = ProjectVault()
    certificate = "-----BEGIN-----\nñandú\n-----END-----"
    vault.put(home / "tienda", "A", VALUE)
    vault.put(home / "tienda", "CERT", certificate)
    done = _terminal(home / "tienda")
    assert done.returncode == 0
    assert dict(item.split("=", 1) for item in done.stdout.decode().split("\0") if item) == {
        "A": VALUE,
        "CERT": certificate,
    }
    assert _terminal(home).stdout == b""


def _prompt(workspace: str) -> str:
    # La corrida trabaja en una copia; la bóveda es la del proyecto de la sesión.
    return _execution_prompt(
        {
            "task": {"title": "t", "instructions": "i"},
            "run": {"workspace": ".daimon-runtime/worktrees/copia", "policy": {}},
            "session": {"workspace": workspace},
        }
    )


def test_the_agent_knows_the_names_and_how_to_ask_but_not_the_values(home: Path) -> None:
    ProjectVault().put(home / "tienda", "STRIPE_KEY", VALUE)
    prompt = _prompt(str(home / "tienda"))
    assert "STRIPE_KEY" in prompt and "[[clave:" in prompt
    assert VALUE not in prompt
    assert "STRIPE_KEY" not in _prompt(str(home / "Tienda"))


def test_a_closed_vault_does_not_stop_the_agent(home: Path) -> None:
    ProjectVault().put(home / "tienda", "A", VALUE)
    (home / "config" / "daimon" / "project-vault.key").unlink()
    assert "Tu tarea: t" in _prompt(str(home / "tienda"))


def test_daimon_itself_is_the_empty_workspace() -> None:
    assert project_folder("") == project_vault.DAIMON_ROOT.resolve()


def test_a_vault_that_cannot_be_read_leaves_the_agent_without_names_but_says_so(
    home: Path, monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    from daimon_host.agent_runtime.prompts import _vault_block
    from daimon_host.mail.vault import VaultLocked

    def closed(*_: object) -> list[str]:
        raise VaultLocked("falta la llave")

    monkeypatch.setattr(ProjectVault, "names", closed)
    assert _vault_block({"run": {"workspace": str(home)}}) == ""
    assert "falta la llave" in caplog.text
