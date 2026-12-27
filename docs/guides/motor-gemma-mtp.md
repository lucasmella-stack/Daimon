# Motor local: Gemma 4 E4B con MTP, sin estados KV

Medido la noche del 4→5/11/2026 en una GTX 1650 de 4 GB.

## Qué cambia contra hoy

| | Hoy | Propuesto |
|---|---|---|
| Estados KV de los módulos | sí (`--swa-full`, 1,3 GB) | no: el módulo va como texto |
| MTP de Gemma | no (no entra con `--swa-full`) | sí: n-max 5, corte 0,6 |
| Puntos de la ventana deslizante | cada 8192 tokens | cada 256 (el prefijo se reusa sin `--swa-full`) |
| Tanda (`--ubatch-size`) | 256 | **512** |
| Techo por imagen | 256 | 256 (la mitad de la tanda) |
| VRAM en uso | 3664 MiB | 3554 MiB |
| `--threads-draft` | siempre (2 por defecto) | sólo con `DAIMON_DRAFT_THREADS`: la MTP no lleva hilos propios |

## Medido

Con los mismos aciertos: kernel 47/48, dichas de otra forma 23/24, ruteo local 14/16 y nube 16/16.
- **Escritura:** mediana de 26,0 a 38,6 tok/s.
- **22 turnos:** de 160,5 a 120,0 s.
- **La misma pregunta dos veces:** la segunda lee 1 token, igual que hoy.
- **Fotos:** hoy **cualquier foto que no sea cuadrada tira llama-server** (640x360 y 360x640,
  GGML_ASSERT); con tanda 512 entran las 8 proporciones probadas, hasta 1920x1080 y 1080x1920.
- **Lectura larga:** 6922 tokens en 58 s, sin quedarse sin memoria. Con tanda 512 y
  `--swa-full` el motor ni arranca.

**La contra.** Sin `--swa-full`, un slot no aprovecha lo que leyó el otro. Si dos charlas
arrancan en frío a la vez, cada una lee el kernel entero (~3350 tokens): 58,6 s contra 33,3 s.
Con la caché ya cargada tardan lo mismo que hoy (33,0 s). Al cambiar de tema se releen 250 a
600 tokens más, que la MTP compensa.

## Cómo se pasa producción

**Aplicado el 5/11/2026** en la máquina de referencia, con copia de los tres archivos antes del cambio.
Comprobado arriba: llama-server corre sin `--swa-full`, con tanda 512, la MTP y
`--checkpoint-min-step 256`, y contestó fotos de 640x360, 360x640 y 1920x1080 sin caerse.
Desde esa fecha `scripts/start-llm.sh` también arranca así sin perfil (salvo la MTP, que se
baja aparte) y apaga solo el razonamiento en voz alta.

La configuración del motor vive fuera del repo. Son tres archivos:

1. `~/models/daimon/llama-server-gemma4.sh`: sacar `--swa-full` y el `--ubatch-size 256` fijo,
   así manda `DAIMON_UBATCH`.
2. `.daimon-runtime/local-model.gemma4-e4b.env`: agregar

   ```bash
   DAIMON_UBATCH=512
   DAIMON_IMAGE_MIN_TOKENS=256
   DAIMON_IMAGE_MAX_TOKENS=256
   DAIMON_DRAFT_GGUF=/home/ana/models/daimon/candidatos/mtp-gemma-4-E4B-it-Q4_0.gguf
   DAIMON_DRAFT_TYPE=draft-mtp
   DAIMON_DRAFT_TOKENS=5
   DAIMON_DRAFT_P_MIN=0.6
   DAIMON_CHECKPOINT_MIN_STEP=256
   ```

3. `~/models/daimon/env_native.gemma4-e4b.sh`: sacar `DAIMON_NATIVE_STATES_DIR` (con las PRs de
   esta serie el host ya no la usa).

Después: `scripts/daimon restart`. Los `.bin` de `~/models/daimon/slots_gemma4-e4b` (1,3 GB) se
pueden borrar.

**Volver atrás:** deshacer los tres cambios y reiniciar.
