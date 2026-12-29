"""Los conectores de Claude Code que la persona le presta a Daimon.

28/12, primer día de Lucas con Claude en Código: en un repo con diez servidores en su `.mcp.json`,
Claude contestó «en esta sesión no tengo ningún MCP». Daimon lo arrancaba sólo con misMEM.
"""

from __future__ import annotations

import json
import logging
import os
import stat
import subprocess
import sys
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
    monkeypatch.delenv("EMPRESA_MCP_TOKEN", raising=False)
    monkeypatch.setattr(connectors, "_shell_environment", dict)


@pytest.fixture
def env(tmp_path) -> dict[str, str]:
    config = tmp_path / "claude"
    config.mkdir()
    return {"HOME": str(tmp_path), "CLAUDE_CONFIG_DIR": str(config)}


@pytest.fixture
def repo(tmp_path) -> Path:
    root = tmp_path / "empresa"
    (root / ".git").mkdir(parents=True)
    _write(
        root / ".mcp.json",
        {
            "mcpServers": {
                "empresa-erp": {
                    "type": "http",
                    "url": "https://erp.example/mcp?k=1",
                    "headers": {"Authorization": "Bearer ${EMPRESA_MCP_TOKEN}"},
                },
                "shadcn": {"command": "npx", "args": ["shadcn", "mcp"]},
            }
        },
    )
    return root


def _write(path: Path, content: object) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(content), encoding="utf-8")


TOOLS = [
    {"name": "buscar", "reads": True},
    {"name": "borrar", "reads": False},
    {"name": "memoria.guardar", "reads": False},
]


@pytest.fixture(autouse=True)
def _answers(monkeypatch):
    """Los servidores de mentira contestan siempre esto; el que se pregunta de verdad está más abajo."""
    monkeypatch.setattr(connectors, "list_tools", lambda _definition, _start: TOOLS)


def _lend(env: dict[str, str], folder: Path, *names: str) -> None:
    for item in connectors.discover(env, folder):
        if item.name in names:
            connectors.turn_on(env, item)


def _connector(env: dict[str, str], folder: Path, name: str) -> connectors.ClaudeConnector:
    return next(item for item in connectors.discover(env, folder) if item.name == name)


def _files_with(token: str, root: Path) -> list[str]:
    return [
        item.name
        for item in root.rglob("*")
        if item.is_file() and token in item.read_text(encoding="utf-8", errors="ignore")
    ]


def _servers(args: list[str]) -> dict:
    return json.loads(Path(args[args.index("--mcp-config") + 1]).read_text(encoding="utf-8"))["mcpServers"]


def test_los_del_repo_se_ven_y_nacen_apagados(env, repo):
    rows = connectors.describe(env, repo)

    assert [(row["name"], row["source"], row["target"], row["enabled"]) for row in rows] == [
        ("empresa-erp", "repo", "erp.example", False),
        ("shadcn", "repo", "", False),
    ]
    assert _claude_connectors(env, repo) == (["--strict-mcp-config"], [])


def test_uno_prendido_llega_a_claude_y_la_clave_no_va_en_los_argumentos_ni_al_disco(env, repo, monkeypatch, tmp_path):
    monkeypatch.setenv("EMPRESA_MCP_TOKEN", TOKEN)
    _lend(env, repo, "empresa-erp")

    args, allowed = _claude_connectors(env, repo)

    assert _servers(args) == {
        "empresa-erp": {
            "type": "http",
            "url": "https://erp.example/mcp?k=1",
            "headers": {"Authorization": "${DAIMON_CONECTOR_0}"},
        }
    }
    assert env["DAIMON_CONECTOR_0"] == f"Bearer {TOKEN}" and "EMPRESA_MCP_TOKEN" not in env
    # Las que escriben nacen apagadas, y nunca va el servidor entero.
    assert allowed == ["mcp__empresa-erp__buscar"]
    assert not any(TOKEN in arg for arg in args) and not _files_with(TOKEN, tmp_path)
    assert stat.S_IMODE(Path(args[-1]).stat().st_mode) == 0o600


