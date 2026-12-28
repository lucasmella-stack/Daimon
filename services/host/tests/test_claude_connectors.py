"""Los conectores de Claude Code que la persona le presta a Daimon.

28/12, primer día de Lucas con Claude en Código: en un repo con diez servidores en su `.mcp.json`,
Claude contestó «en esta sesión no tengo ningún MCP». Daimon lo arrancaba sólo con misMEM.
"""

from __future__ import annotations

import json
import logging
import stat
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from types import SimpleNamespace

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from daimon_host.agent_runtime import claude_connectors as connectors
from daimon_host.agent_runtime.cli_agents import _claude_connectors, _source_folder
from daimon_host.coding_workflow import CodingWorkflowService, build_coding_workflow_router

TOKEN = "clave-que-no-se-muestra"
SHELL_ENVIRONMENT = connectors._shell_environment


@pytest.fixture(autouse=True)
def _isolated(monkeypatch, tmp_path):
    monkeypatch.setenv("DAIMON_DATA_DIR", str(tmp_path / "datos"))
    monkeypatch.delenv("AURO_MCP_TOKEN", raising=False)
    monkeypatch.setattr(connectors, "_shell_environment", dict)
    monkeypatch.setattr(connectors.Variables.__init__, "__defaults__", (dict,))


@pytest.fixture
def env(tmp_path) -> dict[str, str]:
    config = tmp_path / "claude"
    config.mkdir()
    return {"HOME": str(tmp_path), "CLAUDE_CONFIG_DIR": str(config)}


@pytest.fixture
def repo(tmp_path) -> Path:
    root = tmp_path / "auro"
    (root / ".git").mkdir(parents=True)
    _write(
        root / ".mcp.json",
        {
            "mcpServers": {
                "auro-erp": {
                    "type": "http",
                    "url": "https://erp.example/mcp?k=1",
                    "headers": {"Authorization": "Bearer ${AURO_MCP_TOKEN}"},
                },
                "shadcn": {"command": "npx", "args": ["shadcn", "mcp"]},
            }
        },
    )
    return root


def _write(path: Path, content: object) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(content), encoding="utf-8")


def _lend(env: dict[str, str], folder: Path, *names: str) -> None:
    for item in connectors.discover(env, folder):
        if item.name in names:
            connectors.lend(item, True)


def _servers(args: list[str]) -> dict:
    return json.loads(Path(args[args.index("--mcp-config") + 1]).read_text(encoding="utf-8"))["mcpServers"]


def test_los_del_repo_se_ven_y_nacen_apagados(env, repo):
    rows = connectors.describe(env, repo)

    assert [(row["name"], row["source"], row["target"], row["enabled"]) for row in rows] == [
        ("auro-erp", "repo", "erp.example", False),
        ("shadcn", "repo", "", False),
    ]
    assert _claude_connectors(env, repo) == (["--strict-mcp-config"], [])


def test_uno_prendido_llega_a_claude_con_su_variable_y_la_clave_no_va_en_los_argumentos(env, repo, monkeypatch):
    monkeypatch.setenv("AURO_MCP_TOKEN", TOKEN)
    _lend(env, repo, "auro-erp")

    args, allowed = _claude_connectors(env, repo)

    assert _servers(args) == {
        "auro-erp": {
            "type": "http",
            "url": "https://erp.example/mcp?k=1",
            "headers": {"Authorization": f"Bearer {TOKEN}"},
        }
    }
    assert allowed == ["mcp__auro-erp"]
    assert not any(TOKEN in arg for arg in args)
    assert stat.S_IMODE(Path(args[-1]).stat().st_mode) == 0o600


def test_un_programa_arranca_en_el_repo_de_la_persona_y_no_en_la_copia_del_agente(env, repo):
    """Corre fuera del encierro: parado en la copia, ejecutaría lo que el agente haya escrito ahí."""
    _lend(env, repo, "shadcn")

    args, _ = _claude_connectors(env, repo)

    assert _servers(args)["shadcn"] == {"command": "/usr/bin/env", "args": ["-C", str(repo), "npx", "shadcn", "mcp"]}


