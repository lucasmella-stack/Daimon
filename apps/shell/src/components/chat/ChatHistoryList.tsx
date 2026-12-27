import { useRef, useState } from 'react';
import { WorkingIcon } from '../icons/WorkingIcon';
import {
  IconAlertTriangle,
  IconCheck,
  IconChevronDown,
  IconChevronRight,
  IconDots,
  IconFolder,
  IconPalette,
  IconPin,
  IconPinFilled,
  IconPencil,
  IconTrash,
  IconX,
} from '@tabler/icons-react';
import type { Conversation, ConversationColorId, ConversationIconId } from '@daimon/core';
import {
  CONVERSATION_COLORS,
  CONVERSATION_ICONS,
  ConversationIcon,
  conversationColorClasses,
} from './chatHistoryAppearance';
import { Popover } from '../ui/Popover';
import { Menu, type MenuItem } from '../ui/Menu';
import { ConfirmButton } from '../ui/ConfirmButton';
import type { ProjectConversation } from '../../app/projectsApi';

/** Los chats de Proyectos, que Recientes mezcla por fecha con los del chat. */
export interface ProjectChatsProps {
  chats: ProjectConversation[];
  activeId: string | null;
  onSelect: (chat: ProjectConversation) => void;
  onDelete: (chat: ProjectConversation) => void;
}

/** Una conversación que está contestando o cuyo último turno falló. */
export interface ConversationTurn {
  id: string;
  state: 'working' | 'failed';
}

interface ChatHistoryListProps {
  conversations: Conversation[];
  activeConversationId: string | null;
  /** Su ícono va a la derecha de la fila, en lugar de la hora (Lucas, 8/11, como en Código). */
  conversationTurn?: ConversationTurn | null;
  collapsed: boolean;
  onSelect: (id: string) => void;
  onDelete: (id: string) => void;
  onTogglePin: (id: string) => void;
  onRename: (id: string, title: string) => void;
  onUpdateAppearance: (
    id: string,
    appearance: { icon?: ConversationIconId; color?: ConversationColorId },
  ) => void;
  projectChats?: ProjectChatsProps;
}

interface FoldState {
  pinned: boolean;
  recent: boolean;
}

const FOLD_KEY = 'daimon.chat.history.folded';

function readFolded(): FoldState {
  try {
    const raw = JSON.parse(localStorage.getItem(FOLD_KEY) ?? '{}') as Partial<FoldState>;
    return { pinned: raw.pinned === true, recent: raw.recent === true };
  } catch {
    return { pinned: false, recent: false };
  }
}

/** «Fijados ⌄» / «Recientes ⌄»: el nombre chico en gris, y un toque pliega la sección. */
function SectionHeader({ label, folded, onToggle }: { label: string; folded: boolean; onToggle: () => void }) {
  return (
    <button
      type="button"
      onClick={onToggle}
      aria-expanded={!folded}
      className="flex items-center gap-1 px-3 py-1 text-xs text-ink-faint transition hover:text-ink-muted"
    >
      {label}
      {folded ? <IconChevronRight size={12} /> : <IconChevronDown size={12} />}
    </button>
  );
}

type RecentItem =
  | { kind: 'chat'; conv: Conversation; at: number }
  | { kind: 'project'; chat: ProjectConversation; at: number };

function timeAgo(ts: number): string {
  const diff = Date.now() - ts;
  const min = Math.floor(diff / 60000);
  if (min < 1) return 'ahora';
  if (min < 60) return `${min}m`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return `${hr}h`;
  const days = Math.floor(hr / 24);
  if (days < 7) return `${days}d`;
  return new Date(ts).toLocaleDateString('es', { day: 'numeric', month: 'short' });
}

