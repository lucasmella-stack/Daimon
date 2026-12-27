import { describe, expect, it } from 'vitest';

import { readChatStream } from './useChat';
import type { ChatTurnPhase, DaimonRouting } from './useChat';

function streamResponse(chunks: string[]): Response {
  const encoder = new TextEncoder();
  return new Response(
    new ReadableStream({
      start(controller) {
        for (const chunk of chunks) {
          controller.enqueue(encoder.encode(chunk));
        }
        controller.close();
      },
    }),
  );
}

function sse(payload: unknown): string {
  return `data: ${JSON.stringify(payload)}\n\n`;
}

describe('readChatStream', () => {
  it('parses advanced Daimon phases and keeps final routing metadata', async () => {
    const phaseRouting = sse({
      choices: [{ delta: {}, finish_reason: null }],
      daimon: {
        phase: 'routing',
        requested_local_model: 'daimon-x',
        requested_cloud_model: 'glm-5.2',
        cloud_model: 'glm-5.2',
        cloud_available: true,
      },
    });
    const phaseLocal = sse({
      choices: [{ delta: {}, finish_reason: null }],
      daimon: { phase: 'local_thinking', local_model: 'daimon-x' },
    });
    const phaseGate = sse({
      choices: [{ delta: {}, finish_reason: null }],
      daimon: {
        phase: 'quality_gate',
        local_model: 'daimon-x',
      },
    });
    const finalMeta = sse({
      choices: [{ delta: { role: 'assistant' }, finish_reason: null }],
      daimon: {
        phase: 'complete',
        source: 'cloud',
        resolved_model: 'glm-5.2',
        local_model: 'daimon-x',
        cloud_model: 'glm-5.2',
      },
    });
    const content = sse({ choices: [{ delta: { content: 'Hola Lucas' }, finish_reason: null }] });
    const done = 'data: [DONE]\n\n';
    const phases: Array<{ phase: ChatTurnPhase; routing: Partial<DaimonRouting> }> = [];
    const deltas: string[] = [];

    const result = await readChatStream(
      streamResponse([phaseRouting, phaseLocal, phaseGate, finalMeta, content, done]),
      (delta) => deltas.push(delta),
      (phase, routing) => phases.push({ phase, routing }),
    );

    expect(phases.map((item) => item.phase)).toEqual([
      'routing',
      'local_thinking',
      'quality_gate',
      'complete',
    ]);
    expect(phases.at(0)?.routing).toMatchObject({
      source: 'pending',
      requestedLocalModel: 'daimon-x',
      requestedCloudModel: 'glm-5.2',
      cloudModel: 'glm-5.2',
      cloudAvailable: true,
    });
    expect(phases.at(2)?.routing).toMatchObject({
      source: 'pending',
    });
    expect(deltas).toEqual(['Hola Lucas']);
    expect(result.reply).toBe('Hola Lucas');
    expect(result.daimon).toMatchObject({
      source: 'cloud',
      resolvedModel: 'glm-5.2',
      localModel: 'daimon-x',
      cloudModel: 'glm-5.2',
    });
  });

  it('handles JSON events split across stream chunks', async () => {
    const firstEvent = sse({
      choices: [{ delta: {}, finish_reason: null }],
      daimon: {
        phase: 'routing',
        spore_routing: { action: 'inject', domain: 'code', spore: 'ts-react' },
      },
    });
    const splitAt = Math.floor(firstEvent.length / 2);
    const content = sse({ choices: [{ delta: { content: 'Respuesta' }, finish_reason: null }] });

    const result = await readChatStream(
      streamResponse([firstEvent.slice(0, splitAt), firstEvent.slice(splitAt), content, 'data: [DONE]\n\n']),
      () => undefined,
    );

    expect(result.reply).toBe('Respuesta');
    expect(result.spore).toEqual({ domain: 'code', spore: 'ts-react' });
  });
});
