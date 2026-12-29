"""Las charlas guardadas en el host."""

from __future__ import annotations

import json
import threading
from collections.abc import Iterator
from pathlib import Path

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from silent_engine import SilentEngine

from daimon_host.backends.cloud import OpenAICompatBackend
from daimon_host.chat_support import ChatDeltaEvent, ChatPhaseEvent, ChatTurnComplete
from daimon_host.chats.routes import HISTORY_MESSAGES, build_chats_router
from daimon_host.chats.store import ChatStore, title_from
from daimon_host.escalation import ResolvedReply
from daimon_host.listener import still_there
from daimon_host.schemas import OAIChatRequest


def _complete(text: str, *, private: bool = False) -> ChatTurnComplete:
    resolved = ResolvedReply(content=text, finish_reason="stop", source="local", model_id="daimon-o")
    return ChatTurnComplete(resolved=resolved, daimon={"used_private": private})


class FakeTurn:
    """Un turno de mentira: anota qué pedido le llegó y contesta lo que se le dice."""

    def __init__(self) -> None:
        self.requests: list[OAIChatRequest] = []
        self.reply = "Hola, Lucas."
        self.private = False
        self.fail: Exception | None = None
        self.gate: threading.Event | None = None

    def __call__(self, req: OAIChatRequest) -> Iterator[ChatDeltaEvent | ChatTurnComplete]:
        self.requests.append(req)
        if self.gate is not None:
            self.gate.wait(5)
        if self.fail is not None:
            raise self.fail
        yield ChatDeltaEvent(text=self.reply[:4])
        yield ChatDeltaEvent(text=self.reply[4:])
        yield _complete(self.reply, private=self.private)


@pytest.fixture
def store(tmp_path: Path) -> ChatStore:
    return ChatStore(tmp_path / "chats.db")


@pytest.fixture
def turn() -> FakeTurn:
    return FakeTurn()


@pytest.fixture
def client(store: ChatStore, turn: FakeTurn) -> TestClient:
    app = FastAPI()
    app.include_router(build_chats_router(store, run_turn=turn))
    return TestClient(app)


def _events(response) -> list[dict]:  # noqa: ANN001 - respuesta de TestClient
    return [json.loads(line[5:]) for line in response.text.splitlines() if line.startswith("data:")]


def test_el_titulo_es_la_primera_linea_recortada_sin_partir_palabras() -> None:
    assert title_from("\n  hola Daimon  \notra cosa") == "hola Daimon"
    largo = "palabra " * 20
    titulo = title_from(largo)
    assert titulo.endswith("…") and len(titulo) <= 61 and "palab…" not in titulo


def test_una_charla_nueva_toma_titulo_del_primer_mensaje_y_sube_al_frente(client: TestClient) -> None:
    vieja = client.post("/v1/chats").json()
    nueva = client.post("/v1/chats").json()
    client.post(f"/v1/chats/{nueva['id']}/messages", json={"text": "hola"})
    assert [c["id"] for c in client.get("/v1/chats").json()["chats"]] == [nueva["id"], vieja["id"]]

    client.post(f"/v1/chats/{vieja['id']}/messages", json={"text": "¿Qué llevo a Berlín?"})
    client.post(f"/v1/chats/{vieja['id']}/messages", json={"text": "y otra cosa"})

    chats = client.get("/v1/chats").json()["chats"]
    assert [c["id"] for c in chats] == [vieja["id"], nueva["id"]]
    # El título es el del primer mensaje: los siguientes no lo pisan.
    assert chats[0]["title"] == "¿Qué llevo a Berlín?"
    assert chats[0]["last_message"] == "Hola, Lucas."


def test_un_mensaje_transmite_el_turno_y_guarda_pedido_y_respuesta(client: TestClient, turn: FakeTurn) -> None:
    chat = client.post("/v1/chats").json()

    events = _events(client.post(f"/v1/chats/{chat['id']}/messages", json={"text": " hola ", "system": "Sos Daimon."}))

    assert [e["type"] for e in events] == ["user", "delta", "delta", "done"]
    assert events[0]["message"]["content"] == "hola"
    assert "".join(e["text"] for e in events if e["type"] == "delta") == "Hola, Lucas."
    assert events[-1]["message"]["content"] == "Hola, Lucas."
    body = client.get(f"/v1/chats/{chat['id']}").json()
    assert [(m["role"], m["content"]) for m in body["messages"]] == [("user", "hola"), ("assistant", "Hola, Lucas.")]
    assert body["busy"] is False
    # Al turno le llega el system que mandó el teléfono y la charla guardada.
    sent = turn.requests[0]
    assert [(m.role, m.content) for m in sent.messages] == [("system", "Sos Daimon."), ("user", "hola")]
    assert sent.stream is True


