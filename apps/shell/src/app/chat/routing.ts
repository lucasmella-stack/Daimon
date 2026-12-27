import type { DaimonRouting, SporeRouting } from './messages';
import { normalizePhase, type ChatTurnPhase } from './phases';

function parseSources(raw: unknown): DaimonRouting['sources'] {
  if (!Array.isArray(raw)) return null;
  const sources: NonNullable<DaimonRouting['sources']> = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const s = item as Record<string, unknown>;
    if (typeof s.document !== 'string') continue;
    sources.push({
      sourceId: typeof s.source_id === 'string' ? s.source_id : null,
      document: s.document,
      pages: Array.isArray(s.pages) ? s.pages.filter((p): p is number => typeof p === 'number') : [],
      bestPage: typeof s.best_page === 'number' ? s.best_page : 0,
    });
  }
  return sources;
}

function parseTimings(raw: unknown): DaimonRouting['timings'] {
  if (!raw || typeof raw !== 'object') return null;
  const t = raw as Record<string, unknown>;
  const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
  return {
    promptTokens: num(t.prompt_tokens) ?? 0,
    completionTokens: num(t.completion_tokens) ?? 0,
    promptTokensPerSecond: num(t.prompt_tokens_per_second),
    decodeTokensPerSecond: num(t.decode_tokens_per_second),
    promptMs: num(t.prompt_ms),
    decodeMs: num(t.decode_ms),
    cachedTokens: num(t.cached_tokens) ?? 0,
  };
}

export function parseDaimonRouting(raw: unknown): { phase: ChatTurnPhase | null; routing: Partial<DaimonRouting> | null } {
  if (!raw || typeof raw !== 'object') return { phase: null, routing: null };
  const daimon = raw as {
    phase?: unknown;
    source?: unknown;
    resolved_model?: unknown;
    requested_local_model?: unknown;
    requested_cloud_model?: unknown;
    local_model?: unknown;
    cloud_model?: unknown;
    cloud_available?: unknown;
    policy_mode?: unknown;
    finish_reason?: unknown;
    cloud_error?: unknown;
    timings?: unknown;
    project_id?: unknown;
    project_name?: unknown;
    sources?: unknown;
    rag_answer_id?: unknown;
    rag_error?: unknown;
    used_private?: unknown;
  };
  const phase = normalizePhase(daimon.phase);
  const hasRoutingMetadata =
    typeof daimon.source === 'string'
    || phase !== null
    || typeof daimon.resolved_model === 'string'
    || typeof daimon.requested_local_model === 'string'
    || typeof daimon.requested_cloud_model === 'string'
    || typeof daimon.local_model === 'string'
    || typeof daimon.cloud_model === 'string'
    || typeof daimon.cloud_available === 'boolean'
    || typeof daimon.policy_mode === 'string';
  const routing = hasRoutingMetadata
    ? {
        source: typeof daimon.source === 'string' ? daimon.source : 'pending',
        phase,
        resolvedModel: typeof daimon.resolved_model === 'string' ? daimon.resolved_model : null,
        requestedLocalModel: typeof daimon.requested_local_model === 'string' ? daimon.requested_local_model : null,
        requestedCloudModel: typeof daimon.requested_cloud_model === 'string' ? daimon.requested_cloud_model : null,
        localModel: typeof daimon.local_model === 'string' ? daimon.local_model : null,
        cloudModel: typeof daimon.cloud_model === 'string' ? daimon.cloud_model : null,
        cloudAvailable: typeof daimon.cloud_available === 'boolean' ? daimon.cloud_available : null,
        policyMode: typeof daimon.policy_mode === 'string' ? daimon.policy_mode : null,
        finishReason: typeof daimon.finish_reason === 'string' ? daimon.finish_reason : null,
        cloudError: typeof daimon.cloud_error === 'string' ? daimon.cloud_error : null,
        timings: parseTimings(daimon.timings),
        projectId: typeof daimon.project_id === 'string' ? daimon.project_id : null,
        projectName: typeof daimon.project_name === 'string' ? daimon.project_name : null,
        sources: parseSources(daimon.sources),
        ragAnswerId: typeof daimon.rag_answer_id === 'string' ? daimon.rag_answer_id : null,
        ragError: typeof daimon.rag_error === 'string' ? daimon.rag_error : null,
        usedPrivate: daimon.used_private === true,
      }
    : null;
  return { phase, routing };
}

export async function readChatStream(
  res: Response,
  onDelta: (delta: string) => void,
  onPhase?: (phase: ChatTurnPhase, routing: Partial<DaimonRouting>) => void,
  onReplace?: (text: string) => void,
): Promise<{ reply: string; spore: SporeRouting | null; daimon: DaimonRouting | null }> {
  const reader = res.body!.getReader();
  const decoder = new TextDecoder();
  let reply = '';
  let spore: SporeRouting | null = null;
  let daimon: DaimonRouting | null = null;
  let buffered = '';

  const handleLine = (line: string) => {
    const trimmed = line.replace(/^data: /, '').trim();
    if (!trimmed || trimmed === '[DONE]') return;
    try {
      const parsed = JSON.parse(trimmed) as {
        choices?: Array<{ delta?: { content?: string } }>;
        daimon?: unknown;
        /** El host streameó un borrador local y otra cosa ganó (nube, o la duda):
         * este es el texto definitivo, que reemplaza todo lo recibido. */
        replacement?: unknown;
      };
      if (typeof parsed.replacement === 'string') {
        reply = parsed.replacement;
        onReplace?.(parsed.replacement);
      }
      const parsedDaimon = parseDaimonRouting(parsed.daimon);
      if (parsedDaimon.phase) {
        onPhase?.(parsedDaimon.phase, parsedDaimon.routing ?? {});
      }
      if (parsedDaimon.routing?.source && parsedDaimon.routing.source !== 'pending') {
        daimon = parsedDaimon.routing as DaimonRouting;
      }
      const routing = (parsed.daimon as { spore_routing?: { action?: string; spore?: string; domain?: string } } | undefined)?.spore_routing;
      if (routing?.action === 'inject' && routing.spore) {
        spore = { domain: routing.domain ?? '', spore: routing.spore };
      }
      const delta = parsed.choices?.[0]?.delta?.content;
      if (delta) {
        reply += delta;
        onDelta(delta);
      }
    } catch {
      // skip malformed lines
    }
  };

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;

    buffered += decoder.decode(value, { stream: true });
    const lines = buffered.split('\n');
    buffered = lines.pop() ?? '';
    for (const line of lines) {
      handleLine(line);
    }
  }
  if (buffered.trim()) handleLine(buffered);

  return { reply: reply.trim(), spore, daimon };
}
