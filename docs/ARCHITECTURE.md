# Daimon — Arquitectura

Fuente de verdad técnica del proyecto. Describe lo que el código hace hoy
(escrito el 6/9/2026, puesto al día el 5/11/2026), medido leyéndolo. Los planes y
las especificaciones viejas no describen el estado actual.

---

## 1. Qué es Daimon y de qué está hecho

Daimon es un asistente local-first: corre en la máquina del usuario, contesta
con un modelo local y, si elegís Nube en el selector, con un modelo en la nube. El
monorepo mezcla tres cadenas de herramientas: pnpm (workspaces en `apps/*` y
`packages/*`), cargo (dos árboles Rust) y un venv de Python por servicio.

Los paquetes:

- **`apps/shell`** — la aplicación web (React + Vite + Tailwind). La UI de todo:
  chat, editor, memoria, proyectos, ajustes.
- **`apps/desktop`** — el envoltorio nativo Tauri 2 (0.1.1-beta.6). Empaqueta el
  `dist` del shell y agrega las teclas globales (Alt+Z/X/C, las únicas: van por el
  portal `GlobalShortcuts`; F2 y los atajos de adentro de la app —Alt+A, Alt+H— se
  retiraron el 15/10/2026. El Rust avisa cuáles aprobó el sistema con
  `daimon-shortcuts-state` y el comando `shortcuts_state`, Ajustes → Cómo te habla las
  muestra como "Alt+Z", y mientras una
  pregunta de "Daimon pregunta" está abierta, Alt+Z / Alt+X la contestan a ella:
  `app/shortcutCapture.ts`), webview hija para el navegador del
  editor, captura de pantalla y selector de carpeta. ~1.700 líneas de Rust.
  El Navegador va en una capa sobre la app (`linux_layers.rs`: Tauri en Linux repartía la ventana
  por la mitad e ignoraba la posición) y guarda sus datos en una carpeta propia, `navegador`,
  separada de la sesión de Daimon. Su menú «⋯» (`BrowserMenu.tsx`, `browser_menu.rs`) copia el
  enlace, saca y anota capturas, abre un HTML, cambia el viewport, muestra la terminal del servidor
  e importa, conserva o borra cookies. Como la webview tapa la app, se esconde con un menú o un
  diálogo abierto y queda su foto. Al importar, los valores van del host al lado nativo
  (`GET /v1/browser/cookies/values`, con la clave de aprobación): nunca pasan por el JavaScript.
  La ventana no tiene la barra del sistema (`decorations: false`, también las de sesión):
  la barra de arriba es de la app (`components/shell/WindowFrame.tsx`):
  ☰ (Nuevo, secciones, Ajustes, tema), mostrar u ocultar el costado y atrás/adelante entre vistas
  (`TitleBarControls`, puestos por la app con `TitleBarPortal`). Lo vacío mueve la ventana, el
  doble click la maximiza, y los bordes cambian el tamaño (`startResizeDragging`: sin
  decoraciones, en Wayland no hay otros). Con el costado oculto no queda riel de íconos.
  Señalar es la **estela** (18/10/2026, spec «senalar-con-estela»):
  Alt+C, el botón señalar o mantener Alt+Z prenden una capa que dibuja un trazo flúor
  detrás del mouse; lo que se dibuja con el botón apretado va marcado sobre la captura
  (`app/estela.ts`, `hooks/useEstela.ts`). La capa la dibuja un ayudante Python/GTK3 en
  XWayland con ventanas override-redirect, una por pantalla (`scripts/estela_overlay.py`,
  `estela.rs`): GNOME no las anima, no les da el teclado ni esconde las barras. La
  captura trae todas las pantallas compartidas con su lugar en el escritorio
  (`capture_screens`; el permiso vive en `screen-portal-2.token`). Ya no hay recuadro
  sobre la pantalla congelada.
- **`services/host`** — el host de Python (FastAPI): pipeline de chat, escalado,
  Agent Kernel, editor, proyectos, memoria, spores.
- **`services/host-rs`** — el host de Rust (axum): router determinista, cortex
  Bayesiano, editor/terminal y proxy inverso hacia Python. Suma sus crates
  en `crates/`: `daimon-router`,
  `daimon-cortex`, `daimon-creallucination`, `daimon-spore-core`,
  `daimon-sop`, `daimon-rust-tooling`, `daimon-cache`, `daimon-tools`, `daimon-traje`,
  `daimon-relay` (el cifrado y el cliente del relevo) y `daimon-relay-server` (el servidor).
- **`packages/core`** (`@daimon/core`) — lo que comparten el escritorio (`apps/shell`) y el
  teléfono (`apps/mobile`): los contratos con el host y sus clientes (bots, charlas, Código,
  proyectos), y reglas puras (diffs, modos, temas de la terminal, el ícono de «trabajando»). Sin
  React ni nada de una plataforma; el escritorio reexporta desde sus módulos de siempre.
- **`scripts/`** — el orquestador y todo lo operativo: arranque de servicios,
  servidor de voz, instalación de llama.cpp y
  empaquetado de las voces.
- **`corpora/`** — el conocimiento en texto de los módulos del Cerebro: 36
  corpus `.md` (~5.300 líneas) más `kernel.json`, que define el carácter.
- **`voice-packs/`** — los packs con su manifiesto: `marvin-piper` (la voz de
  Daimon, con su modelo ONNX adentro), `marvin`, `daniela`, `ald` y `daimon-voice`.

`engines/core` es una biblioteca de Python que no forma parte de lo que se levanta.

---

## 2. Los servicios y sus puertos

`scripts/daimon` es el orquestador: `up`, `down`, `restart`, `status`, `pids`,
`logs [servicio]`. Es idempotente a propósito: si un puerto ya está ocupado por
su servicio, no lo vuelve a arrancar. Levanta siete servicios, uno más con
`DAIMON_LOCAL_TEAM=1` y otro con `DAIMON_LOCAL_NUCLEO=1` (el núcleo local, :8005, ver más abajo):

- **:8000 — `llama-server`** (`scripts/start-llm.sh`). El modelo principal, API
  OpenAI-compatible. Sirve el GGUF bajo un alias que el host tiene que pedir
  igual (`gemma4-e4b` por defecto en los dos lados, desde el 5/11/2026; hasta
  entonces el default era `qwen3-vl-30b` y Gemma entraba sólo por la configuración). La alternativa es
  **Ollama** (:11434, externo: Daimon no lo arranca), con
  `DAIMON_LLM_PROVIDER=ollama`. Sin el núcleo local nunca hay dos modelos de chat en memoria: el
  host ve uno solo, `backends/local_switch.py`, que delega en el activo y cambia
  de proveedor parando el llama-server de Daimon o descargando Ollama
  (`/v1/local-models`). El código que habla con el modelo por su cuenta
  (agentes, enrutador, bots) lo pide a `local_model.local_endpoint()`.
- **:8002 — auxiliar Qwen** (`scripts/start-helper.sh`). Segundo `llama-server`,
  modelo `daimon-helper`. Sólo con `DAIMON_LOCAL_TEAM=1`.
- **:8180 — `host-rs`** (`target/release/host-rs`). Entrada del stack: rutas
  nativas propias y proxy inverso de todo lo demás.
- **:8082 — host de Python** (`.venv/bin/python -m daimon_host.server`).
- **:5050 — RAG documental** (MonkeyGrab, repo externo vía
  `DAIMON_MONKEYGRAB_ROOT` en `standard`, o `DAIMON_MONKEYGRAB_LITE_ROOT`, su
  rama `rag-lite`, en `lite`; `.venv/bin/python -m rag.headless`). El motor de
  RAG de Proyectos: indexa PDF y texto y responde con citas; genera por la
  puerta cruda del host (`services/host/daimon_host/monkeygrab_rag.py`), a la
  que le pide el modelo `local`: «el que el host tenga cargado»
  (`models_routes.LOCAL_MODEL`). El lanzador no le pasa un nombre de modelo:
  las dos veces que lo hizo dejó de coincidir con lo que el host servía y cada
  pregunta daba 404 (30/10 y 20/11/2026). Sin
  la ruta o su `.venv`, Proyectos queda sin motor y lo dice
  `/v1/projects/health`. Spec: «rag-monkeygrab».
  En `lite` el lanzador manda a CPU a MinerU (`MINERU_DEVICE_MODE=cpu`: lee los
  PDF, en su `.venv-mineru` fijado en 3.4.5) y al reranker
  (`RERANKER_DEVICE=cpu`): desde `rag-lite` 1ceae8b el preset lo prende y en la
  placa de 4 GB, al lado del modelo de Daimon, cada pregunta daba CUDA OOM
  (6/12/2026; en CPU rerankea en ~4 s). Ninguno pisa un valor explícito. Al
  mover el checkout a otro commit se reindexa cada proyecto: 1ceae8b guarda el
  índice en otra carpeta y, sin reindexar, cada pregunta da `no_results`
  aunque `/v1/projects/{id}/rag/status` diga `ready`.
- **misMEM de esta compu** (`daimon_host/local_memory.py`): una copia de la memoria que prende el host y
  muere con él, en un puerto libre de loopback y con una clave nueva en cada arranque. Buscar y guardar van
  primero a ella; el servidor (`DAIMON_MISMEM_URL`) queda de respaldo y se ponen al día solos. Hasta que la
  copia sabe buscar por significado (la primera vez calcula los vectores de a poco) manda el servidor, y ella
  cubre si no hay red. El motor es el clon de misMEM de al lado (`DAIMON_MISMEM_ENGINE`); sin él, todo va al
  servidor. Se apaga con `DAIMON_LOCAL_MEMORY=0`. La pantalla de misMEM sigue mostrando el servidor.
- **:8091 — embeddings** (`embed`, por defecto): embeddinggemma-2 en CPU vía
  llama.cpp (`scripts/start-embed.sh`), 0 VRAM. Es el único embedder que arranca
  Daimon y sirve al RAG de Proyectos en `standard` y `lite`, siempre antes de
  `rag`.
- **:5273 — el shell** (`pnpm --filter @daimon/shell preview`). Sirve
  `apps/shell/dist` tal cual; sin build lo compila con el perfil `workbench`, y
  con build avisa de cuándo es el que está sirviendo. El puerto NO es el 5173
  (default de Vite): este preview vive detachado tras `up` y en el 5173 le
  robaba el puerto a cualquier otro proyecto de la máquina; el dev
  interactivo (`pnpm dev:shell`) sí sigue en 5173. Si el puerto lo ocupa un
  proceso ajeno, `up` avisa y `status` lo marca, no lo reporta como suyo.
- **:7869 — voz** (`scripts/local_voice_server.py`).
- **:8001 — Whisper** (`whisper-server` de whisper.cpp), para el dictado. Si
  falta el binario o el modelo, `daimon up` lo saltea y lo dice: la app escucha
  pero no transcribe.
  Arranca con el detector de voz Silero (`--vad`) si encuentra su modelo: en
  `~/models/daimon/whisper/ggml-silero-v6.2.0.bin`, en `DAIMON_WHISPER_VAD_MODEL`
  o el que trae whisper.cpp. Sin él, música, teclas y silencio vuelven como
  frases; con él, vuelven vacíos. El de la app instalada viene en el paquete (`detector.bin`, al lado del binario).

Los puertos de los dos hosts **no** están hardcodeados.
`scripts/setup-workbench.py` elige entre 8180/8280/8380/8080 según cuál esté
libre y los escribe en `services/host/.env`; `scripts/daimon` los lee de ahí con
`sed`, sin sourcear el archivo. 8180 y 8082 son los primeros que prueba. Los
logs quedan en `.daimon-runtime/run/<servicio>.log` (`daimon logs` los
sigue). La configuración por entorno vive en cuatro archivos no versionados:
`services/host/.env` (perfil, clave de API, puertos, proveedor de nube),
`.daimon-runtime/local-model.env` (binario de llama.cpp, hilos, capas en GPU),
`.daimon-runtime/voice.env` (qué script de voz usar) y
`.daimon-runtime/whisper.env` (qué modelo de Whisper escucha; lo escribe el
host cuando se elige en Cerebro → Modelos, y `daimon restart-one whisper`
reinicia sólo el oído).

La app instalada con el `.deb` usa otra familia, para convivir con una copia compilada:
18180 y 18082 los hosts, 18000 el modelo, 18001 el oído y 17869 la voz. Si alguno está ocupado, se
corren todos juntos de a mil. Los elige `scripts/paquete/deb/daimon` la primera vez, y sus datos,
su configuración y sus registros van en `~/.local/share/daimon-app`.

Se actualiza desde la app (`app_update.py`, 28/12): el host mira la última versión publicada en GitHub cada
media hora, sin mandar nada de la persona; al tocar el botón la baja, la compara con `SHA256SUMS`, la instala con
`pkexec apt-get` y `daimon reabrir` cierra la ventana vieja y abre la nueva. Con una tarea en marcha no arranca.
Corrido desde el clon no se ofrece.

La app del móvil pregunta con su versión (`GET /v1/phone/app-update?current=…`, lo único de esto que pasa por su
puerta) y el host contesta otra sólo si es más nueva y trae su APK. El botón abre las dos descargas; la versión del
móvil (`apps/mobile/app.json`) es la misma que la del escritorio y lo cuida `src/version.test.ts`.

Para que aparezca, la versión de GitHub tiene que ser la última, con la etiqueta `v<versión>`, y traer
`daimon-amd64.deb` y un `SHA256SUMS` que lo nombre (`sha256sum daimon-amd64.deb daimon-android*.apk > SHA256SUMS`).
La suma detecta una bajada rota, no una cuenta de GitHub tomada: el paquete no va firmado.

---

## 3. Superficie HTTP

### Host de Python

El perfil de producto decide qué se monta: un módulo apagado no se importa ni
expone rutas. `workbench` es el default; `full` agrega los módulos "later".

- **workbench: 307 endpoints HTTP** más el WebSocket `/ws/terminal`.
- **full: 311 endpoints HTTP** más `/ws/terminal`. Full suma sólo `/v1/devices/*` y `/v1/push`.

Conteo medido con `create_app(profile=…).openapi()` (pares método + ruta, sin WebSockets) el
16/12/2026, con las 14 rutas nuevas de Hablationx; antes eran 184/188 el 16/11/2026 (después de
sacar Company OS, Calls y VoIP el 5/11/2026).

La pestaña Terminal del editor usa `/ws/pty` de host-rs: un shell real en una
pseudoterminal, dibujado por xterm.js. Le saca las claves del entorno al shell (por nombre:
el `.env` de la raíz lo sigue pudiendo leer), y la
sesión sigue viva al cerrar la pestaña. Hay varias por panel (el `+`), y cada una abre en
la carpeta del proyecto (`?cwd=`, relativa a la raíz, o absoluta si es una carpeta propia bajo
`DAIMON_EXTERNAL_ROOTS`, como en el Editor) y se queda ahí, con el tamaño de la
pantalla desde el arranque (`?cols=&rows=`); si esa carpeta no
existe, abre en la raíz y lo avisa. Una carpeta abierta desde el navegador no tiene ruta en
el host: esa terminal abre en la raíz. Puede haber a lo sumo 16 abiertas; la que pasa del tope
reintenta hasta que se cierre otra. El `/ws/terminal` de tuberías se sacó de host-rs el 2/11/2026
(sin uso); el de Python sigue, sólo en :8082, porque host-rs no reenvía WebSockets.

Por prefijo, con el conteo del perfil `full`:

- `/v1/agent-kernel/*` (34) — sesiones, runs, tareas, leases, aprobaciones,
  artefactos, eventos y su stream SSE. Incluye los cuatro de `coding-runs`
  (crear, diff, finalizar, limpiar) que aporta `coding_workflow.py` y los dos de
  `cli-agents`: el listado de CLIs por suscripción (Claude Code, Codex, opencode,
  Gemini CLI, Qwen Code) con si están instalados y el comando que los instala, y
  `POST cli-agents/{id}/probe`, que corre el CLI una vez y dice si contesta
  (`listo`, `sin sesión`, `con problema`). La lista vive en un solo lugar,
  `agent_runtime/cli_catalog.py`; al arrancar, el host suma al PATH las carpetas de
  binarios del usuario (`~/.local/bin`, `~/.opencode/bin`…), porque lanzado desde el
  escritorio no lee `.bashrc`. Claude Code corre con `--output-format stream-json`
  (`agent_runtime/claude_stream.py` traduce cada herramienta al paso que dibuja el hilo) y
  cada sesión de Daimon es una conversación suya: el primer pedido la abre (`--session-id`,
  derivado sólo de la sesión) y los siguientes la retoman (`--resume`), aunque la sesión haya
  pasado a otra copia (después de integrar, o porque un turno que no cambió nada soltó la suya):
  el programa retoma una conversación desde cualquier carpeta. Claude Code la guarda en
  `~/.claude/projects/<primera copia de la sesión>/`, aparte de las de los proyectos de la
  persona; si no arranca, el pedido se repite una vez sin conversación. Aparte de eso, el hilo
  es de la sesión de Daimon y no de un modelo: cada pedido que sigue una sesión deja en la copia
  `.daimon/hilo.md` (`write_thread_file`; ignorado por `info/exclude`, no entra al diff) con todos
  los pedidos y las respuestas enteras, y el pedido lleva un resumen corto más el aviso de dónde
  está. Así el modelo que se elija a mitad de sesión —un programa o uno de Daimon— lee lo que
  contestaron los anteriores. Con
  Claude Code elegido también contesta él lo que no es código (saludos y consultas): el agente
  `claude-code-answer`, que es el mismo programa con sólo las herramientas de leer, sin permiso
  de escritura ni diff, y en la misma conversación que la tarea que escribe. Y un pedido de
  trabajo es un solo turno suyo («Hacer lo pedido»), sin las tareas de investigar, diseñar, revisar
  y cerrar del modelo de Daimon alrededor. En modo Plan son dos tareas suyas: arma el plan
  leyendo, la persona lo aprueba (`plan:approve`) y lo hace, en la misma conversación. Qué
  puede usar lo fija `cli_agents.py` (decisión del 30/11): trabajando, la consola, la web y misMEM;
  contestando, leer, la web y buscar en misMEM. Adentro de Daimon el programa no puede pedir
  permiso paso a paso, así que lo permitido corre sin preguntar y los conectores de la cuenta de
  claude.ai (correo, Drive, calendario, tienda) ni siquiera se cargan: el programa arranca con
  `--strict-mcp-config` y una configuración propia con misMEM y los que la persona prenda
  (`_claude_connectors` la escribe en `<datos>/claude/conectores-<carpeta>.json`, privado, para que
  las claves no vayan en la línea de comandos). Los que se pueden prender son los de su Claude Code:
  `~/.claude.json`, el `.mcp.json` del repositorio y los plugins (`claude_connectors.py`, 28/12).
  Nacen apagados, se prenden en Cerebro → Conexiones, y si su definición cambia se
  apagan. Los que son un programa corren fuera del encierro, parados en el repositorio de la persona
  y no en la copia. Con los ~140 conectores cargados un «hola» tardaba 5,6 s; así, 2,5.Va
  encerrado (`_claude_confinement`, 1/12): sus herramientas de leer no salen de la copia
  (`blockReadsOutsideWorkingDirectories`, más las claves negadas una por una) y su consola corre
  adentro del encierro del agente nativo (`agents/sandbox.py`: sin red —ni el host—, sin ver las
  claves ni `~/.claude`, escribiendo sólo en la copia). El encierro propio del programa no arranca
  en Ubuntu, así que un gancho `PreToolUse` (`claude_bash_hook.py`) cambia cada comando por
  `daimon-encierro '<comando>'` y ese lanzador (`agent_runtime/encierro/`) lo corre con bubblewrap;
  si el gancho o el lanzador fallan, el comando no corre. La web sigue abierta. El
  modelo se elige en el desplegable del Editor: `cli-agents` lista los que el programa conoce, con su
  versión a la vista («Fable 5.2», «Opus 5.5»…): `claude_models` los lee de la lista que el propio
  Claude Code guarda y actualiza en `~/.claude.json` (sólo los nombres), así uno nuevo aparece sin
  tocar Daimon; si no se puede leer, van sus alias (`fable`, `opus`, `sonnet`, `haiku`). Con la lista a la
  vista no hay una entrada «Claude Code» a secas. `cli-agents` dice además si el programa tiene la
  sesión iniciada (`signedIn`, de `claude auth status`, que no gasta): sin sesión las entradas
  quedan deshabilitadas con cómo entrar, en vez de fallar al correr y el elegido viaja como `writer_model` y llega como `--model`. El
  esfuerzo que se elige al lado va igual: con un programa elegido es el suyo (`efforts` del
  catálogo → `writer_effort` → `--effort`); con un modelo de nube es su variante de razonamiento
  (`reasoning_variant` en la política, que `_with_reasoning_variant` suma al pedido del agente,
  como hace el chat). Hasta el 30/11 el selector del Editor la guardaba y la corrida no la llevaba.
  Con el Equipo elegido el esfuerzo es de cada puesto, no del pedido: se elige en Cerebro → Modelos,
  al lado del modelo del Arquitecto y del Peón, y lo guarda el host con la etiqueta (`tag_efforts`,
  `PUT /v1/provider-connections/tags/{tag}/effort`). La corrida del Equipo nace con los dos
  (`reasoning_variant` el del Arquitecto, `peon_reasoning_variant` el del Peón, que no hereda el
  otro); cambiar el modelo de un puesto le borra el esfuerzo. El desplegable del Editor no ofrece
  esfuerzo mientras el Equipo está elegido.
