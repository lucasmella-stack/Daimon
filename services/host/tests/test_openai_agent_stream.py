"""El bucle con historial y con la respuesta llegando por partes."""

from __future__ import annotations

import asyncio
import json
import re

import httpx
import pytest

from daimon_host.agents.endpoints import AgentEndpoint
from daimon_host.agents.openai_agent import run_tool_agent

ENDPOINT = AgentEndpoint(base_url="http://modelo.test/v1", model="m1", api_key="k")


class EchoTools:
    """Despachador mínimo: una herramienta con contrato publicado, que anota sus llamadas."""

    def __init__(self) -> None:
        self.calls: list[tuple[str, dict]] = []

    def names(self) -> tuple[str, ...]:
        return ("list_dir",)

    async def call(self, name: str, args: dict) -> str:
        self.calls.append((name, args))
        return "add.py"


def _sse(*chunks: dict, done: bool = True) -> bytes:
    lines = [f"data: {json.dumps(chunk)}\n\n" for chunk in chunks]
    if done:
        lines.append("data: [DONE]\n\n")
    return "".join(lines).encode()


def _text(piece: str) -> dict:
    return {"choices": [{"delta": {"content": piece}}], "model": "m1"}


def _stop(reason: str = "stop") -> dict:
    return {"choices": [{"delta": {}, "finish_reason": reason}]}


def _usage() -> dict:
    return {"choices": [], "usage": {"prompt_tokens": 12, "completion_tokens": 4}}


def _call_piece(index: int = 0, *, call_id: str | None = None, name: str | None = None, args: str = "") -> dict:
    function: dict = {"arguments": args}
    if name is not None:
        function["name"] = name
    piece: dict = {"index": index, "function": function}
    if call_id is not None:
        piece["id"] = call_id
        piece["type"] = "function"
    return {"choices": [{"delta": {"tool_calls": [piece]}}]}


def _scripted(*bodies: bytes | httpx.Response) -> tuple[httpx.MockTransport, list[dict]]:
    sent: list[dict] = []
    queue = list(bodies)

    def handler(request: httpx.Request) -> httpx.Response:
        sent.append(json.loads(request.content))
        body = queue.pop(0)
        if isinstance(body, httpx.Response):
            return body
        return httpx.Response(200, content=body, headers={"content-type": "text/event-stream"})

    return httpx.MockTransport(handler), sent


def run(**kwargs):
    kwargs.setdefault("endpoint", ENDPOINT)
    kwargs.setdefault("system", "sistema")
    kwargs.setdefault("prompt", "hola")
    return asyncio.run(run_tool_agent(**kwargs))


def _collector() -> tuple[list[str], object]:
    pieces: list[str] = []

    async def on_delta(text: str) -> None:
        pieces.append(text)

    return pieces, on_delta


def test_el_historial_viaja_entre_el_sistema_y_el_pedido():
    transport, sent = _scripted(_sse(_text("ok"), _stop()))
    _pieces, on_delta = _collector()
    history = [{"role": "user", "content": "antes"}, {"role": "assistant", "content": "respondí"}]

    run(tools=EchoTools(), history=history, on_delta=on_delta, transport=transport)

    assert [(m["role"], m["content"]) for m in sent[0]["messages"]] == [
        ("system", "sistema"),
        ("user", "antes"),
        ("assistant", "respondí"),
        ("user", "hola"),
    ]


def test_sin_transmision_el_historial_tambien_viaja():
    def handler(request: httpx.Request) -> httpx.Response:
        body = json.loads(request.content)
        assert "stream" not in body
        assert [m["content"] for m in body["messages"]] == ["sistema", "antes", "hola"]
        return httpx.Response(200, json={"choices": [{"message": {"content": "ok"}}]})

    outcome = run(
        tools=EchoTools(),
        history=[{"role": "user", "content": "antes"}],
        transport=httpx.MockTransport(handler),
    )
    assert outcome.output == "ok"


