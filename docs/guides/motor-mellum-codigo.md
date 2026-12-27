# Motor de código: Mellum 2.1 para programar, Gemma para todo lo demás

Decidido por Lucas el 12/11/2026, con las mediciones del banco de su historia (11/11/2026,
«camino-al-80-local» en la rama del banco).

## Por qué dos modelos

| | Gemma 4 E4B | Mellum 2.1 Thinking |
|---|---|---|
| Arreglos de la historia resueltos (60 tareas) | 8 % | **22 %** (con 32k de ventana) |
| Contra DeepSeek Flash (63 %) | 11 % de la frontera | 35 % de la frontera |
| Ve imágenes | sí | no |
| Charla en castellano | bien | floja, y piensa 7 a 17 s antes de cada respuesta |
| Escritura en la GTX 1650 | 38 tok/s | 26–28 tok/s |
| llama.cpp | el de producción, con los parches propios | uno nuevo (≥ b11747) |

Mellum programa mucho mejor, pero no ve y charla peor. Si se le apaga el pensamiento, se rompe:
repite la consigna y se va al inglés. Por eso programa Mellum y Gemma sigue con el chat, la voz y las fotos.

> **Con el núcleo local** (`DAIMON_LOCAL_NUCLEO=1`) lo de abajo cambia: Mellum queda fijo en la
> placa, la charla y la voz las da Gemma E2B en el procesador y las fotos, GLM-OCR y Qwen3-VL. Nada
> va y vuelve. Ver [el núcleo local](./vision-chica.md).

## Cómo funciona

En la placa entra un modelo a la vez. `backends/code_engine.py` carga Mellum cuando empieza una
corrida nativa con el modelo local: Código, el Peón del Equipo, el investigador y el planificador.
Cuando nadie programó durante 3 minutos (`DAIMON_CODE_MODEL_GRACE_S`), vuelve a Gemma. Las
micro-tareas seguidas del Equipo no lo hacen ir y volver.

- **El cambio:** para el `llm` con `scripts/daimon` y lo levanta con
  `DAIMON_LOCAL_MODEL_CONFIG` apuntando al perfil de código. Tarda unos 15 s con el GGUF en la
  caché del sistema. Mientras cambia, el chat contesta «cambiando de modelo local».
- **Mientras programa Mellum:** el chat también le habla a él, porque es el único modelo en
  memoria. El selector lo muestra como `mellum2.1`, sin visión.
- **Si Mellum no carga:** vuelve Gemma y la corrida falla diciendo por qué. Nunca queda la placa vacía.
- **Con un modelo de Ollama elegido:** no se cambia nada.
- **Sin perfil de código:** Gemma hace todo, como antes.

## El perfil

`.daimon-runtime/local-model.codigo.env`, o el que diga `DAIMON_CODE_MODEL_CONFIG`. Lo que se usa
en la máquina de referencia (GTX 1650 de 4 GB, 30 GB de RAM):

```bash
# Mellum 2.1 Thinking para programar (12/11/2026, docs/guides/motor-mellum-codigo.md).
DAIMON_LLAMA_BIN=/home/ana/.local/src/llama.cpp-mellum/build-cuda/bin/llama-server
DAIMON_LLM_GGUF=/home/ana/models/daimon/candidatos/mellum2.1/Mellum2.1-12B-A2.5B-Thinking-MTP-Q4_K_M.gguf
DAIMON_LLM_ALIAS=mellum2.1
DAIMON_LLM_MMPROJ=none
DAIMON_SLOT_PATH=/home/ana/models/daimon/slots_mellum2.1
DAIMON_CTX=32768
DAIMON_THREADS=8
DAIMON_GPU_LAYERS=99
DAIMON_N_CPU_MOE=21
DAIMON_UBATCH=512
DAIMON_DRAFT_TYPE=draft-mtp,ngram-mod
DAIMON_DRAFT_TOKENS=1
DAIMON_CHECKPOINT_MIN_STEP=256
DAIMON_LLM_THINKING=1
# Cómo le habla el agente, igual que en el banco.
DAIMON_AGENT_SAMPLING='{"temperature": 0.6, "top_p": 0.95, "top_k": 20}'
DAIMON_AGENT_TURN_TOKENS=8192
DAIMON_AGENT_MIN_STEPS=60
DAIMON_AGENT_MIN_SECONDS=1800
DAIMON_CLOSE_TESTS=1
```

