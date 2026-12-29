import { useCallback, useEffect, useRef, useState } from "react";
import AsyncStorage from "@react-native-async-storage/async-storage";
import {
  applyChatTurnEvent,
  ChatNotFound,
  chatToOpen,
  type BotModelCatalog,
  type ChatMessageRecord,
  type ChatSummary,
  type ChatView,
} from "@daimon/core";

import { chatsClient, fetchModelOfPc } from "../bots/client";
import type { ModelChoice } from "../components/ModelPicker";
import { followTurn, NEW_TRACE, traceTurn, wasCut } from "./followTurn";
import { readTurnContext } from "./systemPrompt";
import { repeat } from "../relay/repeat";

/** Qué charla se estaba mirando: la pestaña Daimon vuelve ahí. */
const REMEMBER_KEY = "daimon.mobile.chat";
/** Con qué modelo contesta Daimon en el teléfono: uno para todas las charlas, como en el escritorio. */
const MODEL_KEY = "daimon.mobile.chat.model";
/** Con el host contestando un turno que no lanzó este teléfono, cada cuánto se relee. */
const BUSY_POLL_MS = 3000;

const EMPTY: ChatView = { messages: [], streaming: "" };

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Lo que no frena la charla (recordar cuál era, refrescar la lista) igual se anota: sin rastro no se encuentra. */
function warn(what: string, error: unknown): void {
  console.warn(`Daimon: ${what}:`, messageOf(error));
}

export interface DaimonChat {
  chats: ChatSummary[];
  /** La charla abierta; `null` es una nueva que todavía no se mandó. */
  activeId: string | null;
  view: ChatView;
  /** Está contestando: un turno de acá o uno que el host ya tenía en curso. */
  busy: boolean;
  /** La primera lectura todavía no volvió. */
  loading: boolean;
  error: string | null;
  open: (chatId: string) => void;
  startNew: () => void;
  /**
   * `sent: false` si no salió (charla ocupada, sin conexión): quien escribió recupera su texto y su
   * foto. `reply`, la respuesta guardada (la voz la pide por su id); `null` si el turno falló.
   */
  send: (text: string, image?: string | null) => Promise<{ sent: boolean; reply: ChatMessageRecord | null }>;
  /** Vuelve a contestar el último pedido de la charla abierta (la respuesta de antes se borra). */
  retry: () => Promise<void>;
  /** Detiene la respuesta en curso de la charla abierta: queda lo que alcanzó a escribir. */
  stop: () => Promise<void>;
  /** El 👍 de una respuesta: `true` si quedó guardada en la memoria. */
  remember: (message: ChatMessageRecord) => Promise<boolean>;
  /** El modelo con que contesta, o el de la PC si acá no se eligió, y lo que ofrece el selector (`null` mientras no se sabe). */
  choice: ModelChoice | null;
  catalog: BotModelCatalog | null;
  setChoice: (next: ModelChoice) => void;
  refreshCatalog: () => void;
  refresh: () => Promise<void>;
}

/**
 * La pestaña Daimon: abre la última charla y manda los mensajes al host, que corre el mismo turno
 * del escritorio. La charla nueva se crea recién al mandar el primer mensaje: tocar «Nuevo» y
 * arrepentirse no deja charlas vacías en la lista.
 */