def test_el_texto_llega_por_partes_y_en_orden():
    transport, sent = _scripted(_sse(_text("Ho"), _text("la"), _text(" Lucas"), _stop(), _usage()))
    pieces, on_delta = _collector()

    outcome = run(tools=EchoTools(), on_delta=on_delta, transport=transport)

    assert sent[0]["stream"] is True
    assert pieces == ["Ho", "la", " Lucas"]
    assert outcome.output == "Hola Lucas"
    assert (outcome.prompt_tokens, outcome.completion_tokens) == (12, 4)
    assert outcome.model_id == "m1"


def test_una_llamada_partida_en_trozos_se_ejecuta_una_vez_y_entera():
    transport, sent = _scripted(
        _sse(
            _call_piece(call_id="c1", name="list_dir"),
            _call_piece(args='{"pa'),
            _call_piece(args='th": "src"}'),
            _stop("tool_calls"),
        ),
        _sse(_text("Hay un archivo."), _stop()),
    )
    pieces, on_delta = _collector()
    tools = EchoTools()

    outcome = run(tools=tools, on_delta=on_delta, transport=transport)

    assert tools.calls == [("list_dir", {"path": "src"})]
    assert outcome.tool_calls == 1
    assert outcome.output == "Hay un archivo."
    assert pieces == ["Hay un archivo."]
    # El segundo pedido lleva la llamada armada y su resultado.
    tail = sent[1]["messages"][-2:]
    assert tail[0]["tool_calls"][0]["function"] == {"name": "list_dir", "arguments": '{"path": "src"}'}
    assert tail[0]["tool_calls"][0]["id"] == "c1"
    assert (tail[1]["role"], tail[1]["tool_call_id"], tail[1]["content"]) == ("tool", "c1", "add.py")


def test_dos_llamadas_en_el_mismo_turno_no_se_mezclan():
    transport, _sent = _scripted(
        _sse(
            _call_piece(0, call_id="a", name="list_dir", args='{"path": "uno"}'),
            _call_piece(1, call_id="b", name="list_dir", args='{"path":'),
            _call_piece(1, args=' "dos"}'),
            _stop("tool_calls"),
        ),
        _sse(_text("listo"), _stop()),
    )
    _pieces, on_delta = _collector()
    tools = EchoTools()

    run(tools=tools, on_delta=on_delta, transport=transport)

    assert tools.calls == [("list_dir", {"path": "uno"}), ("list_dir", {"path": "dos"})]


def test_el_razonamiento_del_modelo_no_se_muestra():
    transport, _sent = _scripted(
        _sse({"choices": [{"delta": {"reasoning_content": "pensando…"}}]}, _text("Hola"), _stop())
    )
    pieces, on_delta = _collector()

    outcome = run(tools=EchoTools(), on_delta=on_delta, transport=transport)

    assert pieces == ["Hola"]
    assert outcome.output == "Hola"


def test_un_error_del_proveedor_falla_con_su_estado():
    transport, _sent = _scripted(httpx.Response(500, text="sin saldo"))
    _pieces, on_delta = _collector()

    with pytest.raises(RuntimeError, match="500.*sin saldo"):
        run(tools=EchoTools(), on_delta=on_delta, transport=transport)


def test_una_respuesta_cortada_no_pasa_por_respuesta():
    # Llegó texto pero nunca el cierre: mostrarlo como final sería inventar un cierre.
    transport, _sent = _scripted(_sse(_text("Te cuento que"), done=False))
    _pieces, on_delta = _collector()

    with pytest.raises(RuntimeError, match="cortada"):
        run(tools=EchoTools(), on_delta=on_delta, transport=transport)


def test_una_linea_que_no_es_json_no_rompe_la_transmision():
    body = b": keep-alive\n\n" + _sse(_text("Hola"), _stop())
    transport, _sent = _scripted(body)
    _pieces, on_delta = _collector()

    assert run(tools=EchoTools(), on_delta=on_delta, transport=transport).output == "Hola"


