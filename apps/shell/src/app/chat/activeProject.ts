import { useSyncExternalStore } from 'react';

/** The document project the chat asks its questions to. Module state: one per app. */
export interface ActiveProject {
  id: string;
  name: string;
}

let active: ActiveProject | null = null;
const listeners = new Set<() => void>();

export function getActiveProject(): ActiveProject | null {
  return active;
}

export function setActiveProject(project: ActiveProject | null): void {
  active = project;
  listeners.forEach((listener) => listener());
}

export function subscribeActiveProject(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useActiveProject(): ActiveProject | null {
  return useSyncExternalStore(subscribeActiveProject, getActiveProject, getActiveProject);
}

const names = new Map<string, string>();

/** Remembers project names as the host reports them, so a saved conversation
 * that only kept the id can still show a readable name. */
export function rememberProjectNames(options: ActiveProject[]): void {
  options.forEach((p) => names.set(p.id, p.name));
}

/** Known name for a project id, or the id itself if the list hasn't loaded it yet. */
export function projectNameOf(id: string): string {
  return names.get(id) ?? id;
}
