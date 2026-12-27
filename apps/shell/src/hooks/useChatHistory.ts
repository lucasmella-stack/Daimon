import { useCallback, useEffect, useRef, useState } from 'react';
import type {
  Conversation,
  ConversationColorId,
  ConversationIconId,
  ConversationMessage,
} from '@daimon/core';

import { getActiveProject } from '../app/chat/activeProject';
import { normalizePrivate, withoutImages } from '../app/chat/messages';
import { loadFromStorage, saveToStorage } from '../app/storage';

export const STORAGE_KEY = 'daimon.chat.conversations';
const MAX_CONVERSATIONS = 100;
const DEFAULT_CONVERSATION_ICON: ConversationIconId = 'message';
const DEFAULT_CONVERSATION_COLOR: ConversationColorId = 'slate';

function sortConversations(conversations: Conversation[]): Conversation[] {
  return [...conversations].sort((a, b) => {
    if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
    return b.updatedAt - a.updatedAt;
  });
}

function capConversations(conversations: Conversation[]): Conversation[] {
  const ordered = sortConversations(conversations);
  const pinned = ordered.filter(c => c.pinned);
  const unpinned = ordered.filter(c => !c.pinned).slice(0, Math.max(0, MAX_CONVERSATIONS - pinned.length));
  return [...pinned, ...unpinned];
}

function isConversation(value: unknown): value is Conversation {
  if (!value || typeof value !== 'object') return false;
  const candidate = value as Partial<Conversation>;
  return (
    typeof candidate.id === 'string'
    && typeof candidate.title === 'string'
    && typeof candidate.createdAt === 'number'
    && typeof candidate.updatedAt === 'number'
    && typeof candidate.pinned === 'boolean'
    && Array.isArray(candidate.messages)
  );
}

function normalizeConversation(conversation: Conversation): Conversation {
  return {
    ...conversation,
    icon: conversation.icon ?? DEFAULT_CONVERSATION_ICON,
    color: conversation.color ?? DEFAULT_CONVERSATION_COLOR,
    projectId: typeof conversation.projectId === 'string' ? conversation.projectId : null,
    messages: conversation.messages.map(withoutImages).map(normalizePrivate),
  };
}