class NoTools:
    def names(self) -> tuple[str, ...]:
        return ()

    async def call(self, name: str, args: dict) -> str:  # pragma: no cover - nunca se llama
        raise AssertionError(name)


def test_sin_herramientas_no_se_publica_una_lista_vacia():
    # Varios proveedores rechazan `tools: []`.
    transport, sent = _scripted(_sse(_text("Hola"), _stop()))
    _pieces, on_delta = _collector()

    run(tools=NoTools(), on_delta=on_delta, transport=transport)

    assert "tools" not in sent[0]
    assert "tool_choice" not in sent[0]


def test_un_error_del_proveedor_a_mitad_de_la_transmision_no_pasa_por_respuesta():
    # Varios proveedores avisan un corte con un chunk `error` y cierran con [DONE].
    transport, _sent = _scripted(_sse(_text("Te cuento que el ca"), {"error": {"message": "overloaded"}}))
    _pieces, on_delta = _collector()

    with pytest.raises(RuntimeError, match="overloaded"):
        run(tools=EchoTools(), on_delta=on_delta, transport=transport)


def test_dos_llamadas_sin_indice_se_separan_por_su_id():
    # Hay proveedores que no mandan `index`: sin esto las dos caían en la misma llamada.
    def piece(call_id: str | None, name: str | None, args: str) -> dict:
        function: dict = {"arguments": args}
        if name:
            function["name"] = name
        call: dict = {"function": function}
        if call_id:
            call["id"] = call_id
        return {"choices": [{"delta": {"tool_calls": [call]}}]}

    transport, _sent = _scripted(
        _sse(
            piece("a", "list_dir", '{"path":'),
            piece(None, None, ' "uno"}'),
            piece("b", "list_dir", '{"path": "dos"}'),
            _stop("tool_calls"),
        ),
        _sse(_text("listo"), _stop()),
    )
    _pieces, on_delta = _collector()
    tools = EchoTools()

    run(tools=tools, on_delta=on_delta, transport=transport)

    assert tools.calls == [("list_dir", {"path": "uno"}), ("list_dir", {"path": "dos"})]


def test_a_streamed_context_overflow_is_recovered_like_a_plain_one():
    overflow = httpx.Response(
        400,
        text='{"error":{"code":400,"message":"exceeds the available context size","type":"exceed_context_size_error","n_ctx":16384}}',
    )
    transport, sent = _scripted(overflow, _sse(_text("listo"), _stop()))
    pieces: list[str] = []

    async def sink(piece: str) -> None:
        pieces.append(piece)

    outcome = run(tools=EchoTools(), on_delta=sink, transport=transport)

    assert outcome.output == "listo"
    assert len(sent) == 2, "rebotó por contexto y se reintentó una vez"


# --- el servidor corta una conexión reusada (10/11: llama-server cierra las quietas; mataba la corrida) ---

_CORTE = "Server disconnected without sending a response."


def _con_cortes(cortes: int, *bodies: bytes | httpx.Response) -> tuple[httpx.MockTransport, list[dict]]:
    """Como `_scripted`, pero los primeros `cortes` pedidos mueren sin respuesta."""
    sent: list[dict] = []
    queue = list(bodies)

    def handler(request: httpx.Request) -> httpx.Response:
        sent.append(json.loads(request.content))
        if len(sent) <= cortes:
            raise httpx.RemoteProtocolError(_CORTE, request=request)
        body = queue.pop(0)
        if isinstance(body, httpx.Response):
            return body
        return httpx.Response(200, content=body, headers={"content-type": "text/event-stream"})

    return httpx.MockTransport(handler), sent


def test_un_corte_sin_respuesta_se_reintenta_una_vez():
    transport, sent = _con_cortes(1, httpx.Response(200, json={"choices": [{"message": {"content": "ok"}}]}))

    outcome = run(tools=EchoTools(), transport=transport)

    assert outcome.output == "ok"
    assert len(sent) == 2
    assert sent[0] == sent[1]  # el mismo pedido, entero


