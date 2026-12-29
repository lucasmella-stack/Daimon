"""Las rutas de los bots sobre una app mínima, y su montaje en el host entero."""

from __future__ import annotations

import asyncio
import base64
import json
import subprocess
import sys
from datetime import UTC, datetime
from pathlib import Path

import httpx
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from daimon_host import server, usar_modelo
from daimon_host.backends import StubBackend
from daimon_host.bots.routes import build_bots_router
from daimon_host.bots.store import CREATOR_THREAD, BotStore
from daimon_host.bots.turn import BotTurns
from daimon_host.mail import vault as vault_mod
from daimon_host.server import create_app


class NoMemory:
    def recall_hits(self, query: str, limit: int = 5, *, private: bool = False) -> list[dict]:
        return []

    def remember_async(self, title: str, content: str, *, scope: str | None = None) -> None:
        return None


def _sse(*chunks: dict) -> bytes:
    return ("".join(f"data: {json.dumps(c)}\n\n" for c in chunks) + "data: [DONE]\n\n").encode()


def _say(text: str) -> bytes:
    return _sse({"choices": [{"delta": {"content": text}}]}, {"choices": [{"delta": {}, "finish_reason": "stop"}]})


def _use(name: str, args: dict) -> bytes:
    call = {"index": 0, "id": "c1", "type": "function", "function": {"name": name, "arguments": json.dumps(args)}}
    return _sse(
        {"choices": [{"delta": {"tool_calls": [call]}}]}, {"choices": [{"delta": {}, "finish_reason": "tool_calls"}]}
    )


class Rig:
    """La app de bots con un proveedor de mentira que contesta en orden."""

    def __init__(self, tmp_path, *bodies: bytes | httpx.Response) -> None:
        self.queue = list(bodies)
        self.store = BotStore(tmp_path / "bots.db")
        turns = BotTurns(
            self.store,
            connections=None,
            memory=NoMemory(),
            transport=httpx.MockTransport(self._handler),
            should_remember=lambda user, reply: False,
        )
        app = FastAPI()
        app.include_router(build_bots_router(self.store, connections=None, memory=NoMemory(), turns=turns))
        self.turns = turns
        self.client = TestClient(app)

    def _handler(self, request: httpx.Request) -> httpx.Response:
        body = self.queue.pop(0)
        return body if isinstance(body, httpx.Response) else httpx.Response(200, content=body)

    def bot(self, **overrides) -> dict:
        body = {"name": "Ecobot", "mission": "Cuidar las plantas.", "eye_style": "daimon", "shell_color": "crema"}
        body.update(overrides)
        response = self.client.post("/v1/bots", json=body)
        assert response.status_code == 201, response.text
        return response.json()

    def say(self, thread_id: str, text: str = "hola"):
        return self.client.post(f"/v1/bots/{thread_id}/messages", json={"text": text})


def events(response) -> list[dict]:
    return [json.loads(line[5:]) for line in response.text.splitlines() if line.startswith("data:")]


@pytest.fixture
def rig(tmp_path):
    return Rig(tmp_path, _say("Hola, soy Ecobot."))


# --- bots -------------------------------------------------------------------


def test_alta_lista_lectura_y_edicion(rig):
    bot = rig.bot()

    listing = rig.client.get("/v1/bots").json()
    assert [b["id"] for b in listing["bots"]] == [bot["id"]]
    assert listing["creator"] == {
        "id": CREATOR_THREAD,
        "name": "Mr. Bot Boss",
        "last_message": "",
        "last_at": "",
        "unread": 0,
    }
    assert listing["drafts"] == []
    assert rig.client.get(f"/v1/bots/{bot['id']}").json() == bot

    patched = rig.client.patch(f"/v1/bots/{bot['id']}", json={"shell_color": "rojo"})
    assert patched.status_code == 200
    assert patched.json()["shell_color"] == "rojo"
    assert patched.json()["name"] == "Ecobot"
    assert rig.client.patch(f"/v1/bots/{bot['id']}", json={"model": "cloud"}).json()["model"] == "cloud"


