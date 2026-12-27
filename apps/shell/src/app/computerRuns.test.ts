import { afterEach, describe, expect, it, vi } from 'vitest';

import { confirmComputerRun, startComputerRun, stopComputerRun, subscribeComputerRun } from './computerRuns';

const fetchMock = vi.fn();
vi.stubGlobal('fetch', fetchMock);
afterEach(() => fetchMock.mockReset());

function sse(lines: string[]): Response {
  const body = new ReadableStream({
    start(controller) {
      for (const line of lines) controller.enqueue(new TextEncoder().encode(line));
      controller.close();
    },
  });
  return new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } });
}

describe('corridas de computadora en el host', () => {
  it('arranca con lo pedido, el nivel y el punto señalado', async () => {
    fetchMock.mockResolvedValue(new Response(JSON.stringify({ run_id: 'comp_1' }), { status: 201 }));

    const id = await startComputerRun({ goal: 'cerrá esta pestaña', level: 'plan_then_act', pointer: [2020, 100] });

    expect(id).toBe('comp_1');
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(String(url)).toMatch(/\/v1\/computer\/runs$/);
    expect(JSON.parse(String(init.body))).toEqual({ goal: 'cerrá esta pestaña', level: 'plan_then_act', pointer: [2020, 100] });
  });

  it('si el host dice que ya está haciendo otra cosa, el motivo llega', async () => {
    fetchMock.mockResolvedValue(new Response(JSON.stringify({ detail: 'Ya estoy haciendo otra cosa' }), { status: 409 }));

    await expect(startComputerRun({ goal: 'x', level: 'plan_then_act' })).rejects.toThrow('Ya estoy haciendo otra cosa');
  });

  it('los eventos llegan uno por uno, aunque vengan partidos', async () => {
    fetchMock.mockResolvedValue(sse(['data: {"kind":"plan","text":"Cierro la pes', 'taña"}\n\n', 'data: {"kind":"done","text":"Listo."}\n\n']));
    const seen: unknown[] = [];

    await subscribeComputerRun('comp_1', (event) => seen.push(event), new AbortController().signal);

    expect(seen).toEqual([{ kind: 'plan', text: 'Cierro la pestaña' }, { kind: 'done', text: 'Listo.' }]);
    expect(String(fetchMock.mock.calls[0]![0])).toMatch(/\/v1\/computer\/runs\/comp_1\/events$/);
  });

  it('si el canal se corta antes del final (el host se reinició), falla en vez de quedar andando', async () => {
    fetchMock.mockResolvedValue(sse(['data: {"kind":"step","text":"Abro el navegador."}\n\n']));

    await expect(subscribeComputerRun('comp_1', () => {}, new AbortController().signal)).rejects.toThrow('Se cortó');
  });

  it('el Sí/No y la cruz van a su corrida', async () => {
    fetchMock.mockImplementation(async () => new Response('{}', { status: 200 }));

    await confirmComputerRun('comp_1', false);
    await stopComputerRun('comp_1');

    expect(fetchMock.mock.calls.map(([url]) => String(url).replace(/^.*\/v1/, '/v1'))).toEqual([
      '/v1/computer/runs/comp_1/confirm',
      '/v1/computer/runs/comp_1/stop',
    ]);
    expect(JSON.parse(String(fetchMock.mock.calls[0]![1].body))).toEqual({ ok: false });
  });
});
