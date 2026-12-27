"""Contratos de Hablationx: fotogramas, acciones, herramientas del modelo y eventos.

Todo lo que cruza una frontera (captura → sesión → modelo → manos → overlay → SSE) usa estos
tipos o dicts JSON equivalentes, para que los tests puedan reemplazar cualquier pieza por un
doble sin tocar la lógica del bucle.
"""

from __future__ import annotations

import hashlib
import json
from dataclasses import dataclass, field
from typing import Any

DEFAULT_MAX_WIDTH = 1280
DEFAULT_JPEG_QUALITY = 82
DEFAULT_MAX_FPS = 12.0
DEFAULT_FASTEST_FPS = 20.0
DEFAULT_ANNOTATION_TTL_S = 6.0


def jpeg_size(data: bytes) -> tuple[int, int] | None:
    """Ancho y alto de un JPEG sin decodificarlo (SOF0/SOF1/SOF2). None si no se puede leer."""
    if len(data) < 4 or data[0] != 0xFF or data[1] != 0xD8:
        return None
    i = 2
    n = len(data)
    while i + 4 <= n:
        if data[i] != 0xFF:
            i += 1
            continue
        marker = data[i + 1]
        if marker in (0xD8, 0xD9, 0x01) or 0xD0 <= marker <= 0xD7:
            i += 2
            continue
        length = int.from_bytes(data[i + 2 : i + 4], "big")
        if marker in (0xC0, 0xC1, 0xC2, 0xC3, 0xC5, 0xC6, 0xC7, 0xC9, 0xCA, 0xCB, 0xCD, 0xCE, 0xCF):
            if i + 9 > n:
                return None
            height = int.from_bytes(data[i + 5 : i + 7], "big")
            width = int.from_bytes(data[i + 7 : i + 9], "big")
            return (width, height) if width and height else None
        i += 2 + length
    return None


@dataclass(frozen=True)
class Shot:
    """Una pantalla capturada: dónde está en el escritorio y su JPEG (imagen reducida)."""

    index: int
    x: int
    y: int
    w: int
    h: int
    image_w: int
    image_h: int
    jpeg_b64: str
    ts: float = 0.0

    def as_dict(self) -> dict[str, Any]:
        return {
            "index": self.index,
            "x": self.x,
            "y": self.y,
            "w": self.w,
            "h": self.h,
            "image_w": self.image_w,
            "image_h": self.image_h,
            "ts": self.ts,
        }


@dataclass(frozen=True)
class Frame:
    """El último fotograma conocido del escritorio, con todas las pantallas compartidas."""

    shots: tuple[Shot, ...]
    ts: float
    digest: str
    capture_ms: float = 0.0

    @property
    def primary(self) -> Shot | None:
        return self.shots[0] if self.shots else None

    def data_url(self, shot: Shot | None = None) -> str:
        target = shot or self.primary
        if target is None or not target.jpeg_b64:
            return ""
        return f"data:image/jpeg;base64,{target.jpeg_b64}"


def frame_from_shots(shots: list[Shot], *, ts: float, capture_ms: float = 0.0) -> Frame:
    """Arma un Frame con digest estable de lo que se ve (para no reprocesar cuadros iguales)."""
    digest = hashlib.blake2b(digest_size=16)
    for shot in shots:
        digest.update(f"{shot.index}:{shot.x}:{shot.y}:{shot.w}:{shot.h}:".encode())
        digest.update(shot.jpeg_b64[:4096].encode("ascii", errors="ignore"))
        digest.update(str(len(shot.jpeg_b64)).encode())
    return Frame(shots=tuple(shots), ts=ts, digest=digest.hexdigest(), capture_ms=capture_ms)


def map_point(frame: Frame | None, screen: int, x: float, y: float) -> tuple[int, int]:
    """De píxeles de la imagen del modelo a píxeles de escritorio (coordenadas de las manos)."""
    if frame is None or not frame.shots:
        return int(round(x)), int(round(y))
    shot = frame.shots[screen] if 0 <= screen < len(frame.shots) else frame.shots[0]
    sx = shot.w / shot.image_w if shot.image_w else 1.0
    sy = shot.h / shot.image_h if shot.image_h else 1.0
    return int(round(shot.x + x * sx)), int(round(shot.y + y * sy))


def region_to_screen(frame: Frame | None, screen: int) -> dict[str, float]:
    """Rectángulo a pintar en coordenadas de escritorio desde coordenadas de imagen."""
    if frame is None or not frame.shots:
        return {"x": 0.0, "y": 0.0, "w": 0.0, "h": 0.0}
    shot = frame.shots[screen] if 0 <= screen < len(frame.shots) else frame.shots[0]
    sx = shot.w / shot.image_w if shot.image_w else 1.0
    sy = shot.h / shot.image_h if shot.image_h else 1.0
    return {"x": shot.x, "y": shot.y, "w": shot.w, "h": shot.h, "sx": sx, "sy": sy}