def test_un_alta_sin_aspecto_recibe_uno(rig):
    response = rig.client.post("/v1/bots", json={"name": "Mudo", "mission": "Escuchar."})
    assert response.status_code == 201
    assert response.json()["eye_style"] and response.json()["shell_color"]


def test_lo_invalido_es_422_y_lo_inexistente_404(rig):
    bot = rig.bot()
    assert rig.client.post("/v1/bots", json={"name": "", "mission": "x"}).status_code == 422
    assert rig.client.post("/v1/bots", json={"name": "A", "mission": "x", "shell_color": "verde"}).status_code == 422
    assert rig.client.patch(f"/v1/bots/{bot['id']}", json={"eye_style": "robot"}).status_code == 422
    assert rig.client.patch(f"/v1/bots/{bot['id']}", json={}).status_code == 422
    assert rig.client.patch(f"/v1/bots/{bot['id']}", json={"model": "gpt"}).status_code == 422
    assert rig.client.get("/v1/bots/bot_nada").status_code == 404
    assert rig.client.patch("/v1/bots/bot_nada", json={"name": "X"}).status_code == 404
    assert rig.client.delete("/v1/bots/bot_nada").status_code == 404
    assert rig.client.get("/v1/bots/bot_nada/messages").status_code == 404


def test_borrar_archiva_y_restaurar_devuelve(rig):
    bot = rig.bot()
    rig.say(bot["id"])

    archived = rig.client.delete(f"/v1/bots/{bot['id']}")
    assert archived.status_code == 200 and archived.json()["archived"] is True
    assert rig.client.get("/v1/bots").json()["bots"] == []
    assert [b["id"] for b in rig.client.get("/v1/bots?include_archived=true").json()["bots"]] == [bot["id"]]
    # La charla sigue ahí, pero no se le puede escribir.
    assert len(rig.client.get(f"/v1/bots/{bot['id']}/messages").json()["messages"]) == 2
    assert rig.say(bot["id"]).status_code == 409

    assert rig.client.post(f"/v1/bots/{bot['id']}/restore").json()["archived"] is False
    assert [b["id"] for b in rig.client.get("/v1/bots").json()["bots"]] == [bot["id"]]


def test_borrar_para_siempre_se_lleva_charla_y_programadas(rig):
    from daimon_host.bots.jobs import JobStore
    from daimon_host.bots.schedule import parse_schedule

    bot = rig.bot()
    otro = rig.bot(name="Otro")
    rig.say(bot["id"])
    jobs = JobStore(rig.store)
    now = datetime(2026, 12, 4, 8, 0, tzinfo=UTC)
    jobs.create(bot["id"], kind="reminder", text="Regá", schedule=parse_schedule("en 20m", now=now, tz="UTC"), now=now)
    jobs.create(otro["id"], kind="reminder", text="Leé", schedule=parse_schedule("en 20m", now=now, tz="UTC"), now=now)

    response = rig.client.delete(f"/v1/bots/{bot['id']}/forever")

    assert response.status_code == 200, response.text
    # Ni en la lista ni en los archivados, y su charla ya no existe.
    assert [b["id"] for b in rig.client.get("/v1/bots?include_archived=true").json()["bots"]] == [otro["id"]]
    assert rig.client.get(f"/v1/bots/{bot['id']}/messages").status_code == 404
    assert rig.store.list_messages(bot["id"]) == []
    assert jobs.list(bot["id"]) == []
    # El otro bot no se toca.
    assert len(jobs.list(otro["id"])) == 1
    assert rig.client.delete(f"/v1/bots/{bot['id']}/forever").status_code == 404


def test_no_se_borra_un_bot_con_computadora(tmp_path):
    store = BotStore(tmp_path / "bots.db")
    app = FastAPI()
    app.include_router(
        build_bots_router(store, connections=None, memory=NoMemory(), computer_for=lambda bot_id: object())
    )
    client = TestClient(app)
    bot = client.post("/v1/bots", json={"name": "Ecobot", "mission": "Cuidar."}).json()

    response = client.delete(f"/v1/bots/{bot['id']}/forever")

    assert response.status_code == 409
    assert "computadora" in response.json()["detail"]
    assert store.get_bot(bot["id"]) is not None


