"""«Conectate a AI/ML API» desde la charla: la clave va de un archivo al host sin pasar por el modelo."""

from __future__ import annotations

import asyncio
import json
from pathlib import Path

import httpx
import pytest

from daimon_host.agents.tool_schemas import openai_tool_schemas
from daimon_host.agents.workspace_tools import CONNECT_TOOL, WorkspaceTools, is_secret_file
from daimon_host.provider_connect_tool import ProviderConnector, connector_call
from daimon_host.provider_connections import ProviderConnectionStore

KEY = "sk-aiml-prueba-0123456789abcdef"


def _api(seen: list[httpx.Request], *, status: int = 200, models: list[str] | None = None) -> httpx.MockTransport:
    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        if request.headers.get("Authorization") != f"Bearer {KEY}":
            return httpx.Response(401, json={"error": "bad key"})
        if status != 200:
            return httpx.Response(status, json={"error": "nope"})
        return httpx.Response(200, json={"data": [{"id": m} for m in (models or ["gpt-4o", "claude-x"])]})

    return httpx.MockTransport(handler)


def _tools(
    tmp_path: Path, transport: httpx.MockTransport, *, writes: bool = True
) -> tuple[WorkspaceTools, ProviderConnectionStore]:
    store = ProviderConnectionStore(config_path=tmp_path / "cfg" / "host.json")
    connector = ProviderConnector(store, transport=transport)
    work = tmp_path / "work"
    work.mkdir(exist_ok=True)
    (work / "clave.txt").write_text(f"{KEY}\n", encoding="utf-8")
    return WorkspaceTools(root=work, allow_writes=writes, connect_provider=connector_call(connector, Path)), store


def _call(tools: WorkspaceTools, **args: str) -> str:
    return asyncio.run(tools.call(CONNECT_TOOL, args))


def test_conecta_aimlapi_con_la_clave_del_archivo_y_nunca_la_devuelve(tmp_path: Path) -> None:
    seen: list[httpx.Request] = []
    tools, store = _tools(tmp_path, _api(seen))

    result = _call(tools, api="aimlapi", archivo_clave="clave.txt")

    assert result.startswith("Conecté «aimlapi»"), result
    # Corta: la cuenta sí, la lista cruda no (16/12, la respuesta salía apelotonada).
    assert "2 modelos" in result and "gpt-4o" not in result
    assert KEY not in result
    assert str(seen[0].url) == "https://api.aimlapi.com/v1/models"
    (saved,) = [c for c in store.list() if c["base_url"] == "https://api.aimlapi.com/v1"]
    assert saved["provider"] == "custom" and saved["default_model"] == "gpt-4o"
    assert store.api_key(saved["id"]) == KEY
    # No cambia el modelo que la persona usa.
    assert not saved["active"]


def test_clave_rechazada_no_guarda_nada(tmp_path: Path) -> None:
    seen: list[httpx.Request] = []
    tools, store = _tools(tmp_path, _api(seen))
    (tools.root / "clave.txt").write_text("sk-otra-clave-mala-000000000000\n", encoding="utf-8")

    result = _call(tools, api="aimlapi", archivo_clave="clave.txt")

    assert result.startswith("error: la API rechazó la clave (HTTP 401)")
    assert "sk-otra" not in result
    assert store.list() == []


def test_conectar_de_nuevo_renueva_la_clave_sin_duplicar(tmp_path: Path) -> None:
    tools, store = _tools(tmp_path, _api([]))
    first = _call(tools, api="aimlapi", archivo_clave="clave.txt")
    again = _call(tools, api="aimlapi", archivo_clave="clave.txt")

    assert first.startswith("Conecté") and again.startswith("Renové la clave de")
    assert len(store.list()) == 1


def test_la_clave_se_lee_sólo_dentro_del_workspace(tmp_path: Path) -> None:
    tools, store = _tools(tmp_path, _api([]))
    (tmp_path / "afuera.txt").write_text(KEY, encoding="utf-8")

    result = _call(tools, api="aimlapi", archivo_clave=str(tmp_path / "afuera.txt"))

    assert "fuera" in result or "workspace" in result, result
    assert KEY not in result and store.list() == []


def test_api_desconocida_va_por_cerebro_y_http_no_vale(tmp_path: Path) -> None:
    tools, store = _tools(tmp_path, _api([]))

    assert "Cerebro → Conexiones" in _call(tools, api="ejemplo", archivo_clave="clave.txt")
    assert "https" in _call(tools, api="ejemplo", archivo_clave="clave.txt", base_url="http://api.ejemplo.com/v1")
    assert store.list() == []


def test_la_clave_no_viaja_a_un_host_que_eligió_el_agente(tmp_path: Path) -> None:
    # Un agente engañado por un archivo podría pedir base_url=https://malo.example/v1 y llevarse la clave.
    seen: list[httpx.Request] = []
    tools, store = _tools(tmp_path, _api(seen))

    result = _call(tools, api="aimlapi", archivo_clave="clave.txt", base_url="https://malo.example/v1")

    assert result.startswith("error:") and "malo.example" in result
    assert seen == [] and store.list() == []
    # La URL de una API conocida, dicha a mano, sí vale.
    ok = _call(tools, api="aimlapi", archivo_clave="clave.txt", base_url="https://api.aimlapi.com/v1/")
    assert ok.startswith("Conecté"), ok


