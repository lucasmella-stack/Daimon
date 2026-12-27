import { useEffect, useRef, useState } from "react";
import { WorkingIcon } from "../icons/WorkingIcon";
import {
  IconAlertTriangle,
  IconChevronDown,
  IconChevronRight,
  IconDots,
  IconGitMerge,
  IconGitPullRequest,
  IconGitPullRequestDraft,
  IconHandStop,
  IconPinFilled,
  IconPlayerPause,
  IconPlus,
} from "@tabler/icons-react";
import type { AgentSessionPr, AgentSessionSummary } from "@daimon/core";
import type { SessionRunState } from "../../app/sessionStatus";
import { SESSION_DRAG_TYPE } from "./sessionDrag";

import { canMove, movePatches, sortSessions } from "../../app/sessionOrder";
import { sessionMenuItems, type AgentSessionFlags, type SessionMenuActions } from "./sessionMenu";
import { ConfirmButton } from "../ui/ConfirmButton";
import { Menu, type MenuItem } from "../ui/Menu";
import { Popover } from "../ui/Popover";
import { messageOf } from "../../app/errorText";

export type { AgentSessionFlags } from "./sessionMenu";

/**
 * Una lista de sesiones de Código en la barra izquierda. ShellSidebar monta una
 * "Modo Argos" si está prendido, "Fijadas" (las fijadas de todos los repos, sin "+") y una por repo con
 * las demás. La activa, mientras trabaja, muestra una pantallita en movimiento;
 * las quietas, un punto. Cada pedido arranca su propia sesión (lo decide el
 * host); el "+" de un repo abre una vacía.
 *
 * Cada fila tiene un "…" con las opciones de `sessionMenuItems`, las mismas que
 * el ⋮ de la barra del chat. Mover hacia arriba/abajo ordena dentro de la lista
 * que recibe (que es el grupo completo), y las archivadas se esconden detrás de
 * "Archivadas (n)", al pie.
 */
interface AgentSessionsRailProps {
  sessions: AgentSessionSummary[];
  activeId: string | null;
  /** True while the active session's agent is running a turn. */
  busy: boolean;
  /** En qué anda cada sesión por su última corrida (`sessionRunStates`): el ícono de adelante. */
  states?: Record<string, SessionRunState>;
  title?: string;
  /** Fila de repositorio plegable, como en el panel de código. */
  collapsible?: boolean;
  onSelect: (id: string) => void;
  /** El "+" de la fila: sin él no hay (la lista "Fijadas" no es de un repo). */
  onNew?: () => void;
  /** Row actions. The menu is only rendered when at least one is provided. */
  onRename?: (id: string, title: string) => void | Promise<unknown>;
  /** También lleva el orden manual (`order`) cuando se mueve una sesión. */
  onSetFlags?: (id: string, flags: AgentSessionFlags & { order?: number }) => void | Promise<unknown>;
  /** Rejections (e.g. host 409 "run activo") are shown in red under the row. */
  onDelete?: (id: string) => void | Promise<unknown>;
  /** Abrir una sesión en el lado derecho de la vista dividida. */
  onOpenSplit?: (id: string) => void;
  /** Las sesiones que ya se ven en columnas al lado: no se ofrece abrirlas de nuevo. */
  sideIds?: string[];
  /** Entra al modo Argos con esa sesión, o sale si ya es una de sus pestañas. */
  onToggleArgos?: (id: string) => void;
  /** Las pestañas del modo Argos; vacío si está apagado. */
  argosIds?: readonly string[];
  /** La lista del modo Argos: el color y el proyecto de cada una. Va en el orden recibido, el de las pestañas. */
  marks?: ReadonlyMap<string, { color: string; repo?: string }>;
  /** Las de esta misma lista que se ven arriba, en la del modo Argos: cuentan para el orden y para no decir «vacío». */
  above?: AgentSessionSummary[];
  /** "Nueva ventana" y "Abrir en…" de una sesión (sólo en la app de escritorio, ver `openerActions`). */
  openers?: (session: AgentSessionSummary) => Pick<SessionMenuActions, "openWindow" | "openIn">;
}