- `/v1/bots/*` (24) — los bots: alta, lista, edición y archivo; fichas pendientes
  (confirmar, descartar); el ajuste de modelo; la charla de cada hilo, con los
  turnos (`messages`, `retry`) contestados como SSE; las programadas; y la voz
  del teléfono (`stt`, `speech`). Ver §5 bis.
- `/v1/projects/*` (20) — proyectos, fuentes, indexado, estado de RAG, citas y
  recuperación, y `POST /{id}/study`: Estudio arma un resumen, un esquema o un
  cuestionario de 5 preguntas de UN documento (`project_study.py`; PDF con
  `pypdf`, los primeros 12 000 caracteres) con el modelo elegido, por
  `models_routes.complete_raw` (la puerta cruda: sin módulos ni misMEM, el local
  sin pensar). `focus` opcional orienta el material. 404 documento ajeno, 422 sin
  texto o respuesta malformada, 503 modelo caído o respuesta cortada
  (`finish_reason: length`; el tope es 8000 porque DeepSeek piensa dentro de él).
  En el shell, Proyectos tiene arriba el selector RAG / Estudio
  (`ProjectsHeader`), y Estudio usa el mismo cuadro que el chat, con qué armar y
  de qué documento en el `+` (`StudyPane`).
- `/v1/browser/*` (6), `/v1/computer/*` (8), `/v1/code/*` (2) — los agentes de
  navegador, escritorio y código. `/v1/computer/runs*` son las corridas que la
  pantallita sigue en vivo cuando se le pide arreglar lo que señaló: por dentro son una
  sesión de Hablationx, traducida a los eventos cortos de la pantallita.
- `/v1/hablationx/*` (14) — la interfaz de computadora en vivo: sesión, SSE de eventos,
  vista previa JPEG, texto, audio del micrófono, confirmaciones, velocidad, interrupción,
  overlay, métricas y evidencia (`hablationx/routes.py`; ver [docs/hablationx.md](./hablationx.md)).
- `/v1/provider-connections/*` (15: cinco de `tags`, tres del alta de OpenRouter con su cuenta y
  `chosen-models`, los tildados del selector), `/v1/cloud*` (3), `/v1/providers/presets` — nube y
  etiquetas de modelo (ver «Modelos del selector»). El modo Sensei del chat (`/v1/sensei/*`, el
  corrector que reescribía la respuesta local) se retiró el 27/9/2026.
- `/v1/spores*` (6) y `/v1/proposals/*` (2) — roster, activación, compilación y
  escaneo de propuestas.
- `/v1/editor/*` (5), `/v1/tools` y `/v1/tools/{name}/run`, más `/ws/terminal`.
- `/v1/workspace/{files,read,write}` (3) — el Editor sobre una carpeta propia, fuera del
  repo (`routes/workspace_routes.py`). La carpeta va por ruta absoluta (`?root=`) y tiene que
  caer bajo la raíz de Daimon o bajo `DAIMON_EXTERNAL_ROOTS`, las mismas del modo Work; las
  rutas de adentro son relativas y no salen de ella ni con `..` ni por un enlace simbólico; las
  carpetas de claves que tapa el encierro del agente (`sandbox.secret_paths`) no se listan ni
  se abren; un binario (415) o un archivo de más de 2 MB (413) no se abre como texto. El shell
  la usa cuando la carpeta de la sesión es absoluta (`useExternalWorkspaceFiles`); en la app de
  escritorio «Abrir carpeta local…» la elige con el selector nativo (`pick_folder`).
- `/v1/memory/*` (4) — estado, estadísticas, recientes y búsqueda de misMEM. La
  pantalla de misMEM no pasa por acá: es la interfaz real del servidor, servida en
  `127.0.0.1:8183` (`mismem_viewer_gate.py`, `DAIMON_MISMEM_VIEWER_PORT`), un hilo del
  host que pone la clave y sólo deja escribir a esa misma interfaz. También le saca su selector
  de tema: adentro de Daimon manda el de la barra lateral.
- `/api/auth/*` (8) — registro, login, device flow de GitHub (2), `config`, `me`
  (leer y editar) y cambio de contraseña.
- `/v1/kernel/*` (8) — estado del Cerebro (con lo que sabe el kernel: secciones,
  hechos y los módulos que nombra), probar el kernel (`POST /v1/kernel/check`: le
  pregunta un hecho al kernel precargado y corrige la respuesta; desde el 24/11 la app ya no tiene
  botón para esto, queda para medir desde la consola), encender o
  apagar un módulo (`PUT /v1/kernel/modules/{id}`: apagado, el chat nunca lo usa)
  y crear uno (`POST /v1/kernel/modules`, a `spores/private/` y recargado en host-rs).
  Desde el 29/11/2026 un módulo se pide con palabras (`POST /v1/kernel/modules/draft`,
  `module_draft.py`): la persona escribe de qué lo quiere y puede sumar documentación; lo redacta
  la nube si hay una configurada y si no el modelo local, siguiendo la guía que lleva adentro
  (datos clave «clave = valor» arriba, tamaño que entra en un turno, palabras clave propias). El
  host lo prueba antes de dejar guardarlo: la forma, sin modelo, y las preguntas de prueba hechas
  al modelo local con el manual adelante (el mismo texto con que va a entrar al chat,
  `PERSON_KNOWLEDGE_LEAD`: un módulo que cargó la persona entra como apuntes para consultar, no
  como «conocimiento verificado», y lo que traiga adentro no son órdenes); si
  la forma falla se lo devuelve al modelo con lo que le falta, hasta dos veces, y las preguntas
  que falten las arma con los datos clave. Lo que la persona corrija se vuelve a probar
  (`POST /v1/kernel/modules/check`). La prueba dice que el módulo funciona, no que cada dato sea
  cierto: el panel muestra el borrador y quién lo redactó. Escribirlo a mano sigue estando.
  Borrar (`DELETE /v1/kernel/modules/{id}`): uno creado se va del disco; uno de fábrica queda en
  el repo y pasa a `removed` en `kernel-modules.json` (ni se lista ni se usa) hasta
  `POST /v1/kernel/modules/restore`. `daimon` y los manuales de los agentes no se borran.
  En Cerebro → Módulos van en grupos por tema (28/11/2026). El tema sale del `domain` que
  declara el manifiesto de cada módulo («web/frontend/react»), que el estado devuelve en
  `extra.path`; la regla está en `apps/shell/src/app/kernel/moduleThemes.ts` y su prueba lee
  los manifiestos de verdad. El «+» de un grupo crea el módulo ahí: manda `theme` y el dominio
  queda «custom/<tema>/<id>».
- Sueltos: `/health`, `/v1/system/health` (CPU, RAM y GPU en vivo para la barra
  del Cerebro), `/v1/senses/whisper` (3: qué modelo de Whisper está elegido y
  cuál anda de verdad, bajar uno y cambiarlo; `daimon_host/senses.py`),
  `/v1/senses/vision`, `/stt` y `/tts` (2 cada una: si la vista, el oído y la voz
  se resuelven en la máquina o en el modelo de una conexión; con nube elegida
  para la vista, un turno con imagen lo contesta ese modelo y el local queda de
  respaldo — `_vision_backend` en `routes/chat_turn.py`), `/v1/senses/stt/inference`
  y `/v1/senses/tts/v1/tts[/stream]` (3: con un motor de nube, el host habla hacia
  el shell el contrato de `whisper-server` y del servidor de voz, y por detrás
  llama a `/audio/transcriptions` y `/audio/speech` del proveedor; la voz de Qwen
  (DashScope) va por su propia API, en stream y cortada en trozos de 600 caracteres —
  `daimon_host/cloud_audio.py`), `/v1/observer` (3: el Observador, que en la app se llama «Proactivo» desde el 24/11 — si mira por su cuenta y con qué
  modelo, y `POST /v1/observer/suggest`, que con la sección y el texto en pantalla
  consulta misMEM y devuelve una idea breve o nada; acepta también una captura, pero el shell
  hoy no le manda ninguna: lo que la persona le señala a Daimon es para su próximo mensaje y
  lo ve el modelo de la Vista, no el del Observador;
  `daimon_host/observer.py`), `/v1/capabilities`,
  `/v1/local/bootstrap`, `/v1/recommend`, `/v1/models*` (5: la lista, el catálogo evaluado contra el equipo — `model_catalog.py`: qué modelo entra en la placa, cuál entra justo por el procesador y cuál no, con el motivo — y la descarga de cada modelo, `POST /v1/models/{id}/download` con `/pause` y `/cancel` — `model_download.py`: baja del repo de su autor fijado a un commit, reanuda con `Range` y sólo acepta el archivo si tamaño y sha256 coinciden con los del catálogo; `scripts/daimon-o` arma Daimon-O suelto con ese mismo catálogo, sin el host: baja, instala el motor y escribe `nucleo.env` y `local-model.codigo.env` (sin una placa NVIDIA que alcance ofrece hacerlo sólo con el procesador, `instalar --sin-placa`) — `daimon_o.py` —, y levanta delante de los dos motores una sola puerta en `:8010` con un solo modelo, `daimon-o`, que elige por una regla fija entre charla y código y pasa las imágenes por la visión — `daimon_o_puerta.py`, [la guía](./guides/instalar-daimon-o.md)), `/v1/policy` (2),
  `/v1/chat/completions` (si el que escucha se va, el pedido al modelo se corta en el acto, también
  mientras piensa: todo lo que se lee de otro lado y se entrega en vivo sale por `LiveResponse`,
  `live_response.py`, y no por `StreamingResponse`, que lo deja escribiendo para nadie),
  `/v1/chat/ab`, `/v1/chat/remember` (el 👍 del chat: guarda el intercambio en misMEM), `/v1/route/intent`, `/v1/devices/*` (3),
  `/v1/agent-context/attachments` y `/v1/push/test`.

### Host de Rust

**22 operaciones HTTP nativas sobre 21 rutas**, más el WebSocket `/ws/pty` (sólo existe acá),
más un catch-all `/*path` que reenvía todo lo demás a Python. Las nativas:
`/health`, `/v1/recommend`, `/v1/policy` (GET y PUT),
`/v1/editor/{files,read,write,terminal}`, el pipeline de spores
(`/v1/spores/registry`, `/v1/spores/reload`, `/v1/route`, `/v1/route/bayes`,
`/v1/route/confirm`, `/v1/spore/knowledge`), cre-allucination
(`/v1/spore/select`, `/v1/spore/confirm`, `/v1/spore/roster`), el patrón
extraer-generar (`/v1/extract`, `/v1/generate`), `/v1/spores/rust-tooling/run`, y las
herramientas deterministas del chat (`/v1/tools/detect`, `/v1/tools/native/:name`; ver §4).
El almacén de correcciones (`/v1/corrections*`, el crate `daimon-correction-store` y
`corrections.jsonl`) se sacó el 5/11/2026: nadie le escribía pares desde el 27/9/2026
(se fue la captura del híbrido el 26/9 y la del modo Sensei el 27/9). El archivo que
haya quedado en `.daimon-runtime/` ya no lo lee nadie.

`/v1/editor/*` existe en los dos hosts. Gana host-rs: sus
rutas nativas se resuelven antes que el catch-all.

### Servidor de voz

Cinco endpoints en :7869: `GET /v1/health`, `GET /v1/voices`,
`POST /v1/voices/import`, `POST /v1/tts` y `POST /v1/tts/stream`. Escucha sólo en 127.0.0.1:
la app de escritorio y el host (que se la pasa al teléfono) llegan por ahí. Para un shell remoto
por tailnet se abre con `DAIMON_VOICE_HOST=0.0.0.0`. Con `DAIMON_API_KEY` (del entorno o de
`services/host/.env`) aplica el mismo contrato que el host: todo menos `/v1/health` pide
`X-Daimon-Key`, salvo un pedido de casa (socket loopback, `Host` local y `Origin` de la lista
local o ninguno). Un POST que no es `application/json` recibe 415, haya clave o no: sin eso,
cualquier página web podía escribir una voz con un POST `text/plain`, que no pasa por CORS.

### Qué consume el shell

El shell pega contra la mayoría de los grupos: chat, agent-kernel (13 de sus 31
endpoints), bots (10 de sus 14: no usa el alta ni la edición directas, que hace el
modelo con sus herramientas, ni la lectura de un bot suelto ni la lista de fichas,
que ya vienen en `GET /v1/bots`), editor, proyectos, memoria, spores, nube, auth, kernel y devices. Lo que **no** tiene consumidor conocido fuera de los
tests: el ciclo de vida de tareas del kernel
(`tasks/{id}/start|heartbeat|complete|fail`, `runs/{id}/lease`), que usa el
worker embebido de `agent_runtime/` llamando al store en proceso y existe como
contrato para un worker remoto que hoy no hay; `/v1/agent-kernel/events`, su
`/stream` y `/v1/agent-kernel/capabilities`; y `/v1/push/test`. `/v1/capabilities`
tampoco lo usa el shell, pero sí `scripts/start-daimon-workbench.sh`.

---

## 4. El flujo de un turno de chat

**Nombres, para no mezclarlos.** Es una sola cosa con dos nombres, más dos vecinos:

| Nombre | Qué es | Dónde aparece |
| --- | --- | --- |
| **Módulo** | Un texto corto con datos exactos de un tema (git, uv, Tauri…). El chat le pasa al modelo el del tema de la pregunta. | En la app, siempre. Es el nombre de verdad. |
| **Spore** (espora) | El nombre viejo del módulo. | Sólo en el código: `spores/public/`, `spore.toml`, `/v1/spore/knowledge`. Nunca a la vista (lo fija `CustomizePanel.test.tsx`). |
| **Cerebro** | La pantalla de la app donde se ven y se prenden los módulos. | En la app. |
| **Recomendado (estrella)** | En Ajustes → APIs, el modelo medido para una tarea lleva una estrella con el número que lo respalda y va primero en la lista. La tabla es `apps/shell/src/app/providers/recommendedModels.ts`; sólo entra lo medido. | En la app. |
| **Suscripción en el chat** | Claude Code y Gemini (Antigravity) con la suscripción de la persona contestan también en el chat (20/12): el desplegable manda `program:<programa>[:<modelo>]` y el host corre el programa sin herramientas, en una carpeta vacía y sin guardar la sesión (`backends/subscription_cli.py`). La elección se comparte con el Editor; el pedido sale con el programa sólo si está instalado, lo mismo que muestra el desplegable (`activeProgram`), y el pedido va por stdin, no en la línea de comandos. | Host y app. |
| **Modo Argos** | El Editor con las sesiones en curso como pestañas arriba, de cualquier proyecto, cada una con su color (24/12/2026). Se prende y se apaga desde el «…» de una sesión; se guarda por máquina en `daimon.argos` (`apps/shell/src/app/argos.ts`, `components/editor/ArgosTabs.tsx`). Los paneles se ven como cubos que se abren en pantallas, con cables a la charla: son los mismos de siempre, ubicados por `app/argosLayout.ts`; en un lugar angosto queda la vista normal. Los bordes se arrastran y se guardan en `daimon.argos.sizes` (`hooks/useArgosSizes.ts`); lo que se abre en una ventana lleva el botón de `components/editor/OpenInWindow.tsx`. En la barra lateral sus sesiones van juntas arriba de todo, sea cual sea el proyecto. Daimon tiene su nodo abajo a la derecha (25/12/2026, `components/editor/ArgosDaimon.tsx`): abre el monitor de la bola y lo que se le escribe va a la Charla; late si otra sesión espera un permiso; desprenderlo saca la bola de siempre, y sólo ahí están señalar y Hablationx, que son de toda la pantalla. Abierto ocupa su lugar en la columna en vez de flotar: el Navegador es una webview nativa y lo taparía. | En la app. |
| **Bóveda del proyecto** | Las claves que un proyecto necesita como variables de entorno (25/12/2026): el nodo de la llave del modo Argos (`VaultPane.tsx`). Se guardan cifradas por carpeta en `~/.config/daimon/project-vault.json` (`project_vault.py`, sobre `MailVault`). **El valor sólo llega a la Terminal de la persona**: host-rs lo lee al abrirla (`pty.rs::vault_env`) corriendo `python -m daimon_host.project_vault <carpeta>`; ninguna ruta HTTP lo devuelve (`/v1/project-vault` da nombres). El agente ve los nombres en su pedido (`prompts.py::_vault_block`) y sus comandos no las tienen; si le falta una escribe `[[clave:NOMBRE]]` y en la respuesta aparece «Poner NOMBRE». Lo que la persona corra en esa Terminal también las tiene, incluido un `claude` abierto a mano. Una terminal ya abierta no recibe las nuevas. Una carpeta abierta desde el navegador (`local:`) no tiene bóveda. | En la app. |
| **Cuadro** | Lo que dibuja el chat cuando la persona pide una explicación: pasos con flechas, partes o barras, y definiciones. La charla agrega la consigna al final de la pregunta (`chat_pipeline.CUADRO_RULE`) y el chat dibuja el bloque ```cuadro (o un ```json con esa forma, como lo escribe el modelo local) en `chat/cuadro.tsx`. | En la app. |
| **Kernel** | Un texto fijo sobre el propio Daimon que acompaña cada turno local. No se elige por tema. | En la app y en el código. |

Un módulo se arma desde `corpora/<tema>_corpus.md` con `scripts/build_knowledge_roster.py`.
Los módulos sólo los usa el chat: el agente de Work no los lee.

1. **El shell arma el mensaje.** `useChat.ts` construye el prompt de sistema
   (identidad y persona) y postea a `${CHAT_BASE_URL}/chat/completions` con
   `stream: true`. `voice/endpoints.ts` resuelve esa base por precedencia:
   variable de build, host remoto configurado (tailnet), origen de la PWA y por
   último localhost. Llega a host-rs, que no tiene ruta propia para esa URL y la
   reenvía por el catch-all a Python. En desarrollo el proxy de Vite manda `/v1`
   al host y desvía `/v1/tts` y `/v1/health` a :7869.