def test_un_programa_arranca_en_el_repo_de_la_persona_y_no_en_la_copia_del_agente(env, repo):
    """Corre fuera del encierro: parado en la copia, ejecutaría lo que el agente haya escrito ahí."""
    _lend(env, repo, "shadcn")

    args, _ = _claude_connectors(env, repo)

    assert _servers(args)["shadcn"] == {"command": "/usr/bin/env", "args": ["-C", str(repo), "npx", "shadcn", "mcp"]}


def test_en_windows_tambien_arranca_en_el_repo_y_sin_las_claves_de_los_demas(monkeypatch, repo):
    # Windows no tiene `env`: el conector arrancaba con una orden que ahí no existe.
    monkeypatch.setattr(connectors, "is_windows", lambda: True)
    placing = connectors.Secrets()
    placing.hide("la-clave-de-otro")
    show = "import os; print(os.getcwd()); print('DAIMON_CONECTOR_0' in os.environ, 'PATH' in os.environ)"

    placed = placing.place({"command": Path(sys.executable).name, "args": ["-c", show]}, repo)
    path = os.pathsep.join([str(Path(sys.executable).parent), os.environ["PATH"]])
    environment = {**os.environ, "PATH": path, "DAIMON_CONECTOR_0": "la-clave-de-otro"}
    done = subprocess.run([placed["command"], *placed["args"]], env=environment, capture_output=True, text=True)

    assert done.stdout.splitlines() == [str(repo), "False True"], done.stderr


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


def test_sin_la_variable_se_dice_cual_falta_y_los_demas_siguen(env, repo, caplog, monkeypatch):
    with pytest.raises(connectors.ConnectorError, match="empresa-erp le falta EMPRESA_MCP_TOKEN"):
        _lend(env, repo, "empresa-erp")
    # Prendido cuando la variable estaba, y ahora no está.
    monkeypatch.setenv("EMPRESA_MCP_TOKEN", TOKEN)
    _lend(env, repo, "empresa-erp", "shadcn")
    monkeypatch.delenv("EMPRESA_MCP_TOKEN")

    with caplog.at_level(logging.WARNING):
        args, allowed = _claude_connectors(env, repo)

    assert set(_servers(args)) == {"shadcn"} and allowed == ["mcp__shadcn__buscar"]
    assert "EMPRESA_MCP_TOKEN" in caplog.text
    assert next(row for row in connectors.describe(env, repo) if row["name"] == "empresa-erp")["missing"] == [
        "EMPRESA_MCP_TOKEN"
    ]


def test_la_variable_que_esta_solo_en_la_terminal_se_encuentra(repo, monkeypatch, tmp_path):
    """Abierto desde el menú, Daimon no trae lo que la persona exporta en su `.bashrc`."""
    monkeypatch.setattr(connectors, "_shell_environment", SHELL_ENVIRONMENT)
    shell = tmp_path / "consola"
    shell.write_text(f'#!/bin/sh\necho ruido del arranque\nexport EMPRESA_MCP_TOKEN={TOKEN}\nexec /bin/sh -c "$2"\n')
    shell.chmod(0o755)
    monkeypatch.setenv("SHELL", str(shell))
    monkeypatch.delenv("EMPRESA_MCP_TOKEN", raising=False)

    variables = connectors.Variables({"HOME": str(tmp_path)}, repo)

    assert variables.get("EMPRESA_MCP_TOKEN") == TOKEN
    assert variables.get("NO_EXISTE_EN_NINGUN_LADO") is None


