"""Smoke test for the co-pilot browser controller (real headless Chromium)."""

from __future__ import annotations

import asyncio
import json
import re
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

import pytest

from daimon_host.browser_session import BrowserSession, _slug


@pytest.fixture
def pagina():
    """Una página en esta máquina: las pruebas no necesitan internet."""

    class Pagina(BaseHTTPRequestHandler):
        def do_GET(self) -> None:
            self.send_response(200)
            self.send_header("Content-Type", "text/html")
            self.end_headers()
            self.wfile.write(b"<title>De prueba</title><h1>Hola</h1>")

        def log_message(self, *_args: object) -> None: ...

    with ThreadingHTTPServer(("127.0.0.1", 0), Pagina) as server:
        threading.Thread(target=server.serve_forever, daemon=True).start()
        yield f"http://127.0.0.1:{server.server_port}/"
        server.shutdown()


def test_navigate_and_frame(pagina: str) -> None:
    async def run() -> None:
        s = BrowserSession(width=800, height=600)
        assert s.url() == ""
        assert await s.frame() is None  # no frame before the first navigation
        await s.navigate(pagina)
        assert s.url() == pagina
        png = await s.frame()
        assert png is not None and png[:2] == b"\xff\xd8"  # JPEG magic bytes
        await s.close()

    asyncio.run(run())


def test_una_direccion_sin_http_se_abre_por_https() -> None:
    async def run() -> None:
        s = BrowserSession(width=800, height=600)
        page = await s._ensure()
        # El navegador de verdad, sin salir a la red: el pedido se contesta acá.
        await page.route("**/*", lambda route: route.fulfill(content_type="text/html", body="<h1>Hola</h1>"))
        await s.navigate("daimon.test/inicio")
        assert s.url() == "https://daimon.test/inicio"
        await s.close()

    asyncio.run(run())


def test_slug() -> None:
    assert _slug("My Site! @home") == "my-site-home"
    assert _slug("   ") == "pin"


def test_list_pins_reads_meta(tmp_path: Path) -> None:
    (tmp_path / "a.meta.json").write_text(json.dumps({"slug": "a", "name": "A", "url": "u"}))
    pins = BrowserSession(pins_dir=tmp_path).list_pins()
    assert len(pins) == 1 and pins[0]["slug"] == "a"


def test_pin_save_and_resume(tmp_path: Path, pagina: str) -> None:
    async def run() -> None:
        s = BrowserSession(pins_dir=tmp_path)
        await s.navigate(pagina)
        meta = await s.save_pin("Example")
        assert meta["slug"] == "example" and meta["url"] == pagina
        assert (tmp_path / "example.json").exists()  # storage_state persisted
        assert any(p["slug"] == "example" for p in s.list_pins())
        resumed = await s.resume_pin("example")
        assert resumed["url"] == pagina
        await s.close()

    asyncio.run(run())


COOKIES_PAGE = """<html><body style="height:4000px">
<h1>Dólar blue</h1><p>Compra $1.550</p>
<input aria-label="Buscar" value="viejo">
<button onclick="document.title='clickeado'">Ver más</button>
<iframe srcdoc="<button>Dentro del iframe</button>"></iframe>
<p style="position:absolute;top:3500px">Al fondo</p>
<div role="dialog" aria-label="Usamos cookies" style="position:fixed;top:100px;left:100px">
  <button onclick="this.parentElement.remove()">Rechazar todo</button></div>
</body></html>"""


async def _page_with(html: str) -> BrowserSession:
    s = BrowserSession(width=1280, height=800)
    page = await s._ensure()
    await page.set_content(html)
    s.navigated = True
    return s


def _ref(tree: str, name: str) -> str:
    line = next(line for line in tree.splitlines() if name in line)
    return line.split("[ref=")[1].split("]")[0]


def test_snapshot_reads_the_tree_with_the_dialog_first_and_the_iframe() -> None:
    async def run() -> None:
        s = await _page_with(COOKIES_PAGE)
        snap = await s.snapshot()
        tree = snap["tree"]
        assert tree.startswith("Diálogo abierto (cerralo primero):")
        assert "Rechazar todo" in tree.split("\n\n")[0]
        assert "Compra $1.550" in tree and "Dentro del iframe" in tree
        assert "Al fondo" not in tree and snap["screens_below"] > 3
        await s.close()

    asyncio.run(run())