def test_dos_cortes_seguidos_no_se_reintentan_para_siempre():
    transport, sent = _con_cortes(2, httpx.Response(200, json={"choices": [{"message": {"content": "ok"}}]}))

    with pytest.raises(httpx.RemoteProtocolError):
        run(tools=EchoTools(), transport=transport)
    assert len(sent) == 2


def test_cada_pedido_tiene_su_propio_reintento():
    """Un corte en el primer turno no gasta el reintento del segundo."""
    llamada = {"id": "c1", "type": "function", "function": {"name": "list_dir", "arguments": "{}"}}
    sent: list[dict] = []
    guion: list[object] = [
        "corte",
        httpx.Response(200, json={"choices": [{"message": {"content": "", "tool_calls": [llamada]}}]}),
        "corte",
        httpx.Response(200, json={"choices": [{"message": {"content": "listo"}}]}),
    ]

    def handler(request: httpx.Request) -> httpx.Response:
        sent.append(json.loads(request.content))
        paso = guion.pop(0)
        if paso == "corte":
            raise httpx.RemoteProtocolError(_CORTE, request=request)
        return paso

    tools = EchoTools()
    outcome = run(tools=tools, transport=httpx.MockTransport(handler))

    assert outcome.output == "listo"
    assert len(sent) == 4
    assert tools.calls == [("list_dir", {})]  # la herramienta corrió una sola vez


@pytest.mark.parametrize("by_parts", [False, True], ids=["entera", "por partes"])
@pytest.mark.parametrize(
    ("base_url", "said"),
    [
        ("http://127.0.0.1:18000", "No hay ningún modelo encendido en esta computadora. En Cerebro → Modelos"),
        ("https://api.nube.test/v1", "No me pude conectar con api.nube.test. Fijate que haya internet"),
    ],
    ids=["en la PC", "en la nube"],
)
def test_si_no_hay_con_quien_hablar_dice_que_hacer_y_no_reintenta(base_url, said, by_parts):
    """28/12/2026: el bot de una instalación sin modelo local decía «All connection attempts failed»."""
    sent: list[int] = []

    def handler(request: httpx.Request) -> httpx.Response:
        sent.append(1)
        raise httpx.ConnectError("All connection attempts failed", request=request)

    with pytest.raises(RuntimeError, match=re.escape(said)):
        run(
            tools=EchoTools(),
            endpoint=AgentEndpoint(base_url=base_url, model="m1"),
            transport=httpx.MockTransport(handler),
            on_delta=_collector()[1] if by_parts else None,
        )
    assert len(sent) == 1


def test_por_partes_un_corte_antes_de_empezar_se_reintenta():
    transport, sent = _con_cortes(1, _sse(_text("Ho"), _text("la"), _stop(), _usage()))
    pieces, on_delta = _collector()

    outcome = run(tools=EchoTools(), on_delta=on_delta, transport=transport)

    assert outcome.output == "Hola"
    assert pieces == ["Ho", "la"]  # nada repetido
    assert len(sent) == 2


def test_por_partes_dos_cortes_seguidos_fallan():
    transport, sent = _con_cortes(2, _sse(_text("Hola"), _stop(), _usage()))
    _pieces, on_delta = _collector()

    with pytest.raises(RuntimeError, match="cortó la respuesta"):
        run(tools=EchoTools(), on_delta=on_delta, transport=transport)
    assert len(sent) == 2


class _CorteAMitad(httpx.AsyncByteStream):
    """Entrega un trozo de texto y después el servidor corta."""

    async def __aiter__(self):
        yield f"data: {json.dumps(_text('Te cuento que'))}\n\n".encode()
        raise httpx.RemoteProtocolError("peer closed connection without sending complete message body")