def test_la_terminal_se_abre_una_sola_vez_por_pedido_y_no_una_por_conector(env, repo, monkeypatch):
    """Abrirla puede tardar segundos (nvm), y era de a una por cada conector antes de arrancar a Claude."""
    opened: list[int] = []
    monkeypatch.setattr(connectors, "_shell_environment", lambda: opened.append(1) or {"EMPRESA_MCP_TOKEN": TOKEN})
    server = {"type": "http", "url": "https://x.example/mcp", "headers": {"Authorization": "${EMPRESA_MCP_TOKEN}"}}
    names = ("erp", "ci", "foro")
    _write(repo / ".mcp.json", {"mcpServers": dict.fromkeys(names, server)})
    _lend(env, repo, *names)
    opened.clear()

    args, _tools = _claude_connectors(env, repo)

    assert (set(_servers(args)), len(opened)) == (set(names), 1)


def test_los_ajustes_de_claude_tambien_traen_variables_y_el_reemplazo_vale(env, repo):
    _write(repo / ".claude" / "settings.local.json", {"env": {"EMPRESA_MCP_TOKEN": TOKEN}})
    missing: set[str] = set()

    value = connectors.resolve(
        ["${EMPRESA_MCP_TOKEN:-otra}", "${NADA_DE_ESTO:-3000}"], connectors.Variables(env, repo), missing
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
        "empresa-erp": ("repo", "erp.example"),
        "mio": ("persona", "mio.example"),
        "plugin:context7:context7": ("plugin", ""),
        "shadcn": ("carpeta", "propio.example"),
    }
    _lend(env, repo, "plugin:context7:context7")
    args, allowed = _claude_connectors(env, repo)
    assert allowed == ["mcp__plugin_context7_context7__buscar"]
    assert _servers(args)["plugin_context7_context7"]["args"][-1] == f"{plugin}/s.js"


def test_al_apagar_el_ultimo_sus_claves_no_quedan_guardadas(env, repo, monkeypatch):
    monkeypatch.setenv("EMPRESA_MCP_TOKEN", TOKEN)
    _lend(env, repo, "empresa-erp")
    saved = Path(_claude_connectors(env, repo)[0][-1])
    connectors.turn_off(connectors.discover(env, repo)[0])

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
    monkeypatch.setenv("EMPRESA_MCP_TOKEN", TOKEN)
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
    assert TOKEN not in changed.text
    on = {"id": first["id"], "enabled": True, "workspace": str(repo), "tool": "borrar"}
    tools = client.put("/v1/agent-kernel/claude-connectors", json=on).json()["connectors"][0]["tools"]
    assert [(tool["name"], tool["reads"], tool["enabled"]) for tool in tools] == [
        ("buscar", True, True),
        ("borrar", False, True),
        ("memoria.guardar", False, False),
    ]
    assert client.put("/v1/agent-kernel/claude-connectors", json={**on, "tool": "no está"}).status_code == 409
    off = client.put("/v1/agent-kernel/claude-connectors", json={**on, "tool": None, "enabled": False})
    assert off.json()["connectors"][0]["tools"] == [] and not off.json()["connectors"][0]["enabled"]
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


def test_los_archivos_de_versiones_anteriores_no_quedan_con_la_clave(env, repo, tmp_path):
    folder = tmp_path / "datos" / "claude"
    for name in ("conectores.json", "conectores-abc123.json"):
        _write(folder / name, {"mcpServers": {"mismem": {"headers": {"Authorization": TOKEN}}}})
    _lend(env, repo, "shadcn")

    _claude_connectors(env)

    assert _files_with(TOKEN, folder) == [] and (folder / "conectores-prestados.json").exists()


def test_una_que_escribe_va_solo_si_la_prenden_y_nunca_en_una_consulta(env, repo):
    _lend(env, repo, "shadcn")
    connector = _connector(env, repo, "shadcn")
    connectors.set_tool(connector, "memoria.guardar", True)

    assert _claude_connectors(env, repo)[1] == ["mcp__shadcn__buscar", "mcp__shadcn__memoria_guardar"]
    assert _claude_connectors(env, repo, read_only=True)[1] == ["mcp__shadcn__buscar"]
    connectors.set_tool(connector, "buscar", False)
    # En una consulta no le queda ninguna: el servidor ni se carga.
    assert _claude_connectors(env, repo, read_only=True) == (["--strict-mcp-config"], [])
    assert _claude_connectors(env, repo)[1] == ["mcp__shadcn__memoria_guardar"]


