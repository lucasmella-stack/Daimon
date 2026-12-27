"""El emparejamiento del teléfono: el código de un uso, la llave por teléfono y la puerta acotada."""

from __future__ import annotations

import json
from datetime import UTC, datetime, timedelta
from pathlib import Path

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from starlette.requests import Request
from starlette.responses import JSONResponse

from daimon_host.phone.door import PhoneDoor, allowed
from daimon_host.phone.routes import build_phone_router, door_bind, door_url
from daimon_host.phone.store import PairingError, PhoneStore

T0 = datetime(2026, 11, 9, 20, 0, tzinfo=UTC)


@pytest.fixture
def store(tmp_path: Path) -> PhoneStore:
    return PhoneStore(tmp_path / "phone.db")


def test_un_codigo_se_canjea_una_sola_vez_y_da_una_llave(store: PhoneStore) -> None:
    code, _ = store.new_code(now=T0)
    device, token = store.redeem(code, "Pixel  de   Lucas", now=T0)
    assert device["name"] == "Pixel de Lucas"
    assert store.device_for_token(token, now=T0)["id"] == device["id"]
    with pytest.raises(PairingError, match="ya se usó"):
        store.redeem(code, "otro", now=T0)


def test_el_codigo_vence_a_los_10_minutos(store: PhoneStore) -> None:
    code, _ = store.new_code(now=T0)
    with pytest.raises(PairingError, match="venció"):
        store.redeem(code, "Pixel", now=T0 + timedelta(minutes=10, seconds=1))


def test_pedir_otro_codigo_anula_el_anterior(store: PhoneStore) -> None:
    viejo, _ = store.new_code(now=T0)
    store.new_code(now=T0)
    with pytest.raises(PairingError, match="no es de esta computadora"):
        store.redeem(viejo, "Pixel", now=T0)


def test_no_se_guardan_ni_el_codigo_ni_la_llave(store: PhoneStore) -> None:
    code, _ = store.new_code(now=T0)
    _, token = store.redeem(code, "Pixel", now=T0)
    raw = store.path.read_bytes()
    assert code.encode() not in raw
    assert token.encode() not in raw


def test_quitar_un_telefono_invalida_su_llave(store: PhoneStore) -> None:
    code, _ = store.new_code(now=T0)
    device, token = store.redeem(code, "Pixel", now=T0)
    assert store.revoke(device["id"], now=T0)
    assert store.device_for_token(token, now=T0) is None
    assert store.devices() == []


