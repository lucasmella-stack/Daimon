# Guía de la beta

Para quien instala Daimon por primera vez. Cómo está hecho por dentro es [ARCHITECTURE](../ARCHITECTURE.md).

## Antes de instalar

El instalador revisa que esté todo y dice qué falta. En Ubuntu o Debian, lo del sistema es:

```bash
sudo apt install git curl python3 pkg-config build-essential libwebkit2gtk-4.1-dev libgtk-3-dev libayatana-appindicator3-dev librsvg2-dev libssl-dev
```

Y aparte: [Node 22 o más nuevo](https://nodejs.org), `pnpm` (`npm install -g pnpm`), [Rust](https://rustup.rs) y
[uv](https://docs.astral.sh/uv/). Compilar tarda: contá con un rato largo la primera vez, más la descarga del modelo.

## Los primeros pasos

1. Abrí **Daimon** desde el menú de aplicaciones. No hace falta cuenta: **Continuar sin cuenta**.
2. Elegí con qué piensa, en el selector de la caja de texto:
   - **Local**, si el instalador bajó el modelo. No sale nada de tu máquina.
   - **Nube**: en **Cerebro → Modelos**, agregá un proveedor y pegá tu clave. Lo que preguntes va a ese proveedor.
3. Escribile. Después probá una carpeta tuya en **Código** y creá un bot en **Bots**.

Lo que Daimon va a hacer sobre tus archivos te lo pregunta antes. Una aprobación cubre una sola acción.

## El móvil

Bajá el APK de [las versiones](https://github.com/lucasmella-stack/Daimon/releases) e instalalo: Android te va a pedir
permiso para instalar desde el navegador. En la PC, abajo a la izquierda, **tu nombre → Conectar el teléfono** muestra el QR; vence a los 10 minutos.

- La PC tiene que estar prendida y con Daimon andando.
- El QR lleva la llave con que el móvil cifra lo que le manda a tu PC. No lo compartas.
- Para quitar un teléfono, borralo de esa misma lista.
- La memoria (misMEM) y el escritorio de un bot no se abren por el relevo. Para tenerlos hace falta
  [Tailscale](../../apps/mobile/README.md#por-tailscale).

## Que te escuche

Hablarle desde el móvil o el escritorio necesita whisper.cpp en la PC. Todavía no lo pone el instalador:

```bash
sudo apt install cmake
```

```bash
git clone --depth 1 https://github.com/ggml-org/whisper.cpp ~/.local/src/whisper.cpp
```

```bash
cd ~/.local/src/whisper.cpp && cmake -B build && cmake --build build -j2 --target whisper-server && bash models/download-ggml-model.sh small && mkdir -p ~/models/daimon/whisper && mv models/ggml-small.bin ~/models/daimon/whisper/
```

Después, `~/daimon/scripts/daimon restart`.

## Si algo no anda

```bash
~/daimon/scripts/daimon status
```

Dice qué está prendido. Lo que figura como opcional puede faltar. Para ver por qué no levantó uno:

```bash
~/daimon/scripts/daimon logs host
```

Vale `host`, `hostrs`, `shell`, `voice`, `whisper`, `llm` y `nucleo`.

| Qué ves | Qué hacer |
|---|---|
| La app abre y no contesta | `daimon status`: tienen que estar `host-rs` y `host-python`. Si no, `daimon up` |
| «No hay ningún modelo encendido» | El modelo no entró o no se bajó. Usá la nube, o corré `bash ~/daimon/scripts/daimon-o instalar` |
| No habla la primera vez | La voz baja lo suyo en el primer arranque: esperá un minuto y probá de nuevo |
| El móvil dice que la PC no está | La PC está suspendida o sin internet. Si cambiaste de red, esperá unos segundos |

Y si no se resuelve, **la llavecita**: contá qué hiciste, qué esperabas y qué pasó. Se publica acá, a la vista de todos,
con la versión y tu sistema, sin tus charlas ni archivos. Lo que parece una clave o un correo se tapa antes de mandarlo.

## Actualizar

Volvé a correr el instalador. Trae lo nuevo, compila y no toca tu configuración ni tus charlas:

```bash
bash ~/daimon/scripts/daimon down; cd ~/daimon && git pull --ff-only && bash scripts/instalar.sh
```

El móvil se actualiza instalando el APK nuevo encima.

## Desinstalar

```bash
~/daimon/scripts/daimon down
```

Y borrá lo que no quieras conservar:

| Carpeta | Qué tiene |
|---|---|
| `~/daimon` | el programa |
| `~/.local/share/daimon` | **tus charlas, proyectos y bots** |
| `~/.config/daimon` | claves guardadas |
| `~/models/daimon` | los modelos |
| `~/.cache/daimon` | temporales |
| `~/.local/src/whisper.cpp` | el oído, si lo instalaste |
| `~/.local/share/applications/daimon.desktop` | la entrada del menú |
