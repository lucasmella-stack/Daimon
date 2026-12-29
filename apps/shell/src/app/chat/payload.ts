import { privateContextField, systemPromptFor } from '../profile';
import type { ChatMessage } from './messages';
import { LOCAL_HOST_BASE_URL } from '../../voice/endpoints';
import { DEFAULT_LOCAL_MODEL_ID } from '../models';

export type ChatRoutingMode = 'local' | 'cloud';

export interface ChatModelSelection {
  mode: ChatRoutingMode;
  /** The OpenAI-compatible `model` field: the cloud model in cloud mode, the local one otherwise. */
  model: string;
  /** Local model: the one that answers in local mode. */
  localModel?: string;
  /** Cloud model: the one that answers in cloud mode. */
  cloudModel?: string;
}

export interface DaimonModelPayload {
  model: string;
  local_model?: string;
  cloud_model?: string;
  routing_mode?: ChatRoutingMode;
}

// Chat goes through host-rs (the single front door): it proxies
// /v1/chat/completions to the Python host, which picks the local model, the
// cloud or Claude and injects the spores. `VITE_LLM_BASE_URL` is llama-server's
// own address: the installed app sent the chat there until 28/12/2026.
export const CHAT_BASE_URL = `${LOCAL_HOST_BASE_URL}/v1`;
export const DEFAULT_CHAT_MODEL = import.meta.env.VITE_LLM_MODEL ?? DEFAULT_LOCAL_MODEL_ID;

// Built per-send from the user's configured identity (name + personality), so
// renaming/repersonalizing the daimon in Settings takes effect on the next turn.
// VITE_DAIMON_SYSTEM_PROMPT still overrides everything verbatim if set.
export function chatSystemPrompt(): string {
  return import.meta.env.VITE_DAIMON_SYSTEM_PROMPT ?? systemPromptFor('chat');
}

/**
 * El cuerpo del pedido de chat. El historial viaja tal cual, con la marca
 * `private` de cada respuesta, y lo que tiene candado va en `private_context`:
 * qué de eso llega al modelo lo decide el host, que sabe si el turno sale.
 */
export function chatRequestBody(input: {
  model: string;
  localModel?: string;
  cloudModel?: string;
  routingMode?: ChatRoutingMode;
  reasoningVariant: string | null;
  /** Documento activo de Proyectos, si lo hay: el host lo usa para el RAG. */
  projectId?: string | null;
  /** Claude Code o Gemini con la suscripción (`programChoice.ts`): con uno elegido, contesta él (20/12). */
  program?: string | null;
  messages: ChatMessage[];
}): Record<string, unknown> {
  return {
    model: input.model,
    local_model: input.localModel,
    cloud_model: input.program ? `program:${input.program}` : input.cloudModel,
    routing_mode: input.program ? 'cloud' : input.routingMode,
    // Default = no se manda.
    ...(input.reasoningVariant ? { reasoning_variant: input.reasoningVariant } : {}),
    project_id: input.projectId ?? null,
    ...privateContextField(),
    messages: input.messages,
    stream: true,
    temperature: 0.4,
    max_tokens: 2048,
  };
}

export function buildDaimonModelPayload(
  selection?: string | ChatModelSelection,
): DaimonModelPayload {
  if (typeof selection === 'string') {
    const model = selection.trim() || DEFAULT_CHAT_MODEL;
    return { model, local_model: model, routing_mode: 'local' };
  }

  const mode = selection?.mode ?? 'local';
  const localModel = selection?.localModel?.trim() || DEFAULT_CHAT_MODEL;
  const cloudModel = selection?.cloudModel?.trim();
  const model =
    selection?.model?.trim()
    || (mode === 'cloud' ? cloudModel : localModel)
    || localModel;

  return {
    model,
    local_model: localModel,
    cloud_model: cloudModel,
    routing_mode: mode,
  };
}
