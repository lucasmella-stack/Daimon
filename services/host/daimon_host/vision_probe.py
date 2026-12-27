"""¿Este modelo ve? Una imagen de prueba y una pregunta que sólo se contesta mirándola.

Se corre antes de aceptar un modelo de nube para la Vista. Que el proveedor
acepte el pedido no alcanza: `deepseek-v4-pro` recibía la imagen sin error y
contestaba sin haberla visto (6/10/2026). La prueba es un cuadrado de un color
que nadie adivina por descarte.
"""

from __future__ import annotations

import base64
import logging
import struct
import zlib

from .backends import Backend, ChatMessage

logger = logging.getLogger(__name__)

# Magenta puro: un modelo que no ve dice "blanco", "azul" o "no puedo ver"; ninguno arriesga esto.
_COLOR = (255, 0, 255)
_SIZE = 64
_NAMES = ("magenta", "fucsia", "fuchsia", "rosa", "pink", "violeta", "púrpura", "purpura", "purple", "morado", "lila")
_QUESTION = "¿De qué color es esta imagen? Respondé con una sola palabra."


class VisionProbeError(RuntimeError):
    """El modelo no vio la imagen de prueba. El mensaje es seguro de mostrar."""


def _png(color: tuple[int, int, int], size: int) -> bytes:
    """Un PNG liso, armado a mano: el host no trae una librería de imágenes."""

    def chunk(kind: bytes, data: bytes) -> bytes:
        body = kind + data
        return struct.pack(">I", len(data)) + body + struct.pack(">I", zlib.crc32(body))

    row = b"\x00" + bytes(color) * size
    header = struct.pack(">IIBBBBB", size, size, 8, 2, 0, 0, 0)
    return (
        b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", header) + chunk(b"IDAT", zlib.compress(row * size)) + chunk(b"IEND", b"")
    )


PROBE_IMAGE_B64 = base64.b64encode(_png(_COLOR, _SIZE)).decode("ascii")


def saw_the_color(answer: str | None) -> bool:
    text = (answer or "").lower()
    return any(name in text for name in _NAMES)


def probe(backend: Backend, *, provider: str, model: str) -> None:
    """Le muestra la imagen de prueba al modelo.

    Raises:
        VisionProbeError: El proveedor rechazó la imagen, o el modelo contestó sin verla.
    """
    messages = [
        ChatMessage(
            role="user",
            content=[
                {"type": "text", "text": _QUESTION},
                {"type": "image_url", "image_url": {"url": f"data:image/png;base64,{PROBE_IMAGE_B64}"}},
            ],
        )
    ]
    try:
        result = backend.generate(messages, max_tokens=24, temperature=0.0)
    except Exception:  # noqa: BLE001 - el motivo puede traer la credencial: no viaja a la persona
        # Pero queda en el log del host: un 401 o un corte de red se leen igual que
        # "no ve imágenes" desde afuera, y sin esto no había cómo distinguirlos.
        logger.warning("la prueba de vista de %s (%s) falló", provider, model, exc_info=True)
        raise VisionProbeError(f"{provider} no aceptó la imagen de prueba con {model}.") from None
    if not saw_the_color(result.content):
        raise VisionProbeError(f"{model} no ve imágenes: no reconoció la imagen de prueba.")
