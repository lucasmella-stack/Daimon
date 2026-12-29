"""HTTP API for durable multi-provider cloud connections."""

from __future__ import annotations

import html
import os
from collections.abc import Callable
from pathlib import Path
from typing import Literal

import httpx
from fastapi import APIRouter, HTTPException, status
from fastapi.responses import HTMLResponse
from pydantic import BaseModel, ConfigDict, Field, SecretStr

from ..config import CloudConfig, HostConfig
from ..model_tags import MODEL_TAGS
from ..openrouter_connect import OpenRouterConnect
from ..provider_connections import ProviderConnectionStore, ProviderGateway


class ProviderConnectionCreate(BaseModel):
    """Connection input. SecretStr prevents request repr/logging leaks."""

    model_config = ConfigDict(extra="ignore")

    provider: str = "custom"
    label: str | None = None
    base_url: str | None = None
    default_model: str | None = None
    api_key: SecretStr | None = None
    protocol: Literal["openai_compatible"] = "openai_compatible"
    max_tokens_param: Literal["max_tokens", "max_completion_tokens"] | None = None


class ChosenModels(BaseModel):
    """Los modelos tildados de una conexión (16/12)."""

    model_config = ConfigDict(extra="forbid")
    models: list[str] = Field(default_factory=list, max_length=2000)


class ApiKeyChange(BaseModel):
    """Otra clave para una conexión que ya existe (18/12). SecretStr: no sale en logs."""

    model_config = ConfigDict(extra="forbid")
    api_key: SecretStr


class ModelTagMode(BaseModel):
    """Cómo se elige el modelo de un puesto: lo resuelve el host o lo fijó la persona."""

    model_config = ConfigDict(extra="ignore")

    mode: Literal["default", "manual"]


class ModelTagEffort(BaseModel):
    """Con qué esfuerzo razona un puesto; `null` vuelve a Default."""

    model_config = ConfigDict(extra="ignore")

    variant: str | None = Field(default=None, pattern=r"^[a-z]{2,12}$")


class ModelTagAssign(BaseModel):
    """Destino de una etiqueta: `local` o el id de una conexión, con modelo opcional."""

    model_config = ConfigDict(extra="ignore")

    target: str = Field(min_length=1, max_length=120)
    model: str | None = Field(default=None, max_length=240)


_CALLBACK_PAGE = """<!doctype html>
<html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Daimon · Conexión</title>
<style>body{{margin:0;min-height:100vh;display:grid;place-items:center;background:#f6f1e7;color:#2b2a26;font-family:system-ui,sans-serif}}
main{{max-width:28rem;padding:2rem;text-align:center;line-height:1.5}}</style></head>
<body><main><p>{message}</p></main></body></html>
"""


