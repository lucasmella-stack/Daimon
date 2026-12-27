import { useCallback, useEffect, useRef, useState } from "react";
import type { Dispatch, SetStateAction } from "react";

import { authHeaders } from "../app/auth";
import type { AuthSession } from "../app/auth";
import { projectNameOf, setActiveProject } from "../app/chat/activeProject";
import { daimonKeyHeaders } from "../app/remote";
import { logger } from "../app/logger";
import { LOCAL_HOST_BASE_URL } from "../voice/endpoints";
import type { ShellView } from "../components/ShellSidebar";
import { forRemembering } from "../app/chat/messages";
import { getMessageText } from "./useChat";
import type { ChatHookResult } from "./useChat";
import type { UseChatHistoryResult } from "./useChatHistory";
import type { RunTurn } from "./useVoiceOrchestration";
import type { LiveFrameStore } from "../app/shell/liveScreenFrame";
import type { PhotoAttachment } from "../app/photoAttachment";

function chatHistoryFingerprint(messages: readonly unknown[]): string {
  return JSON.stringify(messages);
}

interface UseConversationLifecycleOptions {
  chat: ChatHookResult;
  chatHistory: UseChatHistoryResult;
  runTurn: RunTurn;
  voiceIsListening: boolean;
  /** From voice orchestration: lets a fresh session accept the same utterance again. */
  resetUtteranceGate: () => void;
  setActiveView: Dispatch<SetStateAction<ShellView>>;
  authSession: AuthSession | null;
  /** Cambiar de conversación descarta el cuadro de la pantallita. */
  liveFrames: LiveFrameStore;
}

/** Outcome of a 👍, so the button can show real feedback instead of firing
 * into the void — one that silently succeeds OR fails looks identically
 * "broken" to the user either way. */
export type RateResult = { ok: true } | { ok: false; reason: "error" };

export interface ConversationLifecycleApi {
  handleSendMessage: (message: string, image?: PhotoAttachment) => Promise<string>;
  handleEditMessage: (index: number, newText: string) => void;
  handleRetryLastTurn: () => void;
  handleRateMessage: (index: number, content: string) => Promise<RateResult>;
  handleTestSpeak: () => Promise<string>;
  handleClearChat: () => void;
  handleNewChat: () => void;
  handleSelectConversation: (id: string) => void;
  handleSelectSessionInEditor: (id: string) => void;
  handleDeleteConversation: (id: string) => void;
  /** Cambia con cada chat nuevo o elegido: el hilo de Work es de un chat (#19, como Claude). */
  threadEpoch: number;
}

/**
 * Conversation lifecycle around the live chat: autosaving turns into history,
 * switching/deleting saved conversations and the message-level actions
 * (send/edit/retry/rate) that re-enter the turn runner.
 */
