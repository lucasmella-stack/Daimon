"""A headless Playwright browser the agent + user co-drive, streamed to the panel.

One shared session: launches Chromium lazily on first navigate, exposes navigate/click/
scroll/type/key + a JPEG frame for the panel. server.py exposes it over HTTP (GET
/v1/browser/frame + POST /v1/browser/action) because host-rs proxies HTTP but not
WebSockets. Persistence (storage_state for pin/resume) is layered on top in a later step.
"""

from __future__ import annotations

import asyncio
import contextlib
import json
import logging
import os
import re
import sys
from collections.abc import Callable
from pathlib import Path
from typing import Any

from .browser_tree import MAX_TREE_CHARS, compact_tree

logger = logging.getLogger(__name__)

#: Las referencias del árbol: `e12`, o `f1e2` dentro de un iframe. Se validan porque van a un selector.
_REF = re.compile(r"(f\d+)?e\d+")
#: Cuánto espera un click o un fill a que el elemento se pueda usar antes de dar error.
ACTION_TIMEOUT_MS = 5_000
#: Cuánto se espera a que la red se calme después de navegar (nanobrowser espera hasta 5 s).
SETTLE_TIMEOUT_MS = 3_000


async def _settle(page: Any) -> None:
    """Espera a que la página termine de cargar lo que pide, sin pasar del tope: muchas páginas
    nunca dejan la red quieta (publicidad, sockets) y eso no es un error."""
    # Se cumplió el tope: se sigue con lo que hay.
    with contextlib.suppress(Exception):
        await page.wait_for_load_state("networkidle", timeout=SETTLE_TIMEOUT_MS)


#: Lo que puede tardar la bajada del navegador (unos 100 MB) antes de darla por perdida.
CHROMIUM_INSTALL_SECS = 600


async def _install_chromium() -> None:
    """Baja el Chromium de Playwright. Pasa una sola vez, la primera que Daimon abre una página: así el
    instalador no lo trae y quien no navega no lo baja."""
    logger.info("navegador: bajando Chromium")
    process = await asyncio.create_subprocess_exec(
        sys.executable, "-m", "playwright", "install", "chromium-headless-shell",
        stdin=asyncio.subprocess.DEVNULL, stdout=asyncio.subprocess.DEVNULL, stderr=asyncio.subprocess.PIPE,
    )  # fmt: skip
    try:
        _, detail = await asyncio.wait_for(process.communicate(), CHROMIUM_INSTALL_SECS)
    except TimeoutError:
        process.kill()
        await process.wait()
        raise RuntimeError("el navegador tardó demasiado en bajarse: probá de nuevo") from None
    if process.returncode != 0:
        logger.warning("navegador: no se pudo bajar Chromium: %s", detail.decode(errors="replace")[-300:])
        raise RuntimeError("no se pudo bajar el navegador: revisá la conexión y probá de nuevo")


#: El contenido principal si lo hay (el más largo), si no el cuerpo entero.
_MAIN_TEXT_JS = """() => {
  const main = [...document.querySelectorAll('main, article, [role=main]')]
    .map(el => el.innerText || '').sort((a, b) => b.length - a.length)[0] || '';
  return main.trim() ? main : (document.body ? document.body.innerText : '');
}"""


def _action_error(exc: Exception) -> str:
    """El error de Playwright en una línea que el modelo entienda (trae un log de varias)."""
    message = str(exc)
    blocker = next((line.strip() for line in message.splitlines() if "intercepts pointer events" in line), None)
    if blocker:
        return f"otro elemento lo tapa: {blocker[:160]}"
    if "Timeout" in message:
        return "no se pudo usar a tiempo (no está visible o no está habilitado)"
    return message.splitlines()[0][:200] if message else type(exc).__name__


#: Dónde escucha cada servicio de Daimon si su variable no dice otra cosa.
OWN_PORTS = {
    "DAIMON_HOST_PORT": "8180",
    "DAIMON_HOST_PYTHON_PORT": "8082",
    "DAIMON_PHONE_PORT": "8190",
    "DAIMON_MISMEM_VIEWER_PORT": "8183",
    "DAIMON_D_CONTROL_PORT": "8184",
    "DAIMON_VOICE_PORT": "7869",
    "DAIMON_WHISPER_PORT": "8001",
    "DAIMON_LLM_PORT": "8000",
    "DAIMON_HELPER_PORT": "8002",
    "DAIMON_NUCLEO_PORT": "8005",
    "DAIMON_O_PORT": "8010",
    "DAIMON_EMBED_PORT": "8091",
    "DAIMON_MONKEYGRAB_PORT": "5050",
}


