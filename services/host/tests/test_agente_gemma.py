"""Lo que el banco de tareas (7/11) mostró que le hacía perder pasos a Gemma con el agente nativo.

1. La plantilla de Gemma 4 en llama.cpp pone el texto de un mensaje con llamadas DESPUÉS de la
   respuesta de la herramienta y cierra el turno: Gemma ve «voy a listar el directorio» como lo
   último que dijo y vuelve a pedir lo mismo (12 de 12 en el pedido real; 0 de 12 con el texto
   en un mensaje aparte, antes de la llamada).
2. `file_write` con una ruta que termina en `/` escribía un archivo vacío y decía «ok».
3. Un cierre con el código en el chat (sin haber escrito nada) o cortado por el tope de tokens
   se aceptaba como cierre.
4. Un proyecto de Node sin lockfile no tenía entorno de pruebas: vitest no estaba.
"""

from __future__ import annotations

import asyncio
import json
from pathlib import Path

import httpx
import pytest

from daimon_host.agents.endpoints import AgentEndpoint, resolve_agent_endpoint
from daimon_host.agents.openai_agent import run_tool_agent
from daimon_host.agents.verify_env import prepare_test_environment
from daimon_host.agents.workspace_tools import WorkspaceToolError, WorkspaceTools


def _respuesta(content: str | None, tool_calls: list[dict] | None = None, finish: str | None = None) -> dict:
    message: dict = {"role": "assistant", "content": content}
    if tool_calls:
        message["tool_calls"] = tool_calls
    return {
        "choices": [{"message": message, "finish_reason": finish or ("tool_calls" if tool_calls else "stop")}],
        "usage": {"prompt_tokens": 10, "completion_tokens": 5},
        "model": "m1",
    }


def _llamada(name: str, args: dict, call_id: str = "c1") -> dict:
    return {"id": call_id, "type": "function", "function": {"name": name, "arguments": json.dumps(args)}}


def _guion(*respuestas: dict) -> tuple[httpx.MockTransport, list[dict]]:
    enviados: list[dict] = []
    cola = list(respuestas)

    def handler(request: httpx.Request) -> httpx.Response:
        enviados.append(json.loads(request.content))
        return httpx.Response(200, json=cola.pop(0) if cola else _respuesta("Listo: no cambié nada."))

    return httpx.MockTransport(handler), enviados


def _correr(endpoint: AgentEndpoint, tools: WorkspaceTools, transport: httpx.MockTransport, **kw):
    return asyncio.run(
        run_tool_agent(endpoint=endpoint, tools=tools, system="s", prompt="p", transport=transport, **kw)
    )


@pytest.fixture
def ws(tmp_path: Path) -> Path:
    (tmp_path / "a.py").write_text("x = 1\n", encoding="utf-8")
    return tmp_path


# 1. El texto va antes de la llamada, en su propio mensaje, cuando el endpoint lo pide.


def test_con_split_el_texto_va_en_un_mensaje_aparte_antes_de_la_llamada(ws: Path):
    transport, enviados = _guion(
        _respuesta("Voy a leer a.py.", [_llamada("file_read", {"path": "a.py"})]),
        _respuesta("a.py define x."),
    )
    endpoint = AgentEndpoint(base_url="http://m.test/v1", model="gemma", split_tool_text=True)
    _correr(endpoint, WorkspaceTools(root=ws), transport)
    historia = enviados[1]["messages"]
    assert historia[2] == {"role": "assistant", "content": "Voy a leer a.py."}
    assert historia[3]["role"] == "assistant" and historia[3]["content"] == ""
    assert historia[3]["tool_calls"][0]["function"]["name"] == "file_read"
    assert historia[4]["role"] == "tool"


def test_sin_split_queda_como_siempre(ws: Path):
    transport, enviados = _guion(
        _respuesta("Voy a leer a.py.", [_llamada("file_read", {"path": "a.py"})]),
        _respuesta("a.py define x."),
    )
    _correr(AgentEndpoint(base_url="http://m.test/v1", model="nube"), WorkspaceTools(root=ws), transport)
    historia = enviados[1]["messages"]
    assert historia[2]["content"] == "Voy a leer a.py." and historia[2]["tool_calls"]
    assert historia[3]["role"] == "tool"


