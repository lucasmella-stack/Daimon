<p align="center">
  <img src="apps/desktop/src-tauri/icons/icon.png" alt="DAIMON" width="140" height="140">
</p>

<h1 align="center">DAIMON</h1>

<p align="center">
  <strong>La inteligencia es para todos.</strong>
</p>

<p align="center">
  Un compañero de IA que corre en tu máquina: ve lo que le mostrás, te habla,<br>
  recuerda entre sesiones y trabaja con vos — con la nube sólo cuando vos la elegís.
</p>

<p align="center">
  <strong>Descargar la beta</strong>
</p>

<p align="center">
  <a href="https://github.com/lucasmella-stack/Daimon/releases/latest/download/daimon-amd64.deb"><img src="docs/images/bajar-linux.svg" alt="Descargar para Linux" height="44"></a>
  <a href="https://github.com/lucasmella-stack/Daimon/releases/latest/download/daimon-windows-x64.exe"><img src="docs/images/bajar-windows.svg" alt="Descargar para Windows" height="44"></a>
  <a href="https://github.com/lucasmella-stack/Daimon/releases/latest/download/daimon-windows-wsl.exe"><img src="docs/images/bajar-wsl.svg" alt="Descargar para Windows con WSL" height="44"></a>
  <a href="https://github.com/lucasmella-stack/Daimon/releases/latest/download/daimon-android.apk"><img src="docs/images/bajar-android.svg" alt="Descargar para Android" height="44"></a>
  <a href="https://daimon.soy/#lista"><img src="docs/images/bajar-mac.svg" alt="Mac, pronto: dejá tu correo" height="44"></a>
</p>

<p align="center">
  <a href="#manifiesto">Manifiesto</a> ·
  <a href="#qué-es-daimon">Qué es</a> ·
  <a href="#instalar">Instalar</a> ·
  <a href="#el-móvil">El móvil</a> ·
  <a href="#arquitectura">Arquitectura</a> ·
  <a href="#filosofía">Filosofía</a> ·
  <a href="#contribuir">Contribuir</a> ·
  <a href="#licencia">Licencia</a> ·
  <a href="#in-english">English</a>
</p>

<p align="center">
  <img src="docs/images/charla-y-lienzo.webp" alt="La charla, con una página recién hecha abierta en el lienzo de al lado" width="860">
</p>

---

## Manifiesto

<p align="center">
  <em>Inteligencia al servicio de la humanidad</em>
</p>

Creemos que el conocimiento es una de las herramientas más poderosas para transformar el mundo.
Y creemos que comprenderlo no debería ser un privilegio reservado a unos pocos.

> **Daimon nace de una convicción: la inteligencia artificial debe estar al servicio de todas las personas, no solo de quienes pueden permitírsela.**

Nuestra misión es construir un compañero inteligente, **universal, accesible y de libre elección**.
Una inteligencia que acompañe a cada persona en su vida cotidiana, que simplifique lo complejo,
resuelva problemas y, sobre todo, ayude a comprender.

No queremos una inteligencia artificial que piense en lugar de las personas, sino una que amplíe
sus capacidades. Que les permita aprender, crear, cuestionar y tomar decisiones con mayor autonomía.

Aspiramos a reducir las barreras económicas y tecnológicas que separan a las personas del
conocimiento, haciendo que una inteligencia verdaderamente útil esté al alcance de todos.

> Porque creemos que **una sociedad donde más personas comprenden problemas complejos podría tomar mejores decisiones colectivas.**

Sabemos que Daimon no resolverá por sí solo los grandes problemas de la humanidad. Pero creemos
que cada persona que comprende mejor el mundo tiene más herramientas para contribuir a transformarlo.

Nuestro horizonte es una humanidad **más consciente, más libre y más capaz de cooperar**.

<h3 align="center">
  No buscamos que la inteligencia artificial sustituya el potencial humano.<br>
  Buscamos que lo multiplique.
</h3>

<p align="center">
  <sub><strong>DAIMON</strong> — <em>La inteligencia es para todos.</em></sub>
</p>

---

## Qué es Daimon

Un **compañero de IA que corre en tu computadora**, también en una laptop con una placa de 4 GB o sin placa. Conversa,
habla, ve la pantalla cuando se lo pedís, programa sobre tus carpetas y hace tareas por vos. Para lo sensible, pregunta.

