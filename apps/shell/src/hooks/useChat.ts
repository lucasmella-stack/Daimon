import { useCallback, useRef, useState } from 'react';

import { authHeaders } from '../app/auth';
import type { PhotoAttachment } from '../app/photoAttachment';
import { getActiveProject } from '../app/chat/activeProject';
import { CHAT_BASE_URL, buildDaimonModelPayload, chatRequestBody, chatSystemPrompt } from '../app/chat/payload';
import { readActiveProgram } from '../app/programChoice';
import type { ChatModelSelection } from '../app/chat/payload';
import { assistantMessage } from '../app/chat/messages';
import type { ChatMessage, DaimonRouting } from '../app/chat/messages';
import { chatPhaseLabel } from '../app/chat/phases';
import type { ChatTurnPhase } from '../app/chat/phases';
import { readChatStream } from '../app/chat/routing';
import { extractStreamingSegment } from '../app/chat/streamSegments';
import { daimonKeyHeaders } from '../app/remote';
import { readVariant } from '../app/effort';
import type { ChatImageMime } from '../app/photoAttachment';
import { messageOf } from '../app/errorText';

// El ciclo de vida del turno vive acá; lo puro (payload, fases, corte del
// stream, parseo del enrutado) vive en `app/chat/*`. Se re-exporta todo lo que
// ya importaban otros módulos para no mover a los llamadores.
export { getMessageText } from '../app/chat/messages';
export type { ChatMessage, DaimonRouting, MultimodalContent, SporeRouting } from '../app/chat/messages';
export { chatPhaseLabel } from '../app/chat/phases';
export type { ChatTurnPhase } from '../app/chat/phases';
export { CHAT_BASE_URL, DEFAULT_CHAT_MODEL, buildDaimonModelPayload } from '../app/chat/payload';
export type { ChatModelSelection, ChatRoutingMode } from '../app/chat/payload';
export { readChatStream } from '../app/chat/routing';

export interface ChatSendOptions {
  /** Fires every time the streaming reply completes a full sentence or clause, useful for early TTS. */
  onSentence?: (sentence: string) => void;
  /** Fires when the backend emits a turn phase. */
  onPhase?: (phase: ChatTurnPhase, routing: Partial<DaimonRouting>) => void;
  /** Tipo de la imagen; JPEG para capturas de pantalla (PNG pesa de más). */
  imageMime?: ChatImageMime;
  /** Optional base64-encoded image to include with the message. */
  image?: string;
  /**
   * El turno se cortó antes de terminar: llegó otro mensaje, se tocó "detener" o
   * se cambió de conversación. `send` resuelve '' igual que con una respuesta
   * vacía del host, y no son lo mismo: esto es lo que los distingue.
   */
  onAborted?: () => void;
}

export interface ChatHookResult {
  /** Send a message and get a response. Returns the assistant reply. */
  send: (userText: string, options?: ChatSendOptions) => Promise<string>;
  /** Whether a request is in-flight */
  isThinking: boolean;
  /** Last error, if any */
  error: string | null;
  /** Full conversation history */
  history: ChatMessage[];
  /** Assistant response currently being streamed */
  streamingReply: string;
  /** Ritmo del stream en curso: tokens recibidos y tok/s desde el primer delta. */
  liveStats: LiveStreamStats | null;
  /** Current advanced turn phase */
  phase: ChatTurnPhase;
  /** Human-readable label for the current phase */
  phaseLabel: string;
  /** Latest Daimon routing metadata received from the host */
  routing: DaimonRouting | null;
  /** Timestamp for the current turn start, if any */
  startedAt: number | null;
  /** Timestamp for the latest phase transition, if any */
  lastPhaseAt: number | null;
  /** Clear conversation (keep system prompt) */
  clear: () => void;
  /** Stop/abort the current in-flight LLM generation */
  abort: () => void;
  /** Append an assistant message directly to the history (for proactive statements) */
  appendAssistantMessage: (content: string, options?: { private?: boolean }) => void;
  /** Un pedido que no fue al modelo (p. ej. al navegador): queda en la charla igual. */
  appendUserMessage: (content: string) => void;
  /** Load messages from a saved conversation (replaces current history). */
  loadHistory: (messages: ChatMessage[]) => void;
  /** La foto con la que se mandó ese mensaje, mientras la app siga abierta. */
  photoOf: (message: ChatMessage) => PhotoAttachment | undefined;
  /** Resolved base URL for the LLM endpoint */
  baseUrl: string;
  /** Active model name */
  model: string;
}