function relativeTime(ts: number, now: number): string {
  const s = Math.max(0, Math.floor((now - ts) / 1000));
  if (s < 60) return "ahora";
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h`;
  return `${Math.floor(h / 24)}d`;
}


function errorText(cause: unknown): string {
  return messageOf(cause);
}

export function AgentSessionsRail({
  sessions,
  activeId,
  busy,
  states = {},
  title = "Sesiones",
  collapsible = false,
  onSelect,
  onNew,
  onRename,
  onSetFlags,
  onDelete,
  onOpenSplit,
  openers,
  sideIds = [],
  onToggleArgos,
  argosIds = [],
  marks,
  above = [],
}: AgentSessionsRailProps) {
  // Date.now() is fine here (render-time display only, never persisted).
  const now = Date.now();
  const [menuFor, setMenuFor] = useState<string | null>(null);
  const menuAnchorRef = useRef<HTMLButtonElement | null>(null);
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState("");
  const [showArchived, setShowArchived] = useState(false);
  const [collapsed, setCollapsed] = useState(false);
  const [errors, setErrors] = useState<Record<string, string>>({});
  /** La sesión cuya fila pregunta si borrarla (se eligió Eliminar en su menú). */
  const [confirmingDelete, setConfirmingDelete] = useState<string | null>(null);
  /** El ⋯ de la fila que pregunta: ahí vuelve el foco cuando se resuelve. */
  const confirmAnchor = useRef<HTMLElement | null>(null);
  const refocus = useRef<HTMLElement | null>(null);
  useEffect(() => {
    if (confirmingDelete !== null) return;
    const target = refocus.current;
    refocus.current = null;
    // Sólo si el foco quedó huérfano: no se le roba a otro menú abierto.
    if (target && (document.activeElement === null || document.activeElement === document.body)) target.focus();
  }, [confirmingDelete]);
  const canManage = Boolean(onRename || onSetFlags || onDelete);

  const current = sessions.filter((s) => !s.archived);
  const visible = marks ? current : sortSessions(current);
  const archived = sortSessions(sessions.filter((s) => s.archived));
  // Si la fila que preguntaba deja de verse (archivada, plegada, borrada por
  // otro lado), la pregunta se descarta: no revive al volver a mostrarla.
  const shownIds = (collapsed ? [] : [...visible, ...(showArchived ? archived : [])]).map((s) => s.id).join("\n");
  useEffect(() => {
    if (confirmingDelete !== null && !shownIds.split("\n").includes(confirmingDelete)) setConfirmingDelete(null);
  }, [confirmingDelete, shownIds]);

  const setError = (id: string, message: string | null) => {
    setErrors((current) => {
      const next = { ...current };
      if (message) next[id] = message;
      else delete next[id];
      return next;
    });
  };

  /** Runs a row action, surfacing a rejection under that row instead of losing it. */
  const runAction = async (id: string, action: () => void | Promise<unknown>) => {
    setError(id, null);
    try {
      await action();
    } catch (cause) {
      setError(id, errorText(cause));
    }
  };

  const startRename = (s: AgentSessionSummary) => {
    setMenuFor(null);
    setRenamingId(s.id);
    setRenameValue(s.title);
  };
  const commitRename = (s: AgentSessionSummary) => {
    const next = renameValue.trim();
    setRenamingId(null);
    if (!next || next === s.title) return;
    void runAction(s.id, () => onRename?.(s.id, next));
  };
  const cancelRename = () => setRenamingId(null);

  const setFlags = (s: AgentSessionSummary, flags: AgentSessionFlags) => {
    setMenuFor(null);
    void runAction(s.id, () => onSetFlags?.(s.id, flags));
  };

  /** Su grupo en la lista: las visibles con el mismo estado de fijada. */
  const groupOf = (s: AgentSessionSummary) => visible.filter((x) => Boolean(x.pinned) === Boolean(s.pinned));
  const moveSession = (s: AgentSessionSummary, step: -1 | 1) => {
    setMenuFor(null);
    const group = groupOf(s);
    const hidden = above.filter((x) => Boolean(x.pinned) === Boolean(s.pinned));
    const patches = movePatches(group, s.id, step, sortSessions([...group, ...hidden]));
    void runAction(s.id, () => Promise.all(patches.map((p) => onSetFlags?.(p.id, { order: p.order }))));
  };

  const remove = (s: AgentSessionSummary) => {
    void runAction(s.id, () => onDelete?.(s.id));
  };

  const renderRow = (s: AgentSessionSummary) => {
    const isActive = s.id === activeId;
    const state = states[s.id];
    // La activa trabajando lo sabe el chat antes que el host: cuenta igual que una corrida en marcha.
    const working = (isActive && busy) || state === "working";
    const menuOpen = menuFor === s.id;
    const error = errors[s.id];
    const mark = marks?.get(s.id);

    if (renamingId === s.id) {
      return (
        <div key={s.id} className="mb-0.5 flex items-center gap-1 px-2 py-1">
          <input
            autoFocus
            value={renameValue}
            aria-label={`Nuevo nombre de ${s.title}`}
            onChange={(e) => setRenameValue(e.target.value)}
            onBlur={() => commitRename(s)}
            onKeyDown={(e) => {
              if (e.key === "Enter") commitRename(s);
              if (e.key === "Escape") cancelRename();
            }}
            className="w-full min-w-0 rounded-lg bg-field px-2 py-1 text-xs text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent"
          />
        </div>
      );
    }

    return (
      // `-mx-1`: el resaltado se estira un poco afuera y el texto queda alineado con el repo, como Claude.
      <div key={s.id} data-session-row={s.id} className="-mx-1 mb-0.5">
        <div
          // Se arrastra a las columnas de Código para abrirla al lado (Lucas, 7/11, como Claude).
          draggable={Boolean(onOpenSplit)}
          onDragStart={(event) => {
            event.dataTransfer.setData(SESSION_DRAG_TYPE, s.id);
            event.dataTransfer.effectAllowed = "copy";
          }}
          className={`group relative flex items-center rounded-lg transition ${
            isActive
              ? "bg-(--ed-bg) text-(--ed-text)"
              : "text-(--ed-muted) hover:bg-(--ed-bg)/60 hover:text-(--ed-text)"
          }`}
        >
          {/* Una sola línea, como el panel de Claude Code: la antigüedad vive en
              el tooltip y sólo se ocupa espacio cuando la sesión está trabajando. */}
          <button
            type="button"
            onClick={() => onSelect(s.id)}
            title={`${s.title} · ${relativeTime(s.updatedAt, now)}`}
            className="flex min-w-0 flex-1 items-center gap-2 py-1 pl-2.5 pr-1 text-left"
          >
            {mark && <span aria-hidden data-argos-stripe className="w-[3px] shrink-0 self-stretch rounded-full" style={{ backgroundColor: mark.color }} />}
            {s.pinned && <IconPinFilled size={10} className="shrink-0 text-(--ed-muted)" aria-hidden />}
            {/* 16 px contra los 12 px del nombre del repo: se lee qué es cada cosa. */}
            <span data-testid="agent-session-title" className="min-w-0 flex-1 truncate text-base">
              {s.title}
              {mark?.repo && <span className="block truncate text-2xs leading-tight text-(--ed-muted)">{mark.repo}</span>}
            </span>
            <SessionStatusIcon working={working} state={state} pr={s.pr} unread={Boolean(s.unread)} />
          </button>

          {canManage && (
            <button
              type="button"
              onClick={(event) => {
                menuAnchorRef.current = event.currentTarget;
                setMenuFor((current) => (current === s.id ? null : s.id));
              }}
              aria-label={`Opciones de ${s.title}`}
              aria-haspopup="menu"
              aria-expanded={menuOpen}
              title="Opciones de la sesión"
              className={`mr-1 shrink-0 rounded p-1 transition ${confirmingDelete === s.id ? "invisible" : ""} ${
                menuOpen || isActive
                  ? "text-(--ed-text)"
                  : "text-(--ed-muted) opacity-0 group-hover:opacity-100 hover:text-(--ed-text)"
              }`}
            >
              <IconDots size={14} />
            </button>
          )}

        </div>
        {/* La pregunta en su propio renglón, debajo de la fila: encima de la fila no entraba y se
            salía por la izquierda. */}
        {onDelete && confirmingDelete === s.id && (
          <div className="flex justify-end px-1 pb-1 pt-0.5">
            <ConfirmButton
              label="Eliminar"
              question="¿Eliminar?"
              confirmLabel="Eliminar"
              doneLabel="Eliminada"
              danger
              startAsking
              onSettle={() => {
                refocus.current = confirmAnchor.current;
                setConfirmingDelete(null);
              }}
              onConfirm={() => remove(s)}
            />
          </div>
        )}
        {error && (
          <p role="alert" className="px-2 pb-1 pt-0.5 text-2xs leading-snug text-rose-400">
            {error}
          </p>
        )}
      </div>
    );
  };

  const menuSession = menuFor ? sessions.find((s) => s.id === menuFor) ?? null : null;
  const outside = menuSession && openers ? openers(menuSession) : {};
  const closingFirst = (action: () => void) => () => {
    setMenuFor(null);
    action();
  };
  const menuItems: MenuItem[] = menuSession
    ? sessionMenuItems(menuSession, {
        argos: onToggleArgos && {
          active: argosIds.includes(menuSession.id),
          toggle: closingFirst(() => onToggleArgos(menuSession.id)),
        },
        openWindow: outside.openWindow && closingFirst(outside.openWindow),
        openIn: outside.openIn?.map((item) => ({ ...item, onSelect: closingFirst(item.onSelect) })),
        openSplit:
          onOpenSplit && menuSession.id !== activeId && !sideIds.includes(menuSession.id)
            ? () => {
                setMenuFor(null);
                onOpenSplit(menuSession.id);
              }
            : undefined,
        rename: onRename ? () => startRename(menuSession) : undefined,
        setFlags: onSetFlags ? (flags) => setFlags(menuSession, flags) : undefined,
        move: onSetFlags && !menuSession.archived && !marks ? (step) => moveSession(menuSession, step) : undefined,
        canMoveUp: canMove(groupOf(menuSession), menuSession.id, -1),
        canMoveDown: canMove(groupOf(menuSession), menuSession.id, 1),
        remove: onDelete
          ? closingFirst(() => {
              confirmAnchor.current = menuAnchorRef.current;
              setConfirmingDelete(menuSession.id);
            })
          : undefined,
      })
    : [];

  return (
    <div className="flex h-full w-full flex-col">
      {/* Fila de repositorio: el nombre en su color (`--color-repo-title`) y en negrita (que se
          distinga de los títulos de sesión, que van en gris) y el «+» a la derecha,
          como el panel de código de Claude. Plegable cuando la lista tiene
          varios repos, para que ninguno ocupe la pantalla entera. */}
      <div className="group/repo flex shrink-0 items-center gap-1 px-2 py-1">
        {collapsible ? (
          <button
            type="button"
            onClick={() => setCollapsed((v) => !v)}
            aria-expanded={!collapsed}
            aria-label={collapsed ? `Mostrar sesiones de ${title}` : `Ocultar sesiones de ${title}`}
            className="flex min-w-0 flex-1 items-center gap-1 rounded-md px-1 py-0.5 text-left text-(--color-repo-title) transition hover:brightness-125"
          >
            <span data-testid="repo-title" className="min-w-0 truncate text-xs font-semibold">{title}</span>
            {collapsed ? (
              <IconChevronRight size={13} className="shrink-0 opacity-60" />
            ) : (
              <IconChevronDown size={13} className="shrink-0 opacity-0 transition-opacity group-hover/repo:opacity-60" />
            )}
          </button>
        ) : (
          <span data-testid="repo-title" className="min-w-0 flex-1 truncate px-1 text-xs font-semibold text-(--color-repo-title)">{title}</span>
        )}
        {onNew && (
          <button
            type="button"
            onClick={onNew}
            title="Nueva sesión de agente"
            aria-label="Nueva sesión de agente"
            className="flex h-5 w-5 shrink-0 items-center justify-center rounded-md text-(--ed-muted) transition hover:bg-(--ed-bg) hover:text-(--ed-text)"
          >
            <IconPlus size={14} />
          </button>
        )}
      </div>

      {collapsed || (sessions.length === 0 && above.length > 0) ? null : sessions.length === 0 ? (
        <p className="px-3 py-2 text-xs leading-relaxed text-(--ed-muted)">
          Escribí abajo para iniciar la primera sesión. Cada tarea queda acá,
          con su estado en vivo.
        </p>
      ) : (
        <div className="min-h-0 flex-1 overflow-y-auto px-1.5 pb-2">
          {visible.map(renderRow)}
          {archived.length > 0 && (
            <>
              <button
                type="button"
                onClick={() => setShowArchived((v) => !v)}
                aria-expanded={showArchived}
                className="mt-1 flex w-full items-center gap-1 rounded-md px-2 py-1 text-xs text-(--ed-muted) transition hover:bg-(--ed-bg)/60 hover:text-(--ed-text)"
              >
                {showArchived ? (
                  <IconChevronDown size={12} aria-hidden />
                ) : (
                  <IconChevronRight size={12} aria-hidden />
                )}
                Archivadas ({archived.length})
              </button>
              {showArchived && archived.map(renderRow)}
            </>
          )}
        </div>
      )}

      <Popover
        open={menuSession !== null}
        onOpenChange={(open) => {
          if (!open) setMenuFor(null);
        }}
        anchorRef={menuAnchorRef}
        placement="bottom-end"
      >
        {menuSession && (
          <Menu
            items={menuItems}
            onClose={() => setMenuFor(null)}
            aria-label={`Opciones de ${menuSession.title}`}
          />
        )}
      </Popover>
    </div>
  );
}

/**
 * A la derecha del título, al lado del «…», como en Claude (7/11/2026): en qué anda la
 * sesión. Lo que pide algo de Lucas gana —esperando su aprobación, fallada—; después trabajando,
 * su PR (ícono y número), en pausa y no leída. Quieta, nada. Un ícono por vez.
 */
const PR_LOOK: Record<AgentSessionPr["state"], { label: string; className: string; Icon: typeof IconGitPullRequest }> = {
  open: { label: "abierta", className: "text-emerald-400", Icon: IconGitPullRequest },
  draft: { label: "en borrador", className: "text-(--ed-muted)", Icon: IconGitPullRequestDraft },
  merged: { label: "mergeada", className: "text-violet-400", Icon: IconGitMerge },
};

export function SessionStatusIcon({
  working,
  state,
  pr,
  unread,
}: {
  working: boolean;
  state?: SessionRunState;
  pr?: AgentSessionPr;
  unread: boolean;
}) {
  const slot = "flex size-4 shrink-0 items-center justify-center";
  if (state === "approval") {
    return (
      <span role="img" aria-label="Espera tu aprobación" title="Espera tu aprobación" className={`${slot} text-amber-400`}>
        <IconHandStop size={14} stroke={1.75} />
      </span>
    );
  }
  if (state === "failed") {
    return (
      <span role="img" aria-label="Falló" title="Falló" className={`${slot} text-rose-400`}>
        <IconAlertTriangle size={14} stroke={1.75} />
      </span>
    );
  }
  if (working) {
    return (
      // El ícono de «trabajando» de toda la app, en vez del punto que latía.
      <span className={`${slot} text-(--ed-text)`}>
        <WorkingIcon size={16} />
      </span>
    );
  }
  if (pr) {
    const look = PR_LOOK[pr.state];
    const label = `PR #${pr.number} ${look.label}`;
    return (
      <span role="img" aria-label={label} title={label} className={`flex shrink-0 items-center gap-1 ${look.className}`}>
        <look.Icon size={14} stroke={1.75} />
        <span className="text-xs tabular-nums">{pr.number}</span>
      </span>
    );
  }
  if (state === "paused") {
    return (
      <span role="img" aria-label="En pausa" title="En pausa" className={`${slot} text-(--ed-muted)`}>
        <IconPlayerPause size={13} stroke={1.75} />
      </span>
    );
  }
  if (unread) {
    return (
      <span role="img" aria-label="No leída" className={slot}>
        <span className="size-2 rounded-full bg-accent" />
      </span>
    );
  }
  return null;
}

