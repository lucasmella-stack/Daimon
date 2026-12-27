# avatar-render

El monitor de daimon en 3D, hecho con Blender a partir de la lámina
`retro-futurist/daimon-pantallanueva-modelo.png`. De acá salen tres cosas:

- **La hoja de ángulos que usa la app** (`apps/shell/public/retro/monitor-atlas.webp` y
  `apps/shell/src/components/avatar/monitorFrames.ts`). La carcasa se renderiza una vez
  en 37 ángulos, de −36° a 36° cada 2°. En la app los ojos se dibujan en vivo encima del
  vidrio: ver `MonitorAvatar.tsx`.
- **El master del ícono** (`apps/desktop/src-tauri/icons/app-icon-1024.png`), del que
  `scripts/build-icons.py` saca todos los íconos (escritorio, PWA y favicon),
  y el logo de la barra de cada personaje
  (`apps/shell/public/retro/logo-{daimon,marvin,ada}-256.webp`, el que usa `BrandMark`).
- **Las piezas de la carcasa en STL**, en milímetros.

No hay `.blend` versionado: el modelo es el código de `monitor_model.py`.

## Regenerar

Hace falta Blender 5.x (`sudo snap install blender --classic`) y Pillow con numpy en el
Python del sistema.

```bash
# Vistas para comparar contra la lámina: frente, lado, espalda y 3/4
blender -b -P tools/avatar-render/render.py -- views --out /tmp/views --res 400 --samples 32

# Hoja de ángulos de la app. Muchas muestras: con pocas, el filtro de ruido deja cada
# cuadro un poco distinto y la carcasa titila al girar (unos 10 min en CPU).
blender -b -P tools/avatar-render/render.py -- sheet --out /tmp/frames --res 512 --samples 256
python3 tools/avatar-render/build_sheet.py /tmp/frames --cell 320

# Ícono, logo y favicon
blender -b -P tools/avatar-render/render.py -- icon --out /tmp/icon --res 1024 --samples 128
python3 tools/avatar-render/build_icon.py /tmp/icon
python3 scripts/build-icons.py            # escritorio y PWA desde ese master
python3 scripts/build-icons.py --check    # compara el dibujo de cada ícono con el master

# Carcasa en STL (mm)
blender -b -P tools/avatar-render/render.py -- stl --out /tmp/stl
```

## Colores de carcasa

La carcasa se elige en Ajustes → Apariencia. Cada color es su propia hoja de ángulos
(`monitor-atlas-<color>.webp`) y sus tres logos de la barra (`logo-<ojos>-<color>-256.webp`),
renderizados con los tonos de `palette.py`. La crema es la de siempre y conserva los
nombres sin sufijo; el ícono de la app es siempre crema. Los ojos no cambian: el vidrio
es negro en todas.

```bash
# Una carcasa: su hoja (misma grilla que la crema, no toca monitorFrames.ts) y sus logos
blender -b -P tools/avatar-render/render.py -- sheet --out /tmp/rosa --res 512 --samples 256 --color rosa
python3 tools/avatar-render/build_sheet.py /tmp/rosa --color rosa
blender -b -P tools/avatar-render/render.py -- icon --out /tmp/rosa-icon --res 1024 --samples 128 --color rosa
python3 tools/avatar-render/build_icon.py /tmp/rosa-icon --color rosa
```

Para sumar un color: agregarlo a `palette.py` y, con el mismo identificador y en el mismo
orden, a `apps/shell/src/components/avatar/shells.ts` (ahí van el nombre y la muestra del
selector). `renderSync.test.ts` falla si las listas divergen y `assets.test.ts`, si falta
la hoja o un logo. Si cambia la geometría del monitor hay que volver a renderizar todas.

## Imprimirlo

`stl` exporta las piezas macizas, como se renderizan. Para un daimon de escritorio con
una pantalla adentro está `print` (`printable.py`): la carcasa hueca, con la ventana del
vidrio abierta, partida por la junta del costado en `frente.stl` y `cuerpo.stl`, más
`bisel.stl` (el marco oscuro, para otro color). Las rejillas, el parlante y los puertos
quedan pasantes. `print.json` dice la medida de cada pieza y cuántas aristas abiertas
tiene (tiene que dar 0).

```bash
blender -b -P tools/avatar-render/render.py -- print --out /tmp/print --scale 0.95 --wall 2.8
```

`--scale` se elige por la pantalla: el vidrio mide 70 × 51,2 mm a escala 1, casi 4:3. Con
un panel de 3,2" 320×240 (área activa 64,8 × 48,6) va 0,95, que deja el alto justo. Con
uno de 2,8" (57,6 × 43,2) va 0,84. `--wall` es la pared ya escalada; arriba de los
costados queda algo más fina (1,5 mm con 2,8) porque la carcasa se angosta.

No trae los soportes de la pantalla ni el encastre entre las dos mitades: dependen del
módulo que se use.

Si se cambia el vidrio (medida o posición), hay que volver a generar la hoja **y** el
ícono. Los ojos se proyectan con las esquinas del vidrio que exporta cada render.

## Medidas (mm)

Se tomaron de las vistas FRONT, SIDE y BACK de la lámina, a unos 7,55 px por mm. Los
90 mm de ancho coinciden con la lámina de dimensiones. El frente mira a −Y, x crece a la
derecha del que mira de frente, z es la altura desde el piso.

| Pieza | Medida |
| --- | --- |
| Cuerpo | 90 ancho × 87 profundidad; de z 10 a z 100. Arriba de la franja se angosta: 83 de ancho en el techo |
| Base | tronco de pirámide, 86 × 83 arriba y 78 × 75 abajo, 10 alto |
| Tapa frontal | 30 de profundidad (la junta vertical del costado) |
| Franja inferior | de z 10 a z 27, sobresale 2,5 del frente |
| Vidrio | 70 × 51,2, radio 7, centro a z 63,4 |
| Bisel (taupe) | 75,4 × 56,5, radio 10, inclinado hacia el vidrio |
| Disquetera | 38,4 × 6,6 (ranura 33,6 × 3,4), centro x −1, z 20,5; corte vertical en x 4,4 |
| Botón | Ø 8 con agujero Ø 3,2, centro x 28,5, z 19,2 |
| Rejillas laterales | 6 ranuras de 1,2 × 12, paso 3; centro a 73 del frente, z 21 |
| Parlante (espalda) | 12 × 5 agujeros Ø 1,3, paso 3,65 × 3,45, centro z 42 |
| Panel de puertos | 44,4 × 10 rehundido, centro z 21 |
| USB-C | 8,9 × 3,2 en x 13,4 (a la izquierda de la foto de la espalda) |
| USB-A | 12 × 4,5 en x −2,6 |
| Jack 3,5 | anillo Ø 6, agujero Ø 3,5, en x −16,8 |
| Radios | techo: 16 adelante y 20 atrás, 16 a los costados; cantos verticales: 8 adelante y 16 atrás; abajo: 3–4 |

Los STL son el **exterior**: sólidos macizos que sirven de referencia de forma. Para
imprimir falta vaciar el interior, definir el espesor de pared y agregar los encastres
entre tapa, espalda y base.
