import { fetchJson } from './http';
import { LOCAL_HOST_BASE_URL } from '../voice/endpoints';

export interface HostCommandResult {
  stdout: string;
  stderr: string;
  exitCode: number;
}

/** One-shot command on the host (PowerShell, cwd = daimon root). */
/** `cwd`: la carpeta donde corre (relativa a la raíz de Daimon o absoluta); vacía, la raíz. */
export async function runHostCommand(command: string, cwd?: string): Promise<HostCommandResult> {
  const data = await fetchJson<{ stdout?: string; stderr?: string; exit_code?: number }>(
    `${LOCAL_HOST_BASE_URL}/v1/editor/terminal`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(cwd?.trim() ? { command, cwd } : { command }),
      fallbackError: 'Host terminal request failed',
    },
  );
  return {
    stdout: data.stdout ?? '',
    stderr: data.stderr ?? '',
    exitCode: data.exit_code ?? -1,
  };
}

/**
 * Single-quote a value for PowerShell so user input never breaks the command.
 *
 * PowerShell no sólo cierra un string con `'`: también con las comillas
 * tipográficas ‘ ’ ‚ ‛ (U+2018–U+201B), y git las acepta en nombres de rama.
 * Escapar sólo la recta dejaba que una rama `x’; comando; ’` ejecutara lo de
 * adentro al hacer checkout desde el grafo (reproducido con pwsh el 25/9).
 * Dentro de un string simple, cualquiera de ellas duplicada es una literal.
 */
export function quotePwsh(value: string): string {
  return `'${value.replace(/['\u2018-\u201B]/g, (quote) => quote + quote)}'`;
}

/**
 * Single-quote a value for POSIX sh. Una comilla simple se cierra, se escapa
 * con backslash y se vuelve a abrir (`'\''`), la única forma de meterla dentro
 * de comillas simples sin romper el argumento.
 */
export function quotePosix(value: string): string {
  return `'${value.replace(/'/g, "'\\''")}'`;
}

/**
 * ¿El host corre sobre Windows? El shell no puede mandar `mkdir`/`mv`/`rm`
 * POSIX a un host Windows ni los cmdlets al revés, así que la plataforma sale
 * de la raíz de instalación (`GET /v1/editor/workspace`). Sin raíz (el host
 * todavía no respondió) se adivina por `navigator.platform` para no asumir
 * POSIX en una máquina Windows durante ese hueco.
 */
export function isWindowsRoot(root: string): boolean {
  if (root) return /^[A-Za-z]:[\\/]/.test(root) || root.startsWith('\\\\');
  return typeof navigator !== 'undefined' && navigator.platform.startsWith('Win');
}

/** Crear carpeta (y padres): cmdlet de PowerShell o `mkdir -p` POSIX. */
export function mkdirCommand(path: string, windows: boolean): string {
  return windows
    ? `New-Item -ItemType Directory -Force -Path ${quotePwsh(path)} | Out-Null`
    : `mkdir -p -- ${quotePosix(path)}`;
}

/** Renombrar/mover: `Move-Item` en Windows, `mv --` en POSIX. */
export function moveCommand(from: string, to: string, windows: boolean): string {
  return windows
    ? `Move-Item -Path ${quotePwsh(from)} -Destination ${quotePwsh(to)}`
    : `mv -- ${quotePosix(from)} ${quotePosix(to)}`;
}

/** Borrar recursivo: `Remove-Item -Recurse -Force` en Windows, `rm -rf --` en POSIX. */
export function removeCommand(path: string, windows: boolean): string {
  return windows
    ? `Remove-Item -Recurse -Force -Path ${quotePwsh(path)}`
    : `rm -rf -- ${quotePosix(path)}`;
}

export interface GitChange {
  /** Porcelain XY code, e.g. " M", "??", "A ". */
  code: string;
  path: string;
  label: string;
}

function gitChangeLabel(code: string): string {
  if (code.includes('?')) return 'Sin trackear';
  if (code.includes('R')) return 'Renombrado';
  if (code.includes('D')) return 'Eliminado';
  if (code.includes('A')) return 'Agregado';
  if (code.includes('M')) return 'Modificado';
  return 'Cambio';
}

/** Parse `git status --porcelain=v1` output into displayable changes. */
export function parseGitStatus(porcelain: string): GitChange[] {
  return porcelain
    .split('\n')
    .filter((line) => line.trim().length > 0)
    .map((line) => {
      const code = line.slice(0, 2);
      let path = line.slice(3).trim();
      // Renames come as "old -> new"; the new path is the one to open.
      const arrow = path.indexOf(' -> ');
      if (arrow !== -1) path = path.slice(arrow + 4);
      return { code, path: path.replace(/^"|"$/g, ''), label: gitChangeLabel(code) };
    });
}

export interface SearchHit {
  path: string;
  line: number;
  text: string;
}

/** Parse `git grep -n` output (`path:line:text` per hit); other lines are skipped. */
export function parseGitGrep(stdout: string): SearchHit[] {
  const hits: SearchHit[] = [];
  for (const raw of stdout.split('\n')) {
    const match = raw.match(/^(.+?):(\d+):(.*)$/);
    if (!match) continue;
    hits.push({ path: match[1]!, line: Number(match[2]), text: match[3]!.trim() });
  }
  return hits;
}

export interface TscProblem {
  path: string;
  line: number;
  column: number;
  code: string;
  message: string;
}

/** Parse `tsc --noEmit --pretty false` diagnostics like `src/a.ts(3,7): error TS2304: ...`. */
export function parseTscProblems(stdout: string): TscProblem[] {
  const problems: TscProblem[] = [];
  for (const raw of stdout.split('\n')) {
    const match = raw.match(/^(.+?)\((\d+),(\d+)\):\s+(?:error|warning)\s+(TS\d+):\s+(.+)$/);
    if (!match) continue;
    problems.push({
      path: match[1]!.trim(),
      line: Number(match[2]),
      column: Number(match[3]),
      code: match[4]!,
      message: match[5]!.trim(),
    });
  }
  return problems;
}
