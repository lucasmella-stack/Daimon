import React, { useRef, useState } from 'react';
import {
  IconArrowDown,
  IconArrowUp,
  IconCheck,
  IconChevronDown,
  IconCloudDownload,
  IconCloudUpload,
  IconDeviceLaptop,
  IconDots,
  IconDownload,
  IconGitBranch,
  IconGitPullRequest,
  IconPlus,
  IconRefresh,
  IconSparkles,
} from '@tabler/icons-react';
import { GitGraph } from './GitGraph';
import { statusLetter } from './statusLetter';

import type { GitRepoApi } from '../../hooks/useGitRepo';
import { Menu, MenuTrigger, type MenuItem } from '../ui/Menu';
import { Popover } from '../ui/Popover';
import { Spinner } from '../ui/Spinner';
import { OpenInWindow } from './OpenInWindow';

interface ScmViewProps {
  /** El nombre de la carpeta en la que corre git, el mismo que dice Entorno. */
  repo: string;
  git: GitRepoApi;
  onOpenFile: (path: string) => void;
}

/** Control de código calcado de VS Code: repo + cambios + grafo, todo local. */
export function ScmView({ repo, git, onOpenFile }: ScmViewProps) {
  const isDirty = git.changes.length > 0;
  return (
    <div className="flex h-full flex-col overflow-y-auto">
      {/* ── Repositorios: rama + sync + acciones secundarias en ··· ── */}
      <SectionLabel>Repositorios</SectionLabel>
      <div className="flex shrink-0 items-center gap-1 px-3 pb-2.5">
        <IconDeviceLaptop size={14} className="shrink-0 text-ink-faint" />
        <span className="min-w-0 flex-1 truncate text-xs text-ink-soft" title={repo}>
          {repo}
        </span>
        <BranchSelect git={git} dirty={isDirty} />
        <SyncButton git={git} />
        <RepoMenu git={git} />
      </div>

      {/* ── Cambios: mensaje + Commit prominente + lista con letras ── */}
      <SectionLabel count={git.changes.length}>Cambios</SectionLabel>
      <CommitBox git={git} dirty={isDirty} />
      <ChangeList git={git} onOpenFile={onOpenFile} />

      {/* ── Grafo: todas las ramas por carril, como VS Code; un chip cambia de rama ── */}
      <SectionLabel>Grafo</SectionLabel>
      {git.sync !== null && git.sync.ahead > 0 && (
        <p className="px-3 pb-1 text-xs text-ink-muted">
          Cambios salientes · <span className="font-mono">{git.branch}</span>
        </p>
      )}
      <GitGraph
        commits={git.log}
        currentBranch={git.branch}
        localBranches={git.branches}
        busy={git.busy}
        onCheckout={(branch) => void git.checkout(branch)}
        loadFiles={git.commitFiles}
        onOpenFile={onOpenFile}
      />
    </div>
  );
}

/** git pull + push, con lo que falta bajar y subir al lado. */
function SyncButton({ git }: { git: GitRepoApi }) {
  return (
    <button
      type="button"
      onClick={() => void git.syncNow()}
      disabled={git.busy}
      title="Sincronizar (git pull + push)"
      aria-label="Sincronizar"
      className="flex h-6 shrink-0 items-center gap-0.5 rounded-md px-1.5 text-2xs text-ink-muted transition hover:bg-edge hover:text-ink-soft disabled:opacity-40"
    >
      {git.busy ? <Spinner size={12} label="Sincronizando" /> : <IconRefresh size={12} />}
      {git.sync && (
        <>
          {git.sync.behind}
          <IconArrowDown size={10} />
          {git.sync.ahead}
          <IconArrowUp size={10} />
        </>
      )}
    </button>
  );
}

