"""Tests del agente de navegador: el parseo, y el bucle contra un navegador y un modelo falsos."""

from __future__ import annotations

import asyncio
import json
from pathlib import Path
from typing import Any

import httpx
import pytest

from daimon_host import browser_agent
from daimon_host.agents.endpoints import AgentEndpoint
from daimon_host.browser_agent import _parse_action, _render_snapshot, run_browser_agent

_REPO = Path(__file__).resolve().parents[3]


def test_parse_action_plain_json() -> None:
    action = _parse_action('{"action":"click","ref":3}')
    assert action is not None and action["action"] == "click" and action["ref"] == 3


def test_parse_action_fenced_or_prefixed() -> None:
    action = _parse_action('Claro:\n```json\n{"action":"done","answer":"ok"}\n```')
    assert action is not None and action["action"] == "done" and action["answer"] == "ok"


@pytest.mark.parametrize("content", ["no hay json acá", '{"action":"volar"}', "[1, 2]", "{roto", "{action: done}"])
def test_parse_action_rejects_what_is_not_an_action(content: str) -> None:
    # Antes el texto suelto se tomaba como «terminé» y el panel decía «Listo.» sin respuesta.
    assert _parse_action(content) is None


def test_render_snapshot_shows_the_tree_and_what_is_left() -> None:
    snap = {
        "url": "https://x.test/",
        "title": "X",
        "tree": '- link "Home" [ref=e2]',
        "screens_above": 1.0,
        "screens_below": 2.5,
    }
    out = _render_snapshot(snap)
    assert '- link "Home" [ref=e2]' in out and "https://x.test/" in out
    assert "Hay 2.5 pantallas más abajo y 1.0 arriba" in out


def test_render_snapshot_says_when_it_is_the_end() -> None:
    out = _render_snapshot({"url": "u", "title": "t", "tree": "x", "screens_above": 0, "screens_below": 0})
    assert "Es el final de la página" in out


class FakeSession:
    """Un navegador que sólo cambia de página al navegar; lo demás queda anotado."""

    def __init__(self, text: str = "inicio") -> None:
        self.page = {"url": "about:blank", "title": "", "text": text}
        self.calls: list[tuple[str, Any]] = []
        self.fail_click: str | None = None

    async def snapshot(self) -> dict[str, Any]:
        tree = f'- textbox "Buscar" [ref=e1]\n- paragraph [ref=e2]: {self.page["text"]}'
        return {"url": self.page["url"], "title": self.page["title"], "tree": tree, "screens_below": 0}

    async def navigate(self, url: str) -> None:
        self.calls.append(("navigate", url))
        self.page = {"url": url, "title": "Resultados", "text": f"resultados de {url}"}

    async def click_ref(self, ref: str) -> None:
        self.calls.append(("click", ref))
        if self.fail_click:
            raise ValueError(self.fail_click)

    async def fill_ref(self, ref: str, text: str) -> None:
        self.calls.append(("fill", (ref, text)))

    async def key(self, key: str) -> None:
        self.calls.append(("key", key))

    async def scroll(self, dy: float) -> None:
        self.calls.append(("scroll", dy))

    async def back(self) -> None:
        self.calls.append(("back", None))

    async def page_text(self) -> str:
        self.calls.append(("read", None))
        return self.page.get("long", "") or self.page["text"]

    def url(self) -> str:
        return self.page["url"]


class FakeModel:
    """Contesta en orden lo que se le da y guarda cada pedido; al final repite el último."""

    def __init__(self, *replies: str) -> None:
        self.replies = list(replies)
        self.requests: list[dict[str, Any]] = []

    def __call__(self, request: httpx.Request) -> httpx.Response:
        self.requests.append(json.loads(request.content))
        reply = self.replies.pop(0) if len(self.replies) > 1 else self.replies[0]
        return httpx.Response(200, json={"choices": [{"message": {"content": reply}}]})

    def prompt(self, index: int) -> str:
        return self.requests[index]["messages"][1]["content"]


def act(**fields: Any) -> str:
    return json.dumps({"thought": "", **fields})


