"""El Observador: una idea concreta sobre lo que la persona está haciendo.

El shell manda lo que ve (la sección y el texto que hay en pantalla); acá se
consulta misMEM por eso mismo —decisiones, trampas ya pagadas, pendientes— y se
le pide al modelo UNA sugerencia breve. Si el modelo no tiene nada útil que
decir contesta `NADA`, y el Observador se calla: una idea de relleno es peor
que ninguna.

Está apagado hasta que la persona lo prende en Modelos. Apagado sólo responde
cuando se lo piden a mano.
"""

from __future__ import annotations

import json
import re
from dataclasses import dataclass
from typing import Any

from .backends import ChatMessage
from .senses import LOCAL_VISION, SenseRoute, senses_config

# Cuánto de la pantalla viaja al modelo: suficiente para saber en qué se está,
# sin convertir cada idea en un prompt de varios miles de tokens.
MAX_SCREEN_CHARS = 2400
MAX_MEMORIES = 4
MAX_IDEA_TOKENS = 320
NOTHING = "NADA"
# Menos que esto en pantalla es una vista vacía: no hay nada que mirar.
MIN_SCREEN_CHARS = 80
# Una palabra compartida de este largo o más es señal de que hablan de lo mismo.
_KEYWORD_LEN = 6

_SYSTEM = (
    "Sos el observador de {name}: mirás lo que la persona está haciendo y, sólo si tenés "
    "algo útil, le ofrecés UNA idea concreta. Reglas: hablale de vos, en español rioplatense, "
    "en una o dos oraciones, sin saludo ni preámbulo. Tiene que ser accionable y específica "
    "de lo que hay en pantalla (un problema que se ve venir, un paso que falta, algo que ya "
    "pasó antes según la memoria, si habla de lo mismo). No repitas lo que la pantalla ya dice, "
    "no ofrezcas ayuda en general ni des consejos "
    f"genéricos. Si no hay nada que valga la pena, respondé exactamente {NOTHING}."
)


@dataclass(frozen=True)
class ObserverConfig:
    """Si observa por su cuenta y con qué modelo piensa."""

    enabled: bool = False
    route: SenseRoute = SenseRoute()

    def as_dict(self) -> dict[str, Any]:
        return {"enabled": self.enabled, "target": self.route.target, "model": self.route.model}


def load_config() -> ObserverConfig:
    """La configuración guardada. Un archivo ausente o ilegible es apagado y local."""
    try:
        raw = json.loads(senses_config().read_text(encoding="utf-8")).get("observer")
    except (OSError, ValueError, AttributeError):
        return ObserverConfig()
    if not isinstance(raw, dict):
        return ObserverConfig()
    target, model = raw.get("target"), raw.get("model")
    cloud = isinstance(target, str) and target != LOCAL_VISION and isinstance(model, str) and bool(model.strip())
    route = SenseRoute(target=target, model=model.strip()) if cloud else SenseRoute()
    return ObserverConfig(enabled=raw.get("enabled") is True, route=route)


def save_config(config: ObserverConfig) -> None:
    """Guarda la configuración sin tocar la de los sentidos, que viven en el mismo archivo."""
    path = senses_config()
    path.parent.mkdir(parents=True, exist_ok=True)
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        data = {}
    if not isinstance(data, dict):
        data = {}
    data["observer"] = config.as_dict()
    path.write_text(json.dumps(data, indent=2) + "\n", encoding="utf-8")


def memory_query(section: str, screen: str) -> str:
    """Con qué se le pregunta a misMEM: la sección y el principio de lo que hay en pantalla."""
    return f"{section} {screen[:240]}".strip()


def _keywords(text: str) -> set[str]:
    return {word for word in re.findall(r"[a-záéíóúñü0-9_]+", text.lower()) if len(word) >= _KEYWORD_LEN}


def relevant(hits: list[dict], screen: str) -> list[str]:
    """Los recuerdos que hablan de lo mismo que la pantalla.

    Los que misMEM encontró por significado ya pasaron su corte de parecido y
    pueden estar en otro idioma: se quedan. Los que llegaron por palabras tienen
    que compartir alguna de peso con la pantalla; si no, un recuerdo de otro tema
    termina mezclado en la idea.
    """
    on_screen = _keywords(screen)
    return [hit["text"] for hit in hits if hit.get("via") == "semantic" or _keywords(hit["text"]) & on_screen]


def build_messages(
    *, name: str, section: str, screen: str, focus: str | None, memories: list[str], image: str | None = None
) -> list[ChatMessage]:
    """El pedido al modelo: quién es, dónde está la persona, qué ve y qué se sabe de antes.

    `image` es la captura de la pantallita en vivo (JPEG en base64): se suma al
    texto, no lo reemplaza.
    """
    parts = [f"Sección: {section}"]
    if focus:
        parts.append(f"Lo que tiene seleccionado o en foco: {focus[:400]}")
    if screen.strip():
        parts.append(f"Lo que hay en pantalla:\n{screen[:MAX_SCREEN_CHARS]}")
    if image:
        parts.append("Va adjunta una captura de lo que tiene en pantalla ahora.")
    if memories:
        listed = "\n".join(f"- {memory[:500]}" for memory in memories[:MAX_MEMORIES])
        parts.append(f"Lo que la memoria sabe de esto:\n{listed}")
    text = "\n\n".join(parts)
    content: Any = (
        [{"type": "text", "text": text}, {"type": "image_url", "image_url": {"url": f"data:image/jpeg;base64,{image}"}}]
        if image
        else text
    )
    return [
        ChatMessage(role="system", content=_SYSTEM.format(name=name or "Daimon")),
        ChatMessage(role="user", content=content),
    ]


_BOLD = re.compile(r"\*\*(.+?)\*\*|__(.+?)__")
_CODE = re.compile(r"`([^`\n]+)`")
_BULLET = re.compile(r"^\s*[-*•]\s+")


def clean_idea(text: str | None) -> str | None:
    """La idea, o None si el modelo dijo que no tenía nada."""
    idea = (text or "").strip()
    if not idea or idea.strip(" .!¡").upper() == NOTHING:
        return None
    # El globo es texto plano: negritas, código y viñetas llegarían como símbolos sueltos.
    idea = _BOLD.sub(lambda match: match.group(1) or match.group(2), idea)
    idea = _CODE.sub(r"\1", idea)
    return _BULLET.sub("", idea).strip()