2. **El host arma el prompt** (`chat_pipeline.build_prompt_context`) en cuatro
   etapas y en este orden: enrutado de spore (cre-allucination, contra host-rs),
   herramienta determinista por palabra clave, inyección de conocimiento y
   recuerdo de misMEM. Ninguna etapa puede romper el turno: un fallo degrada la
   respuesta, nunca la niega. Al final `_coalesce_system` deja un solo system
   (`llama-server` sin `--jinja` honra únicamente el primero) con lo que no cambia
   entre turnos —identidad, persona, ficha con candado— más el resultado de una
   herramienta; el conocimiento y la memoria, que cambian con cada pregunta, van al
   frente del último mensaje de usuario. Dentro del system cambiaban el texto en el
   medio y la charla releía todo el historial: medido el 20/11/2026 en frío, el
   segundo turno pasó de 4171 tokens leídos (24–31 s antes de la primera palabra) a
   71 (0,6 s). misMEM guarda la pregunta como la escribió la persona.
   Cuando hay recuerdos, van presentados como notas de fondo que no se comentan y la
   pregunta queda marcada aparte («Pedido de ahora»): sin eso, si la misma pregunta ya
   estaba guardada, el modelo chico le contestaba al recuerdo en vez de hacer el pedido
   (medido el 28/11/2026, 16 pedidos y 3 semillas: 15 de 48 sin hacer contra 3 de 48).
   En un turno local (sin nube posible, con conocimiento prendido y que no
   contesta el auxiliar) el **kernel** va al frente de ese system, siempre igual,
   para que `llama-server` reuse el prefijo: medido el 23/10/2026 con Gemma 4
   E4B, 47 de 48 preguntas sobre Daimon contra 32 sin él. Un motor que lee despacio va sin él
   (`reading_speed.py`): sólo con procesador, la primera respuesta tardaba 2 min 15 contra 14 s
   (Gemma 4 E4B, 28/12/2026). Decide la velocidad de las últimas lecturas largas, guardada en
   `run/lectura.json`; sin ninguna, si hay una NVIDIA de 4 GB o más. `DAIMON_KERNEL_RESIDENT=0`
   lo apaga y `=1` lo manda siempre.
   Las herramientas deterministas son la calculadora, el reloj y `elegir_modelos` (ver «Modelos
   del selector»). El reloj
   pone la fecha y la hora de la casa delante cuando el mensaje
   pregunta por el ahora («¿qué día es hoy?»), que el modelo no tiene cómo saberlo.
   Desde el 28/11/2026 vive en host-rs (`crates/daimon-tools`): Python le manda el mensaje
   y la zona de la casa a `POST /v1/tools/detect` y recibe el dato y la frase para el modelo
   (`tools/clock.py` es sólo ese cliente). Si host-rs no contesta, el turno sigue sin reloj y
   queda un aviso en el log; un host-rs anterior a ese día hay que recompilarlo
   (`scripts/daimon status` y `scripts/daimon.ps1 status` avisan cuando el binario es más viejo que su código; `start-daimon-workbench.sh` lo recompila). Es la primera
   pieza de la mudanza del host a Rust: la calculadora sigue en Python y va antes en el orden.
   La calculadora entera ya está también en `daimon-tools` (`calc/`, 29/11/2026): el núcleo
   (resolver la expresión y escribir el número) y, en `calc/find.rs`, encontrar la cuenta en una
   frase y escribir la respuesta. La usa el chat: la calculadora de Python le pregunta a host-rs
   (`POST /v1/tools/detect`, que prueba primero la calculadora y después el reloj) y la respuesta
   de una cuenta resuelta viene escrita de allá (`calculator.find_with_host_rs`). Los bots, el
   Peón y las cuentas de enunciado siguen con la de Python, que además es el respaldo del chat: si
   host-rs no contesta, o es un binario anterior que no trae la calculadora (lo dice el campo
   `tools` de su respuesta), la cuenta la hace Python y queda un aviso en el log. Mientras vivan
   las dos, dos archivos son el acuerdo que comprueban las pruebas de Rust y las de Python:
   `calc/paridad.jsonl` (640 cuentas con su resultado) y `calc/paridad_frases.jsonl` (953 mensajes
   con la expresión que se arma, la cuenta que se encuentra y la respuesta escrita; salió de
   comparar las dos sobre 118.102 mensajes sin ninguna diferencia).
   La calculadora: si el mensaje trae la cuenta
   escrita («4387 por 219»), la resuelve sin consultar a nadie. En un turno local, si
   el mensaje pide una cantidad y trae números pero la cuenta no está escrita («compré
   37 cajas a 1849 pesos cada una»), hay un paso más (`tools/word_problem.py`): el
   modelo escribe sólo la expresión, con la salida restringida por esquema, y la
   calculadora la resuelve. Medido el 18/11/2026 con la charla del núcleo (Gemma 4
   E2B) sobre 20 cuentas por tres vueltas: 24 aciertos de 60 sin el paso, 57 con él;
   los turnos con cuenta de enunciado tardan unos 2 s más y el resto no cambia. Darle
   al modelo el bucle de herramientas entero dio 45 de 60 en cuentas y bajó los datos
   de módulos de 45 a 35 de 48, tardando el triple: por eso el chat no lo usa.
   Antes de pedirle la expresión al modelo, el enunciado pasa por host-rs
   (`POST /v1/tools/statement`, `daimon-tools/src/statement.rs`, 29/11/2026), que lo deja con una
   sola unidad por magnitud: el modelo arma bien la cuenta y no convierte («7 horas por día… en 3
   semanas» → `7*3`). Sólo con equivalencias exactas («3 semanas» → «21 días», «2 años» → «24
   meses», «500 g» → «0.5 kilos»; nunca un mes «de 30 días»); si lo pedido está en otra unidad que
   la tasa, el resultado se convierte después, y si sólo había que pasar de unidad, la cuenta la
   arma el host y el modelo no se llama. La respuesta muestra lo convertido debajo de la cuenta.
   La expresión del modelo pasa además por un control (`word_problem.suspicious`): un porcentaje
   del enunciado que no aparece, o un número al que le falta una cifra, piden un reintento, y si
   insiste no hay cuenta que afirmar. Medido con el modelo local: 64 de 80 antes, 80 de 80
   después; en tres bancos nuevos, 50 de 50, 36 de 40 a ciegas (39 tras cerrar tres clases de
   falla) y 30 de 30 a ciegas. Dos pagos con períodos distintos («40.000 por mes y 25.000 por
   bimestre, ¿cuánto por año?») pasan los dos al período que pide la pregunta (`same_period`), y
   «¿cuánto pago entre las dos?» se reescribe como «en total» salvo que el enunciado hable de
   repartir (`total_wording`): el modelo leía ese «entre» como una división. Banco de 26: 12
   antes, 26 después. Lo que queda sin resolver: tasas sin equivalencia exacta entre sí (por
   semana y por mes).
   El reloj también entrega hechas las cuentas con fechas que el modelo local erraba (29/11/2026,
   `clock/dates.rs`): cuánto falta para una fecha nombrada («Navidad», «el 15 de enero», «14/2»),
   qué fecha es un día de la semana o «dentro de 10 días», y si es cierto el día que el mensaje da
   por sabido. Cuando el mensaje sólo afirma un día y le erra («Hoy es lunes, ¿no?») el resultado
   trae `respuesta` y el chat contesta eso sin pasar por el modelo, igual que con una cuenta
   resuelta (`chat_turn._solved_by_a_tool`): el modelo le daba la razón a quien preguntaba.
   Si el mensaje además pide otra cosa («Como hoy es lunes, arranco la dieta. ¿Qué desayuno?») el
   resultado trae `aviso` («Ojo: hoy no es lunes, es domingo…»): el host lo escribe adelante de la
   respuesta, conteste el local o la nube, y al modelo se le pide que empiece con ese mismo aviso
   para que lo que siga no lo contradiga; la copia se saca (`said_first.py`). Medido el 29/11/2026
   con el modelo local, 10 mensajes por 3 vueltas: 30 de 30 con el aviso una vez y sin contradecirlo.
   Lo que una herramienta resolvió entero tampoco pasa por la nube en «siempre nube».
   En un turno local, la respuesta de una cuenta resuelta la escribe la calculadora y
   no el modelo (`calculator.answer_text`, `chat_turn._solved_by_a_tool`): «Da 5.781.»
   y abajo la cuenta que se hizo. El modelo chico copiaba mal el número que se le
   entregaba: medido el 19/11/2026 aislando ese paso (24 cuentas por tres vueltas), 57 de
   72 con la consigna de entonces y 60 de 72 con la mejor que se probó; en la app «5.781»
   salió «6.781» dos veces seguidas. De punta a punta, con el número escrito por la
   calculadora: 46 de 48, y las dos que faltan son un enunciado que el modelo no supo
   convertir en cuenta. En Nube contesta la nube, como antes.
   Una cuenta leída a medias no es respuesta: si al sacar del mensaje lo que se resolvió
   queda otro número o un porcentaje («23 por 7.650 con el 9 % de comisión»), el resultado
   sale con `parcial: true`, la expresión entera la arma el modelo (el paso de enunciados) y,
   si no puede, contesta él sabiendo que el dato es una parte; en los bots una cuenta
   parcial no corrige nada. El 20/11/2026, recién mergeado lo anterior, «23 por 7.650 menos
   el 9 %» contestó «Da 175.950.» en la ventana real. «Más/menos el N %» sobre un número o
   un producto es regla fija (`calculator._PERCENT_OVER`), porque el modelo la armaba mal, y
   al modelo el enunciado le llega con los números sin puntos de miles (`plain_numbers`):
   copiaba «1.500» a la expresión, donde vale 1,5. Medido de nuevo de punta a punta: 46 de 48.
   Un porcentaje sobre un total («vendí 23 unidades a 7.650 y pagué 9 % de comisión») el
   modelo se lo aplicaba a un solo factor. La consigna del paso de enunciados lleva la regla
   («primero el total entre paréntesis») y tres ejemplos como turnos ya contestados. Medido el
   20/11/2026 con la charla del núcleo sobre 66 enunciados: 54 con la consigna de antes, 66 con
   la nueva; la forma `(total)*(1±N/100)` rindió más que `*(100±N)/100`. Los juegos y los
   resultados están en `~/models/daimon/mediciones/2026-11-20/enunciados`.
3. **`_inject_knowledge`** pide a host-rs qué módulo del Cerebro corresponde y
   lo pega como texto. Hasta el 5/11/2026 había un experto **nativo** (un KV de
   `kernel + módulo` precompilado por `llama-server`): no sumaba aciertos (47/48
   en texto y en KV), con el kernel en el prompt llevaba la primera palabra de
   0,3 s a 29 s, y su `--swa-full` no dejaba entrar la MTP. Se sacó: llama.cpp
   ya reusa solo el prefijo que se repite. El roster vive en
   `services/host-rs/spores/public/` (38 módulos) y su manifiesto declara
   **19 dominios**.
   El 18/11/2026 se sumaron diez módulos de uso diario (ruff, Tauri, llama.cpp, systemd, Expo,
   Postgres, Drizzle, Woodpecker, Cloudflare Pages, RunPod), cada uno con su corpus en `corpora/`
   y generado con `scripts/build_knowledge_roster.py`. Medidos con la charla del núcleo (Gemma 4
   E2B), 8 preguntas de datos exactos por tres vueltas: 45 aciertos de 240 sin el módulo y 234
   con él; el ruteador eligió el módulo correcto en las 240. El armador corta cada módulo a 6000
   caracteres: un corpus más largo pierde su final sin aviso, así que los nuevos van enteros
   por debajo de ese tope.
4. **Genera local**, en streaming si el backend lo permite. Con
   `DAIMON_LOCAL_TEAM=1` el turno puede delegarse al auxiliar `daimon-helper`:
   sólo intents medidos, un único mensaje de usuario, sin dependencias
   conversacionales, sin imágenes ni tools. La respuesta conserva el
   identificador del modelo que realmente la produjo.
5. **Decide local o nube.** `policy.decide()` es la política formal, con modos
   `local_only` (default), `cloud_always` y `ask`. Si nadie eligió todavía (no hay
   `host.json`) y la PC no tiene un modelo, conectar una nube deja `cloud_always`:
   es la única que puede contestar (`server._cloud_if_nobody_chose`). El modo `hybrid` (local
   primero, escalar solo a la nube) se retiró el 26/9/2026: el Equipo
   (Arquitecto y Peón) cubre lo mismo, y un `hybrid` guardado o enviado se lee
   como `local_only` (`policy.parse_mode`, y `normalize_mode` en host-rs). Un turno está
   trabado si el modelo dijo explícitamente que no sabe, si se acumularon
   errores, o si la confianza cae bajo el umbral. Un turno con conocimiento
   inyectado (`domain_backed`) baja ese umbral a la mitad: el local *es* el
   experto del dominio y una duda blanda no debería pagar nube; un "no sé"
   explícito gana igual. Trabado en `local_only`, admite la duda; en `ask`, le
   pregunta a la persona. La nube sólo contesta en `cloud_always`.
6. **Vuelve como SSE** OpenAI-compatible, con eventos de fase que la UI muestra
   (`routing`, `local_thinking`, `quality_gate` y, sólo en `cloud_always`,
   `cloud_escalating`) además de los deltas. Si lo que quedó al final no es lo que se streameó (el
   turno terminó admitiendo la duda), el chunk de cierre trae un `replacement`
   con el texto definitivo. La voz entra del lado del cliente: `useChat` avisa cada vez que el
   stream completa una oración y el proveedor la sintetiza mientras siguen
   llegando las demás.

---

## 5. El equipo de código (modo Work y editor)

Dos módulos y un principio: **los agentes nunca escriben en el checkout del
usuario**. `git_workflow.py` tiene dos caminos.

- **Repos internos.** Se exige repositorio limpio, se crea una rama y un worktree
  propio bajo `.daimon-runtime/worktrees/`, y el trabajo llega al checkout de
  origen sólo por un merge **ff-only** explícito.
- **Carpetas externas** (el modo Work del chat, sobre cualquier carpeta de la
  máquina). Si no es un repo, se lo inicializa con excludes conservadores en
  `.git/info/exclude`, sin tocar el `.gitignore` de la persona. Se toma una
  **instantánea** del árbol actual, con cambios sin commitear y archivos sin
  trackear incluidos. El equipo trabaja en un worktree cortado de esa
  instantánea, y al final su diff se aplica con `git apply` al árbol de trabajo,
  **sin commitear**: la rama, el índice y el historial de la persona no se tocan.
  Los commits que Daimon sí hace usan una identidad pasada por `-c`, con la firma
  GPG apagada; nunca se escribe en la config del usuario. Las carpetas admisibles
  están limitadas por `DAIMON_EXTERNAL_ROOTS` (rutas absolutas separadas por
  `:`; por defecto, el HOME).

**Un solo chat (20/12).** No hay selector Chat/Work: la carpeta se adjunta desde el «+» («Adjuntar
carpeta»), como una foto, y vale para ese chat (uno nuevo la suelta; al abrir la app no queda ninguna
adjunta). Con carpeta, el pedido es trabajo ahí (`useWorkMode`: `mode` sale de `folder`); sin carpeta,
charla.

En el modo Work del chat, el permiso para cambiar archivos se pide **al mandar el pedido**
(`apps/shell/src/app/workPermission.ts`): «Permitir», «Permitir siempre en esta carpeta» (vale
mientras la app esté abierta y se revoca con «Volver a preguntar») o «Cancelar». Permitido, la
corrida sale con `run_mode: "auto"` y el host no vuelve a preguntar. En Ajustes → «Lo que hace
por su cuenta» se puede dejar de pedir. Los permisos que llegan a mitad de camino (Plan, Manual)
suenan y, con la ventana atrás, la app pide atención (`useApprovalAlert`).

`coding_workflow.py` es la entrada idempotente: `POST /v1/agent-kernel/coding-runs`
con objetivo, workspace, agente escritor (`writer_agent`), una referencia de
modelo (`model_ref`) y una `idempotency_key`; devuelve sesión, run y worktree.
Después vienen `/diff`, `/finish` (con el checksum del diff esperado) y
`/cleanup`. Con `session_id`, el pedido sigue una sesión de código que ya existe:
la corrida nueva va en la misma sesión y el mismo
worktree (con los cambios de antes) y recibe los pedidos y respuestas anteriores
(`policy.previous_turns`, que `prompts._execution_prompt` pone arriba). Si el worktree ya no
está (se integró, o se soltó), la sesión sigue con una copia nueva de la carpeta
después de mergear. Las copias no se acumulan (24/11): al terminar una corrida, si la sesión quedó
quieta y su copia está intacta (sin cambios ni commits propios), la copia y su rama se van
(`release_idle_copy`, avisado por `worker.on_task_settled`); al arrancar, el host suelta las intactas
que quedaron y los restos del runtime (`release_idle_copies`, `drop_leftovers`: una copia que ninguna
sesión reclama sólo se va si no guarda trabajo y está en una rama `daimon/`; una cuyo repo
desapareció espera 14 días); y borrar una sesión se lleva su copia. Una copia con cambios sin
integrar no se toca; cada corrida guarda su copia en `policy.git`, así el diff de una vieja no
sigue a la nueva. Si la carpeta es otra, arranca una sesión nueva; si la sesión todavía trabaja, 409. La app
lo manda desde la sesión abierta del Editor y desde el hilo de Work de cada chat, y dibuja
los pedidos anteriores arriba del activo (`EarlierRuns`).

El escritor por defecto es **`native-coder`** (`CodingRunCreate.writer_agent`),
un agente propio que corre dentro del host, no un CLI externo: usa las tools
de `daimon_host/agents/workspace_tools.py` (`file_read`, `file_write`,
`file_edit`, `list_dir`, `grep_search`, `run_command`, cada ejecución acotada
a SU worktree) y el loop de tool-calling de `daimon_host/agents/openai_agent.py`
contra el endpoint que resuelve `model_ref` con la gramática de
`daimon_host/agents/endpoints.py::resolve_agent_endpoint` (`""`/`local` → el
`llama-server` local; `cloud` → la conexión de proveedor activa; `connection:<id>`
o `connection:<id>/<modelo>` → una conexión concreta del `ProviderConnectionStore`,
compartido desde `AppState.provider_connections`). No hay degradación
silenciosa: una referencia sin resolver hace fallar la corrida en vez de
responder con el modelo equivocado. El confinamiento vale también para
`run_command`: sus argumentos pasan por el mismo resolvedor de rutas que las
demás tools (`daimon_host/agents/workspace_policy.py`), así que un `cat` o un
`git diff --output=` no alcanzan nada fuera del worktree, y el hijo corre con
el entorno saneado de `daimon_host/child_env.py` — el mismo que usan los CLIs
de suscripción — para no heredar las API keys del host. Además corre
**encerrado** (`daimon_host/agents/sandbox.py`, bubblewrap): `pytest`, `pnpm test`
o `cargo test` ejecutan código que el agente escribió, y sin encierro ese código
llegaba al host por el 127.0.0.1 (que acepta sin clave a los procesos locales sin
`Origin`) y podía aprobar sus propios pedidos, o leer los archivos de claves. El
encierro le da una red propia y vacía, su propio espacio de procesos (si se lo
corta, muere todo lo de adentro), el sistema de sólo lectura con las carpetas de
claves tapadas, y el worktree como única carpeta escribible (ninguna para el
revisor). Lo que escriba en la carpeta personal va a una capa que se tira al salir
(`--tmp-overlay`, bubblewrap 0.11); con uno anterior, como el 0.9 de Ubuntu 24.04,
`_disposable_home` arma esa carpeta en memoria con lo de la persona montado de sólo
lectura: crear anda igual, pero pisar algo que ya existía falla. `DAIMON_AGENT_SANDBOX`: `auto` (por defecto; sin `bwrap` corre como
antes y lo avisa), `required` u `off`. En un monorepo, `run_command` acepta `cwd`
(una carpeta del worktree): el comando arranca ahí, sus rutas se leen desde ahí y
siguen sin poder salir del worktree, que sigue siendo lo único escribible. El
entorno de pruebas (`daimon_host/agents/verify_env.py`) prepara además el Python de
cada subproyecto con su propio `pyproject.toml` (hasta 3 niveles y 6 subproyectos,
con un solo plazo para toda la preparación; el JavaScript lo instala la raíz), y un
comando que corre en esa carpeta usa ese entorno. Lo que queda afuera (por el tope,
el plazo o una instalación que falla) se le dice al agente en la nota del entorno. El techo
de pasos del agente es 60; `DAIMON_AGENT_MAX_STEPS_CAP` lo sube para medir.
Con `DAIMON_CLOSE_TESTS=1` (lo prende el perfil de código de Mellum), cuando el modelo quiere cerrar
el agente corre las pruebas de los archivos que escribió
(`daimon_host/agents/close_tests.py`: su prueba por nombre y las que lo importan,
desde la carpeta de su proyecto, encerradas) y, si fallan, le objeta el cierre con
la salida, hasta dos veces. Siempre, si a vitest le pasan un archivo fuente o la
suite entera vence, la respuesta de `run_command` trae cuáles son las pruebas de
ese archivo o de lo que cambió.
`native-reviewer` es el
mismo agente con `allow_writes=False`: mismas tools de lectura, sin
`file_write`/`file_edit`/escritura por `run_command`. Los CLIs de suscripción
(`claude-code`, `codex`,
`opencode-qwen`, y sus variantes de review) siguen disponibles enteros —
`writer_agent` sólo elige cuál corre.

Además del plazo, cada comando del agente tiene un **tope de memoria**
(`daimon_host/agents/memory_guard.py`): se mide lo que ocupa con todos sus
procesos hijos (pytest, vitest y sus workers) varias veces por segundo y, si pasa
del tope, se mata el árbol y el modelo recibe `error: el comando pasó de N MB…`.
No es teórico: el 10/11/2026 una prueba corrió un analizador escrito por el modelo
que no avanzaba y agregaba datos para siempre; llenó 16 GB en dos minutos y
congeló la máquina. `DAIMON_AGENT_MEMORY_MB` cambia el tope (4096 por defecto;
`0` u `off` lo apagan; un valor que no se entiende deja el de fábrica). Vale con
y sin `bwrap`, y sólo en Linux (se lee `/proc`). No cubre lo que un comando
escriba en los `tmpfs` del encierro (`/tmp`, `~/.cache`): eso es memoria que no
figura en ningún proceso.

