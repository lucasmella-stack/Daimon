# Instalar Daimon-O suelto

Daimon-O es el modelo local de Daimon. No es un archivo: son cuatro modelos abiertos que trabajan
juntos. `scripts/daimon-o` lo arma en una máquina sin instalar Daimon entero y lo deja detrás de
**una sola puerta** compatible con OpenAI, `http://127.0.0.1:8010`, con **un solo modelo**,
`daimon-o`, que elige solo quién contesta. Abierta en el navegador, esa dirección es un chat.

| Lo que llega | Quién contesta | Qué es | Licencia |
|---|---|---|---|
| Una charla | `daimon-charla` | Gemma 4 E2B (Google) | Apache-2.0 |
| Un pedido de código, o código o un error pegados | `mellum2.1` | Mellum 2.1 (JetBrains) | Apache-2.0 |
| Una imagen | `daimon-ocr` y `daimon-vista`, a la vez | GLM-OCR (Z.ai) copia el texto y Qwen3-VL 2B (Qwen) la describe; con eso contesta uno de los dos de arriba | MIT y Apache-2.0 |

La elección es una regla fija sobre el último mensaje, no otro modelo (`daimon_o_puerta.py`): código
o un error pegados, un nombre de archivo, un lenguaje o una herramienta, un comando de consola o un
pedido como «escribí una función» van al de código; lo demás, a la charla. Después de una respuesta
con código, la pregunta que sigue queda con el de código. De una imagen sólo cuenta lo que muestra
(código o un error), no las palabras sueltas de su descripción. Si el motor de código está apagado u
ocupado, contesta la charla.

Los dos motores siguen estando para quien quiera pedirle a uno en particular: el núcleo en `:8005`
(`daimon-charla`, `daimon-ocr`, `daimon-vista`) y el de código en `:8000` (`mellum2.1`). La puerta
también acepta esos cuatro nombres y los pasa sin elegir.

Los pesos se bajan del repo de cada autor en Hugging Face, fijados a un commit, y sólo se aceptan si
tamaño y sha256 coinciden con los del catálogo (`services/host/daimon_host/model_catalog.py`). El
repo de Daimon no redistribuye ninguno: lo propio es el armado.

## Qué hace falta

