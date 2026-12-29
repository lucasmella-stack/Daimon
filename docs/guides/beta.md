# Guía de la beta

Para quien instala Daimon por primera vez. Cómo está hecho por dentro es [ARCHITECTURE](../ARCHITECTURE.md).

## Instalar

Bajá [`daimon-amd64.deb`](https://github.com/lucasmella-stack/Daimon/releases/latest/download/daimon-amd64.deb) y abrilo
con doble clic, o:

```bash
sudo apt install ./daimon-amd64.deb
```

### En Windows 11, con WSL

**Todavía no se probó en Windows.** En PowerShell, como administrador:

```powershell
wsl --install -d Ubuntu-24.04
```

Abrí Ubuntu, creá tu usuario y corré ahí adentro:

```bash
curl -fsSLO https://raw.githubusercontent.com/lucasmella-stack/Daimon/main/scripts/paquete/probar-wsl.sh && bash probar-wsl.sh
```

Instala Daimon, lo abre, te hace cuatro preguntas y deja un informe copiado para pegarlo en un issue. No lleva tu nombre
ni tus charlas. Los atajos Alt+Z, Alt+X y Alt+C no andan ahí. Para volver a abrirlo: `daimon`.

## Los primeros pasos

1. Abrí **Daimon** desde el menú de aplicaciones. No hace falta cuenta: **Continuar sin cuenta**.
2. Elegí con qué piensa:
   - **Nube**: al terminar la bienvenida, agregá un proveedor y pegá tu clave. Lo que preguntes va a ese proveedor.
   - **En mi PC**: se baja el modelo que entra en tu equipo y queda en uso solo. No sale nada de tu máquina.
3. Escribile. Después probá una carpeta tuya en **Código** y creá un bot en **Bots**.

Lo que Daimon va a hacer sobre tus archivos te lo pregunta antes. Una aprobación cubre una sola acción.

**Con tu suscripción de Claude, Codex o Gemini**: Daimon usa el programa de cada uno. En **Cerebro → Modelos → Por
suscripción**, **Instalar** te deja el comando escrito en la terminal: apretá Enter, abrilo ahí mismo y entrá con tu
cuenta. Después elegilo en el selector de modelos de **Código**.

Los conectores que tengas en Claude Code se prenden en **Cerebro → Conexiones**. Codex, y los conectores que arrancan con
`npx`, necesitan [Node](https://nodejs.org).

## El móvil

Bajá [`daimon-android.apk`](https://github.com/lucasmella-stack/Daimon/releases/latest/download/daimon-android.apk) e instalalo: Android te va a pedir
permiso para instalar desde el navegador. En la PC, abajo a la izquierda, **tu nombre → Conectar el teléfono** muestra el QR; vence a los 10 minutos.

- La PC tiene que estar prendida y con Daimon andando.
- El QR lleva la llave con que el móvil cifra lo que le manda a tu PC. No lo compartas.
- Para quitar un teléfono, borralo de esa misma lista.
- La memoria (misMEM) y el escritorio de un bot no se abren por el relevo. Para tenerlos hace falta
  [Tailscale](../../apps/mobile/README.md#por-tailscale).

## Que te escuche

En **Cerebro → Modelos → Transcripción**, bajá un modelo de Whisper. Corre en tu PC.

## Si algo no anda

```bash
daimon status
```

Dice qué está prendido. Lo que figura como opcional puede faltar. Para ver por qué no levantó uno:

```bash
daimon logs host
```

Vale `host`, `hostrs`, `voice`, `whisper`, `llm` y `nucleo`.

| Qué ves | Qué hacer |
|---|---|
| La app abre y no contesta | `daimon status`: tienen que estar `host-rs` y `host-python`. Si no, `daimon up` |
| «No hay ningún modelo encendido» | En **Cerebro → Modelos**, conectá un proveedor o bajá un modelo |
| Un conector de Claude no aparece en un pedido | Fijate que esté prendido en **Cerebro → Conexiones**. Si no prende, ahí dice por qué |
| **Proyectos** dice que falta MonkeyGrab | Se instala aparte: el paquete todavía no lo trae |
| El móvil dice que la PC no está | La PC está suspendida o sin internet. Si cambiaste de red, esperá unos segundos |

Y si no se resuelve, **la llavecita**: contá qué hiciste, qué esperabas y qué pasó. Se publica acá, a la vista de todos,
con la versión y tu sistema, sin tus charlas ni archivos. Lo que parece una clave o un correo se tapa antes de mandarlo.

## Actualizar

Cuando hay una versión nueva aparece **Actualizar Daimon** arriba de tu perfil, hasta 40 minutos después de que sale: un
clic la baja, Ubuntu te pide la contraseña y la app se reabre. No toca tu configuración ni tus charlas. La `0.1.1-beta.1` no trae el botón: ahí bajá el `.deb` nuevo,
instalalo encima y abrí Daimon. El móvil, igual: instalá el APK nuevo.

## Desinstalar

```bash
sudo apt remove daimon
```

Y borrá lo que no quieras conservar:

| Carpeta | Qué tiene |
|---|---|
| `~/.local/share/daimon-app` | **tus charlas, proyectos, bots y claves** |
| `~/.local/share/soy.daimon.app` | lo que guarda la ventana |
| `~/models/daimon` | los modelos |
| `~/.cache/daimon` | temporales |

## Compilarlo

Para tocar el código, o si tu distribución no usa `.deb`. El instalador de la fuente revisa que esté todo y dice qué
falta. En Ubuntu o Debian, lo del sistema es:

```bash
sudo apt install git curl python3 pkg-config build-essential libwebkit2gtk-4.1-dev libgtk-3-dev libayatana-appindicator3-dev librsvg2-dev libssl-dev
```

Y aparte: [Node 22 o más nuevo](https://nodejs.org), `pnpm` (`npm install -g pnpm`), [Rust](https://rustup.rs) y
[uv](https://docs.astral.sh/uv/). Compilar tarda: contá con un rato largo la primera vez, más la descarga del modelo.

```bash
curl -fsSL https://raw.githubusercontent.com/lucasmella-stack/Daimon/main/scripts/instalar.sh -o instalar-daimon.sh
```

```bash
bash instalar-daimon.sh
```

Deja Daimon en `~/daimon` y lo pone en el menú. Con `DAIMON_INSTALAR_MODELO=0` adelante no baja el modelo local (14,6 GB).
Los mandos son los mismos, desde ahí: `~/daimon/scripts/daimon status`. Los datos quedan en `~/.local/share/daimon` y
las claves en `~/.config/daimon`, aparte de los de la app instalada.

Para actualizar:

```bash
bash ~/daimon/scripts/daimon down; cd ~/daimon && git pull --ff-only && bash scripts/instalar.sh
```

Para que te escuche hace falta whisper.cpp:

```bash
sudo apt install cmake
```

```bash
git clone --depth 1 https://github.com/ggml-org/whisper.cpp ~/.local/src/whisper.cpp
```

```bash
cd ~/.local/src/whisper.cpp && cmake -B build && cmake --build build -j2 --target whisper-server
```

El `.deb` se arma con `bash scripts/paquete/armar-deb.sh`; hace falta Docker.
