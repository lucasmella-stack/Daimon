"""Junta los cuadros de `render.py sheet` en el atlas que usa la app.

    python3 tools/avatar-render/build_sheet.py /tmp/frames
    python3 tools/avatar-render/build_sheet.py /tmp/frames-rosa --color rosa

Recorta todos los cuadros al mismo rectángulo (la unión de lo que no es transparente),
los escala a `--cell` px de ancho y los acomoda en una grilla. Escribe:
- apps/shell/public/retro/monitor-atlas.webp
- apps/shell/src/components/avatar/monitorFrames.ts (grilla, ángulos y esquinas del vidrio,
  normalizadas al cuadro recortado)

Con `--color` arma la hoja de otra carcasa (`monitor-atlas-<color>.webp`) con la grilla de
la crema y no toca `monitorFrames.ts`: la geometría es la misma, así que los ojos caen en
el mismo lugar. Si el vidrio no coincide con el de la crema, falla.
"""

from __future__ import annotations

import argparse
import json
import math
import re
import sys
from pathlib import Path

from PIL import Image

sys.path.insert(0, str(Path(__file__).parent))
import palette

ROOT = Path(__file__).resolve().parents[2]
ATLAS = ROOT / "apps/shell/public/retro/monitor-atlas.webp"
FRAMES_TS = ROOT / "apps/shell/src/components/avatar/monitorFrames.ts"


def check_same_glass(glass, tolerance=0.004):
    """El vidrio de esta carcasa tiene que caer donde dice `monitorFrames.ts` (el de la crema)."""
    block = FRAMES_TS.read_text().split("MONITOR_GLASS", 1)[1]
    known = [float(n) for n in re.findall(r"-?\d+\.\d+", block)]
    mine = [v for quad in glass for point in quad for v in point]
    if len(known) != len(mine):
        raise SystemExit(f"la hoja tiene {len(mine) // 8} cuadros y monitorFrames.ts, {len(known) // 8}")
    worst = max(abs(a - b) for a, b in zip(known, mine))
    if worst > tolerance:
        raise SystemExit(f"el vidrio se corre {worst:.4f} del de la crema: los ojos no caerían en su lugar")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("frames_dir")
    ap.add_argument("--cell", type=int, default=384, help="ancho de cada cuadro en el atlas")
    ap.add_argument("--quality", type=int, default=86)
    ap.add_argument("--color", choices=palette.IDS, default=palette.DEFAULT, help="color de la carcasa")
    args = ap.parse_args()
    src = Path(args.frames_dir)
    meta = json.loads((src / "frames.json").read_text())
    frames = sorted(meta["frames"], key=lambda f: f["yaw"])
    images = [Image.open(src / f["file"]).convert("RGBA") for f in frames]

    box = None
    for im in images:
        b = im.getchannel("A").getbbox()
        box = b if box is None else (min(box[0], b[0]), min(box[1], b[1]), max(box[2], b[2]), max(box[3], b[3]))
    pad = 4
    box = (max(0, box[0] - pad), max(0, box[1] - pad),
           min(meta["res"], box[2] + pad), min(meta["res"], box[3] + pad))
    cw, ch = box[2] - box[0], box[3] - box[1]
    cell_w = args.cell
    cell_h = round(ch * cell_w / cw)

    cols = math.ceil(math.sqrt(len(images)))
    rows = math.ceil(len(images) / cols)
    variant = args.color != palette.DEFAULT
    if variant:
        # La grilla es la de la crema: la app usa un solo `monitorFrames.ts` para todas.
        with Image.open(ATLAS) as base:
            cell_w, cell_h = base.width // cols, base.height // rows
    atlas = Image.new("RGBA", (cols * cell_w, rows * cell_h), (0, 0, 0, 0))
    glass = []
    for k, (im, f) in enumerate(zip(images, frames)):
        cell = im.crop(box).resize((cell_w, cell_h), Image.LANCZOS)
        atlas.paste(cell, ((k % cols) * cell_w, (k // cols) * cell_h))
        glass.append([[round((x - box[0]) / cw, 5), round((y - box[1]) / ch, 5)] for x, y in f["glass"]])

    if variant:
        check_same_glass(glass)
        target = ATLAS.with_name(f"monitor-atlas-{args.color}.webp")
        atlas.save(target, "WEBP", quality=args.quality, method=6)
        print(f"atlas {atlas.size} -> {target} ({target.stat().st_size // 1024} KB), cuadro {cell_w}x{cell_h}")
        return

    ATLAS.parent.mkdir(parents=True, exist_ok=True)
    atlas.save(ATLAS, "WEBP", quality=args.quality, method=6)

    yaws = [f["yaw"] for f in frames]
    FRAMES_TS.write_text(
        "// Generado por tools/avatar-render/build_sheet.py — no editar a mano.\n"
        "import type { Quad } from \"./projection\";\n\n"
        "export const MONITOR_ATLAS = {\n"
        "  src: \"/retro/monitor-atlas.webp\",\n"
        f"  cols: {cols},\n  rows: {rows},\n"
        f"  /** Proporción de cada cuadro (ancho / alto). */\n  aspect: {round(cw / ch, 5)},\n"
        "} as const;\n\n"
        "/** Ángulo de cada cuadro, en grados: positivo mira a la derecha del que lo ve. */\n"
        f"export const MONITOR_YAWS: readonly number[] = {json.dumps(yaws)};\n\n"
        "/** Esquinas del vidrio (TL, TR, BR, BL) en cada cuadro, en fracción del cuadro. */\n"
        "export const MONITOR_GLASS: readonly Quad[] = [\n"
        + "".join(f"  {json.dumps(q)},\n" for q in glass)
        + "];\n"
    )
    print(f"atlas {atlas.size} -> {ATLAS} ({ATLAS.stat().st_size // 1024} KB), cuadro {cell_w}x{cell_h}")


main()
