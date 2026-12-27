"""La carcasa de daimon lista para imprimir: hueca, en dos mitades y con la ventana abierta.

`monitor_model.build()` arma piezas macizas (alcanzan para renderizar). Acá se vacían
con una cavidad que sigue la forma de afuera, se abre la ventana del vidrio para que
la pantalla se vea desde adentro y se separa por la junta del costado:

- `frente`: la tapa frontal con la franja de la disquetera. Atrás del hueco del bisel
  queda un marco donde apoya la pantalla.
- `cuerpo`: la espalda con la base. Las rejillas, el parlante y los puertos quedan
  pasantes: por ahí respira, suena y entra el cable.
- `bisel`: el marco oscuro de la pantalla, para imprimir en otro color y encastrar.

Las medidas del modelo son las de la lámina (90 mm de ancho); `scale` lo lleva al
tamaño de la pantalla elegida y `wall` es la pared final, ya escalada.
"""

from __future__ import annotations

import bmesh
import bpy
import monitor_model as m

# Hasta dónde llega la cavidad hacia el frente: 2 mm detrás del hueco del bisel.
CAVITY_FRONT = 8.0


def _solid(name, parts):
    """Une piezas que se solapan en un solo sólido."""
    base = parts[0]
    base.name = name
    for other in parts[1:]:
        mod = base.modifiers.new("union", "BOOLEAN")
        mod.operation, mod.solver, mod.object = "UNION", "EXACT", other
        bpy.context.view_layer.objects.active = base
        bpy.ops.object.modifier_apply(modifier=mod.name)
        bpy.data.objects.remove(other)
    return base


def _minus(target, cutter, keep=False):
    mod = target.modifiers.new("cut", "BOOLEAN")
    mod.operation, mod.solver, mod.object = "DIFFERENCE", "EXACT", cutter
    bpy.context.view_layer.objects.active = target
    bpy.ops.object.modifier_apply(modifier=mod.name)
    if not keep:
        bpy.data.objects.remove(cutter)


def _copy(obj, name):
    twin = obj.copy()
    twin.data = obj.data.copy()
    twin.name = name
    bpy.context.collection.objects.link(twin)
    return twin


def open_edges(obj):
    """Aristas que no son de exactamente dos caras: 0 = malla cerrada, imprimible."""
    bm = bmesh.new()
    bm.from_mesh(obj.data)
    count = sum(1 for e in bm.edges if not e.is_manifold)
    bm.free()
    return count


def build(scale=1.0, wall=2.8):
    """Devuelve las piezas imprimibles (`frente`, `cuerpo`, `bisel`), en mm y a escala."""
    rig, _corners, shell = m.build()
    rig.scale = (1, 1, 1)
    front, band, back, plinth, bezel = shell
    for p in shell:  # sueltas del rig: en milímetros del modelo
        p.parent = None
    t = wall / scale
    yf, yk = -m.D / 2, m.D / 2

    frente = _solid("frente", [front, band])
    cuerpo = _solid("cuerpo", [back, plinth])
    # La base pasa por debajo del frente: se le descuenta para que apoye limpio.
    _minus(cuerpo, frente, keep=True)

    # La cavidad sigue a la carcasa: mismos redondeos menos la pared, y el mismo
    # angostamiento hacia arriba (sin eso la pared se perfora en el techo).
    cavity = m.box("cavity", -m.W / 2 + t, m.W / 2 - t, yf + CAVITY_FRONT, yk - t,
                   m.Z0 + t, m.Z1 - t,
                   m.edge_radius(8, 20 - t, 16 - t, 2, 16 - t, 1.5), segments=10)
    m.bake(cavity)
    m.taper(cavity)
    _minus(frente, cavity, keep=True)
    _minus(cuerpo, cavity)

    # La ventana: del piso del hueco del bisel a la cavidad, del tamaño del vidrio.
    g = m.GLASS
    _minus(frente, m.rrect_y("window", g["w"], g["h"], g["r"], 0, g["z"], yf + 4, yf + CAVITY_FRONT + 1))

    bezel.name = "bisel"
    parts = [frente, cuerpo, bezel]
    for p in parts:
        for v in p.data.vertices:
            v.co *= scale
        p.data.update()
    bpy.data.objects.remove(rig)
    return parts