function createConversationId(): string {
  return globalThis.crypto?.randomUUID?.() ?? `conv-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

function messageText(message: ConversationMessage): string {
  if (typeof message.content === 'string') return message.content;
  return message.content
    .filter(part => part.type === 'text')
    .map(part => part.text ?? '')
    .join(' ');
}

/** Hasta cuántas letras una pregunta suelta es un saludo o una prueba («hola», «jhjh»). */
const THROWAWAY_CHARS = 20;

/**
 * Un chat de usar y tirar: una sola pregunta corta y a lo sumo su respuesta, sin fijar y fuera de
 * un proyecto. Recientes se llenaba de «hola», «jhjh» y «hols» (experimento del 16/11), y Lucas
 * pidió que no se guarden: se van al dejarlos y al abrir la app.
 */
export function isThrowawayConversation(conversation: Conversation): boolean {
  if (conversation.pinned || conversation.projectId) return false;
  const asked = conversation.messages.filter(message => message.role === 'user');
  if (asked.length !== 1 || conversation.messages.length > 2) return false;
  return messageText(asked[0]!).trim().length <= THROWAWAY_CHARS;
}

/** Load conversations from localStorage. Returns empty array on error or first run. */
function loadConversations(): { conversations: Conversation[]; hadImages: boolean; dropped: boolean } {
  const parsed = loadFromStorage<unknown>(STORAGE_KEY, []);
  if (!Array.isArray(parsed)) return { conversations: [], hadImages: false, dropped: false };
  const valid = parsed.filter(isConversation).map(normalizeConversation);
  const kept = valid.filter(conversation => !isThrowawayConversation(conversation));
  return {
    conversations: capConversations(kept),
    hadImages: JSON.stringify(parsed).includes('"image_url"'),
    dropped: kept.length !== valid.length,
  };
}

/** Persist conversations to localStorage. Silently fails on quota errors. */
function saveConversations(conversations: Conversation[]): void {
  saveToStorage(STORAGE_KEY, capConversations(conversations));
}

/** Auto-generate a title from the first user message. */
function autoTitle(messages: ConversationMessage[]): string {
  const firstUser = messages.find(m => m.role === 'user');
  if (!firstUser) return 'Nueva conversación';
  const text = messageText(firstUser).trim();
  if (!text) return 'Nueva conversación';
  // Truncate to ~50 chars at word boundary
  if (text.length <= 50) return text;
  const truncated = text.slice(0, 50);
  const lastSpace = truncated.lastIndexOf(' ');
  return (lastSpace > 20 ? truncated.slice(0, lastSpace) : truncated) + '…';
}

export interface UseChatHistoryResult {
  /** All saved conversations, pinned first then by updatedAt desc. */
  conversations: Conversation[];
  /** ID of the currently active conversation (null = new unsaved session). */
  activeConversationId: string | null;
  /** The active conversation object, or null. */
  activeConversation: Conversation | null;

  /** Create a new conversation and set it active. Returns its id. */
  createConversation: () => string;
  /** Leave the current conversation and prepare an empty unsaved session. */
  startNewConversation: () => void;
  /** Switch to an existing conversation by id. */
  switchTo: (id: string) => void;
  /** Delete a conversation by id. */
  deleteConversation: (id: string) => void;
  /** Toggle the pinned state of a conversation. */
  togglePin: (id: string) => void;
  /** Rename a conversation. */
  renameConversation: (id: string, title: string) => void;
  /** Update visual metadata shown in the sidebar. */
  updateConversationAppearance: (
    id: string,
    appearance: { icon?: ConversationIconId; color?: ConversationColorId },
  ) => void;

  /** Save (or update) a conversation from a live message list. */
  saveConversation: (id: string, messages: ConversationMessage[]) => void;
  /** Suma charlas recuperadas del host. Las que ya están en esta ventana ganan. */
  restoreConversations: (recovered: readonly unknown[]) => void;
  /** Get messages for a conversation, or empty array if not found. */
  getMessages: (id: string) => ConversationMessage[];
}

/**
 * Manages multiple chat conversations with localStorage persistence.
 * Follows the capped-list pattern from useAutomations.ts.
 */
export function useChatHistory(onDeleted?: (id: string) => void): UseChatHistoryResult {
  const [loaded] = useState(loadConversations);
  const [conversations, setConversations] = useState<Conversation[]>(loaded.conversations);
  // Si había imágenes guardadas (de antes del arreglo), se reescribe ya limpio:
  // así el localStorage recupera el espacio sin esperar al próximo cambio.
  // Lo mismo con los chats de usar y tirar que quedaron de antes.
  useEffect(() => {
    if (loaded.hadImages || loaded.dropped) saveConversations(loaded.conversations);
  }, [loaded]);
  const [activeConversationId, setActiveConversationId] = useState<string | null>(null);
  const activeRef = useRef<string | null>(null);
  activeRef.current = activeConversationId;

  const persist = useCallback((recipe: (current: Conversation[]) => Conversation[]) => {
    setConversations((current) => {
      const next = capConversations(recipe(current));
      saveConversations(next);
      return next;
    });
  }, []);

  /** Al dejar un chat de usar y tirar, no queda en Recientes. */
  const leave = useCallback((next: string | null) => {
    const left = activeRef.current;
    if (left && left !== next) {
      persist(current => current.filter(c => c.id !== left || !isThrowawayConversation(c)));
    }
    setActiveConversationId(next);
  }, [persist]);

  const createConversation = useCallback((): string => {
    const now = Date.now();
    const id = createConversationId();
    const conv: Conversation = {
      id,
      title: 'Nueva conversación',
      createdAt: now,
      updatedAt: now,
      pinned: false,
      icon: DEFAULT_CONVERSATION_ICON,
      color: DEFAULT_CONVERSATION_COLOR,
      messages: [],
    };
    persist(current => [conv, ...current.filter(c => c.id !== id)]);
    leave(id);
    return id;
  }, [persist, leave]);

  const startNewConversation = useCallback(() => {
    leave(null);
  }, [leave]);

  const switchTo = useCallback((id: string) => {
    leave(id);
  }, [leave]);

  const deleteConversation = useCallback((id: string) => {
    persist(current => current.filter(c => c.id !== id));
    setActiveConversationId(current => current === id ? null : current);
    onDeleted?.(id);
  }, [persist, onDeleted]);

  const restoreConversations = useCallback((recovered: readonly unknown[]) => {
    const valid = recovered.filter(isConversation).map(normalizeConversation);
    persist((current) => {
      const here = new Set(current.map(c => c.id));
      return [...current, ...valid.filter(c => !here.has(c.id) && !isThrowawayConversation(c))];
    });
  }, [persist]);

  const togglePin = useCallback((id: string) => {
    persist(current =>
      current.map(c =>
        c.id === id ? { ...c, pinned: !c.pinned, updatedAt: Date.now() } : c,
      ),
    );
  }, [persist]);

  const renameConversation = useCallback((id: string, title: string) => {
    persist(current =>
      current.map(c =>
        c.id === id ? { ...c, title: title.trim() || c.title, updatedAt: Date.now() } : c,
      ),
    );
  }, [persist]);

  const saveConversation = useCallback((id: string, live: ConversationMessage[]) => {
    if (live.length === 0) return;
    // Una imagen en el estado vuelve al pedido con getMessages → loadHistory y
    // se reenvía en cada turno: se limpia al entrar, no sólo al escribir.
    const messages = live.map(withoutImages);
    const now = Date.now();
    persist((current) => {
      const existing = current.find(c => c.id === id);
      if (!existing) {
        const conv: Conversation = {
          id,
          title: autoTitle(messages),
          createdAt: now,
          updatedAt: now,
          pinned: false,
          icon: DEFAULT_CONVERSATION_ICON,
          color: DEFAULT_CONVERSATION_COLOR,
          projectId: getActiveProject()?.id ?? null,
          messages,
        };
        return [conv, ...current];
      }

      const title = existing.title === 'Nueva conversación' && messages.length > 0
        ? autoTitle(messages)
        : existing.title;
      return current.map(c =>
        c.id === id ? { ...c, messages, title, updatedAt: now, projectId: getActiveProject()?.id ?? null } : c,
      );
    });
  }, [persist]);

  const updateConversationAppearance = useCallback((
    id: string,
    appearance: { icon?: ConversationIconId; color?: ConversationColorId },
  ) => {
    persist(current =>
      current.map(c =>
        c.id === id ? { ...c, ...appearance } : c,
      ),
    );
  }, [persist]);

  const getMessages = useCallback((id: string): ConversationMessage[] => {
    return conversations.find(c => c.id === id)?.messages ?? [];
  }, [conversations]);

  const activeConversation = activeConversationId
    ? conversations.find(c => c.id === activeConversationId) ?? null
    : null;

  return {
    conversations,
    activeConversationId,
    activeConversation,
    createConversation,
    startNewConversation,
    switchTo,
    deleteConversation,
    togglePin,
    renameConversation,
    updateConversationAppearance,
    saveConversation,
    restoreConversations,
    getMessages,
  };
}
