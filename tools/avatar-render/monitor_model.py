"""El monitor de daimon en Blender, medido sobre `retro-futurist/daimon-pantallanueva-modelo.png`.

Todas las medidas están en milímetros y salen de las vistas FRONT / SIDE / BACK de esa
lámina (≈7,55 px por mm; el ancho de 90 mm coincide con la de dimensiones). Ver
la tabla de `README.md`. El frente mira a -Y, x crece hacia la derecha del que mira de frente,
z es la altura desde el piso. Al final el rig se escala a 1 unidad = 100 mm.
"""

from __future__ import annotations

import math

import bmesh
import bpy

# Cuerpo
W = 90.0          # ancho
D = 87.0          # profundidad total del cuerpo
Z0, Z1 = 10.0, 100.0  # el cuerpo va de la base (10 mm) al techo
FRONT_D = 30.0    # tapa frontal; la junta vertical está a 30 mm del frente
BAND_TOP = 27.0   # la franja de abajo (disquetera y botón) sobresale del frente
BAND_OUT = 2.5
# La carcasa se angosta hacia arriba: los costados entran 3,5 mm por lado entre la franja
# y el techo. En la lámina se miden ~2 mm, pero ahí la perspectiva lo acentúa; con 2 mm
# de frente no se notaba. Sólo se mueven los 9 mm de afuera de cada
# costado, así el frente de la pantalla y el bisel quedan intactos.
TAPER_MM = 3.5
TAPER_FROM_X = 36.0

# Base: tronco de pirámide
# Algo más ancha que lo medido (82 × 80 / 73 × 71): en la app se leía chica.
PLINTH_TOP = (86.0, 83.0)
PLINTH_BOTTOM = (78.0, 75.0)
PLINTH_Y = 45.0   # centro de la base, medido desde el frente

# Pantalla
GLASS = {"w": 70.0, "h": 51.2, "r": 7.0, "z": 63.4}
BEZEL = {"w": 75.4, "h": 56.5, "r": 10.0}

# Frente de abajo
SLOT = {"x": -1.0, "z": 20.5, "w": 38.4, "h": 6.6, "in_w": 33.6, "in_h": 3.4}
SEAM_X = 4.4
BUTTON = {"x": 28.5, "z": 19.2, "r": 4.0, "hole": 1.6}

# Laterales y espalda
VENTS = {"y": 73.0, "z": 21.0, "n": 6, "pitch": 3.0, "w": 1.2, "h": 12.0}
SPEAKER = {"z": 42.0, "cols": 12, "rows": 5, "px": 3.65, "pz": 3.45, "d": 1.3}
PORTS = {"z": 21.0, "w": 44.4, "h": 10.0}
# Vistos desde atrás, a la izquierda de la foto está +x.
USB_C = {"x": 13.4, "w": 8.9, "h": 3.2}
USB_A = {"x": -2.6, "w": 12.0, "h": 4.5}
JACK = {"x": -16.8, "r": 3.0, "hole": 1.75}

MM = 0.01  # al final: 1 unidad de Blender = 100 mm

CREAM = (0.63, 0.51, 0.35, 1.0)
CREAM_DARK = (0.57, 0.46, 0.32, 1.0)
TAUPE = (0.10, 0.085, 0.07, 1.0)


def material(name, color, rough=0.5, coat=0.0, emission=None, strength=0.0):
    mat = bpy.data.materials.new(name)
    mat.use_nodes = True
    bsdf = mat.node_tree.nodes["Principled BSDF"]
    bsdf.inputs["Base Color"].default_value = color
    bsdf.inputs["Roughness"].default_value = rough
    bsdf.inputs["Coat Weight"].default_value = coat
    if emission:
        bsdf.inputs["Emission Color"].default_value = emission
        bsdf.inputs["Emission Strength"].default_value = strength
    return mat


def link(name, mesh, mat=None):
    obj = bpy.data.objects.new(name, mesh)
    bpy.context.collection.objects.link(obj)
    if mat:
        obj.data.materials.append(mat)
    return obj


