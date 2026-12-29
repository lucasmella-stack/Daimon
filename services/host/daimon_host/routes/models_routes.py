"""Raw OpenAI-compatible passthrough to the model backends.

`/v1/chat/completions` is a whole agent turn: spores, quality gate, cloud
escalation, Sensei, memory. MonkeyGrab needs the bare model — its prompt
already carries the retrieved evidence, and its auxiliary calls (sub-queries,
RECOMP synthesis) must not land in misMEM nor pass the gate. This route
forwards the client's payload as-is to the backend that `model` names and
relays the reply, streamed or not, without touching it. Cloud keys never
leave this process: the caller only sees Daimon.
"""

from __future__ import annotations

import logging
from collections.abc import Callable, Iterator
from typing import Any

import httpx
from fastapi import APIRouter, Body, HTTPException
from fastapi.responses import JSONResponse

from ..backends.local_switch import LocalSwitchError
from ..backends.ollama import is_ollama_id
from ..escalation import _cloud_model_override
from ..live_response import LiveResponse

log = logging.getLogger(__name__)

ClientFactory = Callable[[], httpx.Client]

#: El modelo local, sea cual sea el que sirve llama-server (el selector de Proyectos).
LOCAL_MODEL = "local"


def pick_backend(state: Any, model: str | None) -> Any | None:
    """The local backend for an empty or local model name, the active cloud for its model, else None."""
    local = state.local
    if not model or model == getattr(local, "model_id", None):
        return local
    cloud = state.cloud_backend
    if cloud is not None and model == getattr(cloud, "model_id", None):
        return cloud
    return None


def resolve_target(state: Any, model: str | None) -> tuple[Any, str] | None:
    """The backend for `model` and the model id to send it.

    Like `pick_backend`, plus any model the active cloud provider can serve:
    Proyectos lets the person pick the cloud model per question, the same
    choice the chat already allows (`_cloud_model_override`). `local` names
    whatever llama-server has loaded: the shell's catalog id for the local
    model does not change when the served model does.
    """
    llama = getattr(state.local, "llama", None)
    if model == LOCAL_MODEL or is_ollama_id(model) or (llama is not None and model == llama.model_id):
        # Un `ollama/<tag>` lo contesta el modelo local activo: nunca se carga un
        # segundo modelo por la puerta cruda (ver backends/local_switch.py).
        return state.local, state.local.model_id
    backend = pick_backend(state, model)
    if backend is not None:
        return backend, backend.model_id
    cloud = state.cloud_backend
    if cloud is None or not model:
        return None
    override = _cloud_model_override(model, getattr(cloud, "provider_id", None), cloud)
    return (cloud, override) if override else None


def _rejection_reason(status: int) -> str:
    """Por qué el proveedor no contestó, en castellano y sin lo que dijo él."""
    if status in (401, 403):
        why = "no aceptó la clave: revisala en Cerebro → Conexiones"
    elif status == 429:
        why = "está limitando los pedidos: probá en un rato"
    elif status >= 500:
        why = "falló de su lado"
    else:
        why = "rechazó el pedido"
    return f"el modelo contestó {status}: {why}"


def complete_raw(
    state: Any,
    model: str | None,
    messages: list[dict[str, str]],
    *,
    client_factory: ClientFactory | None = None,
    max_tokens: int = 8000,
) -> str:
    """Una respuesta entera del modelo elegido, por la misma puerta cruda (Estudio de Proyectos).

    Sin módulos, sin misMEM y sin pensar en el local: es material de estudio, no una charla.
    Un modelo que no se conoce, un backend caído o una respuesta cortada es `RuntimeError` con el motivo.
    `max_tokens` es holgado porque los modelos de la nube piensan dentro de ese tope: con 2000, DeepSeek
    a veces se lo gastaba pensando y el texto llegaba vacío.
    """
    target = resolve_target(state, model or LOCAL_MODEL)
    if target is None:
        raise RuntimeError(f"modelo desconocido: {model!r}")
    backend, model_id = target
    raw_endpoint = getattr(backend, "raw_endpoint", None)
    if raw_endpoint is None:
        raise RuntimeError(f"el backend {getattr(backend, 'name', '?')} no expone un endpoint OpenAI")
    try:
        url, headers = raw_endpoint()
    except LocalSwitchError as exc:
        raise RuntimeError(str(exc)) from exc
    payload: dict[str, Any] = {"model": model_id, "messages": messages, "temperature": 0.2, "max_tokens": max_tokens}
    if backend is state.local:
        payload["chat_template_kwargs"] = {"enable_thinking": False}
        adapt = getattr(backend, "adapt_raw_payload", None)
        if callable(adapt):
            payload = adapt(payload)
    make_client = client_factory or (lambda: httpx.Client(timeout=httpx.Timeout(600.0, connect=10.0)))
    try:
        with make_client() as client:
            upstream = client.post(url, headers=headers, json=payload)
    except httpx.HTTPError as exc:
        raise RuntimeError(f"el modelo no responde: {exc}") from exc
    if upstream.status_code != 200:
        # El cuerpo del rechazo puede traer el id de la cuenta o la URL interna: va al log, no a la pantalla.
        log.warning("complete_raw: %s contestó %s: %s", model_id, upstream.status_code, upstream.text[:300])
        raise RuntimeError(_rejection_reason(upstream.status_code))
    try:
        choice = upstream.json()["choices"][0]
        content = str(choice["message"]["content"] or "")
    except (ValueError, KeyError, IndexError, TypeError) as exc:
        raise RuntimeError("el modelo devolvió una respuesta sin texto") from exc
    if choice.get("finish_reason") == "length":
        raise RuntimeError("el modelo se quedó sin espacio antes de terminar: probá de nuevo u otro modelo")
    return content


