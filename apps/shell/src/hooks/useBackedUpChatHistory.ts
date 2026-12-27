import { useCallback, useEffect, useRef } from 'react';
import type { Conversation } from '@daimon/core';

import { hostHeaders, jsonHostHeaders } from '../app/http';
import { logger } from '../app/logger';
import { loadFromStorage, saveToStorage } from '../app/storage';
import { LOCAL_HOST_BASE_URL } from '../voice/endpoints';
import { STORAGE_KEY, isThrowawayConversation, useChatHistory, type UseChatHistoryResult } from './useChatHistory';

const URL = `${LOCAL_HOST_BASE_URL}/v1/desktop-chats`;
/** Mientras contesta, la charla cambia seguido: se copia cuando se queda quieta. */
export const SAVE_DELAY_MS = 2_000;
/** El host puede tardar en levantar, o estar apagado: se insiste sin molestar. */
export const RETRY_MS = 10_000;
/** Lo que quedó por hacer sobrevive a cerrar la app: borrados sin avisar y una recuperación a medias. */
const PENDING_KEY = 'daimon.chat.backup';

interface Pending {
  deleted: string[];
  restore: boolean;
}

/** Ventana sin charlas guardadas (primera vez, datos borrados) o con lo guardado roto. */
function nothingStored(): boolean {
  return !Array.isArray(loadFromStorage<unknown>(STORAGE_KEY, null));
}

function loadPending(): Pending {
  const saved = loadFromStorage<Partial<Pending> | null>(PENDING_KEY, null);
  return { deleted: Array.isArray(saved?.deleted) ? saved.deleted : [], restore: saved?.restore === true || nothingStored() };
}

const worthKeeping = (chat: Conversation) => chat.messages.length > 0 && !isThrowawayConversation(chat);

/** Una respuesta que rechaza ESA charla: insistir no la arregla y trabaría a las demás. */
class Rejected extends Error {}

async function call(path: string, init: RequestInit = {}): Promise<Response> {
  const response = await fetch(`${URL}${path}`, { ...init, signal: AbortSignal.timeout(20_000) });
  if (response.status === 413 || response.status === 422) throw new Rejected(`HTTP ${response.status}`);
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return response;
}

/**
 * `useChatHistory` con una copia de cada charla en el host. La ventana sigue mandando: el host sólo
 * recibe, y devuelve lo suyo cuando la ventana arranca sin nada guardado.
 */
export function useBackedUpChatHistory(): UseChatHistoryResult {
  const pending = useRef<Pending>(null as unknown as Pending);
  // En el primer render, antes de que nada escriba en el almacenamiento.
  pending.current ??= loadPending();
  const poke = useRef<(delay: number) => void>(() => {});

  const forget = useCallback((id: string) => {
    const { deleted, restore } = pending.current;
    pending.current = { deleted: [...new Set([...deleted, id])], restore };
    saveToStorage(PENDING_KEY, pending.current);
    poke.current(0);
  }, []);

  const history = useChatHistory(forget);
  const { conversations, restoreConversations } = history;
  const latest = useRef(conversations);
  latest.current = conversations;

  useEffect(() => {
    let stopped = false;
    let running = false;
    let again = false;
    /** Hay algo para hacer ya (arranque, borrado): un cambio en una charla no lo posterga. */
    let urgent = false;
    let timer: number | undefined;
    /** De cuándo es la copia del host; `null` hasta preguntarle. */
    let copied: Map<string, Conversation | number> | null = null;

    const settle = (change: Partial<Pending>) => {
      pending.current = { ...pending.current, ...change };
      saveToStorage(PENDING_KEY, pending.current);
    };

    const sync = async () => {
      for (const id of pending.current.deleted) {
        await call(`/${encodeURIComponent(id)}`, { method: 'DELETE', headers: hostHeaders() });
        copied?.delete(id);
        settle({ deleted: pending.current.deleted.filter((other) => other !== id) });
      }
      if (pending.current.restore) {
        const body = (await (await call('', { headers: hostHeaders() })).json()) as { chats: unknown[] };
        if (stopped) return;
        restoreConversations(body.chats);
        settle({ restore: false });
      }
      if (copied === null) {
        const body = (await (await call('/index', { headers: hostHeaders() })).json()) as { updated: Record<string, number> };
        copied = new Map(Object.entries(body.updated));
      }
      for (const chat of latest.current) {
        const copy = copied.get(chat.id);
        if (stopped || copy === chat || copy === chat.updatedAt || !worthKeeping(chat)) continue;
        // Borrada mientras se copiaban las anteriores.
        if (pending.current.deleted.includes(chat.id)) continue;
        try {
          await call(`/${encodeURIComponent(chat.id)}`, { method: 'PUT', headers: jsonHostHeaders(), body: JSON.stringify(chat) });
        } catch (error) {
          if (!(error instanceof Rejected)) throw error;
          logger.warn(`El host no aceptó la copia de una charla: ${error.message}`);
        }
        copied.set(chat.id, chat);
      }
    };

    const schedule = (delay: number) => {
      if (stopped) return;
      if (running) {
        again = true;
        return;
      }
      if (urgent && delay > 0) return;
      urgent = delay === 0;
      window.clearTimeout(timer);
      timer = window.setTimeout(() => void run(), delay);
    };

    const run = async () => {
      running = true;
      urgent = false;
      let retry = false;
      try {
        await sync();
      } catch {
        // Host apagado o reiniciándose: la ventana tiene todo, se vuelve a intentar.
        retry = true;
      }
      running = false;
      if (retry) schedule(RETRY_MS);
      else if (again) schedule(SAVE_DELAY_MS);
      again = false;
    };

    poke.current = schedule;
    if (pending.current.restore) saveToStorage(PENDING_KEY, pending.current);
    schedule(0);
    return () => {
      stopped = true;
      window.clearTimeout(timer);
      poke.current = () => {};
    };
  }, [restoreConversations]);

  useEffect(() => {
    poke.current(SAVE_DELAY_MS);
  }, [conversations]);

  return history;
}