def run(session: FakeSession, fake: FakeModel, **kwargs: Any) -> dict[str, Any]:
    transport = httpx.MockTransport(fake)
    return asyncio.run(run_browser_agent(session, "el precio del dólar", transport=transport, **kwargs))


def test_search_goes_straight_to_the_results_page() -> None:
    session = FakeSession()
    model = FakeModel(act(action="search", query="dólar blue hoy"), act(action="done", answer="Está 1200."))
    result = run(session, model)
    assert session.calls == [("navigate", "https://www.bing.com/search?q=d%C3%B3lar+blue+hoy")]
    assert result["answer"] == "Está 1200." and result["finished"] is True and result["stopped"] is None


def test_press_sends_the_search_with_enter() -> None:
    session = FakeSession()
    model = FakeModel(
        act(action="fill", ref="e1", text="dólar"), act(action="press", key="Enter"), act(action="done", answer="ok")
    )
    run(session, model)
    assert session.calls == [("fill", ("e1", "dólar")), ("key", "Enter")]


def test_the_error_of_an_action_reaches_the_next_prompt() -> None:
    session = FakeSession()
    session.fail_click = "ref desconocido: e9"
    model = FakeModel(act(action="click", ref="e9"), act(action="done", answer="ok"))
    run(session, model)
    assert "error: ref desconocido: e9" in model.prompt(1)


def test_an_action_without_effect_is_reported_to_the_model() -> None:
    session = FakeSession()
    model = FakeModel(act(action="scroll", dy=400), act(action="done", answer="ok"))
    run(session, model)
    assert "(la página no cambió)" in model.prompt(1)


def test_the_same_action_without_effect_three_times_stops_the_run() -> None:
    session = FakeSession()
    model = FakeModel(*[act(action="click", ref="e1")] * 3, '{"answer": "No lo encontré."}')
    result = run(session, model, max_steps=8)
    assert session.calls == [("click", "e1"), ("click", "e1")]
    assert result["finished"] is False and "Repetí la misma acción" in result["stopped"]
    assert result["answer"].startswith("No lo encontré.")


def test_two_invalid_replies_stop_the_run_with_an_answer() -> None:
    session = FakeSession()
    model = FakeModel("no sé", "tampoco", '{"answer": "No pude."}')
    result = run(session, model)
    assert [s["action"] for s in result["steps"]] == ["invalid", "invalid"]
    assert "no fue una acción JSON válida" in model.prompt(1)
    assert result["finished"] is False and result["answer"] == "No pude. (El modelo no devolvió acciones válidas.)"


def test_running_out_of_steps_still_answers_with_what_it_saw() -> None:
    session = FakeSession(text="el dólar blue está a 1215")
    model = FakeModel(act(action="scroll", dy=400), act(action="scroll", dy=-400), '{"answer": "Está a 1215."}')
    result = run(session, model, max_steps=2)
    assert result["answer"] == "Está a 1215. (Se terminaron los 2 pasos.)"
    assert "1215" in model.prompt(2)


def test_with_the_model_down_there_is_still_an_answer() -> None:
    def down(_request: httpx.Request) -> httpx.Response:
        return httpx.Response(503, json={"error": "caído"})

    result = asyncio.run(run_browser_agent(FakeSession(), "x", transport=httpx.MockTransport(down)))
    assert result["stopped"] == "El modelo no contestó." and result["answer"] == "El modelo no contestó."


def test_the_local_model_is_held_to_the_schema() -> None:
    model = FakeModel(act(action="done", answer="ok"))
    run(FakeSession(), model)
    assert model.requests[0]["response_format"]["type"] == "json_schema"