def test_el_turno_siguiente_lleva_la_charla_entera_con_su_marca_de_privado(client: TestClient, turn: FakeTurn) -> None:
    chat = client.post("/v1/chats").json()
    turn.private = True
    client.post(f"/v1/chats/{chat['id']}/messages", json={"text": "¿cómo me llamo?"})
    turn.private = False
    client.post(f"/v1/chats/{chat['id']}/messages", json={"text": "gracias"})

    second = turn.requests[1]
    assert [(m.role, m.private) for m in second.messages] == [("user", False), ("assistant", True), ("user", False)]
    assert client.get(f"/v1/chats/{chat['id']}").json()["messages"][1]["private"] is True


def test_un_turno_que_falla_queda_escrito_y_no_viaja_en_el_siguiente(client: TestClient, turn: FakeTurn) -> None:
    chat = client.post("/v1/chats").json()
    turn.fail = RuntimeError("se cayó el motor")

    events = _events(client.post(f"/v1/chats/{chat['id']}/messages", json={"text": "hola"}))

    assert events[-1]["type"] == "error"
    assert events[-1]["message"]["status"] == "failed"
    assert "se cayó el motor" in events[-1]["message"]["error"]
    turn.fail = None
    client.post(f"/v1/chats/{chat['id']}/messages", json={"text": "¿y ahora?"})
    roles = [(m.role, m.content) for m in turn.requests[1].messages]
    assert roles == [("user", "hola"), ("user", "¿y ahora?")]


def test_una_respuesta_vacia_cuenta_como_falla(client: TestClient, turn: FakeTurn) -> None:
    chat = client.post("/v1/chats").json()
    turn.reply = "   "

    events = _events(client.post(f"/v1/chats/{chat['id']}/messages", json={"text": "hola"}))

    assert events[-1]["type"] == "error"


def test_mientras_contesta_otro_mensaje_da_409_y_despues_se_libera(store: ChatStore, turn: FakeTurn) -> None:
    app = FastAPI()
    app.include_router(build_chats_router(store, run_turn=turn))
    chat = store.create_chat()
    turn.gate = threading.Event()
    with TestClient(app) as client:
        first = threading.Thread(target=lambda: client.post(f"/v1/chats/{chat['id']}/messages", json={"text": "uno"}))
        first.start()
        for _ in range(200):
            if client.get(f"/v1/chats/{chat['id']}").json()["busy"]:
                break
            threading.Event().wait(0.01)
        assert client.post(f"/v1/chats/{chat['id']}/messages", json={"text": "dos"}).status_code == 409
        assert client.delete(f"/v1/chats/{chat['id']}").status_code == 409
        turn.gate.set()
        first.join(5)
        assert client.get(f"/v1/chats/{chat['id']}").json()["busy"] is False
        assert client.post(f"/v1/chats/{chat['id']}/messages", json={"text": "dos"}).status_code == 200


def test_charla_que_no_existe_y_mensaje_vacio(client: TestClient) -> None:
    assert client.get("/v1/chats/chat_nada").status_code == 404
    assert client.post("/v1/chats/chat_nada/messages", json={"text": "hola"}).status_code == 404
    chat = client.post("/v1/chats").json()
    assert client.post(f"/v1/chats/{chat['id']}/messages", json={"text": "   "}).status_code == 422
    assert client.post(f"/v1/chats/{chat['id']}/messages", json={"text": ""}).status_code == 422


def test_borrar_una_charla_se_lleva_sus_mensajes(client: TestClient, store: ChatStore) -> None:
    chat = client.post("/v1/chats").json()
    client.post(f"/v1/chats/{chat['id']}/messages", json={"text": "hola"})

    assert client.delete(f"/v1/chats/{chat['id']}").json() == {"deleted": True}
    assert client.get("/v1/chats").json()["chats"] == []
    assert store.messages(chat["id"]) == []
    assert client.delete(f"/v1/chats/{chat['id']}").status_code == 404


