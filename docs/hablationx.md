# Hablationx en Daimon: interfaz de computadora en vivo

Framework propio, inspirado en la interfaz de computadora en vivo de ChatGPT (diciembre 2026) y
adaptado a la arquitectura local-first de Daimon. Vive en `services/host/daimon_host/hablationx/`
y se expone por HTTP/SSE en el host de Python (`/v1/hablationx/*`), detrás de host-rs. El
cliente tipado está en `packages/core/src/hablationx.ts`; lo usan el átomo (`useHablationx`), el modo
«compu» del chat (`useHablationxChat` + `ComputerPanel`), el acompañante (`/v1/computer/runs`) y el
Equipo (`follow.run_unattended`).

## Qué hace distinto al agente de computadora anterior

| Pieza | Agente anterior (`computer_agent`) | Hablationx (`hablationx/`) |
|---|---|---|
| Pantalla | una captura por paso | captura continua en su tarea; el modelo siempre recibe el **último** cuadro (los viejos se descartan) |
| Modelo | un JSON por turno | streaming SSE real: texto y llamadas a herramientas se ejecutan **apenas llegan** |
| Acciones | secuenciales, bloquean el turno | el gestor de gestos corre en paralelo al stream del modelo; el turno siguiente ya ve la pantalla cambiada |
| Persona | un pedido por corrida | puede escribir o hablar en cualquier momento; la instrucción nueva **cancela** el turno en curso y tiene prioridad |
| Voz | dictado aparte | PCM 16 kHz mono por `POST /audio`; VAD por energía con un umbral que baja al ruido del cuarto (micrófono bajo) + final con el `whisper-server` local (:8001) |
| Overlay | sólo la estela para señalar | texto, globos, puntero, círculos, rectángulos, flechas y marcas por línea JSON (`helpers/hablationx_overlay.py`) |
| Permisos | confirmación por paso sensible | política allow/ask/refuse en vivo, rechazo de escritura en campos de contraseña cuando la accesibilidad lo informa, confirmación con timeout y sin respuesta = no; los atajos de todo el escritorio (super+…, ctrl+alt+…, alt+F4, ctrl+q) preguntan en «planear y actuar» |
| Auditabilidad | eventos propios | ledger de evidencia con id SHA-256 del JSON canónico (adaptado de Craft Anything) |
| Portales | una sesión de portal por captura | un solo ayudante (`helpers/hablationx_portal.py`) con pipelines de GStreamer persistentes + manos por el mismo pipe |

## Arquitectura

```
Shell / voz / cliente
        │ HTTP + SSE (host-rs → host-python :8082)
        ▼
routes.py  ── HablationxManager (manager.py) ──► HablationxSession (session.py)
                                                   │
           ┌───────────────────────────────────────┼──────────────────────────┐
           ▼                                       ▼                          ▼
   _perceive_loop (session.py)          _model_turn (session.py)      StreamingEar (audio.py)
   capture.py / PortalStream            model.py (OpenAICompatModel)  VAD + Whisper :8001
   captura continua                     streaming tool calls
           │                                       │
           │                                       ▼
           │                        ActionPlayer (input.py)
           │                        política + confirmación + ritmo + evidencia
           ▼                                       ▼
  helpers/hablationx_portal.py         PortalStream (mismo pipe) / pyautogui
  portal RemoteDesktop + ScreenCast    overlay.py → helpers/hablationx_overlay.py (GTK3)
```

`support.py` agrupa configuración, bus de eventos y métricas; `manager.py` el ciclo de vida de
sesiones y la elección de infraestructura; `routes.py` queda como capa HTTP delgada.

### Piezas copiadas/adaptadas de Craft Anything

- `evidence.py`: `canonical_json`, `sha256_hex`, `Confidence`, `Authority`, `Limitation`,
  `EvidenceRecord` y `EvidenceLedger`, portados de `crates/evidence/src/` (MIT OR Apache-2.0).
  Cada gesto queda sellado con el SHA-256 de su contenido; editarlo después se detecta.
- `policy.py`: el patrón allow/ask/refuse por tipo de acción de `core_action_approve`, adaptado
  a las herramientas de Hablationx y combinado con el clasificador de sensibilidad y la guarda de
  contraseñas que ya tenía Daimon (`computer_policy._SENSITIVE`).
