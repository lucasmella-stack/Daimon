"""Las propuestas MCP de un bot: una herramienta que escribe se propone, la persona aprueba, y corre una vez.

Es la misma maquinaria que los correos (`proposals.py`): una corrida oculta del kernel con un pedido
externo `mcp.call` cuya huella cubre el servidor, la herramienta y los argumentos. Aprobar es resolver,
comprobar que el bot todavía puede usar ese servidor y que sigue conectado, reclamar, llamar y cerrar.
Un aprobado que no corre se retira: nunca queda a medias ni corre dos veces.

Lo que devuelve la herramienta lo ve la persona en la tarjeta; a la charla del bot sólo va una nota fija
(el resultado viene de un servidor ajeno y no puede entrar como texto del bot).
"""

from __future__ import annotations

import asyncio
import contextlib
import json
import logging
from datetime import UTC, datetime
from typing import Any

from ..agent_kernel import (
    AgentKernelStore,
    ApprovalCreate,
    ApprovalResolve,
    RunCreate,
    SessionCreate,
    TaskCreate,
)
from ..agent_kernel.sessions import SUPERFICIE_OCULTA
from .store import BotNotFound, BotStore

logger = logging.getLogger(__name__)

ACCION = "mcp.call"
MAX_POR_HILO = 20
MAX_PENDIENTES = 10
#: Lo que pueden pesar los argumentos propuestos, en JSON.
MAX_ARGUMENTOS = 20_000
#: Lo que se guarda del resultado para la tarjeta.
MAX_RESULTADO = 2_000
_INTENTOS_CIERRE = 3
_VENCIDA = "la propuesta se venció: pedile al bot que la proponga de nuevo"
_ESTADOS = {
    "pending": "pending",
    "approved": "executing",
    "executing": "executing",
    "done": "done",
    "failed": "failed",
    "outcome_unknown": "outcome_unknown",
    "expired": "expired",
    "withdrawn": "discarded",
    "rejected": "discarded",
}


def _hora(texto: str | None) -> datetime | None:
    if not texto:
        return None
    try:
        hora = datetime.fromisoformat(texto)
    except ValueError:
        return None
    return hora if hora.tzinfo else hora.replace(tzinfo=UTC)


class PropuestaInvalida(ValueError):
    """Lo que el bot pidió no se puede proponer. El texto va al modelo."""


