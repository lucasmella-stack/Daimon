"""Daimon con la PC apagada: el sobre del relevo, la copia de las charlas y lo que atiende el servidor."""

from __future__ import annotations

import json
import sqlite3
import stat
from collections.abc import Iterator
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

import pytest
from cryptography.hazmat.primitives.ciphers.aead import ChaCha20Poly1305
from fastapi import FastAPI
from fastapi.testclient import TestClient

from daimon_host.chat_support import ChatTurnComplete
from daimon_host.chats.routes import build_chats_router
from daimon_host.chats.store import ChatStore
from daimon_host.escalation import ResolvedReply
from daimon_host.phone.door import PhoneDoor
from daimon_host.phone.store import PhoneStore
from daimon_host.schemas import OAIChatRequest
from daimon_host.standby.link import StandbySync, load_link, parse_code
from daimon_host.standby.relay_client import Peer, RelayError, open_response, seal_request
from daimon_host.standby.routes import build_mirror_router, build_standby_router, server_code, server_routing

VECTORS = json.loads(
    (Path(__file__).parents[2] / "host-rs/crates/daimon-relay/tests/vectors.json").read_text(encoding="utf-8")
)
IDENTITY = {"pc_id": VECTORS["pc_id"], "public_key": "pOCSkrZRwni5dyxWn1+puxPZBrRqtoyd+dwrRAn4ogk="}


# --- El sobre -----------------------------------------------------------------------------------------------


def _sealed() -> tuple[bytes, ChaCha20Poly1305]:
    return seal_request(
        bytes.fromhex(VECTORS["pc_public"]),
        VECTORS["request_json"].encode(),
        ephemeral=bytes.fromhex(VECTORS["phone_ephemeral_secret"]),
        nonce=bytes.fromhex(VECTORS["nonce"]),
    )


def test_el_sobre_es_el_mismo_que_el_de_rust_y_el_del_telefono() -> None:
    sealed, cipher = _sealed()
    assert sealed.hex() == VECTORS["sealed_request"]
    status, body = open_response(cipher, bytes.fromhex("".join(VECTORS["sealed_response"])))
    assert (status, body) == (200, bytes.fromhex(VECTORS["response_chunks"][1]))


def test_una_respuesta_cortada_o_cambiada_no_pasa_por_buena() -> None:
    _, cipher = _sealed()
    raw = bytes.fromhex("".join(VECTORS["sealed_response"]))
    with pytest.raises(RelayError, match="cortó"):
        open_response(cipher, bytes.fromhex("".join(VECTORS["sealed_response"][:2])))
    with pytest.raises(RelayError, match="rota"):
        open_response(cipher, raw[:10] + bytes([raw[10] ^ 1]) + raw[11:])


# --- La PC y su servidor ------------------------------------------------------------------------------------


class World:
    """Una PC y un servidor de verdad, con la puerta del servidor en el medio; sólo el relevo es de mentira."""

    def __init__(self, tmp: Path) -> None:
        self.tmp = tmp
        self.requests: list[OAIChatRequest] = []
        self.pc = ChatStore(tmp / "pc.db")
        self.up = True
        self.new_server("a")
        self.sync = StandbySync(self.pc, path=tmp / "standby.json", ask=self.ask)

    def new_server(self, name: str) -> None:
        self.server = ChatStore(self.tmp / f"server-{name}.db")
        self.phones = PhoneStore(self.tmp / f"phones-{name}.db")
        app = FastAPI()
        app.include_router(build_chats_router(self.server, run_turn=self.turn, routing=server_routing))
        app.include_router(build_mirror_router(self.server, self.phones))
        app.add_api_route("/v1/settings", lambda: {"secreto": True})
        self.door = TestClient(PhoneDoor(app, self.phones, server=True))

    def turn(self, req: OAIChatRequest) -> Iterator[ChatTurnComplete]:
        self.requests.append(req)
        reply = ResolvedReply(content="Desde el servidor.", finish_reason="stop", source="cloud", model_id="nube")
        yield ChatTurnComplete(resolved=reply, daimon={"used_private": False})

    def ask(self, peer: Peer, method: str, path: str, body: Any = None) -> Any:
        if not self.up:
            raise RelayError("El servidor no está conectado al relevo.")
        res = self.door.request(method, path, json=body, headers={"Authorization": f"Bearer {peer.token}"})
        if res.status_code >= 400:
            raise RelayError(str(res.json().get("detail")))
        return res.json()

    def connect(self, *, history: bool = False) -> None:
        self.sync.connect(server_code(self.phones, owner=True)["qr"], history=history)

    def say(self, store: ChatStore, text: str, chat_id: str | None = None) -> str:
        chat_id = chat_id or store.create_chat()["id"]
        store.add_message(chat_id, "user", text)
        return chat_id