export function useDaimonChat(): DaimonChat {
  const [chats, setChats] = useState<ChatSummary[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [view, setView] = useState<ChatView>(EMPTY);
  /** Las charlas con un turno lanzado desde acá. Por charla: un turno en curso no traba las demás. */
  const [sending, setSending] = useState<ReadonlySet<string>>(() => new Set());
  // Lo mismo, legible al instante: dos toques seguidos no esperan un render y mandarían dos veces.
  const sendingRef = useRef(new Set<string>());
  const creatingRef = useRef(false);
  const [remoteBusy, setRemoteBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const activeRef = useRef<string | null>(null);
  const [choice, setChoiceState] = useState<ModelChoice | null>(null);
  const chosenHere = useRef(false);
  const [catalog, setCatalog] = useState<BotModelCatalog | null>(null);

  const refreshCatalog = useCallback(() => {
    chatsClient
      .fetchModels()
      .then(async (found) => {
        setCatalog(found);
        if (chosenHere.current) return;
        const model = await fetchModelOfPc(found);
        if (!chosenHere.current) setChoiceState({ model, effort: "" });
      })
      .catch((e: unknown) => warn("no se pudieron cargar los modelos", e));
  }, []);

  useEffect(() => {
    AsyncStorage.getItem(MODEL_KEY)
      .then((saved) => {
        if (!saved) return;
        setChoiceState(JSON.parse(saved) as ModelChoice);
        chosenHere.current = true;
      })
      .catch((e: unknown) => warn("no se pudo leer el modelo elegido", e))
      .finally(refreshCatalog);
  }, [refreshCatalog]);

  const setChoice = useCallback((next: ModelChoice) => {
    chosenHere.current = true;
    setChoiceState(next);
    void AsyncStorage.setItem(MODEL_KEY, JSON.stringify(next)).catch((e: unknown) => warn("no se pudo guardar el modelo", e));
  }, []);

  const select = useCallback((chatId: string | null) => {
    activeRef.current = chatId;
    setActiveId(chatId);
    setView(EMPTY);
    setRemoteBusy(false);
    setError(null);
    if (chatId) void AsyncStorage.setItem(REMEMBER_KEY, chatId).catch((e: unknown) => warn("no se pudo recordar la charla", e));
    else void AsyncStorage.removeItem(REMEMBER_KEY).catch((e: unknown) => warn("no se pudo olvidar la charla", e));
  }, []);

  const load = useCallback(async (chatId: string) => {
    try {
      const thread = await chatsClient.fetchChat(chatId);
      if (activeRef.current !== chatId) return;
      setView({ messages: thread.messages, streaming: "" });
      setRemoteBusy(thread.busy);
    } catch (cause) {
      if (activeRef.current !== chatId) return;
      if (cause instanceof ChatNotFound) {
        select(null);
        return;
      }
      setError(messageOf(cause));
    }
  }, [select]);

  const refreshList = useCallback(async () => {
    const list = await chatsClient.fetchChats();
    setChats(list);
    return list;
  }, []);

  const refresh = useCallback(async () => {
    setError(null);
    try {
      const list = await refreshList();
      const remembered =
        activeRef.current ??
        (await AsyncStorage.getItem(REMEMBER_KEY).catch((e: unknown) => {
          warn("no se pudo leer qué charla se miraba", e);
          return null;
        }));
      const target = chatToOpen(list, remembered);
      if (target !== activeRef.current) select(target);
      if (target) await load(target);
    } catch (cause) {
      setError(messageOf(cause));
    } finally {
      setLoading(false);
    }
  }, [load, refreshList, select]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  // Un turno que empezó en otro lado (o antes de abrir la app): se relee hasta que termine.
  const sendingHere = activeId !== null && sending.has(activeId);

  useEffect(() => {
    if (!remoteBusy || sendingHere || !activeId) return;
    return repeat(() => load(activeId), BUSY_POLL_MS);
  }, [activeId, load, remoteBusy, sendingHere]);

  const mark = useCallback((chatId: string, on: boolean) => {
    if (on) sendingRef.current.add(chatId);
    else sendingRef.current.delete(chatId);
    setSending(new Set(sendingRef.current));
  }, []);

  /** Se cortó a mitad de la respuesta: el pedido ya está en la PC, se relee hasta que termine. */
  const follow = useCallback(async (chatId: string, askedId: string): Promise<ChatMessageRecord | null> => {
    if (activeRef.current === chatId) setView((view) => ({ ...view, streaming: "" }));
    const result = await followTurn({ askedId, read: () => chatsClient.fetchChat(chatId) });
    if (result && activeRef.current === chatId) setView({ messages: result.messages, streaming: "" });
    return result?.reply ?? null;
  }, []);

  const open = useCallback(
    (chatId: string) => {
      select(chatId);
      void load(chatId);
    },
    [load, select],
  );

  const startNew = useCallback(() => select(null), [select]);

  const send = useCallback(
    async (text: string, image?: string | null): Promise<{ sent: boolean; reply: ChatMessageRecord | null }> => {
      const said = text.trim();
      const current = activeRef.current;
      if ((!said && !image) || (current ? sendingRef.current.has(current) : creatingRef.current)) {
        return { sent: false, reply: null };
      }
      let reply: ChatMessageRecord | null = null;
      let trace = NEW_TRACE;
      setError(null);
      let target = current;
      try {
        if (!target) {
          creatingRef.current = true;
          try {
            target = (await chatsClient.createChat()).id;
          } finally {
            creatingRef.current = false;
          }
          select(target);
        }
        mark(target, true);
        const chatId = target;
        try {
          await chatsClient.sendMessage(
            chatId,
            said,
            (event) => {
              trace = traceTurn(trace, event);
              if (event.type === "done") reply = event.message;
              if (activeRef.current === chatId) setView((view) => applyChatTurnEvent(view, event));
            },
            { ...(await readTurnContext()), image, model: choice?.model, effort: choice?.effort },
          );
        } catch (cause) {
          if (!wasCut(trace)) throw cause;
        }
        if (wasCut(trace)) reply = await follow(chatId, trace.askedId);
        return { sent: true, reply };
      } catch (cause) {
        // Si ya se mira otra charla, el error no es de ella: queda anotado y no se muestra ahí.
        if (activeRef.current === target) setError(messageOf(cause));
        else warn("no salió un mensaje de otra charla", cause);
        // Lo que la PC ya guardó salió, aunque la respuesta no haya llegado: no vuelve a la caja.
        return { sent: trace.askedId !== null, reply: null };
      } finally {
        if (target) mark(target, false);
        void refreshList().catch((e: unknown) => warn("no se pudo refrescar la lista de charlas", e));
      }
    },
    [choice, follow, mark, refreshList, select],
  );

  const retry = useCallback(async () => {
    const chatId = activeRef.current;
    if (!chatId || sendingRef.current.has(chatId)) return;
    setError(null);
    mark(chatId, true);
    let trace = NEW_TRACE;
    try {
      try {
        await chatsClient.retry(
          chatId,
          (event) => {
            trace = traceTurn(trace, event);
            if (activeRef.current === chatId) setView((view) => applyChatTurnEvent(view, event));
          },
          { ...(await readTurnContext()), model: choice?.model, effort: choice?.effort },
        );
      } catch (cause) {
        if (!wasCut(trace)) throw cause;
      }
      if (wasCut(trace)) await follow(chatId, trace.askedId);
    } catch (cause) {
      if (activeRef.current === chatId) setError(messageOf(cause));
      else warn("no salió el reintento de otra charla", cause);
    } finally {
      mark(chatId, false);
    }
  }, [choice, follow, mark]);

  const stop = useCallback(async () => {
    const chatId = activeRef.current;
    if (!chatId) return;
    try {
      await chatsClient.stop(chatId);
    } catch (cause) {
      if (activeRef.current === chatId) setError(messageOf(cause));
    }
  }, []);

  const remember = useCallback(
    (message: ChatMessageRecord) => chatsClient.remember(message.chat_id, message.id),
    [],
  );

  return {
    chats,
    retry,
    stop,
    remember,
    activeId,
    view,
    busy: sendingHere || remoteBusy,
    loading,
    error,
    open,
    startNew,
    send,
    refresh,
    choice,
    catalog,
    setChoice,
    refreshCatalog,
  };
}
