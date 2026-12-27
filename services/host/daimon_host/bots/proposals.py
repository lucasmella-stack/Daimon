"""Las propuestas de correo de un bot: se proponen, la persona aprueba, y sale una sola vez.

Una propuesta es una corrida `bot_mail` del kernel (que nunca arranca) con un pedido externo `mail.send`.
La huella cubre todo lo que va a salir: cuenta, destinatarios (sólo las direcciones), asunto, texto y el
hilo de respuesta. Aprobar es resolver, comprobar la cuenta, reclamar, enviar y cerrar, en ese orden, y
sólo se manda lo que devuelve el reclamo. Un aprobado que no sale por cualquier motivo se retira: nunca
queda a medias ni vuelve a salir.

Los errores del correo se importan al usarse: `mail/__init__` trae la bóveda, que pide `cryptography`,
y este módulo tiene que cargar sin ella.
"""

from __future__ import annotations

import contextlib
import logging
import unicodedata
from collections.abc import Callable, Sequence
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
from .mail_tools import CuentaNoDisponible
from .store import BotNotFound, BotStore, normalizar_cuenta

logger = logging.getLogger(__name__)

ACCION = "mail.send"
#: Lo que se ve en la charla por hilo: las últimas propuestas, no todo el historial.
MAX_POR_HILO = 20
#: Cuántas propuestas pueden esperar decisión a la vez en un hilo.
MAX_PENDIENTES = 10
#: Lo que puede pesar el cuerpo de un correo propuesto, en caracteres.
MAX_CUERPO = 50_000
KINDS = ("new", "reply", "draft")

#: Estado del kernel -> estado de la tarjeta. `approved` es un "sí" que todavía no se reclamó.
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
#: Estado de la tarjeta -> cómo se dice en castellano (los mensajes de error y la charla lo usan).
_TEXTO_ESTADO = {
    "pending": "pendiente",
    "executing": "enviándose",
    "done": "enviado",
    "failed": "fallido",
    "outcome_unknown": "sin confirmar si salió",
    "expired": "vencido",
    "discarded": "descartado",
}
_NO_SALIO = "⚠️ No se envió: "
_NO_SE_SABE = "⚠️ No sé si salió: mirá Enviados."
#: Lo mismo, en texto para la tarjeta (sin el prefijo de la charla).
_NO_SE_SABE_DETALLE = "No sé si salió: mirá Enviados."
_VENCIDA = "El correo se venció: ya no se puede aprobar. Pedile al bot que lo proponga de nuevo."
#: Lo más que se guarda del asunto de un correo ajeno (el original de una respuesta): lo que muestra la tarjeta.
MAX_ASUNTO_AJENO = 200
#: Cuántas veces se intenta cerrar un envío que ya salió. Después se registra y queda para revisar.
_INTENTOS_CIERRE = 3


def _errores_de_correo() -> tuple[type[Exception], type[Exception], tuple[type[Exception], ...]]:
    """(MailError, SendOutcomeUnknown, errores que dicen que nada salió). Import perezoso: ver el docstring."""
    from ..mail.google import MailUnavailable, NeedsReconnect
    from ..mail.mailbox import MailError, SendOutcomeUnknown

    return MailError, SendOutcomeUnknown, (NeedsReconnect, MailUnavailable, CuentaNoDisponible)


def _hora_de(texto: str | None) -> datetime | None:
    return datetime.fromisoformat(texto) if texto else None


#: Marcas de dirección de texto (bidi): cambian el orden en que la persona lee el correo. Ningún otro Cf se rechaza:
#: un emoji con ZWJ, una bandera o un guion blando son texto legítimo.
_MARCAS_BIDI = frozenset([*range(0x202A, 0x202F), *range(0x2066, 0x206A), 0x200E, 0x200F, 0x061C])


def _normalizar_saltos(texto: str) -> str:
    """Los fines de línea de Windows y los CR sueltos quedan como \\n: el correo se propone con un solo formato."""
    return texto.replace("\r\n", "\n").replace("\r", "\n")


