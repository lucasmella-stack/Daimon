import { useRef, useState } from 'react';
import { filterModels } from '@daimon/core';
import { IconChevronDown, IconFolder, IconFolderOpen } from '@tabler/icons-react';

import { Menu } from '../ui/Menu';
import { enterMenu } from '../ui/menuFocus';
import { Popover } from '../ui/Popover';
import { FOCUS_RING } from '../ui/panel';
import type { WorkspaceChoice } from './FolderPane';
import { SearchField } from '../ui/SearchField';

/**
 * En qué carpeta va a nacer la sesión, abajo del cuadro, como el selector de carpeta de Claude:
 * antes «Nuevo» la creaba en la última usada sin decirlo (#4, experimento del 16/11). Se toca para
 * elegir otra de la lista o abrir una carpeta de la computadora.
 *
 * Se abría enorme: buscador arriba y una línea por carpeta; la descripción sólo en
 * la del repo entero, porque en las demás repetía «carpeta». Un solo menú, con «Abrir carpeta…» al
 * final: así ↓ desde el buscador y las flechas llegan a todo.
 */
export function ProjectChip({
  label,
  workspace,
  workspaces,
  onSelect,
  onOpenLocalFolder,
}: {
  label: string;
  workspace: string;
  workspaces: WorkspaceChoice[];
  onSelect: (id: string) => void;
  onOpenLocalFolder: () => void;
}) {
  const [open, setOpen] = useState(false);
  const anchorRef = useRef<HTMLButtonElement | null>(null);
  return (
    <>
      <button
        ref={anchorRef}
        type="button"
        onClick={() => setOpen((value) => !value)}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={`Carpeta: ${label}`}
        className={`press flex items-center gap-1 rounded-md px-1.5 py-1 text-xs text-ink-faint transition hover:bg-field hover:text-ink-soft ${FOCUS_RING}`}
      >
        <IconFolder size={13} stroke={1.75} />
        <span className="max-w-60 truncate">{label}</span>
        <IconChevronDown size={12} />
      </button>
      {/* Al cerrarse se desmonta: la búsqueda vuelve a empezar vacía. */}
      <Popover open={open} onOpenChange={setOpen} anchorRef={anchorRef} placement="top-start">
        <FolderPicker
          workspace={workspace}
          workspaces={workspaces}
          onSelect={onSelect}
          onOpenLocalFolder={onOpenLocalFolder}
          onClose={() => setOpen(false)}
        />
      </Popover>
    </>
  );
}

/** El buscador y la lista de carpetas, con «Abrir carpeta…» al final; ↓ y ↑ pasan de uno a otra. */
function FolderPicker({
  workspace,
  workspaces,
  onSelect,
  onOpenLocalFolder,
  onClose,
}: {
  workspace: string;
  workspaces: WorkspaceChoice[];
  onSelect: (id: string) => void;
  onOpenLocalFolder: () => void;
  onClose: () => void;
}) {
  const [query, setQuery] = useState('');
  const shown = filterModels(workspaces, query, (choice) => `${choice.label} ${choice.id}`);
  const searchRef = useRef<HTMLInputElement | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);
  return (
    <div className="w-60">
      <div className="p-1.5">
        <SearchField
          size="sm"
          inputRef={searchRef}
          autoFocus
          value={query}
          onChange={setQuery}
          onKeyDown={(event) => {
            if (event.key !== 'ArrowDown') return;
            event.preventDefault();
            enterMenu(listRef.current, 'ArrowDown');
          }}
          placeholder="Buscar carpeta"
          aria-label="Buscar carpeta"
        />
      </div>
      {shown.length === 0 && <p className="px-3 pb-1 text-xs text-ink-muted">Ninguna carpeta se llama así.</p>}
      <div ref={listRef} className="max-h-56 overflow-y-auto">
        <Menu
          aria-label="Carpeta"
          className="w-full p-1 pt-0"
          autoFocus={false}
          onClose={onClose}
          onLeave={(direction) => {
            if (direction < 0) searchRef.current?.focus();
          }}
          items={[
            ...shown.map((choice) => ({
              id: choice.id || 'daimon',
              label: choice.label,
              hint: choice.id === '' ? choice.hint : undefined,
              checked: choice.id === workspace,
              onSelect: () => onSelect(choice.id),
            })),
            {
              id: 'abrir-carpeta',
              label: 'Abrir carpeta…',
              icon: <IconFolderOpen size={15} />,
              divider: shown.length > 0,
              onSelect: onOpenLocalFolder,
            },
          ]}
        />
      </div>
    </div>
  );
}
