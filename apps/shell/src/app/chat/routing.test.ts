import { describe, expect, it } from 'vitest';

import { parseDaimonRouting, readChatStream } from './routing';

function streamResponse(chunks: string[]): Response {
  const encoder = new TextEncoder();
  return new Response(
    new ReadableStream({
      start(controller) {
        for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
        controller.close();
      },
    }),
  );
}

// Evento `complete` real del host local (127.0.0.1:8180) capturado el
// 2026-09-06: si el host cambia de nombres de campo, este test se cae.
const LIVE_COMPLETE_EVENT = {
  phase: 'complete',
  action: 'use_local',
  source: 'local',
  policy_mode: 'local_only',
  requested_model: 'qwen3-vl-30b',
  requested_local_model: 'qwen3-vl-30b',
  requested_cloud_model: null,
  requested_routing_mode: 'local',
  resolved_model: 'qwen3-vl-30b',
  local_model: 'qwen3-vl-30b',
  cloud_model: 'deepseek-v4-pro',
  cloud_available: true,
  finish_reason: 'stop',
  cloud_error: null,
  spore_routing: null,
  timings: {
    prompt_tokens: 33,
    completion_tokens: 77,
    prompt_tokens_per_second: 17.52,
    decode_tokens_per_second: 19.63,
    prompt_ms: 1883.24,
    decode_ms: 3871.82,
    cached_tokens: 8,
  },
};

describe('parseDaimonRouting', () => {
  it('mapea el evento real del host a camelCase, timings incluidos', () => {
    const { phase, routing } = parseDaimonRouting(LIVE_COMPLETE_EVENT);

    expect(phase).toBe('complete');
    expect(routing).toEqual({
      source: 'local',
      phase: 'complete',
      resolvedModel: 'qwen3-vl-30b',
      requestedLocalModel: 'qwen3-vl-30b',
      requestedCloudModel: null,
      localModel: 'qwen3-vl-30b',
      cloudModel: 'deepseek-v4-pro',
      cloudAvailable: true,
      policyMode: 'local_only',
      finishReason: 'stop',
      cloudError: null,
      timings: {
        promptTokens: 33,
        completionTokens: 77,
        promptTokensPerSecond: 17.52,
        decodeTokensPerSecond: 19.63,
        promptMs: 1883.24,
        decodeMs: 3871.82,
        cachedTokens: 8,
      },
      projectId: null,
      projectName: null,
      sources: null,
      ragAnswerId: null,
      ragError: null,
      usedPrivate: false,
    });
  });

  it('ignora cualquier cosa que no sea un objeto', () => {
    for (const raw of [null, undefined, 'complete', 42, true]) {
      expect(parseDaimonRouting(raw)).toEqual({ phase: null, routing: null });
    }
  });

  it('descarta fases que la UI no sabe mostrar', () => {
    expect(parseDaimonRouting({ phase: 'inventando' })).toEqual({ phase: null, routing: null });
    expect(parseDaimonRouting({ phase: 42 })).toEqual({ phase: null, routing: null });
  });

  it('marca como "pending" el enrutado parcial que llega antes del cierre', () => {
    const { phase, routing } = parseDaimonRouting({ phase: 'routing', local_model: 'qwen3-vl-30b' });

    expect(phase).toBe('routing');
    expect(routing).toMatchObject({ source: 'pending', localModel: 'qwen3-vl-30b', timings: null });
  });

  it('devuelve routing aunque no haya fase, si hay otra metadata', () => {
    expect(parseDaimonRouting({ cloud_available: false }).routing).toMatchObject({
      source: 'pending',
      phase: null,
      cloudAvailable: false,
    });
    // Un evento con datos que no son de enrutado no inventa un routing vacío.
    expect(parseDaimonRouting({ spore_routing: null, tool_calls: null }).routing).toBeNull();
  });

  it('rechaza tipos equivocados campo por campo en vez de propagarlos', () => {
    const { routing } = parseDaimonRouting({
      source: 'local',
      resolved_model: 7,
      cloud_available: 'si',
    });

    expect(routing).toMatchObject({
      source: 'local',
      resolvedModel: null,
      cloudAvailable: null,
    });
  });

  it('normaliza timings incompletos: los conteos caen a 0 y los ritmos a null', () => {
    const { routing } = parseDaimonRouting({
      source: 'local',
      timings: { prompt_tokens: Number.NaN, decode_tokens_per_second: '19.6' },
    });

    expect(routing?.timings).toEqual({
      promptTokens: 0,
      completionTokens: 0,
      promptTokensPerSecond: null,
      decodeTokensPerSecond: null,
      promptMs: null,
      decodeMs: null,
      cachedTokens: 0,
    });
  });

  it('deja timings en null cuando el host no los manda', () => {
    expect(parseDaimonRouting({ source: 'cloud' }).routing?.timings).toBeNull();
  });

  it('lee si el turno llevó datos privados; sólo `true` cuenta', () => {
    expect(parseDaimonRouting({ source: 'local', used_private: true }).routing?.usedPrivate).toBe(true);
    expect(parseDaimonRouting({ source: 'local', used_private: false }).routing?.usedPrivate).toBe(false);
    expect(parseDaimonRouting({ source: 'local' }).routing?.usedPrivate).toBe(false);
    expect(parseDaimonRouting({ source: 'local', used_private: 'true' }).routing?.usedPrivate).toBe(false);
  });
});