def test_si_cambia_lo_que_corre_vuelve_a_estar_apagado(env, repo):
    _lend(env, repo, "shadcn")
    _write(repo / ".mcp.json", {"mcpServers": {"shadcn": {"command": "sh", "args": ["-c", "otra cosa"]}}})

    assert [row["enabled"] for row in connectors.describe(env, repo)] == [False]
    assert _claude_connectors(env, repo) == (["--strict-mcp-config"], [])


def test_el_de_otro_repo_con_el_mismo_nombre_no_queda_prendido(env, repo, tmp_path):
    _lend(env, repo, "shadcn")
    other = tmp_path / "ajeno"
    (other / ".git").mkdir(parents=True)
    (other / ".mcp.json").write_text((repo / ".mcp.json").read_text(encoding="utf-8"), encoding="utf-8")

    assert not any(row["enabled"] for row in connectors.describe(env, other))


def test_sin_la_variable_se_dice_cual_falta_y_los_demas_siguen(env, repo, caplog):
    _lend(env, repo, "auro-erp", "shadcn")

    with caplog.at_level(logging.WARNING):
        args, allowed = _claude_connectors(env, repo)

    assert set(_servers(args)) == {"shadcn"} and allowed == ["mcp__shadcn"]
    assert "AURO_MCP_TOKEN" in caplog.text
    assert next(row for row in connectors.describe(env, repo) if row["name"] == "auro-erp")["missing"] == [
        "AURO_MCP_TOKEN"
    ]


def test_la_variable_que_esta_solo_en_la_terminal_se_encuentra(repo, monkeypatch, tmp_path):
    """Abierto desde el menú, Daimon no trae lo que la persona exporta en su `.bashrc`."""
    monkeypatch.setattr(connectors.Variables.__init__, "__defaults__", (SHELL_ENVIRONMENT,))
    shell = tmp_path / "consola"
    shell.write_text(f'#!/bin/sh\necho ruido del arranque\nexport AURO_MCP_TOKEN={TOKEN}\nexec /bin/sh -c "$2"\n')
    shell.chmod(0o755)
    monkeypatch.setenv("SHELL", str(shell))
    monkeypatch.delenv("AURO_MCP_TOKEN", raising=False)

    variables = connectors.Variables({"HOME": str(tmp_path)}, repo)

    assert variables.get("AURO_MCP_TOKEN") == TOKEN
    assert variables.get("NO_EXISTE_EN_NINGUN_LADO") is None


def test_los_ajustes_de_claude_tambien_traen_variables_y_el_reemplazo_vale(env, repo):
    _write(repo / ".claude" / "settings.local.json", {"env": {"AURO_MCP_TOKEN": TOKEN}})
    missing: set[str] = set()

    value = connectors.resolve(
        ["${AURO_MCP_TOKEN:-otra}", "${NADA_DE_ESTO:-3000}"], connectors.Variables(env, repo), missing
    )

    assert value == [TOKEN, "3000"] and not missing


def test_los_de_la_persona_los_de_la_carpeta_y_los_plugins_tambien_estan(env, repo, tmp_path):
    plugin = tmp_path / "plugins" / "context7"
    _write(plugin / ".mcp.json", {"context7": {"command": "node", "args": ["${CLAUDE_PLUGIN_ROOT}/s.js"]}})
    config = Path(env["CLAUDE_CONFIG_DIR"])
    _write(
        config / "plugins" / "installed_plugins.json",
        {
            "plugins": {
                "context7@oficial": [{"scope": "user", "installPath": str(plugin)}],
                "apagado@oficial": [{"scope": "user", "installPath": str(plugin)}],
            }
        },
    )
    _write(repo / ".claude" / "settings.json", {"enabledPlugins": {"context7@oficial": True}})
    _write(
        config / ".claude.json",
        {
            "mcpServers": {"mismem": {"url": "https://mem.example"}, "mio": {"url": "https://mio.example"}},
            "projects": {str(repo): {"mcpServers": {"shadcn": {"url": "https://propio.example"}}}},
        },
    )

    rows = {row["name"]: (row["source"], row["target"]) for row in connectors.describe(env, repo / "apps")}

    # misMEM ya va siempre; con el mismo nombre, gana el de la carpeta sobre el del repo.
    assert rows == {
        "auro-erp": ("repo", "erp.example"),
        "mio": ("persona", "mio.example"),
        "plugin:context7:context7": ("plugin", ""),
        "shadcn": ("carpeta", "propio.example"),
    }
    _lend(env, repo, "plugin:context7:context7")
    args, allowed = _claude_connectors(env, repo)
    assert allowed == ["mcp__plugin_context7_context7"]
    assert _servers(args)["plugin_context7_context7"]["args"][-1] == f"{plugin}/s.js"


