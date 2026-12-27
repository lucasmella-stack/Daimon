import { useState } from 'react';
import {
  IconChevronDown,
  IconChevronRight,
  IconFileText,
  IconFolder,
  IconFolderOpen,
  IconPencil,
  IconTrash,
} from '@tabler/icons-react';

import { OpenInWindow } from './OpenInWindow';
import type { FileNode } from '../../hooks/useWorkspaceFiles';

interface FileTreeProps {
  files: FileNode[];
  /** El host ya respondió: con la lista vacía, la carpeta está vacía (no "cargando"). */
  loaded: boolean;
  loadError: string | null;
  selectedPath: string | null;
  onSelectFile: (path: string) => void;
  /** Optional file management: rows reveal rename/delete on hover when provided. */
  onRename?: (path: string) => void;
  onDelete?: (path: string) => void;
}

/** Recursive workspace tree; expansion state lives here, selection is the caller's. */
export function FileTree({ files, loaded, loadError, selectedPath, onSelectFile, onRename, onDelete }: FileTreeProps) {
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});

  const toggle = (path: string) => {
    setExpanded((prev) => ({ ...prev, [path]: !prev[path] }));
  };

  const rowActions = (path: string) =>
    (onRename || onDelete) && (
      <span className="ml-auto hidden shrink-0 items-center gap-0.5 pr-1.5 group-hover:flex">
        {onRename && (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onRename(path);
            }}
            aria-label={`Renombrar ${path}`}
            title="Renombrar"
            className="rounded p-0.5 text-ink-faint transition hover:text-ink-soft"
          >
            <IconPencil size={12} />
          </button>
        )}
        {onDelete && (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onDelete(path);
            }}
            aria-label={`Eliminar ${path}`}
            title="Eliminar"
            className="rounded p-0.5 text-ink-faint transition hover:text-rose-400"
          >
            <IconTrash size={12} />
          </button>
        )}
      </span>
    );

  const renderNode = (node: FileNode, level: number) => {
    if (node.isDir) {
      const isExpanded = expanded[node.path];
      return (
        <div key={node.path} className="flex flex-col">
          <div className="group flex items-center">
            <button
              type="button"
              onClick={() => toggle(node.path)}
              className="flex min-w-0 flex-1 items-center gap-1.5 py-1 text-left text-xs text-ink-muted transition hover:bg-edge hover:text-ink-soft"
              style={{ paddingLeft: `${level * 12 + 6}px` }}
            >
              <span className="text-ink-faint">
                {isExpanded ? <IconChevronDown size={14} /> : <IconChevronRight size={14} />}
              </span>
              <span className="text-indigo-400">
                {isExpanded ? <IconFolderOpen size={15} /> : <IconFolder size={15} />}
              </span>
              <span className="truncate">{node.name}</span>
            </button>
            {rowActions(node.path)}
          </div>
          {isExpanded && node.children && (
            <div className="flex flex-col">{node.children.map((child) => renderNode(child, level + 1))}</div>
          )}
        </div>
      );
    }

    const isSelected = selectedPath === node.path;
    return (
      <div key={node.path} className="group flex items-center">
        <button
          type="button"
          onClick={() => onSelectFile(node.path)}
          aria-current={isSelected || undefined}
          className={`flex min-w-0 flex-1 items-center gap-1.5 py-1 text-left text-xs transition ${
            isSelected
              ? 'bg-field text-ink'
              : 'text-ink-soft hover:bg-edge hover:text-zinc-100'
          }`}
          style={{ paddingLeft: `${level * 12 + 20}px` }}
        >
          <span className={isSelected ? 'text-ink-soft' : 'text-ink-faint'}>
            <IconFileText size={15} />
          </span>
          <span className="truncate">{node.name}</span>
        </button>
        <OpenInWindow name={node.name} onOpen={() => onSelectFile(node.path)} />
        {rowActions(node.path)}
      </div>
    );
  };

  // Un error de sincronización se avisa arriba y no tapa el árbol que ya estaba.
  const problem = loadError && (
    <p role="alert" className="px-3 py-2 text-xs text-rose-400">
      No pude leer los archivos: {loadError}
    </p>
  );
  if (files.length === 0) {
    return (
      problem || (
        <div className="px-3 py-4 text-xs text-ink-faint">
          {loaded ? "La carpeta está vacía." : "Cargando workspace..."}
        </div>
      )
    );
  }
  return (
    <>
      {problem}
      {files.map((node) => renderNode(node, 0))}
    </>
  );
}
