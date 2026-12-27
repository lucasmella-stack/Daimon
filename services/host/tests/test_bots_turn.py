"""Un turno de bot contra un proveedor de mentira: qué guarda, qué manda y cómo falla."""

from __future__ import annotations

import asyncio
import json
from datetime import UTC, datetime

import httpx
import pytest
from test_bots_mail_tools import FakeMailBox, mensaje

from daimon_host.agents.openai_agent import ANSWER_TOOL
from daimon_host.bots import turn as turn_module
from daimon_host.bots.jobs import JobStore
from daimon_host.bots.mail_tools import MARCA_CORREO, NOMBRES_CORREO, CuentaNoDisponible
from daimon_host.bots.store import CREATOR_THREAD, BotNotFound, BotStore
from daimon_host.bots.tools import CALCULAR, HISTORIAL
from daimon_host.bots.turn import (
    BOTS_MODEL_SETTING,
    BotArchived,
    BotTurns,
    InvalidTurn,
    NothingToRetry,
    ThreadBusy,
)
from daimon_host.mail.google import NeedsReconnect


class FakeMemory:
    def __init__(self, recalled: list[str] | None = None, *, scope: str = "pc/lucasmella-stack/daimon-main") -> None:
        self.recalled = recalled or []
        self.scope = scope
        self.recalls: list[dict] = []
        self.saved: list[dict] = []

    def recall_hits(self, query: str, limit: int = 5, *, private: bool = False) -> list[dict]:
        self.recalls.append({"query": query, "private": private})
        return [{"text": text, "scope": self.scope, "via": "semantic", "layer": "memory"} for text in self.recalled]

    def remember_async(self, title: str, content: str, *, scope: str | None = None) -> None:
        self.saved.append({"title": title, "content": content, "scope": scope})


class FakeCloud:
    provider = "deepseek"
    base_url = "http://nube.test/v1"
    model = "deepseek-flash"
    api_key = "k"
    max_tokens_param = "max_tokens"
    extra_body = None


class FakeConnections:
    def __init__(self, cloud: FakeCloud | None = None) -> None:
        self._cloud = cloud

    def active_cloud_config(self) -> FakeCloud | None:
        return self._cloud


def _sse(*chunks: dict) -> bytes:
    return ("".join(f"data: {json.dumps(c)}\n\n" for c in chunks) + "data: [DONE]\n\n").encode()


def _say(text: str) -> bytes:
    return _sse(
        {"choices": [{"delta": {"content": text}}], "model": "m"}, {"choices": [{"delta": {}, "finish_reason": "stop"}]}
    )


def _use(name: str, args: dict) -> bytes:
    call = {"index": 0, "id": "c1", "type": "function", "function": {"name": name, "arguments": json.dumps(args)}}
    return _sse(
        {"choices": [{"delta": {"tool_calls": [call]}}]},
        {"choices": [{"delta": {}, "finish_reason": "tool_calls"}]},
    )


class Provider:
    """Proveedor de mentira: contesta en orden y guarda cada pedido con su destino."""

    def __init__(self, *bodies: bytes | httpx.Response) -> None:
        self.queue = list(bodies)
        self.sent: list[dict] = []
        self.urls: list[str] = []

    def transport(self) -> httpx.MockTransport:
        def handler(request: httpx.Request) -> httpx.Response:
            self.urls.append(str(request.url))
            self.sent.append(json.loads(request.content))
            body = self.queue.pop(0)
            if isinstance(body, httpx.Response):
                return body
            return httpx.Response(200, content=body)

        return httpx.MockTransport(handler)


@pytest.fixture
def store(tmp_path):
    return BotStore(tmp_path / "bots.db")


@pytest.fixture
def bot(store):
    return store.create_bot(name="Ecobot", mission="Cuidar las plantas.", eye_style="daimon", shell_color="crema")


def make(store, provider, *, memory=None, connections=None, should_remember=lambda user, reply: True):
    return BotTurns(
        store,
        connections=connections,
        memory=memory or FakeMemory(),
        transport=provider.transport(),
        should_remember=should_remember,
    )


def run(turns, thread_id, text="hola", **kwargs):
    events: list[dict] = []

    async def emit(event: dict) -> None:
        events.append(event)

    message = asyncio.run(turns.run(thread_id, text, emit, **kwargs))
    return message, events


def types(events: list[dict]) -> list[str]:
    return [event["type"] for event in events]


# --- el camino feliz --------------------------------------------------------


def test_un_turno_guarda_las_dos_partes_y_avisa(store, bot):
    provider = Provider(_say("Hola, soy Ecobot."))

    message, events = run(make(store, provider), bot["id"], "  ¿quién sos?  ")

    assert [(m["role"], m["content"], m["status"]) for m in store.list_messages(bot["id"])] == [
        ("user", "¿quién sos?", "ok"),
        ("assistant", "Hola, soy Ecobot.", "ok"),
    ]
    assert types(events) == ["user", "delta", "done"]
    assert events[-1]["message"] == message
    assert events[-1]["model"] == "m"
    assert message["content"] == "Hola, soy Ecobot."


def test_el_bot_se_presenta_con_su_nombre_y_su_mision_sin_sos(store, bot):
    provider = Provider(_say("ok"))

    run(make(store, provider), bot["id"])

    system = provider.sent[0]["messages"][0]["content"]
    assert "llamado Ecobot" in system
    assert "Cuidar las plantas." in system
    assert "Sos " not in system
    # Con el modelo local, además elige entre ellas y `responder` (ver `answer_tool`).
    assert [t["function"]["name"] for t in provider.sent[0]["tools"]] == [
        "editar_bot",
        *HISTORIAL,
        CALCULAR,
        ANSWER_TOOL,
    ]
    assert provider.sent[0]["tool_choice"] == "required"


def test_el_bot_sabe_que_dia_y_que_hora_es_en_la_casa(store, bot):
    # Sin la fecha no puede programar "el jueves a las 9": se la pedía a la persona.
    provider = Provider(_say("ok"))
    ahora = datetime(2026, 11, 9, 20, 46, tzinfo=UTC)  # 21:46 en Madrid
    turns = BotTurns(
        store,
        connections=None,
        memory=FakeMemory(),
        transport=provider.transport(),
        now=lambda: ahora,
        tz="Europe/Madrid",
    )

    run(turns, bot["id"])
    run(turns, CREATOR_THREAD)

    assert len(provider.sent) == 2
    for sent in provider.sent:
        assert "Ahora es lunes 9 de noviembre de 2026, 21:46 (hora de la casa)." in sent["messages"][0]["content"]


def test_el_creador_conoce_los_bots_que_hay_y_solo_puede_crear(store, bot):
    provider = Provider(_say("ok"))

    run(make(store, provider), CREATOR_THREAD)

    system = provider.sent[0]["messages"][0]["content"]
    assert "llamado Mr. Bot Boss" in system
    assert "Ecobot" in system
    assert "Sos " not in system
    assert [t["function"]["name"] for t in provider.sent[0]["tools"]] == [
        "crear_bot",
        *HISTORIAL,
        CALCULAR,
        ANSWER_TOOL,
    ]


