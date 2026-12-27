import { useCallback, useEffect, useState } from "react";
import AsyncStorage from "@react-native-async-storage/async-storage";
import type { CodeRunState, CodeSession } from "@daimon/core";

/** Fijada desde la PC o desde acá: el host lo guarda en los metadatos de la sesión. */
export function isPinned(session: CodeSession): boolean {
  return session.metadata?.pinned === true;
}

/** Las fijadas arriba, como en la barra del Editor; el resto, en el orden en que venía. */
export function pinnedFirst(sessions: CodeSession[]): CodeSession[] {
  return [...sessions.filter(isPinned), ...sessions.filter((session) => !isPinned(session))];
}

/**
 * En qué anda una sesión, para el ícono de su fila (el `SessionStatusIcon` del escritorio): lo que
 * pide algo de la persona gana —espera su aprobación, falló—; después trabajando y en pausa.
 */
export type SessionStatus = "approval" | "failed" | "working" | "paused";

export function sessionStatus(state: CodeRunState | undefined): SessionStatus | null {
  if (state === "waiting") return "approval";
  if (state === "failed" || state === "working" || state === "paused") return state;
  return null;
}

const KEY = "daimon.mobile.collapsedRepos";

/** Los repos plegados que se guardaron, si lo guardado es una lista de rutas. */
export function parseCollapsedRepos(raw: string | null): string[] {
  try {
    const value: unknown = JSON.parse(raw ?? "[]");
    return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
  } catch {
    return [];
  }
}

export function toggleRepo(collapsed: string[], workspace: string): string[] {
  return collapsed.includes(workspace) ? collapsed.filter((item) => item !== workspace) : [...collapsed, workspace];
}

// En memoria para toda la app: abrir el panel otra vez muestra los repos como quedaron, sin parpadeo.
let remembered: string[] = [];
let loaded = false;

/** Los repos plegados de la lista del Editor, recordados también al cerrar la app. */
export function useCollapsedRepos(): [string[], (workspace: string) => void] {
  const [collapsed, setCollapsed] = useState(remembered);

  useEffect(() => {
    if (loaded) return;
    let alive = true;
    AsyncStorage.getItem(KEY)
      .then((raw) => {
        loaded = true;
        remembered = parseCollapsedRepos(raw);
        if (alive) setCollapsed(remembered);
      })
      .catch((cause: unknown) => console.warn("Daimon: no se pudo leer los repos plegados:", cause));
    return () => {
      alive = false;
    };
  }, []);

  const toggle = useCallback((workspace: string) => {
    remembered = toggleRepo(remembered, workspace);
    setCollapsed(remembered);
    AsyncStorage.setItem(KEY, JSON.stringify(remembered)).catch((cause: unknown) =>
      console.warn("Daimon: no se pudo guardar los repos plegados:", cause),
    );
  }, []);

  return [collapsed, toggle];
}
