# El núcleo local: Gemma E2B para charlar, GLM-OCR y Qwen3-VL para ver, en el procesador

Decidido por Lucas el 12/11/2026, como parte de dejar a Mellum como único modelo grande
([el motor de código](./motor-mellum-codigo.md)). Mellum no ve. Cuando el modelo local es ciego,
el host le pasa cada imagen como texto (`vision_captioner.py`), y ese texto sale de dos modelos chicos.

| Modelo | Alias | Para qué | Medido (procesador tranquilo) |
|---|---|---|---|
| GLM-OCR 0,9B (Q8_0) | `daimon-ocr` | copiar el texto tal cual: errores, código, pantallas | 16–20 s por captura con la imagen ≤512 tokens |
| Qwen3-VL 2B (Q4_K_M) | `daimon-vista` | describir en castellano lo que se ve | 12–13 s con la imagen ≤256 tokens |

Se piden a la vez. El modelo de chat recibe la descripción, el texto copiado y una nota: si las dos
cosas no coinciden, vale el texto copiado. Hace falta porque la descripción a veces inventa: en
una pantalla de entrada «leyó» una contraseña donde había un texto de ayuda. Si uno de los dos
falla, alcanza con el otro. Si fallan los dos, el modelo recibe el aviso honesto de que no puede ver
la imagen, igual que antes.

### La tarjeta del error, para las pantallas largas

Con una captura larga que trae un error, arriba del texto va una tarjeta (`error_card.py`, sin
modelo): comando, error, archivo:línea, prueba que falla y resumen. Del texto quedan sólo las
líneas alrededor del error. Reconoce pytest, tracebacks de Python, `tsc`, `cargo`/rustc, `npm ERR!`
y `fatal:` de git. Medido el 12/11 con Gemma E2B y la pregunta «¿qué falló, en qué archivo y en
qué línea?»:

| Captura | Sin tarjeta | Con tarjeta |
|---|---|---|
| Una pantalla de 44 líneas con el error en el medio | 821 tokens, 8,7 s, acierta | **412 tokens, 5,8 s, acierta** |
| Tres errores cortos (pytest, tsc, rust) | 290–389 tokens, acierta igual | 100 tokens más, misma respuesta |

Por eso va sólo con más de 1500 caracteres de texto copiado: lo corto pasa entero. Además, los
mismos bytes se miran una sola vez (las últimas 32 imágenes): reenviar la misma captura pasó de
17 s a 0.

## La charla: Gemma 4 E2B

Mellum programa pero no sirve para charlar: se va al inglés o arma frases rotas, aun con un tope de
pensamiento. Medido el 12/11 con 12 preguntas en el procesador (charla, redacción, razonamiento,
datos y una cuenta):

| | Gemma E2B | Llama 3.2 3B | SmolLM3 3B | Gemma E4B |
|---|---|---|---|---|
| tok/s | **14,5** | 12,2 | 12,5 | 7,2 |
| voseo / tuteo | **12 / 0** | 4 / 10 | 1 / 11 | 10 / 0 |
| datos y razonamiento | 4/5 | 5/5 | 4/5 | 4/5 |
| RAM | 4,4 GB | 3,8 GB | 3,5 GB | 6,7 GB |

Gemma E2B va en el núcleo como `daimon-charla`, con prioridad normal (la voz no espera) y sin
pensamiento en voz alta. Contestó «¡Qué bajón, che! Dale, contame qué te pasó…» en 2,8 s.

## La charla en la placa (22/11/2026)

Con `DAIMON_CHARLA_GPU_LAYERS=99` (en `.daimon-runtime/nucleo.env`) la charla va a la placa y la visión
sigue en el procesador. Entra al lado de Mellum si él deja 28 capas de expertos en RAM
(`DAIMON_N_CPU_MOE=28` en `local-model.codigo.env`): Mellum 1,7 GB + charla 1,56 GB + auxiliar 0,13 GB ≈ 3,4 de 4 GB.
Medido en la máquina de referencia, por la puerta de la app y sin caché a favor:

| | procesador | placa |
|---|---|---|
| charla, primera palabra / respuesta | 1,95 / 4,25 s | 0,11 / 0,58 s |
| módulos, primera palabra / respuesta | 7,62 / 10,9 s | 1,31 / 1,7 s |
| Mellum escribiendo | 30–33 tok/s (n-cpu-moe 21) | 22–24 tok/s (28) |

Con Mellum leyendo 16 mil tokens a la vez, la charla contestó en 6–7 s y nada se cayó. Lo que se pierde es
escritura de Mellum; su lectura (122–125 tok/s) no cambia.

## Por qué en el procesador

Mellum con 32k ocupa 3,4 de los 4 GB de la GTX 1650. Ningún codificador de imagen entra al lado:
GLM-OCR pide 462 MB más su buffer. Probé pasar dos capas de expertos de Mellum al procesador y
GLM igual no entró, mientras Mellum bajaba de 22 a 18 tok/s. Entero en el procesador, el tiempo
lo decide el tamaño de la imagen:

| GLM-OCR | Una captura de 1440×900 |
|---|---|
| sin tope | 40–70 s |
| ≤768 tokens | 22–30 s, mismo acierto |
| **≤512 tokens** | **16–20 s, mismo acierto** (6/6 del error, 9/9 del chat, 5/6 de la entrada) |

LFM2.5-VL-1.6B quedó afuera: no respeta el tope de tokens de la imagen (siempre usa 1.900–2.900)
y fue el que menos acertó.

## Cómo corre

