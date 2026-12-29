"""Cloud fallback backend (OpenAI-compatible).

Reaches any OpenAI-compatible chat endpoint, which keeps the host decoupled from
a specific provider: point it at a LiteLLM proxy, OpenRouter, OpenAI, or a
Claude-compat gateway via env. This is what the escalation policy calls when it
decides USE_CLOUD.

The API key is read from config/env and sent only in the Authorization header —
never logged, never persisted by this module.

DUPLICADO CONSCIENTE — leer antes de tocar `_headers()` o el payload
=================================================================
`engines/core/daimon_core/llm_client.py::LlmClient` habla el MISMO protocolo
(OpenAI /chat/completions) y su `_headers()` es lógicamente idéntico al de acá.
NO están unificados, a propósito:

  - Éste es SÍNCRONO (el chat del host corre en rutas `def` y threads);
    `LlmClient` es async-first (httpx.AsyncClient) y además hace streaming SSE y
    tool-calls, que acá no se usan.
  - `services/host` declara `dependencies = []` en pyproject: arranca con stdlib
    + FastAPI y nada más. Importar `engines/core` le mete httpx (y el SDK de MCP,
    vía sus vecinos) como dependencia dura de arranque.

Regla: si cambiás el contrato del wire (auth, forma del payload, parsing de la
respuesta) acá, **cambialo también en engines/core/daimon_core/llm_client.py**.
Son dos implementaciones del mismo protocolo, no dos protocolos.
"""

from __future__ import annotations

import contextlib
import logging
import os
from collections.abc import Callable, Iterable, Iterator
from functools import partial
from typing import Any

from .. import reading_speed, traje_velocidad
from ..listener import hanging_up, still_there
from .base import BackendResult, ChatMessage

logger = logging.getLogger(__name__)

# Techo del reintento cuando el razonamiento se comió el presupuesto. Alto para
# que quepan "thinking" + respuesta, pero acotado: es UN reintento, no un bucle.
_REASONING_RETRY_TOKENS = 4096


def _finish(data: dict) -> str | None:
    try:
        return data["choices"][0].get("finish_reason")
    except (KeyError, IndexError, TypeError):
        return None


def _spent_budget_on_reasoning(content: str | None, data: dict, usage: dict) -> bool:
    """True si la respuesta vino vacía porque el modelo razonó hasta el tope.

    Las tres condiciones juntas: sin contenido, cortado por longitud y con
    tokens de razonamiento reportados. Pedir las tres evita reintentar cuando
    el vacío tiene otra causa (un corte real, un modelo sin thinking).
    """
    if (content or "").strip():
        return False
    if _finish(data) != "length":
        return False
    details = usage.get("completion_tokens_details") or {}
    if int(details.get("reasoning_tokens") or 0) > 0:
        return True
    # Ollama no cuenta los tokens de razonamiento en `usage`: lo que razonó
    # viene aparte, en `message.reasoning`.
    try:
        return bool((data["choices"][0].get("message") or {}).get("reasoning"))
    except (KeyError, IndexError, TypeError, AttributeError):
        return False


def rejects_temperature(status: int, body: str) -> bool:
    """El proveedor no acepta la temperatura que se le mandó (18/12).

    Los modelos que razonan (SubQ, la serie o de OpenAI) sólo aceptan 1 y contestan 400 con
    `param: "temperature"`. Sin esto, todo turno en Nube caía en silencio al respaldo local.
    """
    return status == 400 and "temperature" in body


PostFn = Callable[[str, dict, dict], dict]
# Seam de tests para el stream: (url, headers, payload) -> chunks ya parseados.
StreamFn = Callable[[str, dict, dict], Iterable[dict]]


class CloudBackendError(RuntimeError):
    """Raised when the cloud endpoint cannot be reached or returns garbage."""


