import type { AgentSessionSummary } from '@daimon/core';

import { PROGRAM_LABELS, resolveSessionFolder, type DesktopOpeners, type ProgramId } from '../../app/desktopOpeners';
import type { MenuItem } from '../ui/Menu';
import { messageOf } from '../../app/errorText';

export interface AgentSessionFlags {
  pinned?: boolean;
  archived?: boolean;
  unread?: boolean;
}

export interface SessionMenuActions {
  /** El modo Argos: entrar con esta sesión o, si ya es una de sus pestañas, salir. */
  argos?: { active: boolean; toggle: () => void };
  /** Abrirla en una columna al lado (no se ofrece para las que ya se ven). */
  openSplit?: () => void;
  /** Sólo en la app de escritorio (ver `openerActions`). */
  openWindow?: () => void;
  openIn?: { program: ProgramId; onSelect: () => void }[];
  rename?: () => void;
  setFlags?: (flags: AgentSessionFlags) => void;
  move?: (step: -1 | 1) => void;
  canMoveUp: boolean;
  canMoveDown: boolean;
  /** Elige borrar; la pregunta la hace quien abre el menú, fuera de él. */
  remove?: () => void;
}

/**
 * Las opciones de una sesión de Código, iguales en el "…" de la lista y en el
 * ⋮ de la barra del chat, en el orden de Claude Code, sin íconos (8/11). Eliminar
 * va al pie, en rojo; la confirmación no vive en el menú, porque cerrarlo
 * durante la ventana de deshacer cancelaba un borrado ya confirmado.
 */
export function sessionMenuItems(session: AgentSessionSummary, actions: SessionMenuActions): MenuItem[] {
  const { rename, setFlags, move } = actions;
  const items: MenuItem[] = [];
  // Primero y aparte: cambia la vista entera, no la sesión.
  if (actions.argos && !session.archived) {
    items.push({ id: 'argos', label: actions.argos.active ? 'Salir del modo Argos' : 'Modo Argos', onSelect: actions.argos.toggle });
  }
  // Todo lo de abrir va en un submenú, como "Abrir en" de Claude: el desplegable
  // queda corto.
  const open: MenuItem[] = [];
  if (actions.openSplit) {
    open.push({ id: 'split', label: 'Abrir al lado', onSelect: actions.openSplit });
  }
  if (actions.openWindow) {
    open.push({ id: 'window', label: 'Nueva ventana', onSelect: actions.openWindow });
  }
  (actions.openIn ?? []).forEach(({ program, onSelect }, index) => {
    open.push({
      id: `open-${program}`,
      label: PROGRAM_LABELS[program],
      section: index === 0 ? 'Abrir en' : undefined,
      onSelect,
    });
  });
  if (open.length > 0) {
    items.push({ id: 'open', label: 'Abrir en', submenu: open, onSelect: () => {} });
  }
  if (rename) {
    items.push({ id: 'rename', label: 'Cambiar nombre', onSelect: rename });
  }
  if (setFlags) {
    items.push(
      {
        id: 'pin',
        label: session.pinned ? 'Desfijar' : 'Fijar',
        onSelect: () => setFlags({ pinned: !session.pinned }),
      },
      {
        id: 'unread',
        label: session.unread ? 'Marcar como leído' : 'Marcar como no leído',
        onSelect: () => setFlags({ unread: !session.unread }),
      },
    );
  }
  if (move && actions.canMoveUp) {
    items.push({ id: 'up', label: 'Mover hacia arriba', onSelect: () => move(-1) });
  }
  if (move && actions.canMoveDown) {
    items.push({ id: 'down', label: 'Mover hacia abajo', onSelect: () => move(1) });
  }
  if (setFlags) {
    items.push({
      id: 'archive',
      label: session.archived ? 'Desarchivar' : 'Archivar',
      onSelect: () => setFlags({ archived: !session.archived }),
    });
  }
  if (actions.remove) {
    items.push({
      id: 'delete',
      label: 'Eliminar',
      danger: true,
      divider: items.length > 0,
      onSelect: actions.remove,
    });
  }
  if (items[0]?.id === 'argos' && items[1]) items[1] = { ...items[1], divider: true };
  return items;
}

/**
 * "Nueva ventana" y "Abrir en…" para una sesión, armados con lo que da la app
 * de escritorio. Fuera de ella no hay nada; sin saber dónde está la carpeta de
 * la sesión (la instalación todavía no respondió) no se ofrece abrirla. Un
 * programa que no abre se avisa con `onError`.
 */
export function openerActions(
  session: AgentSessionSummary,
  openers: DesktopOpeners | null,
  installRoot: string,
  onError: (message: string) => void,
): Pick<SessionMenuActions, 'openWindow' | 'openIn'> {
  if (!openers) return {};
  const report = (action: Promise<unknown>) => {
    action.catch((cause: unknown) => onError(messageOf(cause)));
  };
  const folder = resolveSessionFolder(session.workspace, installRoot);
  return {
    openWindow: () => report(openers.openWindow(session.id, session.title)),
    openIn: folder
      ? openers.programs.map((program) => ({ program, onSelect: () => report(openers.openIn(program, folder)) }))
      : undefined,
  };
}
