"""La bóveda de un proyecto desde la app: ver los nombres, guardar y quitar. Los valores no salen nunca."""

from __future__ import annotations

from pathlib import Path
from typing import Any

from fastapi import APIRouter, HTTPException, Request
from starlette.concurrency import run_in_threadpool

from ..auth_middleware import _local_browser_or_tool
from ..mail.vault import VaultLocked
from ..project_vault import ProjectVault, ProjectVaultError, project_folder


def build_project_vault_router(vault: ProjectVault) -> APIRouter:
    router = APIRouter(prefix="/v1/project-vault", tags=["editor"])

    async def _run(request: Request, workspace: str, action: Any) -> Any:
        # Son las claves de la persona: ni una página web ni un dominio ajeno las listan o cambian.
        if not _local_browser_or_tool(request):
            raise HTTPException(status_code=403, detail="Esto sólo se hace desde la ventana de Daimon.")

        def work() -> Any:
            return action(project_folder(workspace))

        try:
            return await run_in_threadpool(work)
        except ProjectVaultError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from None
        except VaultLocked:
            raise HTTPException(
                status_code=409, detail="La bóveda está cerrada: falta su archivo de clave, o no es el de estos datos."
            ) from None

    @router.get("")
    async def names(request: Request, workspace: str = "") -> dict[str, list[str]]:
        return {"names": await _run(request, workspace, vault.names)}

    @router.put("")
    async def put(request: Request, workspace: str = "") -> dict[str, str]:
        if request.headers.get("content-type", "").split(";")[0].strip().lower() != "application/json":
            raise HTTPException(status_code=415, detail="Mandá el pedido como JSON.")
        try:
            body = await request.json()
        except ValueError:
            body = None
        if not isinstance(body, dict):
            raise HTTPException(status_code=400, detail="Pedido mal armado.")

        def save(folder: Path) -> str:
            return vault.put(folder, body.get("name"), body.get("value"))

        return {"name": await _run(request, workspace, save)}

    @router.delete("/{name}")
    async def delete(name: str, request: Request, workspace: str = "") -> dict[str, bool]:
        if not await _run(request, workspace, lambda folder: vault.delete(folder, name)):
            raise HTTPException(status_code=404, detail="Esa clave ya no está.")
        return {"ok": True}

    return router
