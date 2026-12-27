import { useEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { IconChevronDown, IconDotsVertical, IconX } from '@tabler/icons-react';
import type { AgentSessionSummary } from '@daimon/core';

import type { ProgramId } from '../../app/desktopOpeners';
import { PANE_ORDER, type PaneId } from '../../app/paneStack';
import { BAR_BUTTON } from './barButton';
import { ConfirmButton } from '../ui/ConfirmButton';
import { Menu } from '../ui/Menu';
import { Popover } from '../ui/Popover';
import { PANE_META } from './PaneStackView';
import { sessionMenuItems, type AgentSessionFlags } from './sessionMenu';

/** Las sesiones a las que se puede cambiar desde la ⌄ del nombre, y qué hacer al elegir una. */
export interface SessionSwitcher {
  sessions: AgentSessionSummary[];
  onPick: (id: string) => void;
}

/** Cuántas sesiones muestra la ⌄: las más recientes, sin archivadas. */
const SWITCHER_LIMIT = 12;
/** Un renglón por sesión en la ⌄: los pedidos largos ocupaban tres. */
const SWITCHER_TITLE_CHARS = 40;
function oneLine(title: string): string {
  return title.length > SWITCHER_TITLE_CHARS ? `${title.slice(0, SWITCHER_TITLE_CHARS - 1).trimEnd()}…` : title;
}

export interface ChatSessionActions {
  /** El modo Argos (ver `SessionMenuActions.argos`). */
  argos?: { active: boolean; toggle: () => void };
  onRename: (title: string) => void;
  onSetFlags: (flags: AgentSessionFlags) => void;
  onDelete: () => void;
  onMove: (step: -1 | 1) => void;
  canMoveUp: boolean;
  canMoveDown: boolean;
  /** "Nueva ventana" y "Abrir en…" (sólo en la app de escritorio, ver `openerActions`). */
  openWindow?: () => void;
  openIn?: { program: ProgramId; onSelect: () => void }[];
}

interface ChatToolbarProps {
  /** Lo que va antes del nombre (los botones de la barra lateral escondida). */
  leading?: ReactNode;
  /** El nombre de la sesión; `null` mientras es nueva. */
  title: string | null;
  openPanes: PaneId[];
  onToggle: (pane: PaneId) => void;
  /** Paneles sin ícono en esta ventana (la de una sesión no tiene Navegador). */
  hiddenPanes?: PaneId[];
  /**
   * Los íconos de los paneles. Desde el 7/11 van siempre acá (la columna de paneles tiene sus
   * pestañas); `false` sólo donde no se quieren.
   */
  paneToggles?: boolean;
  /** El panel al frente: su ícono se ve elegido. */
  activePane?: PaneId | null;
  /** La sesión abierta y sus acciones: sin ella no hay ⋮. */
  session?: AgentSessionSummary | null;
  actions?: ChatSessionActions;
  /** En vista dividida: cierra este chat. Sin vista dividida no hay ×. */
  onClose?: () => void;
  /**
   * Con un panel abierto, el ⋮ va en la barra de los paneles, al lado de su ×: el
   * lugar lo pone `EditorPanel`. El menú, renombrar y eliminar siguen siendo de esta barra.
   */
  menuSlot?: HTMLElement | null;
  /** Con esto, el nombre es un botón con ⌄ para cambiar la sesión de esta columna. */
  switcher?: SessionSwitcher;
}


/**
 * La barra arriba del chat, como en Claude Code dentro de Claude Desktop: el
 * nombre de la sesión, un ícono por panel y, al final, el ⋮ con las opciones de
 * la sesión (las mismas que el "…" de la lista). Un toque abre el panel a la
 * derecha del chat; otro lo cierra. El Editor no tiene ícono:
 * se abre eligiendo un archivo en Carpeta.
 */
export function ChatToolbar({ leading = null, title, openPanes, onToggle, hiddenPanes = [], paneToggles = true, session = null, actions, onClose, menuSlot = null, switcher, activePane }: ChatToolbarProps) {
  const [switchOpen, setSwitchOpen] = useState(false);
  const switchAnchor = useRef<HTMLButtonElement | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  /**
   * La sesión en la que se eligió Eliminar: la pregunta ocupa el lugar del ⋮
   * hasta resolverse. Atada al id: cambiar de sesión no la hereda.
   */
  const [confirmingDelete, setConfirmingDelete] = useState<string | null>(null);
  const confirming = session !== null && confirmingDelete === session.id;
  const refocus = useRef(false);
  useEffect(() => {
    if (confirmingDelete === null || confirmingDelete === session?.id) return;
    refocus.current = true;
    setConfirmingDelete(null);
  }, [confirmingDelete, session?.id]);
  useEffect(() => {
    if (confirmingDelete !== null || !refocus.current) return;
    refocus.current = false;
    // Sólo si el foco quedó huérfano (estaba en la pregunta que se desmontó).
    if (document.activeElement === null || document.activeElement === document.body) anchor.current?.focus();
  }, [confirmingDelete]);
  const [renaming, setRenaming] = useState(false);
  const [draft, setDraft] = useState('');
  const anchor = useRef<HTMLButtonElement | null>(null);

  const commitRename = () => {
    setRenaming(false);
    const next = draft.trim();
    if (next && next !== title) actions?.onRename(next);
  };

  const sessionMenu = (
    <>
      {session && actions && confirming && (
        <ConfirmButton
          label="Eliminar"
          question="¿Eliminar?"
          confirmLabel="Eliminar"
          doneLabel="Eliminada"
          danger
          startAsking
          onSettle={() => {
            refocus.current = true;
            setConfirmingDelete(null);
          }}
          onConfirm={actions.onDelete}
        />
      )}
      {session && actions && !confirming && (
        <>
          <button
            ref={anchor}
            type="button"
            onClick={() => setMenuOpen((value) => !value)}
            aria-label="Opciones de la sesión"
            aria-haspopup="menu"
            aria-expanded={menuOpen}
            title="Opciones de la sesión"
            className={BAR_BUTTON}
          >
            <IconDotsVertical size={18} />
          </button>
          <Popover open={menuOpen} onOpenChange={setMenuOpen} anchorRef={anchor} placement="bottom-end">
            <Menu
              aria-label={`Opciones de ${session.title}`}
              onClose={() => setMenuOpen(false)}
              items={sessionMenuItems(session, {
                argos: actions.argos,
                openWindow: actions.openWindow,
                openIn: actions.openIn,
                rename: () => {
                  setDraft(session.title);
                  setRenaming(true);
                },
                setFlags: actions.onSetFlags,
                move: session.archived ? undefined : actions.onMove,
                canMoveUp: actions.canMoveUp,
                canMoveDown: actions.canMoveDown,
                remove: () => setConfirmingDelete(session.id),
              })}
            />
          </Popover>
        </>
      )}
    </>
  );

  return (
    // `@container/bar`: en una columna angosta (varias sesiones lado a lado) los íconos se achican
    // para que el nombre de la sesión se siga leyendo.
    <div className="@container/bar flex h-10 shrink-0 items-center gap-2 border-b border-divider px-3">
      {leading}
      {renaming ? (
        <input
          autoFocus
          value={draft}
          aria-label="Nuevo nombre de la sesión"
          onChange={(event) => setDraft(event.target.value)}
          onBlur={commitRename}
          onKeyDown={(event) => {
            if (event.key === 'Enter') commitRename();
            if (event.key === 'Escape') setRenaming(false);
          }}
          className="min-w-0 flex-1 rounded-lg bg-field px-2 py-0.5 text-sm text-(--ed-text) focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent"
        />
      ) : switcher ? (
        // Un mínimo para el nombre: en una columna de 320 px quedaba en tres letras.
        <div className="flex min-w-20 flex-1">
          <button
            ref={switchAnchor}
            type="button"
            onClick={() => setSwitchOpen((value) => !value)}
            aria-haspopup="menu"
            aria-expanded={switchOpen}
            title="Cambiar de sesión"
            className="-ml-1.5 flex min-w-0 items-center gap-1 rounded-md px-1.5 py-0.5 text-sm text-(--ed-text) transition hover:bg-edge/60"
          >
            <span className="min-w-0 truncate">{title || 'Nueva sesión'}</span>
            <IconChevronDown size={14} className="shrink-0 text-ink-muted" />
          </button>
          <Popover open={switchOpen} onOpenChange={setSwitchOpen} anchorRef={switchAnchor} placement="bottom-start">
            <Menu
              aria-label="Cambiar de sesión"
              className="max-h-80 w-96 max-w-[calc(100vw-32px)] overflow-y-auto"
              onClose={() => setSwitchOpen(false)}
              items={switcher.sessions
                .filter((item) => !item.archived && item.id !== session?.id)
                .sort((a, b) => b.updatedAt - a.updatedAt)
                .slice(0, SWITCHER_LIMIT)
                .map((item) => ({ id: item.id, label: oneLine(item.title || 'Nueva sesión'), onSelect: () => switcher.onPick(item.id) }))}
            />
          </Popover>
        </div>
      ) : (
        <span className="min-w-20 flex-1 truncate text-sm text-(--ed-text)">{title || 'Nueva sesión'}</span>
      )}
      <div className="flex shrink-0 items-center gap-0.5">
        {paneToggles && <PaneToggles openPanes={openPanes} active={activePane} hiddenPanes={hiddenPanes} onToggle={onToggle} />}
        {!menuSlot && sessionMenu}
        {onClose && (
          <button
            type="button"
            onClick={onClose}
            aria-label="Cerrar este chat"
            title="Cerrar este chat"
            className={BAR_BUTTON}
          >
            <IconX size={20} stroke={1.75} />
          </button>
        )}
      </div>
      {menuSlot && createPortal(sessionMenu, menuSlot)}
    </div>
  );
}

/**
 * Un ícono por panel: un toque abre el panel a la derecha del chat y otro lo
 * cierra. Vive en la barra del chat con todo cerrado y arriba de la columna de
 * paneles con alguno abierto (ver `EditorPanel`).
 */
export function PaneToggles({
  openPanes,
  active,
  hiddenPanes = [],
  onToggle,
}: {
  openPanes: PaneId[];
  /** Con pestañas, elegido es el que está al frente; los otros abiertos se ven un poco más claros. */
  active?: PaneId | null;
  hiddenPanes?: PaneId[];
  onToggle: (pane: PaneId) => void;
}) {
  return (
    <>
      {PANE_ORDER.filter((pane) => pane !== 'files' && pane !== 'vault' && !hiddenPanes.includes(pane)).map((pane) => {
        const open = openPanes.includes(pane);
        // El Resumen no es pestaña: elegido mientras está abierto.
        const selected = active === undefined || pane === 'summary' ? open : pane === active;
        return (
          <button
            key={pane}
            type="button"
            onClick={() => onToggle(pane)}
            data-pane-toggle={pane}
            aria-label={PANE_META[pane].label}
            aria-pressed={selected}
            title={PANE_META[pane].label}
            // Los íconos del panel a 18 px (vienen de `PANE_META` a 16, que es el tamaño de los títulos de cada panel).
            className={`flex h-8 w-9 items-center justify-center rounded-md border transition [&>svg]:size-[18px] @max-[480px]/bar:w-6 @max-[480px]/bar:[&>svg]:size-[15px] @max-[360px]/bar:w-5 @max-[360px]/bar:[&>svg]:size-[14px] ${
              selected
                ? 'keycap text-ink'
                : `border-transparent hover:bg-edge/60 hover:text-ink-soft ${open ? 'text-ink-soft' : 'text-ink-muted'}`
            }`}
          >
            {PANE_META[pane].icon}
          </button>
        );
      })}
    </>
  );
}
