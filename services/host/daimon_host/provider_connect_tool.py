"""Conectar una API de modelos desde la charla, sin que la clave pase por el modelo.

El agente nombra la API y el archivo donde está la clave; el host lee la clave, prueba `/models`
y recién con eso guarda la conexión. La clave nunca vuelve al agente: ni en el resultado ni en un
error. Una clave rechazada no deja nada guardado.
"""

from __future__ import annotations

import logging
import re
from collections.abc import Callable
from pathlib import Path
from urllib.parse import urlsplit

import httpx

from .presets import _PROVIDER_PRESETS
from .provider_connections import (
    ProviderConnectionStore,
    ProviderGateway,
    normalize_base_url,
    normalize_provider,
    parse_model_catalog,
)

logger = logging.getLogger(__name__)

#: APIs que no están en los presets del selector pero que un agente puede nombrar.
KNOWN_APIS: dict[str, str] = {
    "aimlapi": "https://api.aimlapi.com/v1",
    "together": "https://api.together.xyz/v1",
    "groq": "https://api.groq.com/openai/v1",
    "mistral": "https://api.mistral.ai/v1",
}
#: Un archivo de clave es una línea; algo más grande no es una clave.
MAX_KEY_FILE_BYTES = 4096
_LOCAL_HOSTS = {"localhost", "127.0.0.1", "::1"}
#: Lo que no es un modelo de charla (o no conviene de entrada): se saltea al elegir el de por defecto.
_NOT_CHAT = (
    "uncensored",
    "voice",
    "tts",
    "whisper",
    "speech",
    "audio",
    "embed",
    "image",
    "banana",
    "video",
    "flux",
    "dall",
    "music",
    "eleven",
    "rerank",
    "moderation",
    "healthcare",
)


def default_chat_model(models: list[str]) -> str:
    """El primero del catálogo que parece de charla; si ninguno, el primero."""
    return next((m for m in models if not any(word in m.lower() for word in _NOT_CHAT)), models[0])


class ConnectError(Exception):
    """Un no con motivo, ya redactado para el agente y sin la clave adentro."""


def read_key_file(path: Path) -> list[str]:
    """Las claves candidatas del archivo, en orden: la primera línea tal cual y, si tiene forma
    `NOMBRE=valor` (como un `.env`), el valor. Nunca se devuelven en un mensaje."""
    if not path.is_file():
        raise ConnectError(f"no existe el archivo de la clave: {path.name}")
    if path.stat().st_size > MAX_KEY_FILE_BYTES:
        raise ConnectError("el archivo de la clave es demasiado grande para ser una clave")
    for line in path.read_text(encoding="utf-8", errors="replace").splitlines():
        key = line.strip()
        if key:
            if any(ch.isspace() for ch in key):
                raise ConnectError("la primera línea del archivo no parece una clave (tiene espacios)")
            name, sep, value = key.partition("=")
            named = sep and value and re.fullmatch(r"[A-Za-z][A-Za-z0-9_\-]*", name)
            return [value.strip("\"'"), key] if named else [key]
    raise ConnectError("el archivo de la clave está vacío")


def trusted_hosts() -> set[str]:
    """Adónde puede viajar una clave desde la charla: las APIs conocidas, los presets y la máquina."""
    urls = [*KNOWN_APIS.values(), *(str(p.get("base_url") or "") for p in _PROVIDER_PRESETS.values())]
    return {h for h in (urlsplit(u).hostname for u in urls if u) if h} | _LOCAL_HOSTS


def resolve_base_url(api: str, base_url: str) -> tuple[str, str]:
    """(proveedor, URL base): de la URL que dio el agente, de los presets o de las conocidas.

    La URL la elige el modelo, y un archivo que leyó puede haberlo engañado: la clave sólo viaja a
    hosts conocidos. Cualquier otra API se conecta a mano en Cerebro → Conexiones.
    """
    name = api.strip().lower().replace("/", "").replace(" ", "").replace("-", "")
    if base_url.strip():
        url = normalize_base_url(base_url)
    elif name in KNOWN_APIS:
        url = KNOWN_APIS[name]
    elif name in _PROVIDER_PRESETS and _PROVIDER_PRESETS[name].get("base_url"):
        url = normalize_base_url(str(_PROVIDER_PRESETS[name]["base_url"]))
    else:
        raise ConnectError(
            f"no conozco «{api}»: si es compatible con OpenAI, la persona la conecta en Cerebro → Conexiones"
        )
    parts = urlsplit(url)
    if parts.scheme != "https" and parts.hostname not in _LOCAL_HOSTS:
        raise ConnectError("la URL tiene que ser https (sólo localhost puede ir por http)")
    if parts.hostname not in trusted_hosts():
        raise ConnectError(
            f"no mando una clave a {parts.hostname}: desde la charla sólo conecto APIs conocidas "
            f"({', '.join(sorted(KNOWN_APIS))}, y los proveedores del selector). Esa, en Cerebro → Conexiones"
        )
    provider = name if name in _PROVIDER_PRESETS else "custom"
    return normalize_provider(provider), url


