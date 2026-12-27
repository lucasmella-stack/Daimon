/** Pure PCM helpers shared by the local voice playback path. Side-effect free. */

/**
 * Estado de un remuestreo que atraviesa varios chunks.
 *
 * `pos` es la posición de lectura del próximo sample de salida, expresada en
 * coordenadas del chunk que viene (arranca negativa: el tramo entre el último
 * sample del chunk anterior y el primero del nuevo). `last` es ese sample
 * anterior. Guardar los dos es lo que hace que la junta entre chunks sea
 * exacta en vez de aproximada.
 */
export interface ResampleState {
  pos: number;
  last: number;
}

export function createResampleState(): ResampleState {
  return { pos: 0, last: 0 };
}

/**
 * Remuestrea PCM continuo por chunks, con interpolación lineal y fase
 * compartida entre llamadas.
 *
 * Por qué existe: el TTS local entrega 24 kHz, pero el AudioContext puede
 * correr a 48 kHz si el sistema no respeta el `sampleRate` pedido (WebKitGTK).
 * Cuando eso pasa, dejar que cada `AudioBuffer` se remuestree solo hace que
 * cada chunk redondee su duración por separado: aparecen microcortes en CADA
 * junta — decenas por frase. Remuestreando acá, con la fase viva entre
 * chunks, la señal queda continua sample a sample.
 *
 * `step` = tasa de origen / tasa de destino. Con `step === 1` (el caso feliz,
 * cuando el contexto sí acepta 24 kHz) devuelve la entrada tal cual: costo
 * cero.
 */
export function resampleContinuous(
  input: Float32Array,
  state: ResampleState,
  step: number,
): Float32Array<ArrayBuffer> {
  if (input.length === 0) return new Float32Array(0);
  if (step === 1 && state.pos === 0) {
    state.last = input[input.length - 1] ?? state.last;
    return input as Float32Array<ArrayBuffer>;
  }

  const out = new Float32Array(Math.ceil((input.length - state.pos) / step) + 1);
  let count = 0;
  let pos = state.pos;

  // Se emite mientras exista el vecino derecho para interpolar; el último
  // sample del chunk queda pendiente y entra como `last` en la próxima vuelta.
  while (pos < input.length - 1) {
    const index = Math.floor(pos);
    const frac = pos - index;
    const left = index < 0 ? state.last : (input[index] as number);
    const right = input[index + 1] as number;
    out[count] = left + (right - left) * frac;
    count += 1;
    pos += step;
  }

  state.last = input[input.length - 1] as number;
  state.pos = pos - input.length;
  return out.slice(0, count);
}

/** Concatenate raw PCM s16le chunks into a single Blob (for the IndexedDB cache). */
export function mergeChunksToBlob(chunks: Uint8Array[]): Blob {
  const total = chunks.reduce((sum, chunk) => sum + chunk.byteLength, 0);
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new Blob([merged]);
}

/** Decode little-endian PCM int16 bytes into normalized Float32 samples [-1, 1). */
export function pcm16ToFloat32(bytes: Uint8Array, byteLength: number): Float32Array<ArrayBuffer> {
  const sampleCount = byteLength >>> 1;
  const out = new Float32Array(sampleCount);
  const view = new DataView(bytes.buffer, bytes.byteOffset, byteLength);
  for (let i = 0; i < sampleCount; i += 1) {
    out[i] = view.getInt16(i * 2, true) / 32768;
  }
  return out;
}