- Ver `NOTICE.md` para la atribución completa.

## API HTTP

Todas las rutas cuelgan de `/v1/hablationx` y quedan detrás de la auth del host igual que el
resto de `/v1/*` (el `Host` que no sea localhost/loopback necesita `X-Daimon-Key`).

- `GET /health` → `{ok, framework, active_sessions}`.
- `POST /sessions` (201) → `{session_id, config}`. Cuerpo JSON obligatorio (mínimo `{}`):
  `{goal?, model_speed: "default"|"fastest", action_speed: "deliberate"|"balanced"|"fast", level: "confirm_each"|"plan_then_act"|"act_silently", max_fps, max_width, jpeg_quality, max_turns}`.
  Valores fuera de enum dan 422. Hay una sola sesión activa a la vez: abrir otra cierra la
  anterior (motivo `replaced`) y espera su limpieza; la última gana. Antes daba 409, y una sesión
  huérfana tras el permiso del portal dejaba todo pedido en 409 para siempre.
- `GET /sessions/{id}` → `{session_id, state, stopped, config, frame, metrics, source_errors}`.
  404 si no existe.
- `GET /sessions/{id}/events` → SSE; primero el historial y después en vivo. Termina con
  `session.closed`. El SSE no lleva JPEGs: los cuadros salen como metadatos (`kind: "frame"`).
- `GET /sessions/{id}/frame` → último JPEG de la pantalla primaria con headers
  `X-Frame-Ts`, `X-Frame-Digest`, `X-Image-Size`; 404 si todavía no hay cuadros.
- `POST /sessions/{id}/say` (202) `{text, interrupt?}` → instrucción nueva; con `interrupt`
  (default) cancela el turno en curso.
- `POST /sessions/{id}/audio` (202) `{pcm_b64, sample_rate?}` → trozo PCM16 mono; 400 base64
  inválido, 413 si supera 8 MiB. El oído emite `listening` y, al callarse, `heard` (que entra
  como instrucción con prioridad). En la sesión no pide parciales a Whisper: nadie los mostraba y
  le armaban una cola que tapaba la frase final. La frase final va con `audio_ctx` a su medida
  (3 s de audio: 0,65 s en vez de 3,3 s).
- `POST /sessions/{id}/confirm` `{ok, id?}` → responde la tarjeta de confirmación abierta;
  409 si no hay nada esperando.
- `POST /sessions/{id}/speed` `{model_speed?, action_speed?}` → `fastest` sube la captura y
  fija temperatura 0; la velocidad de acción escala el deslizamiento del cursor y las pausas.
- `POST /sessions/{id}/interrupt` → la persona toma el control: corta el turno sin cambiar de
  pedido; devuelve `{ok, interrupted}` (`interrupted` indica si había un turno activo).
- `POST /sessions/{id}/overlay/clear` → limpia marcas, puntero y globos.
- `GET /sessions/{id}/metrics` → FPS, captura (p50/p95), TTFT y duración del modelo
  (p50/p95), gestos por estado y latencias, cuadros descartados mientras el modelo estaba ocupado.
- `GET /sessions/{id}/evidence` → `{records: [...]}` con todos los registros de evidencia.
- `POST /sessions/{id}/stop` → `{stopped: true}`; cierra sesión, fuente y overlay en segundo
  plano y emite `session.closed` al terminar la limpieza.

### Eventos SSE

`state`, `frame`, `user.text`, `interrupted`, `turn.start`, `turn.end`, `turn.cancelled`,
`assistant.delta`, `assistant.message`, `tool.call`, `action.start`, `action.cancelled`,
`action.done`, `cursor`, `refused`, `confirm`, `confirm.expired`, `confirm.cancelled`,
`annotation`, `said`, `done`, `ask`, `evidence`, `overlay.cleared`, `error`, `model.error`,
`source.error`, `limit`, `config`, `heard.partial`, `heard`, `listening`, `session.closed`.

## Camino rápido: lo mapeado no pasa por la pantalla

Híbrido, como un bot que sigue un flujo y usa la IA de respaldo. Lo que está mapeado se hace
directo; el modelo con la pantalla queda para lo que no lo está.

