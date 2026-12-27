"""Pega los ojos de daimon sobre el render del ícono y deja el master de 1024 px.

    python3 tools/avatar-render/build_icon.py /tmp/icon
    python3 scripts/build-icons.py      # los íconos de escritorio y PWA
    python3 tools/avatar-render/build_icon.py /tmp/icon-rosa --color rosa   # sólo sus logos de la barra

Los ojos se dibujan en 2D y se proyectan sobre el vidrio con las esquinas que dejó
`render.py icon`, igual que en la app: renderizados como emisión, AgX los desatura.
"""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw, ImageFilter

sys.path.insert(0, str(Path(__file__).parent))
import palette

ROOT = Path(__file__).resolve().parents[2]
MASTER = ROOT / "apps/desktop/src-tauri/icons/app-icon-1024.png"
WEB = ROOT / "apps/shell/public/retro"

GLASS_W = 100.0
GLASS_H = 51.2 / 70 * GLASS_W
# EYE_STYLES y EYE_STYLE_PALETTES de apps/shell/src/components/avatar/eyes.ts:
# (x, y, w, h, ángulo horario) por ojo y el color del personaje. Es una copia: si
# divergen, falla apps/shell/src/components/avatar/renderSync.test.ts.
STYLES = {
    "daimon": ([(-10.65, -2.0, 13.0, 27.3, 0), (10.65, -2.0, 13.0, 27.3, 0)], (0x46, 0xD3, 0xE6)),
    "marvin": ([(-7.9, -2.5, 9.0, 22.5, 0), (7.9, -2.5, 9.0, 22.5, 0)], (0x4F, 0xE0, 0x8A)),
    "ada": ([(-12.5, 1.0, 9.5, 18.7, 7.5), (4.0, -4.5, 9.5, 33.2, 7.8)], (0xFF, 0x8A, 0x65)),
}
SCALE = 12  # px del lienzo plano por unidad del vidrio


def perspective_coeffs(dst, src):
    """Coeficientes de `Image.PERSPECTIVE`: llevan cada punto de salida `dst` a `src`."""
    rows, rhs = [], []
    for (x, y), (u, v) in zip(dst, src):
        rows.append([x, y, 1, 0, 0, 0, -u * x, -u * y])
        rows.append([0, 0, 0, x, y, 1, -v * x, -v * y])
        rhs += [u, v]
    return np.linalg.solve(np.array(rows, float), np.array(rhs, float)).tolist()


def eyes_layer(style):
    shapes, color = STYLES[style]
    w, h = int(GLASS_W * SCALE), int(GLASS_H * SCALE)
    eyes = Image.new("RGBA", (w, h), (0, 0, 0, 0))
    for x, y, ew, eh, angle in shapes:
        pw, ph = round(ew * SCALE), round(eh * SCALE)
        pill = Image.new("RGBA", (pw, ph), (0, 0, 0, 0))
        ImageDraw.Draw(pill).rounded_rectangle((0, 0, pw - 1, ph - 1), radius=min(pw, ph) / 2,
                                               fill=color + (255,))
        pill = pill.rotate(-angle, resample=Image.BICUBIC, expand=True)  # PIL gira antihorario
        cx, cy = (GLASS_W / 2 + x) * SCALE, (GLASS_H / 2 + y) * SCALE
        eyes.alpha_composite(pill, (round(cx - pill.width / 2), round(cy - pill.height / 2)))
    glow = eyes.filter(ImageFilter.GaussianBlur(4 * SCALE))
    glow.putalpha(glow.getchannel("A").point(lambda a: int(a * 0.55)))
    return Image.alpha_composite(glow, eyes)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("icon_dir")
    ap.add_argument("--color", choices=palette.IDS, default=palette.DEFAULT, help="color de la carcasa")
    args = ap.parse_args()
    src = Path(args.icon_dir)
    base = Image.open(src / "icon.png").convert("RGBA")
    glass = json.loads((src / "icon.json").read_text())["glass"]

    def with_eyes(style):
        layer = eyes_layer(style)
        rect = [(0, 0), (layer.width, 0), (layer.width, layer.height), (0, layer.height)]
        warped = layer.transform(base.size, Image.PERSPECTIVE, perspective_coeffs(glass, rect),
                                 Image.BICUBIC)
        # Sólo dentro del vidrio: la mascarilla es el mismo rectángulo proyectado.
        mask = Image.new("L", base.size, 0)
        ImageDraw.Draw(mask).polygon([tuple(p) for p in glass], fill=255)
        warped.putalpha(Image.composite(warped.getchannel("A"), mask.point(lambda _: 0), mask))
        return Image.alpha_composite(base, warped)

    # Centrado: el master del ícono con un margen parejo; los logos de la barra,
    # recortados al monitor para que se lean chicos.
    x0, y0, x1, y1 = base.getchannel("A").getbbox()
    cx, cy = (x0 + x1) // 2, (y0 + y1) // 2
    tight = max(x1 - x0, y1 - y0) + 16

    def square(img, side):
        canvas = Image.new("RGBA", (side, side), (0, 0, 0, 0))
        canvas.paste(img, (side // 2 - cx, side // 2 - cy))
        return canvas

    if args.color != palette.DEFAULT:
        # Otra carcasa: sólo sus logos de la barra. El ícono de la app es siempre el crema.
        for style in STYLES:
            square(with_eyes(style), tight).resize((256, 256), Image.LANCZOS).save(
                WEB / f"logo-{style}-{args.color}-256.webp", "WEBP", quality=90)
        print(f"logos de la barra ({args.color}) -> {WEB}")
        return

    cyan = with_eyes("daimon")
    MASTER.parent.mkdir(parents=True, exist_ok=True)
    square(cyan, round(tight / 0.84)).resize((1024, 1024), Image.LANCZOS).save(MASTER)
    print(f"ícono -> {MASTER}")

    logo = square(cyan, tight)
    for size in (256, 512):
        logo.resize((size, size), Image.LANCZOS).save(WEB / f"logodaimon-{size}.webp", "WEBP", quality=90)
    # El logo de la barra es el del personaje elegido: su monitor de frente, fijo.
    for style in STYLES:
        square(with_eyes(style), tight).resize((256, 256), Image.LANCZOS).save(
            WEB / f"logo-{style}-256.webp", "WEBP", quality=90)
    print(f"logos de la barra -> {WEB}")


main()