def test_llamada_sin_texto_no_agrega_un_mensaje_vacio(ws: Path):
    transport, enviados = _guion(_respuesta("", [_llamada("file_read", {"path": "a.py"})]), _respuesta("ok"))
    endpoint = AgentEndpoint(base_url="http://m.test/v1", model="gemma", split_tool_text=True)
    _correr(endpoint, WorkspaceTools(root=ws), transport)
    assert [m["role"] for m in enviados[1]["messages"]] == ["system", "user", "assistant", "tool"]


def test_el_modelo_local_separa_el_texto_y_la_nube_no(monkeypatch):
    local = resolve_agent_endpoint("local", environ={"DAIMON_LLM_BASE_URL": "http://127.0.0.1:8000"})
    assert local.split_tool_text is True


# 2. Una ruta de carpeta no es un archivo.


def test_file_write_rechaza_una_ruta_que_termina_en_barra(ws: Path):
    tools = WorkspaceTools(root=ws, allow_writes=True)
    resultado = asyncio.run(tools.call("file_write", {"path": "tests/", "content": ""}))
    assert resultado.startswith("error") and "carpeta" in resultado
    assert not (ws / "tests").exists()


def test_list_dir_de_una_carpeta_que_no_existe_dice_que_file_write_la_crea(ws: Path):
    tools = WorkspaceTools(root=ws, allow_writes=True)
    resultado = asyncio.run(tools.call("list_dir", {"path": "tests"}))
    assert resultado.startswith("error") and "no existe" in resultado and "file_write" in resultado


def test_list_dir_de_un_archivo_sigue_diciendo_que_no_es_carpeta(ws: Path):
    with pytest.raises(WorkspaceToolError, match="no es un directorio"):
        WorkspaceTools(root=ws)._list_dir("a.py")


# 3. Un cierre que no es un cierre.


def test_codigo_en_el_chat_sin_escribir_se_le_pide_que_lo_escriba(ws: Path):
    transport, enviados = _guion(
        _respuesta("", [_llamada("list_dir", {"path": "."})]),
        _respuesta("Acá está gastos.py:\n```python\ndef total():\n    return 0\n```"),
        _respuesta("", [_llamada("file_write", {"path": "gastos.py", "content": "def total():\n    return 0\n"})]),
        _respuesta("", [_llamada("run_command", {"command": "ls"})]),
        _respuesta("Escribí gastos.py y lo verifiqué con ls."),
    )
    tools = WorkspaceTools(root=ws, allow_writes=True)
    resultado = _correr(
        AgentEndpoint(base_url="http://m.test/v1", model="g"), tools, transport, check_before_closing=True
    )
    assert (ws / "gastos.py").exists()
    empujon = enviados[2]["messages"][-1]["content"]
    assert enviados[2]["messages"][-1]["role"] == "user" and "file_write" in empujon
    assert resultado.output.startswith("Escribí gastos.py")


def test_un_cierre_cortado_por_el_tope_no_se_acepta(ws: Path):
    transport, enviados = _guion(
        _respuesta("", [_llamada("list_dir", {"path": "."})]),
        _respuesta("Voy a escribir todo el código acá mismo: def a(): ...", finish="length"),
        _respuesta("No pude terminar: me faltó escribir el archivo."),
    )
    tools = WorkspaceTools(root=ws, allow_writes=True)
    resultado = _correr(
        AgentEndpoint(base_url="http://m.test/v1", model="g"), tools, transport, check_before_closing=True
    )
    assert "se cortó" in enviados[2]["messages"][-1]["content"]
    assert resultado.output.startswith("No pude terminar")


def test_quien_solo_lee_puede_cerrar_con_codigo_en_el_chat(ws: Path):
    transport, enviados = _guion(
        _respuesta("", [_llamada("file_read", {"path": "a.py"})]),
        _respuesta("El archivo es:\n```python\nx = 1\n```"),
    )
    resultado = _correr(AgentEndpoint(base_url="http://m.test/v1", model="g"), WorkspaceTools(root=ws), transport)
    assert len(enviados) == 2 and resultado.output.startswith("El archivo es")


# 4. Node sin lockfile.


