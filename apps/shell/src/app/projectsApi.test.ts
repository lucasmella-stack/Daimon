import { afterEach, describe, expect, it, vi } from 'vitest';

import { askProject, getRagHealth, ragErrorText } from './projectsApi';

function sse(...events: Array<[string, unknown]>): Response {
  const body = events.map(([name, data]) => `event: ${name}\ndata: ${JSON.stringify(data)}\n\n`).join('');
  return new Response(body, { status: 200, headers: { 'Content-Type': 'text/event-stream' } });
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('askProject', () => {
  it('streams tokens and resolves with sources', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(sse(
      ['token', { token: 'Ho' }],
      ['token', { token: 'la' }],
      ['sources', { answer_id: 'ans_1', model: 'm', sources: [{ source_id: 's', document: 'a.pdf', pages: [1], best_page: 1, rank: 1 }] }],
    )));
    const tokens: string[] = [];
    const result = await askProject('prj_1', '¿Qué dice?', (t) => tokens.push(t));
    expect(tokens).toEqual(['Ho', 'la']);
    expect(result).toEqual({
      answerId: 'ans_1', model: 'm', noResults: false, error: null,
      sources: [{ sourceId: 's', document: 'a.pdf', pages: [1], bestPage: 1 }],
    });
    const [url, init] = vi.mocked(fetch).mock.calls[0] as [RequestInfo | URL, RequestInit | undefined];
    expect(String(url)).toContain('/v1/projects/prj_1/ask');
    expect(JSON.parse(String(init?.body))).toEqual({ question: '¿Qué dice?', tenant_id: 'personal' });
  });

  it('reports no results and errors as data, not exceptions', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(sse(['no_results', {}])));
    expect((await askProject('p', 'q', () => undefined)).noResults).toBe(true);
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(sse(['token', { token: 'a' }], ['error', { error: 'model down' }])));
    expect((await askProject('p', 'q', () => undefined)).error).toBe('model down');
  });

  it('throws on a non-2xx status with the host detail', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify({ detail: 'project has no completed corpus version' }), { status: 409 })));
    await expect(askProject('p', 'q', () => undefined)).rejects.toThrow('no completed corpus');
  });

  it('reports a stream truncated before any terminal event as an error', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(sse(['token', { token: 'a' }])));
    const tokens: string[] = [];
    const result = await askProject('p', 'q', (t) => tokens.push(t));
    expect(tokens).toEqual(['a']);
    expect(result.error).toContain('truncado');
  });
});

describe('getRagHealth', () => {
  it('returns the 503 body instead of throwing', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify({ ok: false, reason: 'CUDA is not available', commit: null, pin_match: null, cuda: {} }), { status: 503 })));
    expect((await getRagHealth()).reason).toBe('CUDA is not available');
  });
});

describe('ragErrorText: lo que la persona lee cuando falla una consulta', () => {
  it('traduce el error de un proyecto sin documentos procesados', () => {
    expect(ragErrorText('project has no completed corpus version')).toBe(
      'Este proyecto todavía no tiene documentos procesados. Subí uno y esperá a que termine.',
    );
  });

  it('un error desconocido pasa tal cual: esconderlo sería peor', () => {
    expect(ragErrorText('otra cosa')).toBe('otra cosa');
  });
});