def _own_services_unreachable() -> str:
    """El argumento de Chromium que deja a los servicios de Daimon fuera del alcance de este navegador.

    Lo maneja un modelo que lee páginas de cualquiera. Desde esta máquina el host confía en quien no
    manda ``Origin``, y abrir una dirección no lo manda: una página hostil podía llevarlo hasta ahí.
    Los servidores que la persona está programando (otros puertos) se siguen viendo. La regla vale para
    cualquier nombre, no sólo `localhost`: un dominio ajeno puede apuntar a 127.0.0.1.
    """
    ports = set(OWN_PORTS.values())
    for name in OWN_PORTS:
        value = os.environ.get(name, "").strip()
        if value.isdigit():
            ports.add(value)
    return "--host-rules=" + ",".join(f"MAP *:{port} ~NOTFOUND" for port in sorted(ports))


def _default_pins_dir() -> Path:
    base = os.environ.get("DAIMON_DATA_DIR") or str(Path.home() / ".local" / "share" / "daimon")
    return Path(base) / "browser-pins"


def _slug(name: str) -> str:
    return re.sub(r"[^a-z0-9_-]+", "-", name.strip().lower()).strip("-") or "pin"


class BrowserSession:
    """Owns a single Chromium page; safe to call from one asyncio loop."""

    def __init__(self, *, width: int = 1280, height: int = 800, pins_dir: Path | None = None) -> None:
        self._size = {"width": width, "height": height}
        self._pw: Any = None
        self._browser: Any = None
        self._page: Any = None
        self._lock = asyncio.Lock()
        self._last_frame: bytes | None = None
        self.navigated = False
        self._pins_dir = pins_dir or _default_pins_dir()
        #: Las cookies importadas del navegador de la persona: entran en cada contexto nuevo.
        self.cookies_importadas: Callable[[], list[dict[str, Any]]] | None = None

    def _importadas(self) -> list[dict[str, Any]]:
        if self.cookies_importadas is None:
            return []
        try:
            return list(self.cookies_importadas())
        except Exception as exc:  # noqa: BLE001
            logger.warning("navegador: no se pudieron leer las sesiones importadas (%s)", type(exc).__name__)
            return []

    async def _sumar_importadas(self, ctx: Any) -> None:
        if self.cookies_importadas is None:
            return
        try:
            cookies = self.cookies_importadas()
            if cookies:
                await ctx.add_cookies(cookies)
        except Exception as exc:  # noqa: BLE001 - sin las importadas, el navegador anda igual
            logger.warning("navegador: no se pudieron cargar las sesiones importadas (%s)", type(exc).__name__)

    async def agregar_cookies(self, cookies: list[dict[str, Any]]) -> None:
        """Suma cookies al contexto abierto (si hay uno); los próximos las toman de la bóveda."""
        if self._page is not None:
            await self._page.context.add_cookies(cookies)

    async def quitar_cookies(self, dominio: str) -> None:
        """Saca del contexto abierto las cookies de un dominio y de sus subdominios."""
        if self._page is None:
            return
        patron = re.compile(r"(^|\.)" + re.escape(dominio) + "$")
        await self._page.context.clear_cookies(domain=patron)

    async def _ensure_browser(self) -> Any:
        if self._browser is not None:
            return self._browser
        from playwright.async_api import async_playwright

        self._pw = await async_playwright().start()
        try:
            self._browser = await self._launch()
        except BaseException:
            # Sin esto, cada intento fallido dejaba vivo el proceso de Playwright.
            await self._pw.stop()
            self._pw = None
            raise
        return self._browser

    async def _launch(self) -> Any:
        options = {"headless": True, "args": [_own_services_unreachable()]}
        try:
            return await self._pw.chromium.launch(**options)
        except Exception as exc:  # noqa: BLE001 - Playwright no da un tipo propio para «no está bajado»
            if "Executable doesn't exist" not in str(exc):
                raise
        await _install_chromium()
        return await self._pw.chromium.launch(**options)

    async def _ensure(self) -> Any:
        if self._page is not None:
            return self._page
        browser = await self._ensure_browser()
        ctx = await browser.new_context(viewport=self._size)
        await self._sumar_importadas(ctx)
        self._page = await ctx.new_page()
        return self._page

    async def _reset_context(self, *, storage_state: str | None = None) -> Any:
        """Replace the current context (used to resume a pin's cookies/localStorage)."""
        browser = await self._ensure_browser()
        if self._page is not None:
            await self._page.context.close()
            self._page = None
        ctx = await browser.new_context(viewport=self._size, storage_state=storage_state)
        await self._sumar_importadas(ctx)
        self._page = await ctx.new_page()
        self.navigated = False
        return self._page

    async def navigate(self, url: str) -> None:
        url = url.strip()
        if "://" not in url:
            url = "https://" + url
        if not url.lower().startswith(("http://", "https://")):
            # `file://` leería el disco por afuera del encierro del agente.
            raise ValueError("sólo se pueden abrir direcciones http o https")
        page = await self._ensure()
        async with self._lock:
            await page.goto(url, wait_until="domcontentloaded", timeout=30_000)
            self.navigated = True
            await _settle(page)

    async def click(self, x: float, y: float) -> None:
        page = await self._ensure()
        async with self._lock:
            await page.mouse.click(x, y)

    async def scroll(self, dy: float) -> None:
        page = await self._ensure()
        async with self._lock:
            before = await page.evaluate("scrollY")
            await page.mouse.wheel(0, dy)
            # La rueda se aplica después: sin esperar, la lectura siguiente veía la página sin
            # moverse. Al final de la página no se mueve, por eso el tope.
            with contextlib.suppress(Exception):
                await page.wait_for_function("y => scrollY !== y", arg=before, timeout=1_000)

    async def type_text(self, text: str) -> None:
        page = await self._ensure()
        async with self._lock:
            await page.keyboard.type(text)

    async def key(self, key: str) -> None:
        page = await self._ensure()
        async with self._lock:
            await page.keyboard.press(key)
            if key == "Enter":
                await _settle(page)

    async def back(self) -> None:
        page = await self._ensure()
        async with self._lock:
            await page.go_back()
            await _settle(page)

    # --- Perception + ref-based actions: the page as Playwright's AI accessibility tree
    # (the one Playwright MCP serves), cut down to what is near the screen (browser_tree). ---

    async def snapshot(self, *, max_chars: int = MAX_TREE_CHARS) -> dict[str, Any]:
        """La página como texto para el modelo: el árbol recortado y cuánto queda arriba y abajo."""
        page = await self._ensure()
        async with self._lock:
            tree = await page.aria_snapshot(mode="ai", boxes=True, timeout=10_000)
            scroll = await page.evaluate(
                "() => ({y: scrollY, h: innerHeight, total: document.documentElement.scrollHeight})"
            )
            height = max(1, int(scroll["h"]))
            return {
                "url": page.url,
                "title": await page.title(),
                "tree": compact_tree(tree, height, max_chars=max_chars),
                "screens_above": round(scroll["y"] / height, 1),
                "screens_below": round(max(0, scroll["total"] - scroll["y"] - height) / height, 1),
            }

    async def page_text(self) -> str:
        """El texto de la página entera, no sólo lo que está en pantalla (la acción `read`).

        Si hay un `main`, `article` o `[role=main]` con texto, sólo ése: sin menú ni pie. Si no,
        el cuerpo. `innerText` respeta lo que se ve (lo oculto no viene) y los saltos de línea.
        """
        page = await self._ensure()
        async with self._lock:
            text = await page.evaluate(_MAIN_TEXT_JS)
        return re.sub(r"\n{3,}", "\n\n", str(text or "")).strip()

    def _ref_locator(self, page: Any, ref: str) -> Any:
        ref = str(ref).strip()
        if not _REF.fullmatch(ref):
            raise ValueError(f"ref desconocido: {ref} (usá una ref de la página, como e12)")
        return page.locator(f"aria-ref={ref}")

    async def click_ref(self, ref: str) -> None:
        """Click como lo hace Playwright: scroll hasta el elemento, espera que esté quieto y
        habilitado, y falla si otro lo tapa (antes se clickeaban coordenadas a ciegas)."""
        page = await self._ensure()
        async with self._lock:
            try:
                await self._ref_locator(page, ref).click(timeout=ACTION_TIMEOUT_MS)
            except Exception as exc:
                raise ValueError(_action_error(exc)) from exc
            await _settle(page)

    async def fill_ref(self, ref: str, text: str) -> None:
        """Escribe en el campo, borrando lo que tenía (antes se sumaba a lo que ya estaba)."""
        page = await self._ensure()
        async with self._lock:
            try:
                await self._ref_locator(page, ref).fill(text, timeout=ACTION_TIMEOUT_MS)
            except Exception as exc:
                raise ValueError(_action_error(exc)) from exc

    def url(self) -> str:
        return self._page.url if self._page is not None else ""

    async def frame(self) -> bytes | None:
        """A JPEG of the current page, or None before the first navigation.

        Sin el candado de las acciones: el panel la pide cada 400 ms y no tiene por qué esperar
        (ni frenar) al agente. Si la página está navegando y la captura falla, va la última.
        """
        if self._page is None or not self.navigated:
            return None
        with contextlib.suppress(Exception):
            self._last_frame = await self._page.screenshot(type="jpeg", quality=55, timeout=5_000)
        return self._last_frame

    # --- Pin / resume: persist cookies + localStorage so a session (e.g. logged in)
    # can be retaken later. ---

    async def save_pin(self, name: str) -> dict[str, Any]:
        page = await self._ensure()
        self._pins_dir.mkdir(parents=True, exist_ok=True)
        slug = _slug(name)
        async with self._lock:
            estado = await page.context.storage_state()
            meta = {"name": name, "slug": slug, "url": page.url, "title": await page.title()}
        # Las sesiones importadas viven cifradas en su bóveda y entran solas al abrir: no se copian a un pin.
        importadas = {(c["name"], c["domain"], c.get("path", "/")) for c in self._importadas()}
        estado["cookies"] = [
            c for c in estado.get("cookies", []) if (c["name"], c["domain"], c.get("path", "/")) not in importadas
        ]
        destino = self._pins_dir / f"{slug}.json"
        destino.write_text(json.dumps(estado), encoding="utf-8")
        os.chmod(destino, 0o600)
        (self._pins_dir / f"{slug}.meta.json").write_text(json.dumps(meta, ensure_ascii=False), encoding="utf-8")
        return meta

    def list_pins(self) -> list[dict[str, Any]]:
        if not self._pins_dir.exists():
            return []
        pins = []
        for meta_file in sorted(self._pins_dir.glob("*.meta.json")):
            try:
                pins.append(json.loads(meta_file.read_text(encoding="utf-8")))
            except (json.JSONDecodeError, OSError):
                continue
        return pins

    async def resume_pin(self, slug: str) -> dict[str, Any]:
        slug = _slug(slug)
        state = self._pins_dir / f"{slug}.json"
        meta_file = self._pins_dir / f"{slug}.meta.json"
        if not state.exists() or not meta_file.exists():
            raise FileNotFoundError(f"pin no encontrado: {slug}")
        meta = json.loads(meta_file.read_text(encoding="utf-8"))
        await self._reset_context(storage_state=str(state))
        if meta.get("url"):
            await self.navigate(meta["url"])
        return meta

    async def close(self) -> None:
        try:
            if self._browser is not None:
                await self._browser.close()
            if self._pw is not None:
                await self._pw.stop()
        finally:
            self._pw = self._browser = self._page = None
            self.navigated = False


# Process-wide singleton: the panel polls frames + posts actions over HTTP (host-rs
# proxies GET/POST to host-python; it does NOT proxy WebSockets), so one shared session
# persists across requests — which also gives us pin/resume for free later.
_singleton: BrowserSession | None = None


def get_browser() -> BrowserSession:
    global _singleton
    if _singleton is None:
        _singleton = BrowserSession()
    return _singleton