- **`DAIMON_LLM_MMPROJ=none`:** sin esto, el lanzador le carga el proyector de Gemma y llama-server se cae.
- **`DAIMON_DRAFT_TYPE` sin `DAIMON_DRAFT_GGUF`:** la MTP viene dentro del mismo GGUF.
- **`ngram-mod` sumado a la MTP:** propone tokens copiando del contexto sin otro modelo, y llama.cpp
  acepta la lista separada por comas. Medido el 12/11: al reescribir un archivo con un cambio chico
  pasa de 25 a 34–44 tok/s, y en código nuevo queda igual (22–24). `ngram-map-k4v` empeora el
  código nuevo (13 tok/s) y la caché de expertos en la placa (`--moe-cache-mib`) también: obliga a
  sacar expertos de la placa y la escritura cae de 22 a 9–10 tok/s.
- **`DAIMON_CHECKPOINT_MIN_STEP=256`:** sin esto, cada paso del agente vuelve a leer la
  conversación entera. Medido el 12/11: con 20.000 tokens, el segundo turno lee 75 tokens nuevos
  en 1,6 s en vez de 176 s.
- **Las comillas simples en `DAIMON_AGENT_SAMPLING`:** hacen falta porque `start-llm.sh` lee el
  perfil con `source`, y sin ellas bash corta el JSON.
- **Los `DAIMON_AGENT_*`:** son pisos. Una corrida que ya pide más se queda con lo suyo. El
  muestreo es el de la ficha del modelo.
- **`DAIMON_CLOSE_TESTS=1`:** prende el freno al cerrar, pero sólo para las corridas con Mellum,
  como en el banco.

## Medido en la GTX 1650 (12/11/2026)

Con este perfil (32k, dos slots con KV unificado y q8_0, 21 capas de expertos en el procesador):

- **VRAM:** 3,4 GB.
- **Escritura:** 25–27 tok/s.
- **Lectura:** ~127 tok/s. Con tanda de 1024 da 132 y con 2048 da 145 (con 23 capas en el
  procesador; con 21 no entra), así que queda en 512.

La lectura es lo lento. El primer turno de una corrida, con el sistema, el mapa del repo y la
tarea, tarda de 30 a 60 s. Los siguientes leen sólo lo nuevo.

## Lo que no es igual al banco

- **Pasos:** el banco dejó 120 por corrida y el producto topa en 60 (`DAIMON_AGENT_MAX_STEPS_CAP`).
- **Tiempo:** el producto topa en 1800 s por corrida, igual que el banco, porque `_cli_timeout`
  pone el mismo techo.
- **Lectura:** el banco corrió en una RTX 4090 que lee decenas de veces más rápido. En la PC, una
  corrida con muchos archivos leídos tarda bastante más, y puede chocar con los 1800 s antes que
  en el banco.
- **Caché:** en el pod era f16 y acá es q8_0, para que entren los dos slots.

## Cómo instalarlo

1. **llama.cpp ≥ b11747, en una carpeta aparte.** El de producción
   (`~/.local/src/llama.cpp`) sigue para Gemma, con sus parches. En la de referencia está en
   `~/.local/src/llama.cpp-mellum` (af6b524). El gcc del sistema es muy nuevo para nvcc 12.9, así que se compila con:
   ```bash
   cmake -B build-cuda -DGGML_CUDA=ON \
     -DCMAKE_CUDA_COMPILER=$HOME/.local/cuda/bin/nvcc \
     -DCMAKE_CUDA_HOST_COMPILER=$HOME/.local/cuda/hostcc/bindir/g++ \
     -DCMAKE_EXE_LINKER_FLAGS="-Wl,-rpath-link,$HOME/.local/cuda/targets/x86_64-linux/lib"
   cmake --build build-cuda -j 8 --target llama-server
   ```
2. **El GGUF con MTP:** `JetBrains/Mellum2.1-12B-A2.5B-Thinking-GGUF`, archivo
   `mtp/Mellum2.1-12B-A2.5B-Thinking-MTP-Q4_K_M.gguf` (8,3 GB).
3. **El perfil de arriba** en `.daimon-runtime/local-model.codigo.env`, y reiniciar el host.
   El log dice `modelo de código: mellum2.1`.

**Para volver a que Gemma haga todo:** borrar o renombrar el perfil y reiniciar el host.