def test_en_el_host_entero_la_charla_usa_el_turno_del_chat(loopback_client: TestClient, tmp_path: Path) -> None:
    chat = loopback_client.post("/v1/chats").json()

    events = _events(loopback_client.post(f"/v1/chats/{chat['id']}/messages", json={"text": "hola"}))

    assert events[0]["type"] == "user"
    assert events[-1]["type"] == "done", events[-1]
    assert events[-1]["message"]["content"].strip()
    # Aislado: la base del test, nunca la de la máquina.
    assert (tmp_path / "chats.db").exists()


def test_un_system_en_blanco_no_viaja(client: TestClient, turn: FakeTurn) -> None:
    chat = client.post("/v1/chats").json()
    client.post(f"/v1/chats/{chat['id']}/messages", json={"text": "hola", "system": "   "})

    assert [m.role for m in turn.requests[0].messages] == ["user"]


def test_al_modelo_viajan_los_ultimos_mensajes_no_la_charla_entera(
    store: ChatStore, client: TestClient, turn: FakeTurn
) -> None:
    chat = client.post("/v1/chats").json()
    for i in range(HISTORY_MESSAGES):
        store.add_message(chat["id"], "user" if i % 2 == 0 else "assistant", f"m{i}")

    client.post(f"/v1/chats/{chat['id']}/messages", json={"text": "el último"})

    sent = turn.requests[0].messages
    assert len(sent) == HISTORY_MESSAGES - 1
    assert sent[-1].content == "el último"
    # El recorte cayó en una respuesta (m1): la charla que viaja arranca en un pedido.
    assert (sent[0].role, sent[0].content) == ("user", "m2")