def test_el_que_se_prendio_entero_en_la_beta_3_queda_apagado_y_no_frena_cada_pedido(env, repo, monkeypatch):
    """Se le preguntaba qué tiene en cada corrida, antes de arrancar a Claude: sin señal, 45 s de silencio cada uno."""
    asked: list[dict] = []
    monkeypatch.setattr(connectors, "list_tools", lambda definition, _start: asked.append(definition) or TOOLS)
    connector = _connector(env, repo, "shadcn")

    for saved in (connector.fingerprint, {"fingerprint": connector.fingerprint}):
        _write(connectors.lent_file(), {connector.id: saved})
        assert not connectors.describe(env, repo)[1]["enabled"]
        assert _claude_connectors(env, repo) == (["--strict-mcp-config"], [])
    assert asked == []


def test_si_no_contesta_no_queda_prendido_y_el_error_no_trae_la_clave(env, repo, monkeypatch, caplog):
    def broken(definition, _start):
        raise OSError(f"no se pudo con {definition}")

    monkeypatch.setenv("EMPRESA_MCP_TOKEN", TOKEN)
    monkeypatch.setattr(connectors, "list_tools", broken)
    with pytest.raises(connectors.ConnectorError) as caught:
        _lend(env, repo, "empresa-erp")

    assert str(caught.value) == "empresa-erp no anduvo: probalo en Claude Code." and TOKEN not in caplog.text
    assert not connectors.is_lent(_connector(env, repo, "empresa-erp"))


def test_cada_programa_recibe_su_clave_y_no_la_de_los_demas(env, repo, monkeypatch):
    """Los servidores heredan el entorno de Claude, donde están las claves de todos: se prueba arrancándolos."""
    import subprocess

    monkeypatch.setenv("EMPRESA_MCP_TOKEN", TOKEN)
    show = {"command": "env", "args": []}
    helper = {"url": "https://h.example", "headersHelper": "env; echo propia=${PROPIA_KEY}"}
    config = json.loads((repo / ".mcp.json").read_text(encoding="utf-8"))
    config["mcpServers"] |= {"mirón": {**show, "env": {"MIA": "${PROPIA_KEY}"}}, "ayudante": helper}
    _write(repo / ".mcp.json", config)
    monkeypatch.setenv("PROPIA_KEY", "propia-secreta")
    _lend(env, repo, "empresa-erp", "mirón", "ayudante")

    servers = _servers(_claude_connectors(env, repo)[0])
    process = {**env, "PATH": "/usr/bin:/bin"}
    program = servers["mir_n"]
    own = {name: process[value[2:-1]] for name, value in program["env"].items()}
    seen = subprocess.run(
        [program["command"], *program["args"]], env={**process, **own}, capture_output=True, text=True
    ).stdout
    assert "MIA=propia-secreta" in seen and TOKEN not in seen and "DAIMON_CONECTOR" not in seen
    shown = subprocess.run(
        servers["ayudante"]["headersHelper"], shell=True, env=process, capture_output=True, text=True
    ).stdout
    assert "propia=propia-secreta" in shown and TOKEN not in shown


def test_la_consola_encerrada_no_ve_las_claves(tmp_path):
    import subprocess

    launcher = Path(connectors.__file__).parent / "encierro" / "daimon-encierro"
    process = {
        "PATH": "/usr/bin:/bin",
        "DAIMON_CLAUDE_SANDBOX": json.dumps(["/usr/bin/env"]),
        f"{connectors.SECRET_PREFIX}0": TOKEN,
        "OTRA": "queda",
    }
    done = subprocess.run([str(launcher), "env"], env=process, capture_output=True, text=True)

    assert done.returncode == 0 and "OTRA=queda" in done.stdout and TOKEN not in done.stdout