def test_node_sin_lockfile_se_instala_con_npm_install(tmp_path: Path, monkeypatch):
    from daimon_host.agents import verify_env

    monkeypatch.setattr(verify_env, "_which", lambda name: f"/usr/bin/{name}")
    (tmp_path / "package.json").write_text('{"name": "x", "devDependencies": {"vitest": "3.2.4"}}', encoding="utf-8")
    corridas: list[list[str]] = []

    async def runner(argv, cwd, env, writable):
        corridas.append([Path(argv[0]).name, *argv[1:]])
        return 0, ""

    entorno = asyncio.run(prepare_test_environment(tmp_path, runtime_dir=tmp_path / "rt", run=runner))
    assert ["npm", "install", "--no-audit", "--no-fund"] in corridas
    assert entorno.ready and "JavaScript" in entorno.note


def test_si_ya_escribio_puede_mostrar_codigo_al_cerrar(ws: Path):
    transport, enviados = _guion(
        _respuesta("", [_llamada("file_write", {"path": "b.py", "content": "y = 2\n"})]),
        _respuesta("", [_llamada("run_command", {"command": "ls"})]),
        _respuesta("Escribí b.py:\n```python\ny = 2\n```"),
    )
    tools = WorkspaceTools(root=ws, allow_writes=True)
    resultado = _correr(
        AgentEndpoint(base_url="http://m.test/v1", model="g"), tools, transport, check_before_closing=True
    )
    assert len(enviados) == 3 and resultado.output.startswith("Escribí b.py")


# 5. Una llamada que se corta por el tope de tokens no mata la corrida.

_CORTADA = {"error": {"code": 500, "message": "Failed to parse tool call arguments as JSON: parse error at line 1"}}


def _guion_http(*respuestas: tuple[int, dict]) -> tuple[httpx.MockTransport, list[dict]]:
    enviados: list[dict] = []
    cola = list(respuestas)

    def handler(request: httpx.Request) -> httpx.Response:
        enviados.append(json.loads(request.content))
        status, cuerpo = cola.pop(0) if cola else (200, _respuesta("Listo."))
        return httpx.Response(status, json=cuerpo)

    return httpx.MockTransport(handler), enviados


def test_una_llamada_cortada_se_le_explica_y_sigue(ws: Path):
    transport, enviados = _guion_http(
        (200, _respuesta("", [_llamada("list_dir", {"path": "."})])),
        (500, _CORTADA),
        (200, _respuesta("", [_llamada("file_write", {"path": "t.py", "content": "def a():\n    pass\n"})])),
        (200, _respuesta("", [_llamada("run_command", {"command": "ls"})])),
        (200, _respuesta("Escribí t.py por partes y lo verifiqué.")),
    )
    tools = WorkspaceTools(root=ws, allow_writes=True)
    resultado = _correr(
        AgentEndpoint(base_url="http://m.test/v1", model="g"), tools, transport, check_before_closing=True
    )
    assert resultado.output.startswith("Escribí t.py")
    aviso = enviados[2]["messages"][-1]
    assert aviso["role"] == "user" and "se cortó" in aviso["content"] and "por partes" in aviso["content"]


def test_si_se_corta_una_y_otra_vez_falla_con_el_motivo(ws: Path):
    transport, _ = _guion_http(*[(500, _CORTADA)] * 4)
    with pytest.raises(RuntimeError, match="parse tool call"):
        _correr(AgentEndpoint(base_url="http://m.test/v1", model="g"), WorkspaceTools(root=ws), transport)


def test_otro_error_500_sigue_siendo_fatal(ws: Path):
    transport, enviados = _guion_http((500, {"error": {"message": "CUDA out of memory"}}))
    with pytest.raises(RuntimeError, match="CUDA"):
        _correr(AgentEndpoint(base_url="http://m.test/v1", model="g"), WorkspaceTools(root=ws), transport)
    assert len(enviados) == 1


def test_los_cortes_que_no_son_seguidos_no_se_acumulan(ws: Path):
    transport, _ = _guion_http(
        (500, _CORTADA),
        (200, _respuesta("", [_llamada("list_dir", {"path": "."})])),
        (500, _CORTADA),
        (200, _respuesta("", [_llamada("list_dir", {"path": "."})])),
        (500, _CORTADA),
        (200, _respuesta("Listo, no hacía falta cambiar nada.")),
    )
    resultado = _correr(AgentEndpoint(base_url="http://m.test/v1", model="g"), WorkspaceTools(root=ws), transport)
    assert resultado.output.startswith("Listo")


