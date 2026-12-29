"""Projects and their RAG over MonkeyGrab: HTTP contract (spec §4.2)."""

from __future__ import annotations

import json
import logging
import os
from collections.abc import Callable, Iterator
from dataclasses import asdict
from typing import Annotated, Any

from fastapi import APIRouter, File, Form, HTTPException, Response, UploadFile
from fastapi.responses import FileResponse, JSONResponse
from pydantic import BaseModel, Field

from ..live_response import LiveResponse
from ..project_rag import (
    DEFAULT_MAX_SOURCE_BYTES,
    ProjectStore,
    RagEngine,
    RagError,
    RagNoResults,
    RagSources,
    RagToken,
)
from ..project_study import Complete, StudyKind, StudyMalformed, build_study, document_text

log = logging.getLogger(__name__)


class ProjectCreate(BaseModel):
    name: str = Field(min_length=1, max_length=160)
    description: str = Field(default="", max_length=4000)
    tenant_id: str = Field(default="personal", min_length=1, max_length=100)


class ProjectUpdate(BaseModel):
    tenant_id: str = Field(default="personal", min_length=1, max_length=100)
    name: str | None = Field(default=None, min_length=1, max_length=160)
    description: str | None = Field(default=None, max_length=4000)


class TenantRequest(BaseModel):
    tenant_id: str = Field(default="personal", min_length=1, max_length=100)


class AskRequest(TenantRequest):
    # `min_length=0` a propósito: una pregunta vacía debe ser 400
    # ("question is required", spec §5), no el 422 de pydantic.
    question: str = Field(min_length=0, max_length=4000)
    # Modelo que redacta la respuesta (el selector de Proyectos). Sin él, el de MonkeyGrab.
    model: str | None = Field(default=None, max_length=200)
    # El chat de Proyectos al que pertenece la pregunta; lo crea la vista.
    conversation_id: str | None = Field(default=None, pattern=r"^[A-Za-z0-9_-]{1,64}$")


class StudyRequest(TenantRequest):
    kind: StudyKind
    source_id: str = Field(min_length=1, max_length=100)
    # El modelo del selector de Proyectos; sin él, el local.
    model: str | None = Field(default=None, max_length=200)
    # Lo escrito en el cuadro de Estudio: en qué enfocar el material. Opcional.
    focus: str | None = Field(default=None, max_length=2000)


def _sse(event: str, payload: dict[str, Any]) -> str:
    return f"event: {event}\ndata: {json.dumps(payload, ensure_ascii=False)}\n\n"


