/**
 * Las corridas de computadora del host (`routes/computer_runs.py`): lo que la pantallita le
 * pide arreglar en la pantalla (fases 4–5 del acompañante). Los eventos se leen con fetch y un
 * lector, no con `EventSource`, para que la clave del host viaje en el encabezado.
 */
import type { CompanionActLevel } from './companion';
import { fetchJson, jsonHostHeaders } from './http';
import { daimonKeyHeaders } from './remote';
import { LOCAL_HOST_BASE_URL } from '../voice/endpoints';

export interface ComputerRunEvent {
  /** `cloud`: la imagen de la pantalla va a un modelo de nube; la pantallita lo avisa siempre. */
  kind: 'plan' | 'step' | 'confirm' | 'done' | 'error' | 'cloud';
  text: string;
  /** Con `cloud`: el modelo que la ve. */
  model?: string;
}

const BASE = `${LOCAL_HOST_BASE_URL}/v1/computer/runs`;

export async function startComputerRun(request: {
  goal: string;
  level: CompanionActLevel;
  pointer?: [number, number];
}): Promise<string> {
  const body = await fetchJson<{ run_id: string }>(BASE, {
    method: 'POST',
    headers: jsonHostHeaders(),
    body: JSON.stringify(request),
    fallbackError: 'No pude empezar a hacerlo.',
  });
  return body.run_id;
}

export async function subscribeComputerRun(
  runId: string,
  onEvent: (event: ComputerRunEvent) => void,
  signal: AbortSignal,
): Promise<void> {
  const res = await fetch(`${BASE}/${runId}/events`, { headers: { ...daimonKeyHeaders() }, signal });
  if (!res.ok || !res.body) throw new Error(`No pude seguir lo que estoy haciendo (HTTP ${res.status}).`);
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffered = '';
  let ended = false;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffered += decoder.decode(value, { stream: true });
    const lines = buffered.split('\n');
    buffered = lines.pop() ?? '';
    for (const line of lines) {
      if (!line.startsWith('data: ')) continue;
      try {
        const event = JSON.parse(line.slice(6)) as ComputerRunEvent;
        if (event.kind === 'done' || event.kind === 'error') ended = true;
        onEvent(event);
      } catch {
        // Un evento roto no corta la corrida: el siguiente llega igual.
      }
    }
  }
  if (buffered.startsWith('data: ')) {
    // La última línea sin salto final también cuenta.
    try {
      const event = JSON.parse(buffered.slice(6)) as ComputerRunEvent;
      if (event.kind === 'done' || event.kind === 'error') ended = true;
      onEvent(event);
    } catch {
      // Cortada a la mitad: no es un evento.
    }
  }
  // Sin «listo» ni error el canal se cortó (el host se reinició): la pantallita no queda andando para siempre.
  if (!ended) throw new Error('Se cortó el canal con el host antes de que terminara.');
}

export async function confirmComputerRun(runId: string, ok: boolean): Promise<void> {
  await fetchJson(`${BASE}/${runId}/confirm`, { method: 'POST', headers: jsonHostHeaders(), body: JSON.stringify({ ok }) });
}

export async function stopComputerRun(runId: string): Promise<void> {
  await fetchJson(`${BASE}/${runId}/stop`, { method: 'POST', headers: jsonHostHeaders() });
}