def test_cloud_answers_when_asked_and_says_json(monkeypatch: pytest.MonkeyPatch) -> None:
    cloud = AgentEndpoint(base_url="https://nube.test/v1", model="deepseek-flash", api_key="k")
    asked: list[str] = []

    def resolve(ref: str, **_kwargs: Any) -> AgentEndpoint:
        asked.append(ref)
        return cloud

    monkeypatch.setattr(browser_agent, "resolve_agent_endpoint", resolve)
    model = FakeModel(act(action="done", answer="ok"))
    result = run(FakeSession(), model, model="cloud", connections=object())
    assert asked == ["cloud"] and result["model"] == "deepseek-flash" and "model_note" not in result
    assert model.requests[0]["response_format"] == {"type": "json_object"}
    # 15/11: con 1500 la nube razonaba, sumaba notas y el JSON llegaba cortado («acción inválida»).
    assert model.requests[0]["max_tokens"] == browser_agent.CLOUD_MAX_TOKENS >= 4000


def test_una_nube_que_no_acepta_temperatura_igual_contesta(monkeypatch: pytest.MonkeyPatch) -> None:
    """20/12: SubQ exige temperature=1 y contestaba 400; el navegador abría y no decía nada."""
    cloud = AgentEndpoint(base_url="https://nube.test/v1", model="subq-savant-1.4", api_key="k")
    monkeypatch.setattr(browser_agent, "resolve_agent_endpoint", lambda ref, **_kw: cloud)
    model = FakeModel(act(action="done", answer="el dólar está a 1000"))

    def picky(request: httpx.Request) -> httpx.Response:
        if "temperature" in json.loads(request.content):
            error = {"message": "Unsupported value: 'temperature' must be 1.", "param": "temperature"}
            return httpx.Response(400, json={"error": error})
        return model(request)

    result = asyncio.run(
        run_browser_agent(
            FakeSession(),
            "el precio del dólar",
            transport=httpx.MockTransport(picky),
            model="cloud",
            connections=object(),
        )
    )
    assert result["answer"] == "el dólar está a 1000"
    assert all("temperature" not in body for body in model.requests)


def test_el_modelo_elegido_maneja_el_navegador(monkeypatch: pytest.MonkeyPatch) -> None:
    """20/12: «por lo demás se usa el modelo seleccionado». Antes iba a la nube activa."""
    elegido = AgentEndpoint(base_url="https://otra.test/v1", model="kimi-k2", api_key="k")
    asked: list[str] = []

    def resolve(ref: str, **_kwargs: Any) -> AgentEndpoint:
        asked.append(ref)
        return elegido

    monkeypatch.setattr(browser_agent, "resolve_agent_endpoint", resolve)
    model = FakeModel(act(action="done", answer="ok"))
    result = run(FakeSession(), model, model="connection:groq/kimi-k2", connections=object())
    assert asked == ["connection:groq/kimi-k2"]
    assert result["model"] == "kimi-k2" and model.requests[0]["response_format"] == {"type": "json_object"}


def test_un_modelo_elegido_que_no_se_puede_usar_lo_dice() -> None:
    model = FakeModel(act(action="done", answer="ok"))
    result = run(FakeSession(), model, model="connection:nadie/x", connections=None)
    assert result["model_note"] == "El modelo elegido no estaba disponible: usé el modelo local."


def test_cloud_unavailable_falls_back_to_local_and_says_so() -> None:
    model = FakeModel(act(action="done", answer="ok"))
    result = run(FakeSession(), model, model="cloud", connections=None)
    assert result["model_note"] == "La nube no estaba disponible: usé el modelo local."
    assert model.requests[0]["response_format"]["type"] == "json_schema"


class FlakySession(FakeSession):
    """La página navega mientras se la lee: falla `fails` veces y después anda."""

    def __init__(self, fails: int) -> None:
        super().__init__()
        self.fails = fails

    async def snapshot(self) -> dict[str, Any]:
        if self.fails:
            self.fails -= 1
            raise RuntimeError("Execution context was destroyed")
        return await super().snapshot()