def test_si_guardar_el_pedido_falla_la_charla_no_queda_trabada(
    store: ChatStore, client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    chat = client.post("/v1/chats").json()
    real = store.add_message

    def roto(*args, **kwargs):  # noqa: ANN002, ANN003, ANN202 - firma de add_message
        raise RuntimeError("disco lleno")

    monkeypatch.setattr(store, "add_message", roto)
    with pytest.raises(RuntimeError):
        client.post(f"/v1/chats/{chat['id']}/messages", json={"text": "hola"})
    monkeypatch.setattr(store, "add_message", real)

    assert client.get(f"/v1/chats/{chat['id']}").json()["busy"] is False
    assert client.post(f"/v1/chats/{chat['id']}/messages", json={"text": "hola"}).status_code == 200


_PHOTO = "data:image/png;base64,iVBORw0KGgo="


def test_una_foto_la_ve_el_modelo_en_ese_turno_y_en_la_charla_queda_la_marca(
    client: TestClient, turn: FakeTurn
) -> None:
    chat = client.post("/v1/chats").json()
    client.post(f"/v1/chats/{chat['id']}/messages", json={"text": "¿qué es esto?", "image": _PHOTO})
    sent = turn.requests[-1].messages[-1]
    assert sent.role == "user" and isinstance(sent.content, list)
    assert sent.content[0] == {"type": "text", "text": "¿qué es esto?"}
    assert sent.content[1]["image_url"]["url"] == _PHOTO
    # La imagen no se guarda: el historial queda con el texto y la marca.
    saved = client.get(f"/v1/chats/{chat['id']}").json()["messages"][0]
    assert saved["content"] == "¿qué es esto?\n📷 foto"
    # Y el turno siguiente ya no la manda: viaja la marca, en texto.
    client.post(f"/v1/chats/{chat['id']}/messages", json={"text": "gracias"})
    assert turn.requests[-1].messages[0].content == "¿qué es esto?\n📷 foto"


def test_una_foto_sola_alcanza_y_una_que_no_es_imagen_da_422(client: TestClient, turn: FakeTurn) -> None:
    chat = client.post("/v1/chats").json()
    assert client.post(f"/v1/chats/{chat['id']}/messages", json={"image": _PHOTO}).status_code == 200
    assert turn.requests[-1].messages[-1].content[0]["text"] == "Mirá esta foto."
    malo = client.post(f"/v1/chats/{chat['id']}/messages", json={"image": "data:text/html;base64,PGI+"})
    assert malo.status_code == 422
    assert client.post(f"/v1/chats/{chat['id']}/messages", json={"text": "  "}).status_code == 422


def test_el_modelo_elegido_viaja_en_el_pedido_y_uno_raro_da_422(client: TestClient, turn: FakeTurn) -> None:
    chat = client.post("/v1/chats").json()
    url = f"/v1/chats/{chat['id']}/messages"
    client.post(url, json={"text": "hola", "model": "local"})
    assert turn.requests[-1].routing_mode == "local" and turn.requests[-1].cloud_model is None
    client.post(url, json={"text": "hola", "model": "cloud:deepseek-v4-flash", "effort": "high"})
    req = turn.requests[-1]
    assert (req.routing_mode, req.cloud_model, req.reasoning_variant) == ("cloud", "deepseek-v4-flash", "high")
    client.post(url, json={"text": "hola"})
    assert turn.requests[-1].routing_mode is None
    assert client.post(url, json={"text": "hola", "model": "connection:x/y"}).status_code == 422
    assert client.post(url, json={"text": "hola", "model": "cloud:"}).status_code == 422


class _Backend:
    provider_id = "deepseek"
    model_id = "deepseek-v4-flash"
    base_url = "http://nube.invalid"


def test_el_catalogo_tiene_el_local_y_los_de_la_nube_del_chat(monkeypatch: pytest.MonkeyPatch) -> None:
    from daimon_host.chats import models

    monkeypatch.setattr(models, "provider_models", lambda _b: {"models": ["deepseek-v4-pro", "deepseek-v4-flash"]})
    catalog = models.chat_catalog("daimon-charla", _Backend())
    assert catalog["local"] == {"ref": "local", "model": "daimon-charla", "provider": None, "variants": []}
    assert [o["ref"] for o in catalog["cloud"]] == ["cloud:deepseek-v4-flash", "cloud:deepseek-v4-pro"]
    assert catalog["cloud_default"] == "cloud:deepseek-v4-flash"
    assert models.chat_catalog("daimon-charla", None)["cloud"] == []


def test_la_ruta_de_modelos_no_se_confunde_con_una_charla(store: ChatStore, turn: FakeTurn) -> None:
    app = FastAPI()
    app.include_router(build_chats_router(store, run_turn=turn, catalog=lambda: {"local": {"ref": "local"}}))
    assert TestClient(app).get("/v1/chats/models").json() == {"local": {"ref": "local"}}


def test_una_respuesta_se_dice_en_voz_alta_y_un_pedido_o_una_falla_no(store: ChatStore, turn: FakeTurn) -> None:
    said: list[str] = []
    app = FastAPI()
    app.include_router(build_chats_router(store, run_turn=turn, speak=lambda text: said.append(text) or b"RIFF"))
    client = TestClient(app)
    chat = client.post("/v1/chats").json()
    client.post(f"/v1/chats/{chat['id']}/messages", json={"text": "hola"})
    pedido, respuesta = client.get(f"/v1/chats/{chat['id']}").json()["messages"]
    audio = client.get(f"/v1/chats/{chat['id']}/messages/{respuesta['id']}/speech")
    assert audio.status_code == 200 and audio.headers["content-type"] == "audio/wav" and said == ["Hola, Lucas."]
    assert client.get(f"/v1/chats/{chat['id']}/messages/{pedido['id']}/speech").status_code == 404
    assert client.get(f"/v1/chats/otra/messages/{respuesta['id']}/speech").status_code == 404


def test_reintentar_borra_la_respuesta_y_vuelve_a_contestar_el_mismo_pedido(client: TestClient, turn: FakeTurn) -> None:
    chat = client.post("/v1/chats").json()
    client.post(f"/v1/chats/{chat['id']}/messages", json={"text": "hola"})
    turn.reply = "Otra vez, hola."
    res = client.post(f"/v1/chats/{chat['id']}/retry", json={"model": "local"})
    events = _events(res)
    assert events[0]["type"] == "retry" and events[0]["message"]["content"] == "hola"
    assert events[-1]["type"] == "done"
    assert turn.requests[-1].routing_mode == "local"
    # Al modelo viaja el pedido una sola vez, sin la respuesta vieja.
    assert [m.content for m in turn.requests[-1].messages] == ["hola"]
    saved = client.get(f"/v1/chats/{chat['id']}").json()["messages"]
    assert [(m["role"], m["content"]) for m in saved] == [("user", "hola"), ("assistant", "Otra vez, hola.")]


def test_reintentar_una_falla_y_sin_pedido_da_409(client: TestClient, turn: FakeTurn) -> None:
    chat = client.post("/v1/chats").json()
    assert client.post(f"/v1/chats/{chat['id']}/retry", json={}).status_code == 409
    turn.fail = RuntimeError("se cayó")
    client.post(f"/v1/chats/{chat['id']}/messages", json={"text": "hola"})
    turn.fail = None
    client.post(f"/v1/chats/{chat['id']}/retry", json={})
    saved = client.get(f"/v1/chats/{chat['id']}").json()["messages"]
    assert [m["status"] for m in saved] == ["ok", "ok"]


def test_el_pulgar_guarda_pregunta_y_respuesta_salvo_lo_privado(store: ChatStore, turn: FakeTurn) -> None:
    saved: list[tuple[str, str]] = []
    app = FastAPI()
    app.include_router(build_chats_router(store, run_turn=turn, remember=lambda q, a: saved.append((q, a)) or True))
    client = TestClient(app)
    chat = client.post("/v1/chats").json()
    client.post(f"/v1/chats/{chat['id']}/messages", json={"text": "¿qué hora es?"})
    pedido, respuesta = client.get(f"/v1/chats/{chat['id']}").json()["messages"]
    url = f"/v1/chats/{chat['id']}/messages/{respuesta['id']}/remember"
    assert client.post(url).json() == {"remembered": True}
    assert saved == [("¿qué hora es?", "Hola, Lucas.")]
    # Un pedido no se califica.
    assert client.post(f"/v1/chats/{chat['id']}/messages/{pedido['id']}/remember").status_code == 404
    turn.private = True
    client.post(f"/v1/chats/{chat['id']}/messages", json={"text": "algo privado"})
    privada = client.get(f"/v1/chats/{chat['id']}").json()["messages"][-1]
    assert client.post(f"/v1/chats/{chat['id']}/messages/{privada['id']}/remember").json() == {"remembered": False}
    assert len(saved) == 1


def test_el_estado_del_telefono_es_el_bloque_conectado_del_escritorio(loopback_client: TestClient) -> None:
    status = loopback_client.get("/v1/phone/status").json()
    assert set(status) == {"local", "cloud", "voice", "stt", "chat_route", "team"}
    assert set(status["local"]) == {"status", "model"}
    # La nube sin su URL ni si hay clave: eso no sale de la PC.
    assert set(status["cloud"]) == {"configured", "provider", "model"}
    assert status["voice"] in ("up", "down") and status["stt"] in ("up", "down")
    assert status["chat_route"] == loopback_client.get("/v1/policy").json()["mode"]


def test_detener_guarda_lo_que_alcanzo_a_escribir_y_libera_la_charla(store: ChatStore) -> None:
    gate = threading.Event()

    def turn(req: OAIChatRequest) -> Iterator[ChatDeltaEvent | ChatTurnComplete]:
        yield ChatDeltaEvent(text="Hola")
        gate.wait(5)
        yield ChatDeltaEvent(text=", esto no tendría que quedar.")
        yield _complete("Hola, esto no tendría que quedar.")

    app = FastAPI()
    app.include_router(build_chats_router(store, run_turn=turn))
    chat = store.create_chat()
    with TestClient(app) as client:
        result: dict = {}
        first = threading.Thread(
            target=lambda: result.update(
                events=_events(client.post(f"/v1/chats/{chat['id']}/messages", json={"text": "uno"}))
            )
        )
        first.start()
        for _ in range(200):
            if client.get(f"/v1/chats/{chat['id']}").json()["busy"]:
                break
            threading.Event().wait(0.01)
        assert client.post(f"/v1/chats/{chat['id']}/stop").json() == {"stopping": True}
        gate.set()
        first.join(5)

        done = result["events"][-1]
        assert done["type"] == "done" and done["stopped"] is True
        assert done["message"]["content"] == "Hola"
        assert [m["content"] for m in store.messages(chat["id"])] == ["uno", "Hola"]
        # Libre para el que sigue, y detener sin nada en curso no hace nada.
        assert client.get(f"/v1/chats/{chat['id']}").json()["busy"] is False
        assert client.post(f"/v1/chats/{chat['id']}/stop").json() == {"stopping": False}
        assert client.post("/v1/chats/chat_nada/stop").status_code == 404


def test_detener_mientras_piensa_no_espera_a_la_primera_palabra(store: ChatStore) -> None:
    """Un modelo que piensa no cede ni un trozo: «Detener» esperaba a que terminara."""
    client: TestClient
    chat = store.create_chat()
    lines = 0

    def turn(req: OAIChatRequest) -> Iterator[ChatTurnComplete]:
        nonlocal lines
        client.post(f"/v1/chats/{chat['id']}/stop")
        while lines < 500:
            lines += 1
            still_there()  # lo que hace en cada línea quien lee del modelo
        yield _complete("Pensó hasta el final.")

    app = FastAPI()
    app.include_router(build_chats_router(store, run_turn=turn))
    with TestClient(app) as client:
        done = _events(client.post(f"/v1/chats/{chat['id']}/messages", json={"text": "uno"}))[-1]
        assert client.get(f"/v1/chats/{chat['id']}").json()["busy"] is False
    assert (done["type"], done.get("stopped"), lines) == ("done", True, 1)
    assert done["message"]["content"] == "Se detuvo antes de contestar."


def test_detener_mientras_lee_el_pedido_le_cuelga_al_modelo(store: ChatStore) -> None:
    """Leer un pedido largo tarda, sin placa, hasta minutos, y no manda ni una línea: «Detener» esperaba todo eso."""
    engine = SilentEngine()
    model = OpenAICompatBackend(engine.url, "m")
    chat = store.create_chat()

    def turn(req: OAIChatRequest) -> Iterator[ChatDeltaEvent]:
        for text in model.generate_stream(req.messages):
            yield ChatDeltaEvent(text=text)

    app = FastAPI()
    app.include_router(build_chats_router(store, run_turn=turn))
    with TestClient(app) as client:

        def stop() -> None:
            assert engine.reading.wait(5)
            client.post(f"/v1/chats/{chat['id']}/stop")

        stopping = threading.Thread(target=stop)
        stopping.start()
        done = _events(client.post(f"/v1/chats/{chat['id']}/messages", json={"text": "uno"}))[-1]
        stopping.join(5)
    assert (done["type"], done.get("stopped"), engine.hung_up) == ("done", True, True)


def test_lo_detenido_a_medias_tambien_es_privado_si_uso_la_ficha_con_candado(store: ChatStore) -> None:
    """Quedaba sin marca: en el turno siguiente salía a la nube, y con el servidor sin PC, de la máquina."""
    client: TestClient
    chat = store.create_chat()

    def turn(req: OAIChatRequest) -> Iterator[ChatPhaseEvent | ChatDeltaEvent]:
        yield ChatPhaseEvent("local_thinking", {"used_private": True})
        yield ChatDeltaEvent(text="Debés 300")
        client.post(f"/v1/chats/{chat['id']}/stop")
        yield ChatDeltaEvent(text=" euros.")

    app = FastAPI()
    app.include_router(build_chats_router(store, run_turn=turn))
    with TestClient(app) as client:
        done = _events(client.post(f"/v1/chats/{chat['id']}/messages", json={"text": "¿cuánto debo?"}))[-1]
    assert done["stopped"] is True
    assert done["message"]["content"] == "Debés 300"
    assert done["message"]["private"] is True
    assert "Debés" not in json.dumps(store.changes(0)["chats"], ensure_ascii=False)


def test_la_ficha_con_candado_del_telefono_llega_al_turno_y_el_host_decide(client: TestClient, turn: FakeTurn) -> None:
    # El teléfono manda lo que tiene candado aparte del system; quien decide si entra es el pipeline
    # (sólo en un turno local), igual que con el escritorio.
    chat = client.post("/v1/chats").json()
    client.post(f"/v1/chats/{chat['id']}/messages", json={"text": "hola", "private_context": "- Vive en: Valencia"})
    client.post(f"/v1/chats/{chat['id']}/retry", json={"private_context": "- Vive en: Valencia"})

    assert [r.private_context for r in turn.requests] == ["- Vive en: Valencia", "- Vive en: Valencia"]


def test_una_ficha_en_blanco_no_viaja(client: TestClient, turn: FakeTurn) -> None:
    chat = client.post("/v1/chats").json()
    client.post(f"/v1/chats/{chat['id']}/messages", json={"text": "hola", "private_context": "  "})

    assert turn.requests[0].private_context is None


def test_el_catalogo_de_la_charla_marca_los_gratis_del_proveedor_activo(monkeypatch) -> None:
    from daimon_host.chats import models

    class _OpenRouter:
        provider_id = "openrouter"
        model_id = "a/pago"

    monkeypatch.setattr(
        models, "provider_models", lambda _b: {"models": ["a/pago", "b/gratis:free"], "free": ["b/gratis:free"]}
    )

    catalog = models.chat_catalog("daimon-charla", _OpenRouter())

    assert {o["model"]: o.get("free", False) for o in catalog["cloud"]} == {"a/pago": False, "b/gratis:free": True}
