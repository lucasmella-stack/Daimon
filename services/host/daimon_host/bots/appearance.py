"""La cara de un bot: qué ojos y qué carcasa puede tener.

Son los mismos identificadores que el shell sabe dibujar
(`apps/shell/src/components/avatar/eyes.ts` y `shells.ts`). El dueño de la lista
es el shell, porque es quien tiene los renders; acá se repite para poder validar
sin leer TypeScript en producción, y `tests/test_bots_appearance.py` falla si las
dos listas se separan.
"""

from __future__ import annotations

import random

EYE_STYLE_IDS: tuple[str, ...] = ("daimon", "marvin", "ada")

SHELL_COLOR_IDS: tuple[str, ...] = (
    "crema",
    "blanco",
    "grafito",
    "negro",
    "verde-auro",
    "menta",
    "celeste",
    "azul",
    "lila",
    "rosa",
    "rojo",
    "naranja",
    "amarillo",
)


def random_look(rng: random.Random | None = None) -> tuple[str, str]:
    """Ojos y carcasa al azar para un bot que nace.

    Args:
        rng: Generador a usar; inyectable para que un test sea reproducible.

    Returns:
        `(eye_style, shell_color)`, los dos dentro del vocabulario.
    """
    source = rng or random
    return source.choice(EYE_STYLE_IDS), source.choice(SHELL_COLOR_IDS)