Un solo servicio de Daimon, `nucleo` (`scripts/start-nucleo.sh`, y su par `.ps1`): un llama-server
en modo enrutador con los tres modelos como presets (`.daimon-runtime/nucleo-models.ini`, que se
escribe en cada arranque), en el puerto 8005, todo en el procesador (`device = none`): la charla con
6 hilos y prioridad normal, cada modelo de visión con 3 hilos y prioridad baja. Es opcional: se
prende con `DAIMON_LOCAL_NUCLEO=1` y va justo después del modelo.

Con el núcleo prendido, el lanzador reparte así:

| Quién | Adónde | Cómo |
|---|---|---|
| El `llm` (la placa) | Mellum, siempre cargado | arranca con el perfil de código (`DAIMON_CODE_MODEL_CONFIG`, default `.daimon-runtime/local-model.codigo.env`) |
| El chat, la voz y los bots | `daimon-charla` en :8005 | `DAIMON_LLM_BASE_URL`, `DAIMON_LLM_MODEL`, sin pensamiento y con la ventana de la charla (`DAIMON_CHARLA_CTX`) |
| Las corridas de código | Mellum en :8000 | `DAIMON_CODE_BASE_URL`: el motor de código queda fijo y no cambia de modelo |
| Las imágenes | `daimon-ocr` y `daimon-vista` en :8005 | `DAIMON_VISION_BASE_URL` |

### Mellum y la charla en el mismo procesador

Mellum tiene 21 capas de expertos en el procesador, así que programa y charla se pisan. Medido
el 12/11 con Mellum escribiendo y dos preguntas a Gemma E2B al lado (sola, la charla anda a
12 tok/s y Mellum a 26–28):

| Reparto | Charla | Mellum mientras ella habla |
|---|---|---|
| Misma prioridad, `poll` 50 (lo de siempre) | 2–4 tok/s (de 17 a 30 s por respuesta) | 2–4 tok/s |
| Charla con prioridad baja | 0,8 tok/s (87 s) | 13 tok/s |
| Mellum en nice 10, `poll` 50 | 6–10 tok/s | casi parado |
| **Mellum en nice 10 y todos con `poll 0`** | **12 tok/s, como sola** | **casi parado; vuelve a 27 apenas ella termina** |

El problema eran los hilos que esperan girando (`--poll`, 50 en llama.cpp) y le roban el
procesador al otro. Por eso, con el núcleo prendido, el lanzador arranca a Mellum con
`DAIMON_LLM_NICE=10` y `DAIMON_LLM_POLL=0` (se pueden pisar en el `.env`) y el núcleo lleva
`poll = 0`. Mellum solo no pierde nada con `poll 0` (27–28 tok/s). Queda el orden charla, visión
(`prio = -1` de llama.cpp, que es nice 5), Mellum (nice 10): lo que alguien está esperando va primero, y lo de fondo, después.

Sin el núcleo, todo sigue como antes: Gemma E4B en la placa y Mellum sólo mientras alguien
programa ([el motor de código](./motor-mellum-codigo.md)). Con el núcleo prendido, el selector no deja
elegir un modelo de Ollama: apagaría el `llm`, que ahí es Mellum. Y el modo fijo sólo se arma con
`DAIMON_LOCAL_NUCLEO=1` y una `DAIMON_CODE_BASE_URL` de esta máquina; si no, se avisa en el log y
el modelo de código se cambia como siempre. Lo mismo con `DAIMON_VISION_BASE_URL`: si no es de esta
máquina, la visión local queda apagada (la captura es la pantalla de la persona y no sale por una
línea olvidada en el `.env`).

`--host` va primero a propósito: el patrón del servicio `llm` es `llama-server --model`, y un
`llama-server --models-preset` lo cumpliría. Así, apagar el modelo apagaría también la visión.
Al apagar el enrutador, los dos modelos se apagan con él (comprobado: no queda ningún proceso).

## Cómo instalarlo

1. **Los pesos** (unos 2,9 GB): `ggml-org/GLM-OCR-GGUF` (`GLM-OCR-Q8_0.gguf` y
   `mmproj-GLM-OCR-Q8_0.gguf`) y `Qwen/Qwen3-VL-2B-Instruct-GGUF`
   (`Qwen3VL-2B-Instruct-Q4_K_M.gguf` y `mmproj-Qwen3VL-2B-Instruct-Q8_0.gguf`), en
   `~/models/daimon/nucleo/`, o donde digan las variables de `.daimon-runtime/nucleo.env`
   (`DAIMON_OCR_GGUF`, `DAIMON_OCR_MMPROJ`, `DAIMON_VISTA_GGUF`, `DAIMON_VISTA_MMPROJ`).
2. **Un llama-server con modo enrutador** (`--models-preset`): el mismo llama.cpp nuevo del motor
   de código, o el que diga `DAIMON_NUCLEO_BIN`.
3. **`DAIMON_LOCAL_NUCLEO=1`** en `services/host/.env`, y `scripts/daimon up`.

## Lo que falta medir

- **Los dos modelos a la vez con el procesador tranquilo.** El 12/11 sólo se pudo medir con la
  sesión de trabajo cargando la máquina (carga 25–30): 54–66 s por imagen. Por separado, y
  con la máquina tranquila, son 16–20 s y 12–13 s.
- **Cómo le va a Mellum programando a partir de una captura**, contra la nube que ve de verdad.
- **Una pantalla más larga que lo que copia el OCR.** El OCR corta a los 700 tokens (unos 2500
  caracteres): si el error está abajo de una pantalla muy llena, puede quedar afuera.
- **El orden de prioridades en Windows**: `DAIMON_LLM_NICE` baja la clase de prioridad del proceso
  (`BelowNormal`), sin medir. Allá no hay núcleo probado.