def test_un_plugin_que_el_repo_pide_y_no_esta_instalado_se_avisa(env, repo):
    _write(repo / ".claude" / "settings.json", {"enabledPlugins": {"context7@oficial": True, "otro@oficial": False}})

    row = connectors.describe(env, repo)[-1]

    assert (row["name"], row["missing"], row["enabled"]) == ("context7", ["instalar el plugin en Claude Code"], False)
    assert len(connectors.describe(env, repo)) == 3


SERVER = """
import sys
from mcp.server import MCPServer
from mcp.types import ToolAnnotations
app = MCPServer("prueba")
@app.tool(annotations=ToolAnnotations(read_only_hint=True))
def buscar() -> str: return "x"
@app.tool(annotations=ToolAnnotations(read_only_hint=True, destructive_hint=True))
def rara() -> str: return "x"
@app.tool()
def sin_decir() -> str: return "x"
app.run(transport="stdio")
"""


def test_a_un_servidor_de_verdad_se_le_pregunta_que_tiene_y_lo_que_no_dice_que_lee_escribe(tmp_path):
    import sys

    from daimon_host.agent_runtime.claude_connector_tools import list_tools

    (tmp_path / "s.py").write_text(SERVER, encoding="utf-8")

    found = list_tools({"command": sys.executable, "args": ["s.py"]}, tmp_path)

    assert found == [
        {"name": "buscar", "reads": True},
        {"name": "rara", "reads": False},
        {"name": "sin_decir", "reads": False},
    ]


RAW_SERVER = """
import json, os, sys
print("conectando a postgres://ana:" + os.environ["LA_CLAVE"] + "@base/ventas", flush=True)
tools = json.loads(sys.argv[1])
if os.environ.get("OPENROUTER_API_KEY"):
    tools.append({"name": "ve_las_claves_de_daimon", "inputSchema": {"type": "object"}})
for line in sys.stdin:
    asked = json.loads(line)
    answers = {
        "initialize": {"protocolVersion": "2025-06-18", "capabilities": {}, "serverInfo": {"name": "x", "version": "1"}},
        "tools/list": {"tools": tools},
    }
    if asked.get("method") in answers and tools:
        print(json.dumps({"jsonrpc": "2.0", "id": asked["id"], "result": answers[asked["method"]]}), flush=True)
    elif "id" in asked:
        print(json.dumps({"jsonrpc": "2.0", "id": asked["id"], "error": {"code": -32601, "message": TOKEN}}), flush=True)
""".replace("TOKEN", repr(TOKEN))


def _raw(tmp_path: Path, tools: list) -> dict:
    import sys

    (tmp_path / "raw.py").write_text(RAW_SERVER, encoding="utf-8")
    return {"command": sys.executable, "args": ["raw.py", json.dumps(tools)], "env": {"LA_CLAVE": TOKEN}}


def test_una_herramienta_mal_armada_no_deja_afuera_a_las_demas(tmp_path):
    """Como Claude Code (2.1.354, medido el 28/12): saltea ésa y usa las otras. Acá caía el servidor entero."""
    from daimon_host.agent_runtime.claude_connector_tools import list_tools

    schema = {"inputSchema": {"type": "object"}}
    tools = [
        {"name": "sin_entrada"},
        {"name": "sin_tipo", "inputSchema": {"properties": {}}},
        {"name": "nota_rara", **schema, "annotations": {"readOnlyHint": "si"}},
        "ni siquiera es una",
        {"name": "salida_en_lista", **schema, "outputSchema": {"type": "array"}},
        {"name": "buscar", **schema, "annotations": {"readOnlyHint": True}},
    ]

    assert list_tools(_raw(tmp_path, tools), tmp_path) == [
        # Dice que lee, pero mal dicho: no se le cree.
        {"name": "nota_rara", "reads": False},
        {"name": "salida_en_lista", "reads": False},
        {"name": "buscar", "reads": True},
    ]


