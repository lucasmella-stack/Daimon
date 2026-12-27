"""Tus sesiones en el navegador de la computadora del bot: cifrado, filas, filtros y la API de allá."""

from __future__ import annotations

import base64
import importlib.util
import io
import sqlite3
import sys
from pathlib import Path

import httpx
import pytest

from daimon_host.bot_computer_cookies import DURACION_SESION, cifrar_v10, filas, llevar
from daimon_host.bot_computers import ComputadoraError
from daimon_host.cookies_navegador import _descifrar_v10

AHORA = 1_800_000_000.0


def _cookie(**over):
    base = {
        "name": "s",
        "value": "v",
        "domain": ".github.com",
        "path": "/",
        "expires": AHORA + 100,
        "httpOnly": True,
        "secure": True,
        "sameSite": "Lax",
    }
    return {**base, **over}


@pytest.mark.parametrize("con_hash", [True, False])
def test_lo_cifrado_lo_descifra_el_lector_de_chromium(con_hash: bool) -> None:
    cifrado = cifrar_v10("valor con ñ", ".github.com", con_hash=con_hash)
    assert cifrado.startswith(b"v10")
    assert _descifrar_v10(cifrado, con_hash=con_hash) == "valor con ñ"


def test_las_filas_como_las_guarda_chromium() -> None:
    [fila] = filas([_cookie()], 24, ahora=AHORA)
    assert fila["host_key"] == ".github.com" and fila["samesite"] == 1 and fila["source_scheme"] == 2
    assert fila["source_port"] == 443 and fila["is_httponly"] == 1 and fila["is_persistent"] == 1
    assert fila["expires_utc"] == int((AHORA + 100 + 11_644_473_600) * 1_000_000)
    valor = base64.b64decode(fila["encrypted_value"])
    assert _descifrar_v10(valor, con_hash=True) == "v"


def test_vencidas_no_van_y_las_de_sesion_duran_una_semana() -> None:
    salida = filas([_cookie(name="vieja", expires=AHORA - 1), _cookie(name="sesion", expires=-1)], 24, ahora=AHORA)
    assert [f["name"] for f in salida] == ["sesion"]
    assert salida[0]["expires_utc"] == int((AHORA + DURACION_SESION + 11_644_473_600) * 1_000_000)


# --- llevar -----------------------------------------------------------------------------------------


class Cookies:
    def importados(self):
        return [{"domain": "github.com"}, {"domain": "notion.so"}]

    def todas(self):
        return [_cookie(), _cookie(domain="api.github.com", name="a"), _cookie(domain=".notion.so", name="n")]


class Pcs:
    def __init__(self, control="bot"):
        self._control = control

    def control(self, bot_id):
        return self._control

    def api(self, bot_id):
        return "http://127.0.0.1:49002", "tok"


def _api():
    pedidos = []

    def responder(request: httpx.Request) -> httpx.Response:
        pedidos.append(request)
        assert request.headers["authorization"] == "Bearer tok"
        if request.url.path == "/cookies/version":
            return httpx.Response(200, json={"version": 24})
        return httpx.Response(200, json={"written": 1})

    return pedidos, httpx.MockTransport(responder)


def test_solo_van_las_del_sitio_elegido() -> None:
    pedidos, transporte = _api()
    hecho = llevar(Pcs(), Cookies(), "bot_1", ["github.com"], transport=transporte)  # type: ignore[arg-type]
    assert hecho == {"github.com": 2}
    import json

    filas_enviadas = json.loads(pedidos[-1].content)["rows"]
    assert sorted(f["host_key"] for f in filas_enviadas) == [".github.com", "api.github.com"]
    assert all("value" not in f for f in filas_enviadas)  # sólo cifradas


def test_un_sitio_que_no_trajiste_no_va() -> None:
    pedidos, transporte = _api()
    with pytest.raises(ComputadoraError):
        llevar(Pcs(), Cookies(), "bot_1", ["banco.com"], transport=transporte)  # type: ignore[arg-type]
    assert pedidos == []