#: Separadores de línea y párrafo (Unicode Zl/Zp): en el asunto parten la línea que la persona lee.
_SEPARADORES_DE_LINEA = frozenset("\u2028\u2029")


def _limpio(valor: str, campo: str, error: type[Exception], *, saltos: bool = False, direccion: bool = False) -> None:
    """Rechaza lo que cambia lo que la persona lee sin notarlo. Un salto o una tab sólo en el cuerpo.

    - Marcas bidi y caracteres de control (Cc): en cualquier campo.
    - `direccion`: cualquier carácter de formato (Cf: ZWSP, ZWJ, guion blando, BOM...). Una dirección con uno se ve
      igual que la buena y va a otro lado.
    - Separadores de línea (U+2028/2029): en el asunto, no en el cuerpo.
    """
    for caracter in valor:
        categoria = unicodedata.category(caracter)
        formato = direccion and categoria == "Cf"
        control = categoria == "Cc" and not (saltos and caracter in "\n\t")
        separador = not saltos and caracter in _SEPARADORES_DE_LINEA
        if formato or ord(caracter) in _MARCAS_BIDI or control or separador:
            raise error(f"El {campo} tiene caracteres invisibles o de control: no se puede proponer así.")


def _asunto_ajeno(texto: str) -> str:
    """Quita lo que cambia cómo se lee un asunto ajeno (formato, control, separadores de línea) y lo recorta.

    No se rechaza: el asunto no lo escribió la persona, y responder a un correo raro sigue siendo válido.
    """
    limpio = "".join(
        caracter
        for caracter in texto
        if unicodedata.category(caracter) not in ("Cf", "Cc") and caracter not in _SEPARADORES_DE_LINEA
    )
    return limpio[:MAX_ASUNTO_AJENO]


def _validar_texto(to: str, subject: str, body: str, cc: Sequence[str], *, error: type[Exception]) -> None:
    _limpio(to, "destinatario", error, direccion=True)
    for valor in cc:
        _limpio(valor, "copia", error, direccion=True)
    _limpio(subject, "asunto", error)
    _limpio(body, "cuerpo", error, saltos=True)
    if len(body) > MAX_CUERPO:
        raise error(f"El cuerpo pasa de {MAX_CUERPO} caracteres: acortalo.")