/** El mensaje (escrito o redactado por el modelo) y el botón Commit. */
function CommitBox({ git, dirty }: { git: GitRepoApi; dirty: boolean }) {
  const [message, setMessage] = useState('');
  const [generating, setGenerating] = useState(false);

  const commit = async () => {
    const ok = await git.commitAll(message);
    if (ok) setMessage('');
  };

  const suggestMessage = async () => {
    if (generating) return;
    setGenerating(true);
    try {
      const suggested = await git.generateMessage();
      if (suggested) setMessage(suggested);
    } finally {
      setGenerating(false);
    }
  };

  return (
    <div className="shrink-0 space-y-1.5 px-3 pb-2">
      <div className="relative">
        <input
          type="text"
          value={message}
          onChange={(e) => setMessage(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) void commit();
          }}
          placeholder={`Mensaje (Ctrl+Enter para commit en "${git.branch || '...'}")`}
          className="w-full rounded-lg bg-field py-1.5 pl-2 pr-8 text-xs text-ink-soft focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent"
        />
        <button
          type="button"
          onClick={() => void suggestMessage()}
          disabled={generating || git.busy || !dirty}
          title={generating ? 'El modelo está redactando...' : 'Generar mensaje con el modelo'}
          aria-label="Generar mensaje de commit con el modelo"
          className="absolute inset-y-0 right-1 my-auto flex h-6 w-6 items-center justify-center rounded-md text-ink-faint transition hover:bg-edge hover:text-ink-soft disabled:opacity-40"
        >
          {generating ? <Spinner size={14} label="Generando mensaje" /> : <IconSparkles size={14} />}
        </button>
      </div>
      <button
        type="button"
        onClick={() => void commit()}
        disabled={git.busy || !message.trim() || !dirty}
        className="flex w-full items-center justify-center gap-1.5 rounded-md bg-ink py-1.5 text-xs font-semibold text-surface transition hover:opacity-85 disabled:opacity-40"
      >
        <IconCheck size={14} />
        Commit
      </button>
    </div>
  );
}

/** Los archivos cambiados con su letra; tocar uno lo abre (uno borrado, no). */
function ChangeList({ git, onOpenFile }: { git: GitRepoApi; onOpenFile: (path: string) => void }) {
  return (
    <div className="shrink-0 pb-2.5">
      {git.changes.length === 0 ? (
        <p className="px-3 py-1 text-xs text-ink-faint">
          {git.busy ? 'Leyendo estado...' : 'Árbol limpio.'}
        </p>
      ) : (
        git.changes.map((change) => {
          const status = statusLetter(change.code);
          return (
            <div key={change.path} className="flex items-center pr-1">
              <button
                type="button"
                onClick={() => onOpenFile(change.path)}
                disabled={status.letter === 'D'}
                title={`${change.label} — ${change.path}`}
                className="flex min-h-7 min-w-0 flex-1 items-center gap-2 px-3 text-left text-xs transition hover:bg-edge disabled:cursor-not-allowed disabled:opacity-50"
              >
                <ChangePath path={change.path} />
                <span className={`w-4 shrink-0 text-right font-mono text-xs font-bold ${status.tone}`}>
                  {status.letter}
                </span>
              </button>
              {status.letter !== 'D' && <OpenInWindow name={change.path} onOpen={() => onOpenFile(change.path)} />}
            </div>
          );
        })
      )}
    </div>
  );
}

function SectionLabel({ children, count }: { children: React.ReactNode; count?: number }) {
  // El mismo rótulo que las secciones del Resumen, con una divisoria arriba: la mayúscula chica y
  // apretada era de otra época de la app.
  return (
    <p className="flex shrink-0 items-center justify-between border-t border-divider px-3 pb-1.5 pt-2.5 text-xs font-semibold text-ink first:border-t-0">
      {children}
      {count !== undefined && <span className="font-normal tabular-nums text-ink-faint">{count}</span>}
    </p>
  );
}

/** La ruta de un cambio: el nombre del archivo se lee primero y la carpeta queda atrás. */
function ChangePath({ path }: { path: string }) {
  const cut = path.lastIndexOf('/');
  return (
    <span className="flex min-w-0 flex-1 items-baseline gap-1.5">
      <span className="shrink-0 text-ink-soft">{path.slice(cut + 1)}</span>
      {cut > 0 && <span className="min-w-0 truncate text-2xs text-ink-faint">{path.slice(0, cut)}</span>}
    </span>
  );
}

