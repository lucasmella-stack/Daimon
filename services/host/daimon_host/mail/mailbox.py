"""El contrato del buzón que usan las herramientas de los bots: lo que hace falta de un correo, sin Gmail adentro.

Los métodos devuelven dicts o listas de dicts simples: lo que sale de acá va al modelo o a la pantalla.
Ningún método manda ni borra correo. Un error de la API llega como `MailError`, con un texto en
castellano que se le puede dar al modelo; `NeedsReconnect` y `MailUnavailable` (de `google.py`) pasan sin tocar.
"""

from __future__ import annotations

from collections.abc import Sequence
from typing import Any, Protocol


class MailError(Exception):
    """Un pedido al correo que no salió bien. Su texto va al modelo: no lleva tokens ni el cuerpo de Google."""

    def __init__(self, mensaje: str, *, estado: int | None = None) -> None:
        super().__init__(mensaje)
        self.estado = estado


class SendOutcomeUnknown(MailError):
    """El envío se pidió y no se sabe si salió: se cortó la red después de mandar, o Gmail respondió 5xx.

    Nunca se reintenta solo: la persona mira Enviados antes de decidir otra cosa.
    """


class MailBox(Protocol):
    """Lo que las herramientas de correo necesitan de una cuenta. `GmailMailBox` lo cumple."""

    def search(self, query: str, limit: int, page_token: str | None = None) -> dict[str, Any]:
        """Los correos que coinciden, de a una página: `{"results": [resúmenes], "next_page": str | None}`.

        Un resumen tiene id, thread_id, from, subject, date, snippet y unread. `next_page` es el token
        para pedir la página siguiente, o None si no hay más (o si la búsqueda se cortó a mitad).
        """
        ...

    def read_message(self, message_id: str) -> dict[str, Any]:
        """El correo entero: lo del resumen más to, cc, body, labels y attachments."""
        ...

    def read_thread(self, thread_id: str) -> list[dict[str, Any]]:
        """Cada correo del hilo, con el mismo formato que `read_message`."""
        ...

    def read_attachment(self, message_id: str, attachment_id: str) -> bytes:
        """Los bytes de un adjunto."""
        ...

    def labels(self) -> list[dict[str, Any]]:
        """Las etiquetas de la cuenta: id, name, type."""
        ...

    def create_label(self, name: str) -> dict[str, Any]:
        """Crea una etiqueta y la devuelve."""
        ...

    def organize(self, ids: Sequence[str], add: Sequence[str], remove: Sequence[str]) -> int:
        """Agrega y quita etiquetas a los correos. Devuelve cuántos tocó. Nunca borra definitivo."""
        ...

    def drafts(self, limit: int) -> list[dict[str, Any]]:
        """Los borradores: id, message_id, thread_id, to, subject, snippet."""
        ...

    def create_draft(
        self,
        to: str,
        subject: str,
        body: str,
        cc: Sequence[str] = (),
        thread_id: str | None = None,
        reply_to_message_id: str | None = None,
    ) -> dict[str, Any]:
        """Crea un borrador. Con `reply_to_message_id` queda como respuesta en su hilo. No envía."""
        ...

    def update_draft(
        self,
        draft_id: str,
        to: str | None = None,
        subject: str | None = None,
        body: str | None = None,
        cc: Sequence[str] | None = None,
        thread_id: str | None = None,
        reply_to_message_id: str | None = None,
    ) -> dict[str, Any]:
        """Cambia un borrador. No envía. Lo que no se pasa (None, o vacío en `to`, `subject` y `body`)
        queda como estaba: el hilo y las cabeceras de respuesta se conservan, salvo que `reply_to_message_id`
        diga otro correo. `cc=None` conserva la copia; una lista, aunque vacía, la reemplaza.
        Un borrador con adjuntos o HTML no se edita: sale `MailError` y no se escribe nada."""
        ...

    def filters(self) -> list[dict[str, Any]]:
        """Los filtros de la cuenta: id, criteria, action."""
        ...

    def create_filter(self, criteria: dict[str, Any], add: Sequence[str], remove: Sequence[str]) -> dict[str, Any]:
        """Crea un filtro que agrega o quita etiquetas. Nunca reenvía."""
        ...

    def delete_filter(self, filter_id: str) -> None:
        """Borra un filtro."""
        ...

    def check_recipients(self, to: str, cc: Sequence[str] = ()) -> tuple[str, list[str]]:
        """Valida los destinatarios con las mismas reglas que el envío y devuelve sólo las direcciones
        (sin nombres) que van a salir. `MailError` si alguno no sirve."""
        ...

    def read_draft(self, draft_id: str) -> dict[str, Any]:
        """Un borrador para proponer su envío: `to`, `cc`, `subject`, `body`, `thread_id`.

        `MailError` si tiene adjuntos, HTML o copia oculta: el envío no los puede mostrar completos.
        """
        ...

    def reply_context(self, message_id: str) -> dict[str, Any]:
        """Lo que hace falta para responder a un correo: `thread_id`, `in_reply_to`, `references`, `subject`."""
        ...

    def send_message(
        self,
        to: str,
        subject: str,
        body: str,
        cc: Sequence[str] = (),
        thread_id: str | None = None,
        in_reply_to: str | None = None,
        references: str | None = None,
    ) -> str:
        """Manda un correo nuevo o una respuesta. Devuelve el id del mensaje enviado. Un solo intento."""
        ...

    def send_draft(self, draft_id: str, expected: dict[str, Any]) -> str:
        """Manda lo aprobado (`expected`: to, cc, subject, body) por el camino de `send_message`, con el hilo del borrador.

        Si el borrador no coincide con `expected`, no manda: `MailError`. Después borra el borrador sólo si sigue igual.
        """
        ...
