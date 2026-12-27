# Estándar de interfaz del shell

Las pantallas de configuración (Cerebro, Ajustes, misMEM) comparten una sola forma. La referencia es **Cerebro → Modelos** (`apps/shell/src/components/kernel/ModelsPanel.tsx`), y las piezas viven en `apps/shell/src/components/ui/panel.tsx`. Si una pantalla necesita algo que esas piezas no cubren, se agrega ahí y no en la pantalla.

## Estructura

| Pieza | Para qué |
|---|---|
| `Page` | Cabecera de la pantalla: título `text-base font-medium text-ink`, descripción `text-xs text-ink-muted`. A la derecha van `status` ("Guardado") y `actions`. Los grupos van debajo, separados 24px. |
| `Group` | Etiqueta chica (`text-2xs uppercase tracking-wide text-ink-faint`) encima de una tarjeta (`CARD`: `rounded-xl border border-edge bg-surface-raised`, filas con `divide-y divide-edge`). `hint` es la letra chica de debajo. |
| `MetricGrid`, `MetricCell` | Datos sueltos (título + valor, sin control) en rejilla, separados por líneas finas: sin cajas ni fondo. `METRIC_CELL_EDGES` para celdas con otra forma. |
| `Row` | Una fila: nombre (`text-sm text-ink`) y descripción (`text-xs text-ink-muted`) a la izquierda, control a la derecha. `px-4 py-3`. |
| `RadioRow` | Opción de un grupo excluyente, con el radio visible. El `Group` lleva `role="radiogroup"`. |
| `Stepper` | Números con rango: − valor +. |
| `Button` | `primary` (sólido invertido), `secondary` (borde), `ghost` (sin fondo) y `danger`. Tamaño `sm` en cabeceras y filas, `md` para acciones sueltas. |
| `Select`, `Switch` | `components/ui/`. Nunca `<select>` ni `<input type="checkbox">` nativos. |
| `notify`, `confirmAction`, `promptText` | `app/notify.ts`. Nunca `alert`, `confirm` ni `prompt`. |

Reglas:
- **Sin contenedores anidados.** Dentro de un contenedor no hay tarjetas: sólo divisorias. Un contenedor que aloja grupos pide `flat` con `GroupStyleContext` (`ui/groupStyle.ts`): lo hacen Ajustes y toda la sección del Cerebro (`BrainViews`, `CustomizePanel`).
- **Una sola jerarquía.** Página, grupo y fila. Nada de títulos dentro de títulos, ni de MAYÚSCULAS con icono de color para una sección y texto normal para la siguiente.
- **Los iconos son opcionales.** Si se usan, van en `text-ink-muted` y a 16px. Nunca en color fijo (`text-indigo-300`), porque en tema claro desaparecen.
- **El color es para estados.** Error en rojo, conectado en verde. Los conteos y badges son neutros (`bg-field text-ink-muted`).
- **Pasar el ratón pesa menos que estar elegido.** Hover `hover:bg-edge/50`; lo elegido en la navegación (barra, secciones de Ajustes, `Segmented`, ventanas del editor) es una tecla: `keycap` con `border`, y lo no elegido `border border-transparent` para que el texto no se mueva. En otras listas, seleccionado sigue siendo `bg-edge`. No hay que usar `bg-field` para el hover de listas o navegación: en el tema claro de Daimon `--color-field` es un gris sólido más oscuro que `--color-edge`, y la fila bajo el ratón parecía la seleccionada.
- **Los datos no se cortan.** Si un valor no entra, salta de línea. Si se trunca, lleva el valor completo en `title`.

## Color

Sólo tokens del tema (`src/index.css`): `bg-surface`, `bg-surface-raised`, `bg-field`, `bg-edge`, `border-edge`, `border-composer-border`, `text-ink`, `text-ink-soft`, `text-ink-muted`, `text-ink-faint`. Prohibido `bg-white/*`, `text-white`, `zinc-*` y hex sueltos: en tema claro son blanco sobre blanco. Todo se revisa en claro **y** en oscuro, y en **Auro** (el skin de la empresa: fondo menta, tinta verde bosque, lima para lo elegido). Qué tema es claro lo dice `isLightTheme` en `app/themes.ts`: un CSS que dependa de "es claro" tiene que cubrirlos a todos (lo ata `themes.universe.test.ts`).

## Tipografía

