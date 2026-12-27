"""Importar la sesión del navegador de la persona: sólo los dominios pedidos, cifrada, y nunca vuelve."""

from __future__ import annotations

import asyncio
import hashlib
import json
import sqlite3
import stat
import time
from pathlib import Path

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from daimon_host.cookies_navegador import (
    BovedaCookies,
    ImportacionInvalida,
    _clave_v10,
    leer,
    perfiles,
    validar_dominios,
)
from daimon_host.routes.cookies_routes import build_cookies_router

SECRETO = "valor-SECRETO-de-sesion"
_EPOCA = 11_644_473_600


def _cifrar_v10(valor: str, host: str, *, con_hash: bool) -> bytes:
    from cryptography.hazmat.primitives.ciphers import Cipher, algorithms, modes
    from cryptography.hazmat.primitives.padding import PKCS7

    plano = (hashlib.sha256(host.encode()).digest() if con_hash else b"") + valor.encode()
    relleno = PKCS7(128).padder()
    datos = relleno.update(plano) + relleno.finalize()
    cifrador = Cipher(algorithms.AES(_clave_v10()), modes.CBC(b" " * 16)).encryptor()
    return b"v10" + cifrador.update(datos) + cifrador.finalize()


def _chromium(casa: Path, *, version: int = 24, perfil: str = "Default") -> Path:
    carpeta = casa / "snap/chromium/common/chromium" / perfil
    carpeta.mkdir(parents=True)
    base = carpeta / "Cookies"
    futuro = int((time.time() + 86400 + _EPOCA) * 1_000_000)
    pasado = int((time.time() - 86400 + _EPOCA) * 1_000_000)
    with sqlite3.connect(base) as c:
        c.execute("CREATE TABLE meta (key TEXT, value TEXT)")
        c.execute("INSERT INTO meta VALUES ('version', ?)", (str(version),))
        c.execute(
            "CREATE TABLE cookies (host_key TEXT, name TEXT, value TEXT, encrypted_value BLOB, path TEXT,"
            " expires_utc INTEGER, is_secure INTEGER, is_httponly INTEGER, samesite INTEGER)"
        )
        filas = [
            (
                ".github.com",
                "user_session",
                "",
                _cifrar_v10(SECRETO, ".github.com", con_hash=version >= 24),
                "/",
                futuro,
                1,
                1,
                1,
            ),
            (
                "api.github.com",
                "token_corto",
                "",
                _cifrar_v10("abc", "api.github.com", con_hash=version >= 24),
                "/",
                0,
                1,
                0,
                -1,
            ),
            (
                ".github.com",
                "vencida",
                "",
                _cifrar_v10("vieja", ".github.com", con_hash=version >= 24),
                "/",
                pasado,
                1,
                0,
                1,
            ),
            (".github.com", "del_llavero", "", b"v11" + b"x" * 32, "/", futuro, 1, 0, 1),
            (
                "notgithub.com",
                "ajena",
                "",
                _cifrar_v10("no", "notgithub.com", con_hash=version >= 24),
                "/",
                futuro,
                1,
                0,
                1,
            ),
            (
                ".gitlab.com",
                "otra",
                "",
                _cifrar_v10("otra", ".gitlab.com", con_hash=version >= 24),
                "/",
                futuro,
                0,
                0,
                0,
            ),
        ]
        c.executemany("INSERT INTO cookies VALUES (?,?,?,?,?,?,?,?,?)", filas)
    return base


