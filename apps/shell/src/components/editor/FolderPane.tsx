import { useEffect, useRef, useState, type ReactNode } from 'react';
import { IconCheck, IconChevronDown, IconDownload, IconFolderCode, IconFolderPlus, IconRefresh } from '@tabler/icons-react';

import type { WorkspaceFilesApi } from '../../hooks/useWorkspaceFiles';
import { FileTree } from './FileTree';

export interface WorkspaceChoice {
  id: string;
  label: string;
  hint: string;
}

export interface FolderPaneProps {
  filesApi: WorkspaceFilesApi;
  openFilePath: string | null;
  onOpenFile: (path: string) => void;
  workspace: string;
  workspaces: WorkspaceChoice[];
  onSelectWorkspace: (id: string) => void;
  onOpenLocalFolder: () => void;
  onCloneRepo: () => void;
}

/**
 * El panel Carpeta: arriba la carpeta de trabajo en una línea (se despliega al
 * tocarla) y abajo su árbol. Vivía en la barra izquierda; con una barra por chat
 * pasa a abrirse a la derecha del chat, como en Claude.
 */
export function FolderPane(props: FolderPaneProps) {
  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto pt-1">
      <WorkspaceSection
        workspace={props.workspace}
        workspaces={props.workspaces}
        onSelect={props.onSelectWorkspace}
        onOpenLocalFolder={props.onOpenLocalFolder}
        onCloneRepo={props.onCloneRepo}
      />
      <div className="mt-1 border-t border-divider pt-1">
        <FilesSection filesApi={props.filesApi} openFilePath={props.openFilePath} onOpenFile={props.onOpenFile} />
      </div>
    </div>
  );
}

function SectionHeader({ title, action }: { title: string; action?: ReactNode }) {
  return (
    <div className="flex shrink-0 items-center justify-between px-3 pb-1.5 pt-1">
      <span className="text-xs font-semibold text-ink">{title}</span>
      {action}
    </div>
  );
}

function FilesSection({
  filesApi,
  openFilePath,
  onOpenFile,
}: {
  filesApi: WorkspaceFilesApi;
  openFilePath: string | null;
  onOpenFile: (path: string) => void;
}) {
  return (
    <>
      <SectionHeader
        title="Archivos"
        action={
          <button
            type="button"
            onClick={() => void filesApi.refresh()}
            title="Sincronizar directorio"
            aria-label="Sincronizar directorio"
            className="text-ink-faint transition hover:text-ink-soft"
          >
            <IconRefresh size={14} />
          </button>
        }
      />
      <div className="select-none pb-2 pr-1">
        <FileTree
          files={filesApi.files}
          loaded={filesApi.loaded}
          loadError={filesApi.loadError}
          selectedPath={openFilePath}
          onSelectFile={onOpenFile}
        />
      </div>
    </>
  );
}

/**
 * La carpeta elegida en una línea, como en Claude; tocarla despliega las demás.
 * Abierta de entrada, la lista (todas las carpetas del repo) empujaba el árbol
 * de archivos fuera de la vista.
 */
function WorkspaceSection({
  workspace,
  workspaces,
  onSelect,
  onOpenLocalFolder,
  onCloneRepo,
}: {
  workspace: string;
  workspaces: WorkspaceChoice[];
  onSelect: (id: string) => void;
  onOpenLocalFolder: () => void;
  onCloneRepo: () => void;
}) {
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!open) return;
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      setOpen(false);
      triggerRef.current?.focus();
    };
    window.addEventListener('keydown', closeOnEscape);
    return () => window.removeEventListener('keydown', closeOnEscape);
  }, [open]);
  const current = workspaces.find((choice) => choice.id === workspace) ?? { id: workspace, label: workspace || 'daimon', hint: '' };
  const choose = (id: string) => {
    onSelect(id);
    setOpen(false);
  };
  return (
    <>
      <SectionHeader title="Carpeta de trabajo" />
      <div className="px-1 pb-2">
        <button
          ref={triggerRef}
          type="button"
          onClick={() => setOpen((value) => !value)}
          aria-expanded={open}
          className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-ink transition hover:bg-field"
        >
          <span className="shrink-0 text-ink-muted"><IconFolderCode size={15} /></span>
          <span className="min-w-0 flex-1">
            <span className="block truncate text-sm">{current.label}</span>
            {current.hint && <span className="block truncate text-xs text-ink-faint">{current.hint}</span>}
          </span>
          <IconChevronDown size={14} className={`shrink-0 text-ink-muted transition ${open ? 'rotate-180' : ''}`} />
        </button>
      </div>
      {open && (
        <>
          <div className="max-h-56 overflow-y-auto px-1 pb-2">
            {workspaces
              .filter((choice) => choice.id !== workspace)
              .map((choice) => (
                <SidebarRow
                  key={choice.id || 'daimon'}
                  icon={<IconFolderCode size={15} />}
                  label={choice.label}
                  hint={choice.hint}
                  onClick={() => choose(choice.id)}
                />
              ))}
          </div>
          <div className="border-t border-divider px-1 pt-2">
            <SidebarRow icon={<IconFolderPlus size={15} />} label="Abrir carpeta local..." hint="carpeta de esta PC" onClick={() => { setOpen(false); onOpenLocalFolder(); }} />
            <SidebarRow icon={<IconDownload size={15} />} label="Clonar repo..." hint="git clone → repos/<nombre>" onClick={() => { setOpen(false); onCloneRepo(); }} />
          </div>
        </>
      )}
    </>
  );
}

function SidebarRow({
  icon,
  label,
  hint,
  selected = false,
  onClick,
}: {
  icon: ReactNode;
  label: string;
  hint: string;
  selected?: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={selected}
      className={`flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left transition ${
        selected ? 'bg-field text-ink' : 'text-ink-soft hover:bg-field'
      }`}
    >
      <span className="shrink-0 text-ink-muted">{icon}</span>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-sm">{label}</span>
        <span className="block truncate text-xs text-ink-faint">{hint}</span>
      </span>
      {selected && <IconCheck size={14} className="shrink-0 text-ink-muted" />}
    </button>
  );
}