- **Apps** (`hablationx/apps.py`): el mapa son los lanzadores `.desktop` del escritorio, con los nombres en
  castellano de las traducciones del sistema (`locale-langpack`) y algunos alias («chrome» → Chromium). Un
  pedido que es sólo «abrí X» con una app clara se abre con `gio launch` (por la ruta del lanzador) sin llamar al modelo (0,32 s medido
  con la calculadora); si el nombre le sirve a varias, no hay tal app o el pedido trae algo más («abrí Chrome
  y buscá…»), sigue al modelo, que tiene `open`. Los lanzadores señuelo de snap (`Exec=/usr/bin/false`) y los
  ocultos no cuentan.
- **Sitios** (`SITES`, `site_url`): «entrá a YouTube», «andá a Gmail» o una dirección dictada
  («lanacion.com.ar») se abren en el navegador con `gio open`, salvo que haya una app instalada que se llame
  exactamente así. Medido el 19/12: 1,1 s de la voz a la página.
- **Búsquedas** (`SEARCHES`, `search_parts`): «buscá gatos en YouTube» o «entrá a YouTube y buscá música para
  programar» van directo a la página de resultados (YouTube, Google, Wikipedia, Mercado Libre…), 1,2 s.
  Si el navegador falla se dice como error; si todavía no contestó, «Pedí buscar…», nunca «Busqué».
- **Perfiles del navegador**: «en la sesión Trabajo de Chrome», «con mi perfil Trabajo» abre con ese perfil
  (`--profile-directory`), leído por nombre del «Local State» de Chromium o Chrome (sólo nombres y carpetas).
  Si el perfil no existe, el pedido sigue al modelo. «en Chrome» sin perfil es el navegador de siempre.
- **Lo que no entra por el camino rápido** va al modelo, que tiene `open(app, search, profile)`: buscar en un
  sitio con un perfil es una sola acción. Un perfil que no existe vuelve como error con los que hay; antes
  (19/12) el modelo daba 14 vueltas eligiendo el perfil con clics.
- **Botones**: la ventana activa en números por accesibilidad (`marks.py`, ver «Pantalla en números»).
- Pendiente: el mapa de la pantalla por cuadrantes y un modelo chico para lo que la accesibilidad no ve
  («hablationx-mapa-de-pantalla»).

## Herramientas del modelo

`click`, `move` (mover sin clic), `open` (abrir una app por su nombre, o un sitio o una dirección en el navegador), `drag`, `type`, `key`, `scroll`,
`annotate`, `say`, `done`, `ask`, `look`. Las
coordenadas van en píxeles de la imagen recibida; `protocol.map_point` las traduce al escritorio usando el
origen y el tamaño de cada pantalla. `scroll.dy` positivo es hacia abajo. Varias herramientas
en un mismo turno se ejecutan en orden, mientras el stream sigue llegando.

Si el modelo manda una herramienta sin argumentos, se reenvía como `{}` (un `""` hacía que el
proveedor contestara 400), y un `say` vacío dice el texto del turno. Un turno que sólo trae texto,
sin `say`, también se dice en la capa.

### Pantalla en números (`marks.py`)

Si la ventana activa da su lista de controles por accesibilidad (AT-SPI) y se le puede creer, el
modelo recibe esa lista numerada en texto en vez de la captura: nombre, estado (seleccionado,
marcado, apretado, abierto) y el punto en píxeles de la imagen, así que `click` no cambia. Medido
con Muse Ember el 17/12: 2,1–3,4 s por turno con la captura, 0,6–1,3 s con la lista. Se usa sólo
si la ventana tiene caja fuera de (0,0) (las apps nativas de Wayland dan coordenadas relativas),
ocupa un cuarto de su pantalla y trae al menos 5 controles con nombre; si no, va la captura. Con
`look` el modelo pide la captura cuando la lista no alcanza. `SessionConfig.marks` lo apaga.
Firefox y Chromium en snap no dan nada (AppArmor bloquea la lectura) ni Electron tampoco.

## Oído