# 6. Una llamada cortada que llega con 200 (finish_reason «length») no entra al historial: si entra,
#    llama.cpp rechaza el pedido siguiente con 500 al releerla y los reintentos ya no la sacan
#    (banco, 8/11: e1-numero-a-letras murió así en el segundo turno).


def _llamada_rota(name: str, raw: str, call_id: str = "c9") -> dict:
    return {"id": call_id, "type": "function", "function": {"name": name, "arguments": raw}}


def _historial_legible(enviado: dict) -> bool:
    for m in enviado["messages"]:
        for c in m.get("tool_calls") or []:
            try:
                json.loads(c["function"]["arguments"])
            except ValueError:
                return False
    return True


def test_una_llamada_cortada_con_200_no_entra_al_historial(ws: Path):
    transport, enviados = _guion_http(
        (
            200,
            _respuesta(
                "Voy a escribir t.py.", [_llamada_rota("file_write", '{"path":"t.py","content":"def a(')], "length"
            ),
        ),
        (200, _respuesta("", [_llamada("file_write", {"path": "t.py", "content": "def a():\n    pass\n"})])),
        (200, _respuesta("Escribí t.py por partes.")),
    )
    tools = WorkspaceTools(root=ws, allow_writes=True)
    resultado = _correr(AgentEndpoint(base_url="http://m.test/v1", model="g"), tools, transport)
    assert resultado.output.startswith("Escribí t.py")
    assert all(_historial_legible(e) for e in enviados)
    aviso = enviados[1]["messages"][-1]
    assert aviso["role"] == "user" and "se cortó" in aviso["content"]
    assert (ws / "t.py").exists()


def test_argumentos_ilegibles_sin_corte_tampoco_entran_al_historial(ws: Path):
    transport, enviados = _guion_http(
        (200, _respuesta("", [_llamada_rota("list_dir", "{path: .}")])),
        (200, _respuesta("Listo, no hacía falta cambiar nada.")),
    )
    _correr(AgentEndpoint(base_url="http://m.test/v1", model="g"), WorkspaceTools(root=ws), transport)
    assert all(_historial_legible(e) for e in enviados)
    aviso = enviados[1]["messages"][-1]
    assert aviso["role"] == "user" and "JSON válido" in aviso["content"]


def test_llamadas_ilegibles_una_y_otra_vez_fallan_con_el_motivo(ws: Path):
    rota = _respuesta("", [_llamada_rota("file_write", '{"path":"t.py","content":"x')], "length")
    transport, _ = _guion_http(*[(200, rota)] * 4)
    with pytest.raises(RuntimeError, match="se cort"):
        _correr(
            AgentEndpoint(base_url="http://m.test/v1", model="g"), WorkspaceTools(root=ws, allow_writes=True), transport
        )


# 7. La nube (DeepSeek) descarta la llamada cortada: llega vacía, sin llamadas y con «length».
#    No es una respuesta vacía, es un archivo más largo que el tope (banco, 8/11: 5 de 45 tareas
#    de DeepSeek murieron así con «respuesta vacía 2 veces seguidas»).


def test_una_respuesta_vacia_cortada_por_el_tope_es_una_llamada_cortada(ws: Path):
    transport, enviados = _guion_http(
        (200, _respuesta("", None, "length")),
        (200, _respuesta("", None, "length")),
        (200, _respuesta("", [_llamada("file_write", {"path": "t.py", "content": "x = 1\n"})])),
        (200, _respuesta("Escribí t.py por partes.")),
    )
    tools = WorkspaceTools(root=ws, allow_writes=True)
    resultado = _correr(AgentEndpoint(base_url="http://m.test/v1", model="g"), tools, transport)
    assert resultado.output.startswith("Escribí t.py")
    assert "se cortó" in enviados[1]["messages"][-1]["content"]
    assert (ws / "t.py").exists()


def test_vacia_sin_corte_sigue_contando_como_vacia(ws: Path):
    transport, _ = _guion_http((200, _respuesta("")), (200, _respuesta("")))
    with pytest.raises(RuntimeError, match="vacía"):
        _correr(AgentEndpoint(base_url="http://m.test/v1", model="g"), WorkspaceTools(root=ws), transport)