def test_con_el_control_tomado_no_cierra_su_navegador() -> None:
    pedidos, transporte = _api()
    with pytest.raises(ComputadoraError):
        llevar(Pcs("persona"), Cookies(), "bot_1", ["github.com"], transport=transporte)  # type: ignore[arg-type]
    assert pedidos == []


# --- la API de la computadora ----------------------------------------------------------------------

_ESQUEMA = (
    "CREATE TABLE meta(key LONGVARCHAR NOT NULL UNIQUE PRIMARY KEY, value LONGVARCHAR);"
    "INSERT INTO meta VALUES('version','24');"
    "CREATE TABLE cookies(creation_utc INTEGER NOT NULL,host_key TEXT NOT NULL,top_frame_site_key TEXT NOT NULL,"
    "name TEXT NOT NULL,value TEXT NOT NULL,encrypted_value BLOB NOT NULL,path TEXT NOT NULL,expires_utc INTEGER NOT NULL,"
    "is_secure INTEGER NOT NULL,is_httponly INTEGER NOT NULL,last_access_utc INTEGER NOT NULL,has_expires INTEGER NOT NULL,"
    "is_persistent INTEGER NOT NULL,priority INTEGER NOT NULL,samesite INTEGER NOT NULL,source_scheme INTEGER NOT NULL,"
    "source_port INTEGER NOT NULL,last_update_utc INTEGER NOT NULL,source_type INTEGER NOT NULL,has_cross_site_ancestor INTEGER NOT NULL);"
    "CREATE UNIQUE INDEX cookies_unique_index ON cookies(host_key, top_frame_site_key, has_cross_site_ancestor, name, path, source_scheme, source_port);"
)


@pytest.fixture
def api(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    ruta = Path(__file__).resolve().parents[2] / "bot-computer" / "api.py"
    monkeypatch.setattr(sys, "stdin", io.StringIO("token\n"))
    spec = importlib.util.spec_from_file_location("api_computadora", ruta)
    modulo = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(modulo)  # type: ignore[union-attr]
    base = tmp_path / "Cookies"
    sqlite3.connect(base).executescript(_ESQUEMA)
    monkeypatch.setattr(modulo, "COOKIES", str(base))
    cerrados = []
    monkeypatch.setattr(modulo, "_cerrar_navegador", lambda: cerrados.append(1))
    return modulo, base, cerrados


def test_la_api_escribe_en_la_base_de_chromium_y_reemplaza(api) -> None:
    modulo, base, cerrados = api
    filas_ = filas([_cookie(value="uno")], 24, ahora=AHORA)
    assert modulo.escribir_cookies(filas_) == 1
    assert modulo.escribir_cookies(filas([_cookie(value="dos")], 24, ahora=AHORA)) == 1
    guardadas = sqlite3.connect(base).execute("SELECT host_key, name, value, encrypted_value FROM cookies").fetchall()
    assert len(guardadas) == 1 and guardadas[0][2] == ""
    assert _descifrar_v10(guardadas[0][3], con_hash=True) == "dos"
    assert cerrados == [1, 1]
    assert modulo.version_cookies() == 24


@pytest.mark.parametrize(
    "malas",
    [
        None,
        [{"host_key": "a"}],
        [{"host_key": "a", "name": "b", "encrypted_value": "no es base64!"}],
        [{"host_key": "a", "name": "b", "encrypted_value": "", "sql": "x"}],
    ],
)
def test_la_api_rechaza_filas_raras_sin_tocar_nada(api, malas) -> None:
    modulo, base, cerrados = api
    with pytest.raises(ValueError):
        modulo.escribir_cookies(malas)
    assert cerrados == [] and sqlite3.connect(base).execute("SELECT count(*) FROM cookies").fetchone()[0] == 0
