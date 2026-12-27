import { quotePwsh } from './hostCommands';

/** Pure git output/URL helpers for the SCM view (host runs the commands). */

/** Clean branch names from `git branch --format=%(refname:short)` output. */
export function parseBranches(stdout: string): string[] {
  const seen = new Set<string>();
  for (const raw of stdout.split('\n')) {
    const name = raw.trim().replace(/^\*\s*/, '');
    if (!name || name.includes('HEAD')) continue;
    seen.add(name);
  }
  return [...seen];
}

/**
 * La URL sin el `usuario:token@` de un remoto (https, ssh://…). Un PAT guardado en
 * el remoto salía en el link de la PR y en la salida del panel Git.
 */
export function withoutCredentials(url: string): string {
  return url.replace(/^([a-z][\w+.-]*:\/\/)[^/@\s]+@/i, '$1');
}

/** Normalize a remote (ssh or https, with or without .git) to its web URL. */
export function repoWebUrl(remoteUrl: string): string | null {
  const trimmed = withoutCredentials(remoteUrl.trim());
  if (!trimmed) return null;

  const ssh = trimmed.match(/^git@([^:]+):(.+?)(?:\.git)?$/);
  if (ssh) return `https://${ssh[1]}/${ssh[2]}`;

  const https = trimmed.match(/^https?:\/\/(.+?)(?:\.git)?\/?$/);
  if (https) return `https://${https[1]}`;

  return null;
}

/** GitHub-style compare URL to open a PR for a branch. */
export function compareUrl(remoteUrl: string, branch: string): string | null {
  const web = repoWebUrl(remoteUrl);
  if (!web) return null;
  return `${web}/compare/${encodeURIComponent(branch)}?expand=1`;
}

export interface SyncCounts {
  /** Commits the upstream has that we don't. */
  behind: number;
  /** Local commits not pushed yet (salientes). */
  ahead: number;
}

/** Parse `git rev-list --left-right --count upstream...HEAD` ("behind<TAB>ahead"). */
export function parseAheadBehind(stdout: string): SyncCounts | null {
  const match = stdout.trim().match(/^(\d+)\s+(\d+)$/);
  if (!match) return null;
  return { behind: Number(match[1]), ahead: Number(match[2]) };
}


/** Folder name a `git clone` would create for this URL. */
export function repoNameFromUrl(cloneUrl: string): string | null {
  const last = cloneUrl
    .trim()
    .replace(/\/+$/, '')
    .split(/[/:]/)
    .pop();
  if (!last) return null;
  const name = last.replace(/\.git$/, '').trim();
  // `.` y `..` no son carpetas nuevas: `repos/..` es la instalación.
  return /^(?!\.\.?$)[\w.-]+$/.test(name) ? name : null;
}

/** https://, ssh:// o git@host:ruta. Nada que git lea como opción (`-…`), ni file://, ext:: o rutas locales. */
const CLONE_URL = /^(?:https:\/\/|ssh:\/\/|git@[\w.-]+:)[^\s]+$/;

/**
 * El comando para clonar lo que la persona pegó en "Clonar repo" y la carpeta
 * que crea (`repos/<name>`), o `null` si no
 * es una URL de repo. Lo pegado iba directo a `git clone <url>`: con
 * `--config=core.fsmonitor=<cmd>` entraba como opción y el primer `git status`
 * del clon corría el comando. `--` corta las opciones aunque la validación falle.
 */
export function cloneCommand(url: string): { command: string; name: string } | null {
  const clean = url.trim();
  if (!CLONE_URL.test(clean)) return null;
  const name = repoNameFromUrl(clean);
  if (!name) return null;
  return { command: `git clone -- ${quotePwsh(clean)} ${quotePwsh(`repos/${name}`)}`, name };
}