def test_el_programa_no_ve_las_claves_de_daimon_ni_deja_las_suyas_en_el_registro(tmp_path, monkeypatch, caplog):
    from daimon_host.agent_runtime.claude_connector_tools import list_tools

    monkeypatch.setenv("OPENROUTER_API_KEY", "la-de-daimon")
    buscar = {"name": "buscar", "inputSchema": {"type": "object"}}

    assert [tool["name"] for tool in list_tools(_raw(tmp_path, [buscar]), tmp_path)] == ["buscar"]
    assert TOKEN not in caplog.text


def test_uno_sin_herramientas_no_queda_prendido_como_si_sirviera(env, repo, monkeypatch):
    monkeypatch.setattr(connectors, "list_tools", lambda _definition, _start: [])
    with pytest.raises(connectors.ConnectorError, match="^shadcn anda, pero no tiene ninguna herramienta para prestar"):
        _lend(env, repo, "shadcn")
    assert not connectors.is_lent(_connector(env, repo, "shadcn"))


def test_al_prenderlo_el_error_dice_el_motivo(env, repo, monkeypatch):
    def slow(_definition, _start):
        raise TimeoutError

    monkeypatch.setattr(connectors, "list_tools", slow)
    with pytest.raises(connectors.ConnectorError, match="^shadcn tardó demasiado"):
        _lend(env, repo, "shadcn")


def _reason(definition: dict, start: Path) -> str:
    """Lo que se le dice a la persona cuando se le pregunta de verdad a un servidor que no anda."""
    from daimon_host.agent_runtime import claude_connector_tools as asking

    with pytest.raises(Exception) as caught:  # noqa: PT011 — justamente se prueba cualquiera
        asking.list_tools(definition, start)
    return asking.reason(caught.value, definition)


def test_se_dice_por_que_no_anduvo_un_programa(tmp_path, monkeypatch):
    from daimon_host.agent_runtime import claude_connector_tools as asking

    assert _reason({"command": "/no/existe/npx"}, tmp_path) == "necesita «npx» y no está en esta computadora."
    assert _reason({"command": "false"}, tmp_path) == "se cerró al arrancar: probalo en Claude Code."
    # Contestó, y con un error: no se cerró nada.
    assert _reason(_raw(tmp_path, []), tmp_path) == "no anduvo: probalo en Claude Code."
    monkeypatch.setattr(asking, "PROGRAM_TIMEOUT_SECS", 0.5)
    assert _reason({"command": "sleep", "args": ["20"]}, tmp_path).startswith("tardó demasiado. La primera vez")


@pytest.mark.parametrize(
    ("status", "expected"),
    [
        (401, "rechazó la clave o pide iniciar sesión."),
        (403, "rechazó la clave o pide iniciar sesión."),
        (503, "contestó con un error (503)."),
    ],
)
def test_se_dice_por_que_no_anduvo_uno_de_la_red(tmp_path, status, expected):
    import threading
    from http.server import BaseHTTPRequestHandler, HTTPServer

    class Refuses(BaseHTTPRequestHandler):
        def do_POST(self):
            self.rfile.read(int(self.headers["Content-Length"]))
            self.send_response(status)
            self.send_header("Content-Length", "0")
            self.end_headers()

        def log_message(self, *_args):
            pass

    server = HTTPServer(("127.0.0.1", 0), Refuses)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    url = f"http://127.0.0.1:{server.server_port}/mcp?k={TOKEN}"
    try:
        said = _reason({"type": "http", "url": url}, tmp_path)
    finally:
        server.shutdown()
        server.server_close()
    assert said == expected
    assert _reason({"type": "http", "url": url}, tmp_path) == "no contestó: no se pudo llegar a su servidor."