export function ChatHistoryList({
  conversations,
  activeConversationId,
  conversationTurn = null,
  collapsed,
  onSelect,
  onDelete,
  onTogglePin,
  onRename,
  onUpdateAppearance,
  projectChats,
}: ChatHistoryListProps) {
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [folded, setFolded] = useState(readFolded);
  const toggleFold = (section: keyof FoldState) =>
    setFolded((prev) => {
      const next = { ...prev, [section]: !prev[section] };
      try {
        localStorage.setItem(FOLD_KEY, JSON.stringify(next));
      } catch {
        // Sin almacenamiento se pliega igual; sólo no se recuerda.
      }
      return next;
    });
  const [renameValue, setRenameValue] = useState('');

  const pinned = conversations.filter(c => c.pinned);
  const recent = conversations.filter(c => !c.pinned);
  const recentItems: RecentItem[] = [
    ...recent.map((conv): RecentItem => ({ kind: 'chat', conv, at: conv.updatedAt })),
    ...(projectChats?.chats ?? []).map((chat): RecentItem => ({ kind: 'project', chat, at: Date.parse(chat.updated_at) })),
  ].sort((a, b) => b.at - a.at);

  const startRename = (conv: Conversation) => {
    setRenamingId(conv.id);
    setRenameValue(conv.title);
  };

  const commitRename = () => {
    if (renamingId) {
      onRename(renamingId, renameValue);
    }
    setRenamingId(null);
    setRenameValue('');
  };

  if (collapsed) {
    // Collapsed mode: just show pin icons for pinned conversations
    return (
      <div className="space-y-0.5">
        {pinned.map(conv => (
          <CollapsedConversationButton
            key={conv.id}
            conv={conv}
            active={activeConversationId === conv.id}
            onSelect={() => onSelect(conv.id)}
          />
        ))}
        {recent.slice(0, 5).map(conv => (
          <CollapsedConversationButton
            key={conv.id}
            conv={conv}
            active={activeConversationId === conv.id}
            onSelect={() => onSelect(conv.id)}
          />
        ))}
      </div>
    );
  }

  const renderRow = (conv: Conversation) => (
    <ConversationRow
      key={conv.id}
      conv={conv}
      turn={conversationTurn?.id === conv.id ? conversationTurn.state : null}
      isActive={activeConversationId === conv.id}
      renaming={renamingId === conv.id}
      renameValue={renameValue}
      onSelect={() => onSelect(conv.id)}
      onTogglePin={() => onTogglePin(conv.id)}
      onDelete={() => onDelete(conv.id)}
      onRename={() => startRename(conv)}
      onUpdateAppearance={(appearance) => onUpdateAppearance(conv.id, appearance)}
      onRenameValueChange={setRenameValue}
      onRenameCommit={commitRename}
      onRenameCancel={() => { setRenamingId(null); setRenameValue(''); }}
    />
  );

  return (
    <div className="space-y-3">
      {/* Como la lista de Claude: «Fijados ⌄» y «Recientes ⌄» chicos y plegables,
          las filas sólo con el título y, a la derecha, nada salvo un estado que avisar. */}
      {pinned.length > 0 && (
        <div>
          <SectionHeader label="Fijados" folded={folded.pinned} onToggle={() => toggleFold('pinned')} />
          {!folded.pinned && <div className="space-y-0.5">{pinned.map(renderRow)}</div>}
        </div>
      )}

      <div>
        <SectionHeader label="Recientes" folded={folded.recent} onToggle={() => toggleFold('recent')} />
        {folded.recent ? null : recentItems.length === 0 ? (
          <p className="px-3 py-2 text-xs text-ink-faint">
            No hay conversaciones todavía
          </p>
        ) : (
          <div className="space-y-0.5">
            {recentItems.map((item) =>
              item.kind === 'chat' ? renderRow(item.conv) : (
                <ProjectChatRow
                  key={`project:${item.chat.id}`}
                  chat={item.chat}
                  at={item.at}
                  isActive={projectChats?.activeId === item.chat.id}
                  onSelect={() => projectChats?.onSelect(item.chat)}
                  onDelete={() => projectChats?.onDelete(item.chat)}
                />
              ),
            )}
          </div>
        )}
      </div>
    </div>
  );
}