@pytest.mark.parametrize(
    ("method", "path", "ok"),
    [
        ("GET", "/v1/bots", True),
        ("POST", "/v1/bots/bot_1/turns", True),
        ("PATCH", "/v1/bots/bot_1", True),
        ("GET", "/v1/mail/status", True),
        ("POST", "/v1/bots/bot_1/proposals/p_1/approve", False),
        ("POST", "/v1/mail/status", False),
        ("GET", "/v1/fs/read", False),
        ("GET", "/v1/agent-kernel/sessions", True),
        ("POST", "/v1/agent-kernel/sessions", False),
        ("GET", "/v1/agent-kernel/sessions/ses_1", True),
        ("DELETE", "/v1/agent-kernel/sessions/ses_1", False),
        ("POST", "/v1/agent-kernel/sessions/ses_1/continue", True),
        ("GET", "/v1/agent-kernel/sessions/ses_1/continue", False),
        ("PATCH", "/v1/agent-kernel/approvals/apr_1", False),
        ("POST", "/v1/agent-kernel/coding-runs", False),
        ("GET", "/v1/agent-kernel/events/stream", False),
        ("POST", "/v1/phone/pairing-code", False),
        ("GET", "/v1/bots/../fs", False),
        ("GET", "/v1/bots//x", False),
        ("GET", "/v1/chats", True),
        ("POST", "/v1/chats/chat_1/messages", True),
        ("DELETE", "/v1/chats/chat_1", False),
        ("POST", "/v1/bots/bot_1/proposals/p_1:approve", False),
        ("POST", "/v1/bots/bot_1/proposals/p_1/Approve", False),
        ("GET", "/v1/chats/../fs", False),
        ("POST", "/v1/chat/completions", False),
        ("GET", "/v1/chatsx", False),
        ("GET", "/v1/phone/status", True),
        ("POST", "/v1/phone/status", False),
        ("GET", "/v1/phone/status/x", False),
        ("GET", "/v1/system/health", True),
        ("POST", "/v1/system/health", False),
        ("GET", "/v1/system", False),
        ("GET", "/v1/kernel/state", True),
        ("POST", "/v1/kernel/state", False),
        ("GET", "/v1/kernel/state/x", False),
        ("PUT", "/v1/kernel/modules/docker", True),
        ("PUT", "/v1/kernel/modules/skill_tdd", True),
        ("DELETE", "/v1/kernel/modules/docker", False),
        ("GET", "/v1/kernel/modules/docker", False),
        ("PUT", "/v1/kernel/modules/docker/x", False),
        ("POST", "/v1/kernel/modules", True),
        ("GET", "/v1/kernel/modules", False),
        ("PUT", "/v1/kernel/modules", False),
        ("GET", "/v1/models/catalog", True),
        ("POST", "/v1/models/catalog", False),
        ("POST", "/v1/models/daimon-o/download", True),
        ("POST", "/v1/models/daimon-o/download/pause", True),
        ("POST", "/v1/models/daimon-o/download/cancel", False),
        ("GET", "/v1/models/daimon-o/download", False),
        ("DELETE", "/v1/models/daimon-o", False),
        ("GET", "/v1/provider-connections", True),
        ("POST", "/v1/provider-connections", False),
        ("GET", "/v1/provider-connections/tags", True),
        ("PUT", "/v1/provider-connections/tags/peon", True),
        ("PUT", "/v1/provider-connections/tags/peon/mode", True),
        ("PUT", "/v1/provider-connections/tags/arquitecto", True),
        ("DELETE", "/v1/provider-connections/tags/peon", False),
        ("PUT", "/v1/provider-connections/tags/otro", False),
        ("GET", "/v1/observer", True),
        ("PUT", "/v1/observer", True),
        ("POST", "/v1/observer/idea", False),
        ("GET", "/v1/settings", True),
        ("PATCH", "/v1/settings", True),
        ("PUT", "/v1/settings", False),
        ("DELETE", "/v1/settings", False),
        ("POST", "/v1/provider-connections/con_1/activate", True),
        ("POST", "/v1/provider-connections/con_1/probe", False),
        ("DELETE", "/v1/provider-connections/con_1", False),
        ("GET", "/v1/provider-connections/con_1/models", True),
        ("POST", "/v1/provider-connections/con_1/models", False),
        ("GET", "/v1/agent-kernel/cli-agents", True),
        ("POST", "/v1/agent-kernel/cli-agents/claude/probe", False),
        ("GET", "/v1/policy", True),
        ("PUT", "/v1/policy", True),
        ("POST", "/v1/policy", False),
        ("GET", "/v1/senses/whisper", True),
        ("PUT", "/v1/senses/whisper", True),
        ("POST", "/v1/senses/whisper/small/install", True),
        ("DELETE", "/v1/senses/whisper/small", False),
        ("GET", "/v1/senses/vision", True),
        ("GET", "/v1/senses/stt", True),
        ("GET", "/v1/senses/tts", True),
        ("PUT", "/v1/senses/vision", True),
        ("PUT", "/v1/senses/stt", True),
        ("GET", "/v1/senses/stt/phone", True),
        ("PUT", "/v1/senses/stt/phone", True),
        ("PUT", "/v1/senses/stt/phone/fallback", True),
        ("POST", "/v1/senses/stt/phone", False),
        ("PUT", "/v1/senses/stt/phone/otra", False),
        ("PUT", "/v1/senses/tts", False),
        ("GET", "/v1/senses/olfato", False),
        ("GET", "/v1/connectors/d-control", True),
        # Conexiones del teléfono: leer, agregar por dirección y pedir que se conecte.
        # Quitar, dar permiso de escritura, dejar correr sin preguntar y mandar un token, no.
        ("GET", "/v1/connectors", True),
        ("PUT", "/v1/connectors/github", False),
        ("DELETE", "/v1/connectors/github", False),
        ("GET", "/v1/mcp/servers", True),
        ("POST", "/v1/mcp/servers", True),
        ("DELETE", "/v1/mcp/servers", False),
        ("POST", "/v1/mcp/servers/notion/connect", True),
        ("GET", "/v1/mcp/servers/notion/connect", False),
        ("POST", "/v1/mcp/servers/notion/accounts", False),
        ("PUT", "/v1/mcp/servers/notion/permission", False),
        ("PUT", "/v1/mcp/servers/notion/trusted", False),
        ("DELETE", "/v1/mcp/servers/notion", False),
        ("GET", "/v1/mcp/oauth/callback", False),
        ("POST", "/v1/mail/connect", True),
        ("GET", "/v1/mail/connect", False),
        ("PUT", "/v1/mail/client", False),
        ("POST", "/v1/mail/imap/outlook", True),
        ("POST", "/v1/mail/imap/accounts", False),
        ("DELETE", "/v1/mail/accounts/a@b.com", False),
        # Dónde puede vivir la computadora de un bot: ver la lista; agregar o quitar un servidor, no.
        ("GET", "/v1/bot-servers", True),
        ("POST", "/v1/bot-servers", False),
        ("DELETE", "/v1/bot-servers/srv_1", False),
        ("PUT", "/v1/connectors/d-control", False),
        ("POST", "/v1/connectors/d-control/test", False),
        ("POST", "/v1/phone/help", True),
        ("GET", "/v1/phone/help", False),
        ("POST", "/v1/phone/help/x", False),
        ("GET", "/v1/phone/account", True),
        ("GET", "/v1/phone/code-models", True),
        ("POST", "/v1/phone/code-models", False),
        ("POST", "/v1/agent-kernel/runs/run_1/cancel", True),
        ("GET", "/v1/agent-kernel/runs/run_1/cancel", False),
        ("POST", "/v1/agent-kernel/runs/run_1/cancelx", False),
        ("POST", "/v1/agent-kernel/runs/run_1/approve", False),
        ("POST", "/v1/agent-context/attachments", True),
        ("GET", "/v1/agent-context/attachments", False),
        ("POST", "/v1/agent-context/attachments/x", False),
        ("POST", "/v1/agent-kernel/coding-sessions", True),
        ("GET", "/v1/agent-kernel/coding-activity", True),
        ("PATCH", "/v1/agent-kernel/sessions/ses_1", True),
        ("DELETE", "/v1/agent-kernel/sessions/ses_1", False),
        ("GET", "/v1/agent-kernel/coding-runs/run_1/diff", True),
        ("GET", "/v1/agent-kernel/tasks/task_1/steps", True),
        ("POST", "/v1/agent-kernel/tasks/task_1/steps", False),
        ("POST", "/v1/agent-kernel/tasks/task_1/complete", False),
        ("GET", "/v1/agent-kernel/sessions/ses_1/files", True),
        ("POST", "/v1/agent-kernel/sessions/ses_1/files", False),
        ("GET", "/v1/agent-kernel/sessions/ses_1/file", True),
        ("PUT", "/v1/agent-kernel/sessions/ses_1/file", True),
        ("DELETE", "/v1/agent-kernel/sessions/ses_1/file", False),
        ("GET", "/v1/agent-kernel/sessions/ses_1/files/../../fs", False),
        ("GET", "/v1/agent-kernel/sessions/ses_1/git", True),
        ("POST", "/v1/agent-kernel/sessions/ses_1/git", False),
        ("POST", "/v1/agent-kernel/sessions/ses_1/git/commit", True),
        ("POST", "/v1/agent-kernel/sessions/ses_1/git/sync", True),
        ("POST", "/v1/agent-kernel/sessions/ses_1/git/checkout", False),
        ("GET", "/v1/agent-kernel/sessions/ses_1/git/commit", False),
        ("POST", "/v1/agent-kernel/sessions/ses_1/terminal", False),
        ("POST", "/v1/agent-kernel/sessions/ses_1/pty", True),
        ("GET", "/v1/agent-kernel/sessions/ses_1/pty", True),
        ("GET", "/v1/agent-kernel/sessions/ses_1/pty/pty_ab12/stream", True),
        ("POST", "/v1/agent-kernel/sessions/ses_1/pty/pty_ab12/input", True),
        ("POST", "/v1/agent-kernel/sessions/ses_1/pty/pty_ab12/resize", True),
        ("DELETE", "/v1/agent-kernel/sessions/ses_1/pty/pty_ab12", True),
        ("GET", "/v1/agent-kernel/sessions/ses_1/pty/pty_ab12", False),
        ("POST", "/v1/agent-kernel/sessions/ses_1/pty/pty_ab12/stream", False),
        ("POST", "/v1/agent-kernel/sessions/ses_1/pty/pty_ab12/kill", False),
        ("GET", "/v1/agent-kernel/sessions/ses_1/terminal", False),
        ("POST", "/v1/editor/terminal", False),
        ("GET", "/v1/editor/pty", False),
        ("POST", "/v1/agent-kernel/coding-runs/run_1/finish", False),
        ("POST", "/v1/agent-kernel/coding-runs/run_1/diff", False),
        ("POST", "/v1/agent-kernel/coding-activity", False),
        ("GET", "/v1/agent-kernel/coding-sessions", False),
        ("POST", "/v1/agent-kernel/coding-runs", False),
        ("POST", "/v1/phone/account", False),
        ("GET", "/health", False),
        ("GET", "/v1/projects", True),
        ("POST", "/v1/projects", True),
        ("POST", "/v1/projects/prj_1/sources", True),
        ("POST", "/v1/projects/prj_1/index", True),
        ("POST", "/v1/projects/prj_1/ask", True),
        ("GET", "/v1/projects/prj_1/rag/status", True),
        ("DELETE", "/v1/projects/prj_1", False),
        ("DELETE", "/v1/projects/prj_1/sources/s_1", True),
        ("DELETE", "/v1/projects/prj_1/sources", False),
        ("DELETE", "/v1/projects/prj_1/sources/s_1/file", False),
        ("PATCH", "/v1/projects/prj_1/sources/s_1", False),
        ("PATCH", "/v1/projects/prj_1", False),
        ("GET", "/v1/projects/../fs", False),
        ("GET", "/v1/projectsx", False),
    ],
)
def test_la_puerta_deja_pasar_solo_lo_del_telefono(method: str, path: str, ok: bool) -> None:
    assert allowed(method, path) is ok


