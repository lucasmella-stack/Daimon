import { sortSessions } from '../sessionOrder';
import type { AgentSessionSummary } from '@daimon/core';

/** Un repositorio con sus sesiones, tal como se dibuja en el panel de código. */
export interface RepoGroup {
  /** Workspace canónico del repo: lo que se manda al crear una sesión nueva acá. */
  workspace: string;
  name: string;
  sessions: AgentSessionSummary[];
  archived: AgentSessionSummary[];
}

interface GroupOptions {
  /** Ruta absoluta de la instalación de Daimon, si se conoce (su propio checkout). */
  installRoot?: string;
  /** Cómo se llama ese checkout en el panel. */
  mainRepoName: string;
  /** Proyecto abierto en el editor: aparece aunque no tenga sesiones, y va primero. */
  editorWorkspace?: string;
}

function normalize(workspace: string): string {
  return workspace.replace(/\\/g, '/').replace(/\/+$/, '');
}

/** Nombre corto de un workspace: el último tramo, sin el prefijo `repos/`. */
export function repoLabel(workspace: string): string {
  const clean = normalize(workspace).replace(/^repos\//, '');
  return clean.split('/').at(-1) ?? '';
}

/**
 * Si un workspace es una ruta de repositorio o no.
 *
 * El editor guarda el id de una carpeta abierta con File System Access como
 * `local:<uuid>`: eso NO es una ruta y no puede convertirse en un grupo del
 * panel. Antes lo hacía, y como `EditorPanel` resetea el workspace mientras
 * restaura desde IndexedDB, la fila aparecía y se borraba sola.
 */
export function isRepoWorkspace(workspace: string): boolean {
  return !workspace.trim().startsWith('local:');
}

/**
 * A qué repositorio pertenece un workspace.
 *
 * Los worktrees de las ejecuciones del equipo y las fuentes de prueba viven
 * bajo `.daimon-runtime/`: son trabajo SOBRE la instalación, no repositorios
 * aparte. Tratarlos como tales llenaba el panel de títulos como
 * `DAIMON CORREG MULTIPLY PARA QUE...`, uno por ejecución vieja.
 */
function repoOf(workspace: string, options: GroupOptions): { workspace: string; name: string } {
  const clean = normalize(workspace);
  const install = normalize(options.installRoot ?? '');
  const main = { workspace: '.', name: options.mainRepoName };

  if (!clean || clean === '.' || clean === install) return main;
  if (clean.startsWith('.daimon-runtime/') || (install && clean.startsWith(`${install}/.daimon-runtime/`))) return main;

  if (clean.startsWith('repos/')) {
    const [, name] = clean.split('/');
    return name ? { workspace: `repos/${name}`, name } : main;
  }
  // Una carpeta cualquiera del ordenador (modo Work): es su propio repo.
  return { workspace: clean, name: repoLabel(clean) };
}

function lastActivity(sessions: AgentSessionSummary[]): number {
  return sessions.reduce((latest, session) => Math.max(latest, session.updatedAt ?? 0), 0);
}

/** Agrupa las sesiones por repositorio, listas para dibujar. */
export function groupSessionsByRepo(
  sessions: AgentSessionSummary[],
  options: GroupOptions,
): RepoGroup[] {
  const groups = new Map<string, RepoGroup>();

  const ensure = (workspace: string, name: string): RepoGroup => {
    const existing = groups.get(workspace);
    if (existing) return existing;
    const created: RepoGroup = { workspace, name, sessions: [], archived: [] };
    groups.set(workspace, created);
    return created;
  };

  const editor = options.editorWorkspace?.trim();
  const editorRepo = editor && isRepoWorkspace(editor) ? repoOf(editor, options) : null;
  if (editorRepo) ensure(editorRepo.workspace, editorRepo.name);

  for (const session of sessions) {
    const workspace = session.workspace ?? '';
    if (!isRepoWorkspace(workspace)) continue;
    const repo = repoOf(workspace, options);
    const group = ensure(repo.workspace, repo.name);
    (session.archived ? group.archived : group.sessions).push(session);
  }

  for (const group of groups.values()) {
    // Fijadas arriba; dentro de cada mitad, el orden a mano y después la fecha.
    group.sessions = sortSessions(group.sessions);
  }

  return [...groups.values()].sort((a, b) => {
    if (editorRepo) {
      if (a.workspace === editorRepo.workspace) return -1;
      if (b.workspace === editorRepo.workspace) return 1;
    }
    return lastActivity(b.sessions) - lastActivity(a.sessions);
  });
}
