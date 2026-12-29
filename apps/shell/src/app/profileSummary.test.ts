import { describe, expect, it, vi } from 'vitest';

import { cleanSummary, summarizeAnswer } from './profileSummary';

const LONG =
  'Bueno, mirá, yo laburo de músico hace años, toco en una banda y además programo, ' +
  'ahora estoy armando una app que se llama Daimon que es como un compañero en la compu.';

function reply(content: string) {
  return vi.fn(async (_url: RequestInfo | URL, _init?: RequestInit) =>
    new Response(JSON.stringify({ choices: [{ message: { content } }] })),
  );
}

describe('el resumen de una respuesta', () => {
  it('lo pide sólo al modelo local y sin la ficha', async () => {
    const fetchImpl = reply('Soy músico y programo Daimon, un compañero para la compu.');

    const out = await summarizeAnswer('¿A qué te dedicás?', LONG, { localModel: 'qwen', fetchImpl });

    expect(out).toBe('Soy músico y programo Daimon, un compañero para la compu.');
    const body = JSON.parse(String(fetchImpl.mock.calls[0]?.[1]?.body));
    expect(body.routing_mode).toBe('local');
    expect(body.local_model).toBe('qwen');
    expect(body).not.toHaveProperty('private_context');
    // Lo que contesta en la ficha puede llevar candado: no se copia a misMEM por el resumen.
    expect(body.remember).toBe(false);
    expect(body.messages[0].content).not.toMatch(/Se dedica a|Quiere ayuda/);
  });

  it('sin modelo local, queda lo que dijo', async () => {
    const fetchImpl = reply('no');
    expect(await summarizeAnswer('¿?', LONG, { localModel: null, fetchImpl })).toBe(LONG.slice(0, 400));
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('con el modelo local apagado, la explicación del host no entra a la ficha', async () => {
    // 28/12: instalado sólo con la nube, el resumen era «No hay ningún modelo encendido en esta computadora…».
    const fetchImpl = vi.fn(async (_url: RequestInfo | URL, _init?: RequestInit) =>
      new Response(JSON.stringify({ choices: [{ message: { content: 'No hay ningún modelo encendido' }, finish_reason: 'admit_unsure' }] })),
    );
    expect(await summarizeAnswer('¿?', LONG, { localModel: 'qwen', fetchImpl })).toBe(LONG.slice(0, 400));
  });

  it('una respuesta corta no se resume', async () => {
    const fetchImpl = reply('no');
    expect(await summarizeAnswer('¿?', 'Músico.', { localModel: 'qwen', fetchImpl })).toBe('Músico.');
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('si el modelo falla o tarda, queda lo que dijo', async () => {
    const failing = vi.fn(async (_url: RequestInfo | URL, _init?: RequestInit) => new Response('boom', { status: 500 }));
    expect(await summarizeAnswer('¿?', LONG, { localModel: 'qwen', fetchImpl: failing })).toBe(LONG);

    const slow = vi.fn(
      (_url: RequestInfo | URL, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => reject(new DOMException('abort', 'AbortError')));
        }),
    );
    expect(await summarizeAnswer('¿?', LONG, { localModel: 'qwen', fetchImpl: slow, timeoutMs: 20 })).toBe(LONG);
  });

  it('limpia comillas, fences y deja dos líneas como mucho', () => {
    expect(cleanSummary('```\n«Soy músico.»\nY programo.\nTercera.\n```')).toBe('Soy músico. Y programo.');
  });
});