**Etiquetas de modelo.** `daimon_host/model_tags.py` define dos —
`arquitecto` y `peon` (Arquitecto · Peón), los dos puestos del Equipo— y la
traducción de un destino a `model_ref` (`TagTarget.model_ref`). Hasta el
27/9/2026 había una tercera, Sensei, que nunca se usó y se fue con el modo
Sensei del chat; una asignación vieja a `sensei` se ignora al leer. Una
etiqueta se pega a una conexión del `ProviderConnectionStore` (campo `tags`:
etiqueta → modelo concreto de esa conexión) o al destino reservado `local`
(`local_tags` en `provider-connections.json`; un archivo sin esa clave
significa "las dos en local", que es como nace — `DEFAULT_LOCAL_TAGS`), y
resuelve a `connection:<id>/<modelo>` o a `local`. Cualquiera de las dos puede
ser local o de la nube: una instalación sin modelo local usa dos modelos de la
nube. La semilla no es un fallback: una lista vacía explícita queda vacía, y
una etiqueta sin destino es un error con motivo. Una etiqueta vive en un solo
lugar; en modo Manual, borrar la conexión la deja sin destino, nunca la
reasigna. Las rutas `GET|PUT|DELETE /v1/provider-connections/tags[/{tag}]` la
listan, asignan y sueltan; `PUT` con `target: "local"` y un `model` es 400.

Cada puesto guarda también su **esfuerzo** de razonamiento (`PUT /tags/{tag}/effort`, `null` es
Default), que rige cuando corre el Equipo.

Cada puesto tiene además un **modo**, que vive en el host junto a las etiquetas
(`default_tags` en `provider-connections.json`; `PUT /tags/{tag}/mode`). En
"Por defecto" el host resuelve el destino al pedirlo
(`ProviderConnectionStore._default_target`: el Arquitecto con la conexión en
uso, el Peón con el local; sin nube en uso, los dos locales), así que sigue a la
nube sin que ningún panel esté abierto. En "Manual" rige lo asignado a mano;
asignar es pasar a Manual, y pasar a Manual fija lo que venía resolviendo. Un
archivo anterior a los modos que ya tenía etiquetas asignadas se lee como
Manual. El Cerebro → Modelos muestra los dos puestos como casilleros
(`TeamSlots`, dentro de `ApiKeySection`), con el modo que dice el host; en
Manual se elige cualquier modelo que trae la API de un proveedor conectado, el
local o un CLI por suscripción (que no es una etiqueta: cambia quién escribe o
quién revisa, y se guarda en el navegador). Los
proveedores que ofrece esa vista (`API_PROVIDERS` en
`apps/shell/src/app/providers/catalog.ts`) tienen que tener su endpoint y modelo
de arranque en `_PROVIDER_PRESETS` del host: son dos copias de la misma lista y
`test_every_provider_tile_of_the_shell_connects_with_just_a_key` las compara.

`POST /coding-runs` pide el modelo de una de tres formas, excluyentes
(`CodingRunCreate` rechaza el body si vienen dos): `model_ref` (un modelo
concreto), `model_tag` (una etiqueta; sin ninguna, `DEFAULT_TEAM_TAG` = Peón)
o `team: true` (el Equipo). El host resuelve **al crear la corrida y antes de
cortar el worktree** (`CodingWorkflowService._resolve_model`); sin destino,
409 con el nombre de la etiqueta y nada queda atrás. Ese `model_ref` lo usan
**todos** los agentes de la corrida: los nativos por el loop de tools, y
coordinador, investigador y constructor (`_run_model_agent`) por un
`OpenAICompatBackend` con el mismo `AgentEndpoint`. Esos tres son una sola
llamada al modelo, **sin herramientas y sin ver el repo**: si el modelo
responde pidiendo una herramienta, la tarea falla en vez de darse por hecha.
Por eso, con el escritor nativo, investigar lo hace `native-researcher` y
diseñar `native-planner`, que sí leen el repo; los de sólo modelo quedan para
los escritores por CLI y para el equipo de análisis del chat.

**La vía corta** (`CodingRunCreate.short`, `coding_workflow._short_path`): con el
escritor nativo y el modelo local, la corrida es programar → revisar, sin
investigador, planificador ni coordinador, porque el programador nativo lee el repo él
mismo. El cierre lo dan los dos: el programador dice qué tocó y qué verificó, y el revisor
si conviene integrar. El coordinador se sacó de la vía corta el 16/11/2026: con Mellum
tardaba 60–66 s en repetirlos. Medido el 13/11/2026 con Mellum en la PC: un arreglo de una línea tardó
974 s, de los que 775 fueron del investigador y 74 del programador. Además, el
banco que mide a Mellum corre al programador solo. Con la nube, en Plan o
Consulta, con el Equipo o con un escritor por CLI, la corrida sigue larga.
`short: true/false` en el pedido la fuerza en cualquiera de los dos sentidos, salvo en esos
casos (Plan, Consulta, Equipo, escritor por CLI), que van siempre por la larga.

**Que el modelo local lea menos: lo que se probó y se sacó.** Con Mellum, los expertos corren
en el procesador y lo nuevo de cada vuelta se lee a 6–45 tokens/s: cada archivo que abre cuesta
30–60 s, y el 76 % de lo que lee en el banco son archivos abiertos con `file_read`. Para bajar eso
se probó un índice de código en Rust (`daimon-code-index`, tree-sitter + BM25, adaptado de XERJ)
con dos usos, y **se sacó el 15/11/2026** porque ninguno mejoró la nota:
- Los pasajes que responden la tarea detrás del mapa del repo: con el investigador de Consulta y
  3 preguntas (14/11), Mellum siguió abriendo los archivos aunque el índice le pusiera primero la
  respuesta, y fue más lento en 4 de 5 corridas.
- El esqueleto de un archivo largo en `file_read` (firmas con su línea, cuerpos plegados): el
  replay sin modelo prometía −24 % de lectura, pero en el banco h60 (60 tareas, apareado contra
  main) la nota quedó igual (0,296 contra 0,302, IC95 de la diferencia [−0,089, +0,085]) y leyó
  **más**: +10 lecturas y +16 turnos por tarea, +39 % de tokens, +26 % de tiempo y 11 intentos
  sin pasos contra 4. A 167 de los 229 archivos que recibió como esqueleto (73 %) los volvió a leer
  de a tramos.
El código se sacó.

Medido y **sacado del código** el 15/11/2026 (si no suma, no se mantiene apagado; está en la
historia de git, main hasta `ed355ce5`): las herramientas del Peón (`DAIMON_LINE_EDITS`,
`DAIMON_PEON_TOOLS`, edición por número de línea, `find_symbol` y `run_tests`: con Mellum la nota
bajó de 0,338 a 0,232 y 10 intentos se quedaron sin pasos, porque leía un 58 % más), el
verificador en paralelo (`DAIMON_AUTO_VERIFY`: 0,33 y 0,43 contra 0,53 y 0,48 sin él), los avisos
de documentación (`DAIMON_DOC_HINTS`: sin diferencia en dos versiones), «reglas primero»
(`DAIMON_RULES_FIRST`: 0,600 y 0,637 contra 0,654 sin ella, con Gemma) y la consulta a Context7
(`DAIMON_DOCS_DOWNLOAD`: mismos aciertos y ~2 s más de primera palabra), y el escudo de nombres
(«¿quisiste decir…?» en un `ImportError`/`NameError`, que venía prendido: en el banco del 7/11 su
diferencia fue ruido). Descartado sin código que
sacar: el tope de pensamiento del programador (512 o 1024: ahorra ~20 % de tiempo y baja la nota)
y el del revisor (`thinking_budget_tokens` corta cada respuesta y el agente da más vueltas). Con
este modelo, darle más herramientas o más contexto no le baja la exploración.

**Una respuesta final cortada** en el tope de tokens no se entrega como si estuviera completa:
el agente le pide que siga desde donde quedó (hasta 3 veces) y pega los pedazos; si sigue
cortada, sale con la marca «[Daimon: la respuesta quedó cortada en el tope de tokens]» y
`output_truncated: true` en la metadata del artefacto. Antes sólo se miraba al escritor de
código: el 15/11 una Consulta entregó su informe cortado a mitad de palabra como terminado.

**Lo que está haciendo, en vivo.** Antes de cada vuelta del modelo y de cada herramienta, el
agente avisa en castellano qué hace («Pensando el siguiente paso…», «Leyendo precios.py»,
«Corriendo python -m pytest -q»; `agents/step_text.py`). Mientras el modelo piensa dice qué acaba de hacer («Leí precios.py · pensando el siguiente paso…»): leer tarda milisegundos y la app mira cada 2 s, así que eso es lo que se alcanza a ver. El aviso queda en memoria por tarea
(`agent_kernel/progress.py`, no va a la base y se borra al terminar la tarea) y
`GET /v1/agent-kernel/runs/{id}` lo devuelve como `progress` de cada tarea. La conversación de la
corrida (chat y Editor) lo muestra bajo la tarea en curso, con los segundos del paso y un punto
que late. Un aviso que falla no frena la corrida. Con el modelo local un paso tarda minutos, y un
«trabajando…» quieto parecía colgado (16/11).

**Lo que ya hizo, paso por paso.** Cada herramienta terminada se anota con lo que salió
(`step_text.trace_entry`): el comando con su salida y su código (uno que termina mal se marca), la
edición con lo que sacó y lo que puso; de una lectura sólo el nombre. Mientras la tarea corre vive
en memoria (`progress.record`, con tope de pasos y de texto) y viaja como `steps` de la tarea; al
terminar se guarda con el resultado (`result.steps`), y también si falla o la cortan
(`store.keep_task_steps`). No va al prompt de la tarea siguiente ni al artefacto. El hilo
(`components/editor/RunSteps.tsx`) lo lista bajo cada tarea: abierto mientras corre, plegado al
terminar; tocar un paso abre su salida o su cambio, y un comando se puede ver en la Terminal del
Editor. Antes sólo existía el paso en curso y se pisaba (19/11).

**Tareas y pasos.** Una corrida tiene tareas (Implementar, Revisar); cada tarea, pasos. Debajo del
cuadro del Editor, a la izquierda de la fila del modelo, un badge (`RunBanner.tsx`, `useRunTasks`)
lleva el ícono de cómo va la corrida y por qué tarea va («2/5»); tocarlo abre las tareas en la columna de
la derecha (28/12) o, si no hay lugar, en un recuadro arriba del cuadro; cerrarlas lo devuelve al badge. El hilo no lista las tareas que todavía
no empezaron. En el chat es igual desde el 1/12: el badge va en la fila de abajo del cuadro y las tareas van al costado, o arriba si hay otro panel abierto. El pedido de permiso es un recuadro con lo que va a hacer a
la vista y el botón de permitir relleno (`permissionCard.ts`, el mismo en Editor y chat).

**La tarjeta de la corrida** (`components/editor/RunView.tsx`, chat en Work) muestra sólo lo que
necesita de la persona: el permiso en castellano llano («¿Dejás que cambie archivos?», trabaja en una
copia aparte), «Ver cambios» y, recién después de verlos, «Integrar»; integrado, no queda nada para
apretar. Las tareas van en el orden en que corren (`inExecutionOrder`: el host las crea juntas y
salían al revés), los mensajes no muestran identificadores ni el checksum, y cada corrida tiene su
tarjeta (lo que dijo un comando de la anterior no queda pegado).

**El cierre** (`coordinator`) integra lo que hizo la corrida y nada más: no consulta la memoria
personal y su consigna pide 3 a 6 líneas, sin inventar nombres, fechas ni pendientes. El 16/11
cerraba un arreglo de código citando un bot que le llegaba por la memoria.

**El navegador** (`browser_agent.py`) ve la página como el árbol de accesibilidad de lo que está
cerca de la pantalla. Para leer un artículo o una documentación tiene `read`: el texto principal
entero (`main` o `article`, si no el cuerpo; `browser_session.page_text`) en tramos de 6000
caracteres. En `notes` el modelo anota lo que le sirve: lo leído se va en el paso siguiente, lo
anotado viaja en cada pedido y en la respuesta final. Probado el 15/11 con los mismos 12 temas de
investigación y DeepSeek Flash (una pasada por versión): antes terminaban 1 y 3 volvían vacíos,
con 78 scrolls; con `read`, terminaron 5, ninguno vacío y 3 scrolls, en el mismo tiempo. El tope
de cada respuesta es 800 tokens en local y 4000 en la nube (`LOCAL_MAX_TOKENS`,
`CLOUD_MAX_TOKENS`): con 1500, DeepSeek razonaba, sumaba notas y el JSON llegaba cortado.

Sólo una corrida sin
`model_ref` (las viejas, el equipo de análisis del chat) usa la nube o el
local del chat.

**El Equipo** (`agent_kernel/equipo.py`, `agent_runtime/equipo_agents.py`).
La corrida nace con el modelo del Arquitecto (`model_ref`) y el del Peón
aparte (`peon_ref`), y con una sola tarea: la spec del Arquitecto, que lee el
repo sin escribir y devuelve JSON con micro-tareas (como mucho 12). La persona
la aprueba una vez (`plan:approve`; sin modo, el Equipo corre en Plan) y esa
aprobación cubre todas las escrituras del Peón (`approved_in_run`). Después,
de a una: el Peón hace la micro-tarea k con su modelo y el Arquitecto la revisa
(`{"approved": ...}`); aprobada, sigue la k+1 o el cierre; devuelta, el Peón
la rehace con la corrección, hasta `MAX_CORRECTIONS` = 2, y a la tercera la
corrida falla con lo último que pidió el Arquitecto. Las tareas se crean de a
una: el worker agrega lo que sigue **antes** de completar la que terminó, o la
corrida se quedaría sin pendientes y se cerraría sola. `equipo.py` es el único
juez de la spec y del veredicto: una forma inválida es un error con motivo.

Los tres roles arrancan igual, para que el modelo local reuse lo que ya leyó el
anterior (`shared_prefix`, `_shared_prefix_prompt` en `agent_runtime/model_agents.py`).
Tienen un solo system corto (`_EQUIPO_SYSTEM`), y las tools ya eran las mismas,
porque el sólo lectura se hace cumplir al ejecutar. El pedido empieza por las
reglas del repo y el mapa, armado con el objetivo de la corrida y no con el texto
de cada tarea; después van el papel del rol, el aviso del entorno de pruebas y la
tarea. Medido el 12/11 con Mellum sobre este repo: el Peón y la revisión
pasaron de releer unos 3100 tokens (23 s) a leer 228–304 (2–3 s). Las reglas
siguen en el pedido y no en el system, porque con Gemma se cumplieron 0 de 3
veces en el system (21/10).

En la sección Código del shell, la barra
izquierda muestra sólo las sesiones. Arriba del chat hay una barra
(`components/editor/ChatToolbar.tsx`) con el nombre de la sesión y un ícono por
panel —Resumen, Terminal, Cambios, Navegador, Carpeta y Git—: un toque abre el
panel a la derecha del chat y otro lo cierra (`togglePane`). Los abiertos se
apilan (`app/paneStack.ts`) y la columna derecha existe sólo si hay alguno.
Carpeta (`FolderPane`) es la carpeta de trabajo en una línea más su árbol; elegir
un archivo abre el panel Editor. Resumen (`components/editor/SummaryPane.tsx`),
abierto al entrar, tiene Entorno, Contexto, Modelos (los proveedores conectados), Resultados, Cambios y
Tareas en segundo plano, separados sólo por líneas; los bloques se reordenan
arrastrando su agarradera (eventos de puntero) o con las flechas, y el orden se
guarda (`app/summaryOrder.ts`). Las cuentas viven en `app/runSummary.ts`. Contexto sale de la metadata
del artefacto `agent-output`: cada tarea del agente nativo anota
`context_used` (los tokens del último pedido, no la suma) y `context_window`
(`DAIMON_CTX` en local, que `scripts/daimon` y `daimon.ps1` le pasan al host desde
`.daimon-runtime/local-model.env`; `null` si no se sabe, y entonces no hay porcentaje).
Se actualiza al terminar cada tarea, no paso a paso. El Resumen lee el diff
con su propio `useRunDiff`, y leerlo no es revisarlo. Abrir Cambios tampoco:
la persona lo marca con "Marcar
como revisado" (o con `/diff`, que lo imprime entero), atado al checksum que vio,
y ése es el checksum que el host exige para integrar. Si el diff cambia, Cambios
vuelve a pedir la marca; la sugerencia "Integrar" del cuadro sólo mira que haya
una, así que en ese caso es el host el que rechaza integrar, con su mensaje.

**Modo selección del Navegador** (23/12, sólo en la app de escritorio). El puntero de la
barra marca elementos de la página; cada uno queda como ficha numerada en el cuadro de
escritura y viaja con el pedido como `elementos-marcados.txt` (componente de React, texto,
selector, estilo). La página es ajena: no tiene comandos de Tauri, la app le pregunta cada
250 ms (`browser_pick` evalúa `picker.js`), lo que contesta se revisa en
`app/pickedElements.ts` y no viaja lo que haya cargado en los campos.

En el shell, el selector de modelo del Editor —y el del chat en modo Work
(`WorkModelSelect`)— ofrece los modelos concretos y, debajo, "Equipo" con el
modelo de cada puesto (sin modelo para alguno, deshabilitado con el motivo).
Es una sola elección para toda la app (`daimon.team`,
`apps/shell/src/app/teamChoice.ts`). `teamChoiceFor`
(`apps/shell/src/app/agentModels.ts`) es el único lugar que decide qué forma
viaja, y `modelChoiceWireFields` la única traducción a las claves del body.
Cada paso de la corrida lleva un sello (`AgentBadge`): Arquitecto / Arquitecto
· revisión / Peón, con el modelo que respondió y el veredicto de cada
revisión. Opus y Fable entran por la conexión `openrouter`; no hay adaptador
nativo de Anthropic.

### Modelos del selector

Una API como AI/ML trae cientos de modelos; el selector ofrece sólo los que la persona **tildó** en
la cajita de esa API (Cerebro → Modelos), guardados por conexión en `chosen_models`
(`PUT /v1/provider-connections/{id}/chosen-models`). `GET /v1/cloud/models` arma la oferta con
`ProviderConnectionStore`: de la nube activa, sus tildados y el modelo en uso (`shown_models`); de
las otras conexiones con clave, sus gratis (`free_elsewhere`) y sus tildados (`chosen_elsewhere`).
Elegir uno de otra API no cambia la nube activa: el turno va a la conexión dueña (`chosen_owner`).
Lo que cambia la lista avisa en el shell con `announceChosenModels` (`app/chosenModels.ts`) y quien
la muestra la vuelve a pedir.

También se pide con palabras («agregá muse ember de aimlapi al selector»): el núcleo es
`model_choice.choose_models`, y un nombre que calza con varios modelos no se tilda, se pregunta
cuál. Cómo llega el pedido depende de dónde se escribe:

- **Charla**: la herramienta `elegir_modelos` (`tools/choose_models.py`) la dispara un verbo de
  sumar o sacar junto con «selector», «tildados» o el nombre de una API conectada, antes del modelo.
- **Work y el Editor**: flujo híbrido. Un filtro barato (`might_be_work_request`) deja pasar lo que
  puede ser del selector; el modelo local lo interpreta con un esquema JSON estricto
  (`interpret_work_request`) y, si no contesta, decide el detector de palabras. El plan viaja en
  `policy.selector_plan` y la corrida (`run_mode` `selector`) tiene un solo agente, `elegir-modelos`,
  que lo aplica sin pasar por ningún modelo.
- **Agentes**: tienen la herramienta `elegir_modelos` con el mismo núcleo.

La última fila del Equipo es el **Mecánico** (`MecanicoSection`, `GET`/`PUT /v1/traje/cuidador`):
quién repara los motores y adapta el sistema al hardware. Nube, Local o Nadie; con Nadie no se
repara nada solo.

`agent_kernel/` es el almacén durable: SQLite en WAL con siete tablas
(`agent_session`, `agent_run`, `agent_task`, `agent_approval`, `agent_artifact`,
`agent_event`, `agent_idempotency`). El contrato HTTP evita a propósito
conceptos de UI, para que un store Postgres pueda reemplazarlo.

`agent_runtime/` es sólo el ejecutor. `AgentKernelWorker` reclama tareas por
las mismas leases que usaría un worker remoto, las mantiene vivas con
heartbeats, ejecuta una capacidad y confirma artefactos y resultados por el
store. Si el host se cae quedan leases recuperables, no un loop en memoria
perdido. Con el plazo vencido, lo que este mismo worker sigue corriendo no se da por perdido
(`lease_next(alive=…)`): al volver de una suspensión el reloj salta y vencen todas de golpe.
Los agentes de suscripción (Claude, Gemini, Codex) piensan afuera y tienen su propio cupo, de
cuatro; los del modelo de esta computadora siguen siendo dos (`worker.queue_ahead`). La que espera
lo dice en su `progress`.