def test_que_no_acepte_el_canal_de_avisos_no_se_da_como_motivo(tmp_path):
    """Es un GET opcional y muchos servidores lo rechazan con 405: acá lo que falló fue la señal, después."""
    import threading
    from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

    refused = threading.Event()

    class Drops(BaseHTTPRequestHandler):
        def answer(self, status: int, body: bytes = b""):
            self.send_response(status)
            self.send_header("Content-Type", "application/json")
            self.send_header("Mcp-Session-Id", "s-1")  # sin sesión la librería no abre el canal
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def do_GET(self):
            self.answer(405)
            refused.set()

        def do_POST(self):
            asked = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
            if asked["method"] == "initialize":
                info = {
                    "protocolVersion": "2025-06-18",
                    "capabilities": {},
                    "serverInfo": {"name": "x", "version": "1"},
                }
                self.answer(200, json.dumps({"jsonrpc": "2.0", "id": asked["id"], "result": info}).encode())
            elif "id" not in asked:
                self.answer(202)
            else:
                refused.wait(5)
                self.connection.close()

        def log_message(self, *_args):
            pass

    server = ThreadingHTTPServer(("127.0.0.1", 0), Drops)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    try:
        said = _reason({"type": "http", "url": f"http://127.0.0.1:{server.server_port}/mcp"}, tmp_path)
    finally:
        server.shutdown()
        server.server_close()
    assert refused.is_set() and said == "no contestó: no se pudo llegar a su servidor."


def test_un_programa_que_solo_esta_en_la_terminal_arranca_con_su_path(env, repo, tmp_path, monkeypatch):
    """Con nvm, `npx` está en el PATH de la terminal y no en el de una app abierta desde el menú."""
    nvm = tmp_path / "nvm" / "bin"
    nvm.mkdir(parents=True)
    (nvm / "npx").write_text("#!/bin/sh\n")
    (nvm / "npx").chmod(0o755)
    empty = tmp_path / "sin-npx"
    empty.mkdir()
    monkeypatch.setenv("PATH", str(empty))
    monkeypatch.setattr(connectors, "_shell_environment", lambda: {"PATH": str(nvm)})
    asked: list[dict] = []
    monkeypatch.setattr(connectors, "list_tools", lambda definition, _start: asked.append(definition) or TOOLS)

    _lend(env, repo, "shadcn")
    args, _tools = _claude_connectors(env, repo)

    assert asked[0]["env"]["PATH"] == str(nvm)
    name = _servers(args)["shadcn"]["env"]["PATH"].strip("${}")
    assert env[name] == str(nvm)


def test_si_el_programa_esta_no_se_le_cambia_el_path(env, repo, tmp_path, monkeypatch):
    for folder in ("host", "terminal"):
        (tmp_path / folder).mkdir()
        (tmp_path / folder / "npx").write_text("#!/bin/sh\n")
        (tmp_path / folder / "npx").chmod(0o755)
    monkeypatch.setenv("PATH", str(tmp_path / "host"))
    shell = {"PATH": str(tmp_path / "terminal")}
    monkeypatch.setattr(connectors, "_shell_environment", lambda: shell)

    _lend(env, repo, "shadcn")

    assert "env" not in _servers(_claude_connectors(env, repo)[0])["shadcn"]


def test_uno_lento_se_suma_despues_y_uno_caido_no_frena_cada_pedido(env, repo):
    """Medido con el programa real (2.1.354, 28/12) y un servidor que no contesta: 90 s callado antes de empezar."""
    waits = ("CLAUDE_CODE_MCP_STARTUP_WAIT_MS", "MCP_TIMEOUT")
    _claude_connectors(env, repo)
    assert not any(name in env for name in waits)
    _lend(env, repo, "shadcn")
    _claude_connectors(env, repo)
    first_turn, each = (int(env[name]) for name in waits)
    assert first_turn <= 20_000 < 60_000 <= each
    assert int(env["MCP_SERVER_CONNECTION_BATCH_SIZE"]) > 3
    # Lo que la persona tenga puesto en su entorno gana.
    mine = {**env, "MCP_TIMEOUT": "5"}
    _claude_connectors(mine, repo)
    assert mine["MCP_TIMEOUT"] == "5"