# --- ajustes ----------------------------------------------------------------


def test_el_modelo_de_los_bots_es_local_hasta_que_se_cambia(rig):
    assert rig.client.get("/v1/bots/settings").json() == {"model": "local", "effort": ""}
    assert rig.client.put("/v1/bots/settings", json={"model": "cloud"}).json() == {"model": "cloud", "effort": ""}
    assert rig.client.get("/v1/bots/settings").json() == {"model": "cloud", "effort": ""}
    assert rig.client.put("/v1/bots/settings", json={"model": "gpt"}).status_code == 422
    assert rig.client.get("/v1/bots/settings").json() == {"model": "cloud", "effort": ""}


# --- fichas -----------------------------------------------------------------


def test_una_ficha_se_confirma_una_sola_vez(tmp_path):
    rig = Rig(
        tmp_path,
        _use("crear_bot", {"nombre": "Inbox Keeper", "mision": "Revisar el correo."}),
        _say("Te preparé la ficha."),
    )

    stream = events(rig.say(CREATOR_THREAD, "haceme un bot de correo"))
    draft = next(e["draft"] for e in stream if e["type"] == "draft")
    assert rig.client.get("/v1/bots/drafts").json() == [draft]
    assert rig.client.get("/v1/bots").json()["bots"] == []

    confirmed = rig.client.post(f"/v1/bots/drafts/{draft['id']}/confirm")
    assert confirmed.status_code == 201
    bot = confirmed.json()
    assert (bot["name"], bot["shell_color"], bot["eye_style"]) == (
        "Inbox Keeper",
        draft["shell_color"],
        draft["eye_style"],
    )
    assert rig.client.post(f"/v1/bots/drafts/{draft['id']}/confirm").status_code == 409
    assert len(rig.client.get("/v1/bots").json()["bots"]) == 1
    assert rig.client.get("/v1/bots/drafts").json() == []
    # El nacimiento queda escrito en la charla del creador.
    last = rig.client.get(f"/v1/bots/{CREATOR_THREAD}/messages").json()["messages"][-1]
    assert (last["role"], last["content"]) == ("event", "Bot creado: Inbox Keeper")


def test_una_ficha_descartada_no_se_confirma(rig):
    draft = rig.store.create_draft(name="Ecobot", mission="Cuidar las plantas.")

    assert rig.client.post(f"/v1/bots/drafts/{draft['id']}/discard").json()["status"] == "discarded"
    assert rig.client.post(f"/v1/bots/drafts/{draft['id']}/confirm").status_code == 409
    assert rig.client.post(f"/v1/bots/drafts/{draft['id']}/discard").status_code == 409
    assert rig.client.post("/v1/bots/drafts/draft_nada/confirm").status_code == 404


def test_las_rutas_fijas_no_se_confunden_con_un_bot(rig):
    assert rig.client.get("/v1/bots/settings").json() == {"model": "local", "effort": ""}
    assert rig.client.get("/v1/bots/drafts").json() == []
    assert rig.client.get(f"/v1/bots/{CREATOR_THREAD}/messages").json() == {"messages": [], "busy": False}
    # El creador tiene charla, pero no es un bot que se pueda leer, editar o archivar.
    assert rig.client.get(f"/v1/bots/{CREATOR_THREAD}").status_code == 404
    assert rig.client.delete(f"/v1/bots/{CREATOR_THREAD}").status_code == 404


# --- la charla ---------------------------------------------------------------


def test_un_turno_llega_como_eventos_y_queda_guardado(rig):
    bot = rig.bot()

    response = rig.say(bot["id"], "¿quién sos?")

    assert response.status_code == 200
    assert response.headers["content-type"].startswith("text/event-stream")
    stream = events(response)
    assert [e["type"] for e in stream] == ["user", "delta", "done"]
    assert stream[1]["text"] == "Hola, soy Ecobot."
    stored = rig.client.get(f"/v1/bots/{bot['id']}/messages").json()
    assert [(m["role"], m["content"]) for m in stored["messages"]] == [
        ("user", "¿quién sos?"),
        ("assistant", "Hola, soy Ecobot."),
    ]
    assert stored["busy"] is False
    assert rig.client.get("/v1/bots").json()["bots"][0]["last_message"] == "Hola, soy Ecobot."