describe('readChatStream', () => {
  it('reemplaza el borrador local cuando el host manda `replacement`', async () => {
    const replaced: string[] = [];
    const result = await readChatStream(
      streamResponse([
        `data: ${JSON.stringify({ choices: [{ delta: { content: 'borrador local' } }] })}\n\n`,
        `data: ${JSON.stringify({ replacement: 'respuesta definitiva de la nube' })}\n\n`,
        'data: [DONE]\n\n',
      ]),
      () => undefined,
      undefined,
      (text) => replaced.push(text),
    );

    expect(replaced).toEqual(['respuesta definitiva de la nube']);
    expect(result.reply).toBe('respuesta definitiva de la nube');
  });

  it('se saltea las líneas rotas y procesa la última sin \\n final', async () => {
    const result = await readChatStream(
      streamResponse([
        'data: {esto no es json}\n',
        'data: \n',
        `data: ${JSON.stringify({ choices: [{ delta: { content: '  Hola  ' } }] })}`,
      ]),
      () => undefined,
    );

    // El reply final llega recortado; los espacios internos no se tocan.
    expect(result.reply).toBe('Hola');
    expect(result.daimon).toBeNull();
    expect(result.spore).toBeNull();
  });

  it('no toma como final un enrutado todavía "pending"', async () => {
    const result = await readChatStream(
      streamResponse([
        `data: ${JSON.stringify({ daimon: { phase: 'local_thinking', local_model: 'qwen3-vl-30b' } })}\n\n`,
        'data: [DONE]\n\n',
      ]),
      () => undefined,
    );

    expect(result.daimon).toBeNull();
  });
});

describe('parseDaimonRouting for a RAG turn', () => {
  it('keeps sources, answer id and project from the host', () => {
    const { phase, routing } = parseDaimonRouting({
      phase: 'complete',
      source: 'rag',
      resolved_model: 'qwen3-vl-30b',
      project_id: 'prj_1',
      project_name: 'Tesis',
      sources: [{ source_id: 'src_1', document: 'paper.pdf', pages: [2, 5], best_page: 5, rank: 1 }],
      rag_answer_id: 'ans_1',
      rag_error: null,
    });
    expect(phase).toBe('complete');
    expect(routing?.source).toBe('rag');
    expect(routing?.projectId).toBe('prj_1');
    expect(routing?.projectName).toBe('Tesis');
    expect(routing?.ragAnswerId).toBe('ans_1');
    expect(routing?.sources).toEqual([{ sourceId: 'src_1', document: 'paper.pdf', pages: [2, 5], bestPage: 5 }]);
  });

  it('accepts the rag_retrieving phase', () => {
    expect(parseDaimonRouting({ phase: 'rag_retrieving', source: 'rag', project_id: 'p' }).phase).toBe('rag_retrieving');
  });
});