def test_el_historial_del_hilo_viaja_en_el_pedido(store, bot):
    provider = Provider(_say("uno"), _say("dos"))
    turns = make(store, provider)

    run(turns, bot["id"], "primero")
    run(turns, bot["id"], "segundo")

    assert [(m["role"], m["content"]) for m in provider.sent[1]["messages"][1:]] == [
        ("user", "primero"),
        ("assistant", "uno"),
        ("user", "segundo"),
    ]


# --- memoria ----------------------------------------------------------------


def test_en_local_entran_los_recuerdos_personales(store, bot):
    memory = FakeMemory(["Lucas tiene un ficus en el balcón."])
    provider = Provider(_say("ok"))

    run(make(store, provider, memory=memory), bot["id"], "¿qué planta tengo?")

    assert memory.recalls == [{"query": "¿qué planta tengo?", "private": True}]
    assert "Lucas tiene un ficus en el balcón." in provider.sent[0]["messages"][0]["content"]
    assert provider.urls[0].startswith("http://127.0.0.1") or "localhost" in provider.urls[0]


def test_en_nube_los_recuerdos_personales_quedan_afuera(store, bot):
    store.update_bot(bot["id"], model="cloud")
    memory = FakeMemory()
    provider = Provider(_say("ok"))

    run(make(store, provider, memory=memory, connections=FakeConnections(FakeCloud())), bot["id"])

    assert memory.recalls[0]["private"] is False
    assert provider.urls == ["http://nube.test/v1/chat/completions"]
    assert provider.sent[0]["model"] == "deepseek-flash"


def test_cada_hilo_guarda_en_su_ambito(store, bot):
    memory = FakeMemory()
    provider = Provider(_say("Regalas los jueves."), _say("Listo."))
    turns = make(store, provider, memory=memory)

    run(turns, bot["id"], "¿cuándo riego?")
    run(turns, CREATOR_THREAD, "quiero un bot de correo")

    # En local, lo dicho se guarda dentro de lo personal: no sale aunque el bot pase a la nube.
    assert [s["scope"] for s in memory.saved] == [f"personal/daimon/bot/{bot['id']}", "personal/daimon/bots"]
    assert memory.saved[0]["content"] == "Usuario: ¿cuándo riego?\nEcobot: Regalas los jueves."
    assert memory.saved[1]["content"].endswith("Mr. Bot Boss: Listo.")


def test_lo_que_no_vale_la_pena_no_se_guarda(store, bot):
    memory = FakeMemory()
    provider = Provider(_say("Hola."))

    run(make(store, provider, memory=memory, should_remember=lambda user, reply: False), bot["id"], "hola")

    assert memory.saved == []


def test_sin_recuerdos_el_turno_responde_igual(store, bot):
    provider = Provider(_say("Acá estoy."))

    message, _events = run(make(store, provider, memory=FakeMemory([])), bot["id"])

    assert message["status"] == "ok"
    assert "Datos que recordás" not in provider.sent[0]["messages"][0]["content"]


# --- herramientas -----------------------------------------------------------


def test_el_creador_prepara_una_ficha_y_no_crea_el_bot(store):
    provider = Provider(
        _use("crear_bot", {"nombre": "Inbox Keeper", "mision": "Revisar el correo."}),
        _say("Te preparé la ficha de Inbox Keeper; confirmala."),
    )

    message, events = run(make(store, provider), CREATOR_THREAD, "haceme un bot para el correo")

    assert types(events) == ["user", "step", "draft", "delta", "done"]
    assert events[1] == {"type": "step", "tool": "crear_bot"}
    draft = events[2]["draft"]
    assert (draft["name"], draft["status"]) == ("Inbox Keeper", "pending")
    assert store.list_bots(include_archived=True) == []
    assert [d["id"] for d in store.list_drafts()] == [draft["id"]]
    assert message["steps"] == [
        {"tool": "crear_bot", "args": {"nombre": "Inbox Keeper", "mision": "Revisar el correo."}}
    ]


def test_un_bot_se_cambia_la_carcasa_y_la_pantalla_se_entera(store, bot):
    provider = Provider(_use("editar_bot", {"carcasa": "rojo"}), _say("Listo, ahora soy rojo."))

    _message, events = run(make(store, provider), bot["id"], "ponete rojo")

    assert types(events) == ["user", "step", "bot", "delta", "done"]
    assert events[2]["bot"]["shell_color"] == "rojo"
    assert store.get_bot(bot["id"])["shell_color"] == "rojo"


# --- fallas -----------------------------------------------------------------


def test_si_el_proveedor_falla_el_pedido_queda_y_el_turno_se_marca(store, bot):
    provider = Provider(httpx.Response(500, text="sin saldo"))

    message, events = run(make(store, provider), bot["id"], "¿estás?")

    stored = store.list_messages(bot["id"])
    assert [(m["role"], m["status"]) for m in stored] == [("user", "ok"), ("assistant", "failed")]
    assert "500" in stored[1]["error"] and "sin saldo" in stored[1]["error"]
    assert types(events) == ["user", "error"]
    assert events[-1]["message"] == message == stored[1]


def test_reintentar_no_duplica_el_pedido(store, bot):
    provider = Provider(httpx.Response(500, text="boom"), _say("Ahora sí."))
    turns = make(store, provider)
    run(turns, bot["id"], "¿estás?")

    message, events = run(turns, bot["id"], None, retry=True)

    assert [(m["role"], m["content"], m["status"]) for m in store.list_messages(bot["id"])] == [
        ("user", "¿estás?", "ok"),
        ("assistant", "", "retried"),
        ("assistant", "Ahora sí.", "ok"),
    ]
    assert message["content"] == "Ahora sí."
    assert types(events) == ["user", "delta", "done"]
    # El pedido reintentado lleva la pregunta una sola vez.
    assert [m["content"] for m in provider.sent[1]["messages"][1:]] == ["¿estás?"]


def test_reintentar_sin_nada_que_reintentar_falla(store, bot):
    turns = make(store, Provider(_say("ok")))
    run(turns, bot["id"])

    with pytest.raises(NothingToRetry):
        run(turns, bot["id"], None, retry=True)


def test_nube_sin_conexion_falla_y_no_llama_al_local(store, bot):
    store.update_bot(bot["id"], model="cloud")
    provider = Provider(_say("no debería"))

    message, _events = run(make(store, provider, connections=FakeConnections(None)), bot["id"])

    assert message["status"] == "failed"
    assert "conexión" in message["error"]
    assert provider.sent == []