def build_provider_connections_router(
    *,
    config_path: Path | None,
    legacy_config: HostConfig,
    transport: httpx.BaseTransport | None = None,
    on_activate: Callable[[CloudConfig], None] | None = None,
    store: ProviderConnectionStore | None = None,
    openrouter_redirect_uri: str | None = None,
    open_browser: Callable[[str], bool] | None = None,
) -> APIRouter:
    """Build the registry routes and copy legacy/env connections on startup.

    `openrouter_redirect_uri`: adónde vuelve el navegador tras «Conectar OpenRouter»;
    sin ella esas dos rutas no existen. `open_browser` es inyectable para tests.
    """
    store = store or ProviderConnectionStore(config_path=config_path)
    store.migrate(legacy_config.cloud, os.environ)
    active_cloud = store.active_cloud_config()
    if active_cloud is not None and on_activate is not None:
        on_activate(active_cloud)
    gateway = ProviderGateway(store, transport=transport)
    router = APIRouter(prefix="/v1/provider-connections", tags=["provider-connections"])

    @router.get("")
    def list_connections() -> dict:
        return {"connections": store.list()}

    if openrouter_redirect_uri:
        connect = OpenRouterConnect(
            store,
            gateway,
            redirect_uri=openrouter_redirect_uri,
            open_browser=open_browser,
        )

        @router.post("/openrouter/connect")
        def connect_openrouter() -> dict:
            """Abre OpenRouter para que la persona inicie sesión; la key llega sola a la vuelta."""
            return connect.start()

        @router.get("/openrouter/connect")
        def openrouter_connect_status() -> dict:
            """Cuántas conexiones terminaron: el escritorio lo compara con el número del arranque."""
            return {"completed": connect.completed()}

        @router.get("/openrouter/callback", response_class=HTMLResponse)
        def openrouter_callback(code: str | None = None, state: str | None = None) -> HTMLResponse:
            message = connect.finish(code, state)
            done = message.startswith("Listo")
            # Sin otra nube en uso queda ésta: si no, sus modelos no salen en ningún selector.
            if done and store.active_cloud_config() is None:
                store.activate(next(item["id"] for item in store.list() if item["provider"] == "openrouter"))
            # Si la conexión renovada es la nube activa, el chat tiene que usar la key nueva.
            active = store.active_cloud_config() if done else None
            if active is not None and active.provider == "openrouter" and on_activate is not None:
                on_activate(active)
            return HTMLResponse(
                _CALLBACK_PAGE.format(message=html.escape(message)),
                status_code=200 if done else 400,
                headers={"Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'"},
            )

    @router.post("", status_code=status.HTTP_201_CREATED)
    def create_connection(request: ProviderConnectionCreate) -> dict:
        try:
            return store.create(
                provider=request.provider,
                label=request.label,
                base_url=request.base_url,
                default_model=request.default_model,
                api_key=(request.api_key.get_secret_value() if request.api_key else None),
                max_tokens_param=request.max_tokens_param,
            )
        except ValueError as exc:
            # The finite messages from our validators contain no request value.
            raise HTTPException(status_code=400, detail=str(exc)) from None

    def _tags_payload() -> dict:
        return {
            "tags": {
                tag: (target.as_dict() if target is not None else None) for tag, target in store.tag_targets().items()
            },
            "modes": store.tag_modes(),
            "efforts": store.tag_efforts(),
        }

    @router.get("/tags")
    def list_tags() -> dict:
        return _tags_payload()

    @router.put("/tags/{tag}")
    def assign_tag(tag: str, request: ModelTagAssign) -> dict:
        if tag not in MODEL_TAGS:
            raise HTTPException(status_code=404, detail="etiqueta desconocida")
        try:
            store.assign_tag(tag, request.target, model=request.model)
        except KeyError:
            raise HTTPException(status_code=404, detail="provider connection not found") from None
        except ValueError as exc:
            # Mensajes finitos de nuestros validadores; no llevan valores del request.
            raise HTTPException(status_code=400, detail=str(exc)) from None
        return _tags_payload()

    @router.put("/tags/{tag}/mode")
    def set_tag_mode(tag: str, request: ModelTagMode) -> dict:
        if tag not in MODEL_TAGS:
            raise HTTPException(status_code=404, detail="etiqueta desconocida")
        store.set_tag_mode(tag, request.mode)
        return _tags_payload()

    @router.put("/tags/{tag}/effort")
    def set_tag_effort(tag: str, request: ModelTagEffort) -> dict:
        if tag not in MODEL_TAGS:
            raise HTTPException(status_code=404, detail="etiqueta desconocida")
        store.set_tag_effort(tag, request.variant)
        return _tags_payload()

    @router.delete("/tags/{tag}")
    def clear_tag(tag: str) -> dict:
        if tag not in MODEL_TAGS:
            raise HTTPException(status_code=404, detail="etiqueta desconocida")
        store.clear_tag(tag)
        return _tags_payload()

    @router.delete("/{connection_id}", status_code=status.HTTP_204_NO_CONTENT)
    def delete_connection(connection_id: str) -> None:
        if not store.delete(connection_id):
            raise HTTPException(status_code=404, detail="provider connection not found")

    @router.put("/{connection_id}/chosen-models")
    def set_chosen_models(connection_id: str, body: ChosenModels) -> dict:
        """Los modelos que la persona tildó: el selector muestra esos y el que está en uso."""
        try:
            store.set_chosen(connection_id, body.models)
        except KeyError:
            raise HTTPException(status_code=404, detail="provider connection not found") from None
        return next(connection for connection in store.list() if connection["id"] == connection_id)

    @router.put("/{connection_id}/api-key")
    def change_api_key(connection_id: str, body: ApiKeyChange) -> dict:
        """Cambia la clave sin cambiar el id (los bots y los puestos la nombran por id)."""
        try:
            store.set_api_key(connection_id, body.api_key.get_secret_value())
        except KeyError:
            raise HTTPException(status_code=404, detail="provider connection not found") from None
        except ValueError as exc:
            # Mensajes finitos de nuestros validadores; no llevan la clave.
            raise HTTPException(status_code=400, detail=str(exc)) from None
        connection = next(connection for connection in store.list() if connection["id"] == connection_id)
        # La que está en uso: la nube del resto de la app tiene que salir ya con la clave nueva.
        if connection.get("active") and on_activate is not None:
            on_activate(store.activate(connection_id))
        return connection

    @router.get("/{connection_id}/models")
    def list_connection_models(connection_id: str) -> dict:
        try:
            return gateway.models(connection_id)
        except KeyError:
            raise HTTPException(status_code=404, detail="provider connection not found") from None

    @router.post("/{connection_id}/probe")
    def probe_connection(connection_id: str) -> dict:
        try:
            return gateway.probe(connection_id)
        except KeyError:
            raise HTTPException(status_code=404, detail="provider connection not found") from None

    @router.post("/{connection_id}/activate")
    def activate_connection(connection_id: str) -> dict:
        try:
            cloud = store.activate(connection_id)
        except KeyError:
            raise HTTPException(status_code=404, detail="provider connection not found") from None
        if on_activate is not None:
            on_activate(cloud)
        return next(connection for connection in store.list() if connection["id"] == connection_id)

    return router