def test_a_page_that_navigates_while_read_is_read_again(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(browser_agent.asyncio, "sleep", _no_wait)
    result = run(FlakySession(fails=1), FakeModel(act(action="done", answer="ok")))
    assert result["answer"] == "ok" and result["finished"] is True


def test_a_page_that_cannot_be_read_still_answers(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(browser_agent.asyncio, "sleep", _no_wait)
    result = run(FlakySession(fails=10), FakeModel('{"answer": "No sé."}'))
    assert result["stopped"] == "No pude leer la página." and result["answer"] == "No sé. (No pude leer la página.)"


async def _no_wait(_seconds: float) -> None:
    return None


def test_the_browser_hands_corpus_lists_exactly_the_agent_actions() -> None:
    # El machete va primero en el prompt del navegador: el 4/11 seguía diciendo «SOLO estas seis»
    # y que `key` no existía, un día después de sumar `search` y `press`.
    corpus = (_REPO / "corpora" / "toolcalling_browser_corpus.md").read_text("utf-8")
    lines = corpus.splitlines()
    heading = next((line for line in lines if line.startswith("## Acciones")), None)
    assert heading is not None, "el corpus perdió la sección «## Acciones»"
    listed = lines[lines.index(heading) + 2]
    assert tuple(word.strip("`") for word in listed.split()) == browser_agent._ACTIONS
    # La cuenta en palabras es lo que se quedó viejo la vez pasada.
    words = {6: "seis", 7: "siete", 8: "ocho", 9: "nueve", 10: "diez", 11: "once", 12: "doce"}
    assert len(browser_agent._ACTIONS) in words, "sumá la cantidad en palabras a este test"
    count = words[len(browser_agent._ACTIONS)]
    assert heading == f"## Acciones — SOLO estas {count}"
    for key in browser_agent._KEYS:
        assert f"`{key}`" in corpus


def test_the_agent_prompt_offers_exactly_its_actions() -> None:
    offered = browser_agent._SYSTEM.split('"action":"', 1)[1].split('"', 1)[0]
    assert tuple(offered.split("|")) == browser_agent._ACTIONS


def _larga() -> str:
    """Una documentación de ~3 tramos con un dato en cada uno."""
    from daimon_host.browser_agent import READ_CHARS

    relleno = "texto de relleno. " * (READ_CHARS // 18)
    return f"DATO-UNO {relleno}DATO-DOS {relleno}DATO-TRES fin"


def test_read_trae_el_texto_entero_por_tramos_en_vez_de_scroll() -> None:
    # 15/11: investigando, 10 de 12 temas se quedaron sin pasos haciendo scroll (el árbol sólo
    # trae lo que está en pantalla). `read` devuelve el texto de la página en tramos.
    session = FakeSession()
    session.page["long"] = _larga()
    model = FakeModel(act(action="read"), act(action="read", page=2), act(action="done", answer="ok"))
    run(session, model)
    primero, segundo = model.prompt(1), model.prompt(2)
    assert "tramo 1 de 3" in primero and "DATO-UNO" in primero and "DATO-DOS" not in primero
    assert "tramo 2 de 3" in segundo and "DATO-DOS" in segundo and "DATO-UNO" not in segundo
    # Leer no mueve la página: no se le dice que «no cambió» como si la acción no hubiera servido.
    assert "no cambió" not in segundo
    assert ("read", None) in session.calls


def test_un_tramo_que_no_existe_lo_dice() -> None:
    session = FakeSession()
    session.page["long"] = "corto"
    model = FakeModel(act(action="read", page=5), act(action="done", answer="ok"))
    run(session, model)
    assert "tiene 1 tramo" in model.prompt(1)


def test_lo_anotado_queda_y_llega_a_la_respuesta_final() -> None:
    # Lo leído se va en el paso siguiente; lo anotado en `notes` queda en cada pedido y, si se
    # acaban los pasos, la respuesta final sale con eso.
    session = FakeSession()
    model = FakeModel(
        act(action="read", notes="SWE-agent: 100 líneas por vista (arxiv.org/abs/2405.15793)"),
        act(action="scroll", dy=400),
        '{"answer": "con lo anotado"}',
    )
    result = run(session, model, max_steps=2)
    assert "100 líneas por vista" in model.prompt(1)
    assert "100 líneas por vista" in model.prompt(2)  # el pedido de la respuesta final
    assert result["notes"] == ["SWE-agent: 100 líneas por vista (arxiv.org/abs/2405.15793)"]
