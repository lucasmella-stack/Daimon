import { useCallback, useEffect, useRef, useState } from 'react';

import { buildCommitPrompt, requestCommitMessage } from '../app/commitMessage';
import { promptText } from '../app/notify';
import {
  cloneCommand,
  compareUrl,
  parseAheadBehind,
  parseBranches,
  withoutCredentials,
  type SyncCounts,
} from '../app/git';
import { parseGitStatus, quotePwsh, runHostCommand, type GitChange } from '../app/hostCommands';
import { messageOf } from '../app/errorText';
import {
  commitFilesCommand,
  GRAPH_LOG_FORMAT,
  parseCommitFiles,
  parseGraphLog,
  type CommitFile,
  type GraphCommit,
} from '../app/gitGraph';

interface UseGitRepoOptions {
  appendOutput: (line: string) => void;
  /** Refreshes the workspace tree after clones/checkouts change the disk. */
  onTreeChanged?: () => void;
  /** Modelo activo para la sugerencia de mensajes de commit. */
  model: string;
  /**
   * La carpeta de la sesión del Editor (relativa a la raíz de Daimon o absoluta). Sin ella, git
   * corría en la raíz: con la sesión en `~/Documentos/tienda` el panel mostraba el repo de Daimon
   * y un commit caía ahí.
   */
  cwd?: string;
}

export interface GitRepoApi {
  branch: string;
  branches: string[];
  changes: GitChange[];
  /** Commits para bajar/subir contra el upstream; null sin upstream. */
  sync: SyncCounts | null;
  /** Últimos commits de TODAS las ramas, en orden topológico, para el grafo. */
  log: GraphCommit[];
  busy: boolean;
  refresh: () => Promise<void>;
  checkout: (branch: string) => Promise<void>;
  createBranch: () => Promise<void>;
  commitAll: (message: string) => Promise<boolean>;
  /** Pull --ff-only y, si quedan salientes, push. */
  syncNow: () => Promise<void>;
  pull: () => Promise<void>;
  push: () => Promise<void>;
  openPullRequest: () => Promise<void>;
  cloneRepo: () => Promise<void>;
  /** El modelo redacta el mensaje de commit a partir del diff pendiente. */
  generateMessage: () => Promise<string | null>;
  /** Los archivos que tocó un commit del grafo. Lanza si git falla. */
  commitFiles: (hash: string) => Promise<CommitFile[]>;
}

async function commitFiles(hash: string, cwd?: string): Promise<CommitFile[]> {
  const result = await runHostCommand(commitFilesCommand(hash), cwd);
  if (result.exitCode !== 0) throw new Error(result.stderr.trim() || `git salió con ${result.exitCode}`);
  return parseCommitFiles(result.stdout);
}