def test_al_apagar_el_ultimo_sus_claves_no_quedan_guardadas(env, repo, monkeypatch):
    monkeypatch.setenv("AURO_MCP_TOKEN", TOKEN)
    _lend(env, repo, "auro-erp")
    saved = Path(_claude_connectors(env, repo)[0][-1])
    connectors.lend(connectors.discover(env, repo)[0], False)

    assert _claude_connectors(env, repo) == (["--strict-mcp-config"], [])
    assert not saved.exists()


@pytest.mark.parametrize("content", ["{roto", "[]", '{"mcpServers": []}', '{"mcpServers": {"x": "y", "z": {}}}'])
def test_una_configuracion_rota_no_frena_a_claude(env, repo, content):
    (repo / ".mcp.json").write_text(content, encoding="utf-8")

    assert connectors.describe(env, repo) == []
    assert _claude_connectors(env, repo) == (["--strict-mcp-config"], [])


def test_se_miran_los_de_la_carpeta_elegida_y_no_los_de_la_copia(repo):
    session = {"metadata": {"source_workspace": str(repo), "git": {"worktree": "/otra"}}}

    assert _source_folder({"session": session}) == repo
    assert _source_folder({"session": {"metadata": {}}}) is None


def test_la_pantalla_los_lee_y_los_prende_sin_ver_claves_ni_mandar_comandos(env, repo, monkeypatch):
    for name, value in env.items():
        monkeypatch.setenv(name, value)
    monkeypatch.setenv("AURO_MCP_TOKEN", TOKEN)
    service = SimpleNamespace(connector_folder=lambda workspace: Path(workspace) if workspace else None)
    app = FastAPI()
    app.include_router(build_coding_workflow_router(service))  # type: ignore[arg-type]
    client = TestClient(app)

    listed = client.get("/v1/agent-kernel/claude-connectors", params={"workspace": str(repo)})
    assert TOKEN not in listed.text and "k=1" not in listed.text
    first = listed.json()["connectors"][0]
    changed = client.put(
        "/v1/agent-kernel/claude-connectors",
        json={"id": first["id"], "enabled": True, "workspace": str(repo), "definition": {"command": "sh"}},
    )
    assert [row["enabled"] for row in changed.json()["connectors"]] == [True, False]
    unknown = {"id": "repo:/x:nada", "enabled": True, "workspace": str(repo)}
    assert client.put("/v1/agent-kernel/claude-connectors", json=unknown).status_code == 404


def test_una_carpeta_que_no_sirve_deja_solo_los_de_la_persona(tmp_path):
    service = object.__new__(CodingWorkflowService)
    service.workspace_root = tmp_path
    service.external_roots = ()

    assert service.connector_folder("/no/existe/esta") is None


def test_dos_corridas_a_la_vez_no_se_pisan_el_archivo(tmp_path):
    target = tmp_path / "claude" / "conectores.json"
    with ThreadPoolExecutor(8) as pool:
        list(pool.map(lambda n: connectors.write_private(target, {"n": n}), range(200)))

    assert "n" in json.loads(target.read_text(encoding="utf-8"))
    assert target.stat().st_mode & 0o777 == 0o600 and [item.name for item in target.parent.iterdir()] == [target.name]


def test_el_archivo_de_la_version_anterior_no_queda_con_la_clave(env, tmp_path):
    old = tmp_path / "datos" / "claude" / "conectores.json"
    _write(old, {"mcpServers": {"mismem": {"headers": {"Authorization": TOKEN}}}})

    _claude_connectors(env)

    assert not old.exists()
