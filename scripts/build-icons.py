#!/usr/bin/env python3
"""Genera TODOS los iconos de Daimon desde un único master: el monitor de daimon.

Antes cada set se había generado por su lado y quedaron desincronizados: el
escritorio y el PWA seguían con la esfera vieja (y con PNGs de 14400x14544 para
un icono de 512). Un solo master y un solo script evita que vuelva a pasar.

    python3 scripts/build-icons.py            # regenera todo
    python3 scripts/build-icons.py --check    # sólo informa qué está desalineado

El master es el render del monitor (apps/desktop/src-tauri/icons/app-icon-1024.png,
que deja tools/avatar-render/build_icon.py). Se encaja centrado en un lienzo cuadrado
transparente, sin deformarlo. `--check` compara el DIBUJO, no sólo la medida: el 28/9
la PWA y Android seguían con el logo viejo y el chequeo decía "todo alineado".
"""
from __future__ import annotations

import sys
from pathlib import Path

from PIL import Image

Image.MAX_IMAGE_PIXELS = None

ROOT = Path(__file__).resolve().parents[1]
MASTER = ROOT / "apps/desktop/src-tauri/icons/app-icon-1024.png"

# El logo ocupa esta fracción del lienzo; el resto es aire. Los iconos
# "maskable" necesitan MÁS aire: Android les recorta las esquinas.
NORMAL_FILL = 0.92
MASKABLE_FILL = 0.66

DESKTOP = ROOT / "apps/desktop/src-tauri/icons"
PWA = ROOT / "apps/shell/public/icons"
RETRO = ROOT / "apps/shell/public/retro"

TARGETS: list[tuple[Path, int, float]] = [
    # escritorio (Tauri)
    *[(DESKTOP / f"{s}x{s}.png", s, NORMAL_FILL) for s in (32, 64, 128)],
    (DESKTOP / "128x128@2x.png", 256, NORMAL_FILL),
    (DESKTOP / "icon.png", 512, NORMAL_FILL),
    *[(DESKTOP / f"Square{s}x{s}Logo.png", s, NORMAL_FILL)
      for s in (30, 44, 71, 89, 107, 142, 150, 284, 310)],
    (DESKTOP / "StoreLogo.png", 50, NORMAL_FILL),
    # PWA
    (PWA / "daimon-icon-192.png", 192, NORMAL_FILL),
    (PWA / "daimon-icon-512.png", 512, NORMAL_FILL),
    (PWA / "daimon-maskable-192.png", 192, MASKABLE_FILL),
    (PWA / "daimon-maskable-512.png", 512, MASKABLE_FILL),
    (PWA / "apple-touch-icon.png", 180, NORMAL_FILL),
    (RETRO / "favicon.png", 256, NORMAL_FILL),
]

# Los formatos contenedores de escritorio (tauri.conf.json los empaqueta).
CONTAINERS = [DESKTOP / "icon.ico", DESKTOP / "icon.icns"]
ICO_SIZES = [(16, 16), (24, 24), (32, 32), (48, 48), (64, 64), (128, 128), (256, 256)]

# Diferencia media por canal (0–255) a partir de la cual un ícono ya no es el master.
# Reescalar el mismo dibujo da ~1; otro dibujo, decenas.
MAX_MEAN_DIFF = 6.0


# Por debajo de esta opacidad no hay dibujo, hay ruido. El master trae basura
# de alpha 1-8 desparramada hasta los bordes del lienzo, y `getbbox()` la cuenta
# como contenido: por eso el recorte tiene que ir por umbral y no por
# "cualquier píxel no transparente".
INK_ALPHA = 8


def trim(master: Image.Image) -> Image.Image:
    """El master recortado a su dibujo real.

    El lienzo del master (1024x1536) es MUCHO más grande que el logo (841x960,
    centrado con bandas muertas de ~246px arriba y ~330px abajo). Encajar el
    lienzo entero en el `fill` dejaba el logo al 58% del icono: se veía chico en
    el escritorio y el aire de más no era una decisión de diseño, era el margen
    del archivo. Recortando primero, `fill` significa lo que dice —qué fracción
    del icono ocupa el LOGO— y la proporción queda intacta.
    """
    alpha = master.split()[3].point(lambda p: 255 if p > INK_ALPHA else 0)
    box = alpha.getbbox()
    return master.crop(box) if box else master


def square(master: Image.Image, size: int, fill: float) -> Image.Image:
    """El master centrado en un lienzo cuadrado transparente, SIN deformarlo."""
    box = max(1, int(size * fill))
    art = master.copy()
    art.thumbnail((box, box), Image.LANCZOS)          # respeta la proporción
    canvas = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    canvas.paste(art, ((size - art.width) // 2, (size - art.height) // 2), art)
    return canvas


def _mean_diff(a: Image.Image, b: Image.Image) -> float:
    pa, pb = a.convert("RGBA").tobytes(), b.convert("RGBA").tobytes()
    return sum(abs(x - y) for x, y in zip(pa, pb)) / len(pa)


def stale(master: Image.Image, targets: list[tuple[Path, int, float]]) -> list[tuple[Path, str]]:
    """Qué íconos no son el master: faltan, miden otra cosa o tienen otro dibujo."""
    out: list[tuple[Path, str]] = []
    for path, size, fill in targets:
        if not path.exists():
            out.append((path, "no existe"))
            continue
        with Image.open(path) as current:
            if current.size != (size, size):
                out.append((path, f"mide {current.width}x{current.height}, debería {size}x{size}"))
                continue
            diff = _mean_diff(current, square(master, size, fill))
        if diff > MAX_MEAN_DIFF:
            out.append((path, f"otro dibujo (diferencia media {diff:.1f})"))
    return out


def stale_containers(master: Image.Image, containers: list[Path]) -> list[tuple[Path, str]]:
    """El .ico y el .icns: faltan o su imagen más grande no es el master."""
    out: list[tuple[Path, str]] = []
    for path in containers:
        if not path.exists():
            out.append((path, "no existe"))
            continue
        with Image.open(path) as current:
            current.load()
            side = current.size[0]
            diff = _mean_diff(current, square(master, side, NORMAL_FILL))
        if diff > MAX_MEAN_DIFF:
            out.append((path, f"otro dibujo (diferencia media {diff:.1f})"))
    return out


def main() -> int:
    check = "--check" in sys.argv
    if not MASTER.exists():
        print(f"falta el master: {MASTER}", file=sys.stderr)
        return 1
    raw = Image.open(MASTER).convert("RGBA")
    master = trim(raw)
    print(f"master: {MASTER.relative_to(ROOT)} ({raw.width}x{raw.height}"
          f" → recortado al dibujo: {master.width}x{master.height})")

    if check:
        wrong = stale(master, TARGETS) + stale_containers(master, CONTAINERS)
        for path, why in wrong:
            print(f"  DESALINEADO {path.relative_to(ROOT)}: {why}")
        print(f"\n{len(wrong)} desalineado(s)" if wrong else "\ntodo alineado")
        return 1 if wrong else 0

    for path, size, fill in TARGETS:
        path.parent.mkdir(parents=True, exist_ok=True)
        square(master, size, fill).save(path, "PNG", optimize=True)
        print(f"  {path.relative_to(ROOT)}  {size}x{size}")
    ico, icns = CONTAINERS
    square(master, 256, NORMAL_FILL).save(ico, sizes=ICO_SIZES)
    square(master, 1024, NORMAL_FILL).save(icns)
    print("  apps/desktop/src-tauri/icons/icon.ico · icon.icns")
    print(f"\n{len(TARGETS) + 2} iconos generados desde un solo master.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