def _firefox(casa: Path) -> Path:
    raiz = casa / "snap/firefox/common/.mozilla/firefox"
    (raiz / "abc.default").mkdir(parents=True)
    (raiz / "profiles.ini").write_text("[Profile0]\nName=default\nIsRelative=1\nPath=abc.default\n", encoding="utf-8")
    base = raiz / "abc.default" / "cookies.sqlite"
    with sqlite3.connect(base) as c:
        c.execute(
            "CREATE TABLE moz_cookies (host TEXT, name TEXT, value TEXT, path TEXT, expiry INTEGER,"
            " isSecure INTEGER, isHttpOnly INTEGER, sameSite INTEGER)"
        )
        c.execute(
            "INSERT INTO moz_cookies VALUES ('.notion.so', 'token_v2', ?, '/', ?, 1, 1, 1)",
            (SECRETO, int(time.time()) + 3600),
        )
        c.execute("INSERT INTO moz_cookies VALUES ('.otro.com', 'x', 'y', '/', ?, 0, 0, 0)", (int(time.time()) + 3600,))
    return base


@pytest.fixture
def casa(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    raiz = tmp_path / "casa"
    raiz.mkdir()
    monkeypatch.setenv("DAIMON_NAVEGADORES_HOME", str(raiz))
    return raiz


def _perfil(navegador: str):
    return next(p for p in perfiles() if p.navegador == navegador)


@pytest.mark.parametrize("version", [18, 24])
def test_chromium_v10_only_the_asked_domain_and_not_expired(casa: Path, version: int) -> None:
    _chromium(casa, version=version)
    por_dominio, sin_leer = leer(_perfil("Chromium"), ["github.com"])
    nombres = sorted(c["name"] for c in por_dominio["github.com"])
    # Ni la vencida, ni la de notgithub.com, ni la de gitlab; la del llavero se cuenta aparte.
    assert nombres == ["token_corto", "user_session"] and sin_leer == 1
    sesion = next(c for c in por_dominio["github.com"] if c["name"] == "user_session")
    assert sesion["value"] == SECRETO and sesion["httpOnly"] and sesion["secure"] and sesion["sameSite"] == "Lax"
    assert sesion["expires"] > time.time()
    corto = next(c for c in por_dominio["github.com"] if c["name"] == "token_corto")
    # La de sesión (muere al cerrar el navegador) en Daimon vence a los 7 días.
    assert 6.9 * 86400 < corto["expires"] - time.time() <= 7 * 86400 and corto["domain"] == "api.github.com"


def test_firefox_plain(casa: Path) -> None:
    _firefox(casa)
    por_dominio, sin_leer = leer(_perfil("Firefox"), ["notion.so"])
    assert [c["value"] for c in por_dominio["notion.so"]] == [SECRETO] and sin_leer == 0


def test_the_profiles_list_names_only(casa: Path) -> None:
    _chromium(casa)
    _chromium(casa, perfil="Profile 1")
    _firefox(casa)
    publicos = [p.publico() for p in perfiles()]
    assert [p["label"] for p in publicos] == ["Chromium · Default", "Chromium · Profile 1", "Firefox · default"]
    assert all(set(p) == {"id", "browser", "profile", "label"} for p in publicos)


@pytest.mark.parametrize(
    "malo", [[], ["com"], ["*.github.com"], ["github"], ["git hub.com"], [7], "github.com", ["x.com"] * 21]
)
def test_bad_domains_are_refused(malo) -> None:
    with pytest.raises(ImportacionInvalida):
        validar_dominios(malo)


def test_domains_are_normalized() -> None:
    assert validar_dominios(["https://www.GitHub.com/login", ".notion.so", "github.com"]) == ["github.com", "notion.so"]


def test_the_route_imports_encrypted_and_never_returns_values(casa: Path, tmp_path: Path) -> None:
    _chromium(casa)
    boveda = BovedaCookies(tmp_path / "host.json")
    sumadas: list[list[dict]] = []
    quitadas: list[str] = []
    app = FastAPI()
    app.include_router(build_cookies_router(boveda, al_importar=sumadas.append, al_quitar=quitadas.append))
    client = TestClient(app, base_url="http://127.0.0.1")
    estado = client.get("/v1/browser/cookies").json()
    perfil = estado["profiles"][0]["id"]
    respuesta = client.post(
        "/v1/browser/cookies", json={"profile": perfil, "domains": ["github.com", "gitlab.com", "nada.com"]}
    )
    assert respuesta.status_code == 200 and SECRETO not in respuesta.text
    assert respuesta.json() == {
        "imported": [
            {"domain": "github.com", "count": 2},
            {"domain": "gitlab.com", "count": 1},
            {"domain": "nada.com", "count": 0},
        ],
        "unreadable": 1,
    }
    assert len(sumadas) == 1 and len(sumadas[0]) == 3
    lista = client.get("/v1/browser/cookies").json()["imported"]
    assert {(i["domain"], i["count"], i["source"]) for i in lista} == {
        ("github.com", 2, "Chromium · Default"),
        ("gitlab.com", 1, "Chromium · Default"),
    }
    assert SECRETO not in client.get("/v1/browser/cookies").text
    archivo = tmp_path / "browser-cookies.json"
    assert stat.S_IMODE(archivo.stat().st_mode) == 0o600 and SECRETO not in archivo.read_text(encoding="utf-8")
    assert any(c["value"] == SECRETO for c in boveda.todas())

    assert client.delete("/v1/browser/cookies/github.com").json() == {"ok": True}
    assert quitadas == ["github.com"] and all(c["domain"] != ".github.com" for c in boveda.todas())
    assert client.delete("/v1/browser/cookies/github.com").status_code == 404


def test_the_route_refuses_an_unknown_profile_and_bad_domains(casa: Path, tmp_path: Path) -> None:
    _chromium(casa)
    app = FastAPI()
    app.include_router(build_cookies_router(BovedaCookies(tmp_path / "host.json")))
    client = TestClient(app, base_url="http://127.0.0.1")
    assert client.post("/v1/browser/cookies", json={"profile": "otro", "domains": ["github.com"]}).status_code == 400
    perfil = client.get("/v1/browser/cookies").json()["profiles"][0]["id"]
    malo = client.post("/v1/browser/cookies", json={"profile": perfil, "domains": ["*.com"]})
    assert malo.status_code == 400 and "no parece un dominio" in malo.json()["detail"]
    assert (
        client.post("/v1/browser/cookies", content="no-json", headers={"Content-Type": "application/json"}).status_code
        == 400
    )


def test_it_reads_a_copy_and_leaves_the_browser_files_alone(casa: Path) -> None:
    base = _chromium(casa)
    antes = (base.stat().st_mtime_ns, base.read_bytes())
    leer(_perfil("Chromium"), ["github.com"])
    assert (base.stat().st_mtime_ns, base.read_bytes()) == antes


def test_values_never_reach_the_logs(casa: Path, tmp_path: Path, caplog: pytest.LogCaptureFixture) -> None:
    caplog.set_level("DEBUG")
    _chromium(casa)
    app = FastAPI()
    app.include_router(build_cookies_router(BovedaCookies(tmp_path / "host.json")))
    client = TestClient(app, base_url="http://127.0.0.1")
    perfil = client.get("/v1/browser/cookies").json()["profiles"][0]["id"]
    client.post("/v1/browser/cookies", json={"profile": perfil, "domains": ["github.com"]})
    assert SECRETO not in caplog.text


def test_the_daimon_browser_starts_with_the_imported_session(tmp_path: Path) -> None:
    pytest.importorskip("playwright")
    from daimon_host.browser_session import BrowserSession

    cookie = {
        "name": "s",
        "value": SECRETO,
        "domain": ".ejemplo.test",
        "path": "/",
        "expires": -1,
        "httpOnly": True,
        "secure": False,
        "sameSite": "Lax",
    }

    async def prueba() -> None:
        sesion = BrowserSession(pins_dir=tmp_path / "pins")
        sesion.cookies_importadas = lambda: [cookie]
        try:
            pagina = await sesion._ensure()
            assert [c["value"] for c in await pagina.context.cookies()] == [SECRETO]
            await sesion.agregar_cookies([{**cookie, "name": "t", "domain": "sub.otro.test"}])
            assert len(await pagina.context.cookies()) == 2
            await sesion.quitar_cookies("ejemplo.test")
            assert [c["domain"] for c in await pagina.context.cookies()] == ["sub.otro.test"]
        finally:
            await sesion.close()

    asyncio.run(prueba())


def test_the_host_mounts_the_routes(tmp_path: Path, casa: Path) -> None:
    from daimon_host.backends import StubBackend
    from daimon_host.server import create_app

    app = create_app(local_backend=StubBackend(), cloud_backend=None, config_path=tmp_path / "host.json")
    assert TestClient(app, base_url="http://127.0.0.1").get("/v1/browser/cookies").json() == {
        "locked": False,
        "profiles": [],
        "imported": [],
    }


def test_samesite_none_without_secure_becomes_lax(casa: Path) -> None:
    _chromium(casa)
    por_dominio, _ = leer(_perfil("Chromium"), ["gitlab.com"])
    assert [(c["sameSite"], c["secure"]) for c in por_dominio["gitlab.com"]] == [("Lax", False)]


def _cliente(casa: Path, tmp_path: Path, **kwargs):
    _chromium(casa)
    boveda = BovedaCookies(tmp_path / "host.json")
    app = FastAPI()
    app.include_router(build_cookies_router(boveda, **kwargs))
    client = TestClient(app, base_url="http://127.0.0.1")
    return client, boveda, client.get("/v1/browser/cookies").json()["profiles"][0]["id"]


def test_a_web_page_cannot_trigger_an_import(casa: Path, tmp_path: Path) -> None:
    client, boveda, perfil = _cliente(casa, tmp_path)
    cuerpo = json.dumps({"profile": perfil, "domains": ["github.com"]})
    # El POST «simple» que una página puede mandar sin permiso previo: texto plano.
    simple = client.post("/v1/browser/cookies", content=cuerpo, headers={"Content-Type": "text/plain"})
    assert simple.status_code == 415
    ajena = client.post(
        "/v1/browser/cookies",
        content=cuerpo,
        headers={"Content-Type": "application/json", "Origin": "https://evil.example"},
    )
    assert ajena.status_code == 403
    rebinding = TestClient(client.app, base_url="http://evil.example").post(
        "/v1/browser/cookies", json={"profile": perfil, "domains": ["github.com"]}
    )
    assert rebinding.status_code == 403
    assert boveda.importados() == []
    # Desde la app (sin Origin, o el de casa) sí.
    assert client.post("/v1/browser/cookies", json={"profile": perfil, "domains": ["github.com"]}).status_code == 200


@pytest.mark.parametrize("sufijo", ["com.ar", "co.uk", "gob.ar", "github.io", "vercel.app", "herokuapp.com"])
def test_public_suffixes_are_refused(sufijo: str) -> None:
    with pytest.raises(ImportacionInvalida, match="sufijo que comparten muchos sitios"):
        validar_dominios([sufijo])
    assert validar_dominios([f"banco.{sufijo}"]) == [f"banco.{sufijo}"]


def test_reimporting_without_a_session_removes_the_old_copy(casa: Path, tmp_path: Path) -> None:
    quitadas: list[str] = []
    client, boveda, perfil = _cliente(casa, tmp_path, al_quitar=quitadas.append)
    boveda.guardar(
        "notion.so", [{"name": "vieja", "value": "x", "domain": ".notion.so", "path": "/", "expires": -1}], "antes"
    )
    respuesta = client.post("/v1/browser/cookies", json={"profile": perfil, "domains": ["notion.so"]}).json()
    assert respuesta["imported"] == [{"domain": "notion.so", "count": 0}]
    assert boveda.importados() == [] and quitadas == ["notion.so"]


def test_starting_over_also_clears_the_open_browser(casa: Path, tmp_path: Path) -> None:
    quitadas: list[str] = []
    client, boveda, perfil = _cliente(casa, tmp_path, al_quitar=quitadas.append)
    client.post("/v1/browser/cookies", json={"profile": perfil, "domains": ["github.com", "gitlab.com"]})
    assert client.delete("/v1/browser/cookies").json() == {"ok": True}
    assert sorted(quitadas) == ["github.com", "gitlab.com"] and boveda.importados() == []


def test_an_unreadable_profile_is_a_plain_error(casa: Path, tmp_path: Path) -> None:
    client, _, perfil = _cliente(casa, tmp_path)
    base = next(p.base for p in perfiles() if p.id == perfil)
    for romper in (lambda: base.write_bytes(b"esto no es sqlite"), lambda: base.chmod(0)):
        romper()
        respuesta = client.post("/v1/browser/cookies", json={"profile": perfil, "domains": ["github.com"]})
        assert (
            respuesta.status_code == 400
            and respuesta.json()["detail"] == "No se pudo leer las cookies de ese navegador."
        )
    base.chmod(0o600)


def test_a_pin_never_keeps_the_imported_session(tmp_path: Path) -> None:
    pytest.importorskip("playwright")
    import json as _json

    from daimon_host.browser_session import BrowserSession

    importada = {
        "name": "s",
        "value": SECRETO,
        "domain": ".ejemplo.test",
        "path": "/",
        "expires": -1,
        "httpOnly": True,
        "secure": False,
        "sameSite": "Lax",
    }
    propia = {**importada, "name": "propia", "value": "de-la-sesion-de-daimon"}

    async def prueba() -> None:
        sesion = BrowserSession(pins_dir=tmp_path / "pins")
        sesion.cookies_importadas = lambda: [importada]
        try:
            pagina = await sesion._ensure()
            await pagina.context.add_cookies([propia])
            await sesion.save_pin("trabajo")
        finally:
            await sesion.close()

    asyncio.run(prueba())
    archivo = tmp_path / "pins" / "trabajo.json"
    assert stat.S_IMODE(archivo.stat().st_mode) == 0o600
    guardado = archivo.read_text(encoding="utf-8")
    assert SECRETO not in guardado and "de-la-sesion-de-daimon" in guardado
    assert [c["name"] for c in _json.loads(guardado)["cookies"]] == ["propia"]


def test_the_values_go_only_to_the_native_side_with_the_approval_key(
    casa: Path, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """El Navegador de la app recibe las sesiones por acá: sin la clave de esta compu, o desde una página, nada."""
    monkeypatch.setattr("daimon_host.routes.cookies_routes.approval_header_ok", lambda valor: valor == "la-clave")
    client, boveda, _ = _cliente(casa, tmp_path)
    boveda.guardar("github.com", [{"name": "sid", "value": SECRETO, "domain": ".github.com", "expires": 9e9}], "x")
    boveda.guardar("notion.so", [{"name": "sid", "value": "otra", "domain": "notion.so", "expires": 9e9}], "x")
    ruta = "/v1/browser/cookies/values?domains=github.com"
    clave = {"x-daimon-approval": "la-clave"}

    for cabeceras in ({}, {"x-daimon-approval": "otra"}, {**clave, "origin": "http://localhost:5273"}):
        negada = client.get(ruta, headers=cabeceras)
        assert negada.status_code == 403
        assert SECRETO not in negada.text
    ajeno = TestClient(client.app, base_url="http://evil.example").get(ruta, headers=clave)
    assert ajeno.status_code == 403

    respuesta = client.get(ruta, headers=clave)
    assert [c["value"] for c in respuesta.json()["cookies"]] == [SECRETO]
    assert respuesta.headers["cache-control"] == "no-store"
    assert client.get("/v1/browser/cookies/values", headers=clave).json() == {"cookies": []}