/** Un chat de Proyectos: abrirlo lleva a su proyecto; sólo se puede borrar. */
function ProjectChatRow({
  chat,
  at,
  isActive,
  onSelect,
  onDelete,
}: {
  chat: ProjectConversation;
  at: number;
  isActive: boolean;
  onSelect: () => void;
  onDelete: () => void;
}) {
  const anchorRef = useRef<HTMLButtonElement | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const [confirming, setConfirming] = useState(false);
  return (
    <div>
    <div className={`group relative flex items-center rounded-lg transition ${isActive ? 'bg-edge' : 'hover:bg-edge'}`}>
      <button
        type="button"
        onClick={onSelect}
        title={`${chat.title} · proyecto ${chat.project_name} · ${timeAgo(at)}`}
        className="flex min-w-0 flex-1 items-center gap-2 px-3 py-1.5 text-left"
      >
        <span className={`min-w-0 flex-1 truncate text-base text-ink-soft ${isActive ? 'text-ink' : ''}`}>{chat.title}</span>
        {/* El proyecto, como un ícono a la derecha: el nombre está en el tooltip. */}
        <span role="img" aria-label={`Proyecto ${chat.project_name}`} className="flex size-4 shrink-0 items-center justify-center text-ink-faint">
          <IconFolder size={14} stroke={1.75} />
        </span>
      </button>
      <button
        ref={anchorRef}
        type="button"
        onClick={() => setMenuOpen((prev) => !prev)}
        aria-label={`Opciones de ${chat.title}`}
        title="Opciones del chat"
        className={`shrink-0 rounded p-1 transition ${
          menuOpen ? 'text-ink-soft' : 'text-ink-faint opacity-0 group-hover:opacity-100 hover:text-ink-soft'
        }`}
      >
        <IconDots size={14} />
      </button>
      <Popover open={menuOpen} onOpenChange={setMenuOpen} anchorRef={anchorRef} placement="bottom-end">
        {/* El mismo menú que los otros chats: Eliminar en rojo; la pregunta va debajo del chat. */}
        <Menu
          aria-label={`Opciones de ${chat.title}`}
          onClose={() => setMenuOpen(false)}
          items={[{ id: 'delete', icon: <IconTrash size={13} />, label: 'Eliminar', danger: true, onSelect: () => setConfirming(true) }]}
        />
      </Popover>
    </div>
      {confirming && (
        <div className="flex justify-end px-1 pb-1 pt-0.5">
          <ConfirmButton
            label="Eliminar"
            question="¿Eliminar?"
            confirmLabel="Eliminar"
            doneLabel="Eliminado"
            danger
            startAsking
            onSettle={() => setConfirming(false)}
            onConfirm={onDelete}
          />
        </div>
      )}
    </div>
  );
}

function CollapsedConversationButton({
  conv,
  active,
  onSelect,
}: {
  conv: Conversation;
  active: boolean;
  onSelect: () => void;
}) {
  const color = conversationColorClasses(conv.color);
  return (
    <button
      type="button"
      onClick={onSelect}
      title={conv.title}
      className={`flex w-full items-center justify-center rounded-lg py-2 transition ${
        active ? `${color.activeBg} ${color.icon}` : `${color.icon} hover:bg-edge`
      }`}
    >
      <ConversationIcon id={conv.icon} size={16} />
    </button>
  );
}

interface ConversationRowProps {
  conv: Conversation;
  turn?: ConversationTurn['state'] | null;
  isActive: boolean;
  renaming: boolean;
  renameValue: string;
  onSelect: () => void;
  onTogglePin: () => void;
  onDelete: () => void;
  onRename: () => void;
  onUpdateAppearance: (appearance: { icon?: ConversationIconId; color?: ConversationColorId }) => void;
  onRenameValueChange: (v: string) => void;
  onRenameCommit: () => void;
  onRenameCancel: () => void;
}