def test_por_partes_un_corte_con_texto_ya_mostrado_no_se_reintenta():
    """Lo que ya se le mostró a la persona no se puede desdecir: repetir el pedido duplicaría el texto."""
    sent: list[int] = []

    def handler(request: httpx.Request) -> httpx.Response:
        sent.append(1)
        return httpx.Response(200, stream=_CorteAMitad(), headers={"content-type": "text/event-stream"})

    pieces, on_delta = _collector()
    with pytest.raises(RuntimeError, match="cortó la respuesta"):
        run(tools=EchoTools(), on_delta=on_delta, transport=httpx.MockTransport(handler))
    assert len(sent) == 1
    assert pieces == ["Te cuento que"]


# --- una nota de recorte no es contenido: no se escribe en un archivo ---


def test_una_nota_de_recorte_copiada_por_el_modelo_no_se_ejecuta():
    from daimon_host.agents.context_budget import TRIMMED

    nota = f"{TRIMMED} 3000 caracteres que escribiste acá, para que la conversación entre en la ventana del modelo.]"
    copia = {
        "id": "c1",
        "type": "function",
        "function": {"name": "list_dir", "arguments": json.dumps({"path": "a.py", "content": nota})},
    }
    sent: list[dict] = []
    guion = [
        httpx.Response(200, json={"choices": [{"message": {"content": "", "tool_calls": [copia]}}]}),
        httpx.Response(200, json={"choices": [{"message": {"content": "listo"}}]}),
    ]

    def handler(request: httpx.Request) -> httpx.Response:
        sent.append(json.loads(request.content))
        return guion.pop(0)

    tools = EchoTools()
    outcome = run(tools=tools, transport=httpx.MockTransport(handler))

    assert tools.calls == [], "la herramienta no corre con una nota como contenido"
    devuelto = [m for m in sent[1]["messages"] if m["role"] == "tool"][0]["content"]
    assert "nota de Daimon" in devuelto and "completo" in devuelto
    assert outcome.output == "listo"


def test_un_contenido_normal_se_ejecuta_como_siempre():
    normal = {
        "id": "c1",
        "type": "function",
        "function": {"name": "list_dir", "arguments": json.dumps({"path": "a.py", "content": "x = 1"})},
    }
    guion = [
        httpx.Response(200, json={"choices": [{"message": {"content": "", "tool_calls": [normal]}}]}),
        httpx.Response(200, json={"choices": [{"message": {"content": "listo"}}]}),
    ]
    tools = EchoTools()
    run(tools=tools, transport=httpx.MockTransport(lambda request: guion.pop(0)))

    assert tools.calls == [("list_dir", {"path": "a.py", "content": "x = 1"})]


# --- un resultado que no entra se corta diciéndolo ---


class _ToolLarga(EchoTools):
    async def call(self, name: str, args: dict) -> str:
        self.calls.append((name, args))
        return "linea\n" * 5_000


def test_un_resultado_cortado_lo_dice():
    """Un archivo cortado sin aviso se lee como entero: el modelo concluye que lo que falta no existe."""
    llamada = {"id": "c1", "type": "function", "function": {"name": "list_dir", "arguments": "{}"}}
    sent: list[dict] = []
    guion = [
        httpx.Response(200, json={"choices": [{"message": {"content": "", "tool_calls": [llamada]}}]}),
        httpx.Response(200, json={"choices": [{"message": {"content": "listo"}}]}),
    ]

    def handler(request: httpx.Request) -> httpx.Response:
        sent.append(json.loads(request.content))
        return guion.pop(0)

    run(tools=_ToolLarga(), transport=httpx.MockTransport(handler))

    resultado = [m for m in sent[1]["messages"] if m["role"] == "tool"][0]["content"]
    assert len(resultado) <= 8_200
    assert resultado.startswith("linea\nlinea\n")
    assert "truncado" in resultado.splitlines()[-1] and "30000" in resultado.splitlines()[-1]