#: Herramientas que el modelo puede llamar. Una llamada = un gesto; los argumentos van en JSON.
TOOLS: list[dict[str, Any]] = [
    {
        "type": "function",
        "function": {
            "name": "look",
            "description": "Pedir la captura de la pantalla cuando la lista de controles en números no alcanza "
            "(leer un texto, ver una imagen o algo que no está en la lista).",
            "parameters": {"type": "object", "properties": {}},
        },
    },
    {
        "type": "function",
        "function": {
            "name": "click",
            "description": "Mover el cursor y hacer clic en un punto de la pantalla.",
            "parameters": {
                "type": "object",
                "properties": {
                    "x": {"type": "integer", "description": "x en píxeles de la imagen"},
                    "y": {"type": "integer", "description": "y en píxeles de la imagen"},
                    "count": {"type": "integer", "enum": [1, 2], "default": 1},
                    "button": {"type": "string", "enum": ["left", "right", "middle"], "default": "left"},
                    "screen": {"type": "integer", "default": 0},
                },
                "required": ["x", "y"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "move",
            "description": "Mover el cursor a un punto SIN hacer clic: para señalar algo o pasar por encima "
            "(abrir un menú o un cartelito que aparece al pasar el mouse).",
            "parameters": {
                "type": "object",
                "properties": {
                    "x": {"type": "integer", "description": "x en píxeles de la imagen"},
                    "y": {"type": "integer", "description": "y en píxeles de la imagen"},
                    "screen": {"type": "integer", "default": 0},
                },
                "required": ["x", "y"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "open",
            "description": "Abrir una aplicación instalada por su nombre («Chrome», «Archivos», «Terminal») o un "
            "sitio en el navegador («YouTube», «Gmail», «lanacion.com.ar»), sin buscarlo en la pantalla: es "
            "instantáneo. Si el nombre le sirve a varias apps, contesta cuáles.",
            "parameters": {
                "type": "object",
                "properties": {
                    "app": {"type": "string", "description": "el nombre de la aplicación o del sitio"},
                    "search": {
                        "type": "string",
                        "description": "qué buscar en ese sitio (YouTube, Google, Wikipedia, GitHub, Mercado "
                        "Libre, Amazon, Spotify): abre directo la página de resultados",
                    },
                    "profile": {
                        "type": "string",
                        "description": "el perfil o sesión del navegador si la persona nombra uno («Trabajo»)",
                    },
                },
                "required": ["app"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "drag",
            "description": "Arrastrar desde un punto hasta otro.",
            "parameters": {
                "type": "object",
                "properties": {
                    "from_x": {"type": "integer"},
                    "from_y": {"type": "integer"},
                    "to_x": {"type": "integer"},
                    "to_y": {"type": "integer"},
                    "screen": {"type": "integer", "default": 0},
                },
                "required": ["from_x", "from_y", "to_x", "to_y"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "type",
            "description": "Escribir texto en el campo que tiene el foco.",
            "parameters": {
                "type": "object",
                "properties": {"text": {"type": "string"}},
                "required": ["text"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "key",
            "description": "Presionar una tecla o atajo, por ejemplo 'Enter' o 'ctrl+c'.",
            "parameters": {
                "type": "object",
                "properties": {
                    "keys": {"type": "string", "description": "tecla o combinación separada por +"},
                    "repeat": {"type": "integer", "default": 1},
                },
                "required": ["keys"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "scroll",
            "description": "Desplazar la rueda del mouse en un punto (dy distinto de 0). Para sólo mover el mouse, move.",
            "parameters": {
                "type": "object",
                "properties": {
                    "x": {"type": "integer"},
                    "y": {"type": "integer"},
                    "dy": {"type": "integer", "description": "positivo = hacia abajo"},
                    "screen": {"type": "integer", "default": 0},
                },
                "required": ["x", "y", "dy"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "annotate",
            "description": "Dibujar una marca sobre la pantalla para señalar algo a la persona.",
            "parameters": {
                "type": "object",
                "properties": {
                    "kind": {"type": "string", "enum": ["circle", "rectangle", "arrow", "text"]},
                    "x": {"type": "integer"},
                    "y": {"type": "integer"},
                    "w": {"type": "integer"},
                    "h": {"type": "integer"},
                    "to_x": {"type": "integer"},
                    "to_y": {"type": "integer"},
                    "text": {"type": "string"},
                    "screen": {"type": "integer", "default": 0},
                    "ttl": {"type": "number", "default": DEFAULT_ANNOTATION_TTL_S},
                },
                "required": ["kind", "x", "y"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "say",
            "description": "Decir algo corto a la persona, en texto sobre la pantalla y en voz.",
            "parameters": {
                "type": "object",
                "properties": {"text": {"type": "string"}},
                "required": ["text"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "done",
            "description": "Terminar el pedido actual y resumir qué se hizo.",
            "parameters": {
                "type": "object",
                "properties": {"summary": {"type": "string"}},
                "required": ["summary"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "ask",
            "description": "Preguntarle algo a la persona y esperar su respuesta.",
            "parameters": {
                "type": "object",
                "properties": {"question": {"type": "string"}},
                "required": ["question"],
            },
        },
    },
]

TOOL_NAMES = {tool["function"]["name"] for tool in TOOLS}
#: Herramientas que cambian algo afuera (las que pasan por la política de permisos).
ACTING_TOOLS = frozenset({"click", "move", "open", "drag", "type", "key", "scroll"})
#: Herramientas que sólo hablan o marcan: no cambian el estado de las apps.
PASSIVE_TOOLS = TOOL_NAMES - ACTING_TOOLS

SYSTEM_PROMPT = (
    "Sos Hablationx, la interfaz en vivo de Daimon: mirás la pantalla y operás la computadora "
    "con tus herramientas, al ritmo de la persona. Hablás en español rioplatense, breve.\n"
    "Reglas:\n"
    "- Actuás enseguida: cada herramienta es un gesto real. No describas el plan si podés hacerlo.\n"
    "- Las coordenadas x,y de las herramientas van en píxeles DE LA IMAGEN recibida (arriba a la "
    "izquierda es 0,0). El sistema las traduce al escritorio.\n"
    "- click hace clic. Si sólo te piden mover el mouse o señalar algo, usá move.\n"
    "- Para abrir una aplicación usá open(app) con su nombre: no la busques en la pantalla ni en el menú.\n"
    "- Para buscar en un sitio conocido usá open(app, search) y, si la persona nombra una sesión o perfil del "
    "navegador, open(app, search, profile): es una sola acción; no elijas el perfil con clics.\n"
    "- Podés llamar varias herramientas en un mismo turno; se ejecutan en orden.\n"
    "- Si la persona te interrumpe o cambia de idea, seguí la instrucción nueva.\n"
    "- Antes de enviar, pagar, borrar o publicar, si hace falta confirmación el sistema se la pide "
    "a la persona; vos seguí.\n"
    "- Cuando termines decí qué hiciste con done(summary). Si necesitás un dato, usá ask.\n"
    "- No inventes lo que hay en pantalla: mirá la imagen más reciente. Si en vez de imagen te llega "
    "la pantalla en números, usá el punto de cada control; si no alcanza, pedí la imagen con look."
)


# --- Streaming del modelo -------------------------------------------------------------


@dataclass
class TextDelta:
    text: str


@dataclass
class ToolCallDone:
    call_id: str
    name: str
    arguments: str


@dataclass
class Usage:
    input_tokens: int = 0
    output_tokens: int = 0


@dataclass
class StreamDone:
    reason: str = "stop"
    usage: Usage | None = None


@dataclass
class ModelMessage:
    """Mensaje en el historial de la conversación (formato OpenAI)."""

    role: str
    content: Any = None
    tool_calls: list[dict[str, Any]] = field(default_factory=list)
    tool_call_id: str | None = None
    #: Lo que queda de una observación cuando ya no es la última: sin la pantalla en números, que cambió.
    brief: str | None = None

    def as_payload(self) -> dict[str, Any]:
        data: dict[str, Any] = {"role": self.role}
        if self.content is not None:
            data["content"] = self.content
        if self.tool_calls:
            data["tool_calls"] = self.tool_calls
        if self.tool_call_id:
            data["tool_call_id"] = self.tool_call_id
        return data


def parse_tool_arguments(raw: str) -> dict[str, Any]:
    try:
        value = json.loads(raw) if raw.strip() else {}
    except ValueError:
        return {}
    return value if isinstance(value, dict) else {}


def describe_action(name: str, args: dict[str, Any]) -> str:
    """Frase corta para la persona (eventos y tarjeta de confirmación)."""
    if name == "click":
        return f"Hacer clic en ({args.get('x')}, {args.get('y')})"
    if name == "move":
        return f"Llevar el mouse a ({args.get('x')}, {args.get('y')})"
    if name == "open":
        return f"Abrir {args.get('app')}"
    if name == "drag":
        return f"Arrastrar de ({args.get('from_x')}, {args.get('from_y')}) a ({args.get('to_x')}, {args.get('to_y')})"
    if name == "type":
        text = str(args.get("text", ""))
        return f"Escribir «{text[:40]}{'…' if len(text) > 40 else ''}»"
    if name == "key":
        return f"Presionar {args.get('keys')}"
    if name == "scroll":
        return f"Desplazar {args.get('dy')} en ({args.get('x')}, {args.get('y')})"
    if name == "annotate":
        return f"Marcar {args.get('kind')} en ({args.get('x')}, {args.get('y')})"
    if name == "say":
        return f"Decir: {str(args.get('text', ''))[:80]}"
    if name == "done":
        return f"Terminar: {str(args.get('summary', ''))[:80]}"
    if name == "ask":
        return f"Preguntar: {str(args.get('question', ''))[:80]}"
    return f"{name} {json.dumps(args, ensure_ascii=False)[:80]}"