- Linux x86_64 con placa NVIDIA de 4 GB o más y el controlador 570 o más nuevo. Sin placa también
  se instala, sólo con el procesador y más lento: ver [Sin placa NVIDIA](#sin-placa-nvidia).
- 16 GB de RAM como mínimo, con unos 10 libres; con 32 va cómodo (los cuatro modelos cargados juntos llegan a 22) y unos 17 GB de disco (14,6 de modelos, el resto el motor y margen).
- `python3` 3.11 o más nuevo, `curl` y `tar`. El instalador usa sólo la biblioteca estándar de Python.

## Uso

```bash
git clone https://github.com/lucasmella-stack/Daimon daimon && cd daimon
bash scripts/daimon-o instalar   # evalúa el equipo, baja lo que falte, instala el motor, configura
bash scripts/daimon-o arrancar   # levanta los dos motores y la puerta, y espera a que respondan
bash scripts/daimon-o estado
bash scripts/daimon-o parar
```

Va con `bash` adelante y **sin `sudo`**: una copia bajada de Hugging Face puede llegar sin el permiso
de ejecución, y con `sudo` los modelos quedarían en la carpeta de root. El script se niega a correr
con `sudo` y dice con qué comando seguir.

`instalar` se puede repetir: lo ya bajado no se baja de nuevo (una descarga cortada sigue desde donde
quedó; un archivo que ya está en otra carpeta de modelos se reconoce por su huella y no se baja),
el motor ya instalado se deja, y los archivos de variables que existan no se pisan.

`arrancar` se puede repetir: lo que ya estaba prendido lo dice y lo deja. Si en un puerto ya responde
un motor que no arrancó este script (el Daimon completo, por ejemplo), lo usa y `parar` no lo apaga.
Si el puerto lo ocupa otro programa, frena antes de prender nada y dice con qué variable elegir otro
(`DAIMON_O_PORT`, `DAIMON_NUCLEO_PORT`, `DAIMON_LLM_PORT`).

Con todo arriba, cualquier cliente de OpenAI sirve:

```bash
curl http://127.0.0.1:8010/v1/chat/completions -H 'Content-Type: application/json' \
  -d '{"model":"daimon-o","messages":[{"role":"user","content":"Hola"}]}'
```

La puerta sólo escucha en la propia máquina (`127.0.0.1`) y usa sólo la biblioteca estándar de Python.

## Sin placa NVIDIA

`instalar` mira el equipo antes de bajar nada. Si no encuentra una placa NVIDIA, o la que hay tiene
menos de 4 GB, lo dice y pregunta en la terminal si lo instala **sólo con el procesador** (Enter es
sí). Con un controlador viejo también lo ofrece, pero Enter es no: conviene actualizarlo y usar la
placa. Corrido desde otro programa no hay a quién preguntarle: no baja nada y dice cómo pedirlo.

```bash
bash scripts/daimon-o instalar --sin-placa   # lo mismo, sin preguntar
```

Son los mismos cuatro modelos y la misma puerta. Cambia que baja el llama.cpp de procesador (23 MB
en vez de 1,1 GB, también comparado con su huella), que nada va a la placa y que los hilos salen de
los núcleos físicos del equipo: la charla y el de código usan todos (hasta 16) y cada modelo de
visión la mitad (hasta 8). Pide los mismos 16 GB de RAM.

Los archivos de variables que ya existan no se pisan: si quedaron los de una instalación con placa,
`instalar --sin-placa` avisa cuáles borrar.

## Qué deja en la máquina

- Los pesos en `~/models/daimon/catalogo/daimon-o/` (`DAIMON_MODELS_ROOT` lo cambia).
- El motor (llama.cpp ya compilado para CUDA 12.8, de sus releases oficiales, con las bibliotecas de
  CUDA al lado; 1,1 GB) en `~/models/daimon/motor/`. Si esa versión no trae el motor de placa,
  `instalar` lo dice y falla en vez de dejar el de procesador. Mellum pide llama.cpp
  b11747 o más nuevo; se instala `b12721` (`DAIMON_O_LLAMA_TAG` lo cambia).
- `nucleo.env` y `local-model.codigo.env` en `.daimon-runtime/`: los mismos archivos que leen
  `scripts/start-nucleo.sh` y `scripts/start-llm.sh`. Por eso, después de `instalar`, el Daimon
  completo (`DAIMON_LOCAL_NUCLEO=1 scripts/daimon up`) usa lo bajado sin tocar nada más.

Si en la misma máquina corre el Daimon completo, `scripts/daimon` sólo reconoce como suyos los motores
de SUS puertos (8000 y 8005): un Daimon-O suelto levantado en otros (`DAIMON_LLM_PORT`,
`DAIMON_NUCLEO_PORT`) no lo apaga `daimon down`. En los mismos puertos son el mismo servicio.

Los números de esos archivos (28 capas de expertos de Mellum en la memoria, la charla en la placa)
son los medidos en una GTX 1650 de 4 GB con 12 hilos. En una placa más grande conviene bajar
`DAIMON_N_CPU_MOE`; no está medido en otra.

## Qué se probó y qué no

Probado el 25/11/2026 en la máquina de referencia, en una carpeta aislada: `instalar` reconoció los
pesos, bajó llama.cpp `b12721` para CUDA 12.8 con sus bibliotecas y escribió la configuración;
`arrancar` levantó los dos motores en la GTX 1650 (3,2 GB de VRAM), la charla contestó a 68 tok/s y
Mellum a 26–30 tok/s con su cabeza MTP, y `parar` los apagó.

La puerta única se probó el 7/12/2026 contra un núcleo real con sus tres modelos y un motor de código
de mentira: el chat del navegador muestra un solo modelo, la charla, el código, la pregunta que sigue
y las imágenes van adonde corresponde. **No probado: la puerta con Mellum de verdad en la placa.**

Los paquetes del motor de la versión por defecto (`b12721`, CUDA) también se comparan con su huella
antes de instalar; con otra versión u otra variante el instalador avisa que no tiene huella guardada.

Sin placa se probó el 7/12/2026 en un servidor alquilado sin placa (16 procesadores virtuales de un
AMD EPYC 9654, 64 GB, Ubuntu 24.04 limpio): `instalar` avisó que no había placa, preguntó, y con Enter
bajó los 14,6 GB y el llama.cpp de procesador, comparó las huellas y escribió la configuración;
`arrancar` levantó los dos motores y la puerta, y por la puerta contestaron la charla (50 tok/s), el
de código (13 tok/s en una respuesta cortada a 400 palabras-pieza y 42 en una completa de 1.154,
con su cabeza MTP) y una captura con un error, que leyó bien (23 s en total); `parar` apagó todo.
Los cuatro modelos cargados ocuparon 22 GB de memoria. **No probado: un equipo con 16 GB justos, ni
un procesador de escritorio** — esas velocidades son de ese servidor, no de una PC. Dentro de un
contenedor el instalador cuenta sólo los procesadores que le dieron, pero la RAM que informa es la
del equipo entero.

No probado: otra placa que la GTX 1650, Windows y macOS.