def _texts(store: ChatStore, chat_id: str) -> list[str]:
    return [m["content"] for m in store.messages(chat_id)]


@pytest.fixture
def world(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> World:
    monkeypatch.setenv("DAIMON_DATA_DIR", str(tmp_path))
    monkeypatch.setenv("DAIMON_RELAY_URL", "wss://relevo.daimon.soy/v1/relay/pc")
    monkeypatch.delenv("DAIMON_API_KEY", raising=False)
    (tmp_path / "relay").mkdir()
    (tmp_path / "relay" / "identity.json").write_text(json.dumps(IDENTITY))
    return World(tmp_path)


def test_lo_hablado_con_la_pc_apagada_aparece_en_la_pc(world: World) -> None:
    world.connect()
    chat_id = world.say(world.pc, "¿Qué ceno?")
    assert world.sync.sync()
    assert _texts(world.server, chat_id) == ["¿Qué ceno?"]
    # Con la PC apagada, el teléfono sigue la misma charla en el servidor.
    world.say(world.server, "¿Y de postre?", chat_id)
    world.server.add_message(chat_id, "assistant", "Flan.")
    assert world.sync.sync()
    assert _texts(world.pc, chat_id) == ["¿Qué ceno?", "¿Y de postre?", "Flan."]
    assert world.pc.get_chat(chat_id)["last_message"] == "Flan."


def test_si_las_dos_siguieron_la_charla_no_se_pierde_nada_y_queda_en_orden(world: World) -> None:
    world.connect()
    chat_id = world.say(world.pc, "uno")
    world.sync.sync()
    world.say(world.server, "dos", chat_id)
    world.say(world.pc, "tres", chat_id)
    world.say(world.server, "cuatro", chat_id)
    world.sync.sync()
    world.sync.sync()
    assert _texts(world.pc, chat_id) == _texts(world.server, chat_id) == ["uno", "dos", "tres", "cuatro"]


def test_lo_privado_no_sale_de_la_pc(world: World) -> None:
    world.connect()
    chat_id = world.say(world.pc, "¿Cuánto debo?")
    world.pc.add_message(chat_id, "assistant", "SECRETO-123", private=True)
    world.sync.sync()
    assert _texts(world.server, chat_id) == ["¿Cuánto debo?"]
    assert "SECRETO-123" in _texts(world.pc, chat_id)


def test_sin_pedir_lo_viejo_solo_viajan_las_charlas_que_se_mueven(world: World) -> None:
    vieja = world.say(world.pc, "de antes")
    world.connect()
    nueva = world.say(world.pc, "de ahora")
    world.sync.sync()
    assert [c["id"] for c in world.server.list_chats()] == [nueva]
    world.say(world.pc, "sigo", vieja)
    world.sync.sync()
    assert _texts(world.server, vieja) == ["de antes", "sigo"]


def test_con_lo_viejo_viajan_todas_aunque_no_entren_en_una_tanda(world: World) -> None:
    for number in range(45):
        world.say(world.pc, f"charla {number}")
    world.connect(history=True)
    assert world.sync.sync()
    assert len(world.server.list_chats()) == 45


def test_lo_borrado_no_vuelve(world: World) -> None:
    world.connect()
    chat_id = world.say(world.pc, "borrame")
    world.sync.sync()
    world.say(world.server, "sigo en el servidor", chat_id)
    world.pc.delete_chat(chat_id)
    world.sync.sync()
    world.sync.sync()
    assert world.pc.get_chat(chat_id) is None
    assert world.server.get_chat(chat_id) is None


def test_reintentar_en_una_borra_la_respuesta_vieja_en_la_otra(world: World) -> None:
    world.connect()
    chat_id = world.say(world.pc, "hola")
    asked = world.pc.messages(chat_id)[0]
    world.pc.add_message(chat_id, "assistant", "mala")
    world.sync.sync()
    assert world.pc.drop_after(chat_id, asked["seq"]) == 1
    world.pc.add_message(chat_id, "assistant", "buena")
    world.sync.sync()
    assert _texts(world.server, chat_id) == ["hola", "buena"]


def test_sin_cambios_las_dos_se_quedan_quietas(world: World) -> None:
    world.connect()
    world.say(world.pc, "hola")
    for _ in range(3):
        world.sync.sync()
    before = (world.pc.position(), world.server.position())
    world.sync.sync()
    assert (world.pc.position(), world.server.position()) == before


def test_con_el_servidor_caido_no_se_pierde_y_se_dice(world: World) -> None:
    world.connect()
    world.up = False
    chat_id = world.say(world.pc, "hola")
    assert not world.sync.sync()
    assert world.sync.error == "El servidor no está conectado al relevo."
    world.up = True
    assert world.sync.sync()
    assert world.sync.error is None
    assert _texts(world.server, chat_id) == ["hola"]


def test_una_falla_rara_tambien_se_ve_en_el_estado(world: World) -> None:
    world.connect()

    def broken(*_args: Any, **_kwargs: Any) -> Any:
        raise sqlite3.OperationalError("disk full")

    world.sync.ask = broken
    assert not world.sync.sync()
    assert world.sync.error == "La copia falló (OperationalError)."


def test_lo_que_manda_el_servidor_se_revisa_antes_de_guardarlo(world: World) -> None:
    world.connect()
    chat_id = world.say(world.server, "hola")
    good = world.ask

    def tampered(*args: Any, **kwargs: Any) -> Any:
        answer = good(*args, **kwargs)
        answer["changes"]["chats"][0]["messages"][0]["role"] = "system"
        return answer

    world.sync.ask = tampered
    assert not world.sync.sync()
    assert world.sync.error == "El servidor contestó algo que no se entiende."
    assert world.pc.get_chat(chat_id) is None


def test_si_el_servidor_se_rehizo_se_copia_de_nuevo(world: World) -> None:
    world.connect()
    chat_id = world.say(world.pc, "hola")
    world.sync.sync()
    # Otra base de charlas, con los mismos emparejados.
    phones = world.phones
    world.new_server("b")
    world.phones = phones
    app = FastAPI()
    app.include_router(build_mirror_router(world.server, phones))
    world.door = TestClient(PhoneDoor(app, phones, server=True))
    assert world.sync.sync()
    assert _texts(world.server, chat_id) == ["hola"]


# --- La puerta del servidor ---------------------------------------------------------------------------------


def _pair(world: World, code: str) -> dict[str, str]:
    res = world.door.post("/v1/phone/pair", json={"code": code, "name": "Teléfono"})
    assert res.status_code == 200, res.text
    return {"Authorization": f"Bearer {res.json()['token']}"}


def test_el_telefono_charla_con_el_servidor_y_contesta_la_nube(world: World) -> None:
    world.connect()
    code = world.sync.phone_code("tel_1")
    assert code is not None
    phone = _pair(world, json.loads(code["qr"])["code"])
    chat = world.door.post("/v1/chats", headers=phone).json()
    # El teléfono tiene elegido el modelo de la PC: acá no existe.
    res = world.door.post(f"/v1/chats/{chat['id']}/messages", json={"text": "hola", "model": "local"}, headers=phone)
    assert "Desde el servidor." in res.text
    assert world.requests[0].routing_mode == "cloud"
    world.sync.sync()
    assert _texts(world.pc, chat["id"]) == ["hola", "Desde el servidor."]


def test_un_telefono_no_copia_las_charlas_ni_pide_codigos_ni_ve_otra_cosa(world: World) -> None:
    world.connect()
    phone = _pair(world, json.loads(server_code(world.phones)["qr"])["code"])
    sync = {"since": 0, "chats": [], "gone": []}
    assert world.door.post("/v1/mirror/sync", json=sync, headers=phone).status_code == 404
    assert world.door.post("/v1/mirror/phone-code", json={"phone": "tel_1"}, headers=phone).status_code == 404
    assert world.door.get("/v1/settings", headers=phone).status_code == 404
    assert world.door.get("/v1/chats", headers=phone).status_code == 200
    assert world.door.get("/v1/chats").status_code == 401


def test_al_enlazar_otra_pc_la_llave_de_la_anterior_deja_de_servir(world: World) -> None:
    before = _pair(world, json.loads(server_code(world.phones, owner=True)["qr"])["code"])
    phone = _pair(world, json.loads(server_code(world.phones, phone="tel_1")["qr"])["code"])
    assert world.door.get("/v1/chats", headers=before).status_code == 200
    after = _pair(world, json.loads(server_code(world.phones, owner=True)["qr"])["code"])
    assert world.door.get("/v1/chats", headers=before).status_code == 401
    assert world.door.get("/v1/chats", headers=after).status_code == 200
    assert world.door.get("/v1/chats", headers=phone).status_code == 200


def test_el_dueno_es_la_pc_que_lo_enlazo_y_su_llave_no_vence_apagada(world: World) -> None:
    # Un teléfono emparejado antes que nadie no es el dueño.
    early = _pair(world, json.loads(server_code(world.phones)["qr"])["code"])
    world.connect()
    sync = {"since": 0, "chats": [], "gone": []}
    assert world.door.post("/v1/mirror/sync", json=sync, headers=early).status_code == 404
    link = world.sync.link()
    assert link is not None
    later = datetime.now(UTC) + timedelta(days=400)
    assert world.phones.device_for_token(early["Authorization"][7:], now=later) is None
    assert world.phones.device_for_token(link.token, now=later) is not None
    # Enlazar otra PC le pasa el lugar, y la anterior ya no entra.
    old = world.sync.link()
    world.connect()
    assert old is not None
    headers = {"Authorization": f"Bearer {old.token}"}
    assert world.door.post("/v1/mirror/sync", json=sync, headers=headers).status_code == 401
    assert world.sync.sync()


def test_quitar_un_telefono_en_la_pc_lo_quita_del_servidor(world: World) -> None:
    active = ["tel_1", "tel_2"]
    world.sync.phones = lambda: active
    world.connect()
    phones = {}
    for name in list(active):
        code = world.sync.phone_code(name)
        assert code is not None
        phones[name] = _pair(world, json.loads(code["qr"])["code"])
    assert world.sync.sync()
    assert {world.door.get("/v1/chats", headers=auth).status_code for auth in phones.values()} == {200}
    active.remove("tel_1")
    assert world.sync.sync()
    assert world.door.get("/v1/chats", headers=phones["tel_1"]).status_code == 401
    assert world.door.get("/v1/chats", headers=phones["tel_2"]).status_code == 200
    assert world.sync.sync()


def test_con_el_reloj_corrido_lo_nuevo_queda_al_final(world: World, monkeypatch: pytest.MonkeyPatch) -> None:
    world.connect()
    monkeypatch.setattr("daimon_host.chats.store._now", lambda: "2027-01-01T10:00:00.000000+00:00")
    chat_id = world.say(world.pc, "uno")
    world.pc.add_message(chat_id, "assistant", "a uno")
    world.sync.sync()
    # El servidor va diez minutos atrás.
    monkeypatch.setattr("daimon_host.chats.store._now", lambda: "2027-01-01T09:50:00.000000+00:00")
    world.say(world.server, "dos", chat_id)
    world.server.add_message(chat_id, "assistant", "a dos")
    world.sync.sync()
    assert _texts(world.pc, chat_id) == ["uno", "a uno", "dos", "a dos"]


def test_las_tandas_entran_en_un_pedido(world: World, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr("daimon_host.chats.store.BATCH_CHARS", 100)
    for number in range(4):
        world.say(world.pc, str(number) * 80)
    assert len(world.pc.changes(0)["chats"]) == 1
    world.connect(history=True)
    assert world.sync.sync()
    assert len(world.server.list_chats()) == 4


def test_la_puerta_de_la_pc_no_atiende_la_copia(world: World) -> None:
    phones = PhoneStore(world.tmp / "pc-phones.db")
    code, _ = phones.new_code(now=datetime.now(UTC))
    app = FastAPI()
    app.include_router(build_mirror_router(world.pc, phones))
    door = TestClient(PhoneDoor(app, phones))
    token = door.post("/v1/phone/pair", json={"code": code, "name": "T"}).json()["token"]
    sync = {"since": 0, "chats": [], "gone": []}
    assert door.post("/v1/mirror/sync", json=sync, headers={"Authorization": f"Bearer {token}"}).status_code == 404


@pytest.mark.parametrize("cloud", [None, "http://127.0.0.1:9/v1"])
def test_el_host_entero_en_modo_servidor_solo_charla(
    world: World, monkeypatch: pytest.MonkeyPatch, cloud: str | None
) -> None:
    """El de verdad, armado por `create_app`: sin bots ni editor, sin eco cuando la nube no contesta."""
    from daimon_host.server import create_app

    monkeypatch.setenv("DAIMON_PROFILE", "server")
    for name in ("DAIMON_CLOUD_BASE_URL", "DAIMON_CLOUD_MODEL"):
        monkeypatch.delenv(name, raising=False)
    if cloud:
        monkeypatch.setenv("DAIMON_CLOUD_BASE_URL", cloud)
        monkeypatch.setenv("DAIMON_CLOUD_MODEL", "nube-caida")
    app = create_app()
    phones = app.state.phone_store
    owner = json.loads(server_code(phones, owner=True)["qr"])["code"]
    door = TestClient(PhoneDoor(app, phones, server=True))
    token = door.post("/v1/phone/pair", json={"code": owner, "name": "La PC"}).json()["token"]
    auth = {"Authorization": f"Bearer {token}"}
    chat = door.post("/v1/chats", headers=auth).json()
    res = door.post(f"/v1/chats/{chat['id']}/messages", json={"text": "una frase rara"}, headers=auth)
    # Lo dice con palabras; el modelo de mentira contestaba repitiendo la pregunta.
    assert "nube" in res.text.split('"type": "done"')[1]
    assert "eco: " not in res.text
    sync = door.post("/v1/mirror/sync", json={"since": 0, "chats": [], "gone": []}, headers=auth)
    assert [c["id"] for c in sync.json()["changes"]["chats"]] == [chat["id"]]
    assert door.get("/v1/bots", headers=auth).status_code == 404
    assert TestClient(app).get("/v1/bots").status_code == 404


# --- El enlace ----------------------------------------------------------------------------------------------


def test_el_enlace_queda_solo_para_esta_persona_y_se_puede_soltar(world: World) -> None:
    app = FastAPI()
    app.include_router(build_standby_router(world.sync))
    pc = TestClient(app)
    phone = {"x-daimon-device": "tel_1"}
    assert pc.post("/v1/phone/standby").status_code == 403
    assert pc.get("/v1/standby").json()["connected"] is False
    assert pc.get("/v1/phone/standby").json() == {"pc": None}
    assert pc.post("/v1/phone/standby", headers=phone).status_code == 404
    assert pc.post("/v1/standby", json={"code": '{"daimon":1}'}).status_code == 422
    res = pc.post("/v1/standby", json={"code": server_code(world.phones, owner=True)["qr"]})
    assert res.json()["connected"] is True
    link = load_link(world.tmp / "standby.json")
    assert link is not None
    assert link.token not in res.text
    assert stat.S_IMODE((world.tmp / "standby.json").stat().st_mode) == 0o600
    assert pc.get("/v1/phone/standby").json() == {"pc": IDENTITY["pc_id"]}
    assert json.loads(pc.post("/v1/phone/standby", headers=phone).json()["qr"])["code"]
    assert pc.delete("/v1/standby").json()["connected"] is False
    assert load_link(world.tmp / "standby.json") is None


@pytest.mark.parametrize("text", ["", "hola", "[]", "{}", '{"relay":"http://x","pc":"a","pk":"b","code":"c"}'])
def test_un_codigo_que_no_es_se_dice(text: str) -> None:
    with pytest.raises(ValueError, match="no es de un servidor"):
        parse_code(text)


def test_una_base_de_antes_se_numera_sin_perder_nada(tmp_path: Path) -> None:
    path = tmp_path / "vieja.db"
    with sqlite3.connect(path) as conn:
        conn.executescript(
            """
            CREATE TABLE chat (id TEXT PRIMARY KEY, title TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
            CREATE TABLE chat_message (seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL UNIQUE, chat_id TEXT NOT NULL,
              role TEXT NOT NULL, content TEXT NOT NULL, private INTEGER NOT NULL, status TEXT NOT NULL, error TEXT NOT NULL,
              created_at TEXT NOT NULL);
            INSERT INTO chat VALUES ('a', 'A', '2026-12-01', '2026-12-01'), ('b', 'B', '2026-12-02', '2026-12-02');
            INSERT INTO chat_message (id, chat_id, role, content, private, status, error, created_at)
              VALUES ('m1', 'a', 'user', 'hola', 0, 'ok', '', '2026-12-01');
            """
        )
    store = ChatStore(path)
    assert ChatStore(path).position() == store.position()
    assert [c["id"] for c in store.changes(0)["chats"]] == ["a", "b"]
    assert store.changes(0, limit=1)["more"] is True
    assert _texts(store, "a") == ["hola"]