El micrófono va con cancelación de eco y supresión de ruido, sin control de ganancia, como el dictado.
`StreamingEar` (`audio.py`) junta una frase por energía: el umbral fijo es 0,012, pero baja al piso del
cuarto × 1,6 (nunca menos de 0,0045) si el ruido medido es más bajo, para que un micrófono al 16 % se oiga
sin tocar el volumen. Lo que llega fuerte (pico ≥ 0,03) necesita además «forma de voz» para ir a Whisper; lo
bajo no, porque a ese volumen el filtro tiraba la voz (19/12). Un pedido termina con 1,2 s de silencio (con menos, una pausa para pensar lo partía); mientras Daimon
trabaja bastan 0,65 s, para que «cortá» llegue rápido. El registro del host anota cada acción (herramienta,
resultado y tiempo, sin lo dicho) y el motivo de cada cierre.

## Cortar

- Por voz, si la frase entera es la orden: «cortá», «cortala», «basta», «frená» o «stop», con
  relleno («listo, cortá», «Daimon, cortala»), o «pará» sola. También como la devuelve Whisper:
  en infinitivo o con -d («cortar», «cortad», «frenar»), con una letra cambiada («Brena», «Masta»)
  y «Daimon» mal oído («Deimos», «Taiman»). A cambio, una palabra sola a una letra de una orden
  («corto», «pasta») también corta: cortar de más es barato. «ya, listo», «para eso» o «bueno,
  listo» no cortan. Una frase con algo más («cortá el párrafo de arriba») es un pedido para el
  modelo (`hablationx/phrases.py`).
- Con una confirmación abierta, «sí», «dale» o «hacelo» confirman y «no» o «cancelá» rechazan.
- Lo que Whisper inventa con silencio («Subtítulos realizados por…», palabras en loop) se descarta
  con la misma lista de `packages/core/src/transcript.ts`; una prueba compara las dos.
- Con el mouse: la capa sube una guardia recién cuando la persona habla por primera vez (al tocar
  el átomo la mano sigue con el mouse y cortaba antes de que dijera nada). Desde ahí, moverlo o
  hacer clic cierra la sesión (motivo `user`). Durante los gestos de Daimon la guardia se baja, y
  vuelve a mirar la actividad recién 0,8 s después de subir (`ACTIVITY_MARGIN_S`): GNOME anota
  la tecla de Daimon hasta 0,4 s tarde y la tomaba como de la persona.
  El origen del movimiento sale del primer evento de la capa, no de la posición que ve XWayland.
- Si se muere el ayudante de la capa, la sesión se cierra con motivo `overlay`: sin guardia, el
  mouse ya no cortaría. El shell avisa «Se cerró el cursor de Daimon».
- Si el shell se va del canal de eventos (se cerró la pantallita o se cortó la conexión) y no queda
  nadie escuchando, la sesión se cierra con motivo `detached`.

## Cómo se usa

Cliente Python (usa la puerta `host-rs` :8180 y manda la clave si está configurada):

```python
import json, os
import httpx

base = os.environ.get("DAIMON_URL", "http://127.0.0.1:8180") + "/v1/hablationx"
headers = {}
if key := os.environ.get("DAIMON_API_KEY"):
    headers["X-Daimon-Key"] = key
with httpx.Client(headers=headers) as client:
    session = client.post(f"{base}/sessions", json={"goal": "abrí la calculadora y sumá 2+2"}).json()
    sid = session["session_id"]
    with client.stream("GET", f"{base}/sessions/{sid}/events", timeout=None) as stream:
        for line in stream.iter_lines():
            if line.startswith("data:"):
                event = json.loads(line[5:])
                print(event["kind"], event.get("text") or event.get("description") or "")
```

Cliente TypeScript (`@daimon/core`): `createHablationxClient({ baseUrl, headers, fetch })`
expone `create`, `status`, `events`, `say`, `audio`, `confirm`, `speed`, `interrupt`,
`clearOverlay`, `stop`, `frame` (trae el JPEG como `Blob` con las cabeceras del host) y
`frameUrl` (sólo sirve sin clave, mismo origen/loopback).