def test_los_mensajes_se_paginan_hacia_atras(tmp_path):
    rig = Rig(tmp_path)
    for index in range(5):
        rig.store.add_message(CREATOR_THREAD, role="user", content=f"m{index}")

    page = rig.client.get(f"/v1/bots/{CREATOR_THREAD}/messages?limit=2").json()["messages"]
    assert [m["content"] for m in page] == ["m3", "m4"]
    older = rig.client.get(f"/v1/bots/{CREATOR_THREAD}/messages?limit=2&before={page[0]['seq']}").json()["messages"]
    assert [m["content"] for m in older] == ["m1", "m2"]


def test_un_turno_que_falla_llega_como_evento_y_se_puede_reintentar(tmp_path):
    rig = Rig(tmp_path, httpx.Response(500, text="sin saldo"), _say("Ahora sí."))
    bot = rig.bot()

    failed = events(rig.say(bot["id"], "¿estás?"))
    assert [e["type"] for e in failed] == ["user", "error"]
    assert "sin saldo" in failed[-1]["message"]["error"]

    retried = events(rig.client.post(f"/v1/bots/{bot['id']}/retry"))
    assert [e["type"] for e in retried] == ["user", "delta", "done"]
    statuses = [m["status"] for m in rig.client.get(f"/v1/bots/{bot['id']}/messages").json()["messages"]]
    assert statuses == ["ok", "retried", "ok"]
    assert rig.client.post(f"/v1/bots/{bot['id']}/retry").status_code == 409


def test_lo_que_no_puede_empezar_se_rechaza_antes_de_transmitir(rig):
    bot = rig.bot()
    assert rig.say("bot_nada").status_code == 404
    assert rig.say(bot["id"], "   ").status_code == 422
    assert rig.client.post(f"/v1/bots/{bot['id']}/retry").status_code == 409
    assert rig.client.get(f"/v1/bots/{bot['id']}/messages").json()["messages"] == []


def test_una_foto_viaja_con_el_mensaje_y_una_rara_es_422(rig):
    bot = rig.bot()
    path = f"/v1/bots/{bot['id']}/messages"
    gif = {"text": "mirá", "image": "data:image/gif;base64,R0lGODlh"}
    assert rig.client.post(path, json=gif).status_code == 422

    photo = "data:image/jpeg;base64," + base64.b64encode(b"\xff\xd8\xff" + b"0" * 32).decode()
    stream = events(rig.client.post(path, json={"image": photo}))

    assert [e["type"] for e in stream] == ["user", "delta", "done"]
    assert stream[0]["message"]["content"] == "📷 foto"


def test_un_hilo_ocupado_rechaza_el_segundo_mensaje(rig):
    bot = rig.bot()
    rig.turns.reserve(bot["id"], text="uno", retry=False)

    assert rig.client.get(f"/v1/bots/{bot['id']}/messages").json()["busy"] is True
    assert rig.say(bot["id"], "dos").status_code == 409
    assert rig.client.get(f"/v1/bots/{bot['id']}/messages").json()["messages"] == []