class OpenAICompatBackend:
    """Calls an OpenAI-compatible /chat/completions endpoint.

    Args:
        base_url: API base, e.g. "https://openrouter.ai/api/v1" or a local
            LiteLLM proxy "http://127.0.0.1:4000/v1".
        model: Model id understood by that endpoint.
        api_key: Bearer token (optional for keyless local gateways).
        timeout: Request timeout in seconds.
        max_tokens: Generation cap.
        max_tokens_param: Token cap field name. Most providers use max_tokens;
            MiMo V2.5 documents max_completion_tokens.
        post_fn: Test seam — callable(url, headers, payload) -> response dict,
            bypassing real HTTP.
    """

    name = "cloud"

    def __init__(
        self,
        base_url: str,
        model: str,
        *,
        api_key: str | None = None,
        timeout: float = 60.0,
        max_tokens: int = 1024,
        max_tokens_param: str = "max_tokens",
        extra_body: dict | None = None,
        provider_id: str | None = None,
        post_fn: PostFn | None = None,
        stream_fn: StreamFn | None = None,
    ) -> None:
        self._stream_fn = stream_fn
        self.base_url = base_url.rstrip("/")
        self.model = model
        self.model_id = model
        self._api_key = api_key
        self.timeout = timeout
        self.max_tokens = max_tokens
        self.max_tokens_param = max_tokens_param
        self.provider_id = provider_id
        # Campos extra por proveedor (ej. GLM: {"thinking": {"type": "disabled"}}).
        # Se mergean al payload; sus claves PISAN a las default si colisionan.
        self.extra_body = extra_body or None
        self._post_fn = post_fn
        # Se enciende la primera vez que el proveedor rechaza la temperatura: no se vuelve a mandar.
        self._omit_temperature = False

    def _url(self) -> str:
        return f"{self.base_url}/chat/completions"

    def _headers(self) -> dict:
        headers = {"Content-Type": "application/json"}
        if self._api_key:
            headers["Authorization"] = f"Bearer {self._api_key}"
        return headers

    def raw_endpoint(self) -> tuple[str, dict[str, str]]:
        """URL and headers for a caller that forwards its own OpenAI payload verbatim.

        The passthrough route (`routes/models_routes.py`) relays MonkeyGrab's
        requests without rebuilding them through `_payload`, so fields that
        method does not know (`response_format`, `stream_options`, multimodal
        parts) reach the server untouched.
        """
        return self._url(), self._headers()

    def _send(self, payload: dict[str, Any]) -> dict:
        """Un solo lugar por donde salen los pedidos (respeta el seam de tests)."""
        if self._post_fn is not None:
            return self._post_fn(self._url(), self._headers(), payload)
        return self._http_post(payload)

    def generate(
        self,
        messages: list[ChatMessage],
        max_tokens: int | None = None,
        temperature: float | None = None,
        extra_body: dict | None = None,
    ) -> BackendResult:
        return self.generate_for_model(messages, max_tokens=max_tokens, temperature=temperature, extra_body=extra_body)

    def _token_param(self) -> str:
        return (
            self.max_tokens_param if self.max_tokens_param in {"max_tokens", "max_completion_tokens"} else "max_tokens"
        )

    def _payload(
        self,
        messages: list[ChatMessage],
        model_id: str,
        max_tokens: int | None,
        temperature: float | None,
        extra_body: dict | None = None,
    ) -> dict[str, Any]:
        payload: dict[str, Any] = {
            "model": model_id,
            "messages": [{"role": m.role, "content": m.content} for m in messages],
            self._token_param(): max_tokens if max_tokens is not None else self.max_tokens,
            "temperature": temperature if temperature is not None else 0.2,
        }
        if self._omit_temperature:
            del payload["temperature"]
        if self.extra_body:
            payload.update(self.extra_body)
        # Lo del pedido (la variante de razonamiento) va último: le gana al
        # preset del proveedor (ej. GLM trae el thinking apagado por defecto).
        if extra_body:
            payload.update(extra_body)
        return payload

    def generate_stream(
        self,
        messages: list[ChatMessage],
        model: str | None = None,
        max_tokens: int | None = None,
        temperature: float | None = None,
        extra_body: dict | None = None,
    ) -> Iterator[str]:
        """Streaming real: cede cada delta a medida que llega y DEVUELVE el
        BackendResult completo como valor del generador.

        Uso: ``result = yield from backend.generate_stream(...)``.

        El último chunk de llama-server trae `timings` (tok/s de prefill y
        decode, conteos); si el servidor manda `usage`, también se toma. Los
        tests inyectan los chunks con `stream_fn`.
        """
        model_id = model or self.model
        payload = self._payload(messages, model_id, max_tokens, temperature, extra_body)
        payload["stream"] = True
        parts: list[str] = []
        usage: dict = {}
        timings: dict | None = None
        served: str | None = None
        for chunk in self._iter_chunks(payload):
            served = served or chunk.get("model")
            if isinstance(chunk.get("timings"), dict):
                timings = chunk["timings"]
            if isinstance(chunk.get("usage"), dict):
                usage = chunk["usage"]
            for choice in chunk.get("choices") or []:
                delta = (choice.get("delta") or {}).get("content")
                if delta:
                    parts.append(delta)
                    yield delta
        text = "".join(parts)
        t = timings or {}
        traje_velocidad.registrar(served or model_id, timings)
        reading_speed.note(model_id, timings)
        return BackendResult(
            content=text,
            confidence=None,
            unsure=not text.strip(),
            model_id=served or model_id,
            prompt_tokens=int(usage.get("prompt_tokens") or t.get("prompt_n") or 0),
            completion_tokens=int(usage.get("completion_tokens") or t.get("predicted_n") or 0),
            requested_model_id=model_id if served and served != model_id else None,
            timings=timings,
        )

    def _iter_chunks(self, payload: dict[str, Any]) -> Iterator[dict]:
        """Chunks SSE del servidor como dicts. Seam de tests: `stream_fn`."""
        if self._stream_fn is not None:
            yield from self._stream_fn(self._url(), self._headers(), payload)
            return
        import json as _json

        import httpx

        try:
            with self._open_stream(httpx, payload) as response:
                if response.is_error:
                    response.read()  # el motivo del rechazo; afuera de acá ya no se puede leer
                response.raise_for_status()
                for line in response.iter_lines():
                    still_there()
                    if not line.startswith("data:"):
                        continue
                    data = line[5:].strip()
                    if not data or data == "[DONE]":
                        continue
                    try:
                        yield _json.loads(data)
                    except _json.JSONDecodeError:
                        continue
        except httpx.HTTPError as exc:
            still_there()  # si la cortó el que se fue, no falló el modelo
            raise CloudBackendError(f"cloud request failed: {exc}") from exc

    def generate_for_model(
        self,
        messages: list[ChatMessage],
        model: str | None = None,
        max_tokens: int | None = None,
        temperature: float | None = None,
        extra_body: dict | None = None,
    ) -> BackendResult:
        """Generate with the configured model, or a per-request cloud override."""
        model_id = model or self.model
        payload = self._payload(messages, model_id, max_tokens, temperature, extra_body)
        token_param = self._token_param()

        data = self._send(payload)

        try:
            content = data["choices"][0]["message"]["content"]
            usage = data.get("usage", {})
        except (KeyError, IndexError, TypeError) as exc:
            raise CloudBackendError(f"unexpected cloud response shape: {exc}") from exc

        # Modelos de razonamiento: el presupuesto se lo puede comer entero el
        # "thinking" y la respuesta llega VACÍA con finish_reason="length".
        # Medido con deepseek-v4-pro y max_tokens=120 (lo que manda el front en
        # pensamientos proactivos y one-shots): 120 de 120 tokens en razonamiento,
        # content "". Antes eso se servía como respuesta buena con unsure=False.
        # Un reintento con más margen lo resuelve de verdad en vez de solo avisar.
        if _spent_budget_on_reasoning(content, data, usage):
            wider = min(_REASONING_RETRY_TOKENS, max(4 * int(payload.get(token_param) or 0), 1024))
            logger.warning(
                "la nube gastó todo el presupuesto razonando (%s tokens) y devolvió vacío; reintento con %s",
                usage.get("completion_tokens_details", {}).get("reasoning_tokens"),
                wider,
            )
            payload[token_param] = wider
            data = self._send(payload)
            try:
                content = data["choices"][0]["message"]["content"]
                usage = data.get("usage", {})
            except (KeyError, IndexError, TypeError) as exc:
                raise CloudBackendError(f"unexpected cloud response shape: {exc}") from exc

        # El servidor (llama-server u OpenAI-compat) devuelve en su propia respuesta
        # qué modelo sirvió de verdad — puede NO ser el pedido: un solo llama-server
        # tiene un único modelo cargado y no valida el "model" del payload contra
        # eso, así que si pedís uno y tiene otro cargado, contesta igual con el que
        # tiene. Antes esto se descartaba y se devolvía siempre el model_id PEDIDO,
        # etiquetando en silencio una respuesta de daimon-x como si fuera daimon-r.
        served_model = data.get("model")
        resolved_model = served_model or model_id
        mismatch = bool(served_model) and served_model != model_id

        # Vacío después del reintento: es un fallo, no una respuesta. `unsure`
        # es la señal honesta que ya consume la política de escalado.
        empty = not (content or "").strip()
        if empty:
            logger.warning("la nube devolvió contenido vacío (finish=%s)", _finish(data))

        timings = data.get("timings") if isinstance(data.get("timings"), dict) else None
        traje_velocidad.registrar(resolved_model, timings)
        reading_speed.note(model_id, timings)
        return BackendResult(
            content=content,
            confidence=None,
            unsure=empty,
            model_id=resolved_model,
            prompt_tokens=int(usage.get("prompt_tokens", 0)),
            completion_tokens=int(usage.get("completion_tokens", 0)),
            requested_model_id=model_id if mismatch else None,
            timings=timings,
        )

    def _without_temperature(self, payload: dict) -> dict:
        self._omit_temperature = True
        logger.info("%s no acepta la temperatura: se manda sin ella", self.model)
        return {key: value for key, value in payload.items() if key != "temperature"}

    @contextlib.contextmanager
    def _open_stream(self, httpx_module, payload: dict):
        """El pedido por partes; si rechaza la temperatura, una vez más sin ella."""
        with httpx_module.Client(timeout=self.timeout) as client, hanging_up() as trace:
            ask = partial(client.stream, "POST", self._url(), headers=self._headers(), extensions={"trace": trace})
            with ask(json=payload) as response:
                if "temperature" not in payload or response.status_code != 400:
                    yield response
                    return
                response.read()
                if not rejects_temperature(response.status_code, response.text):
                    yield response
                    return
            with ask(json=self._without_temperature(payload)) as response:
                yield response

    def _http_post(self, payload: dict) -> dict:
        import httpx

        try:
            with httpx.Client(timeout=self.timeout) as client, hanging_up() as trace:
                ask = partial(client.post, self._url(), headers=self._headers(), extensions={"trace": trace})
                response = ask(json=payload)
                if "temperature" in payload and rejects_temperature(response.status_code, response.text):
                    response = ask(json=self._without_temperature(payload))
            response.raise_for_status()
            return response.json()
        except httpx.HTTPError as exc:
            still_there()
            # Never include headers/key in the error.
            raise CloudBackendError(f"cloud request failed: {exc}") from exc


def build_cloud_backend() -> OpenAICompatBackend | None:
    """Build a cloud backend from env, or None when not configured.

    Env:
        DAIMON_CLOUD_BASE_URL: OpenAI-compatible API base.
        DAIMON_CLOUD_MODEL: model id at that endpoint.
        DAIMON_CLOUD_API_KEY: bearer token (optional for keyless gateways).
        DAIMON_CLOUD_MAX_TOKENS_PARAM: max_tokens or max_completion_tokens.
    """
    base = os.environ.get("DAIMON_CLOUD_BASE_URL")
    model = os.environ.get("DAIMON_CLOUD_MODEL")
    if not base or not model:
        return None
    return OpenAICompatBackend(
        base,
        model,
        api_key=os.environ.get("DAIMON_CLOUD_API_KEY"),
        max_tokens_param=os.environ.get("DAIMON_CLOUD_MAX_TOKENS_PARAM", "max_tokens"),
        provider_id=os.environ.get("DAIMON_CLOUD_PROVIDER"),
    )