Una sola escala, definida en `@theme` (`index.css`). No se escriben tamaños a mano (`text-[11px]`): si falta un paso, se discute acá.

| Clase | Tamaño | Para qué |
|---|---|---|
| `text-2xs` | 11px | chips, contadores, rótulos en mayúscula |
| `text-xs` | 13px | listas, barra lateral, controles, descripciones |
| `text-sm` | 14px | texto de lectura, nombres de fila |
| `text-base` | 16px | títulos de página |

## Movimiento

Sale de los bloques de [bencho.dev](https://bencho.dev) (MIT, © 2026 Lorenzo Cabra):

- **Todo botón responde.** Regla global en `index.css` (capa base): cualquier `button` encoge a 0.98 al pulsar. Es sutil porque también la reciben filas a todo el ancho.
- **Letra de los botones.** En negrita (`font-semibold`), en las dos apps, para que se lean como botones; al lado de un campo van centrados (`items-center`). La fila que agrega algo nuevo («+ Conectar», «Crear rama nueva») va en `--color-repo-title`.
- **Pulsar (`press`, `index.css`).** Todo botón lleva `press`: encoge a 0.94 en 110ms y vuelve en 340ms con `cubic-bezier(0.22, 1, 0.36, 1)`. Sin rebote: un rebote que se pasa del tamaño hace temblar las esquinas y abarata el control (*Create menu*).
- **Abrir un panel.** Un solo movimiento de 480ms con la misma curva. Las filas entran escalonadas (70 + i·38 ms). El resaltado viaja entre opciones como una sola forma, no se apaga en una y se enciende en la otra (*Create menu*, que usa `Select`).
- **Teclas (`keycap`, `index.css`).** Lo elegido se levanta como una tecla: un tono más claro que la barra, borde fino y sombra baja; al apretarla baja un píxel (*Sidebar collapse*). En los temas oscuros se aclara apenas (`--keycap-lift`); en Auro es lima. El botón de parar la respuesta también es una tecla, sin rojo (y en Auro no toma el lima: no es una selección).
- **Fuentes de un skin.** Un tema que trae su propia tipografía (Auro) la precarga al abrir el selector de tema (`app/themeFonts.ts`): en WebKitGTK cargarla en el clic congelaba la app ~600 ms.
- **Interruptores.** Un muelle que persigue al thumb (*Liquid toggle*, que usa `Switch`).
- **Menos movimiento.** Con `prefers-reduced-motion` no hay animación. `press` lo respeta solo; en framer-motion se usa `useReducedMotion`.

## Una pieza por familia

Los componentes que hacen lo mismo usan la misma pieza, con el mismo movimiento. Si una pantalla tiene su propia versión de algo que ya está aquí, es un error del estándar.

| Familia | Pieza | Bloque de bencho.dev |
|---|---|---|
| Menús y popovers (el `+`, el modelo, el historial, las sesiones, el menú de usuario…) | `ui/Popover.tsx` + `ui/Menu.tsx` | Create menu |
| Desplegables de formulario | `ui/Select.tsx` | Create menu |
| Interruptores | `ui/Switch.tsx` | Liquid toggle |
| Selectores segmentados y pestañas (Chat/Work, pestañas de misMEM…) | `ui/Segmented.tsx` | indicador único que se desliza |
| Modales y hojas (Ajustes, asistencia, radar…) | `ui/Modal.tsx` | la apertura en un solo movimiento de Create menu |
| Acciones destructivas en un botón | `ui/ConfirmButton.tsx` | Inline confirm: el botón es su propio diálogo, con deshacer |
| Botones cuyo texto cambia con el estado | `ui/StateButton.tsx` | Notify: crece hasta el ancho de su nueva etiqueta |
| Buscadores | `ui/SearchField.tsx` (teléfono: `apps/mobile/src/components/SearchField.tsx`) | El del desplegable de modelos: caja sólida `bg-field`, sin borde, con la lupa adentro |
| Carga | `ui/Spinner.tsx` | Progress ticks |
| Punto de estado de un servicio (verde, rojo, ámbar, gris si no está configurado) | `ui/StatusDot.tsx` | — |
| Avisos y confirmación sin botón de origen | `app/notify.ts` | — |
| Barra lateral plegable (riel de íconos) | `components/shell/rail.ts` + `FoldLabel`/`RailDivider` en `SidebarPrimitives.tsx` | Sidebar collapse |
