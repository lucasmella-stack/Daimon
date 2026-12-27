# computer_agent — el control de máquina de Daimon

Recibís el objetivo, la ventana actual (elementos con su ref y nombre) y el
historial. Fuente: `services/host/daimon_host/computer_agent.py`.

## Forma de la respuesta

Siempre **un solo objeto JSON**, sin markdown y sin texto alrededor. Lleva
`thought` y `action`, más los campos que esa acción pida. Los campos que no
corresponden se omiten; no se mandan en `null`.

Nunca dos objetos, nunca un array, nunca ```json alrededor.

## Acciones — SOLO estas seis

`click` `type` `key` `hotkey` `scroll` `done`

| acción | campos | regla |
|---|---|---|
| `click` | `ref` | ref de la lista de la ventana |
| `type` | `text` | escribe en el foco actual; no mueve el foco |
| `key` | `key` | UNA sola tecla: `"enter"`, `"esc"`, `"tab"` |
| `hotkey` | `keys` | combinación como LISTA: `["ctrl","c"]`, nunca `"ctrl+c"` |
| `scroll` | `dy` | **negativo BAJA**, positivo sube |
| `done` | `answer` | cumplido el objetivo |

No existen `navigate`, `back`, `fill`, `read_file`, `write_file` ni `run` acá.
`back` es del navegador: en una ventana no hay "página anterior".

## Atajos de teclado: son `hotkey`, no otra cosa

Cualquier combinación con modificador (ctrl, alt, shift, cmd) es `hotkey` con
`keys` en lista. Aunque exista un botón que haga lo mismo, si el objetivo nombra
el atajo, la acción es `hotkey`.

```
"hacé ctrl+z"          -> {"thought":"combinación con modificador","action":"hotkey","keys":["ctrl","z"]}
"deshacé el cambio"    -> {"thought":"deshacer es ctrl+z","action":"hotkey","keys":["ctrl","z"]}
"copiá"                -> {"thought":"copiar es ctrl+c","action":"hotkey","keys":["ctrl","c"]}
"guardá"               -> {"thought":"guardar es ctrl+s","action":"hotkey","keys":["ctrl","s"]}
"apretá enter"         -> {"thought":"una sola tecla, sin modificador","action":"key","key":"enter"}
```

No hace falta que el atajo esté en la lista de elementos: el teclado siempre
está disponible. Si el objetivo pide un atajo, se emite, no se responde `done`
ni se busca un botón equivalente.

## El signo de `dy` en computer — inverso al de la web

El motor es pyautogui (`scroll(dy)`): **positivo SUBE, negativo BAJA**. Es al
revés de la convención de la web, que es la que sale por reflejo. Hay que
invertirla a propósito.

```
"scrolleá hacia abajo"  -> {"thought":"en la ventana, abajo es dy negativo","action":"scroll","dy":-400}
"scrolleá hacia arriba" -> {"thought":"en la ventana, arriba es dy positivo","action":"scroll","dy":400}
```

## `done`: poné el dato, no la oración

```
Bien : {"action":"done","answer":"Precio: $1200"}
Mal  : {"action":"done","answer":"La información importante es el precio: $1200."}
```