def test_un_resultado_que_entra_no_lleva_aviso():
    llamada = {"id": "c1", "type": "function", "function": {"name": "list_dir", "arguments": "{}"}}
    sent: list[dict] = []
    guion = [
        httpx.Response(200, json={"choices": [{"message": {"content": "", "tool_calls": [llamada]}}]}),
        httpx.Response(200, json={"choices": [{"message": {"content": "listo"}}]}),
    ]

    def handler(request: httpx.Request) -> httpx.Response:
        sent.append(json.loads(request.content))
        return guion.pop(0)

    run(tools=EchoTools(), transport=httpx.MockTransport(handler))

    assert [m for m in sent[1]["messages"] if m["role"] == "tool"][0]["content"] == "add.py"


# --- antes de cerrar: quien corre el agente puede objetar el cierre (reglas sin prueba) ---


def _cierres(*textos: str) -> tuple[httpx.MockTransport, list[dict]]:
    sent: list[dict] = []
    guion = [httpx.Response(200, json={"choices": [{"message": {"content": t}}]}) for t in textos]

    def handler(request: httpx.Request) -> httpx.Response:
        sent.append(json.loads(request.content))
        return guion.pop(0)

    return httpx.MockTransport(handler), sent


def test_una_objecion_al_cierre_vuelve_al_modelo_y_el_trabajo_sigue():
    transport, sent = _cierres("Listo, terminé.", "Ahora sí: agregué la prueba de R3.")
    objeciones = ["Todavía no cierres: R3 no tiene prueba.", ""]

    async def antes_de_cerrar() -> str:
        return objeciones.pop(0)

    outcome = run(tools=EchoTools(), transport=transport, before_close=antes_de_cerrar)

    assert outcome.output == "Ahora sí: agregué la prueba de R3."
    assert [m["content"] for m in sent[1]["messages"][-2:]] == [
        "Listo, terminé.",
        "Todavía no cierres: R3 no tiene prueba.",
    ]
    assert objeciones == []


def test_sin_objecion_el_cierre_se_acepta_a_la_primera():
    transport, sent = _cierres("Listo, terminé.")
    llamadas: list[int] = []

    async def antes_de_cerrar() -> str:
        llamadas.append(1)
        return ""

    assert run(tools=EchoTools(), transport=transport, before_close=antes_de_cerrar).output == "Listo, terminé."
    assert len(sent) == 1 and llamadas == [1]


def test_las_objeciones_tienen_tope_y_despues_se_acepta_el_cierre():
    """Es un empujón, no una trampa: si el modelo insiste, cierra y lo que falte lo dice el verificador."""
    transport, sent = _cierres("Cierre 1", "Cierre 2", "Cierre 3", "Cierre 4")
    pedidas: list[int] = []

    async def siempre_objeta() -> str:
        pedidas.append(1)
        return "Falta la prueba de R3."

    outcome = run(tools=EchoTools(), transport=transport, before_close=siempre_objeta)

    assert outcome.output == "Cierre 3"
    assert len(pedidas) == 2 and len(sent) == 3


def test_si_la_objecion_falla_el_cierre_no_se_pierde():
    transport, _sent = _cierres("Listo, terminé.")

    async def rota() -> str:
        raise OSError("no se pudo leer el workspace")

    assert run(tools=EchoTools(), transport=transport, before_close=rota).output == "Listo, terminé."


def test_un_cierre_completado_y_objetado_no_se_pega_al_siguiente():
    sent: list[dict] = []
    cortada = {"choices": [{"message": {"content": "Listo, ter"}, "finish_reason": "length"}]}
    guion = [
        httpx.Response(200, json=cortada),
        httpx.Response(200, json={"choices": [{"message": {"content": "miné."}, "finish_reason": "stop"}]}),
        httpx.Response(200, json={"choices": [{"message": {"content": "Ahora sí, con la prueba."}}]}),
    ]

    def handler(request: httpx.Request) -> httpx.Response:
        sent.append(json.loads(request.content))
        return guion.pop(0)

    objeciones = ["Falta la prueba.", ""]

    async def antes_de_cerrar() -> str:
        return objeciones.pop(0)

    outcome = run(tools=EchoTools(), transport=httpx.MockTransport(handler), before_close=antes_de_cerrar)

    assert outcome.output == "Ahora sí, con la prueba."