def rounded_ring(w, h, r, seg=10):
    """Contorno de un rectángulo redondeado (u, v), antihorario."""
    r = min(r, w / 2, h / 2)
    pts = []
    for cx, cv, a0 in ((w / 2 - r, h / 2 - r, 0), (-w / 2 + r, h / 2 - r, 90),
                       (-w / 2 + r, -h / 2 + r, 180), (w / 2 - r, -h / 2 + r, 270)):
        for i in range(seg + 1):
            a = math.radians(a0 + 90 * i / seg)
            pts.append((cx + r * math.cos(a), cv + r * math.sin(a)))
    return pts


def circle(r, seg=32):
    return [(r * math.cos(2 * math.pi * i / seg), r * math.sin(2 * math.pi * i / seg))
            for i in range(seg)]


def loft(name, rings, mat=None, closed=False):
    """Sólido que une anillos 3D del mismo largo: con tapas en los extremos, o `closed`
    (el último anillo se une al primero, como un aro) sin tapas."""
    mesh = bpy.data.meshes.new(name)
    bm = bmesh.new()
    loops = [[bm.verts.new(p) for p in ring] for ring in rings]
    if closed:
        loops.append(loops[0])
    else:
        bm.faces.new(loops[0][::-1])
        bm.faces.new(loops[-1])
    n = len(rings[0])
    for a, b in zip(loops, loops[1:]):
        for i in range(n):
            j = (i + 1) % n
            bm.faces.new((a[i], a[j], b[j], b[i]))
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    bm.to_mesh(mesh)
    bm.free()
    return link(name, mesh, mat)


def prism_y(name, ring, x, z, y0, y1, scale1=1.0, mat=None):
    """Prisma a lo largo de Y (de y0 a y1) con la sección `ring` centrada en (x, z)."""
    return loft(name, [[(x + u, y0, z + v) for u, v in ring],
                       [(x + u * scale1, y1, z + v * scale1) for u, v in ring]], mat)


def rrect_y(name, w, h, r, x, z, y0, y1, scale1=1.0, seg=10, mat=None):
    return prism_y(name, rounded_ring(w, h, r, seg), x, z, y0, y1, scale1, mat)


def cyl_y(name, r, x, z, y0, y1, seg=32, mat=None):
    return prism_y(name, circle(r, seg), x, z, y0, y1, mat=mat)


def rrect_x(name, w, h, r, y, z, x0, x1, seg=6):
    """Prisma que atraviesa en X (las rejillas laterales): w a lo largo de Y, h en Z."""
    ring = rounded_ring(w, h, r, seg)
    return loft(name, [[(x0, y + u, z + v) for u, v in ring],
                       [(x1, y + u, z + v) for u, v in ring]])


def box(name, x0, x1, y0, y1, z0, z1, radii, mat=None, segments=12):
    """Caja con redondeo distinto por arista: `radii(centro, límites) -> mm` (0 = viva)."""
    mesh = bpy.data.meshes.new(name)
    bm = bmesh.new()
    bmesh.ops.create_cube(bm, size=1.0)
    for v in bm.verts:
        v.co.x = x0 if v.co.x < 0 else x1
        v.co.y = y0 if v.co.y < 0 else y1
        v.co.z = z0 if v.co.z < 0 else z1
    layer = (bm.edges.layers.float.get("bevel_weight_edge")
             or bm.edges.layers.float.new("bevel_weight_edge"))
    radii_by_edge = [(e, radii((e.verts[0].co + e.verts[1].co) / 2, (x0, x1, y0, y1, z0, z1)))
                     for e in bm.edges]
    rmax = max(r for _, r in radii_by_edge)
    for e, r in radii_by_edge:
        e[layer] = r / rmax if rmax else 0.0
    bm.to_mesh(mesh)
    bm.free()
    obj = link(name, mesh, mat)
    if rmax:
        mod = obj.modifiers.new("bevel", "BEVEL")
        mod.width = rmax
        mod.segments = segments
        mod.limit_method = "WEIGHT"
        # Con radios distintos por arista el recorte anti-solape achica todos al menor.
        mod.use_clamp_overlap = False
    return obj


