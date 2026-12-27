"""El pensamiento del agente, en castellano y mientras piensa.

Mellum razona en inglés aunque se le pida otra cosa, y el Equipo pedía cada vuelta entera: lo que
pensaba se veía al final y sin traducir. Ahora la vuelta se pide por partes y el modelo de charla va
diciendo lo último en castellano.
"""

from __future__ import annotations

import asyncio
import json
from pathlib import Path

import httpx

from daimon_host.agents import thought_voice
from daimon_host.agents.endpoints import AgentEndpoint
from daimon_host.agents.openai_agent import run_tool_agent
from daimon_host.agents.thought_voice import MIN_NEW_CHARS, ThoughtVoice, local_say
from daimon_host.agents.workspace_tools import WorkspaceTools

ENDPOINT = AgentEndpoint(base_url="http://modelo.test/v1", model="m1", api_key="k")


def _sse(*chunks: dict) -> httpx.Response:
    body = "".join(f"data: {json.dumps(chunk)}\n\n" for chunk in chunks) + "data: [DONE]\n\n"
    return httpx.Response(200, content=body.encode(), headers={"Content-Type": "text/event-stream"})


def _delta(finish: str | None = None, **delta) -> dict:
    return {"choices": [{"delta": delta, "finish_reason": finish}], "model": "m1"}


def test_el_razonamiento_se_avisa_trozo_por_trozo_y_la_vuelta_sigue_valiendo(tmp_path: Path):
    (tmp_path / "precios.py").write_text("IVA = 0.21\n", encoding="utf-8")
    call = {
        "index": 0,
        "id": "c1",
        "type": "function",
        "function": {"name": "file_read", "arguments": '{"path": "precios.py"}'},
    }
    guion = [
        _sse(
            _delta(reasoning_content="I need "),
            _delta(reasoning_content="the file."),
            _delta(tool_calls=[call]),
            _delta("tool_calls"),
        ),
        _sse(_delta(content="Listo."), _delta("stop")),
    ]
    pedidos: list[dict] = []
    trozos: list[str] = []
    enteros: list[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        pedidos.append(json.loads(request.content))
        return guion.pop(0)

    outcome = asyncio.run(
        run_tool_agent(
            endpoint=ENDPOINT,
            tools=WorkspaceTools(root=tmp_path),
            system="s",
            prompt="p",
            transport=httpx.MockTransport(handler),
            on_thought=enteros.append,
            on_thought_delta=trozos.append,
        )
    )

    assert all(pedido.get("stream") is True for pedido in pedidos)
    assert trozos == ["I need ", "the file."]
    assert enteros == ["I need the file."]
    assert outcome.output == "Listo."


def test_sin_nadie_mirando_el_pensamiento_la_vuelta_se_pide_entera(tmp_path: Path):
    pedidos: list[dict] = []

    def handler(request: httpx.Request) -> httpx.Response:
        pedidos.append(json.loads(request.content))
        return httpx.Response(200, json={"choices": [{"message": {"content": "Listo."}, "finish_reason": "stop"}]})

    asyncio.run(
        run_tool_agent(
            endpoint=ENDPOINT,
            tools=WorkspaceTools(root=tmp_path),
            system="s",
            prompt="p",
            transport=httpx.MockTransport(handler),
        )
    )
    assert "stream" not in pedidos[0]


def _hablar(pasos, say):
    """Corre `pasos(voz)` dentro de un bucle y devuelve lo que se fue mostrando."""
    visto: list[str] = []

    async def main() -> None:
        voz = ThoughtVoice(visto.append, say, gap_s=0)
        await pasos(voz)
        for _ in range(20):
            await asyncio.sleep(0)

    asyncio.run(main())
    return visto


def test_lo_que_piensa_se_muestra_dicho_en_castellano_y_de_a_un_pedido():
    pedidos: list[str] = []

    async def say(texto: str) -> str:
        pedidos.append(texto)
        await asyncio.sleep(0)
        await asyncio.sleep(0)
        return f"Pienso: {len(texto)}"

    async def pasos(voz: ThoughtVoice) -> None:
        voz.feed("a" * (MIN_NEW_CHARS - 1))  # todavía poco: no se pide nada
        assert pedidos == []
        voz.feed("b")  # llegó al mínimo: primer pedido
        await asyncio.sleep(0)
        voz.feed("c" * MIN_NEW_CHARS)  # llega con el primero en vuelo: se junta, no se encima
        voz.feed("d" * MIN_NEW_CHARS)

    visto = _hablar(pasos, say)
    assert [len(p) for p in pedidos] == [MIN_NEW_CHARS, MIN_NEW_CHARS * 3]
    assert visto == [f"Pienso: {MIN_NEW_CHARS}", f"Pienso: {MIN_NEW_CHARS * 3}"]


def test_al_cerrar_la_vuelta_se_dice_el_pensamiento_entero_y_la_siguiente_empieza_de_cero():
    pedidos: list[str] = []

    async def say(texto: str) -> str:
        pedidos.append(texto)
        return "dicho"

    async def pasos(voz: ThoughtVoice) -> None:
        voz.feed("corto")
        voz.turn("corto y entero")
        await asyncio.sleep(0)
        await asyncio.sleep(0)
        voz.feed("x" * MIN_NEW_CHARS)

    _hablar(pasos, say)
    assert pedidos == ["corto y entero", "x" * MIN_NEW_CHARS]


def test_si_el_traductor_no_contesta_se_muestra_como_llego_y_se_deja_de_insistir():
    intentos = 0

    async def say(_texto: str) -> str:
        nonlocal intentos
        intentos += 1
        raise httpx.ConnectError("sin modelo")

    async def pasos(voz: ThoughtVoice) -> None:
        for vuelta in ("uno", "dos", "tres"):
            voz.turn(vuelta)
            for _ in range(5):
                await asyncio.sleep(0)

    assert _hablar(pasos, say) == ["uno", "dos", "tres"]
    assert intentos == 2


def test_sin_traductor_el_pensamiento_va_crudo():
    async def pasos(voz: ThoughtVoice) -> None:
        voz.turn("I need the file.")

    assert _hablar(pasos, None) == ["I need the file."]


def test_los_tests_no_le_hablan_al_modelo_de_la_maquina_y_en_la_app_si(monkeypatch):
    assert local_say() is None  # conftest lo apaga
    monkeypatch.delenv(thought_voice.VOICE_ENV)
    assert local_say() is not None