> **Es una beta.** Anda todos los días en la máquina donde se hace, y en pocas más. Si algo falla, tocá la **llavecita**
> al pie de la barra (o en el panel del móvil) y contalo: se convierte en un reporte acá, sin que necesites cuenta.

| | Qué hace | Estado |
|---|---|---|
| **Charla** | Con un modelo local o uno de nube, con imágenes, archivos y un lienzo al lado. Un selector elige el modelo. | estable |
| **Voz** | Daimon habla con su propia voz, en el procesador. | estable · para dictarle, [bajá un modelo](docs/guides/beta.md#que-te-escuche) |
| **Acompañante** | Alt+Z para hablarle, Alt+X para escribirle, Alt+C para señalarle algo en la pantalla. | estable en Linux (Wayland) |
| **Código** | Dos agentes, Arquitecto y Peón, trabajan en una copia aparte: tu carpeta no cambia hasta que aceptás. | estable |
| **Bots** | Agentes con nombre, misión y tareas programadas. Se crean hablándole a Mr. Bot Boss. | estable |
| **Móvil** | La misma charla, los bots y el código desde Android, hablando con tu PC. | beta · iPhone, todavía no |
| **Windows** | Lo mismo, con su instalador. Lo que corre un agente ahí [no va encerrado](docs/guides/beta.md#en-windows). | beta, recién salida |

<p align="center">
  <img src="docs/images/codigo.webp" alt="El editor: a la izquierda el pedido, a la derecha el archivo" width="860">
  <br><sub>Las charlas y el proyecto de las fotos son de ejemplo.</sub>
</p>

### Tus datos

- **Quedan en tu computadora**: charlas, proyectos, bots y claves.
- **La nube es opcional.** Si elegís un proveedor (DeepSeek, OpenRouter, Gemini…), lo que le preguntes va a ese
  proveedor, con tu clave y bajo sus condiciones.
- **El móvil** le habla a tu PC. Lejos de casa pasa por un servidor nuestro que sólo reenvía mensajes cifrados de punta
  a punta: no puede leerlos ni los guarda. Tu PC no se conecta a él hasta que pedís el primer QR.
- **Sin telemetría.** Lo único que sale hacia nosotros es el reporte que vos mandás.

El detalle está en [daimon.soy/privacidad](https://daimon.soy/privacidad/).

---

## Instalar

En una PC de 64 bits. Bajá el de tu sistema y abrilo con doble clic:

| Tu sistema | Qué bajar | Para saber |
|---|---|---|
| **Linux** · Ubuntu 24.04 o más nuevo | [`daimon-amd64.deb`](https://github.com/lucasmella-stack/Daimon/releases/latest/download/daimon-amd64.deb) | O desde la terminal: `sudo apt install ./daimon-amd64.deb` |
| **Windows** 10 u 11 | [`daimon-windows-x64.exe`](https://github.com/lucasmella-stack/Daimon/releases/latest/download/daimon-windows-x64.exe) | Windows todavía no lo conoce: **Más información → Ejecutar de todas formas** |
| **Windows con WSL** | [`daimon-windows-wsl.exe`](https://github.com/lucasmella-stack/Daimon/releases/latest/download/daimon-windows-wsl.exe) | Es el de Linux adentro de tu Windows. Si faltan WSL o Ubuntu, los pone |
| **Android** | [`daimon-android.apk`](https://github.com/lucasmella-stack/Daimon/releases/latest/download/daimon-android.apk) | [Habla con tu PC](#el-móvil) |
| **Mac** | Pronto | |

Al abrirlo, elegí con qué piensa: **Nube**, con tu clave, o **En mi PC**, y ahí se baja el modelo.

| | Mínimo | Para el modelo local |
|---|---|---|
| Memoria | 8 GB | 16 GB; recomendado 32 |
| Disco | 2 GB | de 2 a 15 GB más, según el modelo |
| Placa | ninguna | NVIDIA de 4 GB o más; sin placa anda, más lento |

En otra distribución se [compila desde acá](docs/guides/beta.md#compilarlo).

La [guía de la beta](docs/guides/beta.md) sigue desde acá: los primeros pasos, qué hacer si algo no levanta, actualizar y
desinstalar. Qué cambió en cada versión: [NOVEDADES.md](NOVEDADES.md).

---

## El móvil

1. En tu Android, bajá [`daimon-android.apk`](https://github.com/lucasmella-stack/Daimon/releases/latest/download/daimon-android.apk)
   e instalalo. Si es viejo y no lo acepta, [la de 32 bits](https://github.com/lucasmella-stack/Daimon/releases/latest/download/daimon-android-32.apk).
2. En la PC, abajo a la izquierda, tocá tu nombre → **Conectar el teléfono**: aparece un QR.
3. En el móvil, **QR**, y apuntá a la pantalla.

Tu PC tiene que estar prendida: el móvil es una ventana a ella.

---

## Arquitectura

```mermaid
graph LR
    Shell["Escritorio y navegador<br/>React · Tauri"] --> Rust
    Movil["Móvil<br/>Expo"] -- "casa o relevo, cifrado" --> Rust
    Rust["host-rs<br/>la puerta: autentica y reenvía"] --> Python
    Python["host<br/>charla, código y bots"] --> Local["Modelos locales<br/>llama.cpp"]
    Python -. "si la elegís" .-> Nube["Nube"]
    Shell --> Voz["Voz<br/>Piper"]
```

```text
apps/shell      la interfaz (React)              services/host      la charla, los agentes y los bots (Python)
apps/desktop    la app de escritorio (Tauri)     services/host-rs   la puerta y el relevo (Rust)
apps/mobile     la app móvil (Expo)              packages/core      lo que comparten la interfaz y el móvil
corpora         los módulos de conocimiento      voice-packs        las voces
```

[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) describe cómo funciona hoy: servicios, puertos y el recorrido de un turno.

### Lo que vive aparte

| | Para qué | Si no está |
|---|---|---|
| [misMEM](https://github.com/lucasmella-stack/misMEM) | Que recuerde entre charlas | Todo anda, sin memoria a largo plazo |
| [MonkeyGrab](https://github.com/iDiagoValeta/localOllamaRAG) | Preguntarle a tus PDF en Proyectos | Proyectos no responde sobre documentos |
| whisper.cpp | Dictarle en el escritorio | En el navegador dicta el propio navegador |

---

## Filosofía

- **Accesible por diseño.** Tiene que andar en la máquina que la gente ya tiene. Lo caro es opcional.
- **Ampliar, no reemplazar.** Explica, muestra y pide permiso; una aprobación cubre una sola acción.
- **Capas separadas.** Cada pieza habla por HTTP o MCP: cambiás de modelo sin tocar el resto.
- **Se usa mientras se hace.** Crece con el uso real.

---

## Contribuir

Hay [tareas para empezar](https://github.com/lucasmella-stack/Daimon/labels/good%20first%20issue), y [CONTRIBUTING.md](CONTRIBUTING.md) dice
cómo levantar Daimon para tocarlo y mandar tu cambio. Un reporte claro también ayuda. Un problema de seguridad va
[en privado](SECURITY.md), no en un issue. Acá [nos tratamos bien](CODE_OF_CONDUCT.md).

---

## In English

Daimon is an AI companion that runs on your own computer: chat, voice, screen help, coding agents, scheduled bots and an
Android app. It works with local models, even on a 4 GB GPU or none, and uses the cloud only when you choose a provider.
Chats, projects and keys stay on your machine, and there is no telemetry.

It is a public beta for 64-bit PCs. Download yours and open it:
[Ubuntu 24.04 or newer](https://github.com/lucasmella-stack/Daimon/releases/latest/download/daimon-amd64.deb),
[Windows 10 or 11](https://github.com/lucasmella-stack/Daimon/releases/latest/download/daimon-windows-x64.exe) (choose “More info”, then “Run anyway”: it
isn't signed yet), or [the Linux one inside Windows](https://github.com/lucasmella-stack/Daimon/releases/latest/download/daimon-windows-wsl.exe),
which adds WSL and Ubuntu if they are missing. A Mac version will come later.
The interface and the documentation are in Spanish for now. Issues and pull requests in English are welcome:
[CONTRIBUTING.md](CONTRIBUTING.md) has the commands to run it from source.

---

## Licencia

[AGPL-3.0](LICENSE): podés usarlo, estudiarlo, cambiarlo y compartirlo; si lo ofrecés como servicio, tus cambios también
se comparten. La voz de Daimon y el código de terceros tienen sus propias condiciones, en [NOTICE.md](NOTICE.md).

<p align="center">
  <strong>DAIMON</strong> — La inteligencia es para todos.<br>
  <a href="https://daimon.soy">daimon.soy</a>
</p>