class MailProposals:
    """Propone, lista, aprueba y descarta los correos de los bots.

    Args:
        kernel: El Agent Kernel donde viven las aprobaciones.
        store: Los bots (de ahí sale la cuenta y la charla).
        mailbox_for: Dado el id de un bot y una de sus cuentas, el buzón (`MailBox`) de esa cuenta, o None
            si no es suya o no está conectada.
    """

    def __init__(
        self,
        kernel: AgentKernelStore,
        store: BotStore,
        mailbox_for: Callable[[str, str], Any],
    ) -> None:
        self._kernel = kernel
        self._store = store
        self._mailbox_for = mailbox_for
        # Lo que el proceso sabe y la base todavía no: un envío que salió pero no se pudo cerrar (se ve `done`),
        # y por qué quedó fallido o retirado. Se pierde al reiniciar; el kernel sigue siendo la verdad.
        self._enviados: set[str] = set()
        self._detalles: dict[str, str] = {}

    # --- proponer ------------------------------------------------------------

    def propose(
        self,
        bot_id: str,
        account: str,
        kind: str,
        to: str,
        subject: str,
        body: str,
        cc: Sequence[str] = (),
        reply_to_message_id: str | None = None,
        draft_id: str | None = None,
    ) -> dict[str, Any]:
        """Guarda la propuesta. No manda nada. Devuelve la propuesta como la ve la pantalla.

        Raises:
            MailError: Texto con caracteres invisibles, cuerpo demasiado largo, un destinatario que no es
                correo, un borrador con adjuntos o HTML, la cuenta caída, o demasiadas propuestas pendientes.
        """
        mail_error, _unknown, _nada = _errores_de_correo()
        if kind not in KINDS:
            raise ValueError(f"tipo de envío desconocido: {kind!r}")
        cc = list(cc)
        body = _normalizar_saltos(body)
        if kind != "draft":
            _validar_texto(to, subject, body, cc, error=mail_error)
        if sum(1 for pedido in self._pedidos(bot_id) if pedido["status"] == "pending") >= MAX_PENDIENTES:
            raise mail_error(
                f"ya hay {MAX_PENDIENTES} correos esperando que la persona decida: que decida alguno antes de proponer otro"
            )
        box = self._abrir(bot_id, normalizar_cuenta(account))
        gmail_thread = in_reply_to = references = reply_subject = None
        if kind == "draft":
            borrador = box.read_draft(draft_id)
            to, subject, body, cc = (
                borrador["to"],
                borrador["subject"],
                _normalizar_saltos(borrador["body"]),
                list(borrador["cc"]),
            )
            _validar_texto(to, subject, body, cc, error=mail_error)
            gmail_thread = borrador.get("thread_id")
        elif kind == "reply":
            contexto = box.reply_context(reply_to_message_id)
            gmail_thread = contexto["thread_id"]
            in_reply_to, references = contexto["in_reply_to"], contexto["references"]
            # El asunto del mensaje original: la tarjeta lo muestra ("Quiere contestar: …"), así que va guardado.
            reply_subject = _asunto_ajeno(contexto.get("subject") or "")
        # Lo que se guarda y se muestra son las direcciones que salen, sin nombres: nada de lo que va al correo queda oculto.
        to, cc = box.check_recipients(to, cc)
        payload = {
            "kind": kind,
            "account": normalizar_cuenta(account),
            "to": to,
            "cc": list(cc),
            "subject": subject,
            "body": body,
            "gmail_thread": gmail_thread,
            "in_reply_to": in_reply_to,
            "references": references,
            "draft_id": draft_id if kind == "draft" else None,
            "responder_a": reply_to_message_id if kind == "reply" else None,
        }
        if kind == "reply":
            # Sólo las respuestas lo llevan: la huella de los demás correos no cambia.
            payload["reply_subject"] = reply_subject
        sesion = self._sesion(bot_id)
        run = self._kernel.create_run(
            RunCreate(
                session_id=sesion,
                objective=f"Correo a {to}"[:500],
                surface=SUPERFICIE_OCULTA,
                tasks=[
                    TaskCreate(title="Enviar el correo aprobado", instructions="Lo manda la aprobación, no un agente.")
                ],
            )
        )
        pedido = self._kernel.request_step_approval(
            run["tasks"][0]["id"],
            ApprovalCreate(action_type=ACCION, rationale=subject[:300], payload=payload, external=True),
        )
        return self._vista(pedido, bot_id)

    def pending(self, bot_id: str) -> list[dict[str, Any]]:
        """Las últimas propuestas del bot (de todos los estados). Un pendiente vencido queda `expired`."""
        self._kernel.expire_unclaimed_external_approvals()
        return [self._vista(p, bot_id) for p in self._pedidos(bot_id)[-MAX_POR_HILO:]]

    # --- decidir -------------------------------------------------------------

    def approve(self, proposal_id: str, payload_hash: str) -> dict[str, Any]:
        """La persona aprueba lo que vio (con su huella). Sale una sola vez; devuelve el estado final.

        Raises:
            KeyError: No existe.
            ValueError: La huella no es la de la propuesta (nada cambia, sigue pendiente), o el correo venció.
        """
        bot_id = self.bot_de(proposal_id)
        try:
            self._kernel.resolve_approval(
                proposal_id, ApprovalResolve(decision="approved", resolved_by="person", payload_hash=payload_hash)
            )
        except ValueError:
            # Vencida (queda `expired`) o ya resuelta: se sigue sólo si no quedó pendiente.
            if self._kernel.approval_status(proposal_id) == "pending":
                raise
        estado = self._kernel.approval_status(proposal_id)
        if estado == "expired":
            raise ValueError(_VENCIDA)
        if estado != "approved":
            # Ya salió, ya se descartó o ya se está enviando: no se manda nada otra vez.
            return self._estado(proposal_id, bot_id)
        payload = self._kernel.approval_with_session(proposal_id).get("payload") or {}
        # La cuenta se comprueba antes de reclamar: un aprobado de otra cuenta, o sin buzón, no sale.
        box, motivo = self._buzon_para(bot_id, payload)
        if box is None:
            self._retirar(proposal_id, bot_id, motivo)
            return self._estado(proposal_id, bot_id)
        try:
            reclamado = self._kernel.claim_approval(proposal_id, payload_hash)
        except ValueError:
            estado = self._kernel.approval_status(proposal_id)
            if estado == "expired":
                raise ValueError(_VENCIDA) from None
            if estado == "approved":
                # Quedó aprobado y no se puede reclamar (contenido alterado): no puede quedar colgado.
                self._retirar(proposal_id, bot_id, "el contenido guardado no coincide con lo que aprobaste")
            return self._estado(proposal_id, bot_id)
        resultado, nota, detalle = self._enviar(box, reclamado["payload"])
        if not self._cerrar(proposal_id, resultado) and resultado == "done":
            self._enviados.add(proposal_id)
        if detalle:
            self._detalles[proposal_id] = detalle
        self._nota(bot_id, nota)
        return self._estado(proposal_id, bot_id)

    def discard(self, proposal_id: str) -> dict[str, Any]:
        """Descarta una propuesta que todavía no se aprobó.

        Raises:
            ValueError: Ya se aprobó (o ya está en otro estado): no se puede descartar.
        """
        bot_id = self.bot_de(proposal_id)
        self._kernel.resolve_approval(proposal_id, ApprovalResolve(decision="rejected", resolved_by="person"))
        estado = self._kernel.approval_status(proposal_id)
        if estado not in ("rejected", "withdrawn"):
            raise ValueError(
                f"este correo ya no se puede descartar: está {_TEXTO_ESTADO.get(_ESTADOS.get(estado, estado), 'en otro estado')}"
            )
        return self._estado(proposal_id, bot_id)

    def withdraw_for_account(self, account: str, thread_id: str | None = None) -> int:
        """Retira lo pendiente de una cuenta (la quitaron o la cambiaron). Devuelve cuántos retiró."""
        cuenta = normalizar_cuenta(account)
        retirados = 0
        for pedido in self._kernel.approvals_of_surface(SUPERFICIE_OCULTA):
            if pedido.get("action_type") != ACCION:
                continue
            if pedido["status"] != "pending" or (pedido.get("payload") or {}).get("account") != cuenta:
                continue
            if thread_id is not None and self._bot_de_sesion(pedido["session_id"]) != thread_id:
                continue
            self._kernel.resolve_approval(pedido["id"], ApprovalResolve(decision="rejected", resolved_by="system"))
            retirados += 1
        return retirados

    def withdraw_for_thread(self, thread_id: str) -> int:
        """Retira todo lo pendiente de un bot (lo archivaron). Devuelve cuántos retiró."""
        retirados = 0
        for pedido in self._pedidos(thread_id):
            if pedido["status"] != "pending":
                continue
            self._kernel.resolve_approval(pedido["id"], ApprovalResolve(decision="rejected", resolved_by="system"))
            retirados += 1
        return retirados

    def bot_de(self, proposal_id: str) -> str:
        """El bot al que pertenece una propuesta. KeyError si no existe o no es de un correo de bot."""
        bot_id = self._bot_de_sesion(self._pedido(proposal_id)["session_id"])
        if bot_id is None:
            raise KeyError("approval not found")
        return bot_id

    # --- internos ------------------------------------------------------------

    def _enviar(self, box: Any, payload: dict[str, Any]) -> tuple[str, str, str]:
        """Manda lo reclamado. Devuelve (resultado del kernel, nota de la charla, detalle para la tarjeta).

        Nunca reintenta. El detalle es texto del host: nunca el cuerpo crudo de una respuesta de Google.
        """
        mail_error, unknown, nada_salio = _errores_de_correo()
        try:
            if payload["kind"] == "draft":
                box.send_draft(
                    payload["draft_id"],
                    {"to": payload["to"], "cc": payload["cc"], "subject": payload["subject"], "body": payload["body"]},
                )
            else:
                box.send_message(
                    payload["to"],
                    payload["subject"],
                    payload["body"],
                    cc=payload["cc"],
                    thread_id=payload["gmail_thread"],
                    in_reply_to=payload["in_reply_to"],
                    references=payload["references"],
                )
        except unknown:
            return "outcome_unknown", _NO_SE_SABE, _NO_SE_SABE_DETALLE
        except (mail_error, *nada_salio) as exc:
            return "failed", f"{_NO_SALIO}{exc}", str(exc)
        except Exception:  # noqa: BLE001 - algo inesperado puede haber salido: no se reintenta y se avisa
            logger.warning("envío de correo de bot con error inesperado")
            return "outcome_unknown", _NO_SE_SABE, _NO_SE_SABE_DETALLE
        return "done", f"📨 Enviado a {payload['to']}", ""

    def _cerrar(self, proposal_id: str, resultado: str) -> bool:
        """Cierra el envío. Si la base falla, se reintenta. False si no se pudo cerrar nunca."""
        for intento in range(1, _INTENTOS_CIERRE + 1):
            try:
                self._kernel.finish_approval(proposal_id, resultado)
                return True
            except ValueError:
                return True  # ya no estaba ejecutándose: no hay nada que cerrar
            except Exception as exc:  # noqa: BLE001 - se registra el tipo, nunca el contenido del correo
                logger.error(
                    "no se pudo cerrar un envío de correo (%s), intento %d de %d",
                    type(exc).__name__,
                    intento,
                    _INTENTOS_CIERRE,
                )
        logger.error("un envío de correo quedó sin cerrar en el kernel: revisar la propuesta %s", proposal_id)
        return False

    def _retirar(self, proposal_id: str, bot_id: str, motivo: str) -> None:
        """Un aprobado que no sale se retira (queda como descartado) y la charla lo dice."""
        with contextlib.suppress(ValueError):
            self._kernel.withdraw_approved(proposal_id)
        self._detalles[proposal_id] = motivo
        self._nota(bot_id, f"{_NO_SALIO}{motivo}")

    def _buzon_para(self, bot_id: str, payload: dict[str, Any]) -> tuple[Any, str]:
        """El buzón del bot si su cuenta es la aprobada; si no, (None, motivo)."""
        mail_error, _unknown, nada_salio = _errores_de_correo()
        try:
            cuentas = (self._store.get_bot(bot_id) or {}).get("mail_accounts") or []
            if payload.get("account") not in cuentas:
                return None, "la cuenta de correo cambió desde que lo propusiste"
            box = self._abrir(bot_id, payload["account"])
        except (mail_error, *nada_salio) as exc:
            return None, str(exc)
        return box, ""

    def _abrir(self, bot_id: str, cuenta: str) -> Any:
        """El buzón de una de las cuentas del bot. Archivado, sin cuenta o con la cuenta caída: MailError, y no se manda nada."""
        mail_error, _unknown, _nada = _errores_de_correo()
        bot = self._store.get_bot(bot_id)
        if bot is not None and bot["archived"]:
            raise mail_error("el bot está archivado: no manda correo")
        try:
            box = self._mailbox_for(bot_id, cuenta)
        except CuentaNoDisponible as exc:
            if exc.motivo == "reconectar":
                raise mail_error("la cuenta de correo necesita volver a conectarse en Correo") from None
            raise mail_error("la cuenta de correo no está disponible ahora") from None
        if box is None:
            raise mail_error("el bot no tiene una cuenta de correo conectada")
        return box

    def _pedidos(self, bot_id: str) -> list[dict[str, Any]]:
        """Los pedidos del bot, del más viejo al más nuevo. Los pendientes que pasaron su plazo quedan vencidos."""
        sesion = self._sesion(bot_id)
        pedidos = self._kernel.approvals_of_surface(SUPERFICIE_OCULTA, session_id=sesion)
        if self._vencer(pedidos):
            pedidos = self._kernel.approvals_of_surface(SUPERFICIE_OCULTA, session_id=sesion)
        return pedidos

    def _sesion(self, bot_id: str) -> str:
        """Una sesión del kernel por bot: la idempotencia la deja siempre la misma."""
        bot = self._store.get_bot(bot_id)
        if bot is None:
            raise BotNotFound(bot_id)
        sesion = self._kernel.create_session(
            SessionCreate(
                title=f"Correo de {bot['name']}",
                surface=SUPERFICIE_OCULTA,
                metadata={"bot_id": bot_id},
                idempotency_key=f"bot-mail:{bot_id}",
            )
        )
        return str(sesion["id"])

    def _bot_de_sesion(self, session_id: str) -> str | None:
        sesion = self._kernel.get_session(session_id)
        return (sesion or {}).get("metadata", {}).get("bot_id")

    def _pedido(self, proposal_id: str) -> dict[str, Any]:
        """El pedido de una propuesta. KeyError si no existe o no es de un correo de bot."""
        pedido = self._kernel.approval_with_session(proposal_id)
        # La superficie oculta la comparten las acciones MCP de los bots: sólo cuenta un envío de correo.
        if pedido.get("surface") != SUPERFICIE_OCULTA or pedido.get("action_type") != ACCION:
            raise KeyError("approval not found")
        return pedido

    def _vencer(self, pedidos: list[dict[str, Any]]) -> bool:
        """Marca como vencidos los pendientes que pasaron su plazo. True si marcó alguno."""
        ahora = datetime.now(UTC)
        marcados = False
        for pedido in pedidos:
            vence = _hora_de(pedido.get("expires_at"))
            if pedido["status"] != "pending" or vence is None or vence > ahora:
                continue
            # Un "sí" del sistema sobre un pedido vencido: el kernel lo deja `expired` y avisa con ValueError.
            with contextlib.suppress(ValueError):
                self._kernel.resolve_approval(
                    pedido["id"],
                    ApprovalResolve(decision="approved", resolved_by="system", payload_hash=pedido["payload_hash"]),
                )
            marcados = True
        return marcados

    def _estado(self, proposal_id: str, bot_id: str) -> dict[str, Any]:
        return self._vista(self._kernel.approval_with_session(proposal_id), bot_id)

    def _nota(self, bot_id: str, texto: str) -> None:
        """La nota de la charla. Si el bot ya no está, la acción igual quedó hecha: no se rompe nada."""
        try:
            self._store.add_message(bot_id, role="event", content=texto)
        except BotNotFound:
            logger.warning("no se pudo guardar la nota de un correo: el bot ya no existe")

    def _vista(self, pedido: dict[str, Any], bot_id: str) -> dict[str, Any]:
        """La propuesta como la ve la pantalla: lo que guardó el kernel, con el estado de la tarjeta."""
        datos = pedido.get("payload") or {}
        estado = _ESTADOS.get(pedido["status"], pedido["status"])
        if pedido["status"] == "executing" and pedido["id"] in self._enviados:
            estado = "done"  # salió; la base no lo pudo cerrar, y la verdad de salida es esta
        return {
            "id": pedido["id"],
            "thread_id": bot_id,
            "kind": datos.get("kind"),
            "account": datos.get("account"),
            "to": datos.get("to"),
            "cc": datos.get("cc") or [],
            "subject": datos.get("subject"),
            "body": datos.get("body"),
            "responder_a": datos.get("responder_a"),
            "reply_subject": datos.get("reply_subject"),
            "status": estado,
            "detail": self._detalles.get(pedido["id"], ""),
            "expires_at": pedido.get("expires_at"),
            "payload_hash": pedido.get("payload_hash"),
            "created_at": pedido.get("created_at"),
        }