def test_click_by_ref_goes_through_and_closes_the_dialog() -> None:
    async def run() -> None:
        s = await _page_with(COOKIES_PAGE)
        tree = (await s.snapshot())["tree"]
        await s.click_ref(_ref(tree, "Rechazar todo"))
        assert "Diálogo abierto" not in (await s.snapshot())["tree"]
        await s.close()

    asyncio.run(run())


def test_click_on_a_covered_element_says_what_covers_it() -> None:
    async def run() -> None:
        s = await _page_with(
            '<button onclick="document.title=1">Debajo</button>'
            '<div style="position:fixed;inset:0;background:#fff">Tapa todo</div>'
        )
        ref = _ref((await s.snapshot())["tree"], "Debajo")
        try:
            await s.click_ref(ref)
        except ValueError as exc:
            assert "otro elemento lo tapa" in str(exc)
        else:
            raise AssertionError("el click pasó a través de lo que lo tapa")
        page = await s._ensure()
        assert await page.title() == ""
        await s.close()

    asyncio.run(run())


def test_fill_by_ref_replaces_what_was_there() -> None:
    async def run() -> None:
        s = await _page_with(COOKIES_PAGE)
        await s.fill_ref(_ref((await s.snapshot())["tree"], 'textbox "Buscar"'), "dólar")
        page = await s._ensure()
        assert await page.input_value("input") == "dólar"
        await s.close()

    asyncio.run(run())


def test_a_ref_that_is_not_a_ref_is_refused_before_reaching_the_selector() -> None:
    async def run() -> None:
        s = await _page_with(COOKIES_PAGE)
        for bad in ("e1 >> text=x", "css=button", "12"):
            try:
                await s.click_ref(bad)
            except ValueError as exc:
                assert "ref desconocido" in str(exc)
            else:
                raise AssertionError(f"aceptó {bad!r}")
        await s.close()

    asyncio.run(run())


def test_scrolling_changes_what_the_model_sees() -> None:
    async def run() -> None:
        s = await _page_with(COOKIES_PAGE)
        before = (await s.snapshot())["tree"]
        await s.scroll(3000)
        after = await s.snapshot()
        assert "Al fondo" in after["tree"] and after["tree"] != before and after["screens_above"] > 3
        await s.close()

    asyncio.run(run())


def test_frame_does_not_wait_for_an_action_in_progress() -> None:
    async def run() -> None:
        s = await _page_with(COOKIES_PAGE)
        async with s._lock:  # una acción del agente en curso
            png = await asyncio.wait_for(s.frame(), timeout=5)
        assert png is not None and png[:2] == b"\xff\xd8"
        await s.close()

    asyncio.run(run())


ARTICLE_PAGE = """<html><body>
<nav>Inicio · Docs · Blog · Precios</nav>
<main><h1>Edit formats</h1><p>Primer párrafo.</p>
<p style="margin-top:5000px">Dato del fondo: udiff para GPT-4 Turbo.</p></main>
<footer>© pie de página</footer>
<p hidden>oculto</p>
</body></html>"""


def test_page_text_trae_el_articulo_entero_aunque_no_este_en_pantalla() -> None:
    async def run() -> None:
        s = await _page_with(ARTICLE_PAGE)
        assert "Dato del fondo" not in (await s.snapshot())["tree"]  # lo visible no lo trae
        text = await s.page_text()
        assert "Edit formats" in text and "Dato del fondo: udiff" in text
        assert "Precios" not in text and "pie de página" not in text and "oculto" not in text
        await s.close()

    asyncio.run(run())


def test_page_text_sin_main_trae_el_cuerpo() -> None:
    async def run() -> None:
        s = await _page_with("<html><body><div>Sólo un div</div><p>y un párrafo</p></body></html>")
        assert (await s.page_text()).split() == ["Sólo", "un", "div", "y", "un", "párrafo"]
        await s.close()

    asyncio.run(run())


def test_no_abre_archivos_del_disco():
    async def run() -> None:
        for url in ("file:///etc/passwd", "FILE:///etc/passwd", "chrome://settings", "view-source:file:///etc/passwd"):
            with pytest.raises(ValueError):
                await BrowserSession().navigate(url)

    asyncio.run(run())


