// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import main from '../main.tsx?raw';
import { HOST_START_LIMIT_MS, holdRequestsWhileHostStarts } from './hostStart';

const HOST = 'http://127.0.0.1:18180';

/** Un host que recién atiende a los `ms`; antes, la puerta contesta que atrás no hay nadie. */
function hostUpAt(ms: number) {
  const start = Date.now();
  const sent: string[] = [];
  const direct = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    if (init?.signal?.aborted) throw init.signal.reason;
    const url = String(input);
    const up = Date.now() - start >= ms;
    sent.push(`${up ? 'atiende' : 'apagado'} ${init?.method ?? 'GET'} ${url}`);
    return new Response('{}', { status: url.startsWith(HOST) && !up ? 502 : 200 });
  });
  vi.stubGlobal('fetch', direct);
  return sent;
}

/** Lo que salió para una dirección, sin contar los intentos de ver si el host ya está. */
const requestsTo = (sent: string[], path: string) => sent.filter((line) => line.endsWith(path));

// 28/12/2026: en la app instalada la ventana abre a la vez que el motor. Casi todo se pide una sola
// vez al abrir: 13 consultas fallaban en cada arranque y no volvían (ajustes, modelos, conexiones).
describe('la ventana abre antes que el motor', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal('__TAURI_INTERNALS__', {});
    localStorage.clear();
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('lo que se le pide mientras arranca espera y sale una sola vez, cuando ya atiende', async () => {
    const sent = hostUpAt(4_000);
    holdRequestsWhileHostStarts(HOST);
    const models = fetch(`${HOST}/v1/bots/models`);
    const saved = fetch(`${HOST}/v1/bots/settings`, { method: 'PATCH', body: '{}' });
    await vi.advanceTimersByTimeAsync(5_000);
    expect((await models).status).toBe(200);
    expect((await saved).status).toBe(200);
    expect(requestsTo(sent, '/v1/bots/models')).toEqual([`atiende GET ${HOST}/v1/bots/models`]);
    expect(requestsTo(sent, '/v1/bots/settings')).toEqual([`atiende PATCH ${HOST}/v1/bots/settings`]);
  });

  it('un puerto cerrado también es un motor que todavía no está', async () => {
    let refused = 3;
    vi.stubGlobal('fetch', vi.fn(async () => {
      if (refused-- > 0) throw new TypeError('Load failed');
      return new Response('{}');
    }));
    holdRequestsWhileHostStarts(HOST);
    const answer = fetch(`${HOST}/v1/cloud`);
    await vi.advanceTimersByTimeAsync(3_000);
    expect((await answer).status).toBe(200);
  });

  it('con el motor ya prendido no se espera nada', async () => {
    const sent = hostUpAt(0);
    holdRequestsWhileHostStarts(HOST);
    const answer = fetch(`${HOST}/v1/cloud`);
    await vi.advanceTimersByTimeAsync(0);
    expect((await answer).status).toBe(200);
    expect(requestsTo(sent, '/v1/cloud')).toHaveLength(1);
  });

  it('lo que no es para el motor sale enseguida', async () => {
    const sent = hostUpAt(60_000);
    holdRequestsWhileHostStarts(HOST);
    await fetch('http://127.0.0.1:17869/v1/health');
    await fetch('http://127.0.0.1:181800/otro');
    expect(requestsTo(sent, '/v1/health')).toHaveLength(1);
    expect(requestsTo(sent, '/otro')).toHaveLength(1);
  });

  it('una consulta que se cancela mientras espera se corta ahí y no se manda', async () => {
    const sent = hostUpAt(5_000);
    holdRequestsWhileHostStarts(HOST);
    const controller = new AbortController();
    const answer = fetch(`${HOST}/v1/projects`, { signal: controller.signal }).catch((cause: Error) => cause.name);
    await vi.advanceTimersByTimeAsync(1_000);
    controller.abort();
    await vi.advanceTimersByTimeAsync(0);
    await expect(answer).resolves.toBe('AbortError');
    await vi.advanceTimersByTimeAsync(10_000);
    expect(requestsTo(sent, '/v1/projects')).toEqual([]);
  });

  it('si el motor no arranca nunca, a su hora la falla se dice como siempre', async () => {
    hostUpAt(Number.POSITIVE_INFINITY);
    holdRequestsWhileHostStarts(HOST);
    let status = 0;
    void fetch(`${HOST}/v1/cloud`).then((answer) => (status = answer.status));
    await vi.advanceTimersByTimeAsync(HOST_START_LIMIT_MS - 1_000);
    expect(status).toBe(0);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(status).toBe(502);
  });

  // Con la PC cargada cada respuesta tarda segundos: eso no es un motor apagado.
  it('un motor lento no se toma por apagado: lo que se le pide sale igual', async () => {
    const asked: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      asked.push(String(input));
      await new Promise((resolve) => setTimeout(resolve, 8_000));
      return new Response('{}');
    }));
    holdRequestsWhileHostStarts(HOST);
    let status = 0;
    void fetch(`${HOST}/v1/cloud`).then((answer) => (status = answer.status));
    await vi.advanceTimersByTimeAsync(2_000);
    expect(requestsTo(asked, '/v1/cloud')).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(8_000);
    expect(status).toBe(200);
  });

  it('la ventana lo pone antes de dibujar: lo primero que se monta ya pide cosas', () => {
    const hold = main.indexOf('\nholdRequestsWhileHostStarts();');
    expect(hold).toBeGreaterThan(-1);
    expect(hold).toBeLessThan(main.indexOf('.finally(renderApp)'));
  });

  it('en el navegador, o hablando con otra PC, no se toca nada', () => {
    hostUpAt(0);
    const original = window.fetch;
    localStorage.setItem('daimon_backend_host', JSON.stringify('http://mi-pc.ts.net'));
    holdRequestsWhileHostStarts(HOST);
    expect(window.fetch).toBe(original);
    localStorage.clear();
    vi.stubGlobal('__TAURI_INTERNALS__', undefined);
    holdRequestsWhileHostStarts(HOST);
    expect(window.fetch).toBe(original);
  });
});