def test_el_turno_termina_aunque_nadie_se_quede_escuchando(tmp_path):
    """Cerrar la app a mitad de una respuesta no la pierde."""
    store = BotStore(tmp_path / "bots.db")
    bot = store.create_bot(name="Ecobot", mission="Cuidar las plantas.")

    async def scenario() -> None:
        gate = asyncio.Event()

        async def slow(request: httpx.Request) -> httpx.Response:
            await gate.wait()
            return httpx.Response(200, content=_say("Terminé igual."))

        turns = BotTurns(
            store,
            connections=None,
            memory=NoMemory(),
            transport=httpx.MockTransport(slow),
            should_remember=lambda user, reply: False,
        )
        app = FastAPI()
        app.include_router(build_bots_router(store, connections=None, memory=NoMemory(), turns=turns))
        # Se maneja el ASGI a mano: el cliente de pruebas junta la respuesta entera
        # antes de devolverla, y acá hace falta irse a mitad.
        body = json.dumps({"text": "hola"}).encode()
        pending = [{"type": "http.request", "body": body, "more_body": False}]
        first_event = asyncio.Event()
        sent: list[dict] = []

        async def receive() -> dict:
            if pending:
                return pending.pop(0)
            await first_event.wait()
            return {"type": "http.disconnect"}

        async def send(message: dict) -> None:
            sent.append(message)
            if message["type"] == "http.response.body" and message.get("body"):
                first_event.set()

        path = f"/v1/bots/{bot['id']}/messages"
        scope = {
            "type": "http",
            "asgi": {"version": "3.0"},
            "http_version": "1.1",
            "method": "POST",
            "scheme": "http",
            "path": path,
            "raw_path": path.encode(),
            "query_string": b"",
            "root_path": "",
            "headers": [
                (b"content-type", b"application/json"),
                (b"content-length", str(len(body)).encode()),
            ],
            "client": ("127.0.0.1", 1234),
            "server": ("host.test", 80),
        }
        await app(scope, receive, send)

        assert sent[0]["status"] == 200
        assert b'"type": "user"' in sent[1]["body"]
        # La conexión ya se cerró y el bot sigue trabajando.
        assert turns.is_busy(bot["id"])
        assert [m["role"] for m in store.list_messages(bot["id"])] == ["user"]
        gate.set()
        for _ in range(200):
            if not turns.is_busy(bot["id"]):
                break
            await asyncio.sleep(0.01)

    asyncio.run(scenario())
    assert [(m["role"], m["content"]) for m in store.list_messages(bot["id"])] == [
        ("user", "hola"),
        ("assistant", "Terminé igual."),
    ]


# --- montaje ----------------------------------------------------------------


@pytest.mark.parametrize(
    ("mode", "has_local", "expected"),
    [("cloud_always", False, "cloud"), ("cloud_always", True, "local"), ("local_only", False, "local")],
    ids=["sólo la nube", "también un modelo en la PC", "la Charla en local"],
)
def test_quien_instala_solo_con_la_nube_tiene_bots_que_contestan(tmp_path, monkeypatch, mode, has_local, expected):
    """28/12/2026: sin modelo en la PC, Mr. Bot Boss igual pensaba con el local y no contestaba nunca."""
    monkeypatch.setattr(usar_modelo, "has_local_model", lambda: has_local, raising=False)
    client = TestClient(create_app(local_backend=StubBackend(), cloud_backend=None, config_path=tmp_path / "host.json"))
    assert client.put("/v1/policy", json={"mode": mode}).status_code == 200

    assert client.get("/v1/bots/settings").json() == {"model": expected, "effort": ""}


def test_el_host_expone_los_bots_en_el_perfil_de_trabajo(tmp_path):
    app = create_app(local_backend=StubBackend(), cloud_backend=None, config_path=tmp_path / "host.json")
    client = TestClient(app)

    assert client.get("/v1/bots").json() == {
        "creator": {"id": CREATOR_THREAD, "name": "Mr. Bot Boss", "last_message": "", "last_at": "", "unread": 0},
        "bots": [],
        "drafts": [],
    }
    assert (tmp_path / "bots.db").exists()


def test_un_turno_cancelado_antes_de_empezar_no_deja_el_hilo_tomado(tmp_path, monkeypatch):
    """Si el loop cancela la tarea antes de su primer paso, `run` nunca corre su `finally`."""
    store = BotStore(tmp_path / "bots.db")
    bot = store.create_bot(name="Ecobot", mission="Cuidar las plantas.")
    turns = BotTurns(store, connections=None, memory=NoMemory(), should_remember=lambda user, reply: False)
    app = FastAPI()
    app.include_router(build_bots_router(store, connections=None, memory=NoMemory(), turns=turns))
    real_create_task = asyncio.create_task

    def cancelled_at_birth(coro, **kwargs):
        task = real_create_task(coro, **kwargs)
        task.cancel()  # todavía no dio su primer paso
        return task

    async def scenario() -> httpx.Response:
        monkeypatch.setattr("daimon_host.bots.routes.asyncio.create_task", cancelled_at_birth)
        transport = httpx.ASGITransport(app=app)
        async with httpx.AsyncClient(transport=transport, base_url="http://host.test") as client:
            # Con plazo: si nadie cierra la transmisión, esto esperaría para siempre.
            return await asyncio.wait_for(
                client.post(f"/v1/bots/{bot['id']}/messages", json={"text": "hola"}), timeout=5
            )

    response = asyncio.run(scenario())

    assert response.status_code == 200
    assert response.text == ""
    assert not turns.is_busy(bot["id"])