def test_una_ficha_de_un_turno_que_fallo_se_descarta(store):
    provider = Provider(
        _use("crear_bot", {"nombre": "Inbox Keeper", "mision": "Revisar el correo."}),
        httpx.Response(500, text="boom"),
    )

    message, events = run(make(store, provider), CREATOR_THREAD, "haceme un bot para el correo")

    assert message["status"] == "failed"
    assert types(events) == ["user", "step", "draft", "error"]
    assert store.list_drafts() == []
    assert [d["status"] for d in store.list_drafts(status=None)] == ["discarded"]


# --- lo que no puede empezar -------------------------------------------------


def test_un_hilo_ocupado_rechaza_el_segundo_turno(store, bot):
    async def scenario():
        gate = asyncio.Event()
        started = asyncio.Event()

        async def slow(request: httpx.Request) -> httpx.Response:
            started.set()
            await gate.wait()
            return httpx.Response(200, content=_say("Listo."))

        turns = BotTurns(store, connections=None, memory=FakeMemory(), transport=httpx.MockTransport(slow))

        async def emit(_event: dict) -> None:
            return None

        first = asyncio.create_task(turns.run(bot["id"], "uno", emit))
        await started.wait()
        with pytest.raises(ThreadBusy):
            await turns.run(bot["id"], "dos", emit)
        gate.set()
        await first
        # Terminado el primero, el hilo vuelve a estar libre.
        turns.check(bot["id"], text="tres", retry=False)

    asyncio.run(scenario())
    assert [m["content"] for m in store.list_messages(bot["id"])] == ["uno", "Listo."]


def test_un_turno_que_falla_tambien_libera_el_hilo(store, bot):
    turns = make(store, Provider(httpx.Response(500, text="boom")))
    run(turns, bot["id"])

    turns.check(bot["id"], text="otra", retry=False)


@pytest.mark.parametrize("text", ["", "   ", "x" * 8001])
def test_un_mensaje_vacio_o_enorme_no_empieza(store, bot, text):
    turns = make(store, Provider())

    with pytest.raises(InvalidTurn):
        run(turns, bot["id"], text)
    assert store.list_messages(bot["id"]) == []


def test_un_hilo_que_no_existe_no_empieza(store):
    with pytest.raises(BotNotFound):
        run(make(store, Provider()), "bot_inventado")


def test_a_un_bot_archivado_no_se_le_escribe(store, bot):
    store.set_archived(bot["id"], True)

    with pytest.raises(BotArchived):
        run(make(store, Provider()), bot["id"])
    assert store.list_messages(bot["id"]) == []


# --- el historial tiene un presupuesto ----------------------------------------


