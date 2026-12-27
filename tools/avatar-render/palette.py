"""Los colores de carcasa del monitor. Sin `bpy`: lo usan el render y los scripts de armado.

Cada color son tres tonos: la carcasa, la franja de abajo (un poco más oscura) y el bisel
que rodea el vidrio. El vidrio es siempre negro, así los ojos se leen igual en todas.
Los identificadores son los mismos que `apps/shell/src/components/avatar/shells.ts`.
"""

from __future__ import annotations

DEFAULT = "crema"

# sRGB. `bezel` sólo donde el derivado (16 % de la carcasa) no sirve.
HEX = {
    "blanco": {"base": "#e9e6df"},
    "grafito": {"base": "#4a4c50"},
    # Con el bisel derivado se fundía con el vidrio y quedaba un bloque.
    "negro": {"base": "#1d1d1f", "bezel": "#47474b"},
    "verde-auro": {"base": "#8fe36a"},
    "menta": {"base": "#a9dcc6"},
    "celeste": {"base": "#9fd0ea"},
    "azul": {"base": "#3f6fd6"},
    "lila": {"base": "#b9a7e6"},
    "rosa": {"base": "#f2b1c4"},
    "rojo": {"base": "#d8473f"},
    # AgX apaga los cálidos: van más saturados de lo que se quiere ver.
    "naranja": {"base": "#f8761a"},
    "amarillo": {"base": "#fac710"},
}

IDS = [DEFAULT, *HEX]


def _linear(hex_color):
    def channel(v):
        v /= 255
        return v / 12.92 if v <= 0.04045 else ((v + 0.055) / 1.055) ** 2.4

    return tuple(channel(int(hex_color[i:i + 2], 16)) for i in (1, 3, 5))


def tones(color_id):
    """(carcasa, franja, bisel) en lineal RGBA, o None para la crema del modelo."""
    if color_id == DEFAULT:
        return None
    spec = HEX[color_id]
    base = _linear(spec["base"])
    bezel = _linear(spec["bezel"]) if "bezel" in spec else tuple(c * 0.16 for c in base)
    return (*base, 1.0), (*(c * 0.88 for c in base), 1.0), (*bezel, 1.0)