/** llama-server cede un token por delta: contar deltas es contar tokens. */
export interface LiveStreamStats {
  tokens: number;
  tokensPerSecond: number | null;
}

const STREAM_COMMIT_MS = 33;

export function useChat(modelOverride?: string | ChatModelSelection): ChatHookResult {
  const modelPayload = buildDaimonModelPayload(modelOverride);
  const model = modelPayload.model;
  const localModel = modelPayload.local_model;
  const cloudModel = modelPayload.cloud_model;
  const routingMode = modelPayload.routing_mode;
  const [isThinking, setIsThinking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [history, setHistory] = useState<ChatMessage[]>([]);
  /**
   * Espejo sincrónico de `history`.
   *
   * Editar un mensaje son dos pasos en el mismo tick: recortar la conversación
   * y volver a enviar. Con el estado solo, `send` armaba el pedido con la copia
   * que tenía al crearse —la de ANTES del recorte— y el mensaje editado salía
   * pegado al final de la conversación entera: en pantalla quedaban el mensaje
   * viejo con su respuesta y el editado con la suya, en vez de reemplazarse.
   */
  const historyRef = useRef<ChatMessage[]>([]);

  /** Único camino para tocar la conversación: deja el espejo al día en el acto. */
  const commitHistory = useCallback(
    (next: ChatMessage[] | ((previous: ChatMessage[]) => ChatMessage[])) => {
      const value = typeof next === 'function' ? next(historyRef.current) : next;
      historyRef.current = value;
      setHistory(value);
    },
    [],
  );
  const [streamingReply, setStreamingReply] = useState('');
  const [phase, setPhase] = useState<ChatTurnPhase>('idle');
  const [routing, setRouting] = useState<DaimonRouting | null>(null);
  const [startedAt, setStartedAt] = useState<number | null>(null);
  const [lastPhaseAt, setLastPhaseAt] = useState<number | null>(null);

  const abortRef = useRef<AbortController | null>(null);
  const streamBufferRef = useRef('');
  const lastStreamCommitAtRef = useRef(0);

  const [liveStats, setLiveStats] = useState<LiveStreamStats | null>(null);
  const liveRef = useRef<{ t0: number; tokens: number } | null>(null);
  const noteDelta = useCallback(() => {
    const now = performance.now();
    if (!liveRef.current) liveRef.current = { t0: now, tokens: 0 };
    liveRef.current.tokens += 1;
    const elapsed = (now - liveRef.current.t0) / 1000;
    // El primer token marca el t0: recién con dos hay ritmo medible.
    const tps = liveRef.current.tokens > 1 && elapsed > 0 ? (liveRef.current.tokens - 1) / elapsed : null;
    setLiveStats({ tokens: liveRef.current.tokens, tokensPerSecond: tps });
  }, []);

  const commitStreamDelta = useCallback((delta: string, force = false) => {
    if (delta) { streamBufferRef.current += delta; noteDelta(); }

    const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
    if (!force && now - lastStreamCommitAtRef.current < STREAM_COMMIT_MS) return;

    lastStreamCommitAtRef.current = now;
    setStreamingReply(streamBufferRef.current);
  }, [noteDelta]);

  /** Las fotos que se mandaron, sólo en memoria: no van al historial guardado, pero reintentar las necesita. */
  const sentPhotosRef = useRef(new WeakMap<ChatMessage, PhotoAttachment>());
  const photoOf = useCallback((message: ChatMessage) => sentPhotosRef.current.get(message), []);

  /** El turno en curso y si lleva datos privados; `null` mientras el host no lo dijo. */
  const turnRef = useRef<{ isPrivate: boolean | null } | null>(null);
  /**
   * Lo que llegó a escribir un turno que no terminó (lo detuvieron, se cayó la conexión) queda en la
   * conversación. Suelto en pantalla se perdía al recargar y no dejaba reintentar. Si no se sabe si
   * era privado, se guarda como privado.
   */
  const keepPartialReply = useCallback(() => {
    const partial = turnRef.current ? streamBufferRef.current.trim() : '';
    const isPrivate = turnRef.current?.isPrivate ?? true;
    turnRef.current = null;
    streamBufferRef.current = '';
    setStreamingReply('');
    liveRef.current = null;
    setLiveStats(null);
    if (!partial) return;
    commitHistory((prev) => [
      ...prev,
      { role: 'assistant', content: partial, timestamp: Date.now(), ...(isPrivate ? { private: true } : {}) },
    ]);
  }, [commitHistory]);

  const markPhase = useCallback((nextPhase: ChatTurnPhase) => {
    const now = Date.now();
    setPhase(nextPhase);
    setLastPhaseAt(now);
  }, []);

  const send = useCallback(async (userText: string, options?: ChatSendOptions): Promise<string> => {
    const trimmedUserText = userText.trim();
    if (!trimmedUserText) return '';

    setError(null);
    setIsThinking(true);
    const started = Date.now();
    setStartedAt(started);
    setLastPhaseAt(started);
    setRouting(null);
    setPhase('routing');
    streamBufferRef.current = '';
    setStreamingReply('');

    let sentenceCursor = 0;
    const onSentence = options?.onSentence;
    const emitSentences = (force: boolean) => {
      if (!onSentence) return;
      const buffer = streamBufferRef.current;
      while (sentenceCursor < buffer.length) {
        const slice = buffer.slice(sentenceCursor);
        // El primer trozo sale temprano; los demás, por oración entera (ver streamSegments).
        const segment = extractStreamingSegment(slice, force, sentenceCursor === 0);
        if (!segment) break;
        sentenceCursor += segment.advance;
        onSentence(segment.text);
      }
    };

    const userMsg: ChatMessage = { role: 'user', content: trimmedUserText, timestamp: Date.now() };
    const nextHistory = [...historyRef.current, userMsg];
    commitHistory(nextHistory);
    if (options?.image) {
      sentPhotosRef.current.set(userMsg, { base64: options.image, mime: `image/${options.imageMime ?? 'png'}` });
    }

    const messages: ChatMessage[] = [
      { role: 'system', content: chatSystemPrompt() },
      ...nextHistory,
    ];

    // Con imagen, el mensaje del PEDIDO pasa a multimodal. Se reemplaza por una
    // copia: antes se mutaba el mismo objeto que ya estaba en la historia, así
    // que cada imagen (y con la pantalla en vivo, una por mensaje) quedaba en
    // base64 en el localStorage y se reenviaba en todos los turnos siguientes.
    if (options?.image) {
      const lastIndex = messages.length - 1;
      const lastMsg = messages[lastIndex];
      if (lastMsg?.role === 'user') {
        messages[lastIndex] = {
          ...lastMsg,
          content: [
            { type: 'text', text: trimmedUserText },
            {
              type: 'image_url',
              image_url: { url: `data:image/${options.imageMime ?? 'png'};base64,${options.image}` },
            },
          ],
        };
      }
    }

    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    const turn: { isPrivate: boolean | null } = { isPrivate: null };
    turnRef.current = turn;
    // Si llegó otro mensaje, el estado del chat ya es del turno nuevo: éste no lo toca.
    const superseded = () => abortRef.current !== controller;
    // La variante del modelo de la nube (sin cloud_model explícito, `model` ya
    // es el de la nube); el host sólo la aplica si ese modelo la tiene.
    const reasoningVariant = routingMode === 'cloud' ? readVariant(cloudModel ?? model) : null;
    // El mismo programa que muestra el desplegable: guardado e instalado.
    const program = readActiveProgram();

    try {
      const res = await fetch(`${CHAT_BASE_URL}/chat/completions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...authHeaders(), ...daimonKeyHeaders() },
        body: JSON.stringify(chatRequestBody({
          model,
          localModel,
          cloudModel,
          routingMode,
          reasoningVariant,
          projectId: getActiveProject()?.id ?? null,
          program,
          messages,
        })),
        signal: controller.signal,
      });

      if (!res.ok) {
        throw new Error(`LLM error: ${res.status} ${await res.text()}`);
      }

      const { reply, spore, daimon } = await readChatStream(
        res,
        (delta) => {
          commitStreamDelta(delta);
          emitSentences(false);
        },
        (nextPhase, nextRouting) => {
          markPhase(nextPhase);
          options?.onPhase?.(nextPhase, nextRouting);
          // El host lo dice al empezar a pensar acá; y un turno con datos privados no llega a la nube.
          if (nextRouting.usedPrivate) turn.isPrivate = true;
          else if (nextPhase === 'local_thinking' || nextPhase === 'cloud_thinking') turn.isPrivate ??= false;
          if (nextRouting.source) {
            setRouting((current) => ({ ...(current ?? { source: nextRouting.source }), ...nextRouting } as DaimonRouting));
          }
        },
        (text) => {
          // Reemplazo: lo streameado era un borrador; esto es lo definitivo.
          streamBufferRef.current = text;
          sentenceCursor = 0;
          setStreamingReply(text);
        },
      );
      commitStreamDelta('', true);
      emitSentences(true);
      if (daimon) {
        setRouting(daimon);
      }
      markPhase('complete');

      const assistantMsg = assistantMessage(reply, spore, daimon);
      commitHistory((prev) => [...prev, assistantMsg]);
      turnRef.current = null;
      setStreamingReply('');
      liveRef.current = null;
      setLiveStats(null);
      return reply;
    } catch (err) {
      if (err instanceof Error && err.name === 'AbortError') {
        options?.onAborted?.();
        if (!superseded()) markPhase('idle');
        return '';
      }
      const msg = messageOf(err);
      if (!superseded()) keepPartialReply();
      setError(msg);
      markPhase('error');
      throw err;
    } finally {
      if (!superseded()) setIsThinking(false);
    }
  }, [cloudModel, commitHistory, commitStreamDelta, keepPartialReply, localModel, markPhase, model, routingMode]);

  const clear = useCallback(() => {
    abortRef.current?.abort();
    turnRef.current = null;
    commitHistory([]);
    setError(null);
    streamBufferRef.current = '';
    setStreamingReply('');
    setPhase('idle');
    setRouting(null);
    setStartedAt(null);
    setLastPhaseAt(null);
  }, [commitHistory]);

  const appendAssistantMessage = useCallback((content: string, options?: { private?: boolean }) => {
    commitHistory((prev) => [
      ...prev,
      { role: 'assistant', content, timestamp: Date.now(), ...(options?.private ? { private: true } : {}) },
    ]);
  }, [commitHistory]);

  const appendUserMessage = useCallback((content: string) => {
    commitHistory((prev) => [...prev, { role: 'user', content, timestamp: Date.now() }]);
  }, [commitHistory]);

  const loadHistory = useCallback((messages: ChatMessage[]) => {
    abortRef.current?.abort();
    turnRef.current = null;
    commitHistory(messages);
    setError(null);
    streamBufferRef.current = '';
    setStreamingReply('');
    setPhase('idle');
    setRouting(null);
    setStartedAt(null);
    setLastPhaseAt(null);
  }, [commitHistory]);

  const abort = useCallback(() => {
    abortRef.current?.abort();
    keepPartialReply();
    setIsThinking(false);
    markPhase('idle');
  }, [keepPartialReply, markPhase]);

  return {
    send,
    isThinking,
    error,
    history,
    streamingReply,
    liveStats,
    phase,
    phaseLabel: chatPhaseLabel(phase, routing?.localModel ?? undefined),
    routing,
    startedAt,
    lastPhaseAt,
    clear,
    abort,
    appendAssistantMessage,
    appendUserMessage,
    loadHistory,
    photoOf,
    baseUrl: CHAT_BASE_URL,
    model,
  };
}