def test_el_navegador_del_agente_no_llega_a_los_servicios_de_daimon(monkeypatch, tmp_path):
    """Con Chromium de verdad: el puerto del host no se abre; el de lo que se está programando, sí."""
    import http.server
    import threading

    class Page(http.server.BaseHTTPRequestHandler):
        def do_GET(self) -> None:
            self.send_response(200)
            self.end_headers()
            self.wfile.write(b"<h1>hola</h1>")

        def log_message(self, *args: object) -> None:
            return

    servers = [http.server.ThreadingHTTPServer(("127.0.0.1", 0), Page) for _ in range(2)]
    for server in servers:
        threading.Thread(target=server.serve_forever, daemon=True).start()
    own, project = (server.server_address[1] for server in servers)
    monkeypatch.setenv("DAIMON_HOST_PORT", str(own))

    async def run() -> None:
        session = BrowserSession(pins_dir=tmp_path)
        try:
            await session.navigate(f"http://127.0.0.1:{project}/")
            for host in ("127.0.0.1", "localhost", "0.0.0.0", "[::1]", "2130706433"):
                with pytest.raises(Exception, match="ERR_"):
                    await session.navigate(f"http://{host}:{own}/")
        finally:
            await session.close()

    asyncio.run(run())
    for server in servers:
        server.shutdown()


def test_ningun_servicio_de_daimon_queda_afuera_de_la_lista(monkeypatch):
    from daimon_host import d_control_gate, daimon_o_puerta, mismem_viewer_gate
    from daimon_host.browser_session import OWN_PORTS, _own_services_unreachable

    for gate in (d_control_gate, daimon_o_puerta, mismem_viewer_gate):
        assert str(gate.DEFAULT_PORT) in OWN_PORTS.values()
    # Los que nombra el lanzador, con su puerto: uno nuevo tiene que sumarse acá.
    launcher = (Path(__file__).resolve().parents[3] / "scripts" / "daimon").read_text(encoding="utf-8")
    named = dict(re.findall(r"scoped_port (DAIMON_\w+) (\d+)", launcher))
    # La pantalla sola no abre nada: lo que pide va al host, que ya está cerrado.
    named.pop("DAIMON_SHELL_PORT")
    assert named and named.items() <= OWN_PORTS.items()
    monkeypatch.setenv("DAIMON_D_CONTROL_PORT", "9184")
    assert "MAP *:9184 " in _own_services_unreachable()


def test_si_chromium_no_arranca_no_queda_playwright_prendido(monkeypatch):
    import playwright.async_api

    stopped = []

    class Driver:
        class chromium:
            @staticmethod
            async def launch(**_: object) -> None:
                raise RuntimeError("falta chromium")

        async def stop(self) -> None:
            stopped.append(True)

    class Starter:
        async def start(self) -> Driver:
            return Driver()

    monkeypatch.setattr(playwright.async_api, "async_playwright", Starter)
    session = BrowserSession()
    with pytest.raises(RuntimeError, match="falta chromium"):
        asyncio.run(session.navigate("  http://example.com "))
    assert stopped == [True] and session._pw is None


def test_sin_chromium_lo_baja_una_vez_y_abre_y_otro_error_no_baja_nada(monkeypatch: pytest.MonkeyPatch) -> None:
    from types import SimpleNamespace

    from daimon_host import browser_session

    bajadas: list[int] = []

    async def install() -> None:
        bajadas.append(1)

    monkeypatch.setattr(browser_session, "_install_chromium", install)

    def with_errors(*errors: str) -> BrowserSession:
        pending = list(errors)

        async def launch(**_: object) -> str:
            if pending:
                raise RuntimeError(pending.pop(0))
            return "navegador"

        session = BrowserSession()
        session._pw = SimpleNamespace(chromium=SimpleNamespace(launch=launch))
        return session

    falta = "BrowserType.launch: Executable doesn't exist at /x/chrome-headless-shell"
    assert asyncio.run(with_errors(falta)._launch()) == "navegador"
    assert bajadas == [1]
    with pytest.raises(RuntimeError, match="librería"):
        asyncio.run(with_errors("falta una librería")._launch())
    assert bajadas == [1]


def test_si_la_bajada_del_navegador_falla_lo_dice(monkeypatch: pytest.MonkeyPatch) -> None:
    from daimon_host import browser_session

    monkeypatch.setattr(browser_session.sys, "executable", "/bin/false")
    with pytest.raises(RuntimeError, match="revisá la conexión"):
        asyncio.run(browser_session._install_chromium())