# --- cuenta de correo ---------------------------------------------------------


def _correo(tmp_path, cuentas):
    """Una app de bots con estas cuentas de correo (None: sin correo en el host)."""
    app = FastAPI()
    store = BotStore(tmp_path / "bots.db")
    app.include_router(build_bots_router(store, connections=None, memory=NoMemory(), mail_accounts=cuentas))
    return TestClient(app)


def test_un_bot_se_asigna_una_cuenta_conectada_en_minusculas(tmp_path):
    conectadas = ["ana@gmail.com"]
    client = _correo(tmp_path, lambda: conectadas)
    bot = client.post("/v1/bots", json={"name": "Mail", "mission": "Leer."}).json()

    response = client.patch(f"/v1/bots/{bot['id']}", json={"mail_account": " Ana@Gmail.com "})

    assert response.status_code == 200
    assert response.json()["mail_account"] == "ana@gmail.com"
    assert client.get("/v1/bots").json()["bots"][0]["mail_account"] == "ana@gmail.com"


def test_la_cuenta_vacia_limpia_la_asignacion(tmp_path):
    client = _correo(tmp_path, lambda: ["ana@gmail.com"])
    bot = client.post("/v1/bots", json={"name": "Mail", "mission": "Leer.", "mail_account": "ana@gmail.com"}).json()
    assert bot["mail_account"] == "ana@gmail.com"

    response = client.patch(f"/v1/bots/{bot['id']}", json={"mail_account": ""})

    assert response.status_code == 200
    assert response.json()["mail_account"] == ""


def test_una_cuenta_que_no_esta_conectada_es_422(tmp_path):
    client = _correo(tmp_path, lambda: ["ana@gmail.com"])
    bot = client.post("/v1/bots", json={"name": "Mail", "mission": "Leer."}).json()

    response = client.patch(f"/v1/bots/{bot['id']}", json={"mail_account": "otra@gmail.com"})

    assert response.status_code == 422
    assert "no está conectada" in response.json()["detail"]
    assert client.get(f"/v1/bots/{bot['id']}").json()["mail_account"] == ""


def test_la_cuenta_se_revisa_en_cada_pedido(tmp_path):
    conectadas = ["ana@gmail.com"]
    client = _correo(tmp_path, lambda: conectadas)
    bot = client.post("/v1/bots", json={"name": "Mail", "mission": "Leer."}).json()
    assert client.patch(f"/v1/bots/{bot['id']}", json={"mail_account": "luis@gmail.com"}).status_code == 422

    conectadas.append("luis@gmail.com")

    assert client.patch(f"/v1/bots/{bot['id']}", json={"mail_account": "luis@gmail.com"}).status_code == 200


def test_sin_correo_en_el_host_ninguna_cuenta_se_asigna(tmp_path):
    client = _correo(tmp_path, None)
    bot = client.post("/v1/bots", json={"name": "Mail", "mission": "Leer."}).json()

    assert client.patch(f"/v1/bots/{bot['id']}", json={"mail_account": "ana@gmail.com"}).status_code == 422
    assert client.patch(f"/v1/bots/{bot['id']}", json={"mail_account": ""}).status_code == 200


def test_crear_con_una_cuenta_que_no_esta_conectada_es_422(tmp_path):
    client = _correo(tmp_path, lambda: [])

    response = client.post("/v1/bots", json={"name": "Mail", "mission": "Leer.", "mail_account": "ana@gmail.com"})

    assert response.status_code == 422


