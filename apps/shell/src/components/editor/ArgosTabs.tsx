import { useEffect, useMemo, useRef, useState } from 'react';
import { IconX } from '@tabler/icons-react';
import type { AgentRunSummary, AgentSessionSummary } from '@daimon/core';

import { ARGOS_COLOR_NAMES, ARGOS_COLORS, closeTab, colorTab, neighborOf, placeTab, pruneTabs, useArgos } from '../../app/argos';
import { sessionRunStates } from '../../app/sessionStatus';
import { groupSessionsByRepo } from '../../app/shell/repoTree';
import { Menu, type MenuItem } from '../ui/Menu';
import { Popover } from '../ui/Popover';
import { SessionStatusIcon } from './AgentSessionsRail';
import { SESSION_DRAG_TYPE } from './sessionDrag';

/**
 * Las pestañas del modo Argos: una por sesión en curso, de cualquier proyecto, cada una con su color.
 * Se agregan eligiendo una sesión en la lista o soltándola acá, y se reordenan arrastrándolas. Con
 * doble clic se les cambia el nombre; con el botón derecho, también el color.
 */
export function ArgosTabs({
  sessions,
  activeId,
  busy,
  runs = [],
  installRoot,
  onSelect,
  onRename,
}: {
  sessions: AgentSessionSummary[];
  activeId: string | null;
  /** La sesión del frente está trabajando (el chat lo sabe antes que el host). */
  busy: boolean;
  runs?: AgentRunSummary[];
  installRoot?: string;
  onSelect: (id: string) => void;
  onRename: (id: string, title: string) => void;
}) {
  const { tabs } = useArgos();
  const barRef = useRef<HTMLDivElement | null>(null);
  /** Dónde caería lo que se arrastra: el lugar entre las pestañas y su posición en la barra. */
  const [drop, setDrop] = useState<{ index: number; left: number } | null>(null);

  const [renaming, setRenaming] = useState<string | null>(null);
  const [menuFor, setMenuFor] = useState<string | null>(null);
  const menuAnchor = useRef<HTMLElement | null>(null);

  const states = useMemo(() => sessionRunStates(runs), [runs]);
  const byId = useMemo(() => new Map(sessions.map((session) => [session.id, session])), [sessions]);
  const repoOf = useMemo(() => {
    const names = new Map<string, string>();
    for (const repo of groupSessionsByRepo(sessions, { installRoot, mainRepoName: 'daimon' })) {
      for (const session of repo.sessions) names.set(session.id, repo.name);
    }
    return names;
  }, [installRoot, sessions]);
  const open = tabs.flatMap(({ id, color }) => {
    const session = byId.get(id);
    return session && (!session.archived || id === activeId) ? [{ session, color }] : [];
  });
  const openIds = open.map(({ session }) => session.id);

  // La del frente siempre tiene pestaña. Depende de cuál es, no de las pestañas: si no, cerrarla la
  // volvía a agregar antes de pasar a la vecina.
  const activeKnown = activeId !== null && byId.has(activeId);
  useEffect(() => {
    if (activeKnown && activeId) placeTab(activeId);
  }, [activeId, activeKnown]);
  useEffect(() => pruneTabs([...byId.keys()]), [byId]);

  // La elegida con el teclado o desde la lista puede quedar fuera de la vista.
  useEffect(() => {
    barRef.current?.querySelector('[data-argos-tab][data-selected]')?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
  }, [activeId, tabs.length]);

  const close = (id: string) => {
    const next = id === activeId ? neighborOf(openIds, id) : null;
    if (next) onSelect(next);
    closeTab(id);
  };

  const menuTab = open.find(({ session }) => session.id === menuFor);
  const menuItems: MenuItem[] = menuTab
    ? [
        { id: 'rename', label: 'Cambiar nombre', onSelect: () => setRenaming(menuTab.session.id) },
        {
          id: 'color',
          label: 'Cambiar color',
          onSelect: () => {},
          submenu: ARGOS_COLORS.map((tint, color) => ({
            id: tint,
            label: ARGOS_COLOR_NAMES[color]!,
            icon: <span aria-hidden className="block h-3.5 w-3.5 rounded-full" style={{ backgroundColor: tint }} />,
            checked: color === menuTab.color,
            onSelect: () => colorTab(menuTab.session.id, color),
          })),
        },
      ]
    : [];

  const dropAt = (clientX: number) => {
    const bar = barRef.current!;
    const cells = [...bar.querySelectorAll<HTMLElement>('[data-argos-tab]')].map((cell) => cell.getBoundingClientRect());
    const found = cells.findIndex((cell) => clientX < cell.left + cell.width / 2);
    const visible = found < 0 ? cells.length : found;
    const edge = cells[visible]?.left ?? cells.at(-1)?.right ?? 0;
    // Entre las visibles puede haber alguna archivada: el lugar se cuenta sobre las guardadas.
    const before = openIds[visible];
    const index = before === undefined ? tabs.length : tabs.findIndex((tab) => tab.id === before);
    return { index, left: Math.max(0, edge - bar.getBoundingClientRect().left + bar.scrollLeft - 1) };
  };
  const accepts = (event: React.DragEvent) => event.dataTransfer.types.includes(SESSION_DRAG_TYPE);

  // También al entrar: soltando apenas se llega, el navegador no alcanza a mandar otro `dragover`.
  const dragOver = (event: React.DragEvent) => {
    if (!accepts(event)) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'copy';
    const next = dropAt(event.clientX);
    setDrop((prev) => (prev?.index === next.index && prev.left === next.left ? prev : next));
  };

  const onKeyDown = (event: React.KeyboardEvent, id: string) => {
    if (event.key !== 'ArrowRight' && event.key !== 'ArrowLeft') return;
    event.preventDefault();
    const next = openIds[(openIds.indexOf(id) + (event.key === 'ArrowRight' ? 1 : -1) + openIds.length) % openIds.length];
    if (!next || next === id) return;
    onSelect(next);
    [...(barRef.current?.querySelectorAll<HTMLElement>('[role="tab"]') ?? [])][openIds.indexOf(next)]?.focus();
  };

  return (
    <div
      ref={barRef}
      role="tablist"
      aria-label="Sesiones en curso"
      tabIndex={-1}
      className="relative flex h-12 shrink-0 items-stretch outline-none overflow-x-auto border-b border-divider [scrollbar-width:none]"
      onDragEnter={dragOver}
      onDragOver={dragOver}
      onDragLeave={(event) => {
        if (!barRef.current?.contains(event.relatedTarget as Node | null)) setDrop(null);
      }}
      onDrop={(event) => {
        if (!accepts(event)) return;
        event.preventDefault();
        setDrop(null);
        const id = event.dataTransfer.getData(SESSION_DRAG_TYPE);
        if (!byId.has(id)) return;
        placeTab(id, dropAt(event.clientX).index);
        if (id !== activeId) onSelect(id);
      }}
    >
      {open.map(({ session, color }) => {
        const selected = session.id === activeId;
        const repo = repoOf.get(session.id);
        const tint = ARGOS_COLORS[color]!;
        return (
          <div
            key={session.id}
            data-argos-tab={session.id}
            data-selected={selected ? '' : undefined}
            draggable={renaming !== session.id}
            onContextMenu={(event) => {
              if (renaming === session.id) return;
              event.preventDefault();
              menuAnchor.current = event.currentTarget;
              setMenuFor(session.id);
            }}
            onDragStart={(event) => {
              event.dataTransfer.setData(SESSION_DRAG_TYPE, session.id);
              event.dataTransfer.effectAllowed = 'copy';
            }}
            onDragEnd={() => setDrop(null)}
            style={selected ? { backgroundColor: `color-mix(in srgb, ${tint} 15%, transparent)` } : undefined}
            className={`relative flex min-w-32 basis-68 items-center border-r border-divider transition-colors ${
              selected ? 'text-ink' : 'text-ink-muted hover:text-ink'
            }`}
          >
            <span aria-hidden data-argos-color className={`absolute inset-x-0 top-0 h-[3px] ${selected ? '' : 'opacity-70'}`} style={{ backgroundColor: tint }} />
            {renaming === session.id && (
              <TabName
                title={session.title}
                onDone={(title) => {
                  setRenaming(null);
                  if (title) onRename(session.id, title);
                }}
              />
            )}
            <button
              type="button"
              role="tab"
              hidden={renaming === session.id}
              aria-selected={selected}
              aria-label={repo ? `${session.title}, ${repo}` : session.title}
              title={session.title}
              tabIndex={selected || !openIds.includes(activeId ?? '') ? 0 : -1}
              onClick={() => onSelect(session.id)}
              onDoubleClick={() => setRenaming(session.id)}
              onAuxClick={(event) => {
                if (event.button === 1 && open.length > 1) close(session.id);
              }}
              onKeyDown={(event) => onKeyDown(event, session.id)}
              className="flex h-full min-w-0 flex-1 items-center gap-2 pl-3 pr-2 text-left [&[hidden]]:hidden focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent"
            >
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm leading-tight">{session.title}</span>
                {repo && <span className="block truncate text-2xs leading-tight text-ink-faint">{repo}</span>}
              </span>
              <SessionStatusIcon
                working={(selected && busy) || states[session.id] === 'working'}
                state={states[session.id]}
                pr={session.pr}
                unread={Boolean(session.unread)}
              />
            </button>
            {open.length > 1 && (
              <button
                type="button"
                onClick={() => close(session.id)}
                aria-label={`Cerrar la pestaña ${session.title}`}
                title="Cerrar la pestaña"
                className="mr-1.5 flex h-5 w-5 shrink-0 items-center justify-center rounded text-ink-faint transition hover:bg-edge hover:text-ink"
              >
                <IconX size={13} stroke={2} />
              </button>
            )}
          </div>
        );
      })}
      {drop && <span aria-hidden data-argos-mark className="pointer-events-none absolute inset-y-0 z-10 w-[3px] rounded-full bg-ink" style={{ left: drop.left }} />}
      <Popover open={menuTab !== undefined} onOpenChange={(next) => !next && setMenuFor(null)} anchorRef={menuAnchor} placement="bottom-start">
        {menuTab && <Menu items={menuItems} onClose={() => setMenuFor(null)} aria-label={`Opciones de ${menuTab.session.title}`} className="w-52" />}
      </Popover>
    </div>
  );
}

/** El nombre de la pestaña mientras se cambia: Enter o salir lo guarda, Escape lo deja como estaba. */
function TabName({ title, onDone }: { title: string; onDone: (title: string | null) => void }) {
  const [value, setValue] = useState(title);
  const input = useRef<HTMLInputElement | null>(null);
  useEffect(() => {
    input.current?.focus();
    input.current?.select();
  }, []);
  const finish = (save: boolean) => {
    const next = value.trim();
    onDone(save && next && next !== title ? next : null);
  };
  return (
    <input
      ref={input}
      value={value}
      aria-label={`Nuevo nombre de ${title}`}
      onChange={(event) => setValue(event.target.value)}
      onBlur={() => finish(true)}
      onKeyDown={(event) => {
        if (event.key === 'Enter') finish(true);
        if (event.key === 'Escape') finish(false);
      }}
      className="mx-2 h-8 min-w-0 flex-1 rounded-lg bg-field px-2 text-sm text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent"
    />
  );
}
