import { useRef, useState, type ReactNode } from "react";
import { IconArchive, IconArrowBackUp, IconDots, IconTrash } from "@tabler/icons-react";

import { notify } from "../../app/notify";
import { ConfirmButton } from "../ui/ConfirmButton";
import { Menu, type MenuItem } from "../ui/Menu";
import { Popover } from "../ui/Popover";
import { botTimeAgo } from "./botTime";

/** Lo que se le puede hacer a un bot desde el costado. Sin acciones, la fila no lleva «…». */
export interface BotRowActions {
  onArchive?: () => Promise<void>;
  onRestore?: () => Promise<void>;
  /** Borra el bot para siempre; devuelve el motivo si el host no lo dejó. */
  onDelete?: () => Promise<string | null>;
}

/**
 * Una fila de la sección Bots: la cara, el nombre y cuándo habló (o el punto de sin leer). Al pasar
 * el mouse, el «…» con Archivar (o Restaurar) y Eliminar, como los chats. Eliminar
 * pregunta debajo de la fila antes de borrar.
 */
export function BotSidebarRow({
  name,
  picture,
  at,
  active,
  dimmed = false,
  unread = 0,
  archived = false,
  onSelect,
  actions,
}: {
  name: string;
  picture: ReactNode;
  at: string;
  active: boolean;
  dimmed?: boolean;
  unread?: number;
  archived?: boolean;
  onSelect: () => void;
  actions?: BotRowActions;
}) {
  const anchorRef = useRef<HTMLButtonElement | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const items = actions ? menuItems(actions, archived, () => setConfirming(true)) : [];

  const remove = async () => {
    const problem = await actions?.onDelete?.();
    if (problem) notify(problem, "error");
  };

  return (
    <div>
      <div className={`group relative flex items-center rounded-lg transition ${active ? "bg-edge" : "hover:bg-edge"}`}>
        <button
          type="button"
          onClick={onSelect}
          aria-current={active ? "page" : undefined}
          className={`flex min-w-0 flex-1 items-center gap-2 px-3 py-1.5 text-left ${dimmed ? "opacity-55" : ""}`}
        >
          {picture}
          <span className={`flex-1 truncate text-xs ${active || unread > 0 ? "font-medium text-ink" : "text-ink-soft"}`}>
            {name}
          </span>
          {unread > 0 ? (
            // Lo que el bot dijo solo y no se leyó: un punto del acento, como en el teléfono.
            <span aria-label={`${unread} sin leer`} className="h-1.5 w-1.5 shrink-0 rounded-full bg-accent" />
          ) : (
            at && (
              <span className={`shrink-0 text-2xs text-ink-faint ${items.length > 0 ? "group-hover:hidden" : ""}`}>
                {botTimeAgo(at)}
              </span>
            )
          )}
        </button>
        {items.length > 0 && (
          <>
            <button
              ref={anchorRef}
              type="button"
              onClick={() => setMenuOpen((open) => !open)}
              aria-label={`Opciones de ${name}`}
              title="Opciones del bot"
              className={`mr-1 shrink-0 rounded p-1 transition ${
                menuOpen ? "text-ink-soft" : "text-ink-faint opacity-0 group-hover:opacity-100 hover:text-ink-soft"
              }`}
            >
              <IconDots size={14} />
            </button>
            <Popover open={menuOpen} onOpenChange={setMenuOpen} anchorRef={anchorRef} placement="bottom-end">
              <Menu aria-label={`Opciones de ${name}`} onClose={() => setMenuOpen(false)} items={items} />
            </Popover>
          </>
        )}
      </div>
      {confirming && (
        <div className="flex justify-end px-1 pb-1 pt-0.5">
          <ConfirmButton
            label="Eliminar"
            question="¿Eliminar para siempre?"
            confirmLabel="Eliminar"
            doneLabel="Eliminado"
            danger
            startAsking
            onSettle={() => setConfirming(false)}
            onConfirm={remove}
          />
        </div>
      )}
    </div>
  );
}

function menuItems(actions: BotRowActions, archived: boolean, askDelete: () => void): MenuItem[] {
  const items: MenuItem[] = [];
  if (archived && actions.onRestore) {
    const restore = actions.onRestore;
    items.push({ id: "restore", icon: <IconArrowBackUp size={13} />, label: "Restaurar", onSelect: () => void restore() });
  }
  if (!archived && actions.onArchive) {
    const archive = actions.onArchive;
    items.push({ id: "archive", icon: <IconArchive size={13} />, label: "Archivar", onSelect: () => void archive() });
  }
  if (actions.onDelete) {
    items.push({
      id: "delete",
      icon: <IconTrash size={13} />,
      label: "Eliminar",
      danger: true,
      divider: items.length > 0,
      onSelect: askDelete,
    });
  }
  return items;
}
