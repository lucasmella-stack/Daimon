"""The Local selector's catalog and the switch between local models.

`GET /v1/local-models` lists the llama-server model and every chat-capable
Ollama model; `POST /v1/local-models/select` makes one of them the active local
model. Only one provider holds a chat model in memory at a time, so a switch
across providers stops Daimon's llama-server or unloads Ollama first (see
`backends/local_switch.py`). The switch runs in the background; its progress is
`GET /v1/local-models/select`.

`code_model` es el alias del modelo que programa en las corridas de código con el modelo local
(`backends/code_engine.py`), o null si programa el mismo que charla: el selector lo nombra.
"""

from __future__ import annotations

from typing import Any

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel

from ..backends import code_engine
from ..backends.local_parts import parts_of
from ..backends.local_switch import LocalSwitchError


class LocalModelSelect(BaseModel):
    id: str


def _switch(state: Any) -> Any:
    local = state.local
    if not callable(getattr(local, "select", None)):
        raise HTTPException(status_code=409, detail="el backend local no admite elegir modelo")
    return local


def build_local_models_router(state: Any) -> APIRouter:
    router = APIRouter(prefix="/v1/local-models", tags=["models"])

    @router.get("")
    def list_local_models() -> dict:
        local = state.local
        models = local.local_models() if callable(getattr(local, "local_models", None)) else []
        switch = getattr(getattr(local, "switch", None), "public", None)
        engine = code_engine.current()
        return {
            "active": getattr(local, "model_id", None),
            "provider": getattr(local, "provider", None),
            "switch": switch() if callable(switch) else None,
            "models": models,
            "code_model": engine.profile.alias if engine is not None else None,
            # Quién hace qué en el modelo local, según lo que sirve cada servidor (`local_parts`).
            "parts": parts_of(local, getattr(state, "vision_captioner", None), engine),
        }

    @router.get("/select")
    def switch_status() -> dict:
        return _switch(state).switch.public()

    @router.post("/select")
    def select_local_model(req: LocalModelSelect) -> dict:
        try:
            return _switch(state).select(req.id)
        except LocalSwitchError as exc:
            raise HTTPException(status_code=409, detail=str(exc)) from exc
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc

    return router