export function useConversationLifecycle({
  chat,
  chatHistory,
  runTurn,
  voiceIsListening,
  resetUtteranceGate,
  setActiveView,
  authSession,
  liveFrames,
}: UseConversationLifecycleOptions): ConversationLifecycleApi {
  const activeConversationRef = useRef<string | null>(null);
  const lastPersistedChatHistoryRef = useRef("");
  const [threadEpoch, setThreadEpoch] = useState(0);

  // Los métodos de `useChatHistory` son `useCallback` estables, pero el objeto
  // que los envuelve se recrea en cada render. Desestructurarlos deja que las
  // dependencias de abajo apunten a las funciones (estables) en vez de al
  // contenedor: si dependiéramos de `chatHistory` entero, cada render
  // reconstruiría todos estos callbacks.
  const {
    activeConversationId,
    createConversation,
    saveConversation,
    startNewConversation,
    switchTo,
    getMessages,
    deleteConversation,
  } = chatHistory;

  useEffect(() => {
    activeConversationRef.current = activeConversationId;
  }, [activeConversationId]);

  // Autosave: every settled turn updates the active conversation (creating it
  // on the first exchange); the fingerprint avoids redundant writes.
  useEffect(() => {
    if (chat.history.length === 0) {
      lastPersistedChatHistoryRef.current = "";
      return;
    }

    const fingerprint = chatHistoryFingerprint(chat.history);
    if (fingerprint === lastPersistedChatHistoryRef.current) return;

    const conversationId =
      activeConversationId
      ?? activeConversationRef.current
      ?? createConversation();

    activeConversationRef.current = conversationId;
    saveConversation(conversationId, chat.history);
    lastPersistedChatHistoryRef.current = fingerprint;
  }, [
    chat.history,
    activeConversationId,
    createConversation,
    saveConversation,
  ]);

  const handleSendMessage = useCallback(
    async (message: string, image?: PhotoAttachment) =>
      runTurn(message, { resumeListening: voiceIsListening, ...(image ? { image } : {}) }),
    [runTurn, voiceIsListening],
  );

  // Edit a user message: truncate the conversation to just before it, then
  // re-run the turn with the new text — the reply regenerates from that point.
  const handleEditMessage = useCallback(
    (index: number, newText: string) => {
      const edited = chat.history[index];
      const image = edited && chat.photoOf(edited);
      chat.loadHistory(chat.history.slice(0, index));
      void runTurn(newText, { resumeListening: voiceIsListening, ...(image ? { image } : {}) });
    },
    [chat, runTurn, voiceIsListening],
  );

  // Retry: redo the most recent user turn (after a reply or a stop). Like an edit,
  // it drops that turn first: `runTurn` appends the question again.
  const handleRetryLastTurn = useCallback(() => {
    const lastUser = [...chat.history].reverse().find((m) => m.role === "user");
    if (!lastUser) return;
    chat.loadHistory(chat.history.slice(0, chat.history.lastIndexOf(lastUser)));
    const image = chat.photoOf(lastUser);
    void runTurn(getMessageText(lastUser.content), { resumeListening: voiceIsListening, ...(image ? { image } : {}) });
  }, [chat, runTurn, voiceIsListening]);

  // 👍: el intercambio que la persona aprobó se guarda en misMEM, así la
  // próxima vez que pase algo parecido Daimon ya lo tiene presente. Antes era
  // `/v1/sensei/correct` con `rating: "up"`; el modo Sensei (y con él el 👎 y
  // "Corregir") se retiró el 27/9/2026.
  const handleRateMessage = useCallback(
    async (index: number, content: string): Promise<RateResult> => {
      // La conversación de verdad, hasta este mensaje inclusive — no un
      // placeholder fijo como `[{role:"user", content:"rating"}]`, que fue lo
      // que se mandó durante meses.
      // Sin lo privado: esto va a misMEM, que es un servidor.
      const messages = forRemembering(chat.history.slice(0, index + 1));

      try {
        // Contra LOCAL_HOST_BASE_URL, no `chat.baseUrl`: ése ya termina en /v1
        // y armaba /v1/v1/..., un 404 que se tragaba en silencio.
        const res = await fetch(`${LOCAL_HOST_BASE_URL}/v1/chat/remember`, {
          method: "POST",
          // La key va aparte de la sesión: el host la exige aunque el login sea local.
          headers: { "Content-Type": "application/json", ...authHeaders(authSession), ...daimonKeyHeaders() },
          // El host no guarda una respuesta armada con datos privados (`private`).
          body: JSON.stringify({ messages, content, private: Boolean(chat.history[index]?.private) }),
        });
        if (!res.ok) {
          logger.error(`misMEM no registró el 👍: HTTP ${res.status}`);
          return { ok: false, reason: "error" };
        }
        // Un 200 no alcanza: sin misMEM configurado el host contesta
        // `{"remembered": false}` y no guarda nada. Pintarlo como guardado
        // sería mentirle a la persona.
        const body = (await res.json()) as { remembered?: unknown };
        if (body.remembered === true) return { ok: true };
        logger.error("misMEM no registró el 👍: el host dice que misMEM no está configurado", body);
        return { ok: false, reason: "error" };
      } catch (err) {
        // Best-effort (no bloquea la UI), pero nunca en silencio.
        logger.error("misMEM no registró el 👍:", err);
        return { ok: false, reason: "error" };
      }
    },
    [authSession, chat.history],
  );

  const handleTestSpeak = useCallback(
    async () => runTurn("Presentate brevemente y confirmame si estas conectado al endpoint configurado.", {
      speakReply: true,
      resumeListening: voiceIsListening,
    }),
    [runTurn, voiceIsListening],
  );

  const handleClearChat = useCallback(() => {
    chat.clear();
    startNewConversation();
    setThreadEpoch((epoch) => epoch + 1);
    activeConversationRef.current = null;
    lastPersistedChatHistoryRef.current = "";
    resetUtteranceGate();
    // Otra conversación: el cuadro de la pantalla en vivo no la sigue.
    liveFrames.reset();
  }, [chat, startNewConversation, resetUtteranceGate, liveFrames]);

  const handleNewChat = useCallback(() => {
    setActiveView("chat");
    handleClearChat();
  }, [handleClearChat, setActiveView]);

  // The document project travels with the conversation: switching in restores
  // whichever project (if any) that conversation was asking, so the next turn
  // keeps citing the same source instead of the one from the previous thread.
  const restoreProjectOf = useCallback((id: string) => {
    const projectId = chatHistory.conversations.find((c) => c.id === id)?.projectId ?? null;
    setActiveProject(projectId ? { id: projectId, name: projectNameOf(projectId) } : null);
  }, [chatHistory.conversations]);

  const handleSelectConversation = useCallback((id: string) => {
    const messages = getMessages(id);
    switchTo(id);
    setThreadEpoch((epoch) => epoch + 1);
    restoreProjectOf(id);
    chat.loadHistory(messages);
    setActiveView("chat");
    resetUtteranceGate();
    // Otra conversación: el cuadro de la pantalla en vivo no la sigue.
    liveFrames.reset();
    activeConversationRef.current = id;
    lastPersistedChatHistoryRef.current = chatHistoryFingerprint(messages);
  }, [chat, getMessages, restoreProjectOf, switchTo, resetUtteranceGate, setActiveView, liveFrames]);

  // Like handleSelectConversation but stays in the editor: switching the active
  // session there just re-points the prompt's thread, it doesn't jump to chat.
  const handleSelectSessionInEditor = useCallback((id: string) => {
    const messages = getMessages(id);
    switchTo(id);
    restoreProjectOf(id);
    chat.loadHistory(messages);
    resetUtteranceGate();
    // Otra conversación: el cuadro de la pantalla en vivo no la sigue.
    liveFrames.reset();
    activeConversationRef.current = id;
    lastPersistedChatHistoryRef.current = chatHistoryFingerprint(messages);
  }, [chat, getMessages, restoreProjectOf, switchTo, resetUtteranceGate, liveFrames]);

  const handleDeleteConversation = useCallback((id: string) => {
    const isActive = activeConversationId === id;
    deleteConversation(id);
    if (!isActive) return;

    chat.clear();
    activeConversationRef.current = null;
    lastPersistedChatHistoryRef.current = "";
    resetUtteranceGate();
    // Otra conversación: el cuadro de la pantalla en vivo no la sigue.
    liveFrames.reset();
  }, [chat, activeConversationId, deleteConversation, resetUtteranceGate, liveFrames]);

  return {
    handleSendMessage,
    handleEditMessage,
    handleRetryLastTurn,
    handleRateMessage,
    handleTestSpeak,
    handleClearChat,
    handleNewChat,
    handleSelectConversation,
    handleSelectSessionInEditor,
    handleDeleteConversation,
    threadEpoch,
  };
}