def _inner() -> FastAPI:
    """La app del host, de mentira: devuelve qué cabeceras le llegaron."""
    app = FastAPI()

    @app.api_route("/{path:path}", methods=["GET", "POST", "PATCH", "DELETE"])
    async def echo(path: str, request: Request) -> JSONResponse:
        return JSONResponse({"path": "/" + path, "headers": dict(request.headers)})

    return app


def _paired(store: PhoneStore) -> str:
    code, _ = store.new_code(now=datetime.now(UTC))
    _, token = store.redeem(code, "Pixel", now=datetime.now(UTC))
    return token


def test_la_puerta_empareja_y_despues_exige_la_llave(store: PhoneStore) -> None:
    client = TestClient(PhoneDoor(_inner(), store))
    code, _ = store.new_code(now=datetime.now(UTC))
    assert client.get("/v1/bots").status_code == 401

    res = client.post("/v1/phone/pair", json={"code": code, "name": "Pixel"})
    assert res.status_code == 200
    token = res.json()["token"]
    assert client.get("/v1/phone/me", headers={"Authorization": f"Bearer {token}"}).json()["name"] == "Pixel"
    assert client.get("/v1/bots", headers={"Authorization": f"Bearer {token}"}).status_code == 200
    # El mismo código no sirve dos veces.
    assert client.post("/v1/phone/pair", json={"code": code}).status_code == 410