def build_models_router(state: Any, *, client_factory: ClientFactory | None = None) -> APIRouter:
    """Mount `POST /v1/models/chat/completions` over the shared app state."""
    router = APIRouter(prefix="/v1/models", tags=["models"])
    make_client = client_factory or (lambda: httpx.Client(timeout=httpx.Timeout(900.0, connect=10.0)))

    @router.post("/chat/completions")
    def raw_chat_completions(body: dict[str, Any] = Body(...)) -> Any:
        if not isinstance(body.get("messages"), list):
            raise HTTPException(status_code=400, detail="messages is required")
        target = resolve_target(state, body.get("model"))
        if target is None:
            raise HTTPException(status_code=404, detail=f"unknown model {body.get('model')!r}")
        backend, model_id = target
        raw_endpoint = getattr(backend, "raw_endpoint", None)
        if raw_endpoint is None:
            raise HTTPException(
                status_code=503,
                detail=f"backend {getattr(backend, 'name', '?')} exposes no OpenAI endpoint",
            )
        try:
            url, headers = raw_endpoint()
        except LocalSwitchError as exc:
            raise HTTPException(status_code=503, detail=str(exc)) from exc
        payload = {**body, "model": model_id}
        # El razonamiento del modelo local (Gemma 4 lo hace con contextos largos)
        # en el RAG es tiempo tirado: ~700 tokens que nadie ve antes de cada
        # respuesta. MonkeyGrab no lo pide; quien sí lo quiera, lo manda.
        if backend is state.local:
            payload.setdefault("chat_template_kwargs", {"enable_thinking": False})
            # Ollama: el tag sin `ollama/` y el thinking apagado como lo entiende él.
            adapt = getattr(backend, "adapt_raw_payload", None)
            if callable(adapt):
                payload = adapt(payload)
        if payload.get("stream"):
            return _relay_stream(make_client, url, headers, payload)
        try:
            with make_client() as client:
                upstream = client.post(url, headers=headers, json=payload)
        except httpx.HTTPError as exc:
            raise HTTPException(status_code=502, detail=f"backend unreachable: {exc}") from exc
        if upstream.status_code != 200:
            raise HTTPException(status_code=502, detail=upstream.text)
        try:
            data = upstream.json()
        except ValueError as exc:
            raise HTTPException(status_code=502, detail="backend returned a non-JSON body") from exc
        return JSONResponse(content=data)

    return router


def _relay_stream(
    make_client: ClientFactory, url: str, headers: dict[str, str], payload: dict[str, Any]
) -> LiveResponse:
    """Open the upstream stream first so a failing status becomes a 502, not a broken 200.

    Two things can go wrong before the generator takes ownership of the
    client: `stream.__enter__()` itself (backend down — refused, timeout,
    TLS) and reading a non-200 body. Either has to close the client — and the
    stream context, if it was entered — or the connection leaks; a refused
    backend is the most likely real failure for this route.
    """
    client = make_client()
    stream = client.stream("POST", url, headers=headers, json=payload)
    entered = False
    try:
        upstream = stream.__enter__()
        entered = True
        if upstream.status_code != 200:
            detail = upstream.read().decode("utf-8", "replace")
            raise HTTPException(status_code=502, detail=detail)
    except HTTPException:
        if entered:
            stream.__exit__(None, None, None)
        client.close()
        raise
    except httpx.HTTPError as exc:
        if entered:
            stream.__exit__(None, None, None)
        client.close()
        raise HTTPException(status_code=502, detail=f"backend unreachable: {exc}") from exc
    except Exception:
        if entered:
            stream.__exit__(None, None, None)
        client.close()
        raise

    def relay() -> Iterator[bytes]:
        try:
            yield from upstream.iter_bytes()
        finally:
            stream.__exit__(None, None, None)
            client.close()

    return LiveResponse(relay(), media_type="text/event-stream")
