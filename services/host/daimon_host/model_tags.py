"""Etiquetas de modelo: Arquitecto y Peón.

Una etiqueta es un alias que resuelve a un `model_ref` del agente nativo
(`daimon_host.agents.endpoints.resolve_agent_endpoint`). Se pega a una
conexión de proveedor —o al modelo local, que no es una conexión— y el
equipo de código pide su modelo por etiqueta, no por proveedor.

Son los dos puestos del Equipo (ver `agent_kernel/equipo.py`): el Arquitecto
escribe la spec con sus micro-tareas y revisa cada una; el Peón las hace de a
una. Cualquiera de los dos puede ser un modelo local o de la nube. El despacho
es determinista: si un puesto no tiene destino, el equipo no arranca y lo
dice. Nunca elige por su cuenta.

Hasta el 27/9/2026 había una tercera, Sensei (el nivel intermedio y el que
corregía al Peón para reentrenarlo). Nunca se usó: se sacó junto con el modo
Sensei del chat. Una asignación vieja a `sensei` se ignora al leer el registro.

Este módulo no conoce el store: sólo define el universo de etiquetas, la
forma de un destino y la traducción destino → `model_ref`. Así
`provider_connections.py` puede importarlo sin ciclos.
"""

from __future__ import annotations

from collections.abc import Mapping
from dataclasses import dataclass
from typing import Literal

ModelTag = Literal["arquitecto", "peon"]

# Ids del wire, sin tilde. Primero el que escribe la spec y revisa, después el
# que la ejecuta: es el orden en que se listan y se dibujan.
MODEL_TAGS: tuple[ModelTag, ...] = ("arquitecto", "peon")

# Etiquetas retiradas que un cliente viejo todavía puede mandar, y a cuál se
# leen. La app de escritorio y el APK instalados antes del 27/9/2026 mandan
# `sensei` como etiqueta por defecto del editor: sin este alias, cada corrida
# suya daría 422 hasta recompilarlos. Sensei era el modelo de trabajo, así que
# se lee como el Peón.
LEGACY_TAGS: dict[str, ModelTag] = {"sensei": "peon"}

# Lo que ve la persona. Los mensajes de error usan esto, no el id.
MODEL_TAG_LABELS: dict[str, str] = {
    "arquitecto": "Arquitecto",
    "peon": "Peón",
}

# Destino reservado: el `llama-server` local. No es una conexión del registro,
# así que se representa por su nombre y resuelve al `model_ref` `local`.
LOCAL_TARGET = "local"

# Las dos nacen apuntando al local. Antes de las etiquetas, todo el equipo de
# código corría en el `llama-server` local; sembrarlas así preserva exactamente
# ese comportamiento para quien todavía no eligió nada, y en particular evita
# que la primera corrida —que resuelve por `DEFAULT_TEAM_TAG`— muera en un 409.
#
# La semilla NO es un fallback: sólo aplica cuando el archivo de metadatos
# todavía no tiene la clave `local_tags` (instalación nueva o anterior a este
# branch). Una lista vacía explícita significa "las solté a propósito" y queda
# vacía; una etiqueta sin destino sigue siendo un error con motivo.
DEFAULT_LOCAL_TAGS: frozenset[str] = frozenset(MODEL_TAGS)

# Cómo se elige el modelo de un puesto. "default" lo resuelve el host en el
# momento (nube arriba, local abajo: el Arquitecto con la conexión en uso, el
# Peón con el local); "manual" es lo que la persona asignó a mano y no se mueve.
# Vive en el host, junto a las etiquetas: en el navegador, cada dispositivo
# tenía su propio modo y abrir el panel desde otro pisaba lo elegido.
TagMode = Literal["default", "manual"]
TAG_MODES: tuple[TagMode, ...] = ("default", "manual")

# Con qué etiqueta corre una corrida de un solo modelo cuando nadie eligió
# nada: el Peón, que es el modelo de trabajo (antes era Sensei, que también
# nacía apuntando al local, así que para quien no tocó nada no cambia).
DEFAULT_TEAM_TAG: ModelTag = "peon"


@dataclass(frozen=True)
class TagTarget:
    """Adónde apunta una etiqueta.

    Attributes:
        target: `LOCAL_TARGET` o el id de una conexión del registro.
        model: El modelo concreto de esa conexión. None sólo para el local.
    """

    target: str
    model: str | None = None

    @property
    def model_ref(self) -> str:
        """La referencia que entiende `resolve_agent_endpoint`.

        Un destino de conexión siempre nombra su modelo: `connection:<id>` a
        secas resolvería al modelo por defecto en silencio, y la etiqueta
        habría prometido otro.

        Raises:
            ValueError: Destino de conexión sin modelo.
        """
        if self.target == LOCAL_TARGET:
            return LOCAL_TARGET
        if not self.model:
            raise ValueError(f"la etiqueta apunta a la conexión {self.target} sin modelo")
        return f"connection:{self.target}/{self.model}"

    def as_dict(self) -> dict[str, str | None]:
        """Forma pública, con el `model_ref` ya resuelto."""
        return {"target": self.target, "model": self.model, "model_ref": self.model_ref}


class TagUnassignedError(ValueError):
    """La etiqueta existe pero nadie le asignó un destino."""


def resolve_tag(targets: Mapping[str, TagTarget | None], tag: str) -> str:
    """Traduce una etiqueta al `model_ref` con el que nace una corrida.

    Args:
        targets: El mapa completo del store (`ProviderConnectionStore.tag_targets`).
        tag: Una de `MODEL_TAGS`.

    Returns:
        `local` o `connection:<id>/<modelo>`.

    Raises:
        ValueError: La etiqueta no existe.
        TagUnassignedError: La etiqueta no tiene destino. El mensaje nombra la
            etiqueta y dónde se arregla, porque es lo que va a leer la persona.
    """
    if tag not in MODEL_TAGS:
        raise ValueError(f"etiqueta desconocida: {tag!r}")
    target = targets.get(tag)
    if target is None:
        raise TagUnassignedError(
            f"La etiqueta {MODEL_TAG_LABELS[tag]} no tiene conexión asignada. Asignala en Cerebro → Modelos."
        )
    return target.model_ref