def test_un_bot_lleva_varias_cuentas_conectadas(tmp_path):
    client = _correo(tmp_path, lambda: ["ana@gmail.com", "yo@outlook.com"])
    bot = client.post("/v1/bots", json={"name": "Mail", "mission": "Leer."}).json()

    response = client.patch(f"/v1/bots/{bot['id']}", json={"mail_accounts": ["ana@gmail.com", "Yo@Outlook.com"]})

    assert response.status_code == 200
    assert response.json()["mail_accounts"] == ["ana@gmail.com", "yo@outlook.com"]
    assert client.get(f"/v1/bots/{bot['id']}").json()["mail_account"] == "ana@gmail.com"


def test_si_una_de_las_cuentas_no_esta_conectada_no_se_guarda_ninguna(tmp_path):
    client = _correo(tmp_path, lambda: ["ana@gmail.com"])
    bot = client.post("/v1/bots", json={"name": "Mail", "mission": "Leer."}).json()

    response = client.patch(f"/v1/bots/{bot['id']}", json={"mail_accounts": ["ana@gmail.com", "otra@outlook.com"]})

    assert response.status_code == 422
    assert "otra@outlook.com" in response.json()["detail"]
    assert client.get(f"/v1/bots/{bot['id']}").json()["mail_accounts"] == []


def test_quitar_una_de_las_cuentas_retira_sólo_sus_pendientes(tmp_path):
    retiradas: list[str] = []

    class Propuestas:
        def withdraw_for_account(self, cuenta, thread_id=None):
            retiradas.append(cuenta)

    app = FastAPI()
    store = BotStore(tmp_path / "bots.db")
    app.include_router(
        build_bots_router(
            store,
            connections=None,
            memory=NoMemory(),
            mail_accounts=lambda: ["ana@gmail.com", "yo@outlook.com"],
            proposals=Propuestas(),
        )
    )
    client = TestClient(app)
    bot = client.post("/v1/bots", json={"name": "Mail", "mission": "Leer."}).json()
    client.patch(f"/v1/bots/{bot['id']}", json={"mail_accounts": ["ana@gmail.com", "yo@outlook.com"]})

    client.patch(f"/v1/bots/{bot['id']}", json={"mail_accounts": ["yo@outlook.com"]})

    assert retiradas == ["ana@gmail.com"]


def test_las_rutas_de_los_bots_importan_sin_cryptography():
    """Sin `cryptography` en el venv el host arranca igual: bots/ no la necesita."""
    host = Path(__file__).resolve().parents[1]
    codigo = "import sys; sys.modules['cryptography'] = None; import daimon_host.bots.routes"
    result = subprocess.run([sys.executable, "-c", codigo], cwd=host, capture_output=True, text=True, timeout=120)
    assert result.returncode == 0, result.stderr


def test_con_la_boveda_abierta_el_correo_da_sus_cuentas(tmp_path, monkeypatch):
    original = vault_mod.MailVault
    path, key = tmp_path / "cuentas.json", tmp_path / "clave"
    original(path, key).put_account("Ana@Gmail.com", "token")
    monkeypatch.setattr(vault_mod, "MailVault", lambda: original(path, key))

    assert server._cuentas_de_correo_para_bots()() == ["ana@gmail.com"]


def test_con_la_boveda_cerrada_no_hay_cuentas_ni_error(tmp_path, monkeypatch):
    original = vault_mod.MailVault
    path, key = tmp_path / "cuentas.json", tmp_path / "clave"
    original(path, key).put_account("ana@gmail.com", "token")
    key.unlink()
    monkeypatch.setattr(vault_mod, "MailVault", lambda: original(path, key))

    assert server._cuentas_de_correo_para_bots()() == []


def test_sin_cryptography_el_host_no_ofrece_correo(monkeypatch):
    # Sin los submódulos ya importados, el import de la bóveda tiene que fallar de verdad.
    for name in [n for n in sys.modules if n == "cryptography" or n.startswith("cryptography.")]:
        monkeypatch.delitem(sys.modules, name)
    monkeypatch.setitem(sys.modules, "cryptography", None)
    monkeypatch.delitem(sys.modules, "daimon_host.mail.vault", raising=False)
    monkeypatch.delitem(sys.modules, "daimon_host.mail", raising=False)

    assert server._cuentas_de_correo_para_bots() is None