function ConversationRow({
  conv,
  turn = null,
  isActive,
  renaming,
  renameValue,
  onSelect,
  onTogglePin,
  onDelete,
  onRename,
  onUpdateAppearance,
  onRenameValueChange,
  onRenameCommit,
  onRenameCancel,
}: ConversationRowProps) {
  const color = conversationColorClasses(conv.color);
  const anchorRef = useRef<HTMLButtonElement | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const [appearanceOpen, setAppearanceOpen] = useState(false);
  const [confirming, setConfirming] = useState(false);

  if (renaming) {
    return (
      <div className="flex items-center gap-1 px-3 py-1.5">
        <input
          autoFocus
          value={renameValue}
          onChange={(e) => onRenameValueChange(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') onRenameCommit();
            if (e.key === 'Escape') onRenameCancel();
          }}
          className="flex-1 rounded-lg bg-field px-2 py-1 text-xs text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent"
        />
        <button
          type="button"
          onClick={onRenameCommit}
          className="rounded p-1 text-emerald-400 hover:bg-edge"
        >
          <IconCheck size={14} />
        </button>
        <button
          type="button"
          onClick={onRenameCancel}
          className="rounded p-1 text-ink-faint hover:bg-edge"
        >
          <IconX size={14} />
        </button>
      </div>
    );
  }

  const menuItems: MenuItem[] = [
    {
      id: 'pin',
      icon: conv.pinned ? <IconPinFilled size={13} /> : <IconPin size={13} />,
      label: conv.pinned ? 'Desfijar' : 'Fijar arriba',
      onSelect: onTogglePin,
    },
    {
      id: 'rename',
      icon: <IconPencil size={13} />,
      label: 'Renombrar',
      onSelect: onRename,
    },
    {
      id: 'appearance',
      icon: <IconPalette size={13} />,
      label: 'Icono y color',
      onSelect: () => setAppearanceOpen(true),
    },
    // Una fila más del menú, en rojo y al pie; la pregunta va debajo del chat (el
    // botón con borde adentro del menú era un contenedor dentro de otro y no se distinguía).
    { id: 'delete', icon: <IconTrash size={13} />, label: 'Eliminar', danger: true, divider: true, onSelect: () => setConfirming(true) },
  ];

  return (
    <div>
      <div
        className={`group relative flex items-center rounded-lg transition ${
          isActive ? color.activeBg : 'hover:bg-edge'
        }`}
      >
        <button
          type="button"
          onClick={onSelect}
          title={`${conv.title} · ${timeAgo(conv.updatedAt)}`}
          className="flex min-w-0 flex-1 items-center gap-2 px-3 py-1.5 text-left"
        >
          {/* Sólo los fijados llevan su ícono (y su color), como en Claude. */}
          {conv.pinned && (
            <span className={`shrink-0 ${color.icon}`}>
              <ConversationIcon id={conv.icon} size={16} />
            </span>
          )}
          <span className={`flex-1 truncate text-base ${isActive ? `font-medium ${color.title}` : color.title}`}>
            {conv.title}
          </span>
          {turn === 'working' ? (
            // El ícono de «trabajando» de toda la app, en vez del punto que latía.
            <span title="Contestando" className="flex size-4 shrink-0 items-center justify-center text-ink-soft">
              <WorkingIcon size={13} label="Contestando" />
            </span>
          ) : turn === 'failed' ? (
            <span role="img" aria-label="Falló" title="Falló el último turno" className="flex size-4 shrink-0 items-center justify-center text-rose-400">
              <IconAlertTriangle size={14} stroke={1.75} />
            </span>
          ) : null}
        </button>

        {/* Actions menu trigger */}
        <button
          ref={anchorRef}
          type="button"
          onClick={() => {
            setAppearanceOpen(false);
            setMenuOpen((prev) => !prev);
          }}
          aria-label={`Opciones de ${conv.title}`}
          title="Opciones del chat"
          className={`shrink-0 rounded p-1 transition ${
            menuOpen || appearanceOpen
              ? 'text-ink-soft'
              : 'text-ink-faint opacity-0 group-hover:opacity-100 hover:text-ink-soft'
          }`}
        >
          <IconDots size={14} />
        </button>

        {/* Menú de acciones: Popover + Menu estándar. */}
        <Popover
          open={menuOpen}
          onOpenChange={setMenuOpen}
          anchorRef={anchorRef}
          placement="bottom-end"
        >
          <Menu
            items={menuItems}
            aria-label={`Opciones de ${conv.title}`}
            onClose={() => setMenuOpen(false)}
          />
        </Popover>

        {/* Icono y color: no es una lista de acciones, va en su propio Popover. */}
        <Popover
          open={appearanceOpen}
          onOpenChange={setAppearanceOpen}
          anchorRef={anchorRef}
          placement="bottom-end"
          role="dialog"
          aria-label="Icono y color"
        >
          <div className="w-52 p-1">
            <p className="mb-1.5 text-2xs uppercase tracking-wider text-ink-faint">Icono</p>
            <div className="grid grid-cols-4 gap-1">
              {CONVERSATION_ICONS.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  title={item.label}
                  onClick={() => onUpdateAppearance({ icon: item.id })}
                  className={`flex h-7 items-center justify-center rounded-md border transition ${
                    (conv.icon ?? 'message') === item.id
                      ? `border-edge bg-edge ${color.icon}`
                      : 'border-transparent text-ink-faint hover:bg-edge'
                  }`}
                >
                  <ConversationIcon id={item.id} size={14} />
                </button>
              ))}
            </div>
            <p className="mb-1.5 mt-2 text-2xs uppercase tracking-wider text-ink-faint">Color</p>
            <div className="grid grid-cols-7 gap-1">
              {CONVERSATION_COLORS.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  title={item.label}
                  onClick={() => onUpdateAppearance({ color: item.id })}
                  className={`h-5 rounded-full ${item.swatch} ${
                    (conv.color ?? 'slate') === item.id ? `ring-2 ring-offset-1 ring-offset-surface-raised ${conversationColorClasses(item.id).ring}` : ''
                  }`}
                />
              ))}
            </div>
          </div>
        </Popover>
      </div>
      {confirming && (
        <div className="flex justify-end px-1 pb-1 pt-0.5">
          <ConfirmButton
            label="Eliminar"
            question="¿Eliminar el chat?"
            confirmLabel="Eliminar"
            doneLabel="Eliminado"
            danger
            startAsking
            onSettle={() => setConfirming(false)}
            onConfirm={onDelete}
          />
        </div>
      )}
    </div>
  );
}