class ProviderConnector:
    """Da de alta (o renueva) una conexión a partir de un archivo de clave, probándola antes."""

    def __init__(
        self,
        store: ProviderConnectionStore,
        *,
        transport: httpx.BaseTransport | None = None,
        timeout: float = 20.0,
    ) -> None:
        self.store = store
        self.transport = transport
        self.timeout = timeout

    def _catalog(self, url: str, key: str) -> list[str]:
        """Prueba la clave contra `/models`. Sin conexión ni catálogo, no se guarda nada."""
        try:
            with httpx.Client(transport=self.transport, timeout=self.timeout) as client:
                response = client.get(
                    f"{url}/models", headers={"Authorization": f"Bearer {key}", "Accept": "application/json"}
                )
        except (httpx.HTTPError, httpx.InvalidURL) as exc:
            raise ConnectError(f"no pude llegar a {urlsplit(url).hostname} ({type(exc).__name__})") from None
        if response.status_code in (401, 403):
            raise ConnectError(f"la API rechazó la clave (HTTP {response.status_code}): no guardé nada")
        if not response.is_success:
            raise ConnectError(f"la API contestó HTTP {response.status_code} a /models: no guardé nada")
        try:
            models = parse_model_catalog(response.json())
        except (ValueError, TypeError):
            raise ConnectError("la API no devolvió un catálogo de modelos válido: no guardé nada") from None
        if not models:
            raise ConnectError("la API no lista ningún modelo con esa clave: no guardé nada")
        return models

    def connect(self, *, api: str, key_path: Path, base_url: str = "", label: str = "", model: str = "") -> str:
        """Conecta y devuelve el resumen para el agente. Lanza `ConnectError` con el motivo."""
        provider, url = resolve_base_url(api, base_url)
        candidates = read_key_file(key_path)
        key = candidates[0]
        try:
            models: list[str] = []
            for index, candidate in enumerate(candidates):
                try:
                    models = self._catalog(url, candidate)
                    key = candidate
                    break
                except ConnectError:
                    if index == len(candidates) - 1:
                        raise
            chosen = model.strip() if model.strip() in models else default_chat_model(models)
            existing = next((c for c in self.store.list() if c.get("base_url") == url), None)
            if existing is not None:
                connection_id = str(existing["id"])
                self.store.set_api_key(connection_id, key)
                verb = "Renové la clave de"
            else:
                created = self.store.create(
                    provider=provider,
                    label=(label.strip() or api.strip() or urlsplit(url).hostname or "API")[:120],
                    base_url=url,
                    default_model=chosen,
                    api_key=key,
                )
                connection_id = str(created["id"])
                verb = "Conecté"
            ProviderGateway(self.store, transport=self.transport, timeout=self.timeout).models(connection_id)
        except ConnectError:
            raise
        except (ValueError, KeyError) as exc:
            raise ConnectError(_scrub(str(exc), key)) from None
        name = next((c["label"] for c in self.store.list() if c["id"] == connection_id), api)
        # Corta y sin el id ni la lista cruda: el modelo la copiaba tal cual, apelotonada (16/12).
        cuantos = f"{len(models)} modelo" + ("" if len(models) == 1 else "s")
        return _scrub(
            f"{verb} «{name}»: la clave anda y ofrece {cuantos}. "
            "No la dejé como modelo activo. En Cerebro → Modelos, en su cajita, se eligen cuáles mostrar.",
            key,
        )


def _scrub(text: str, key: str) -> str:
    """Por si un validador repitiera la clave: nunca sale en el texto."""
    return text.replace(key, "[clave]") if key else text


def connector_call(connector: ProviderConnector, resolve: Callable[[str], Path]) -> Callable[[dict], str]:
    """La función que despacha la herramienta: resuelve la ruta dentro del workspace y conecta."""

    def call(args: dict) -> str:
        try:
            raw = str(args.get("archivo_clave") or "").strip()
            if not raw:
                raise ConnectError("falta archivo_clave: la ruta del archivo con la clave (nunca la clave)")
            return connector.connect(
                api=str(args.get("api") or ""),
                key_path=resolve(raw),
                base_url=str(args.get("base_url") or ""),
                label=str(args.get("nombre") or ""),
                model=str(args.get("modelo") or ""),
            )
        except (ConnectError, ValueError) as exc:
            # Los ValueError son de la URL o del proveedor: todavía no se leyó ninguna clave.
            return f"error: {exc}"

    return call