class McpProposals:
    """Propone, lista, aprueba y descarta las llamadas MCP que escriben.

    Args:
        kernel: El Agent Kernel donde viven las aprobaciones.
        store: Los bots (de ahí salen los servidores habilitados y la charla).
        conexiones: Las conexiones MCP del host (`ConexionesMcp`).
    """

    def __init__(self, kernel: AgentKernelStore, store: BotStore, conexiones: Any) -> None:
        self._kernel = kernel
        self._store = store
        self._conexiones = conexiones
        self._detalles: dict[str, str] = {}
        self._resultados: dict[str, str] = {}

    # --- proponer ------------------------------------------------------------

    def propose(self, bot_id: str, server_id: str, tool: str, args: dict[str, Any]) -> dict[str, Any]:
        """Guarda la propuesta. No corre nada. Devuelve la propuesta como la ve la pantalla.

        Raises:
            PropuestaInvalida: El servidor no está habilitado o conectado, la herramienta no existe,
                los argumentos son demasiado grandes, o ya hay demasiadas pendientes.
        """
        herramienta = self._herramienta(bot_id, server_id, tool)
        if not isinstance(args, dict):
            raise PropuestaInvalida("los argumentos tienen que ser un objeto")
        try:
            crudo = json.dumps(args, ensure_ascii=False, sort_keys=True)
        except (TypeError, ValueError):
            raise PropuestaInvalida("los argumentos no se pueden guardar") from None
        if len(crudo) > MAX_ARGUMENTOS:
            raise PropuestaInvalida("los argumentos son demasiado largos para proponerlos")
        if sum(1 for p in self._pedidos(bot_id) if p["status"] == "pending") >= MAX_PENDIENTES:
            raise PropuestaInvalida(
                f"ya hay {MAX_PENDIENTES} acciones esperando que la persona decida: que decida alguna antes de proponer otra"
            )
        etiqueta, _url = self._conexiones.servicio(server_id)
        from .mcp_tools import solo_lee

        lee = solo_lee(herramienta)
        if not lee and self._conexiones.permiso(server_id) != "escritura":
            raise PropuestaInvalida("esa conexión está en sólo lectura: el permiso se cambia en Conexiones")
        payload = {
            "server": server_id,
            "label": etiqueta,
            "tool": tool,
            "description": " ".join(str(herramienta.get("description") or "").split())[:400],
            "args": json.loads(crudo),
            # Una lectura que la persona no prendió en su lista: al correr se comprueba que siga siendo
            # de lectura, y la tarjeta le dice dónde dejarla correr sola.
            "read": lee,
        }
        run = self._kernel.create_run(
            RunCreate(
                session_id=self._sesion(bot_id),
                objective=f"{etiqueta}: {tool}"[:500],
                surface=SUPERFICIE_OCULTA,
                tasks=[
                    TaskCreate(
                        title="Usar la herramienta aprobada", instructions="La corre la aprobación, no un agente."
                    )
                ],
            )
        )
        pedido = self._kernel.request_step_approval(
            run["tasks"][0]["id"],
            ApprovalCreate(action_type=ACCION, rationale=f"{etiqueta}: {tool}"[:300], payload=payload, external=True),
        )
        return self._vista(pedido, bot_id)

    def pending(self, bot_id: str) -> list[dict[str, Any]]:
        self._kernel.expire_unclaimed_external_approvals()
        return [self._vista(p, bot_id) for p in self._pedidos(bot_id)[-MAX_POR_HILO:]]

    # --- decidir -------------------------------------------------------------

    def approve(self, proposal_id: str, payload_hash: str) -> dict[str, Any]:
        """La persona aprueba lo que vio. Corre una sola vez; devuelve el estado final.

        Raises:
            KeyError: No existe.
            ValueError: La huella no es la de la propuesta, o venció.
        """
        bot_id = self.bot_de(proposal_id)
        try:
            self._kernel.resolve_approval(
                proposal_id, ApprovalResolve(decision="approved", resolved_by="person", payload_hash=payload_hash)
            )
        except ValueError:
            if self._kernel.approval_status(proposal_id) == "pending":
                raise
        estado = self._kernel.approval_status(proposal_id)
        if estado == "expired":
            raise ValueError(_VENCIDA)
        if estado != "approved":
            return self._estado(proposal_id, bot_id)
        payload = self._kernel.approval_with_session(proposal_id).get("payload") or {}
        motivo = self._no_puede(bot_id, payload)
        if motivo:
            self._retirar(proposal_id, bot_id, motivo)
            return self._estado(proposal_id, bot_id)
        try:
            reclamado = self._kernel.claim_approval(proposal_id, payload_hash)
        except ValueError:
            estado = self._kernel.approval_status(proposal_id)
            if estado == "expired":
                raise ValueError(_VENCIDA) from None
            if estado == "approved":
                self._retirar(proposal_id, bot_id, "el contenido guardado no coincide con lo que aprobaste")
            return self._estado(proposal_id, bot_id)
        resultado, nota, detalle, salida = self._correr(reclamado["payload"])
        self._cerrar(proposal_id, resultado)
        if detalle:
            self._detalles[proposal_id] = detalle
        if salida:
            self._resultados[proposal_id] = salida
        self._nota(bot_id, nota)
        return self._estado(proposal_id, bot_id)

    def discard(self, proposal_id: str) -> dict[str, Any]:
        bot_id = self.bot_de(proposal_id)
        self._kernel.resolve_approval(proposal_id, ApprovalResolve(decision="rejected", resolved_by="person"))
        if self._kernel.approval_status(proposal_id) not in ("rejected", "withdrawn"):
            raise ValueError("esta acción ya no se puede descartar")
        return self._estado(proposal_id, bot_id)

    def withdraw_for_thread(self, thread_id: str, servers: set[str] | None = None) -> int:
        """Retira lo pendiente de un bot (todo, o sólo de esos servidores). Devuelve cuántos retiró."""
        retirados = 0
        for pedido in self._pedidos(thread_id):
            if pedido["status"] != "pending":
                continue
            if servers is not None and (pedido.get("payload") or {}).get("server") not in servers:
                continue
            self._kernel.resolve_approval(pedido["id"], ApprovalResolve(decision="rejected", resolved_by="system"))
            retirados += 1
        return retirados

    def withdraw_for_server(self, server_id: str) -> int:
        """Retira lo pendiente de un servidor en todos los bots (lo desconectaron)."""
        retirados = 0
        for pedido in self._kernel.approvals_of_surface(SUPERFICIE_OCULTA):
            if pedido.get("action_type") != ACCION or pedido["status"] != "pending":
                continue
            if (pedido.get("payload") or {}).get("server") != server_id:
                continue
            self._kernel.resolve_approval(pedido["id"], ApprovalResolve(decision="rejected", resolved_by="system"))
            retirados += 1
        return retirados

    def bot_de(self, proposal_id: str) -> str:
        """El bot de una propuesta MCP. KeyError si no existe o no es una propuesta MCP de bot."""
        pedido = self._kernel.approval_with_session(proposal_id)
        if pedido.get("surface") != SUPERFICIE_OCULTA or pedido.get("action_type") != ACCION:
            raise KeyError("approval not found")
        bot_id = (self._kernel.get_session(pedido["session_id"]) or {}).get("metadata", {}).get("bot_id")
        if bot_id is None:
            raise KeyError("approval not found")
        return bot_id

    # --- internos ------------------------------------------------------------

    def _herramienta(self, bot_id: str, server_id: str, tool: str) -> dict[str, Any]:
        bot = self._store.get_bot(bot_id)
        if bot is None or bot["archived"]:
            raise PropuestaInvalida("el bot no está disponible")
        if server_id not in (bot.get("mcp_servers") or []):
            raise PropuestaInvalida("ese servicio no está habilitado para este bot")
        if server_id not in self._conexiones.conectados():
            raise PropuestaInvalida("ese servicio no está conectado: hay que conectarlo en Conexiones")
        for herramienta in self._conexiones.herramientas(server_id):
            if herramienta.get("name") == tool:
                return herramienta
        raise PropuestaInvalida("esa herramienta no existe en el servicio")

    def _no_puede(self, bot_id: str, payload: dict[str, Any]) -> str:
        """Por qué ya no se puede correr lo aprobado (vacío si se puede)."""
        from .mcp_tools import solo_lee

        servidor = str(payload.get("server"))
        try:
            herramienta = self._herramienta(bot_id, servidor, str(payload.get("tool")))
        except PropuestaInvalida as exc:
            return str(exc)
        # El permiso pudo bajar a sólo lectura después de proponerla: lo aprobado ya no corre.
        if not solo_lee(herramienta) and self._conexiones.permiso(servidor) != "escritura":
            return "esa conexión quedó en sólo lectura: el permiso se cambia en Conexiones"
        return ""

    def _correr(self, payload: dict[str, Any]) -> tuple[str, str, str, str]:
        """Corre lo reclamado, una vez. (resultado del kernel, nota de la charla, detalle, salida)."""
        from ..mcp_conexiones import ConexionInvalida, ResultadoIncierto

        etiqueta, tool = payload.get("label"), payload.get("tool")
        try:
            salida = asyncio.run(
                self._conexiones.llamar(
                    payload["server"],
                    tool,
                    payload.get("args") or {},
                    # Se aprobó como lectura: si el servidor ya no la declara así, no corre.
                    solo_si_lee=_es_lectura(payload),
                )
            )
        except ResultadoIncierto:
            # El pedido salió y se cortó: pudo haberse hecho. Nunca «no se hizo», que invita a repetirlo.
            return (
                "outcome_unknown",
                f"🔧 No sé si se hizo en {etiqueta}: {tool}",
                "No sé si se hizo: revisalo en el servicio.",
                "",
            )
        except ConexionInvalida as exc:
            return "failed", f"🔧 No se hizo en {etiqueta}: {tool}", str(exc), ""
        except Exception as exc:  # noqa: BLE001 - pudo haberse hecho: no se reintenta y se avisa
            logger.warning("propuesta MCP con error inesperado (%s)", type(exc).__name__)
            return (
                "outcome_unknown",
                f"🔧 No sé si se hizo en {etiqueta}: {tool}",
                "No sé si se hizo: revisalo en el servicio.",
                "",
            )
        if salida.startswith("Error del servicio:"):
            return (
                "failed",
                f"🔧 No se hizo en {etiqueta}: {tool}",
                "El servicio devolvió un error (está abajo).",
                salida[:MAX_RESULTADO],
            )
        return "done", f"🔧 Hecho en {etiqueta}: {tool}", "", salida[:MAX_RESULTADO]

    def _cerrar(self, proposal_id: str, resultado: str) -> None:
        for intento in range(1, _INTENTOS_CIERRE + 1):
            try:
                self._kernel.finish_approval(proposal_id, resultado)
                return
            except ValueError:
                return
            except Exception as exc:  # noqa: BLE001 - se registra el tipo, nunca el contenido
                logger.error("no se pudo cerrar una acción MCP (%s), intento %d", type(exc).__name__, intento)

    def _retirar(self, proposal_id: str, bot_id: str, motivo: str) -> None:
        with contextlib.suppress(ValueError):
            self._kernel.withdraw_approved(proposal_id)
        self._detalles[proposal_id] = motivo
        self._nota(bot_id, f"🔧 No se hizo: {motivo}")

    def _pedidos(self, bot_id: str) -> list[dict[str, Any]]:
        """Los pedidos MCP del bot. Los pendientes que pasaron su plazo quedan vencidos (como en el correo):
        si no, ocuparían para siempre el tope de pendientes."""
        sesion = self._sesion(bot_id)

        def leer() -> list[dict[str, Any]]:
            return [
                p
                for p in self._kernel.approvals_of_surface(SUPERFICIE_OCULTA, session_id=sesion)
                if p.get("action_type") == ACCION
            ]

        pedidos = leer()
        ahora = datetime.now(UTC)
        vencidos = False
        for pedido in pedidos:
            vence = _hora(pedido.get("expires_at"))
            if pedido["status"] != "pending" or vence is None or vence > ahora:
                continue
            # Un «sí» del sistema sobre un pedido vencido: el kernel lo deja `expired`.
            with contextlib.suppress(ValueError):
                self._kernel.resolve_approval(
                    pedido["id"],
                    ApprovalResolve(decision="approved", resolved_by="system", payload_hash=pedido["payload_hash"]),
                )
            vencidos = True
        return leer() if vencidos else pedidos

    def _sesion(self, bot_id: str) -> str:
        bot = self._store.get_bot(bot_id)
        if bot is None:
            raise BotNotFound(bot_id)
        sesion = self._kernel.create_session(
            SessionCreate(
                title=f"Acciones de {bot['name']}",
                surface=SUPERFICIE_OCULTA,
                metadata={"bot_id": bot_id},
                idempotency_key=f"bot-mcp:{bot_id}",
            )
        )
        return str(sesion["id"])

    def _estado(self, proposal_id: str, bot_id: str) -> dict[str, Any]:
        return self._vista(self._kernel.approval_with_session(proposal_id), bot_id)

    def _nota(self, bot_id: str, texto: str) -> None:
        try:
            self._store.add_message(bot_id, role="event", content=texto)
        except BotNotFound:
            logger.warning("no se pudo guardar la nota de una acción MCP: el bot ya no existe")

    def _vista(self, pedido: dict[str, Any], bot_id: str) -> dict[str, Any]:
        """Como la ve la pantalla. Tiene los campos de un correo (vacíos) para que la lista sea una sola."""
        datos = pedido.get("payload") or {}
        return {
            "id": pedido["id"],
            "thread_id": bot_id,
            "kind": "mcp",
            "server": datos.get("server"),
            "server_label": datos.get("label"),
            "tool": datos.get("tool"),
            "tool_description": datos.get("description") or "",
            "args": datos.get("args") or {},
            "read": _es_lectura(datos),
            "result": self._resultados.get(pedido["id"], ""),
            "account": "",
            "to": "",
            "cc": [],
            "subject": "",
            "body": "",
            "responder_a": None,
            "reply_subject": None,
            "status": _ESTADOS.get(pedido["status"], pedido["status"]),
            "detail": self._detalles.get(pedido["id"], ""),
            "expires_at": pedido.get("expires_at"),
            "payload_hash": pedido.get("payload_hash"),
            "created_at": pedido.get("created_at"),
        }


def _es_lectura(payload: dict[str, Any]) -> bool:
    """Si lo propuesto es una lectura. `first_read` es como se llamaba antes del 12/12/2026."""
    return bool(payload.get("read") or payload.get("first_read"))