def test_un_hilo_largo_manda_solo_lo_mas_reciente_que_entra(store, bot):
    """Sin tope, una charla larga desborda el contexto del modelo y el turno falla."""
    from daimon_host.bots.turn import MAX_HISTORY_CHARS

    for index in range(30):
        store.add_message(bot["id"], role="user", content=f"pregunta {index} " + "x" * 2000)
        store.add_message(bot["id"], role="assistant", content=f"respuesta {index} " + "y" * 2000)
    provider = Provider(_say("ok"))

    run(make(store, provider), bot["id"], "la última")

    sent = provider.sent[0]["messages"]
    history = sent[1:-1]
    assert sent[-1] == {"role": "user", "content": "la última"}
    assert 0 < sum(len(m["content"]) for m in history) <= MAX_HISTORY_CHARS
    # Lo que queda es lo más nuevo, en orden, y empieza por un mensaje de la persona.
    assert history[-1]["content"].startswith("respuesta 29 ")
    assert history[0]["role"] == "user"
    assert [m["role"] for m in history] == ["user", "assistant"] * (len(history) // 2)


def test_un_solo_mensaje_enorme_no_deja_al_modelo_sin_el_pedido(store, bot):
    from daimon_host.bots.turn import MAX_HISTORY_CHARS

    store.add_message(bot["id"], role="user", content="x" * (MAX_HISTORY_CHARS + 5000))
    store.add_message(bot["id"], role="assistant", content="y" * (MAX_HISTORY_CHARS + 5000))
    provider = Provider(_say("ok"))

    message, _events = run(make(store, provider), bot["id"], "¿seguís ahí?")

    assert message["status"] == "ok"
    assert [m["role"] for m in provider.sent[0]["messages"]] == ["system", "user"]


# --- lo que encontró la revisión -------------------------------------------------


def test_lo_que_se_contesto_con_recuerdos_personales_no_se_guarda_donde_la_nube_lo_lee(store, bot):
    """Un turno local puede usar lo personal; guardarlo en el ámbito común del bot lo sacaría de ahí.

    El ámbito común de un bot no es personal: un turno posterior en nube lo recuerda y
    lo manda al proveedor. Si la respuesta se armó con recuerdos personales, se guarda
    dentro de lo personal.
    """
    memory = FakeMemory(["Lucas vive en la calle Tal 123."], scope="personal/diario")
    provider = Provider(_say("Vivís en la calle Tal 123."))

    message, _events = run(make(store, provider, memory=memory), bot["id"], "¿dónde vivo?")

    assert message["status"] == "ok"
    assert "calle Tal 123" in provider.sent[0]["messages"][0]["content"]
    assert [s["scope"] for s in memory.saved] == [f"personal/daimon/bot/{bot['id']}"]


def test_en_nube_sin_recuerdos_personales_se_guarda_en_el_ámbito_común(store, bot):
    store.update_bot(bot["id"], model="cloud")
    memory = FakeMemory(["El ficus se riega los jueves."], scope="pc/plantas")
    provider = Provider(_say("Los jueves."))

    run(make(store, provider, memory=memory, connections=FakeConnections(FakeCloud())), bot["id"], "¿cuándo riego?")

    assert [s["scope"] for s in memory.saved] == [f"daimon/bot/{bot['id']}"]


def test_lo_dicho_en_local_no_viaja_a_la_nube_cuando_el_bot_cambia_de_modelo(store, bot, monkeypatch):
    """El hallazgo de la revisión: una clave dicha en local no puede volver como recuerdo en nube."""
    monkeypatch.delenv("DAIMON_MISMEM_PRIVATE_SCOPES", raising=False)
    memory = FakeMemory()
    turns = make(store, Provider(_say("Anotado."), _say("ok")), memory=memory, connections=FakeConnections(FakeCloud()))

    run(turns, bot["id"], "la clave del banco es 1234")
    saved_scope = memory.saved[0]["scope"]
    store.update_bot(bot["id"], model="cloud")

    from daimon_host.mismem_client import is_private_scope

    # Lo guardado es personal, y `recall_hits(private=False)` —el de un turno en nube— lo deja afuera.
    assert is_private_scope(saved_scope)


def test_sin_ámbitos_personales_lo_dicho_en_local_no_se_guarda(store, bot, monkeypatch):
    monkeypatch.setenv("DAIMON_MISMEM_PRIVATE_SCOPES", "")
    memory = FakeMemory()

    run(make(store, Provider(_say("Anotado.")), memory=memory), bot["id"], "la clave del banco es 1234")

    assert memory.saved == []


def test_si_la_ficha_ya_se_confirmo_y_el_turno_falla_el_fallo_igual_queda_escrito(store):
    """La persona puede confirmar la ficha apenas aparece, con el turno todavía corriendo."""

    class ConfirmsEarly(Provider):
        def transport(self) -> httpx.MockTransport:
            inner = super().transport()

            def handler(request: httpx.Request) -> httpx.Response:
                if self.sent:  # segundo pedido: la ficha ya existe y la persona la confirma
                    store.confirm_draft(store.list_drafts()[0]["id"])
                return inner.handler(request)

            return httpx.MockTransport(handler)

    provider = ConfirmsEarly(
        _use("crear_bot", {"nombre": "Inbox Keeper", "mision": "Revisar el correo."}),
        httpx.Response(500, text="boom"),
    )

    message, events = run(make(store, provider), CREATOR_THREAD, "haceme un bot para el correo")

    assert message["status"] == "failed"
    assert types(events)[-1] == "error"
    assert [(m["role"], m["status"]) for m in store.list_messages(CREATOR_THREAD)] == [
        ("user", "ok"),
        ("assistant", "failed"),
    ]
    # El bot confirmado sigue existiendo: lo que decidió la persona no se deshace.
    assert [b["name"] for b in store.list_bots()] == ["Inbox Keeper"]


def test_un_turno_cancelado_no_deja_fichas_colgadas(store):
    """Al apagar el host a mitad, la ficha a medio proponer se descarta: al reintentar habría dos."""

    async def scenario() -> None:
        started = asyncio.Event()
        calls = 0

        async def handler(request: httpx.Request) -> httpx.Response:
            nonlocal calls
            calls += 1
            if calls == 1:
                return httpx.Response(200, content=_use("crear_bot", {"nombre": "Vigía", "mision": "Mirar el correo."}))
            started.set()
            await asyncio.Event().wait()  # el cierre nunca llega
            raise AssertionError("inalcanzable")

        turns = BotTurns(
            store,
            connections=None,
            memory=FakeMemory(),
            transport=httpx.MockTransport(handler),
            should_remember=lambda user, reply: False,
        )

        async def emit(_event: dict) -> None:
            return None

        task = asyncio.create_task(turns.run(CREATOR_THREAD, "haceme un vigía", emit))
        # Con plazo: si el turno falla antes de llegar ahí, el test falla en vez de colgarse.
        await asyncio.wait_for(started.wait(), timeout=5)
        assert [d["status"] for d in store.list_drafts(status=None)] == ["pending"]
        task.cancel()
        with pytest.raises(asyncio.CancelledError):
            await task
        assert not turns.is_busy(CREATOR_THREAD)

    asyncio.run(scenario())
    assert [d["status"] for d in store.list_drafts(status=None)] == ["discarded"]
    # Quedó el pedido sin respuesta: se puede reintentar.
    assert store.last_failed_turn(CREATOR_THREAD)["failed"] is None


def test_cada_bot_piensa_con_su_modelo_y_el_creador_con_el_general(store, bot):
    """El modelo del bot manda en su hilo; el ajuste general es el del creador."""
    store.set_setting(BOTS_MODEL_SETTING, "cloud")
    provider = Provider(_say("local"), _say("nube"))
    turns = make(store, provider, connections=FakeConnections(FakeCloud()))

    run(turns, bot["id"])
    run(turns, CREATOR_THREAD)

    assert bot["model"] == "local"
    assert provider.urls[0] != "http://nube.test/v1/chat/completions"
    assert provider.urls[1] == "http://nube.test/v1/chat/completions"


def test_el_esfuerzo_del_bot_viaja_si_su_modelo_lo_tiene(store, bot):
    class Pro(FakeCloud):
        model = "deepseek-v4-pro"

    store.update_bot(bot["id"], model="cloud", effort="max")
    provider = Provider(_say("ok"), _say("ok"))
    turns = make(store, provider, connections=FakeConnections(Pro()))

    run(turns, bot["id"])
    store.update_bot(bot["id"], effort="minimal")
    run(turns, bot["id"])

    assert provider.sent[0]["reasoning_effort"] == "max"
    # Un esfuerzo que ese modelo no tiene no se manda: el pedido sale como siempre.
    assert "reasoning_effort" not in provider.sent[1]


# --- una foto en el mensaje ---------------------------------------------------

_PNG = "data:image/png;base64," + __import__("base64").b64encode(b"\x89PNG\r\n\x1a\n" + b"0" * 64).decode()


def test_la_foto_viaja_al_modelo_y_en_la_charla_queda_la_marca(store, bot):
    provider = Provider(_say("Es un ficus con sed."))

    run(make(store, provider), bot["id"], "¿qué le pasa?", image=_PNG)

    content = provider.sent[0]["messages"][-1]["content"]
    assert content == [
        {"type": "text", "text": "¿qué le pasa?"},
        {"type": "image_url", "image_url": {"url": _PNG}},
    ]
    stored = store.list_messages(bot["id"])[0]["content"]
    assert stored == "¿qué le pasa?\n📷 foto"
    assert "base64" not in json.dumps(store.list_messages(bot["id"]))


def _con_vista(store, provider, visto, **kwargs):
    """Turnos con la visión local de mentira: `visto` es lo que devuelve para una foto."""
    fotos: list[str] = []

    def mirar(image: str):
        fotos.append(image)
        return visto

    turns = BotTurns(
        store,
        connections=kwargs.get("connections"),
        memory=FakeMemory(),
        transport=provider.transport(),
        local_photo=mirar,
    )
    return turns, fotos


def test_con_modelo_local_que_no_ve_la_foto_llega_descrita(store, bot):
    # El que conversa en Daimon-O no ve: mandarle la imagen daba «image input is not supported».
    provider = Provider(_say("Es un ficus."))
    turns, fotos = _con_vista(store, provider, "[Descripción de la foto: un ficus con hojas caídas]")

    run(turns, bot["id"], "¿qué le pasa?", image=_PNG)

    content = provider.sent[0]["messages"][-1]["content"]
    assert content == "¿qué le pasa?\n\n[Descripción de la foto: un ficus con hojas caídas]"
    assert fotos == [_PNG] and "image_url" not in json.dumps(provider.sent[0])
    # En la charla queda la marca, igual que siempre.
    assert store.list_messages(bot["id"])[0]["content"] == "¿qué le pasa?\n📷 foto"


def test_una_foto_sola_descrita_lleva_igual_el_pedido(store, bot):
    provider = Provider(_say("Una planta."))
    turns, _ = _con_vista(store, provider, "[Descripción de la foto: una planta]")

    run(turns, bot["id"], "", image=_PNG)

    assert provider.sent[0]["messages"][-1]["content"] == "Mirá esta foto.\n\n[Descripción de la foto: una planta]"


def test_si_el_modelo_local_ve_la_foto_viaja_tal_cual(store, bot):
    provider = Provider(_say("Es un ficus."))
    turns, fotos = _con_vista(store, provider, None)

    run(turns, bot["id"], "¿qué le pasa?", image=_PNG)

    assert provider.sent[0]["messages"][-1]["content"][1] == {"type": "image_url", "image_url": {"url": _PNG}}
    assert fotos == [_PNG]


def test_en_nube_la_foto_no_pasa_por_la_vision_local(store, bot):
    store.update_bot(bot["id"], model="cloud")
    provider = Provider(_say("Es un ficus."))
    turns, fotos = _con_vista(store, provider, "[no debería usarse]", connections=FakeConnections(FakeCloud()))

    run(turns, bot["id"], "¿qué le pasa?", image=_PNG)

    assert fotos == []
    assert provider.sent[0]["messages"][-1]["content"][1]["type"] == "image_url"


def test_una_foto_sola_alcanza(store, bot):
    provider = Provider(_say("Una planta."))

    run(make(store, provider), bot["id"], "", image=_PNG)

    assert provider.sent[0]["messages"][-1]["content"][0] == {"type": "text", "text": "Mirá esta foto."}
    assert store.list_messages(bot["id"])[0]["content"] == "📷 foto"


@pytest.mark.parametrize(
    "image",
    [
        "data:image/gif;base64,R0lGODlh",
        "https://example.com/foto.png",
        "data:image/png;base64,no-es-base64!",
        "data:image/png;base64," + "A" * (11 * 1024 * 1024 + 8),  # ~8,25 MB decodificados
    ],
)
def test_una_foto_rara_o_enorme_no_empieza(store, bot, image):
    with pytest.raises(InvalidTurn):
        run(make(store, Provider()), bot["id"], "mirá", image=image)
    assert store.list_messages(bot["id"]) == []


def test_reintentar_una_foto_manda_la_marca(store, bot):
    provider = Provider(httpx.Response(500), _say("Ahora sí."))
    turns = make(store, provider)
    run(turns, bot["id"], "mirá", image=_PNG)

    run(turns, bot["id"], None, retry=True)

    assert provider.sent[-1]["messages"][-1]["content"] == "mirá\n📷 foto"


# --- correo del bot -----------------------------------------------------------


def _bot_con_cuenta(store, cuenta="ana@x.com"):
    return store.create_bot(name="Mailbot", mission="Ordenar el correo.", mail_account=cuenta)


def _con_correo(store, provider, box, *, memory=None, jobs=None):
    return BotTurns(
        store,
        connections=None,
        memory=memory or FakeMemory(),
        transport=provider.transport(),
        should_remember=lambda user, reply: True,
        jobs=jobs,
        mailbox_for=lambda thread_id, _cuenta=None: box,
    )


def _nombres(provider, indice=0):
    """Las herramientas del bot que se publicaron (sin `responder`, que es del modo del modelo local)."""
    return [t["function"]["name"] for t in provider.sent[indice]["tools"] if t["function"]["name"] != ANSWER_TOOL]


def test_el_correo_viaja_al_modelo_marcado_pero_no_se_guarda_en_la_charla(store):
    bot = _bot_con_cuenta(store)
    box = FakeMailBox()
    box.mensajes["m1"] = mensaje(body="CUERPO-SECRETO sobre la factura.")
    provider = Provider(_use("leer_correo", {"id": "m1"}), _say("Leí la factura."))
    memory = FakeMemory()

    run(_con_correo(store, provider, box, memory=memory), bot["id"], "¿qué dice el correo m1?")

    herramienta = [m["content"] for m in provider.sent[1]["messages"] if m["role"] == "tool"][0]
    assert "CUERPO-SECRETO" in herramienta
    assert herramienta.startswith(f"<{MARCA_CORREO}>")
    mensajes = store.list_messages(bot["id"])
    assert [m["steps"] for m in mensajes if m["role"] == "assistant"] == [[{"tool": "leer_correo", "args": {}}]]
    assert all("CUERPO-SECRETO" not in m["content"] for m in mensajes)
    assert all("CUERPO-SECRETO" not in s["content"] for s in memory.saved)


def test_la_nota_de_una_accion_queda_en_la_charla_y_el_modelo_no_la_lee(store):
    bot = _bot_con_cuenta(store)
    box = FakeMailBox()
    provider = Provider(
        _use("ordenar_correos", {"ids": ["m1"], "accion": "archivar"}),
        _say("Listo, archivado."),
        _say("Dale."),
    )
    turns = _con_correo(store, provider, box)

    run(turns, bot["id"], "archivalo")
    eventos = [m["content"] for m in store.list_messages(bot["id"]) if m["role"] == "event"]
    assert eventos == ["📦 Archivé 1 correo."]

    run(turns, bot["id"], "gracias")
    assert "Archivé" not in json.dumps(provider.sent[2]["messages"], ensure_ascii=False)


def test_si_se_corta_la_cuenta_en_medio_del_turno_avisa_y_no_insiste(store):
    bot = _bot_con_cuenta(store)
    box = FakeMailBox()
    box.fallos["search"] = NeedsReconnect("Hay que volver a conectar la cuenta.")
    provider = Provider(
        _use("buscar_correo", {"consulta": "a"}),
        _use("buscar_correo", {"consulta": "b"}),
        _say("No puedo leer el correo: hay que volver a conectarlo en Correo."),
    )

    message, _ = run(_con_correo(store, provider, box), bot["id"], "mirá el correo")

    assert message["status"] == "ok"
    assert [nombre for nombre, _ in box.llamadas] == ["search"]
    herramientas = [m["content"] for m in provider.sent[2]["messages"] if m["role"] == "tool"]
    assert herramientas[0].startswith("Error:") and "volver a conectar" in herramientas[0]
    assert "no vuelvas" in herramientas[1]


def test_sin_cuenta_el_turno_no_tiene_correo_y_el_sistema_lo_dice(store, bot):
    provider = Provider(_say("ok"))
    turns = BotTurns(
        store,
        connections=None,
        memory=FakeMemory(),
        transport=provider.transport(),
        mailbox_for=lambda thread_id, _cuenta=None: None,
    )

    run(turns, bot["id"])

    assert "No tenés ninguna cuenta de correo conectada" in provider.sent[0]["messages"][0]["content"]
    assert not set(NOMBRES_CORREO) & set(_nombres(provider))


def _caida(motivo):
    def buzon(_thread_id, _cuenta=None):
        raise CuentaNoDisponible(motivo)

    return buzon


def test_con_cuenta_caida_el_sistema_pide_reconectarla(store):
    bot = _bot_con_cuenta(store)
    provider = Provider(_say("ok"))
    turns = BotTurns(
        store,
        connections=None,
        memory=FakeMemory(),
        transport=provider.transport(),
        mailbox_for=_caida("reconectar"),
    )

    run(turns, bot["id"])

    system = provider.sent[0]["messages"][0]["content"]
    assert "ana@x.com" in system and "necesita volver a conectarse" in system
    assert not set(NOMBRES_CORREO) & set(_nombres(provider))


def test_con_varias_cuentas_lee_cada_una_y_nombra_la_que_esta_caida(store):
    bot = store.create_bot(
        name="Inbox", mission="Ordenar el correo.", mail_accounts=["ana@gmail.com", "yo@outlook.com"]
    )
    gmail, outlook = FakeMailBox(), FakeMailBox()
    gmail.mensajes["g1"] = mensaje(body="DE-GMAIL")
    pedidas: list[str | None] = []

    def abrir(_thread_id, cuenta=None):
        pedidas.append(cuenta)
        if cuenta == "yo@outlook.com":
            raise CuentaNoDisponible("reconectar")
        return gmail

    provider = Provider(
        _use("leer_correo", {"id": "g1", "cuenta": "ana@gmail.com"}),
        _use("buscar_correo", {"consulta": "x", "cuenta": "yo@outlook.com"}),
        _say("Listo."),
    )
    turns = BotTurns(store, connections=None, memory=FakeMemory(), transport=provider.transport(), mailbox_for=abrir)

    run(turns, bot["id"], "revisá el correo")

    assert pedidas == ["ana@gmail.com", "yo@outlook.com"]
    system = provider.sent[0]["messages"][0]["content"]
    assert "ana@gmail.com, yo@outlook.com" in system
    assert "La cuenta yo@outlook.com necesita volver a conectarse" in system
    herramientas = [m["content"] for m in provider.sent[2]["messages"] if m["role"] == "tool"]
    assert "DE-GMAIL" in herramientas[0]
    # La caída no se abre: el modelo recibe que no es una de las que tiene abiertas.
    assert herramientas[1].startswith("Error:") and outlook.nombres() == []


def test_con_cuenta_el_sistema_dice_que_no_puede_mandar_y_marca_el_correo(store):
    bot = _bot_con_cuenta(store)
    provider = Provider(_say("ok"))

    run(_con_correo(store, provider, FakeMailBox()), bot["id"])

    system = provider.sent[0]["messages"][0]["content"]
    assert "Tu cuenta de correo es ana@x.com" in system
    assert "mandar correo" in system and "no podés" in system
    assert f"<{MARCA_CORREO}>" in system
    # Sin proponente en este turno no se ofrece proponer_envio: el resto del correo sí.
    assert set(NOMBRES_CORREO) - {"proponer_envio"} <= set(_nombres(provider))
    assert not [n for n in _nombres(provider) if "enviar" in n or "desuscrib" in n]


def test_una_tarea_programada_tambien_tiene_las_herramientas_de_correo(store):
    bot = _bot_con_cuenta(store)
    # La programada no transmite: la respuesta es un JSON entero, como en el reloj.
    silencio = httpx.Response(
        200, json={"choices": [{"message": {"role": "assistant", "content": "NADA"}}], "model": "m"}
    )
    provider = Provider(silencio)
    turns = _con_correo(store, provider, FakeMailBox(), jobs=JobStore(store))

    reply = asyncio.run(turns.run_scheduled({"bot_id": bot["id"], "text": "Revisá el correo"}))

    assert reply is None
    assert _nombres(provider) == [
        "ver_programadas",
        *HISTORIAL,
        CALCULAR,
        *(n for n in NOMBRES_CORREO if n != "proponer_envio"),
    ]


def test_el_creador_no_recibe_correo_aunque_haya_buzon(store):
    provider = Provider(_say("ok"))

    run(_con_correo(store, provider, FakeMailBox()), CREATOR_THREAD)

    assert _nombres(provider) == ["crear_bot", *HISTORIAL, CALCULAR]


# --- fix round 1 --------------------------------------------------------------


def _silencio():
    return httpx.Response(200, json={"choices": [{"message": {"role": "assistant", "content": "NADA"}}], "model": "m"})


def test_una_respuesta_que_cita_un_correo_no_se_recuerda(store):
    bot = _bot_con_cuenta(store)
    box = FakeMailBox()
    box.mensajes["m1"] = mensaje(body="El monto es 500 dólares.")
    provider = Provider(_use("leer_correo", {"id": "m1"}), _say("Dice que el monto es 500 dólares."))
    memory = FakeMemory()

    message, _ = run(_con_correo(store, provider, box, memory=memory), bot["id"], "¿qué monto?")

    assert message["content"] == "Dice que el monto es 500 dólares."
    assert memory.saved == []


def test_un_turno_con_correo_sin_usarlo_sigue_recordando(store):
    bot = _bot_con_cuenta(store)
    memory = FakeMemory()

    run(_con_correo(store, Provider(_say("Hola.")), FakeMailBox(), memory=memory), bot["id"], "hola")

    assert len(memory.saved) == 1


def test_con_cuenta_el_bot_tiene_16_pasos_y_el_resto_6(store):
    bot = _bot_con_cuenta(store)
    provider = Provider(*[_use("buscar_correo", {"consulta": f"q{i}"}) for i in range(8)], _say("Listo."))

    message, _ = run(_con_correo(store, provider, FakeMailBox()), bot["id"], "buscá")

    assert message["content"] == "Listo."
    assert turn_module.MAX_STEPS_CORREO == 16
    assert turn_module.MAX_STEPS == 6


def test_si_se_acaban_los_pasos_con_correo_lo_dice(store):
    bot = _bot_con_cuenta(store)
    pasos = [_use("buscar_correo", {"consulta": f"q{i}"}) for i in range(turn_module.MAX_STEPS_CORREO)]
    provider = Provider(*pasos, _say("Hasta acá vi tres correos."))

    message, _ = run(_con_correo(store, provider, FakeMailBox()), bot["id"], "buscá todo")

    assert message["content"].startswith("Hasta acá vi tres correos.")
    assert "Puede que no haya terminado todo: llegué al límite de pasos." in message["content"]


def _resultado_que_ve_el_modelo(store, box, herramienta, args):
    bot = _bot_con_cuenta(store)
    provider = Provider(_use(herramienta, args), _say("ok"))
    run(_con_correo(store, provider, box), bot["id"], "mirá")
    return next(m["content"] for m in provider.sent[1]["messages"] if m["role"] == "tool")


def test_un_hilo_enorme_llega_al_modelo_con_la_marca_cerrada(store):
    box = FakeMailBox()
    box.hilos["t1"] = [mensaje(id=f"m{i}", body="b" * 6_000) for i in range(4)]

    salida = _resultado_que_ve_el_modelo(store, box, "leer_hilo", {"id": "t1"})

    assert len(salida) <= 7_500
    assert salida.endswith(f"</{MARCA_CORREO}>")


def test_quince_resultados_largos_llegan_al_modelo_con_la_marca_cerrada(store):
    box = FakeMailBox()
    box.busqueda = [
        mensaje(id=f"m{i:015d}", subject="s" * 400, snippet="n" * 400, **{"from": "f" * 300}) for i in range(15)
    ]

    salida = _resultado_que_ve_el_modelo(store, box, "buscar_correo", {"consulta": "x", "limite": 15})

    assert len(salida) <= 7_500
    assert salida.endswith(f"</{MARCA_CORREO}>")
    assert all(f"m{i:015d}" in salida for i in range(15))


def test_un_correo_con_muchos_adjuntos_llega_al_modelo_con_la_marca_cerrada(store):
    box = FakeMailBox()
    adjuntos = [{"id": f"a{i}", "name": "n" * 150 + ".pdf", "mime": "application/pdf", "size": 1} for i in range(60)]
    box.mensajes["m1"] = mensaje(attachments=adjuntos, body="b" * 6_000)

    salida = _resultado_que_ve_el_modelo(store, box, "leer_correo", {"id": "m1"})

    assert len(salida) <= 7_500
    assert salida.endswith(f"</{MARCA_CORREO}>")


def test_una_programada_que_pasa_el_tiempo_deja_un_motivo_legible(store, monkeypatch):
    bot = _bot_con_cuenta(store)

    async def lenta(**_kwargs):
        await asyncio.sleep(1)

    monkeypatch.setattr(turn_module, "run_tool_agent", lenta)
    monkeypatch.setattr(turn_module, "SCHEDULED_TIMEOUT_CORREO_S", 0.05)
    turns = _con_correo(store, Provider(), FakeMailBox(), jobs=JobStore(store))

    with pytest.raises(RuntimeError) as exc:
        asyncio.run(turns.run_scheduled({"bot_id": bot["id"], "text": "Revisá"}))

    assert "se cortó" in str(exc.value)


def test_el_plazo_de_una_programada_con_correo_es_de_10_minutos():
    assert turn_module.SCHEDULED_TIMEOUT_CORREO_S == 600
    assert turn_module.SCHEDULED_TIMEOUT_S == 120


def test_la_cuenta_caida_en_medio_del_turno_termina_con_el_aviso(store):
    bot = _bot_con_cuenta(store)
    box = FakeMailBox()
    box.fallos["search"] = NeedsReconnect("Hay que volver a conectar la cuenta.")
    provider = Provider(*[_use("buscar_correo", {"consulta": "a"}) for _ in range(5)])

    message, events = run(_con_correo(store, provider, box), bot["id"], "mirá el correo")

    assert message["status"] == "ok"
    assert "volver a conectar" in message["content"]
    assert [nombre for nombre, _ in box.llamadas] == ["search"]
    assert types(events)[-1] == "done"


def test_con_cuenta_y_razon_desconocida_no_dice_que_hay_que_reconectar(store):
    bot = _bot_con_cuenta(store)
    provider = Provider(_say("ok"))
    turns = BotTurns(
        store,
        connections=None,
        memory=FakeMemory(),
        transport=provider.transport(),
        mailbox_for=lambda _thread_id, _cuenta=None: None,
    )

    run(turns, bot["id"])

    system = provider.sent[0]["messages"][0]["content"]
    assert "el correo no está disponible ahora" in system
    assert "volver a conectarse" not in system


def test_una_programada_sin_correo_conectado_deja_una_nota_por_dia(store):
    bot = _bot_con_cuenta(store)
    provider = Provider(_silencio(), _silencio())
    turns = BotTurns(
        store,
        connections=None,
        memory=FakeMemory(),
        transport=provider.transport(),
        jobs=JobStore(store),
        mailbox_for=_caida("reconectar"),
    )
    job = {"bot_id": bot["id"], "text": "Revisá el correo"}

    asyncio.run(turns.run_scheduled(job))
    asyncio.run(turns.run_scheduled(job))

    notas = [
        m for m in store.list_messages(bot["id"]) if m["role"] == "event" and "volver a conectarse" in m["content"]
    ]
    assert len(notas) == 1
    assert len(provider.sent) == 2


def test_una_programada_de_un_bot_sin_cuenta_no_deja_nota(store, bot):
    provider = Provider(_silencio())
    turns = BotTurns(
        store,
        connections=None,
        memory=FakeMemory(),
        transport=provider.transport(),
        jobs=JobStore(store),
        mailbox_for=lambda _thread_id, _cuenta=None: None,
    )

    asyncio.run(turns.run_scheduled({"bot_id": bot["id"], "text": "Revisá"}))

    assert [m for m in store.list_messages(bot["id"]) if m["role"] == "event"] == []


def test_una_programada_que_usa_correo_no_se_recuerda(store):
    bot = _bot_con_cuenta(store)
    box = FakeMailBox()
    box.mensajes["m1"] = mensaje(body="El monto es 500 dólares.")
    provider = Provider(
        httpx.Response(
            200,
            json={
                "choices": [
                    {
                        "message": {
                            "role": "assistant",
                            "tool_calls": [
                                {
                                    "id": "c1",
                                    "type": "function",
                                    "function": {"name": "leer_correo", "arguments": json.dumps({"id": "m1"})},
                                }
                            ],
                        }
                    }
                ],
                "model": "m",
            },
        ),
        httpx.Response(
            200,
            json={"choices": [{"message": {"role": "assistant", "content": "El monto es 500 dólares."}}], "model": "m"},
        ),
    )
    memory = FakeMemory()
    turns = BotTurns(
        store,
        connections=None,
        memory=memory,
        transport=provider.transport(),
        should_remember=lambda user, reply: True,
        jobs=JobStore(store),
        mailbox_for=lambda _thread_id, _cuenta=None: box,
    )

    reply = asyncio.run(turns.run_scheduled({"bot_id": bot["id"], "text": "Revisá el monto"}))

    assert reply["content"] == "El monto es 500 dólares."
    assert memory.saved == []


def test_un_bucle_de_otra_herramienta_no_se_disfraza_de_cuenta_caida(store):
    bot = _bot_con_cuenta(store)
    box = FakeMailBox()
    box.fallos["search"] = NeedsReconnect("Hay que volver a conectar la cuenta.")
    provider = Provider(
        _use("buscar_correo", {"consulta": "a"}),
        *[_use("herramienta_inventada", {}) for _ in range(5)],
    )

    message, _ = run(_con_correo(store, provider, box), bot["id"], "mirá")

    assert message["status"] == "failed"
    assert "herramienta_inventada" in message["error"]


def test_si_mailbox_for_falla_y_el_bot_no_tiene_cuenta_no_hay_estado_de_correo_ni_nota(store, bot):
    def roto(_thread_id, _cuenta=None):
        raise RuntimeError("bóveda rota")

    provider = Provider(_silencio())
    turns = BotTurns(
        store,
        connections=None,
        memory=FakeMemory(),
        transport=provider.transport(),
        jobs=JobStore(store),
        mailbox_for=roto,
    )

    asyncio.run(turns.run_scheduled({"bot_id": bot["id"], "text": "Revisá"}))

    assert "No tenés ninguna cuenta de correo" in provider.sent[0]["messages"][0]["content"]
    assert [m for m in store.list_messages(bot["id"]) if m["role"] == "event"] == []


def test_si_mailbox_for_falla_y_el_bot_tiene_cuenta_dice_que_no_esta_disponible(store):
    bot = _bot_con_cuenta(store)

    def roto(_thread_id, _cuenta=None):
        raise RuntimeError("bóveda rota")

    provider = Provider(_say("ok"))
    turns = BotTurns(
        store,
        connections=None,
        memory=FakeMemory(),
        transport=provider.transport(),
        mailbox_for=roto,
    )

    run(turns, bot["id"])

    assert "el correo no está disponible ahora" in provider.sent[0]["messages"][0]["content"]


# --- el modelo sabe qué herramientas ya corrieron ------------------------------

_NOTA_HECHAS = (
    "[Herramientas usadas en este turno: buscar_correo, ordenar_correos. "
    "Ya están hechas; no las repitas salvo que te lo pidan.]"
)


def test_el_historial_avisa_que_las_herramientas_de_correo_ya_corrieron(store):
    bot = _bot_con_cuenta(store)
    store.add_message(bot["id"], role="user", content="buscá la factura y archivala")
    store.add_message(
        bot["id"],
        role="assistant",
        content="Encontré dos y archivé una.",
        steps=[{"tool": "buscar_correo", "args": {}}, {"tool": "ordenar_correos", "args": {}}],
    )
    provider = Provider(_say("ok"))

    run(_con_correo(store, provider, FakeMailBox()), bot["id"], "¿y la otra?")

    sent = provider.sent[0]["messages"]
    assistant = [m for m in sent if m["role"] == "assistant"]
    assert assistant == [{"role": "assistant", "content": f"Encontré dos y archivé una.\n{_NOTA_HECHAS}"}]
    # Sólo nombres: ni argumentos ni resultados llegan al modelo en la nota.
    assert "consulta" not in json.dumps(sent, ensure_ascii=False)


def test_la_nota_no_se_guarda_en_la_charla_ni_sale_en_pantalla(store):
    bot = _bot_con_cuenta(store)
    store.add_message(bot["id"], role="user", content="buscá la factura")
    store.add_message(
        bot["id"],
        role="assistant",
        content="Encontré dos.",
        steps=[{"tool": "buscar_correo", "args": {}}],
    )
    provider = Provider(_say("ok"))

    run(_con_correo(store, provider, FakeMailBox()), bot["id"], "¿y la otra?")

    guardados = [m for m in store.list_messages(bot["id"]) if m["role"] == "assistant"]
    assert [m["content"] for m in guardados] == ["Encontré dos.", "ok"]
    assert all("Herramientas usadas" not in m["content"] for m in guardados)
    assert store.history(bot["id"])[1]["content"] == "Encontré dos."


def test_un_turno_sin_herramientas_de_correo_no_lleva_nota(store, bot):
    store.add_message(bot["id"], role="user", content="dejame un recordatorio")
    store.add_message(
        bot["id"],
        role="assistant",
        content="Lo programé.",
        steps=[{"tool": "programar", "args": {"texto": "x"}}],
    )
    provider = Provider(_say("ok"))

    run(make(store, provider), bot["id"], "¿qué tengo?")

    sent = provider.sent[0]["messages"]
    assert [m["content"] for m in sent if m["role"] == "assistant"] == ["Lo programé."]


def test_un_turno_sin_pasos_no_lleva_nota(store, bot):
    store.add_message(bot["id"], role="user", content="hola")
    store.add_message(bot["id"], role="assistant", content="Hola.")
    provider = Provider(_say("ok"))

    run(make(store, provider), bot["id"], "¿y ahora?")

    assert [m["content"] for m in provider.sent[0]["messages"] if m["role"] == "assistant"] == ["Hola."]


def test_la_nota_cuenta_dentro_del_presupuesto_del_historial(store):
    from daimon_host.bots.turn import recent_history

    mensajes = [
        {"role": "user", "content": "a" * 10, "steps": []},
        {
            "role": "assistant",
            "content": "b" * 10,
            "steps": [{"tool": "buscar_correo", "args": {}}],
        },
    ]
    con_nota = f"{'b' * 10}\n[Herramientas usadas en este turno: buscar_correo. Ya están hechas; no las repitas salvo que te lo pidan.]"

    justo = recent_history(mensajes, max_chars=len(con_nota) + 10)
    assert justo[-1]["content"] == con_nota
    assert recent_history(mensajes, max_chars=len(con_nota) + 9) == []


def test_la_persona_con_cuenta_busca_antes_de_pedir_un_id(store):
    from daimon_host.bots.persona import bot_system

    bot = _bot_con_cuenta(store)

    sistema = bot_system(bot, estado="activo")

    assert "buscar_correo" in sistema
    assert "nunca le pidas a la persona un id" in sistema


def test_sin_cuenta_la_persona_no_menciona_la_busqueda(store, bot):
    from daimon_host.bots.persona import bot_system

    assert "buscar_correo" not in bot_system(bot, estado="sin_cuenta")


def test_los_schemas_de_leer_dicen_de_donde_sale_el_id(store):
    from daimon_host.agents.tool_schemas import openai_tool_schemas

    descripciones = {
        e["function"]["name"]: e["function"]["description"] for e in openai_tool_schemas(("leer_correo", "leer_hilo"))
    }

    assert "buscar_correo" in descripciones["leer_correo"]
    assert "buscar_correo" in descripciones["leer_hilo"]


def test_una_programada_no_ofrece_proponer_accion_de_servidores(store, bot):
    from daimon_host.bots.server_tools import ServerTools
    from daimon_host.d_control_client import DControlConfig

    cfg = DControlConfig("https://dcontrol.example", "tok")
    provider = Provider(_silencio(), _silencio())
    turns = BotTurns(
        store,
        connections=None,
        memory=FakeMemory(),
        transport=provider.transport(),
        jobs=JobStore(store),
        servers_for=lambda: ServerTools(lambda: cfg),
    )

    async def emit(_event: dict) -> None:
        pass

    asyncio.run(turns.run_scheduled({"bot_id": bot["id"], "text": "Revisá"}))
    asyncio.run(turns.run(bot["id"], "hola", emit))

    programada = [t["function"]["name"] for t in provider.sent[0]["tools"]]
    normal = [t["function"]["name"] for t in provider.sent[1]["tools"]]
    assert "estado_servidores" in programada and "proponer_accion" not in programada
    assert "proponer_accion" in normal