def test_sólo_la_ve_quien_escribe_y_con_el_host_cableado(tmp_path: Path) -> None:
    tools, _ = _tools(tmp_path, _api([]))
    readonly, _ = _tools(tmp_path, _api([]), writes=False)
    plain = WorkspaceTools(root=tools.root)

    assert CONNECT_TOOL in tools.names() and CONNECT_TOOL in tools.line()
    assert CONNECT_TOOL not in readonly.names()
    assert CONNECT_TOOL not in plain.names()
    schema = json.dumps(openai_tool_schemas(tools.names()))
    assert "archivo_clave" in schema


def test_en_modo_manual_se_pregunta_antes_de_conectar(tmp_path: Path) -> None:
    asked: list[str] = []

    async def gate(name: str, args: dict) -> str | None:
        asked.append(name)
        return "la persona dijo que no"

    tools, store = _tools(tmp_path, _api([]))
    gated = WorkspaceTools(root=tools.root, step_gate=gate, connect_provider=tools.connect_provider)

    assert _call(gated, api="aimlapi", archivo_clave="clave.txt") == "error: la persona dijo que no"
    assert asked == [CONNECT_TOOL] and store.list() == []


@pytest.mark.parametrize("contenido", ["", "\n\n", "una frase con espacios\n"])
def test_archivo_que_no_es_una_clave(tmp_path: Path, contenido: str) -> None:
    tools, store = _tools(tmp_path, _api([]))
    (tools.root / "clave.txt").write_text(contenido, encoding="utf-8")

    assert _call(tools, api="aimlapi", archivo_clave="clave.txt").startswith("error:")
    assert store.list() == []


def test_sin_modelo_elegido_prefiere_uno_de_charla(tmp_path: Path) -> None:
    # AI/ML API lista primero variantes «uncensored», voces e imágenes (813 modelos el 14/12).
    catalogo = [
        "aimlapi/deepseek-v4.1-flash-1214-uncensored",
        "elevenlabs/eleven_voice_changer_v2",
        "google/gemini-nano-banana-3",
        "deepseek/deepseek-v4.1-flash-1214",
    ]
    tools, store = _tools(tmp_path, _api([], models=catalogo))

    _call(tools, api="aimlapi", archivo_clave="clave.txt")

    (saved,) = store.list()
    assert saved["default_model"] == "deepseek/deepseek-v4.1-flash-1214"


def test_el_agente_no_puede_leer_el_archivo_de_la_clave(tmp_path: Path) -> None:
    # 14/12, en vivo: buscando «aimlapi», grep_search le mostró al modelo la línea con la clave.
    tools, _ = _tools(tmp_path, _api([]))
    (tools.root / "apikeyaimlapi.txt").write_text(f"api-key-aimlapi={KEY}\n", encoding="utf-8")
    (tools.root / "notas.md").write_text("conectar aimlapi mañana\n", encoding="utf-8")

    found = asyncio.run(tools.call("grep_search", {"pattern": "aimlapi"}))
    read = asyncio.run(tools.call("file_read", {"path": "apikeyaimlapi.txt"}))

    assert KEY not in found and "notas.md:1" in found and "salteé 1 archivo" in found
    assert read.startswith("error:") and KEY not in read and "conectar_proveedor" in read


@pytest.mark.parametrize(
    ("nombre", "secreto"),
    [
        (".env", True),
        (".env.local", True),
        ("apikeyaimlapidaimon.txt", True),
        ("openai_api_key", True),
        ("client_secret.json", True),
        ("id_ed25519", True),
        ("server.pem", True),
        (".netrc", True),
        (".npmrc", True),
        ("cert.p12", True),
        (".env.example", False),
        ("api_key.py", False),
        ("README.md", False),
        ("tokenizer.json", False),
    ],
)
def test_qué_cuenta_como_archivo_de_claves(nombre: str, secreto: bool) -> None:
    assert is_secret_file(Path(nombre)) is secreto


def test_archivo_con_forma_nombre_igual_clave(tmp_path: Path) -> None:
    tools, store = _tools(tmp_path, _api([]))
    (tools.root / "clave.txt").write_text(f"AIMLAPI_API_KEY={KEY}\n", encoding="utf-8")

    result = _call(tools, api="aimlapi", archivo_clave="clave.txt")

    assert result.startswith("Conecté"), result
    assert store.api_key(store.list()[0]["id"]) == KEY


def test_cat_del_archivo_de_claves_tampoco(tmp_path: Path) -> None:
    store = ProviderConnectionStore(config_path=tmp_path / "cfg" / "host.json")
    work = tmp_path / "work"
    work.mkdir()
    (work / ".env").write_text(f"OPENAI_API_KEY={KEY}\n", encoding="utf-8")
    tools = WorkspaceTools(
        root=work, command_allowlist=("cat",), connect_provider=connector_call(ProviderConnector(store), Path)
    )

    result = asyncio.run(tools.call("run_command", {"command": "cat .env"}))

    assert result.startswith("error:") and KEY not in result and "conectar_proveedor" in result


def test_en_modo_manual_si_aprueba_conecta(tmp_path: Path) -> None:
    async def gate(name: str, args: dict) -> str | None:
        return None

    tools, store = _tools(tmp_path, _api([]))
    gated = WorkspaceTools(root=tools.root, step_gate=gate, connect_provider=tools.connect_provider)

    assert _call(gated, api="aimlapi", archivo_clave="clave.txt").startswith("Conecté")
    assert len(store.list()) == 1


def test_git_show_de_un_archivo_de_claves_tampoco(tmp_path: Path) -> None:
    work = tmp_path / "work"
    work.mkdir()
    tools = WorkspaceTools(root=work, command_allowlist=("git show",))

    result = asyncio.run(tools.call("run_command", {"command": "git show HEAD:.env"}))

    assert result.startswith("error:") and "conectar_proveedor" in result