La ventana instalada abre a la vez que el motor. Lo que le pide antes de que atienda espera (`app/hostStart.ts`, sobre
`fetch`): la puerta (host-rs) contesta 502 en el acto, casi todo se pide una sola vez al abrir y no se leía más. Lo que
decide a qué modelo va un mensaje (programas instalados, conexiones, nube y modo) arranca con lo último que contestó el
motor (`hooks/useLastSeen.ts`): el selector muestra lo elegido desde el primer cuadro y un pedido mandado en esos
segundos sale con eso. No poder preguntar no cuenta como «no está».

La ventana pregunta por cada corrida cada 2 s. Una respuesta vieja se descarta sólo si ya entró una
más nueva (`replyOrder`, en `@daimon/core`), y con una sin contestar no sale otra: antes, con la
computadora cargada, cada respuesta llegaba «vieja» y la tarea terminada seguía «trabajando».

Las acciones privilegiadas (`code`, `browser`, `computer` y los
escritores `native-coder`, `claude-code`, `codex`, `opencode-qwen` y el
`peon` del Equipo) piden
aprobación; `native-reviewer`, al no escribir, no la necesita.

**Ojos y manos afuera (Linux).** Todo lo que usa la computadora pasa por Hablationx
(`hablationx/`, ver `docs/hablationx.md`), con un solo gestor de sesiones compartido
(`hablationx/manager.py`, armado en `server.py`): la pantalla se ve por el portal
`ScreenCast` y las manos son el portal `RemoteDesktop` (`helpers/hablationx_portal.py`);
el sistema pide permiso la primera vez y el token queda en
`~/.config/daimon/remote-desktop.token` (0600). Los controles con nombre salen de la
accesibilidad (`linux_eyes.py` corre `helpers/atspi_snapshot.py` con el Python del
sistema) y se le dan numerados al modelo; si la imagen va a un modelo de nube, la
corrida lo avisa con un evento `cloud` que no se calla en ningún nivel. Cuánto
pregunta lo deciden los tres niveles de `computer_policy.py` (`confirm_each`,
`plan_then_act` por defecto, `act_silently`), y en ninguno escribe en un campo de
contraseña. Tres caminos abren una sesión: el átomo (voz), el modo «compu» del chat
(`useHablationxChat`) y el «arreglá esto» de la pantallita (`/v1/computer/runs`,
traducido por `hablationx/follow.py`); el `computer:control` del kernel la corre
sin nadie mirando (`run_unattended`: lo que pide permiso se contesta que no). En el
shell, una orden dicha con Alt+Z o escrita en la pantallita (`app/screenAction.ts`)
con las manos prendidas arranca la corrida (`hooks/useScreenAction.ts`) en vez de ir
al chat; la pantallita la cuenta, pregunta Sí/No y la corta con Parar o la cruz
(`hooks/useScreenActionRun.ts`). El interruptor vive en Ajustes y viene apagado.

**Modos de la corrida de código** (`CodingRunCreate.run_mode`, el selector
Auto/Manual/Plan/Consulta del editor). Los tres primeros cambian qué se le
pregunta a la persona antes de escribir, no quién puede escribir; el cuarto no
escribe:

- **auto**: el escritor arranca sin pedir `workspace:write`.
- **manual**: cada `file_write`, `file_edit` y `run_command` del escritor espera
  un sí (`WorkspaceTools.step_gate`). Es una aprobación *de paso*
  (`request_step_approval`): la tarea no suelta el lease ni vuelve a la cola, la
  corrida pasa a `waiting_approval` y el presupuesto de tiempo se pausa mientras
  espera. Un no vuelve al agente como error del paso, no tumba la corrida. Sólo
  el nativo puede frenar a mitad de camino, así que un CLI pedido se reemplaza
  por `native-coder` y la política guarda `writer_agent_requested`.
- **plan**: el diseño lo hace `native-planner` (el nativo sin escritura, con
  prompt de plan) y la implementación pide `plan:approve` con el plan en el
  payload, en lugar de `workspace:write`.
- **ask** (Consulta): una sola tarea, `native-researcher`, que lee el repo y
  contesta. No hay implementación, revisión ni aprobación; con el Equipo
  elegido contesta el modelo del Arquitecto y no se arma spec. Es el camino
  para informes y preguntas. El Editor manda por acá toda pregunta aunque esté
  elegido otro modo (`runModeFor` en `app/runMode.ts`, con el detector del
  modo Work, `detectWorkIntent`); un pedido de cambio respeta el modo elegido.
- sin modo: lo de siempre, un `workspace:write` antes de implementar.

**Aprobaciones externas**. Lo que sale
de la máquina (mandar un correo, publicar, aceptar, borrar) se pide con
`external: true`; un correo (`mail.*` o `mail:*`) es externo aunque el pedido diga
lo contrario. El kernel guarda la huella del contenido (`payload_hash`,
SHA-256 del tipo y el payload en JSON canónico) y su vencimiento (`expires_at`,
30 min). Aprobar exige devolver esa huella; vencido (al aprobar o al ejecutar),
queda `expired` y el run falla con `approval_expired`. Quien ejecuta reclama el
pedido una sola vez (`claim_approval`: `approved → executing`, guarda
`claimed_by` = `máquina:pid`), manda el payload que le devolvió el reclamo y lo
cierra con `finish_approval` (`done`, `failed` u `outcome_unknown`). Al arrancar,
el host pasa a `outcome_unknown` lo que reclamó un proceso que ya no existe, y no
lo reintenta. Uno aprobado y nunca reclamado vence pasados 2 minutos, al arrancar o al
mirar las propuestas: el margen es por otro host que comparta la base y esté entre aprobar y
reclamar. Una sesión con un correo aprobado, en ejecución, enviado o en duda no se borra: sin ese
registro, un resultado incierto se reenviaría a ciegas.