/** Full git workflow over the session's folder (the daimon repo without one) via host one-shots. */
export function useGitRepo({ appendOutput: appendOutputProp, onTreeChanged: onTreeChangedProp, model, cwd }: UseGitRepoOptions): GitRepoApi {
  // Los callbacks van por ref: `refresh` corre git al montarse (useEffect sobre
  // `refresh`), y si dependiera de la identidad de estos callbacks, un llamador
  // que los pasa inline —como el editor, que se re-dibuja con cada sondeo—
  // volvía a correr los cinco comandos de git en cada render: ~1 vez por
  // segundo, sin parar, mientras Control de código estuviera abierto.
  const appendOutputRef = useRef(appendOutputProp);
  const onTreeChangedRef = useRef(onTreeChangedProp);
  useEffect(() => {
    appendOutputRef.current = appendOutputProp;
    onTreeChangedRef.current = onTreeChangedProp;
  });
  const appendOutput = useCallback((line: string) => appendOutputRef.current(line), []);
  const onTreeChanged = useCallback(() => onTreeChangedRef.current?.(), []);
  const [branch, setBranch] = useState('');
  const [branches, setBranches] = useState<string[]>([]);
  const [changes, setChanges] = useState<GitChange[]>([]);
  const [sync, setSync] = useState<SyncCounts | null>(null);
  const [log, setLog] = useState<GraphCommit[]>([]);
  const [busy, setBusy] = useState(false);
  const run = useCallback((command: string) => runHostCommand(command, cwd), [cwd]);
  // Cada lectura lleva su número: al cambiar de carpeta, la respuesta de la anterior puede
  // llegar después y no tiene que pisar el repo nuevo.
  const generation = useRef(0);
  const lastStatusError = useRef('');

  const refresh = useCallback(async () => {
    const mine = ++generation.current;
    setBusy(true);
    try {
      // "@{upstream}" va entre comillas: en PowerShell @{...} es un hashtable.
      const [status, current, all, counts, history] = await Promise.all([
        run('git status --porcelain=v1'),
        run('git branch --show-current'),
        run('git branch --format="%(refname:short)"'),
        run('git rev-list --left-right --count "@{upstream}...HEAD"'),
        // --all y --topo-order: el grafo muestra todas las ramas y cada hijo antes
        // que sus padres, que es lo que necesita el trazado de carriles.
        run(`git log --all --topo-order -n 80 --pretty=format:"${GRAPH_LOG_FORMAT}"`),
      ]);
      if (generation.current !== mine) return;
      // Sin esto, una carpeta que no es repo (o que el host rechaza) se veía como un repo vacío.
      const statusError = status.exitCode === 0 ? '' : (status.stderr || status.stdout).trim() || `exit ${status.exitCode}`;
      // Una vez por carpeta: refresh corre después de cada acción y repetiría el mismo aviso.
      const errorKey = statusError ? `${cwd ?? ''}\n${statusError}` : '';
      if (errorKey && errorKey !== lastStatusError.current) appendOutput(`git no puede leer la carpeta — ${statusError}`);
      lastStatusError.current = errorKey;
      setChanges(parseGitStatus(status.stdout));
      setBranch(current.stdout.trim());
      setBranches(parseBranches(all.stdout));
      setSync(counts.exitCode === 0 ? parseAheadBehind(counts.stdout) : null);
      setLog(history.exitCode === 0 ? parseGraphLog(history.stdout) : []);
    } catch (err) {
      if (generation.current === mine) appendOutput(`git falló: ${messageOf(err, 'error desconocido')}`);
    } finally {
      if (generation.current === mine) setBusy(false);
    }
  }, [appendOutput, cwd, run]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  /** Runs a git action, logs it, refreshes state (and the tree if asked). */
  const runAction = useCallback(
    async (label: string, command: string, where: 'session' | 'root' = 'session'): Promise<boolean> => {
      if (busy) return false;
      setBusy(true);
      try {
        const result = where === 'root' ? await runHostCommand(command) : await run(command);
        const detail = (result.stderr || result.stdout).trim().split('\n').slice(-2).join(' · ');
        if (result.exitCode === 0) {
          appendOutput(`${label}: ok${detail ? ` — ${detail}` : ''}`);
        } else {
          appendOutput(`${label} falló — ${detail || `exit ${result.exitCode}`}`);
        }
        return result.exitCode === 0;
      } catch (err) {
        appendOutput(`${label} falló: ${messageOf(err, 'error desconocido')}`);
        return false;
      } finally {
        setBusy(false);
        await refresh();
        onTreeChanged();
      }
    },
    [busy, appendOutput, refresh, onTreeChanged, run],
  );

  const checkout = useCallback(
    async (target: string) => {
      if (!target || target === branch) return;
      await runAction(`checkout ${target}`, `git checkout ${quotePwsh(target)}`);
    },
    [branch, runAction],
  );

  const createBranch = useCallback(async () => {
    const raw = await promptText({ title: 'Nombre de la rama nueva (ej: feat/mi-feature):' });
    const name = raw?.trim();
    if (!name) return;
    await runAction(`nueva rama ${name}`, `git checkout -b ${quotePwsh(name)}`);
  }, [runAction]);

  const commitAll = useCallback(
    async (message: string): Promise<boolean> => {
      const msg = message.trim();
      if (!msg) return false;
      return runAction('commit', `git add -A; git commit -m ${quotePwsh(msg)}`);
    },
    [runAction],
  );

  const pull = useCallback(async () => {
    await runAction('pull', 'git pull --ff-only');
  }, [runAction]);

  const push = useCallback(async () => {
    await runAction('push', `git push -u origin ${quotePwsh(branch || 'HEAD')}`);
  }, [branch, runAction]);

  const syncNow = useCallback(async () => {
    await runAction(
      'sync',
      `git pull --ff-only; git push -u origin ${quotePwsh(branch || 'HEAD')}`,
    );
  }, [branch, runAction]);

  const openPullRequest = useCallback(async () => {
    try {
      const remote = await run('git remote get-url origin');
      const url = compareUrl(remote.stdout, branch || 'main');
      if (url) {
        window.open(url, '_blank', 'noopener');
        appendOutput(`PR: abriendo ${url}`);
      } else {
        appendOutput('PR: el repo no tiene remote origin configurado.');
      }
    } catch (err) {
      appendOutput(`PR falló: ${messageOf(err, 'error desconocido')}`);
    }
  }, [branch, appendOutput, run]);

  const cloneRepo = useCallback(async () => {
    const raw = await promptText({ title: 'URL del repo a clonar (https o ssh):' });
    const url = raw?.trim();
    if (!url) return;
    const clone = cloneCommand(url);
    if (!clone) {
      appendOutput('Clone: pegá una URL https://, ssh:// o git@host:usuario/repo (con un nombre de carpeta válido).');
      return;
    }
    appendOutput(`Clonando ${withoutCredentials(url)} en repos/${clone.name}...`);
    // Se clona en `repos/` de la raíz, como el clon del Editor, no adentro de la carpeta abierta.
    await runAction(`clone ${clone.name}`, clone.command, 'root');
  }, [appendOutput, runAction]);

  const generateMessage = useCallback(async (): Promise<string | null> => {
    try {
      const [status, diff] = await Promise.all([
        run('git status --porcelain=v1'),
        run('git diff HEAD --unified=1'),
      ]);
      if (!status.stdout.trim() && !diff.stdout.trim()) {
        appendOutput('Sugerencia de commit: no hay cambios pendientes.');
        return null;
      }
      const message = await requestCommitMessage(
        model,
        buildCommitPrompt(status.stdout, diff.stdout),
      );
      if (!message) {
        appendOutput('Sugerencia de commit: no contestó ningún modelo. Fijate cuál está prendido en Cerebro → Modelos.');
        return null;
      }
      appendOutput(`Mensaje de commit sugerido por ${model}.`);
      return message;
    } catch (err) {
      appendOutput(
        `Sugerencia de commit falló: ${messageOf(err, 'error desconocido')}`,
      );
      return null;
    }
  }, [model, appendOutput, run]);

  const commitFilesHere = useCallback((hash: string) => commitFiles(hash, cwd), [cwd]);

  return {
    branch,
    branches,
    changes,
    sync,
    log,
    busy,
    refresh,
    checkout,
    createBranch,
    commitAll,
    syncNow,
    pull,
    push,
    openPullRequest,
    cloneRepo,
    generateMessage,
    commitFiles: commitFilesHere,
  };
}