def build_projects_router(store: ProjectStore, engine: RagEngine, complete: Complete | None = None) -> APIRouter:
    router = APIRouter(prefix="/v1/projects", tags=["projects"])

    def call(operation: Callable[[], Any]) -> Any:
        try:
            return operation()
        except KeyError as exc:
            raise HTTPException(status_code=404, detail=str(exc).strip("'")) from exc
        except ValueError as exc:
            detail = str(exc)
            if "supports only" in detail or "media type" in detail:
                status = 415
            elif "too short" in detail.lower() or "question is required" in detail.lower():
                # Spec §5: pregunta demasiado corta → 400 en /ask.
                status = 400
            else:
                status = 409
            raise HTTPException(status_code=status, detail=detail) from exc
        except RuntimeError as exc:
            # El motor falla en duro (servicio caído, modelo caído): 503 con el motivo.
            raise HTTPException(status_code=503, detail=str(exc)) from exc

    @router.get("/capabilities")
    def capabilities() -> dict[str, Any]:
        return asdict(engine.capabilities())

    @router.get("/health")
    def health() -> JSONResponse:
        report = engine.health()
        return JSONResponse(status_code=200 if report.ok else 503, content=report.to_dict())

    @router.get("")
    def list_projects(tenant_id: str = "personal") -> dict[str, Any]:
        return {"projects": store.list_projects(tenant_id)}

    @router.post("", status_code=201)
    def create_project(request: ProjectCreate) -> dict[str, Any]:
        return call(lambda: store.create_project(**request.model_dump()))

    # Antes de `/{project_id}`: si no, "conversations" se leería como un id.
    @router.get("/conversations")
    def list_conversations(tenant_id: str = "personal", limit: int = 50) -> dict[str, Any]:
        return {"conversations": call(lambda: store.list_conversations(tenant_id, limit))}

    @router.get("/{project_id}")
    def get_project(project_id: str, tenant_id: str = "personal") -> dict[str, Any]:
        return call(lambda: store.get_project(project_id, tenant_id))

    @router.patch("/{project_id}")
    def update_project(project_id: str, request: ProjectUpdate) -> dict[str, Any]:
        values = request.model_dump(exclude_unset=True)
        tenant_id = values.pop("tenant_id", request.tenant_id)
        return call(lambda: store.update_project(project_id, tenant_id=tenant_id, **values))

    @router.delete("/{project_id}", status_code=204)
    def delete_project(project_id: str, tenant_id: str = "personal") -> Response:
        call(lambda: store.delete_project(project_id, tenant_id))
        return Response(status_code=204)

    @router.post("/{project_id}/sources", status_code=201)
    async def add_source(
        project_id: str,
        file: Annotated[UploadFile, File()],
        tenant_id: Annotated[str, Form()] = "personal",
    ) -> dict[str, Any]:
        max_bytes = int(os.environ.get("DAIMON_PROJECT_SOURCE_MAX_BYTES", DEFAULT_MAX_SOURCE_BYTES))
        content = await file.read(max_bytes + 1)
        source = call(
            lambda: store.add_source(
                project_id,
                filename=file.filename or "",
                media_type=file.content_type or "application/octet-stream",
                content=content,
                tenant_id=tenant_id,
                max_bytes=max_bytes,
            )
        )
        return {key: value for key, value in source.items() if key != "storage_path"}

    @router.get("/{project_id}/sources")
    def list_sources(project_id: str, tenant_id: str = "personal") -> dict[str, Any]:
        return {"sources": call(lambda: store.list_sources(project_id, tenant_id))}

    @router.get("/{project_id}/sources/{source_id}/file")
    def source_file(project_id: str, source_id: str, tenant_id: str = "personal") -> FileResponse:
        # Para el visor de Proyectos: abrir la fuente citada en su página.
        path, media_type, original_name = call(lambda: store.source_file(project_id, source_id, tenant_id))
        # Texto y Markdown se sirven como texto plano: con text/markdown el
        # navegador lo descarga en vez de mostrarlo.
        served_type = "application/pdf" if media_type == "application/pdf" else "text/plain; charset=utf-8"
        return FileResponse(path, media_type=served_type, filename=original_name, content_disposition_type="inline")

    @router.delete("/{project_id}/sources/{source_id}", status_code=204)
    def delete_source(project_id: str, source_id: str, tenant_id: str = "personal") -> Response:
        call(lambda: store.delete_source(project_id, source_id, tenant_id))
        return Response(status_code=204)

    @router.post("/{project_id}/index", status_code=202)
    def index_project(project_id: str, request: TenantRequest | None = None) -> dict[str, Any]:
        tenant_id = request.tenant_id if request else "personal"
        # Spec §5: if the engine is down, refuse before creating a corpus job.
        # `force=True`: the cached probe (30 s) must not decide the gate.
        report = engine.health(force=True)
        if not report.ok:
            raise HTTPException(status_code=503, detail=report.reason or "RAG engine unavailable")
        return call(lambda: engine.index(project_id, tenant_id))

    @router.get("/{project_id}/rag/status")
    def rag_status(project_id: str, tenant_id: str = "personal") -> dict[str, Any]:
        return call(lambda: engine.status(project_id, tenant_id))

    @router.get("/{project_id}/ingestion-jobs/{job_id}")
    def ingestion_job(project_id: str, job_id: str, tenant_id: str = "personal") -> dict[str, Any]:
        return call(lambda: store.get_ingestion_job(project_id, job_id, tenant_id))

    @router.get("/{project_id}/answers")
    def list_answers(
        project_id: str, tenant_id: str = "personal", limit: int = 30, conversation_id: str | None = None
    ) -> dict[str, Any]:
        return {"answers": call(lambda: store.list_answers(project_id, tenant_id, limit, conversation_id))}

    @router.delete("/{project_id}/conversations/{conversation_id}", status_code=204)
    def delete_conversation(project_id: str, conversation_id: str, tenant_id: str = "personal") -> Response:
        call(lambda: store.delete_conversation(project_id, conversation_id, tenant_id))
        return Response(status_code=204)

    @router.get("/{project_id}/answers/{answer_id}")
    def get_answer(project_id: str, answer_id: str, tenant_id: str = "personal") -> dict[str, Any]:
        return call(lambda: store.get_answer(project_id, answer_id, tenant_id))

    @router.post("/{project_id}/study")
    def study(project_id: str, request: StudyRequest) -> dict[str, Any]:
        """Resumen, esquema o cuestionario de una fuente, con el modelo elegido (como Estudio de MonkeyGrab)."""
        if complete is None:
            raise HTTPException(status_code=503, detail="Estudio no está disponible en este host")
        path, media_type, name = call(lambda: store.source_file(project_id, request.source_id, request.tenant_id))
        try:
            text = document_text(path, media_type)
        except ValueError as exc:
            log.warning("estudio: no se pudo leer %s: %s", request.source_id, exc)
            raise HTTPException(status_code=422, detail=str(exc)) from exc
        try:
            return build_study(request.kind, name, text, complete, request.model, request.focus)
        except StudyMalformed as exc:
            log.warning(
                "estudio: %s de %s con %s no respetó la forma: %s", request.kind, request.source_id, request.model, exc
            )
            raise HTTPException(status_code=422, detail=str(exc)) from exc
        except RuntimeError as exc:
            log.warning("estudio: el modelo %s no pudo: %s", request.model, exc)
            raise HTTPException(status_code=503, detail=str(exc)) from exc

    @router.post("/{project_id}/ask")
    def ask(project_id: str, request: AskRequest) -> LiveResponse:
        # The first event is pulled eagerly so a missing corpus or a short
        # question becomes a proper status code instead of a broken stream.
        events = call(
            lambda: engine.answer(
                project_id,
                request.question,
                request.tenant_id,
                model=request.model or None,
                conversation_id=request.conversation_id,
            )
        )
        first = call(lambda: next(events, None))
        if first is None:
            # The engine produced no events: an upstream failure, reported as
            # 503 like every other engine failure (call() maps RuntimeError to
            # 503), never as an empty 200 stream.
            raise HTTPException(status_code=503, detail="RAG engine returned no events")

        def relay() -> Iterator[str]:
            for event in [first] if first is not None else []:
                yield _frame(event)
            # Past the first event the response is already a 200 SSE stream, so a
            # failure here (e.g. the upstream connection drops mid-generation) can
            # no longer become a status code: report it as an `error` frame instead
            # of letting the exception truncate the stream silently.
            try:
                for event in events:
                    yield _frame(event)
            except Exception as exc:
                log.exception("ask stream failed for project %s", project_id)
                yield _frame(RagError(str(exc)))

        return LiveResponse(
            relay(), media_type="text/event-stream", headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"}
        )

    return router


def _frame(event: Any) -> str:
    if isinstance(event, RagToken):
        return _sse("token", {"token": event.text})
    if isinstance(event, RagSources):
        return _sse("sources", {"answer_id": event.answer_id, "model": event.model, "sources": event.sources})
    if isinstance(event, RagNoResults):
        return _sse("no_results", {})
    if isinstance(event, RagError):
        return _sse("error", {"error": event.reason})
    raise TypeError(f"unexpected RAG event {event!r}")