/** Rama activa con asterisco si hay cambios; crear rama vive acá adentro. */
function BranchSelect({ git, dirty }: { git: GitRepoApi; dirty: boolean }) {
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement | null>(null);

  const items = branchItems(git);

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        onClick={() => setOpen((v) => !v)}
        disabled={git.busy}
        aria-haspopup="menu"
        aria-expanded={open}
        title="Cambiar de rama (git checkout)"
        className="flex max-w-36 shrink-0 items-center gap-1 rounded-md px-1.5 py-1 transition hover:bg-edge disabled:opacity-50"
      >
        <IconGitBranch size={12} className="shrink-0 text-ink-faint" />
        <span className="min-w-0 truncate font-mono text-xs text-ink-soft">
          {git.branch || '...'}
          {dirty ? '*' : ''}
        </span>
        <IconChevronDown
          size={11}
          className={`shrink-0 text-ink-faint transition-transform ${open ? 'rotate-180' : ''}`}
        />
      </button>

      <Popover
        open={open}
        onOpenChange={setOpen}
        anchorRef={triggerRef}
        placement="bottom-end"
      >
        {/* Chico: la lista desliza con alto tope en vez de ocupar la ventana. */}
        <div className="max-h-64 overflow-y-auto">
          <Menu items={items} onClose={() => setOpen(false)} aria-label="Cambiar de rama" className="w-56" />
        </div>
      </Popover>
    </>
  );
}

/** Acciones secundarias. «Crear PR» abre GitHub en el navegador; sin decirlo en la fila. */
/**
 * «Crear rama nueva» arriba, en otro color y con una línea antes de las ramas: no es una rama más
 *. Un solo menú, para que las flechas recorran todo.
 */
function branchItems(git: GitRepoApi): MenuItem[] {
  const branches = git.branches.includes(git.branch)
    ? git.branches
    : [git.branch, ...git.branches].filter(Boolean);
  return [
    {
      id: 'new-branch',
      label: 'Crear rama nueva...',
      icon: <IconPlus size={13} />,
      accent: true,
      onSelect: () => void git.createBranch(),
    },
    ...branches.map((b, index) => ({
      divider: index === 0,
      id: b,
      label: b,
      icon: b === git.branch ? <IconCheck size={13} /> : <IconGitBranch size={13} />,
      onSelect: () => void git.checkout(b),
    })),
  ];
}

function RepoMenu({ git }: { git: GitRepoApi }) {
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLSpanElement | null>(null);

  const items: MenuItem[] = [
    { id: 'pull', label: 'Pull', icon: <IconCloudDownload size={13} />, onSelect: () => void git.pull() },
    { id: 'push', label: 'Push', icon: <IconCloudUpload size={13} />, onSelect: () => void git.push() },
    {
      id: 'pr',
      label: 'Crear PR',
      icon: <IconGitPullRequest size={13} />,
      onSelect: () => void git.openPullRequest(),
    },
    { id: 'clone', label: 'Clonar repo...', icon: <IconDownload size={13} />, onSelect: () => void git.cloneRepo() },
    { id: 'refresh', label: 'Actualizar estado', icon: <IconRefresh size={13} />, onSelect: () => void git.refresh() },
  ];

  return (
    <>
      <span ref={triggerRef} tabIndex={-1} className="inline-flex">
        <MenuTrigger
          label="Más acciones"
          title="Más acciones"
          open={open}
          onClick={() => setOpen((v) => !v)}
        >
          <IconDots size={14} />
        </MenuTrigger>
      </span>

      <Popover
        open={open}
        onOpenChange={setOpen}
        anchorRef={triggerRef}
        placement="bottom-end"
      >
        <Menu items={items} onClose={() => setOpen(false)} aria-label="Más acciones" className="w-52" />
      </Popover>
    </>
  );
}