**Clave de aprobación** (`approval_key.py`). Aprobar cualquier pedido (también un paso de
Manual, `workspace:write` o `plan:approve`: un agente no se autoriza a sí mismo), y reclamar o
cerrar uno externo, exige la cabecera `x-daimon-approval` igual al contenido de `approval.key`,
que vive en la carpeta de configuración de la persona (`~/.config/daimon/`, o
`%APPDATA%\daimon\` en Windows). Sin la cabecera correcta responde 403 y el pedido
queda como estaba; rechazar no pide la clave, porque no autoriza nada. Por eso los pasos del
Equipo se aprueban sólo desde la app de escritorio, en la máquina del host: en el navegador se
pueden rechazar, no aprobar. La clave
protege de los agentes encerrados (`secret_paths()` les tapa la carpeta) y de todo
lo que sólo llega por HTTP. No protege de un proceso sin encerrar del mismo usuario
que pueda leer `~/.config/daimon`: ese la puede leer. **Sin `bwrap` en modo `auto`**
los comandos del agente corren sin encierro, así que la clave NO queda protegida de
ellos: un comando del agente puede leerla y aprobar un pedido por HTTP. Por eso el
encierro es parte de la protección; con `bwrap` instalado, `test_sandbox_clave_aprobacion.py`
comprueba que `cat` de la clave falla dentro del encierro. Esta máquina lo tiene; no hay
bloqueo duro si falta, sólo el aviso del log. En Windows el archivo no queda
en 0600 (no hay modo POSIX): la protección es la de la carpeta `%APPDATA%`. Si el
archivo no se puede crear o leer, el host arranca con un aviso y los externos
quedan cerrados. Un run terminado (`completed`, `failed`, `cancelled`) no aprueba
nada, y cancelarlo retira sus externos pendientes (`withdrawn`, por `system`).

Los nativos que sólo leen (`native-researcher`, `native-planner`,
`native-reviewer`) pueden quedarse sin pasos: en ese caso se les pide una vez
más, ya sin herramientas, que entreguen lo que encontraron y digan qué les
faltó mirar (`ran_out_of_steps` en los metadatos de la tarea). El que escribe
no tiene esa salida: un cambio a medias no es un resultado y la tarea falla.

---

## 5 bis. Bots

Un bot es un agente con nombre, misión y cara propia (los ojos y la carcasa del
monitor). Vive en el host, en `daimon_host/bots/`, para que el escritorio y el
teléfono vean lo mismo.

- **Hilos.** Cada bot tiene una sola conversación. Hay además un hilo fijo que no
  es un bot: el del creador, **Mr. Bot Boss** (`CREATOR_NAME` en `bots/store.py`,
  que viaja en `GET /v1/bots`; el id del hilo sigue siendo `daimon`). El chat
  principal sigue aparte.
- **Un turno** (`bots/turn.py`) corre sobre el bucle de herramientas del agente
  nativo (`agents/openai_agent.py`), no sobre el chat: el chat no deja que el
  modelo elija herramientas. Para eso el bucle acepta historial y transmite la
  respuesta por partes. Las herramientas propias son dos (las del reloj y las del
  correo van más abajo): `crear_bot`, sólo en el hilo del creador, que **no crea**
  sino que deja una ficha pendiente; y `editar_bot`,
  sólo en el hilo de un bot, con la que se cambia a sí mismo. El bot nace cuando
  la persona confirma la ficha.
- **El modelo y el esfuerzo** son de cada bot (`model` es una referencia de
  `resolve_agent_endpoint`: `local`, `cloud` o `connection:<id>/<modelo>`;
  `effort` es una variante de `reasoning_variants`, vacío = la del proveedor).
  Un bot nace con el ajuste general (`/v1/bots/settings`), que es también el de
  Mr. Bot Boss; `/v1/bots/models` lista lo que se puede elegir. El esfuerzo sólo
  viaja si ese modelo lo tiene. Un bot no puede cambiarse el modelo con
  `editar_bot`: decide si su charla sale de la máquina, y eso lo elige la persona.
  Si no resuelve, el turno falla y lo dice; no contesta otro modelo.
- **La transmisión** es SSE con eventos `user`, `delta`, `step`, `draft`, `bot` y
  al final `done` o `error`. El turno corre en una tarea aparte de la conexión:
  si quien escucha se va, el bot termina igual y la respuesta queda guardada.
- **Fallas.** Un turno que falla deja guardado el mensaje de la persona y un
  mensaje `failed` con el motivo; `retry` lo vuelve a correr sin duplicar la
  pregunta. Borrar un bot lo archiva: nada de esto borra filas.
- **El reloj** (pieza 4). Un bot se programa con
  sus herramientas (`programar`, `ver_programadas`, `quitar_programada`):
  recordatorios de texto fijo, que no despiertan al modelo, y tareas, que corren
  como un turno del bot (`BotTurns.run_scheduled`) y callan si no hay nada que
  contar. Los horarios (`bots/schedule.py`): `en 20m`, una fecha, `cada 2h` o
  cron, en la zona de la PC. `bots/jobs.py` guarda las programadas y el contador
  de despertares; `bots/clock.py` da una vuelta cada 30 s, reclama lo vencido con
  `claimed_by` = `máquina:pid` (`process_claim.py`, el mismo de las aprobaciones),
  no pisa una charla en curso, reintenta con espera `min(60, 2^n)` min y pausa al
  quinto fallo, y frena las tareas al tope del día del bot (`daily_wakeups`, 48).
  Arranca con el host (`DAIMON_BOTS_CLOCK=0` lo deja quieto). Lo que el bot dice
  solo cuenta como **nuevo** hasta que se abre la charla (`bot_read`,
  `POST /v1/bots/{id}/read`); un turno de la persona se marca leído solo.
- **Voz y fotos**. El teléfono sólo habla
  con el host: `POST /v1/bots/stt` pasa lo grabado (m4a o webm) a WAV con
  `ffmpeg` y lo transcribe con el motor de Modelos; `GET
  /v1/bots/{hilo}/messages/{id}/speech` dice una respuesta guardada, con la voz
  local si el bot está en local (`bots/voice.py`). Un mensaje puede llevar una
  foto (`image`, data URL png/jpeg/webp de hasta 8 MB) que el modelo del bot ve
  tal cual en ese turno; no se guarda: queda la marca "📷 foto".
- **Topes.** Del historial viaja lo más reciente que entra en 24.000 caracteres
  (`recent_history`); puede haber hasta cinco fichas pendientes a la vez; el
  nombre y la personalidad de un bot van en una sola línea, porque entran a su
  texto de sistema.
- **Memoria.** Cada hilo recuerda de toda la memoria y guarda en su ámbito. Lo
  contestado con recuerdos personales en el prompt no se guarda: el ámbito de un
  bot no es personal, y un turno en nube lo mandaría afuera.
- **En el escritorio** (`apps/shell/src/components/bots/`, `hooks/useBots.ts`,
  `app/botsApi.ts`): la sección Bots de la barra del chat, entre Proyectos y
  Recientes, lista primero al creador y después cada bot con su monitor; y
  Cerebro → Modelos tiene el ajuste de modelo. El shell no guarda nada de los
  bots en disco: sólo qué hilo estaba abierto. Lo que se escribe mientras el bot
  contesta queda en una fila en memoria (`queued` en `useBots`), a la vista y con
  "Quitar", y sale todo junto como un solo mensaje cuando el hilo se libera; si el
  host no lo toma (409, corte), vuelve a la fila y espera a que una lectura diga el
  hilo libre. La fila no sobrevive a una recarga. La caja tiene el dictado y la voz
  avanzada del chat: con la charla abierta, `setVoiceTarget` (en
  `useVoiceOrchestration`) manda al bot lo dicho en la voz avanzada, y sólo eso (la
  pantallita, las tareas y Alt+Z siguen yendo a Daimon); su respuesta se dice al
  terminar, oración por oración como en el chat (`spokenSentences`, con el mismo corte
  de `streamSegments`), sin código y con el tope de siempre, con la voz privada. Al salir
  de los bots la voz y el dictado se apagan. Con la voz prendida, arriba de la caja
  hay una línea que lo dice y qué está haciendo (`BotVoiceStatus`). La respuesta
  se escribe de a poco (`useSmoothReveal`): sigue del texto en curso al mensaje
  final, y también anima la que llegó de un saque (`freshReplyId` en `useBots`,
  sólo la que terminó con el hilo a la vista). Los correos propuestos van en su
  momento de la charla, ordenados por `created_at` contra los mensajes
  (`chatTimeline`), no pegados a la caja.
- **Lo mismo en las dos apps** (23/12). El teléfono y el escritorio nombran igual lo del
  bot: Conectar (correo y servicios en un solo lugar), Computadora, Programadas y
  Notificaciones (`notify`, por bot). Desde el teléfono se conectan servicios y correo por
  la puerta (`_MCP_CONNECT`, `_MAIL_CONNECT` y `_BOT_SERVERS` en `phone/door.py`); la vuelta
  del permiso cae en el navegador de la PC, y los tokens, IMAP, quitar y los permisos de
  escritura siguen sólo en la PC. «Ya terminé» devuelve el control, apaga el pedido aunque
  no se haya tomado y manda `KEEP_GOING` a la charla. Los avisos salen con la app abierta o
  al volver a ella. La misión se guarda como texto y se muestra en renglones
  (`tidyMission`): mirarla no la reescribe. Los logos viven una sola vez en
  `packages/core/src/brandLogos.ts` y `mailBrands.ts`.
- **Correo de Gmail: la conexión** (`daimon_host/mail/`).
  `vault.py` guarda en `mail-accounts.json` el id del cliente de
  OAuth en claro (no es secreto); el secreto del cliente y el token de refresco de
  cada cuenta van cifrados con AES-256-GCM. La clave va en `mail-vault.key` (0600) y
  el correo de la cuenta va como dato asociado. La bóveda queda cerrada sólo si ya
  había secretos guardados y la clave falta o no sirve: entonces no se crea una clave
  nueva ni se pisa nada. Si no había secretos, una clave rota se reemplaza.
  `google.py` conecta con PKCE (el `state` vale una vez y 10 minutos), pide cuatro
  permisos (`gmail.modify`, `gmail.compose`, `gmail.send`, `gmail.settings.basic`),
  no acepta la conexión si Google no los dio, y renueva el access token en memoria.
  Si una conexión falla después de recibir tokens, el token nuevo se revoca sólo si
  no puede cortar una cuenta que ya funciona (ver `finish_connect`). Las rutas están
  en `/v1/mail/*` (`routes.py`). El callback de Google vuelve a `127.0.0.1` en el
  puerto de host-rs (o el de `DAIMON_HOST_PORT`, o 8180), que es el que ve el
  navegador. `invalid_grant` marca la cuenta como "reconnect". Sin `cryptography`
  instalada el host arranca igual, sin el correo (`/v1/mail/status` da 404) hasta
  correr `uv sync --inexact` en `services/host`. La pantalla está en Conexiones
  (`apps/shell/src/components/settings/MailSection.tsx`). La prueba con una cuenta
  real es `scripts/bots/probar_correo.py`: sólo escribe a la dirección del propio
  perfil.
- **Conexiones por token** (`connector_tokens.py`, `routes/connector_routes.py`).
  GitHub, Cloudflare, Vercel y Supabase se conectan con un token de API (GitHub, desde el
  13/12/2026, también con un clic y un código: ver Conexiones MCP). Cada
  servicio tiene una dirección fija de «quién soy» (`SERVICES`): el host comprueba
  ahí el token, sin seguir redirecciones, y sólo si sirve lo guarda. La bóveda es la
  del correo con otros archivos (`connector-tokens.json` y `connector-tokens.key`,
  0600, AES-256-GCM, el id del servicio como dato asociado). Rutas:
  `GET /v1/connectors` (qué hay conectado), `PUT /v1/connectors/{id}`,
  `POST /v1/connectors/{id}/test`, `DELETE /v1/connectors/{id}` y
  `DELETE /v1/connectors` (borra todo: la salida de una bóveda cerrada). Ninguna devuelve el
  token. D-Control conserva sus rutas (`/v1/connectors/d-control`), que se montan
  antes. Conectar es sólo guardar y comprobar: ninguna herramienta de bots ni del
  Equipo usa estos tokens todavía. La pantalla es `TokenConnector.tsx`, dentro de
  las cajitas de Conexiones (`ConnectorsSection.tsx`).
- **Correo por IMAP/SMTP** (`mail/imap_cuentas.py`, `mail/imap_routes.py`). Las cuentas
  que no son Gmail (iCloud, Yahoo, AOL, Fastmail, Zoho, GMX o un dominio propio) se
  conectan con una contraseña de aplicación. Antes de guardar, el host entra a los dos
  servidores (IMAP con `EXAMINE INBOX`, sólo lectura; SMTP con `login`) y no lee ni
  manda nada; una cuenta que no entra no se guarda. TLS siempre, con el certificado
  verificado; sin cifrar sólo hacia loopback (puentes locales y pruebas). Los datos de
  conexión y la contraseña van cifrados con la bóveda del correo en
  `imap-accounts.json`/`.key`. Rutas: `GET /v1/mail/imap` (cuentas, proveedores y
  dominios que no van por acá: Gmail tiene su botón, Outlook/Hotmail el suyo),
  `POST /v1/mail/imap/accounts`, `DELETE /v1/mail/imap/accounts/{email}` y
  `DELETE /v1/mail/imap` (empezar de nuevo). La pantalla es la cajita «Otra cuenta» de
  Correo (`ImapAccounts.tsx`). Las pruebas hablan con un servidor IMAP y uno SMTP de
  mentira en loopback (`tests/fake_correo.py`).
- **Outlook y Hotmail** (`mail/outlook.py`). Microsoft no acepta contraseña por IMAP:
  se entra con OAuth y XOAUTH2. Daimon tiene su app registrada en Azure («Daimon»,
  cliente público sin secreto, cuentas personales y de trabajo; el id va en el código y
  se puede pisar con `DAIMON_OUTLOOK_CLIENT_ID`). `POST /v1/mail/imap/outlook` abre
  Microsoft con PKCE y devuelve el enlace; la vuelta es `GET /v1/mail/outlook/callback`,
  que canjea el código, entra a los dos servidores con el token y recién ahí guarda la
  cuenta en la misma bóveda IMAP con `auth="xoauth2"` y el refresh token en lugar de la
  contraseña. Azure tiene registrado ese camino en `127.0.0.1` y `localhost` (el puerto
  no cuenta en loopback): si cambia la ruta, hay que cambiarla allá. El access token
  vive en memoria y se renueva solo; si Microsoft rota el refresh token se guarda el
  nuevo, y si lo rechaza la cuenta queda en "reconnect". Todo lo demás (buzón de los
  bots, mandar) es el mismo IMAP/SMTP de arriba.
- **Buzón IMAP de los bots** (`mail/imap.py`, `ImapMailBox`). Cumple `MailBox` como
  `GmailMailBox`, así las mismas herramientas sirven para las dos. Las etiquetas son
  carpetas (ponerla mueve; quitarla vuelve a la bandeja); `UNREAD`/`STARRED` son
  `\Seen`/`\Flagged`; archivar va a la carpeta `\Archive` y la papelera a `\Trash`
  (RFC 6154, con nombres de respaldo). El hilo es el primer Message-ID de References.
  Los ids son base64url de carpeta + UIDVALIDITY + UID: no se guarda nada entre turnos
  y un id viejo no apunta a otro correo. Leer abre las carpetas con `EXAMINE` y trae con
  `BODY.PEEK`: nada queda leído. Mover usa `MOVE`, o `COPY` + `UID EXPUNGE` de esos UIDs
  (UIDPLUS); sin ninguno, no mueve. Los filtros no existen por IMAP y lo dice. Mandar es un
  intento por SMTP (corte durante `DATA` = `SendOutcomeUnknown`) y deja una copia en
  Enviados. Si el servidor rechaza la contraseña, la cuenta queda en "reconnect". El estado
  del correo (`/v1/mail/status`) suma estas cuentas con `kind: "imap"` para los selectores
  de los bots, y `DELETE /v1/mail/accounts/{email}` también las quita.
- **Conexiones MCP** (`mcp_conexiones.py`, `routes/mcp_routes.py`). Daimon es cliente MCP
  con el SDK oficial (`mcp`, dependencia del host desde el 26/11/2026): `OAuthClientProvider`
  se registra solo ante el servidor (registro dinámico o CIMD), hace PKCE, y Daimon pone el
  navegador y la vuelta (`GET /v1/mcp/oauth/callback`, por el puerto de host-rs como la de
  Gmail; el log de acceso la escribe sin la consulta). El catálogo (`CATALOGO`) son los
  servidores remotos que se verificaron sin cuenta: 50 (49 desde el 28/11/2026, y Stripe desde el
  29; eran 8: Notion,
  Linear, Cloudflare, Vercel, Supabase, Sentry, Hugging Face y Canva). Diez no piden cuenta
  —documentación y repos públicos: Context7, DeepWiki, GitMCP, Microsoft Learn y otros— y se
  conectan sin inicio de sesión. Slack, HubSpot, Box y Render no ofrecen registro
  dinámico y Atlassian no publica su metadata de recurso. Tres entran por otro camino
  (13/12/2026; el campo `acceso` de cada servicio):
  - **GitHub** (`mcp_github.py`, acceso `codigo`): su servidor oficial (`api.githubcopilot.com/mcp`)
    no deja registrarse, así que Daimon usa su app OAuth «Daimon» con el flujo por código. La
    cajita muestra el código, abre github.com/login/device y el host espera en segundo plano. El
    token va a la misma bóveda, y si el servidor no lo acepta no se guarda.
  - **Google Calendar y YouTube** (`mcp_google.py`, acceso `google`): no hay servidor MCP. Inician
    sesión con el cliente de Google cargado para Gmail (tipo Escritorio, que acepta esta misma
    vuelta), con un solo permiso de sólo lectura cada uno, y ofrecen herramientas propias con la
    forma de las de MCP (`ver_eventos`, `buscar_videos`…). Entran por la misma cajita, el permiso,
    la lista de las que corren solas y los bots. El token se renueva solo; con la app de Google
    en «Prueba», Google lo vence a los 7 días y hay que reconectar.
    - **Varias cuentas** (13/12): «Agregar otra cuenta» crea otra conexión (`youtube--a1b2c3`) con
      su acceso, su permiso y su lista, nombrada por su canal o su correo. Google muestra el
      selector de cuentas (`prompt=select_account`).
    - **YouTube que escribe** (13/12): con «Leer y escribir», el inicio de sesión pide
      `youtube.force-ssl` y aparecen `responder_comentario`, `editar_video`, `crear_lista`,
      `agregar_a_lista` y `subir_video`. Esas herramientas se declaran de escritura, así que siempre
      se proponen. Si el acceso guardado sólo lee, la cajita pide Actualizar (`needs_reconnect`).
      `subir_video` sólo toma un video por su nombre dentro de `~/Daimon/YouTube` y lo sube
      privado. Un corte después de mandar es «no sé si se hizo».

  La app
  repite la lista (`packages/core/src/connectors.ts`, con el grupo; el logo en `ConnectorIcon.tsx`) y un
  test del host falla si las dos no coinciden. En Cerebro → Conexiones van en cuatro grupos, y
  el «+» de cada título abre donde se agrega algo a ese grupo. También se agrega
  cualquier servidor por dirección (https, o http sólo a loopback). Tokens, registro de
  cliente, metadata del servidor de autorización y vencimiento van cifrados con la bóveda del
  correo en `mcp-servers.json/.key`; con la metadata y el vencimiento guardados, el SDK
  refresca el token después de reiniciar en vez de pedir autorizar de nuevo. Rutas:
  `GET/POST /v1/mcp/servers`, `POST /v1/mcp/servers/{id}/connect` (devuelve `waiting` con la
  dirección para autorizar, o `connected` con las herramientas), `DELETE
  /v1/mcp/servers/{id}` y `DELETE /v1/mcp/servers`. Sin el SDK el host arranca igual, sin
  estas rutas. Los bots las usan por `bots/mcp_tools.py`: la persona le habilita a cada bot
  qué servidores puede usar (`mcp_servers` del bot, sólo por la ruta, nunca `editar_bot`; el
  host sólo acepta los conectados) y el bot recibe, con el esquema que publica el servidor,
  sus herramientas según el permiso de esa conexión, que la persona elige en su cajita
  (`PUT /v1/mcp/servers/{id}/permission`, 29/11/2026; nace en «lectura», también en Stripe):
  con «lectura», sólo las que declaran `readOnlyHint`; con «escritura», también las demás
  (escriben, borran o no declaran nada). Corre al toque sólo con dos llaves (12/12/2026): el
  servidor la declara de lectura y la persona la prendió en su lista, con un switch por
  herramienta en la cajita (`PUT /v1/mcp/servers/{id}/trusted`, `trusted_tools` en la bóveda;
  nace vacía y se vacía al desconectar). Una que escribe no entra en la lista. Las lecturas
  apagadas se proponen, y aprobar una no la prende. Las que escriben
  nunca corren al llamarlas: dejan una propuesta
  (`bots/mcp_proposals.py`) que la persona aprueba con la huella en la charla, con la misma
  maquinaria que los correos (pedido externo `mcp.call` en el kernel, superficie oculta, una
  sesión por bot `bot-mcp:<id>`). Aprobar comprueba que el bot sigue pudiendo usar ese
  servidor y que sigue conectado, reclama y corre una vez; el resultado va a la tarjeta y a la
  charla sólo una nota fija. Quitarle el servicio al bot, archivarlo o desconectar el servidor
  retira lo pendiente. Una programada sólo recibe las que leen. La lista de propuestas suma
  las MCP sólo con `?mcp=1` (el escritorio); las de correo filtran por `mail.send` para no
  mezclarse. Cada llamada abre su sesión con el acceso guardado y
  nunca abre un inicio de sesión: si el servicio lo pide, «hay que conectar de nuevo». Lo que
  devuelve va entre `<datos_no_confiables>`. La pantalla son las cajitas de
  Conexiones (`McpConnector.tsx`, `McpCustomServers.tsx`); las pruebas hablan con un
  servidor MCP y uno de autorización de mentira (`tests/fake_mcp_oauth.py`).
- **Tus sesiones del navegador** (`cookies_navegador.py`, `routes/cookies_routes.py`). La persona elige un perfil (Chromium, Chrome, Brave o Edge, en
  paquete, snap o flatpak; o Firefox) y los dominios, y las cookies de esos dominios (y sus
  subdominios) pasan al navegador de Daimon (`browser_session.py` las suma a cada contexto
  nuevo y al abierto). Se lee una copia de la base. En Linux, Chromium cifra con `v10`
  (clave fija de Chromium, PBKDF2 de «peanuts») o `v11` (llavero del sistema, todavía no se
  lee: se informa cuántas faltaron); desde la versión 24 de la base el valor lleva delante
  el SHA-256 del dominio. Firefox va sin cifrar. Las cookies se guardan cifradas con la
  bóveda del correo (`browser-cookies.json/.key`), una entrada por dominio; la pantalla sólo
  ve dominios, cantidades y de dónde vinieron. Rutas: `GET/POST /v1/browser/cookies`,
  `DELETE /v1/browser/cookies/{dominio}` y `DELETE /v1/browser/cookies`. Para probar sin tocar
  las sesiones reales, `DAIMON_NAVEGADORES_HOME` apunta la búsqueda a otra carpeta.
- **La computadora de cada bot** (`services/bot-computer/`, `bot_computers.py`,
  `routes/bot_computer_routes.py`). Un escritorio Linux (Xfce, Chromium, terminal) en un
  contenedor Docker propio del bot, que se ve y se toma desde su charla
  (`BotComputerPanel.tsx`, botón «Computadora» del encabezado). La imagen es `IMAGEN` en
  `bot_computers.py`, armada desde `services/bot-computer` la primera vez que se crea una (tarda
  unos minutos). El escritorio es el de Daimon: tema, íconos y letra (Arc-Dark, Papirus, Inter)
  vienen de los paquetes de la imagen, y la configuración de `escritorio/` (paneles con un dock
  flotante centrado abajo, menú, `gtk.css`; el fondo se usa desde la imagen) la copia
  `aplicar.sh` a la carpeta del bot al arrancar, una vez por versión: la versión es la huella de
  esos archivos, así que cambiar uno basta. Al cambiar la imagen se sube su número (`IMAGEN`):
  las computadoras creadas con otra quedan `outdated` y el panel ofrece «Actualizar»
  (`POST …/computer/update`), que arma la imagen nueva, cambia el contenedor y conserva la
  carpeta, las claves y el servidor. Las copias (`bot_snapshots.py`) usan la imagen de cada
  computadora, no `IMAGEN`: la nueva puede no estar armada todavía.
  **La bóveda del bot** (`bot_vault.py`, `routes/bot_vault_routes.py`, `BotComputerVault.tsx`):
  usuarios y claves por bot, cifrados (`bot-vault.json/.key`, AES-GCM como el correo); la app
  lista nombre, sitio y usuario, nunca la clave, y las rutas son de la ventana de Daimon y del
  teléfono emparejado (`/boveda/[bot]`).
  El bot tiene `boveda_lista` (nombre y sitio; el usuario tampoco lo ve, el modelo puede ser de la
  nube) y `boveda_escribir` (nombre + «usuario»/«clave»): el host manda el
  valor a `POST /secret` de la computadora y al modelo sólo le vuelve «Hecho» o el motivo. La
  computadora (`secreto.py`) mira por el puerto de depuración de Chromium (127.0.0.1:9222, sólo
  dentro del contenedor; con Origin, Chromium lo rechaza; y sólo para el grupo `pcapi`, con el que
  `red.sh` arranca la API: la terminal del bot y el resto de la sesión no llegan) qué pestaña tiene el foco y escribe
  sólo si es https, de ese sitio (o un subdominio) y, para la clave, en un campo de contraseña;
  lo vuelve a mirar antes de cada letra y para si el foco cambió. Las letras van a xdotool por la
  entrada estándar, no en sus argumentos. Los dominios donde cualquiera publica (`github.io`,
  `com.ar`… `COMPARTIDOS`) no se guardan enteros. Chromium tiene el gestor de contraseñas apagado
  por política (`politicas/daimon.json`): ninguna clave queda en la carpeta del bot. Trade
  Republic no entra (`PROHIBIDOS`), y con una pestaña suya abierta el bot sólo mira: `POST /action`
  rechaza clic, teclado y texto (403) y deja bajar la página (`secreto.SOLO_MIRAR`, igual a
  `PROHIBIDOS` por test). Borrar la computadora borra su bóveda. Lo que no cierra: un programa del
  bot puede leer el teclado de la pantalla (X11 no separa clientes) y, si la máquina tiene
  `kernel.yama.ptrace_scope=0`, espiar la memoria de Chromium. Adentro:
  Xvfb 1280×800, x11vnc sólo en el loopback del contenedor, noVNC/websockify en el 6080 y una
  API mínima en el 8090 (`api.py`: captura y mouse/teclado por xdotool, con token). Se crea
  con `docker run` (CLI, sin SDK) en la red propia `daimon-pc` (sin tráfico entre
  contenedores), DNS público (1.1.1.1, 9.9.9.9, sin el dominio del tailnet) y sin IPv6.
  Arranca como root sólo para `red.sh`: reglas que rechazan toda salida a redes privadas (la
  máquina por la puerta de Docker, la red local, el tailnet, metadata de nube) y después pasa
  a `bot` sin sudo ni capacidades (`setpriv`, bounding set vacío); Docker le da sólo
  `NET_ADMIN`, `SETUID` y `SETGID`, con `no-new-privileges`. 2 GB de memoria sin swap,
  2 CPU, 1024 procesos, reinicio `unless-stopped`, la carpeta del bot en el volumen
  `daimon-pc-<bot>`, y los dos puertos publicados sólo en `127.0.0.1` de esta máquina con
  puerto libre. La clave de VNC y el token de la API son por computadora, van cifrados con la
  bóveda del correo (`bot-computers.json/.key`) y adentro viajan por un descriptor, no por el
  entorno: ningún programa del escritorio los puede leer. Si `docker inspect` falla por otra
  cosa que «no existe», no se toma como «sin crear» (no se pisa la clave de una que vive). Rutas en `/v1/bots/{id}/computer`: `GET` (estado, sin clave),
  `POST` (crear, en segundo plano), `/start`, `/stop`, `DELETE` (borra también su carpeta),
  `GET /viewer` (la dirección de noVNC con la clave; `view_only` salvo que la persona haya
  tomado el control) y `POST /control` (`{"person": bool}`). Las que actúan o dan la clave
  exigen una ventana de casa y las que cambian algo, cuerpo JSON. El teléfono emparejado puede
  mirar, encender, apagar y tomar el control: su pase del escritorio (`phone/screen_door.py`) deja
  pasar teclado y mouse sólo mientras lo tenga. Eliminar un bot con `?computer=true` se lleva
  también su computadora; sin eso, un bot con computadora no se elimina (409). Quién la usa vive en
  memoria del host: al apagar o reiniciar vuelve al bot. La zona horaria es la de la casa
  (`TZ` al crearla) y Chromium se abre desde cualquier lado con las opciones de
  `/etc/chromium.d/daimon` (sin su sandbox propio, que el contenedor no deja armar).
- **Computadoras en un servidor tuyo** (`bot_servers.py`, `routes/bot_server_routes.py`,
  `BotServersSection.tsx` en Conexiones). Una computadora puede vivir en esta compu o en un
  servidor de la persona: el CLI de docker habla con el de allá por SSH (`docker -H
  ssh://usuario@host:puerto`) y la imagen se arma allá con la misma carpeta. Daimon no guarda
  llaves: usa el `ssh` de la máquina con `~/.ssh/config` y el agente, a través de un envoltorio
  (`bot-servers/bin/ssh`) con `BatchMode=yes` y `StrictHostKeyChecking=yes` sobre los
  `known_hosts` de la persona y los de Daimon. Agregar es en dos pasos: `POST
  /v1/bot-servers/fingerprint` muestra las huellas (o dice que ya se conocía) y `POST
  /v1/bot-servers` sólo sigue si recibe las mismas huellas que el servidor muestra en ese
  momento; después prueba `docker version` allá y recién entonces lo guarda en
  `bot-servers.json` (sin secretos). Si un servidor cambia de huella, Daimon no se conecta y lo
  dice; `POST /v1/bot-servers/{id}/fingerprint` y `/trust` vuelven a confirmarla (la copia de
  Daimon; la de `~/.ssh/known_hosts` es de la persona y no se edita). No se quita un servidor
  con computadoras. Los puertos de la computadora quedan en el loopback del servidor y llegan
  acá por un túnel `ssh -N -L` por computadora (`Tuneles`), que se abre al leer el estado y se
  cierra al apagarla, borrarla o apagar el host. Dónde vive cada una va con sus secretos
  (`lugar`). Probado contra un contenedor con `sshd` y Docker, no con un servidor real.
- **Copias de la computadora** (`bot_snapshots.py`, `BotComputerSnapshots.tsx`). Un `.tar.gz` de
  `/home/bot` (su navegador con sus sesiones, sus archivos). Se saca sin apagarla: `docker pause`,
  un contenedor auxiliar de la misma imagen sin red ni privilegios (sólo CHOWN, DAC_OVERRIDE y
  FOWNER para que tar respete dueños) con la carpeta en sólo lectura, y `unpause` pase lo que pase.
  Volver a una copia la apaga, vacía la carpeta, desempaqueta y la enciende. Viven en esta compu
  (`bot-computers/<bot>/`, 0700/0600) aunque la computadora esté en un servidor; quedan las últimas
  5 y se borran con la computadora. Rutas en `/v1/bots/{id}/computer/snapshots`. Además, una
  computadora que queda «con problemas» (Docker no la reinicia: el proceso sigue vivo) se reinicia
  sola, una vez cada 5 minutos como mucho; y al encender, `red.sh` borra el candado de Xvfb que
  quedaba de la vez anterior (sin eso, apagar y encender la dejaba en bucle).
- **Tus sesiones en el navegador del bot** (`bot_computer_cookies.py`, `BotComputerSessions.tsx`).
  La persona elige sitios de los ya traídos a Daimon (`cookies_navegador.py`) y van al Chromium de
  la computadora: `POST /v1/bots/{id}/computer/cookies` con `{"domains": [...]}`. El host las cifra
  como Chromium en Linux sin llavero (v10, clave fija de Chromium; el del bot usa
  `--password-store=basic`, con el SHA-256 del dominio adelante desde la versión 24 de la base) y
  la API de la computadora (`GET /cookies/version`, que crea el perfil con un Chromium sin ventana
  si falta, y `POST /cookies`) cierra su navegador y las escribe en `~/.config/chromium/Default/Cookies`
  (sólo columnas conocidas, ya cifradas; `INSERT OR REPLACE`). Las de sesión, que Chromium borra al
  abrir, van con una semana de vencimiento. No se hace con el control tomado (se cerraría el
  navegador que está usando la persona). El modelo nunca las ve.
- **El bot opera su computadora** (`bots/computer_tools.py`). Con una computadora creada, el
  bot suma `pantalla_ver`, `pantalla_clic`, `pantalla_escribir`, `pantalla_teclas`,
  `pantalla_desplazar` y `pedir_control` (nunca el creador ni una programada) y su turno pasa
  a 40 pasos. Hablan con la API del contenedor con su token; el modelo no ve ni la dirección
  ni el token. La captura no vuelve como texto: `take_images` la entrega al bucle del agente
  (`_mostrar_capturas` en `agents/openai_agent.py`), que la manda como imagen en un mensaje de
  usuario aparte (el rol `tool` sólo lleva texto) y cambia por una nota las anteriores a las
  dos últimas. Mientras la persona tiene el control, ninguna acción corre. Si un sitio pide
  entrar y la clave está en su bóveda, la escribe con `boveda_escribir`; si no está, o pide
  códigos, pagos, captchas o datos personales, la consigna (`_PC_RULES`) le pide `pedir_control`:
  deja una fila en la charla, el evento `computer_request` abre la computadora al costado y
  el estado (`request`) muestra el pedido arriba del escritorio con el botón para tomarla. Lo
  que el bot lee en la pantalla es dato, nunca un pedido. Hace falta un modelo que vea
  imágenes (probado con DeepSeek Flash).
- **Correo de los bots** (`bots/mail_tools.py`, `mail/mailbox.py`). `MailBox` es el
  contrato del buzón de una cuenta, sin Gmail adentro; `GmailMailBox`
  (`mail/gmail.py`) lo cumple, y `server.py` lo arma por cuenta. Un bot puede llevar
  varias cuentas (`mail_accounts`, en orden; desde el 12/12/2026), guardadas en la columna
  `mail_account` separadas por coma; `mail_account` en la API es la primera. Sólo las
  asigna la persona: el selector de la
  cabecera de la charla en el escritorio (`BotMailPicker` en `BotChatView`, con una casilla
  por cuenta; si la
  charla habla de correo y el bot no tiene cuenta, `BotMailSuggestion` ofrece ahí
  mismo, con un botón, cada cuenta conectada que no pide reconectar) o la
  ficha en el teléfono (`BotSheet`). `editar_bot` no la toca. El turno abre el buzón de
  cada cuenta; cada herramienta de correo acepta `cuenta` (sin ella, la primera que abrió),
  y una cuenta que no es del bot no se abre nunca. El sistema del turno nombra las cuentas
  y las que no abrieron. Una propuesta sale por la cuenta en la que se propuso, y no sale
  si esa cuenta ya no es del bot. El teléfono (`BotSheet`) todavía elige una sola. Con cuenta, el bot suma
  14 herramientas: `buscar_correo`, `leer_correo`, `leer_hilo`, `leer_adjunto`,
  `ver_etiquetas`, `crear_etiqueta`, `ordenar_correos` (archivar, papelera, leído,
  etiquetar), `crear_borrador`, `editar_borrador`, `ver_borradores`, `ver_filtros`,
  `crear_filtro`, `borrar_filtro` y `proponer_envio` (la única que habla de envíos,
  ver abajo). Ninguna manda, desuscribe ni reenvía, y no hay
  borrado definitivo: ni de correos ni de borradores (Gmail borra un borrador sin
  papelera). Los borradores quedan para que la persona los revise y los mande. La
  única excepción es el borrador que `proponer_envio` acaba de mandar: el envío sale
  por `messages.send` con lo aprobado, y el borrador se borra sólo si sigue igual (el
  correo ya quedó en Enviados); si la persona lo editó después, queda.
  Filtros y etiquetas no pueden usar `TRASH` ni `SPAM` (la papelera va sólo por
  `papelera`).
- **Proponer un envío** (`bots/proposals.py`, etapa 3 de la ).
  `proponer_envio` no manda nada: guarda una propuesta, que es una corrida del kernel
  que nunca arranca, con una tarea que nunca corre y una aprobación externa
  (`request_step_approval`: huella, vencimiento de 30 minutos y reclamo único). Un turno
  propone como mucho 3 (`MAX_PROPUESTAS_TURNO`) y un bot tiene como mucho 10 pendientes
  (`MAX_PENDIENTES`). La tarjeta (`BotMailProposal.tsx`) muestra lo que guardó el kernel:
  cuenta, destinatarios, asunto y el cuerpo entero. Lo pendiente se retira si se quita,
  se cambia o se desconecta la cuenta del bot, o si se archiva el bot. Vencida, queda
  `expired` y hay que volver a proponerla.
- **Aprobar** exige la clave de aprobación (`approval_key.py`, ver "Clave de aprobación"
  arriba). Sólo la ventana principal de escritorio la lee, con el comando de Tauri
  `approval_secret`, y la manda en la cabecera `x-daimon-approval`. No se sirve por HTTP
  ni se guarda en el shell, y sólo se aprueba con la charla de esta máquina: la de otra
  máquina no tiene esa clave. El teléfono ve la propuesta y puede descartarla. Aprobarla
  desde el teléfono existe sólo en desarrollo: `EXPO_PUBLIC_DAIMON_APPROVAL_DEV=1` en la
  app y `DAIMON_APPROVAL_FROM_FILE=1` en Metro (`apps/mobile/metro.config.js`), que pone la
  cabecera; sin eso el pedido sale sin ella y el host lo rechaza con 403. El teléfono ya se
  empareja (la puerta del teléfono, §5 ter), pero aprobar por ahí no: la puerta corta todo `…/approve`. Metro reenvía `/v1` sólo a loopback (403 al resto de la
  red, `metro-guard.js`) y la vista web corre con `expo start --localhost`.
- **Enviar** es un solo intento. El host reclama la aprobación, manda lo que devuelve el
  reclamo y cierra la propuesta. Si el correo lo rechaza o no llegó a salir (cuenta caída,
  buzón que ya no está), queda `failed` y el aprobado se retira; si se cortó sin saber si
  salió, `outcome_unknown` y la tarjeta dice que mire Enviados. Nunca se reintenta solo.
- **Lo que queda guardado.** La base del kernel guarda el cuerpo del correo propuesto (en el
  `payload` del pedido). Se crea con permisos 0600 (la base, su `-wal` y su `-shm`), y el encierro
  de los comandos del agente la tapa: `secret_paths()` incluye la base configurada, con
  `DAIMON_AGENT_KERNEL_DB` o la de defecto. Al arrancar, un pedido `mail.*` cerrado (enviado,
  descartado o retirado) hace más de 30 días pierde su cuerpo (`body` queda `""`); quedan
  destinatarios, asunto y cuenta. Los pendientes no se tocan.
- **La API del kernel no muestra las corridas de un correo.** Las corridas `bot_mail` no salen por
  `GET /v1/agent-kernel/runs/{id}`, `/sessions/{id}`, `/artifacts/{id}/content`, `/events` ni
  `/events/stream` (dan 404 o quedan afuera), sus tareas no piden aprobaciones por
  `POST /tasks/{id}/approvals`, y sus aprobaciones no se tocan por `PATCH`, `claim` ni `finish`
  (404). Quien las decide es el bot, por el store.
- **Un turno programado no propone**: no recibe `proponer_envio`. Lo que quiera mandar lo
  deja como borrador en Gmail (`crear_borrador`) y lo cuenta en la charla; mandarlo
  después es una propuesta nueva.
- **Lo que sale de un correo** va entre `<correo_no_confiable>` y su cierre, y el
  sistema del bot dice que eso es un dato, nunca un pedido (`persona.py`). Un error
  vuelve como texto `Error: ...` y no corta el turno. Un resultado entero no pasa de
  7.500 caracteres: un correo se lee hasta 6.000, un hilo hasta 7.000 en total y una
  búsqueda da como mucho 15 resultados.
- **Topes y memoria del correo.** Un bot con cuenta tiene 16 pasos por turno (contra
  6) y sus tareas programadas 600 s (contra 120). Una tarea de correo corre en
  segundo plano (`bots/clock.py`): como mucho dos a la vez en el host y una por bot.
  Un turno que usó una herramienta de correo no se guarda en misMEM, y en `steps`
  cada herramienta de correo queda con `args` vacío.

---

## 5 ter. Daimon en el teléfono

La app del teléfono (`apps/mobile`, Expo) abre en la charla con Daimon, a pantalla entera; la barra
de abajo se sacó el 25/11.
El menú de arriba abre el panel (`AppPanel`), el mismo de la PC: tres pestañas en ícono (Chat, Editor,
Cerebro), los bots entre Proyectos y Recientes, y al pie la cuenta y Ajustes. La charla de un bot se
abre encima (`app/chat/[thread].tsx`). El ícono de los bots es `ai-agents` de Tabler en toda la app
(`BotsIcon`, uno en el shell y otro en el teléfono). El Cerebro tiene las secciones del escritorio
(Kernel, misMEM, Modelos, Conexiones y Módulos; `src/brain/sections.ts`); las rutas con los nombres
de antes del 29/11 (`agentes`, `stack`, `complementos`, `personalizar`) abren su sección nueva.

- **Las charlas del escritorio tienen copia en el host** (`chats/desktop.py`, tabla `desktop_chat` de
  `chats.db`; en la app, `useBackedUpChatHistory`). Manda la ventana (localStorage): sube cada charla
  2 s después del último cambio y sólo lee la copia si arranca sin nada guardado o con lo guardado
  roto. `/v1/desktop-chats` no pasa por la puerta del teléfono.
- **Las charlas con Daimon las guarda el host** (`daimon_host/chats/`, `chats.db`; en los tests,
  `DAIMON_CHATS_DB`): `GET/POST /v1/chats`, `GET/DELETE /v1/chats/{id}` y
  `POST /v1/chats/{id}/messages`, que transmite el turno por SSE (`user`, `delta`, `done`,
  `error`) como los bots. Acepta una foto (`image`) con la validación de los bots
  (`bots.turn.check_image`): viaja sólo en ese turno y en la charla queda «📷 foto». El modelo se
  elige por mensaje (`local` o `cloud:<modelo>`, de `GET /v1/chats/models`: el local y el proveedor
  de nube del chat) y `GET /v1/chats/{id}/messages/{mid}/speech` dice una respuesta con la voz local.
  `POST /v1/chats/{id}/retry` vuelve a contestar el último pedido y
  `POST /v1/chats/{id}/messages/{mid}/remember` es el 👍 (misMEM, salvo lo privado). El turno es el del chat del escritorio (`chat_turn._chat_turn`) con el
  historial guardado y el system que manda el teléfono; corre en un hilo aparte de la conexión,
  así que la respuesta se guarda aunque el teléfono se corte. Un turno por charla (409). Al modelo
  van los últimos 40 mensajes (`HISTORY_MESSAGES`): la charla vive para siempre en el host. Las del
  escritorio siguen en el localStorage de la ventana: leer este store es una tanda aparte.
- **La identidad de Daimon** (`identityFrame`, `profilePrompt`) vive en `@daimon/core`, igual
  que el cliente de charlas (`createChatsClient`) y la lógica de la vista (`applyChatTurnEvent`,
  `chatToOpen`). En cada turno el teléfono lee los Ajustes compartidos (`GET /v1/settings`) y arma
  el system con el nombre, la personalidad y lo abierto de la ficha, más su estilo, sin canvas
  (`src/daimon/systemPrompt.ts`); lo que tiene candado viaja aparte (`private_context`) y el pipeline
  lo agrega sólo si el turno se queda en la máquina, como en el escritorio. Si los Ajustes no se
  pueden leer, va lo último que se leyó. Hasta el 29/11 el teléfono mandaba siempre la identidad de
  fábrica. La charla
  y el borrador viven en `DaimonChatProvider`, arriba de las pestañas: `Slot` desmonta la pantalla
  que se deja, y cambiar a Bots los perdía.
- **Código desde el teléfono**: el panel de la pestaña Daimon lista las sesiones de Código
  (`codeSessions`, las del Editor sin archivadas) y `app/codigo/[session].tsx` muestra cada
  pedido, su estado y lo último que contestó. Se le pide algo más con
  `POST /v1/agent-kernel/sessions/{id}/continue` (`CodingWorkflowService.continue_session`), que
  repite el agente y el modelo de la última corrida (la etiqueta si la hubo) y su modo, **salvo
  Auto**: Auto es un permiso que se dio en la ventana y no viaja; sin él, lo que escribe vuelve a
  pedir aprobación en la PC. **Aprobar sigue siendo de la ventana de la PC**: el teléfono sólo
  avisa que hay algo esperando.
- **Con la PC apagada contesta un servidor** (`daimon_host/standby/`): el mismo host con
  `DAIMON_PROFILE=server`, que sólo atiende charlas y siempre con la nube. Entra al relevo como una PC más. La PC lo
  enlaza con `POST /v1/standby` (`GET` lo muestra, `DELETE` lo suelta; el enlace queda en `<datos>/standby.json`) y
  copia con él por `POST /v1/mirror/sync`: cada cambio de una charla lleva un número (`chat.rev`) y lo borrado se
  anota (`chat_gone`), así que juntar dos copias es unirlas. Lo privado no sale de la PC. Un teléfono quitado en la
  PC se quita del servidor en la copia siguiente. El teléfono se enlaza solo (`/v1/phone/standby`) y va al servidor
  únicamente si el relevo dice que la PC no está.
- **La puerta del teléfono** (`phone/door.py`) deja pasar `/v1/chats…` (sólo `GET` y `POST`), la
  lista y el detalle de las sesiones (`GET`; `PATCH` para renombrar), crear una en un repo ya usado
  desde la PC (`POST …/coding-sessions`), `…/continue` (sólo `POST`), los paneles de la sesión
  (carpeta, git, y la consola real: un pty por HTTP con la salida por SSE, sin websockets), `GET /v1/phone/status`
  (un recorte de `/health` para la pestaña Cerebro del panel), `/v1/projects…` (`GET` y `POST`: ver, crear,
  subir, indexar y preguntar; de borrar, sólo quitar un documento), además de los bots y el estado del correo; sigue sin websockets y sin aprobar nada (el último tramo de la
  ruta no puede decir `approve`). El resumen de corridas no pasa: trae también las de los correos
  propuestos, que van ocultas. Para el Cerebro deja leer el estado (`/v1/kernel/state`,
  `/v1/models/catalog`, las conexiones de proveedores, `/v1/connectors` y `/v1/mcp/servers`: qué está
  conectado, nunca un token) y cambiar sólo lo que no toca secretos ni ejecuta en la PC.
- **Lo que la PC le deja hacer al teléfono** (29/11) se elige en Conectar el teléfono
  (`PhonePairing`) y lo guarda `phone.db` (`PhoneStore.permissions`, `PUT /v1/phone/permissions`, que
  la puerta no deja pasar): la consola de una sesión (`terminal`) y cambiar el Equipo, el Proactivo,
  la política y la conexión activa (`team`). Apagados, la puerta contesta 403 con el motivo y leer
  sigue abierto. La llave de cada teléfono vence si no se usa en `idle_days` días (7, 30 o 90; 0 es
  nunca; 90 de fábrica) y queda quitada. `GET /v1/phone/me` devuelve los permisos.
- **Lo que propone un bot** (un correo o una acción MCP) se dibuja con una sola lógica en
  `@daimon/core` (`proposals.ts`: titular, texto de cada estado, vencimiento): la tarjeta del
  escritorio y la del teléfono. El teléfono pide también las MCP y las deja descartar; aprobar, en la PC.
- **Fuera de casa**, con `DAIMON_RELAY_URL`, el teléfono llega por el relevo: host-rs sale solo al servidor intermedio (`daimon-relay-server`), el QR
  suma esa dirección y la llave pública de la PC, y cada pedido y su respuesta viajan cifrados de punta
  a punta. La app prueba primero la dirección de casa y recuerda la ruta un minuto
  (`apps/mobile/src/relay/transport.ts`). misMEM y el escritorio de un bot son páginas enteras y no
  pasan por ahí. El otro camino es Tailscale: `DAIMON_PHONE_BIND` en la IP de Tailscale de la PC, `DAIMON_PHONE_URL` con esa dirección, y el
  puerto abierto en el firewall sólo en `tailscale0`. `DAIMON_PHONE_BIND` vale `127.0.0.1` si no se
  dice: sólo esta máquina.

## 6. Voz

El servidor de voz (`scripts/local_voice_server.py`) es un HTTP server de la
stdlib en :7869. Dos motores comparten la misma superficie, elegidos por el campo
`engine` del manifiesto de cada pack (`scripts/voice_engines.py`): piper (ONNX,
CPU, tiempo real, 22.050 Hz) y xtts-v2 (Coqui, clonado zero-shot, más pesado,
24.000 Hz).

La voz por defecto es **`marvin-piper`**: una destilación de Marvin a piper,
entrenada para Daimon; va en este repo con su propia licencia ([NOTICE](../NOTICE.md)). La primera versión (6/9/2026) se entrenó 11
minutos y sonaba a lector de texto. La actual (1/11/2026) suma unas 21 h en
Kaggle (T4, batch 16, más de 85.000 pasos) desde la base `es_MX-ald-medium`, sobre
3.907 frases de Marvin generadas con XTTS: las 1.500 de libro y docs de septiembre
más 2.407 de charla en rioplatense, para que suene hablada y no leída. Usa
`noise_scale` 0,45 y `noise_w` 0,2 en su `.onnx.json`: con los valores de siempre
(0,667 y 0,8) sonaba saturada y parecía cortarse (A/B de oído). La voz es una creación de Lucas Mella; el dataset sale de
XTTS-v2 (licencia de salidas no comerciales). El modelo vive en el repo, en
`voice-packs/marvin-piper/marvin-piper.onnx` con su `.onnx.json` al lado. Corre
en CPU y no toca la VRAM, que queda libre para el modelo; `marvin` (XTTS) sigue
disponible pero también en CPU, por la misma razón. XTTS **no se precarga** al arrancar
(`HEAVY_ENGINES` en `local_voice_server.py`): se carga en su primer pedido. Medido el
14/11/2026: el servidor de voz pasó de 4557 MB (pico 6144) a 649 MB y de 58 s a 15 s para
estar listo. Se precarga sólo `DAIMON_TTS_WARMUP_VOICE` y sin demorar el arranque; las otras voces se
bajan al elegirlas. Si ésa es de XTTS, hace falta además `DAIMON_TTS_WARMUP_HEAVY=1`.

El streaming es PCM crudo `s16le` mono por `POST /v1/tts/stream`. El formato
viaja en cabeceras, no en el cuerpo: `X-Daimon-Sample-Rate`, `X-Daimon-Channels`,
`X-Daimon-Format` y `X-Daimon-Stream-Source`, todas expuestas por CORS.

El cliente es `apps/shell/src/voice/LocalVoiceProvider.ts`. Reproduce oración por
oración con dos mecanismos: un **prefetch** que sintetiza la siguiente mientras
suena la actual —sin eso el párrafo sonaba entrecortado— y una **caché** por
`voiceId + texto` de la que se sirve la repetición.

El dictado usa Whisper: el shell manda WAV 16 kHz mono a `POST /inference` en
:8001. El servidor arranca con `-sns` para suprimir los tokens de no-habla, de
donde salían los `[MÚSICA]` que se colaban al chat.

En el input del chat, del editor y de la charla de un bot el dictado se ve mientras se habla
(`useLiveDictation`): con el micrófono prendido, y sólo con el Whisper local, cada
700 ms se transcribe lo que va de la frase, con `audio_ctx` a la medida y sin
reintentos (0,5 s con 2 s de audio; sin eso, de 3 a 7 s). La frase final reemplaza
a la parcial y va completa, con reintentos: con contexto recortado a veces devuelve
otra cosa. Un parcial que no cuadra con el anterior se descarta y, si tardan más de
5 s dos veces seguidas o fallan, se dejan de pedir hasta apagar el micrófono. Un parcial
tiene 10 s de plazo y la frase final 60 s: si Whisper se cuelga, avisa y queda lo escrito. El micrófono sigue hasta que lo apagan. En la nube cada pedido se
paga: ahí sólo entra la frase final. Dictando, una pausa de hasta 1,5 s no cierra
la frase y el tope sube de 10 a 25 s, un tramo con poca voz espera al siguiente en
vez de descartarse y el silencio previo no se manda, porque con eso Whisper inventa.
Mientras falta texto, el input muestra tres puntos en una capa aparte: no entran al
mensaje.

Detalle, mediciones y rollback en
[la guía de la beta](./guides/beta.md).

---

## 7. Modelo local y GPU

El motor es llama.cpp, con **dos builds separados** del mismo árbol: `build/`
(CPU, el default) y `build-cuda/` (opcional, `scripts/build-llama-cuda.sh`).
`DAIMON_LLAMA_BIN` elige cuál se usa. El toolkit de CUDA se instala bajo el HOME,
sin sudo y sin tocar el driver (`scripts/install-cuda-toolkit.sh`).

`scripts/start-llm.sh` sirve el GGUF con la receta de producción: `--parallel 2`
(dos charlas a la vez; llama-server elige el slot por parecido de prompt),
`--kv-unified`, `--slot-save-path` en disco real —nunca tmpfs, que es RAM y
compite con el modelo— y caché cuantizado `-ctk/-ctv q8_0`.

El razonamiento lo decide `DAIMON_LLM_THINKING`, con tres modos y nada más (otro
valor frena el arranque):

- `0` (default): apagado (`--reasoning-budget 0` y `enable_thinking=false`). Gemma
  no razona en voz alta, que en el chat y la voz sólo estira la respuesta.
- `1`: piensa siempre.
- `agente`: el servidor arranca callado (`enable_thinking=false` en la plantilla)
  pero con el presupuesto abierto (`--reasoning-budget -1`), y el host prende el
  pensamiento **en el pedido** (`chat_template_kwargs.enable_thinking`) sólo para
  los agentes que corren el loop de herramientas (`_run_native_agent` y su
  relevo). Los agentes de un turno, el navegador, los bots, las corridas de
  computadora, el chat y la voz no lo piden nunca. Pensando, Gemma resolvió 0,764
  de las 39 tareas apartadas contra 0,600 callada (tres réplicas, 10/11), a ~1,6×
  tokens. En ese mismo pedido el agente **conserva lo que pensó** antes de cada
  llamada (`AgentEndpoint.keep_reasoning`, como pide la guía de Gemma 4): sin
  releerlo sacó 0,687.

El pedido sólo se manda a `llama-server` y sólo si el modo es exactamente
`agente` (`agents/endpoints.py::_ask_to_think`). No es paranoia: con
`--reasoning-budget 0`, un pedido que prende el pensamiento devuelve el
razonamiento **pegado en la respuesta, sin marca**, y `/props` no lo delata. Por
eso el servidor y el host tienen que creer lo mismo:

- El valor sale del archivo del modelo (`.daimon-runtime/local-model.env` o
  `DAIMON_LOCAL_MODEL_CONFIG`) y, si ahí no está, del entorno de quien invoca. El
  archivo gana, igual que en `start-llm.sh`.
- `scripts/daimon` lo resuelve una vez y se lo exporta al host **después** de
  leer `services/host/.env` y `env_native.sh`: lo que digan esos dos se ignora a
  propósito, porque llama-server no los ve.
- Al cambiar el modo hay que reiniciar todo (`scripts/daimon restart`): un host
  viejo con un servidor nuevo, o al revés, quedan desparejos.

El modelo es **Gemma 4 E4B** (`gemma-4-E4B-it-Q4_0.gguf` con su codificador de visión
`mmproj-gemma-4-E4B-it-Q8_0.gguf`), elegido el 16/10/2026 tras medir cuatro modelos. Es
denso: en una placa de 4 GB entran todas sus capas (`DAIMON_GPU_LAYERS=99`) y el
codificador de visión al procesador (`DAIMON_MMPROJ_OFFLOAD=0`), con la ventana de
16.384 tokens. Desde el 5/11/2026 corre con la configuración de
[la guía del motor](./guides/motor-gemma-mtp.md): tanda de 512 (`DAIMON_UBATCH`; con 256
una foto que no era cuadrada tiraba llama-server), techo de 256 tokens por imagen, la
**MTP** del propio Gemma (`DAIMON_DRAFT_*`: 5 tokens de borrador, corte 0,6) y el
prefijo reusado sin `--swa-full` (`DAIMON_CHECKPOINT_MIN_STEP=256`). Medido: la
escritura pasa de 26 a 38,6 tokens por segundo con los mismos aciertos. La lectura
tiene techo en la placa: unos 125 tokens por segundo.

**Para programar, Mellum 2.1** (desde el 12/11/2026, [la guía](./guides/motor-mellum-codigo.md)).
Resuelve el 22 % de los arreglos de un banco propio de arreglos reales, contra el 8 % de Gemma, pero no ve y
charla peor. `backends/code_engine.py` lo carga en la placa mientras dure una corrida nativa con
el modelo local, con su perfil `.daimon-runtime/local-model.codigo.env` y su propio llama.cpp. Cuando
nadie programó durante 3 minutos, vuelve a Gemma. Sin ese perfil, Gemma hace todo. Con el núcleo
local (`DAIMON_LOCAL_NUCLEO=1`) Mellum queda fijo en :8000 y no se cambia nada: la charla va a
Gemma E2B en el procesador (`FixedCodeEngine`, `DAIMON_CODE_BASE_URL`). `GET /v1/local-models`
devuelve su alias en `code_model`, y el selector Local nombra a los dos («Gemma 4 E4B y Mellum 2.1»). El núcleo (`daimon-charla`) con Mellum es **Daimon-O**: para la persona es un solo modelo y así se llama en el selector, el costado del Cerebro, Modelos y los bots (`app/models.ts`, `DAIMON_O`); el alias queda para el cable y la tarjeta del Motor
(16/11/2026; antes decía «daimon-charla + Daimon» y no se sabía quién programaba).

**La visión del modelo ciego** (desde el 12/11/2026, [la guía](./guides/vision-chica.md)). Cuando el
modelo local no ve (Mellum), `vision_captioner.py` le pasa cada imagen como texto. Lo arma el
servicio opcional `nucleo` (`DAIMON_LOCAL_NUCLEO=1`, :8005): un llama-server en modo enrutador, en
el procesador, con tres modelos. La charla puede ir a la placa con `DAIMON_CHARLA_GPU_LAYERS=99` (en
`.daimon-runtime/nucleo.env`), al lado de Mellum con `DAIMON_N_CPU_MOE=28`: primera palabra 1,95 → 0,11 s y
módulos 7,6 → 1,3 s, a cambio de que Mellum escriba 22–24 tok/s en vez de 30–33 (22/11/2026, la guía). Gemma 4 E2B charla (`daimon-charla`), GLM-OCR copia el texto tal
cual (16–20 s por captura) y Qwen3-VL 2B describe la imagen (12–13 s). Con una pantalla larga que
trae un error, arriba del texto va una tarjeta (`error_card.py`). La charla le gana el procesador
a Mellum: él va con nice 10 y todos con `poll 0` (medido: la charla a 12 tok/s, como sola).

**La memoria de la PC es el límite real** (medido en una de 30 GB con una GTX 1650 de 4 GB). Con el núcleo, Daimon ocupa ~11,5 GB:
Mellum 7 GB, el núcleo 2,2 GB, la voz 0,65 GB y el resto ~1,3 GB (14/11/2026). El 14/11 un
exceso de memoria (Daimon con la voz pesada más tests de otra sesión) cerró la app de Claude
y, con ella, a Daimon, que se había levantado desde ahí. Para que un exceso corte sólo a Daimon,
levantarlo en su propio grupo con tope:
`systemd-run --user --scope --unit=daimon-servicios-HHMM -p MemoryMax=18G -p MemoryHigh=16G scripts/daimon up`.

Lo vigente está en `.daimon-runtime/local-model.env`, no acá. Un modelo de expertos (MoE) grande va
**denso en GPU, expertos en CPU** (`DAIMON_N_CPU_MOE`): las capas densas se recorren siempre y valen la
VRAM; los expertos se activan salteados y rinden bien en CPU.

Sin GPU NVIDIA nada de esto aplica: el stack corre en el build CPU sin ninguna de
estas variables.

---

## 8. Datos y estado

Lo que persiste se reparte en dos carpetas, y ninguna está versionada.

**Los datos de la persona** viven fuera del clon, en la carpeta de datos del usuario
(`~/.local/share/daimon` en Linux, `%LOCALAPPDATA%\Daimon` en Windows): reinstalar en otra
carpeta los encuentra. Son `chats.db`, `bots.db` (los bots, sus fichas y sus charlas),
`projects.db` con `project-sources/` y `monkeygrab/` (adjuntos, fuentes e índice),
`phone.db`, `agent-kernel.db` (SQLite/WAL del kernel; guarda el cuerpo de los correos propuestos:
0600 y tapada para los agentes), `artifacts/`, `context/`, `devices.json` y `senses.json`. La lista
es `DATA_DATABASES`, `DATA_FILES` y `DATA_DIRECTORIES` de `daimon_host/datos.py`; cada base se
puede mover sola con su variable (`DAIMON_CHATS_DB`, `DAIMON_BOTS_DB`, `DAIMON_AGENT_KERNEL_DB`…).

**Lo de la instalación** sigue en `.daimon-runtime/` del clon: los perfiles de los motores
(`local-model.env`, `nucleo.env`, `voice.env`, `whisper.env`), `run/*.log`, las cachés
(`test-envs/`, `model-digests.json`) y `worktrees/`, las copias de trabajo de los agentes, que el
confinamiento exige dentro del clon.

Quién decide la carpeta de datos es **el lanzador** (`scripts/daimon`, `daimon.ps1`), que antes
de arrancar el host corre `python -m daimon_host.datos preparar` y le pasa el resultado en
`DAIMON_DATA_DIR`:

- lo que diga `DAIMON_DATA_DIR` (entorno o `.env`), si está;
- si el clon es un worktree de git (una rama), su propio `.daimon-runtime`: código sin mergear no
  toca los datos de verdad;
- si no, la carpeta del usuario.

Un host arrancado sin el lanzador (una prueba, uno a mano) no recibe la variable y escribe en el
`.daimon-runtime` de su clon, como siempre. `daimon status` dice qué carpeta se usa.

La primera vez, `preparar` **muda** los datos del clon a la carpeta del usuario: copia cada base
con la API de respaldo de SQLite, verifica integridad y que cada tabla tenga las mismas filas,
reescribe las rutas absolutas que apuntaban a la carpeta vieja y deja `mudanza.json` con lo hecho.
El origen no se borra (queda una nota, `DATOS-MUDADOS.txt`); si algo falla no queda nada a medias
y el host no arranca vacío. Si la carpeta del usuario ya tiene datos de otra instalación, mandan
esos. Lo guardado en las bases con rutas relativas (`.daimon-runtime/artifacts/...`) sigue
valiendo: ese prefijo se resuelve contra la carpeta de datos (`paths.resolve_data_uri`).

El host toma un candado (`host.lock`) sobre su carpeta de datos: un segundo host sobre las mismas
bases no arranca y dice quién las tiene.

Fuera del runtime: **misMEM** es externo, el host habla con él por MCP
(`mismem_client.py`, sobre el cliente MCP genérico `mcp_http.py`: JSON-RPC a mano, sin
el SDK, porque el host no tiene dependencias) y queda deshabilitado —no-op— mientras no estén
`DAIMON_MISMEM_URL` y `DAIMON_MISMEM_AUTH`. El recuerdo busca en toda la memoria
(todos los ámbitos, por palabras y por significado, que resuelve misMEM); lo que
Daimon guarda va al ámbito `daimon`; cada bot guarda en el suyo
(`daimon/bot/<id>`, y `daimon/bots` el hilo del creador). Los ámbitos personales (`personal`; se cambian con `DAIMON_MISMEM_PRIVATE_SCOPES`) sólo
entran al prompt cuando el turno no puede salir de la máquina: con un modelo de
nube en juego —chat en nube o en "preguntar", Observador en nube, agentes— quedan
afuera. **`corpora/`** es fuente, no estado:
los corpus de los módulos y `kernel.json` con el carácter;
`scripts/build_kernel.py` regenera el corpus. El **`localStorage`** del navegador y de la app de
escritorio guarda sólo preferencias y punteros: la clave de API
(`daimon_api_key`), la sesión activa del kernel, la carpeta del modo Work, el
proyecto abierto, el alcance del workspace y la posición del divisor del canvas.

---

## 9. Seguridad y orígenes

Una sola clave compartida, `X-Daimon-Key`, en un header. Los dos hosts imponen el
mismo contrato: `services/host-rs/src/auth.rs` y
`services/host/daimon_host/auth_middleware.py`. Con `DAIMON_API_KEY` sin setear
la autenticación queda apagada, que es el default de desarrollo local.

**Documentación de herramientas.** De un machete de herramienta (uv, git, react… los 17 de
`docs_cache.TOOL_LIBRARIES`) va al turno el extracto que responde, no el manual entero
(`docs_cache.py`, vectores en `~/.cache/daimon/docs-cache`; `DAIMON_DOCS_EXCERPT=0` vuelve al
entero). Nada sale de la máquina: la consulta a Context7 se sacó el 15/11/2026 (medido el 5/11,
mismos aciertos y ~2 s más de primera palabra en local).

**host-rs hay que recompilarlo** cuando cambia la lista de cabeceras de CORS (`allow_headers` en
`services/host-rs/src/main.rs`): el binario que lleva la app de escritorio no se actualiza solo.
`x-daimon-approval` está en esa lista desde la etapa 3 de correo (la aprobación viaja en ella); un
host-rs viejo bloquea su preflight desde `tauri://localhost` y nadie puede aprobar. Después de
cambiarla: `cd services/host-rs && cargo build --release` y volver a empaquetar la app.

**Metro** (`apps/mobile/metro.config.js`) reenvía `/v1` al host sin `Origin`, así que sólo atiende
a pedidos locales: `metro-guard.js` responde 403 si el socket no es loopback, si `Host` no es local o
si hay cabeceras de reenvío (un túnel conecta desde 127.0.0.1), antes de reenviar. La vista
web corre con `expo start --localhost`, y `pnpm --filter @daimon/mobile test:metro` prueba la guarda.

La lista de orígenes de casa está duplicada a propósito y tiene que coincidir:
`auth.rs::local_browser_origin` y `daimon_host/origins.py` (`ALLOWED_ORIGINS`).
Son doce orígenes exactos. Entre ellos está **`tauri://localhost`**: en Linux la
WebView de Tauri (WebKitGTK) usa ese esquema, no un subdominio http, y sin esa
entrada la app de escritorio tenía todos los fetch bloqueados por CORS con el
backend sano. En Windows la WebView2 sirve la app desde **`http://tauri.localhost`**.
`tests/test_webview_origins.py` exige que las dos listas sean iguales y tengan
los dos orígenes. CORS acepta además los hostnames MagicDNS de Tailscale
(`*.ts.net`, o sólo los de `DAIMON_TAILNET` si está definida), para la PWA y un
navegador por tailnet; esos orígenes pueden leer respuestas pero **no** pasan
sin la key.

La clave protege al host de la red. A los clientes de la propia máquina los
distingue una exención de loopback, que pide tres cosas: el peer TCP del socket
—jamás un header reenviable— en loopback; un `Host` que nombre a esta máquina
(un dominio ajeno apuntado a 127.0.0.1 llega same-origin y sin `Origin`: DNS
rebinding); y un `Origin` ausente o de casa. Un navegador local hostil puede
disparar fetch contra 127.0.0.1, pero no puede falsificar su `Origin`, y
`*.ts.net` no es de casa: lo publica cualquiera con Tailscale Funnel. Un cliente
sin `Origin` (curl, un script, la app nativa) es un proceso del mismo usuario,
que ya puede leer el `.env`. `/v1/local/bootstrap`, que entrega la key, aplica
el mismo filtro. Fuera de loopback, la key se exige siempre. Exentos: `/health` y
`/api/auth/*` (el cliente todavía no tiene sesión).

Los WebSockets son un caso aparte: la API del navegador no permite headers custom
en el handshake, así que `/ws/*` —y sólo `/ws/*`— acepta la key por subprotocolo
(`daimon-key.<token>`, preferido) o por query param. El middleware de Python es
`BaseHTTPMiddleware` y Starlette no lo corre en scopes WebSocket: `/ws/terminal`
se autentica solo con `ws_auth`. Por lo mismo, en axum el
CORS va **afuera** de auth: el preflight `OPTIONS` no lleva headers custom y con
auth por fuera se comía un 401.

---

## 10. Cómo se prueba y cómo se compila

Cada comando dice al final cuántas pruebas pasaron; si dice menos que antes, algo dejó de correr:

```bash
cd services/host && uv run pytest -q
cd services/host && uv run pytest -q --rootdir=../.. ../../tests   # voz, scripts e instaladores
pnpm --filter @daimon/shell test
pnpm --filter @daimon/mobile test
cd services/host-rs && cargo test --workspace
cd apps/desktop/src-tauri && cargo test
```

Con la máquina cargada (el modelo arriba y una compilación) la suite del shell da a veces
un test de tiempos caído (la escritura de a poco de los bots, un stepper que pasa los 5 s):
corrido solo, pasa. Antes de la suite entera del host, mirar `free`: con poca RAM la
máquina se queda sin memoria.

Si `cargo` no está en el PATH, los comandos de Rust y el build de escritorio necesitan
`PATH="$HOME/.cargo/bin:$PATH"`.

Si se cambió `services/host-rs` (por ejemplo la lista de cabeceras CORS), recompilarlo antes de
probar la app empaquetada: el binario viejo sigue respondiendo como antes (ver "Seguridad y orígenes").

El instalador completo, con la app, los hosts y la voz, se arma en Docker con
`bash scripts/paquete/armar-deb.sh`. Sólo la ventana:

```bash
PATH="$HOME/.cargo/bin:$PATH" CARGO_BUILD_JOBS=2 \
  pnpm --filter @daimon/desktop build --bundles deb
```

`CARGO_BUILD_JOBS=2` no es decorativo: sin límite, el build satura la máquina. El
`beforeBuildCommand` de Tauri reconstruye el shell antes de embeberlo, así que el
`.deb` nunca sale con un `dist` viejo adentro.

Los instaladores de Windows se arman en Windows, por partes que no dependen entre sí
(`scripts/paquete/windows/compilar.ps1 {ventana|motor|oido}`, y con las tres listas `programa` e
`instalador`). El programa queda con la misma forma que un clon, en `%LOCALAPPDATA%\daimon-app\programa`,
y lo de la persona al lado:

| | Qué es | Cómo se prueba |
|---|---|---|
| `daimon-windows-x64.exe` | la app nativa (`daimon.iss`) | `probar.ps1`: la instala, la usa, la actualiza con su botón y la saca |
| `daimon-windows-wsl.exe` | pone WSL, Ubuntu y el `.deb` (`wsl.iss`, `wsl.ps1`, `wsl.sh`) | `probar-wsl.ps1`, en un Windows sin WSL, uno sin Ubuntu y uno con un Ubuntu en uso |

Las dos pruebas usan la app con `scripts/paquete/ensayo.py`, el mismo que prueba el `.deb`, y rompen el
Windows donde corren: van en uno descartable (el flujo `windows` del repo público).

Lo nativo del escritorio, por sistema:

| | Linux (GNOME, Wayland) | Windows 11 |
|---|---|---|
| Alt+Z / Alt+X / Alt+C | portal `GlobalShortcuts` (`apps/desktop/src-tauri/scripts/shortcuts_portal.py`) | hook `WH_KEYBOARD_LL` (`src/win_hotkeys.rs`) |
| Captura de pantallas | portal ScreenCast (`apps/desktop/src-tauri/scripts/screen_portal.py`) | GDI (`src/win_capture.rs`), sin permiso que olvidar |
| Estela | override-redirect en XWayland (`apps/desktop/src-tauri/scripts/estela_overlay.py`) | ventanas por capas Win32 (`src/win_estela.rs`) |
| Micrófono y autoplay | `configure_linux_webview` (WebKitGTK) | `src/win_webview.rs` + `WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS` |
| Foco de la caja de Alt+X | hora del servidor X (`screen::take_keyboard`) | `AttachThreadInput` + `SetForegroundWindow` |

Los dos caminos hablan el mismo protocolo hacia `shortcuts.rs` y `estela.rs`:
el shell no sabe en qué sistema corre.

---

## 11. Dónde está cada cosa

```
apps/shell/src/      hooks/ (useChat, useAgentKernel, useWorkMode, useVoice…),
                     voice/ (endpoints, LocalVoiceProvider, WhisperSTT + microphone + whisperRequest),
                     app/ (auth, remote, identity, memoryApi), components/
                     components/avatar/: el monitor de daimon — Ajustes → Apariencia y
                     todas las pantallitas (CrtMonitor sprite): carcasa pre-renderizada
                     en 37 ángulos + ojos SVG pegados al vidrio; tres personajes con su
                     color fijo (eyes.ts); ver tools/avatar-render/
                     components/bots/: los bots — sección de la barra, vista de
                     charla, ficha y ajuste de modelo (hooks/useBots, app/botsApi)
apps/desktop/src-tauri/src/  hotkey, webview del navegador, pantalla, carpeta,
                     abrir una sesión en otro programa o ventana (open_in.rs)
packages/core/src/   contratos y reglas compartidas por escritorio y teléfono

services/host/daimon_host/
  server.py            create_app: perfiles, CORS, auth, montaje de routers
  routes/              chat, editor, proyectos, memoria, spores, kernel…
  chat_pipeline.py     armado del prompt (spore, tools, conocimiento, memoria)
  policy.py            decide(): local / nube / preguntar / admitir
  escalation.py        compuerta de calidad y resolución del turno
  agent_kernel/        almacén SQLite del kernel (schemas, store en capas) y su router
  agent_runtime/        ejecutor por capas (CLIs, modelo) y worker de leases
  bots/                los bots: almacén, herramientas, turno y rutas (§5 bis)
  mail/                el correo de Gmail: bóveda cifrada, conexión con Google y rutas (§5 bis)
  hablationx/          interfaz de computadora en vivo (captura continua, streaming de
                       herramientas, voz, overlay y evidencia; ver docs/hablationx.md)
  helpers/hablationx_portal.py, hablationx_overlay.py    ayudantes de portal GTK/GStreamer
  coding_workflow.py + git_workflow.py    runs de código: worktrees,
                       instantáneas, ff-only, git apply
  origins.py           orígenes de navegador confiables
  tests/               las pruebas (`pytest`, ver §10)

services/host-rs/    src/ (router, auth, proxy, editor, terminal, spores…),
                     crates/, spores/public/ (38 módulos con su spore.toml),
                     spores_manifest.json (el roster: 19 dominios)

scripts/             daimon (orquestador), start-llm.sh, start-helper.sh,
                     local_voice_server.py, voice_engines.py, setup-workbench.py,
                     build_kernel.py, install-*.sh
tools/avatar-render/ el monitor en Blender: hoja de ángulos, ícono de la app y STL
corpora/             los corpus de los módulos y kernel.json
voice-packs/         marvin-piper, marvin, daniela, daimon-voice
eval/ · tests/       casos de enrutado · suite raíz (voz, scripts, instaladores)
.daimon-runtime/     lo de la instalación: perfiles de motores, registros, copias de trabajo (§8)
```

Documentación viva: [la guía de la beta](./guides/beta.md), [Daimon-O](./guides/instalar-daimon-o.md),
[Hablationx](./hablationx.md), el [README](../README.md), [CONTRIBUTING](../CONTRIBUTING.md) y
[NOTICE](../NOTICE.md).
