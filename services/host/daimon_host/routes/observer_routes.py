"""`/v1/observer` — el Observador: su configuración y el pedido de una idea."""

from __future__ import annotations

import logging
from collections.abc import Callable
from typing import Any, Literal, Protocol

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, Field

from .. import observer
from ..backends import Backend, OpenAICompatBackend
from ..provider_connections import ProviderConnectionStore
from ..senses import LOCAL_VISION, SenseRoute

logger = logging.getLogger(__name__)


class Recaller(Protocol):
    def recall_hits(self, query: str, limit: int = 5, *, private: bool = False) -> list[dict[str, Any]]: ...


class ObserverChoice(BaseModel):
    enabled: bool
    target: str = LOCAL_VISION
    model: str | None = None


class ObserveRequest(BaseModel):
    section: str = Field(max_length=200)
    # El shell manda lo que hay en pantalla entero; acá se recorta antes del modelo.
    screen: str = Field(default="", max_length=200_000)
    focus: str | None = Field(default=None, max_length=4000)
    name: str = Field(default="Daimon", max_length=80)
    # `manual`: la persona lo pidió. El resto son disparadores que sólo valen prendido.
    trigger: Literal["manual", "error", "stuck"] = "manual"
    # La captura de la pantallita en vivo (modo acompañante), JPEG en base64 sin prefijo.
    # Sólo llega si la persona está compartiendo la pantalla con Daimon.
    image: str | None = Field(default=None, min_length=64, max_length=4_000_000, pattern=r"^/9j/[A-Za-z0-9+/]+={0,2}$")


def build_observer_router(
    local: Callable[[], Backend],
    connections: ProviderConnectionStore | None,
    memory: Recaller,
    cloud_backend: Callable[..., Any] = OpenAICompatBackend,
) -> APIRouter:
    router = APIRouter(prefix="/v1/observer")

    def _cloud(route: SenseRoute):
        """La conexión de la ruta y su credencial, o None si ya no sirven."""
        if not route.is_cloud or connections is None:
            return None
        connection = connections.get(route.target)
        api_key = connections.api_key(route.target) if connection else None
        return (connection, api_key) if connection is not None and api_key else None

    def _state(config: observer.ObserverConfig) -> dict:
        available = not config.route.is_cloud or _cloud(config.route) is not None
        return {**config.as_dict(), "available": available}

    @router.get("")
    def get_observer() -> dict:
        return _state(observer.load_config())

    @router.put("")
    def put_observer(choice: ObserverChoice) -> dict:
        if choice.target == LOCAL_VISION:
            route = SenseRoute()
        else:
            model = (choice.model or "").strip()
            if connections is None or connections.get(choice.target) is None:
                raise HTTPException(status_code=404, detail="unknown provider connection")
            if not model:
                raise HTTPException(status_code=400, detail="a cloud target needs a model")
            route = SenseRoute(target=choice.target, model=model)
        config = observer.ObserverConfig(enabled=choice.enabled, route=route)
        observer.save_config(config)
        return _state(config)

    @router.post("/suggest")
    def suggest(request: ObserveRequest) -> dict:
        """Una idea sobre lo que la persona tiene delante, o `suggestion: null` si no hay nada útil."""
        config = observer.load_config()
        if request.trigger != "manual" and not config.enabled:
            raise HTTPException(status_code=409, detail="the observer is off")

        source = "cloud" if _cloud(config.route) is not None else "local"
        has_text = len(request.screen.strip()) >= observer.MIN_SCREEN_CHARS
        if not has_text and not request.image:
            # Una vista vacía: sin nada que mirar no se consulta la memoria ni el modelo.
            return {"suggestion": None, "source": source, "model": "", "memories": 0}

        # Sólo con texto en pantalla: con la sección sola no se sabe si una memoria habla de lo mismo.
        memories: list[str] = []
        if has_text:
            # Lo personal sólo entra si piensa el modelo local: a la nube no viaja.
            recalled = memory.recall_hits(
                observer.memory_query(request.section, request.screen),
                limit=observer.MAX_MEMORIES * 2,
                private=source == "local",
            )
            memories = observer.relevant(recalled, f"{request.section} {request.screen}")[: observer.MAX_MEMORIES]
        cloud = _cloud(config.route)
        if cloud is not None:
            connection, api_key = cloud
            backend = cloud_backend(
                connection.base_url,
                config.route.model or connection.default_model,
                api_key=api_key,
                max_tokens_param=connection.max_tokens_param,
                extra_body=connection.extra_body,
                provider_id=connection.provider,
            )
        else:
            # Sin nube elegida (o con una conexión que ya no sirve), piensa el local:
            # lo que hay en pantalla no sale a otro proveedor por descarte.
            backend = local()
        # Un local sin visión no recibe la captura; uno de nube, sí: si no puede verla, se le pregunta de nuevo sin ella.
        image = request.image if cloud is not None or getattr(backend, "supports_vision", False) else None

        def ask(with_image: str | None):
            messages = observer.build_messages(
                name=request.name,
                section=request.section,
                screen=request.screen if has_text else "",
                focus=request.focus,
                memories=memories,
                image=with_image,
            )
            return backend.generate(messages, max_tokens=observer.MAX_IDEA_TOKENS, temperature=0.4)

        saw_screen = image is not None
        try:
            try:
                result = ask(image)
            except Exception:
                if image is None or not has_text:
                    raise
                logger.warning(
                    "el observador no pudo mirar la captura; vuelve a pensar sólo con el texto", exc_info=True
                )
                saw_screen = False
                result = ask(None)
        except Exception:  # noqa: BLE001 - el motivo va al log, nunca al panel
            logger.warning("el observador no pudo pensar", exc_info=True)
            raise HTTPException(status_code=502, detail="the observer model did not answer") from None
        return {
            "suggestion": observer.clean_idea(result.content),
            "source": "cloud" if cloud is not None else "local",
            "model": result.model_id,
            "memories": len(memories),
            "saw_screen": saw_screen,
        }

    return router
