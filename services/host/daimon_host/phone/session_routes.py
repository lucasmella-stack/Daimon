"""Los paneles de la sesión de Código del teléfono.

Todo cuelga de la sesión (`/v1/agent-kernel/sessions/{id}/…`): la copia de trabajo la saca el host
de la propia sesión (`CodingWorkflowService.session_copy`), el teléfono nunca elige la carpeta.
"""

from __future__ import annotations

import asyncio
import base64
import json
from collections.abc import AsyncIterator, Callable
from pathlib import Path
from typing import Any, TypeVar

from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, Field

from ..coding_workflow import CodingWorkflowService
from ..git_workflow import GitWorkflowError
from .session_files import MAX_BYTES, SessionFileConflict, SessionFileError, list_dir, read_file, write_file
from .session_git import MAX_MESSAGE
from .session_git import commit as git_commit
from .session_git import status as git_status
from .session_git import sync as git_sync
from .session_pty import PtyLimit, PtyManager

T = TypeVar("T")


class SessionFileWrite(BaseModel):
    path: str = Field(min_length=1, max_length=1_000)
    # Un poco más que el tope en bytes del servicio: así uno apenas pasado recibe su motivo («Pasa de
    # 1 MB»), y no un 422 genérico; el tope de verdad lo aplica `write_file` contando bytes.
    content: str = Field(max_length=MAX_BYTES + MAX_BYTES // 10)
    # El hash de lo que se leyó: sin él no se pisa un archivo que ya existe.
    expected_sha256: str | None = Field(default=None, min_length=64, max_length=64)


class PtySize(BaseModel):
    cols: int = Field(ge=10, le=500)
    rows: int = Field(ge=4, le=300)


class PtyInput(BaseModel):
    # Lo que se tipea (o se pega): hasta 64 KB por pedido.
    data: str = Field(min_length=1, max_length=65_536)


#: Cada cuánto, sin salida nueva, se manda un latido: así un corte se nota y nada en el medio cierra.
_KEEPALIVE_S = 15.0


class SessionCommit(BaseModel):
    message: str = Field(min_length=1, max_length=MAX_MESSAGE)


def build_session_tools_router(service: CodingWorkflowService, consoles: PtyManager | None = None) -> APIRouter:
    router = APIRouter(prefix="/v1/agent-kernel/sessions/{session_id}", tags=["agent-kernel"])
    ptys = consoles or PtyManager()
    router.add_event_handler("shutdown", ptys.close_all)

    def in_copy(session_id: str, work: Callable[[Path], T]) -> T:
        """Corre `work` en la copia de la sesión y traduce cada falla a su código, con el motivo."""
        try:
            return work(service.session_copy(session_id))
        except KeyError as exc:
            raise HTTPException(status_code=404, detail="Esa sesión no existe.") from exc
        except SessionFileConflict as exc:
            raise HTTPException(status_code=409, detail=str(exc)) from exc
        except SessionFileError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc
        except (ValueError, GitWorkflowError) as exc:
            raise HTTPException(status_code=409, detail=str(exc)) from exc

    @router.get("/files")
    def files(session_id: str, dir: str = "") -> dict[str, Any]:  # noqa: A002 - es el nombre del parámetro de la URL
        return {"dir": dir, "entries": in_copy(session_id, lambda root: list_dir(root, dir))}

    @router.get("/file")
    def file(session_id: str, path: str) -> dict[str, Any]:
        return in_copy(session_id, lambda root: read_file(root, path))

    @router.put("/file")
    def save(session_id: str, body: SessionFileWrite) -> dict[str, Any]:
        return in_copy(
            session_id, lambda root: write_file(root, body.path, body.content, expected_sha256=body.expected_sha256)
        )

    @router.get("/git")
    def git(session_id: str) -> dict[str, Any]:
        return in_copy(session_id, git_status)

    @router.post("/git/commit")
    def commit(session_id: str, body: SessionCommit) -> dict[str, Any]:
        head = in_copy(session_id, lambda root: git_commit(root, body.message))
        return {"commit": head, "status": in_copy(session_id, git_status)}

    @router.post("/git/sync")
    def sync(session_id: str) -> dict[str, Any]:
        return in_copy(session_id, git_sync)

    # -- la consola real (xterm.js en el teléfono; spec §7 ter) ---------------------------------
    def console(session_id: str, terminal_id: str):  # noqa: ANN202 - PtyTerminal
        try:
            return ptys.get(session_id, terminal_id)
        except KeyError as exc:
            raise HTTPException(status_code=404, detail="Esa consola ya no está.") from exc

    @router.post("/pty")
    def open_console(session_id: str, size: PtySize) -> dict[str, Any]:
        root = in_copy(session_id, lambda copy: copy)
        try:
            terminal = ptys.open(session_id, root, cols=size.cols, rows=size.rows)
        except PtyLimit as exc:
            raise HTTPException(status_code=409, detail=str(exc)) from exc
        return {"id": terminal.id}

    @router.get("/pty")
    def list_consoles(session_id: str) -> dict[str, Any]:
        ptys.reap()
        return {"consoles": [{"id": terminal.id} for terminal in ptys.list(session_id)]}

    @router.get("/pty/{terminal_id}/stream")
    async def stream(session_id: str, terminal_id: str, request: Request, since: int = 0) -> StreamingResponse:
        """La salida en vivo desde `since`: cada trozo con sus posiciones (para retomar) en base64."""
        terminal = console(session_id, terminal_id)

        async def events() -> AsyncIterator[str]:
            offset = max(since, 0)
            while True:
                chunk = terminal.read_since(offset)
                if chunk.data:
                    payload = {
                        "type": "data",
                        "start": chunk.start,
                        "end": chunk.end,
                        "b64": base64.b64encode(chunk.data).decode(),
                    }
                    yield f"data: {json.dumps(payload)}\n\n"
                offset = chunk.end
                if chunk.exited:
                    yield f"data: {json.dumps({'type': 'exit', 'code': chunk.exit_code})}\n\n"
                    return
                if await request.is_disconnected():
                    return
                fresh = await asyncio.to_thread(terminal.wait_for, offset, _KEEPALIVE_S)
                if not fresh:
                    yield ": latido\n\n"

        return StreamingResponse(
            events(), media_type="text/event-stream", headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"}
        )

    @router.post("/pty/{terminal_id}/input")
    def type_into(session_id: str, terminal_id: str, body: PtyInput) -> dict[str, bool]:
        console(session_id, terminal_id).write(body.data)
        return {"ok": True}

    @router.post("/pty/{terminal_id}/resize")
    def resize(session_id: str, terminal_id: str, size: PtySize) -> dict[str, bool]:
        console(session_id, terminal_id).resize(cols=size.cols, rows=size.rows)
        return {"ok": True}

    @router.delete("/pty/{terminal_id}")
    def close_console(session_id: str, terminal_id: str) -> dict[str, bool]:
        try:
            ptys.close(session_id, terminal_id)
        except KeyError as exc:
            raise HTTPException(status_code=404, detail="Esa consola ya no está.") from exc
        return {"closed": True}

    return router