def edge_radius(top_front, top_back, top_side, vert_front, vert_back, bottom,
                open_front=False, open_back=False):
    """Radios por arista para `box`; `open_*` deja viva la cara que se une a otra pieza."""
    def radii(c, b):
        x0, x1, y0, y1, z0, z1 = b

        def on(v, a):  # los vértices son float32: 99,7 no vuelve exacto
            return abs(v - a) < 1e-3

        fx = on(c.x, x0) or on(c.x, x1)
        fy0, fy1 = on(c.y, y0), on(c.y, y1)
        if (fy0 and open_front) or (fy1 and open_back):
            return 0.0
        if on(c.z, z1):
            return top_front if fy0 else top_back if fy1 else top_side
        if on(c.z, z0):
            return bottom
        if fx and fy0:
            return vert_front
        if fx and fy1:
            return vert_back
        return 0.0
    return radii


def joined(objs):
    """Junta varios cortadores en uno: un booleano en lugar de decenas."""
    for o in objs:
        bake(o)
    bpy.ops.object.select_all(action="DESELECT")
    for o in objs:
        o.select_set(True)
    bpy.context.view_layer.objects.active = objs[0]
    bpy.ops.object.join()
    return objs[0]


def cut(target, cutter):
    mod = target.modifiers.new(f"cut-{cutter.name}", "BOOLEAN")
    mod.operation = "DIFFERENCE"
    mod.solver = "EXACT"
    mod.object = cutter
    cutter.hide_render = True
    cutter.hide_viewport = True


def bake(obj):
    """Aplica bisel y cortes: los booleanos se calculan una vez y no en cada cuadro."""
    bpy.context.view_layer.objects.active = obj
    for mod in list(obj.modifiers):
        bpy.ops.object.modifier_apply(modifier=mod.name)


def taper(obj):
    """Angosta los costados hacia arriba (ver TAPER_MM), sobre la malla ya horneada."""
    span = W / 2 - 0.5 - TAPER_FROM_X
    for v in obj.data.vertices:
        rise = min(1.0, max(0.0, (v.co.z - BAND_TOP) / (Z1 - BAND_TOP)))
        side = min(1.0, max(0.0, (abs(v.co.x) - TAPER_FROM_X) / span))
        side = side * side * (3 - 2 * side)  # smoothstep: sin quiebre donde empieza
        v.co.x -= math.copysign(TAPER_MM * rise * side, v.co.x)
    obj.data.update()


def smooth(obj, angle=35):
    bpy.context.view_layer.objects.active = obj
    obj.select_set(True)
    bpy.ops.object.shade_smooth_by_angle(angle=math.radians(angle))
    obj.select_set(False)


