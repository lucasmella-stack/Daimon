import { useEffect, useSyncExternalStore } from 'react';

import { messageOf } from './errorText';
import { notify } from './notify';
import {
  deleteProjectConversation,
  listProjectConversations,
  type ProjectConversation,
} from './projectsApi';
import { logger } from './logger';

/**
 * Los chats de Proyectos para Recientes, y qué chat debe abrir la vista de
 * Proyectos. Estado de módulo, como el proyecto activo del chat: la barra
 * lateral (escritorio y cajón del móvil) y la vista lo comparten sin pasar
 * props por toda la app.
 */
export interface ProjectChatTarget {
  projectId: string;
  /** null: un chat nuevo en ese proyecto. */
  conversationId: string | null;
  /** Cambia en cada petición, para reabrir el mismo chat si se pide otra vez. */
  request: number;
}

interface State {
  conversations: ProjectConversation[];
  /** El chat abierto en Proyectos ahora mismo, para resaltarlo en Recientes. */
  open: { projectId: string; conversationId: string | null } | null;
  target: ProjectChatTarget | null;
}

let state: State = { conversations: [], open: null, target: null };
let requests = 0;
let loading: Promise<void> | null = null;
const listeners = new Set<() => void>();

function set(change: Partial<State>): void {
  state = { ...state, ...change };
  listeners.forEach((listener) => listener());
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

const getState = () => state;

/** El chat que Recientes pidió abrir y la vista aún no atendió. */
export function useProjectChatTarget(): ProjectChatTarget | null {
  return useSyncExternalStore(subscribe, () => state.target, () => state.target);
}

export function clearProjectChatTarget(): void {
  if (state.target) set({ target: null });
}

/** Vuelve a pedir la lista al host. Sin host (o sin el módulo de Proyectos), la deja como está. */
export function refreshProjectConversations(): Promise<void> {
  loading ??= listProjectConversations()
    .then(({ conversations }) => set({ conversations }))
    .catch((cause: unknown) => logger.warn('No se pudieron leer los chats de los proyectos:', cause))
    .finally(() => { loading = null; });
  return loading;
}

/** Pide a la vista de Proyectos que abra ese chat (o uno nuevo con `conversationId` null). */
export function openProjectChat(projectId: string, conversationId: string | null): void {
  requests += 1;
  set({ target: { projectId, conversationId, request: requests } });
}

/** La vista avisa de qué chat tiene delante. */
export function setOpenProjectChat(open: State['open']): void {
  if (open?.projectId === state.open?.projectId && open?.conversationId === state.open?.conversationId) return;
  set({ open });
}

export async function removeProjectConversation(projectId: string, conversationId: string): Promise<void> {
  const removed = state.conversations.find((c) => c.id === conversationId);
  set({ conversations: state.conversations.filter((c) => c.id !== conversationId) });
  const wasOpen = state.open?.conversationId === conversationId;
  if (wasOpen) openProjectChat(projectId, null);
  const leftAt = requests;
  try {
    await deleteProjectConversation(projectId, conversationId);
  } catch (cause) {
    // Con el host caído la lista tampoco se puede volver a pedir: el chat se repone acá.
    if (removed && !state.conversations.some((c) => c.id === conversationId)) {
      set({ conversations: [...state.conversations, removed] });
    }
    // Sólo si no abrió otro mientras tanto.
    if (wasOpen && requests === leftAt) openProjectChat(projectId, conversationId);
    notify(messageOf(cause, 'No se pudo eliminar el chat: el host no respondió'), 'error');
  } finally {
    void refreshProjectConversations();
  }
}

export function useProjectConversations(enabled = true): State {
  useEffect(() => {
    if (enabled) void refreshProjectConversations();
  }, [enabled]);
  return useSyncExternalStore(subscribe, getState, getState);
}

/** Sólo para tests: vuelve al estado inicial. */
export function resetProjectConversationsForTests(): void {
  state = { conversations: [], open: null, target: null };
  requests = 0;
  loading = null;
}
