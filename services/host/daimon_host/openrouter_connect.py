"""«Conectar OpenRouter» con un clic: la key llega sola, sin copiar ni pegar (OAuth con PKCE).

OpenRouter deja que una app pida una key en nombre de la persona: se abre
`openrouter.ai/auth` con un desafío, la persona inicia sesión y acepta, y el navegador
vuelve a `callback_url` con un código que se canjea por la key. El desafío (PKCE)
hace que sólo quien abrió el pedido pueda canjearlo: el código solo no alcanza.

La vuelta es a `localhost`, que OpenRouter acepta en cualquier puerto. La key va al
mismo almacén privado que las que se pegan a mano, y nunca sale en una respuesta.
"""

from __future__ import annotations

import base64
import hashlib
import logging
import secrets
import threading
import time
import webbrowser
from collections.abc import Callable
from typing import Any
from urllib.parse import urlencode

import httpx

from .provider_connections import FREE_ROUTER, ProviderConnectionStore, ProviderGateway

logger = logging.getLogger(__name__)

AUTHORIZE_URL = "https://openrouter.ai/auth"
EXCHANGE_URL = "https://openrouter.ai/api/v1/auth/keys"
#: OpenRouter vence el código a los diez minutos; un pedido más viejo ya no sirve.
_FLOW_SECONDS = 600.0
_DONE = "Listo, ya podés volver a Daimon."
_STALE = "Esta conexión ya no está en curso. Empezala de nuevo desde Daimon."
_DENIED = "No se dio permiso en OpenRouter. Podés cerrar esta ventana y volver a intentarlo desde Daimon."
_REFUSED = "OpenRouter no aceptó la conexión. Empezala de nuevo desde Daimon."


class OpenRouterConnect:
    """El ida y vuelta con OpenRouter para crear (o renovar) su conexión."""

    def __init__(
        self,
        store: ProviderConnectionStore,
        gateway: ProviderGateway,
        *,
        redirect_uri: str,
        post: Callable[..., httpx.Response] = httpx.post,
        open_browser: Callable[[str], bool] | None = None,
        now: Callable[[], float] = time.monotonic,
    ) -> None:
        self._store = store
        self._gateway = gateway
        self._redirect_uri = redirect_uri
        self._post = post
        # Se resuelve al usarlo: así un test que parchea `webbrowser.open` nunca abre un navegador real.
        self._open = open_browser or (lambda url: webbrowser.open(url))
        self._now = now
        self._lock = threading.Lock()
        #: estado -> (verificador, cuándo empezó). Vive en memoria: reiniciar el host lo cancela.
        self._pending: dict[str, tuple[str, float]] = {}
        #: Cuántas conexiones terminaron bien desde que arrancó el host.
        self._completed = 0

    def completed(self) -> int:
        """Cuántas conexiones terminaron bien. Quien espera una compara con el número del arranque:
        con una conexión previa, «ya hay una key» no dice si ésta terminó."""
        with self._lock:
            return self._completed

    def start(self) -> dict[str, Any]:
        """Abre OpenRouter en el navegador. Devuelve la dirección, por si no se pudo abrir."""
        verifier = secrets.token_urlsafe(64)
        challenge = base64.urlsafe_b64encode(hashlib.sha256(verifier.encode()).digest()).rstrip(b"=").decode()
        state = secrets.token_urlsafe(24)
        started = self._now()
        with self._lock:
            self._pending = {key: value for key, value in self._pending.items() if started - value[1] <= _FLOW_SECONDS}
            self._pending[state] = (verifier, started)
            completed = self._completed
        url = f"{AUTHORIZE_URL}?" + urlencode(
            {
                "callback_url": self._redirect_uri,
                "code_challenge": challenge,
                "code_challenge_method": "S256",
                "state": state,
                "key_label": "Daimon",
            }
        )
        try:
            opened = bool(self._open(url))
        except Exception as exc:  # noqa: BLE001 - sin navegador, la persona abre la dirección a mano
            logger.warning("OpenRouter: no se pudo abrir el navegador (%s)", type(exc).__name__)
            opened = False
        return {"authorize_url": url, "opened": opened, "completed": completed}

    def finish(self, code: str | None, state: str | None) -> str:
        """La vuelta del navegador. Devuelve el texto para la página que ve la persona."""
        with self._lock:
            pending = self._pending.pop(state, None) if state else None
        if pending is None or self._now() - pending[1] > _FLOW_SECONDS:
            return _STALE
        if not code:
            return _DENIED
        key = self._exchange(code, pending[0])
        if key is None:
            return _REFUSED
        connection_id = self._save(key)
        try:
            # Con la lista recién pedida la conexión ya sabe cuáles son gratis.
            self._gateway.models(connection_id)
        except Exception as exc:  # noqa: BLE001 - la conexión quedó; la lista se pide después
            logger.warning("OpenRouter: conectado, pero no se pudo listar modelos (%s)", type(exc).__name__)
        with self._lock:
            self._completed += 1
        return _DONE

    def _exchange(self, code: str, verifier: str) -> str | None:
        try:
            response = self._post(
                EXCHANGE_URL,
                json={"code": code, "code_verifier": verifier, "code_challenge_method": "S256"},
                timeout=30.0,
            )
            key = response.json().get("key") if response.status_code == 200 else None
        except (httpx.HTTPError, ValueError, AttributeError) as exc:
            logger.warning("OpenRouter: falló el canje del código (%s)", type(exc).__name__)
            return None
        if not isinstance(key, str) or not key.strip():
            logger.warning("OpenRouter: el canje no devolvió una key (HTTP %s)", response.status_code)
            return None
        return key.strip()

    def _save(self, key: str) -> str:
        """La key va a la conexión de OpenRouter que ya hay (los bots la nombran por id) o a una nueva."""
        existing = next((item for item in self._store.list() if item["provider"] == "openrouter"), None)
        if existing is not None:
            self._store.set_api_key(existing["id"], key)
            return existing["id"]
        created = self._store.create(
            provider="openrouter", label="OpenRouter", base_url=None, default_model=FREE_ROUTER, api_key=key
        )
        return created["id"]