El shell lo usa desde la pantallita del acompañante (`apps/shell/src/hooks/useHablationx.ts`):
el átomo (`ScreenSideButtons`) abre la sesión con el color de ojos y el nivel de actuar, el
micrófono manda PCM16 16 kHz mono a `/audio` (`voice/hablationxMic.ts`), la tarjeta de
confirmación contesta por `/confirm`, y con `session.closed` el átomo se apaga (con motivo
`source`, `overlay` o `replaced`, avisa qué se cortó; el tope de turnos llega como `limit` y se muestra sin cerrar). Abrir tiene un plazo de 20 s, y los `error` y
`model.error` del turno se muestran. El modo «compu» del chat muestra la vista previa (`/frame`,
cada 600 ms). Faltan los atajos de teclado a `/interrupt`.

## Cómo probar

```bash
cd services/host
uv run pytest tests/test_hablationx_*.py
uv run ruff check daimon_host/hablationx daimon_host/helpers/hablationx_*.py tests/test_hablationx_*.py
uv run ruff format --check daimon_host/hablationx
```

En una máquina con Linux/XWayland, el flujo real se prueba levantando Daimon con
`scripts/daimon up` y abriendo una sesión contra `http://127.0.0.1:8180/v1/hablationx`; la
primera vez el portal pide permiso de pantalla y control remoto. Para desactivar el overlay en
pruebas: `DAIMON_HABLATIONX_OVERLAY=0`.

## Límites conocidos

- El portal de Linux pide el permiso la primera vez y reutiliza el token de las manos de Daimon
  (`~/.config/daimon/remote-desktop.token`). Sin permiso o sin PyGObject/GStreamer, cae a
  captura con `mss`/PIL y manos con `pyautogui`; ambas dependencias están en el extra
  `computer` de `pyproject.toml` (no en `workbench`), así que en una instalación que no lo tenga
  la sesión sigue en modo texto/mirar y emite `source.error`.
- Si el ayudante del portal se muere, la fuente emite `source.error` y la sesión se cierra con
  motivo `source`: sin ver ni actuar no sigue abierta. Tocar el átomo de nuevo abre un portal nuevo.
- El overlay GTK usa el mismo truco XWayland de la estela; necesita `DISPLAY` (X11/XWayland). Si
  no hay display, es no-op.
- La detección de campos de contraseña y de controles sensibles depende de la accesibilidad del
  sistema (AT-SPI en Linux, UIA en Windows). Si una app no la expone, esas guardas no pueden ver
  el foco ni el control bajo el puntero.
- La transcripción parcial con Whisper tiene latencia de ~0.3–1 s según la máquina; el texto
  final es el que dispara la instrucción.
- El modelo tiene que aceptar imágenes en `/chat/completions` (el modelo de visión local o una
  conexión de nube elegida en Modelos). Si no, va a responder sin ver la pantalla.
- El «arreglá esto» de la pantallita (`/v1/computer/runs`) y el modo «compu» del chat también son
  sesiones de Hablationx, con el mismo gestor: abrir una cierra la anterior («el último que abre
  manda»; la cerrada recibe `session.closed` con motivo `replaced` y lo dice). La pantallita no
  abre una segunda corrida propia mientras la primera sigue (409). El `computer:control` del kernel
  (el Equipo) también: `follow.run_unattended`, sin nadie mirando, contesta que no a lo que pide
  permiso, y si la sesión se corta desde afuera (mouse, otra entrada, tiempo) la tarea queda fallada. El agente anterior (`computer_agent`) se sacó.
- En Wayland, si el portal no abre, la sesión no arranca (503 con el motivo): la captura de
  respaldo (`mss`) sólo existe fuera de Wayland y si está instalada.

## No verificado en ejecución real

- El portal real (diálogo de permiso, pipelines PipeWire/GStreamer y órdenes de input por el
  pipe) se verificó con un ayudante falso y compilación/import de GStreamer, no contra un
  escritorio vivo en esta sesión.
- El overlay GTK se verificó dibujando con Cairo en un surface (incluido alpha) y con un
  ayudante falso por pipe; no se abrió una ventana real sobre XWayland.
- `WhisperTranscriber` no se probó contra el `whisper-server` real en esta pasada (sí con
  transcritor falso y tests de VAD/cancelación).
- El modelo de visión real no se probó de punta a punta porque los servicios de Daimon estaban
  caídos durante la sesión; el streaming OpenAI se verificó con `httpx.MockTransport`.
