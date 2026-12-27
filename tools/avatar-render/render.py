"""Renderiza el monitor de daimon: vista previa, hoja de fotogramas o ícono.

    blender -b -P tools/avatar-render/render.py -- preview --out /tmp/x
    blender -b -P tools/avatar-render/render.py -- sheet --out /tmp/frames
    blender -b -P tools/avatar-render/render.py -- icon --out /tmp/icon
    blender -b -P tools/avatar-render/render.py -- views --out /tmp/views  # frente, lado, espalda, 3/4
    blender -b -P tools/avatar-render/render.py -- stl --out /tmp/stl      # la carcasa, en mm
    blender -b -P tools/avatar-render/render.py -- print --out /tmp/print --scale 0.95  # hueca, para imprimir

`sheet` deja un PNG por ángulo y `frames.json` con las esquinas del vidrio en píxeles;
`build_sheet.py` los junta en el webp que usa la app.
"""

from __future__ import annotations

import argparse
import json
import math
import sys
from pathlib import Path

import bpy
from bpy_extras.object_utils import world_to_camera_view

sys.path.insert(0, str(Path(__file__).parent))
import monitor_model  # noqa: E402
import palette

# Sólo giro horizontal: inclinar la caja la clava en el piso. Lo vertical lo hacen los ojos.
# Cada 2°: con 3° el fundido entre vecinos se notaba al girar.
YAWS = list(range(-36, 37, 2))


def reset():
    bpy.ops.wm.read_factory_settings(use_empty=True)


def scene_setup(res, samples):
    scene = bpy.context.scene
    scene.render.engine = "CYCLES"
    scene.cycles.device = "CPU"
    scene.cycles.samples = samples
    scene.cycles.use_denoising = True
    scene.render.film_transparent = True
    scene.render.resolution_x = scene.render.resolution_y = res
    scene.render.image_settings.file_format = "PNG"
    scene.render.image_settings.color_mode = "RGBA"
    scene.view_settings.view_transform = "AgX"
    scene.view_settings.look = "AgX - Base Contrast"

    world = bpy.data.worlds.new("world")
    scene.world = world
    world.use_nodes = True
    world.node_tree.nodes["Background"].inputs["Color"].default_value = (0.55, 0.53, 0.5, 1)
    world.node_tree.nodes["Background"].inputs["Strength"].default_value = 0.3

    def area(name, loc, size, energy, color=(1, 0.97, 0.92)):
        data = bpy.data.lights.new(name, "AREA")
        data.size, data.energy, data.color = size, energy, color
        obj = bpy.data.objects.new(name, data)
        scene.collection.objects.link(obj)
        obj.location = loc
        direction = -obj.location.normalized()
        obj.rotation_euler = direction.to_track_quat("-Z", "Y").to_euler()
        return obj

    area("key", (-1.4, -2.0, 3.8), 3.4, 330)
    area("fill", (2.6, -1.8, 1.2), 3.0, 80, (0.92, 0.95, 1.0))
    area("rim", (1.2, 2.6, 2.4), 2.0, 180)
    area("top", (0, 0, 3.4), 2.4, 60)

    # Sin piso ni sombra: la sombra de contacto la pone la app (un óvalo fijo en CSS),
    # así el cuadro queda transparente hasta el borde.

    cam_data = bpy.data.cameras.new("cam")
    # Algo de perspectiva, como en la lámina: el techo se lee más angosto que la base.
    cam_data.lens = 55
    cam = bpy.data.objects.new("cam", cam_data)
    scene.collection.objects.link(cam)
    scene.camera = cam
    return scene, cam


def aim(cam, dist, elev_deg, target_z=0.5):
    e = math.radians(elev_deg)
    cam.location = (0, -dist * math.cos(e), target_z + dist * math.sin(e))
    cam.rotation_euler = (math.radians(90) - e, 0, 0)


def corners_px(scene, cam, corners):
    bpy.context.view_layer.update()
    res = scene.render.resolution_x
    out = []
    for c in corners:
        v = world_to_camera_view(scene, cam, c.matrix_world.translation)
        out.append([round(v.x * res, 2), round((1 - v.y) * res, 2)])
    return out


def main():
    argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
    ap = argparse.ArgumentParser()
    ap.add_argument("mode", choices=["preview", "sheet", "icon", "views", "stl", "print"])
    ap.add_argument("--out", required=True)
    ap.add_argument("--res", type=int, default=512)
    ap.add_argument("--samples", type=int, default=64)
    ap.add_argument("--color", choices=palette.IDS, default=palette.DEFAULT, help="color de la carcasa")
    ap.add_argument("--scale", type=float, default=1.0, help="print: 1.0 = 90 mm de ancho")
    ap.add_argument("--wall", type=float, default=2.8, help="print: pared en mm, ya a escala")
    args = ap.parse_args(argv)
    out = Path(args.out)
    out.mkdir(parents=True, exist_ok=True)

    reset()
    if args.mode == "print":
        import printable

        # Con escala 0 la pared divide por cero, y con pared 0 la cavidad perfora la carcasa.
        if args.scale <= 0 or args.wall <= 0:
            ap.error("--scale y --wall tienen que ser mayores que cero")

        report = {}
        for p in printable.build(args.scale, args.wall):
            bpy.ops.object.select_all(action="DESELECT")
            p.select_set(True)
            bpy.ops.wm.stl_export(filepath=str(out / f"{p.name}.stl"), export_selected_objects=True)
            size = [round(d, 1) for d in p.dimensions]
            report[p.name] = {"mm": size, "aristas_abiertas": printable.open_edges(p)}
        (out / "print.json").write_text(json.dumps(report, indent=1))
        print("PRINT", json.dumps(report))
        return
    # Sin ojos: se pegan después en 2D (build_icon.py, o en vivo en la app) con el color exacto;
    # renderizados como emisión, AgX los desatura.
    rig, corners, shell = monitor_model.build(palette.tones(args.color))
    if args.mode == "stl":
        # Las piezas de la carcasa tal cual, en milímetros (sin el escalado del rig).
        rig.scale = (1, 1, 1)
        bpy.context.view_layer.update()
        for p in shell:
            bpy.ops.object.select_all(action="DESELECT")
            p.select_set(True)
            bpy.ops.wm.stl_export(filepath=str(out / f"{p.name}.stl"), export_selected_objects=True,
                                  apply_modifiers=True)
        return
    scene, cam = scene_setup(args.res, args.samples)
    aim(cam, 2.55, 8)

    if args.mode == "icon":
        # De frente, como lo pidió Lucas para el escritorio; apenas desde arriba.
        rig.rotation_euler = (0, 0, 0)
        aim(cam, 2.5, 10)
        scene.render.filepath = str(out / "icon.png")
        bpy.ops.render.render(write_still=True)
        (out / "icon.json").write_text(json.dumps({"res": args.res, "glass": corners_px(scene, cam, corners)}))
        return

    yaws = {"preview": [0, -24, 33], "views": [0, -90, 180, -30]}.get(args.mode, YAWS)
    frames = []
    for yaw in yaws:
        rig.rotation_euler = (0, 0, math.radians(yaw))
        name = f"y{yaw:+03d}.png"
        scene.render.filepath = str(out / name)
        bpy.ops.render.render(write_still=True)
        frames.append({"yaw": yaw, "file": name, "glass": corners_px(scene, cam, corners)})
    (out / "frames.json").write_text(json.dumps({"res": args.res, "frames": frames}, indent=1))


main()
