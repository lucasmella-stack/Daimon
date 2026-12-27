"""Rutas de los servidores para las computadoras de los bots: listar, mirar la huella, agregar y quitar.

Agregar es en dos pasos. Primero `POST /huella` muestra las huellas del servidor (o dice que ya era
conocido). Después `POST` con las mismas huellas que la persona confirmó: el host las vuelve a pedir y
sólo sigue si coinciden. Ahí prueba entrar y usar Docker, y recién entonces lo guarda.
"""

from __future__ import annotations

from typing import Any

from fastapi import APIRouter, HTTPException, Request
from fastapi.concurrency import run_in_threadpool
from pydantic import BaseModel, Field

from ..auth_middleware import _local_browser_or_tool
from ..bot_computers import ComputadoraError, Computadoras
from ..bot_servers import Servidor, ServidorError, Servidores, leer_direccion


class _Direccion(BaseModel):
    address: str = Field(max_length=300)


class _Huellas(BaseModel):
    fingerprints: list[str] = Field(min_length=1, max_length=10)


class _Nuevo(BaseModel):
    name: str = Field(default="", max_length=60)
    address: str = Field(max_length=300)
    #: Las huellas que la persona vio y confirmó (vacío si el servidor ya era conocido).
    fingerprints: list[str] = Field(default_factory=list, max_length=10)


def build_bot_server_router(servidores: Servidores, computadoras: Computadoras) -> APIRouter:
    router = APIRouter(prefix="/v1/bot-servers", tags=["bots"])

    def _local(request: Request) -> None:
        if not _local_browser_or_tool(request):
            raise HTTPException(status_code=403, detail="Esto sólo se hace desde la ventana de Daimon.")
        tipo = request.headers.get("content-type", "").split(";")[0].strip().lower()
        if request.method != "GET" and tipo != "application/json":
            raise HTTPException(status_code=415, detail="Mandá el pedido como JSON.")

    def _huellas(direccion: str) -> dict[str, Any]:
        usuario, host, puerto = leer_direccion(direccion)
        real, puerto_real = servidores.ssh.real(usuario, host, puerto)
        if servidores.ssh.conocido(real, puerto_real):
            return {"address": f"{usuario}@{host}:{puerto}", "known": True, "fingerprints": []}
        return {
            "address": f"{usuario}@{host}:{puerto}",
            "known": False,
            "fingerprints": [huella for _linea, huella in servidores.ssh.huellas(real, puerto_real)],
        }

    def _agregar(pedido: _Nuevo) -> Servidor:
        usuario, host, puerto = leer_direccion(pedido.address)
        real, puerto_real = servidores.ssh.real(usuario, host, puerto)
        nueva = not servidores.ssh.conocido(real, puerto_real)
        if nueva:
            vistas = servidores.ssh.huellas(real, puerto_real)
            # Lo que se confía es lo que la persona vio: si el servidor muestra otra cosa ahora, no.
            if not pedido.fingerprints or sorted(pedido.fingerprints) != sorted(h for _l, h in vistas):
                raise ServidorError("La huella del servidor cambió desde que la viste. Volvé a mirarla.")
            servidores.ssh.confiar([linea for linea, _h in vistas])
        prueba = Servidor("srv_000000000000", "", usuario, host, puerto)
        try:
            computadoras.probar_servidor(prueba)
        except ComputadoraError:
            # Si no sirve, la huella no queda confiada: el próximo intento la vuelve a mostrar.
            if nueva:
                servidores.ssh.olvidar(real, puerto_real)
            raise
        return servidores.agregar(pedido.name, pedido.address)

    def _huellas_de(servidor_id: str) -> dict[str, Any]:
        servidor = servidores.get(servidor_id)
        real, puerto = servidores.ssh.real(servidor.usuario, servidor.host, servidor.puerto)
        return {"fingerprints": [h for _l, h in servidores.ssh.huellas(real, puerto)]}

    def _renovar(servidor_id: str, confirmadas: list[str]) -> dict[str, Any]:
        servidor = servidores.get(servidor_id)
        real, puerto = servidores.ssh.real(servidor.usuario, servidor.host, servidor.puerto)
        vistas = servidores.ssh.huellas(real, puerto)
        if sorted(confirmadas) != sorted(h for _l, h in vistas):
            raise ServidorError("La huella del servidor cambió desde que la viste. Volvé a mirarla.")
        servidores.ssh.olvidar(real, puerto)
        servidores.ssh.confiar([linea for linea, _h in vistas])
        try:
            computadoras.probar_servidor(servidor)
        except ComputadoraError as exc:
            if servidores.ssh.en_los_de_la_persona(real, puerto):
                nombre = real if puerto == 22 else f"[{real}]:{puerto}"
                raise ServidorError(
                    f"Tu ~/.ssh/known_hosts tiene la huella vieja y ése es tuyo: sacala con "
                    f"`ssh-keygen -R '{nombre}'` en una terminal y probá de nuevo."
                ) from exc
            raise
        return servidor.publico()

    @router.post("/{servidor_id}/fingerprint")
    async def huella_de(servidor_id: str, request: Request) -> dict[str, Any]:
        """Las huellas que muestra hoy un servidor ya agregado (por si lo reinstalaste)."""
        _local(request)
        try:
            return await run_in_threadpool(_huellas_de, servidor_id)
        except ServidorError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from None

    @router.post("/{servidor_id}/trust")
    async def renovar(servidor_id: str, pedido: _Huellas, request: Request) -> dict[str, Any]:
        """Confía en la huella nueva que la persona confirmó, si es la que el servidor muestra ahora."""
        _local(request)
        try:
            return await run_in_threadpool(_renovar, servidor_id, pedido.fingerprints)
        except (ServidorError, ComputadoraError) as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from None

    @router.get("")
    async def listar() -> dict[str, Any]:
        local = await run_in_threadpool(computadoras.docker_local)
        return {"local": local, "servers": [s.publico() for s in servidores.lista()]}

    @router.post("/fingerprint")
    async def huella(pedido: _Direccion, request: Request) -> dict[str, Any]:
        _local(request)
        try:
            return await run_in_threadpool(_huellas, pedido.address)
        except ServidorError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from None

    @router.post("", status_code=201)
    async def agregar(pedido: _Nuevo, request: Request) -> dict[str, Any]:
        _local(request)
        try:
            servidor = await run_in_threadpool(_agregar, pedido)
        except (ServidorError, ComputadoraError) as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from None
        return servidor.publico()

    @router.delete("/{servidor_id}")
    async def quitar(servidor_id: str, request: Request) -> dict[str, Any]:
        _local(request)
        try:
            servidores.get(servidor_id)
        except ServidorError as exc:
            raise HTTPException(status_code=404, detail=str(exc)) from None
        if await run_in_threadpool(computadoras.en_servidor, servidor_id):
            raise HTTPException(
                status_code=409, detail="Hay computadoras de bots en ese servidor: borralas antes de quitarlo."
            )
        servidores.quitar(servidor_id)
        return {"ok": True}

    return router