def build(tones=None):
    """Arma el monitor. Devuelve (rig, esquinas del vidrio, piezas de la carcasa).

    Sin ojos: en la app se dibujan en vivo sobre el vidrio y en el ícono se pegan en 2D.
    `tones` son los tres colores de la carcasa (carcasa, franja, bisel); sin eso, la crema.
    """
    shell_color, band_color, bezel_color = tones or (CREAM, CREAM_DARK, TAUPE)
    cream = material("cream", shell_color, rough=0.45, coat=0.12)
    cream_dark = material("cream-dark", band_color, rough=0.55)
    taupe = material("taupe", bezel_color, rough=0.55)
    glass = material("glass", (0.002, 0.002, 0.003, 1.0), rough=0.35)
    glass.node_tree.nodes["Principled BSDF"].inputs["Specular IOR Level"].default_value = 0.05
    dark = material("dark", (0.02, 0.018, 0.016, 1.0), rough=0.8)
    metal = material("metal", (0.5, 0.5, 0.52, 1.0), rough=0.35)
    metal.node_tree.nodes["Principled BSDF"].inputs["Metallic"].default_value = 1.0

    rig = bpy.data.objects.new("rig", None)
    bpy.context.collection.objects.link(rig)

    yf, yk = -D / 2, D / 2
    y_seam = yf + FRONT_D

    front = box("front", -W / 2, W / 2, yf, y_seam, BAND_TOP - 1, Z1,
                edge_radius(16, 0, 16, 8, 0, 0, open_back=True), cream)
    band = box("band", -W / 2, W / 2, yf - BAND_OUT, y_seam, Z0, BAND_TOP,
               edge_radius(1.2, 0, 0, 8, 0, 3, open_back=True), cream)
    back = box("back", -W / 2 + 0.3, W / 2 - 0.3, y_seam + 0.25, yk, Z0 + 0.2, Z1 - 0.3,
               edge_radius(0, 20, 16, 0, 16, 4, open_front=True), cream)

    tw, td = PLINTH_TOP
    bw, bd = PLINTH_BOTTOM
    py = yf + PLINTH_Y
    plinth = loft("plinth", [
        [(u, py + v, 0.0) for u, v in rounded_ring(bw, bd, 7, 8)],
        [(u, py + v, Z0 + 0.5) for u, v in rounded_ring(tw, td, 8, 8)],
    ], cream_dark)

    # La pantalla: hueco del bisel, bisel taupe inclinado hacia adentro y el vidrio abombado.
    gz = GLASS["z"]
    bezel_ring = rounded_ring(BEZEL["w"], BEZEL["h"], BEZEL["r"])
    sx, sz = GLASS["w"] / BEZEL["w"], GLASS["h"] / BEZEL["h"]
    cut(front, rrect_y("bezel-cut", BEZEL["w"], BEZEL["h"], BEZEL["r"], 0, gz, yf - 1, yf + 6))
    bezel = loft("bezel", [
        [(u, yf + 0.6, gz + v) for u, v in bezel_ring],
        [(u * sx, yf + 3.4, gz + v * sz) for u, v in bezel_ring],
        [(u * sx, yf + 6.5, gz + v * sz) for u, v in bezel_ring],
        [(u, yf + 6.5, gz + v) for u, v in bezel_ring],
    ], taupe, closed=True)
    screen = rrect_y("glass", GLASS["w"] - 0.2, GLASS["h"] - 0.2, GLASS["r"], 0, gz,
                     yf + 2.8, yf + 8, mat=glass)
    sb = screen.modifiers.new("bevel", "BEVEL")  # el vidrio abombado de un CRT
    sb.width, sb.segments, sb.limit_method = 2.0, 8, "ANGLE"

    # Disquetera: marco rehundido y ranura oscura; el corte vertical de la tapita; el botón.
    yb = yf - BAND_OUT
    cut(band, rrect_y("slot-frame", SLOT["w"], SLOT["h"], 1.6, SLOT["x"], SLOT["z"], yb - 1, yb + 0.9))
    cut(band, rrect_y("slot-in", SLOT["in_w"], SLOT["in_h"], 0.8, SLOT["x"], SLOT["z"], yb - 1, yb + 5))
    slot_back = rrect_y("slot-back", SLOT["in_w"], SLOT["in_h"], 0.8, SLOT["x"], SLOT["z"],
                        yb + 3.5, yb + 4.2, mat=dark)
    seam_top = SLOT["z"] - SLOT["h"] / 2
    cut(band, rrect_y("seam", 0.5, seam_top - Z0 + 2, 0.2, SEAM_X, (seam_top + Z0 - 2) / 2,
                      yb - 1, yb + 0.6))
    cut(band, cyl_y("button-dish", BUTTON["r"], BUTTON["x"], BUTTON["z"], yb - 1, yb + 0.6))
    cut(band, cyl_y("button-hole", BUTTON["hole"], BUTTON["x"], BUTTON["z"], yb - 1, yb + 4))
    button_back = cyl_y("button-back", BUTTON["hole"], BUTTON["x"], BUTTON["z"],
                        yb + 3.0, yb + 3.6, mat=dark)

    # Rejillas laterales: 6 ranuras de cada lado, abajo y hacia atrás.
    vy = yf + VENTS["y"]
    cut(back, joined([rrect_x(f"vent{s}{i}", VENTS["w"], VENTS["h"], VENTS["w"] / 2,
                              vy + (i - (VENTS["n"] - 1) / 2) * VENTS["pitch"], VENTS["z"],
                              s * (W / 2 + 2), s * (W / 2 - 3))
                      for s in (-1, 1) for i in range(VENTS["n"])]))

    # Espalda: parlante de agujeros, panel rehundido y los tres puertos.
    sp = SPEAKER
    cut(back, joined([cyl_y(f"spk{r}-{c}", sp["d"] / 2, (c - (sp["cols"] - 1) / 2) * sp["px"],
                            sp["z"] + ((sp["rows"] - 1) / 2 - r) * sp["pz"], yk - 4, yk + 2, seg=12)
                      for r in range(sp["rows"]) for c in range(sp["cols"])]))
    pz = PORTS["z"]
    cut(back, rrect_y("ports-panel", PORTS["w"], PORTS["h"], 3.0, 0, pz, yk - 0.8, yk + 2))
    cut(back, joined([
        rrect_y("usb-c", USB_C["w"], USB_C["h"], USB_C["h"] / 2, USB_C["x"], pz, yk - 8, yk + 2),
        rrect_y("usb-a", USB_A["w"], USB_A["h"], 0.4, USB_A["x"], pz, yk - 10, yk + 2),
        cyl_y("jack", JACK["hole"], JACK["x"], pz, yk - 10, yk + 2),
    ]))
    jack_ring = cyl_y("jack-ring", JACK["r"], JACK["x"], pz, yk - 0.8, yk - 0.25, mat=cream)
    cut(jack_ring, cyl_y("jack-ring-hole", JACK["hole"], JACK["x"], pz, yk - 2, yk + 1))
    ports_inside = [
        rrect_y("usb-c-in", USB_C["w"] - 0.4, USB_C["h"] - 0.4, USB_C["h"] / 2 - 0.2, USB_C["x"], pz,
                yk - 7, yk - 6, mat=dark),
        rrect_y("usb-c-tongue", USB_C["w"] - 2.4, 0.7, 0.3, USB_C["x"], pz, yk - 6, yk - 1.5, mat=metal),
        rrect_y("usb-a-in", USB_A["w"], USB_A["h"], 0.4, USB_A["x"], pz, yk - 9, yk - 8, mat=dark),
        rrect_y("usb-a-tongue", USB_A["w"] - 1.6, 1.8, 0.2, USB_A["x"], pz - 0.9, yk - 8, yk - 1.2,
                mat=dark),
        cyl_y("jack-in", JACK["hole"], JACK["x"], pz, yk - 9, yk - 8, mat=dark),
    ]

    shell = [front, band, back, plinth, bezel]
    parts = shell + [screen, slot_back, button_back, jack_ring, *ports_inside]
    for p in parts:
        bake(p)
        if p in (front, back):
            taper(p)
        smooth(p)
        p.parent = rig
    for o in list(bpy.data.objects):
        if o.hide_render and o.type == "MESH":
            bpy.data.objects.remove(o)

    # Las esquinas del rectángulo del vidrio, en el plano de su frente (TL, TR, BR, BL).
    corners = []
    for name, cx, cz in (("tl", -1, 1), ("tr", 1, 1), ("br", 1, -1), ("bl", -1, -1)):
        c = bpy.data.objects.new(f"corner-{name}", None)
        bpy.context.collection.objects.link(c)
        c.location = (cx * GLASS["w"] / 2, yf + 2.8, gz + cz * GLASS["h"] / 2)
        c.parent = rig
        corners.append(c)

    rig.scale = (MM, MM, MM)
    return rig, corners, shell