def test_adentro_va_la_clave_del_host_y_nunca_las_credenciales_del_telefono(
    store: PhoneStore, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("DAIMON_API_KEY", "clave-del-host")
    token = _paired(store)
    client = TestClient(PhoneDoor(_inner(), store))
    res = client.get(
        "/v1/bots",
        headers={
            "Authorization": f"Bearer {token}",
            "X-Daimon-Key": "inventada",
            "X-Daimon-Approval": "inventada",
            "Cookie": "s=1",
        },
    )
    headers = res.json()["headers"]
    assert headers["x-daimon-key"] == "clave-del-host"
    assert "authorization" not in headers
    assert "x-daimon-approval" not in headers
    assert "cookie" not in headers
    assert headers["x-daimon-device"].startswith("tel_")


def test_fuera_de_los_bots_la_puerta_no_deja_pasar_ni_con_llave(store: PhoneStore) -> None:
    token = _paired(store)
    client = TestClient(PhoneDoor(_inner(), store))
    auth = {"Authorization": f"Bearer {token}"}
    assert client.get("/v1/fs/read", headers=auth).status_code == 404
    assert client.post("/v1/bots/b/proposals/p/approve", headers=auth).status_code == 404
    assert client.post("/v1/phone/pairing-code", headers=auth).status_code == 404


def test_un_telefono_quitado_ya_no_entra(store: PhoneStore) -> None:
    token = _paired(store)
    client = TestClient(PhoneDoor(_inner(), store))
    store.revoke(store.devices()[0]["id"], now=datetime.now(UTC))
    assert client.get("/v1/bots", headers={"Authorization": f"Bearer {token}"}).status_code == 401


def test_la_terminal_no_pasa_por_la_puerta(store: PhoneStore) -> None:
    from starlette.websockets import WebSocketDisconnect

    client = TestClient(PhoneDoor(_inner(), store))
    with pytest.raises(WebSocketDisconnect), client.websocket_connect("/ws/pty"):
        pass


def test_demasiados_intentos_de_emparejar_se_frenan(store: PhoneStore) -> None:
    client = TestClient(PhoneDoor(_inner(), store))
    codes = [client.post("/v1/phone/pair", json={"code": "x"}).status_code for _ in range(12)]
    assert codes[:10] == [410] * 10
    assert codes[-1] == 429


def test_el_qr_lleva_la_direccion_y_un_codigo_que_sirve(store: PhoneStore, monkeypatch: pytest.MonkeyPatch) -> None:
    app = FastAPI()
    app.include_router(build_phone_router(store))
    client = TestClient(app)

    monkeypatch.delenv("DAIMON_PHONE_DOOR", raising=False)
    assert client.post("/v1/phone/pairing-code").status_code == 409

    monkeypatch.setenv("DAIMON_PHONE_DOOR", "1")
    monkeypatch.setenv("DAIMON_PHONE_URL", "http://192.168.1.135:8190/")
    res = client.post("/v1/phone/pairing-code").json()
    qr = json.loads(res["qr"])
    assert qr["daimon"] == 1
    assert qr["url"] == "http://192.168.1.135:8190"
    device, _ = store.redeem(qr["code"], "Pixel", now=datetime.now(UTC))

    status = client.get("/v1/phone").json()
    assert status["enabled"] is True
    assert [d["id"] for d in status["devices"]] == [device["id"]]
    assert client.delete(f"/v1/phone/devices/{device['id']}").json() == {"ok": True}
    assert client.delete(f"/v1/phone/devices/{device['id']}").status_code == 404


def test_por_la_puerta_el_telefono_llega_a_los_bots_del_host_real(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Sobre la app de verdad, con su control de clave prendido y el teléfono fuera de esta máquina."""
    from daimon_host.backends import StubBackend
    from daimon_host.server import create_app

    monkeypatch.setenv("DAIMON_API_KEY", "clave-del-host")
    app = create_app(local_backend=StubBackend(), cloud_backend=None, config_path=tmp_path / "host.json")
    store: PhoneStore = app.state.phone_store
    assert store.path == tmp_path / "phone.db"
    door = TestClient(PhoneDoor(app, store), client=("192.168.1.50", 50000))
    # Sin la puerta, desde la red el host pide su clave.
    assert TestClient(app, client=("192.168.1.50", 50000)).get("/v1/bots").status_code == 401

    token = _paired(store)
    res = door.get("/v1/bots", headers={"Authorization": f"Bearer {token}"})
    assert res.status_code == 200
    assert res.json()["creator"]["name"] == "Mr. Bot Boss"
    assert door.get("/v1/phone", headers={"Authorization": f"Bearer {token}"}).status_code == 404


def test_la_red_de_casa_es_la_de_la_ruta_por_defecto_aunque_haya_vpn() -> None:
    """9/11: con Cloudflare WARP prendido, la salida «elegida» era la del túnel."""
    from daimon_host.phone.routes import _default_interface

    table = (
        "Iface\tDestination\tGateway \tFlags\tRefCnt\tUse\tMetric\tMask\n"
        "docker0\t000011AC\t00000000\t0001\t0\t0\t0\t0000FFFF\n"
        "wlp0s20f3\t00000000\t0101A8C0\t0003\t0\t0\t600\t00000000\n"
    )
    assert _default_interface(table) == "wlp0s20f3"
    assert _default_interface("Iface\tDestination\n") is None


# --- Lo que la computadora le deja hacer al teléfono. ---


def test_de_fabrica_el_telefono_puede_lo_de_siempre_y_su_llave_vence_a_los_90_dias(store: PhoneStore) -> None:
    assert store.permissions() == {"terminal": True, "team": True, "idle_days": 90}


def test_los_permisos_se_guardan_y_rechazan_lo_que_no_es(store: PhoneStore, tmp_path: Path) -> None:
    store.set_permissions({"terminal": False, "idle_days": 30})
    assert PhoneStore(tmp_path / "phone.db").permissions() == {"terminal": False, "team": True, "idle_days": 30}
    for wrong in ({"terminal": "no"}, {"idle_days": 12}, {"idle_days": True}, {"root": True}):
        with pytest.raises(ValueError):
            store.set_permissions(wrong)
    assert store.permissions()["idle_days"] == 30
    # Se puede volver atrás.
    assert store.set_permissions({"terminal": True})["terminal"] is True


def test_una_llave_sin_usar_mas_que_el_plazo_vence_y_queda_quitada(store: PhoneStore) -> None:
    code, _ = store.new_code(now=T0)
    _, token = store.redeem(code, "Pixel", now=T0)
    assert store.device_for_token(token, now=T0 + timedelta(days=89)) is not None
    # Usada el día 89: el plazo cuenta desde ahí, así que a los 91 días de eso vence.
    assert store.device_for_token(token, now=T0 + timedelta(days=89 + 91)) is None
    assert store.devices() == []
    # Vencida queda quitada: volver a usarla tampoco sirve.
    assert store.device_for_token(token, now=T0 + timedelta(days=89 + 92)) is None


def test_con_nunca_la_llave_no_vence(store: PhoneStore) -> None:
    store.set_permissions({"idle_days": 0})
    code, _ = store.new_code(now=T0)
    _, token = store.redeem(code, "Pixel", now=T0)
    assert store.device_for_token(token, now=T0 + timedelta(days=3650)) is not None


def test_con_la_consola_apagada_la_puerta_la_cierra_y_lo_dice(store: PhoneStore) -> None:
    token = _paired(store)
    client = TestClient(PhoneDoor(_inner(), store))
    auth = {"Authorization": f"Bearer {token}"}
    pty = "/v1/agent-kernel/sessions/ses_1/pty"
    assert client.post(pty, headers=auth).status_code == 200
    store.set_permissions({"terminal": False})
    for method, path in (
        ("POST", pty),
        ("GET", pty),
        ("GET", f"{pty}/p1/stream"),
        ("POST", f"{pty}/p1/input"),
        ("DELETE", f"{pty}/p1"),
    ):
        res = client.request(method, path, headers=auth)
        assert res.status_code == 403, (method, path)
        assert "consola" in res.json()["detail"]
    # Lo demás de la sesión sigue.
    assert client.get("/v1/agent-kernel/sessions/ses_1/files", headers=auth).status_code == 200
    assert client.get("/v1/phone/me", headers=auth).json()["permissions"]["terminal"] is False


def test_con_el_equipo_apagado_se_ve_pero_no_se_cambia(store: PhoneStore) -> None:
    token = _paired(store)
    client = TestClient(PhoneDoor(_inner(), store))
    auth = {"Authorization": f"Bearer {token}"}
    store.set_permissions({"team": False})
    for method, path in (
        ("PUT", "/v1/policy"),
        ("PUT", "/v1/observer"),
        ("PUT", "/v1/provider-connections/tags/arquitecto"),
        ("PUT", "/v1/provider-connections/tags/peon/mode"),
        ("POST", "/v1/provider-connections/c1/activate"),
    ):
        assert client.request(method, path, headers=auth).status_code == 403, (method, path)
    assert client.get("/v1/policy", headers=auth).status_code == 200
    assert client.get("/v1/observer", headers=auth).status_code == 200
    # Los Ajustes (nombre, personalidad, ficha) siguen: no son del Equipo.
    assert client.patch("/v1/settings", headers=auth).status_code == 200


def test_los_permisos_se_cambian_solo_desde_la_computadora(store: PhoneStore) -> None:
    pc = FastAPI()
    pc.include_router(build_phone_router(store))
    local = TestClient(pc)
    assert local.get("/v1/phone").json()["permissions"]["terminal"] is True
    assert local.put("/v1/phone/permissions", json={"terminal": False}).json()["terminal"] is False
    assert local.put("/v1/phone/permissions", json={"idle_days": 5}).status_code == 422

    token = _paired(store)
    door = TestClient(PhoneDoor(_inner(), store))
    res = door.put("/v1/phone/permissions", json={"terminal": True}, headers={"Authorization": f"Bearer {token}"})
    assert res.status_code == 404
    assert store.permissions()["terminal"] is False


@pytest.mark.parametrize("value", [None, "", "  "])
def test_the_phone_door_stays_on_this_machine_unless_someone_opens_it(monkeypatch, value) -> None:
    """Sin la línea en el `.env` escuchaba en toda la red."""
    monkeypatch.delenv("DAIMON_PHONE_URL", raising=False)
    monkeypatch.delenv("DAIMON_PHONE_BIND", raising=False)
    if value is not None:
        monkeypatch.setenv("DAIMON_PHONE_BIND", value)
    assert door_bind() == "127.0.0.1"
    assert door_url() is None
