import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { AgentRunSummary } from '@daimon/core';
import {
  IconCircleDashed,
  IconDeviceLaptop,
  IconFileDiff,
  IconFileText,
  IconFolder,
  IconGitBranch,
  IconGripVertical,
  IconPlugConnected,
  IconWorld,
} from '@tabler/icons-react';

import type { RunArtifact } from '../../hooks/useAgentKernel';
import { formatContext, remoteLabel, type ContextUsage } from '../../app/runSummary';
import { useSummaryOrder, type SummarySection } from '../../app/summaryOrder';
import { OpenInWindow } from './OpenInWindow';

export interface SummaryPaneProps {
  /** "daimon", "daimon/apps", el nombre de la carpeta local o del repo clonado. */
  workspaceLabel: string;
  /** `null` = no se muestra la fila (la rama no sería la de esa carpeta). */
  branch: string | null;
  remoteHost: string;
  onOpenRemote: () => void;
  hasRun: boolean;
  /** Hay una tarea corriendo: el uso de la ventana se está midiendo. */
  running?: boolean;
  context: ContextUsage | null;
  connected: number;
  onOpenConnections: () => void;
  /** Los conectores que Claude tiene en esta carpeta; sin ninguno no se muestra. */
  connectors?: { on: number; total: number } | null;
  onOpenConnectors?: () => void;
  artifacts: RunArtifact[];
  diff: { files: number; additions: number; deletions: number };
  /** Un diff que falló o que todavía no llegó no es "sin cambios". */
  diffState: { error: string | null; archived: boolean };
  /** La corrida terminó: un diff que no se puede leer ya no está (su worktree se borró). */
  runFinished: boolean;
  onOpenDiff: () => void;
  onOpenFolder?: () => void;
  onOpenGit?: () => void;
  runs: { running: AgentRunSummary[]; finished: number };
  /** Abre la columna con las tareas de la corrida; ausente si no entra al costado. */
  onOpenTasks?: () => void;
  /** Para "13 s" de las corridas en curso; el llamador pasa `Date.now()`. */
  now: number;
}

/**
 * La ventana Resumen de la pila de la derecha: lo que hay que saber de la sesión de un vistazo. Cada sección está
 * separada de la siguiente sólo por una línea; nada de tarjetas.
 */
export function SummaryPane(props: SummaryPaneProps) {
  const context = formatContext(props.context, props.hasRun, props.running);
  const [order, move] = useSummaryOrder();
  const [dragging, setDragging] = useState<SummarySection | null>(null);
  const [over, setOver] = useState<SummarySection | null>(null);

  // Arrastre con eventos de puntero, no con el drag & drop nativo: sobre un
  // botón no es confiable en WebKit (la app de escritorio en Linux). Las
  // escuchas viven en un ref para sacarlas siempre: al soltar, si el puntero se
  // cancela, o si el panel se cierra a mitad del arrastre. Sin eso, soltar sobre
  // el navegador embebido (que no le pasa eventos a la página) dejaba el
  // arrastre colgado y el próximo clic movía el bloque.
  const stopDrag = useRef<(() => void) | null>(null);
  useEffect(() => () => stopDrag.current?.(), []);
  const startDrag = (from: SummarySection) => {
    stopDrag.current?.();
    setDragging(from);
    let target: SummarySection | null = null;
    const sectionAt = (event: PointerEvent) => {
      const element = document.elementFromPoint(event.clientX, event.clientY);
      const id = element?.closest<HTMLElement>('[data-section]')?.dataset.section as SummarySection | undefined;
      return id ?? null;
    };
    const stop = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', stop);
      stopDrag.current = null;
      setDragging(null);
      setOver(null);
    };
    const onMove = (event: PointerEvent) => {
      target = sectionAt(event);
      setOver(target);
    };
    const onUp = (event: PointerEvent) => {
      const dropOn = sectionAt(event) ?? target;
      stop();
      if (dropOn) move(from, dropOn);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', stop);
    stopDrag.current = stop;
  };

  // Mover con el teclado reordena el DOM y el navegador saca el foco del
  // elemento movido: se le devuelve, así la segunda flecha sigue moviendo.
  const [refocus, setRefocus] = useState<SummarySection | null>(null);
  const root = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (!refocus) return;
    root.current?.querySelector<HTMLElement>(`[data-section="${refocus}"] [data-grip]`)?.focus();
    setRefocus(null);
  }, [refocus, order]);

  // Una sección sin nada que contar no se dibuja (`empty`).
  const sections: Record<SummarySection, { title: string; empty?: boolean; aside?: ReactNode; onTitleClick?: () => void; body?: ReactNode }> = {
    entorno: {
      title: 'Entorno',
      body: (
        <>
          <Row icon={<IconDeviceLaptop size={14} />}>Esta computadora</Row>
          <Openable name="la carpeta" onOpen={props.onOpenFolder}>
            <Row icon={<IconFolder size={14} />}>{props.workspaceLabel}</Row>
          </Openable>
          {props.branch && (
            <Openable name="Git" onOpen={props.onOpenGit}>
              <Row icon={<IconGitBranch size={14} />}>{props.branch}</Row>
            </Openable>
          )}
          <RowButton icon={<IconWorld size={14} />} onClick={props.onOpenRemote}>
            {remoteLabel(props.remoteHost)}
          </RowButton>
          {props.connectors && (
            <RowButton icon={<IconPlugConnected size={14} />} onClick={() => props.onOpenConnectors?.()}>
              {`${props.connectors.on} de ${props.connectors.total} conectores`}
            </RowButton>
          )}
        </>
      ),
    },
    contexto: {
      title: 'Contexto',
      empty: !props.hasRun && !props.running,
      aside: context.text,
      // La barra va debajo, a lo ancho: al lado del número no entraba y el «%» caía al renglón
      // de abajo.
      body:
        context.percent === null ? undefined : (
          <span
            role="meter"
            aria-label="Contexto usado"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={context.percent}
            className="block h-1 w-full overflow-hidden rounded-full bg-field"
          >
            <span className="block h-full rounded-full bg-accent" style={{ width: `${context.percent}%` }} />
          </span>
        ),
    },
    conectores: {
      // La clave sigue siendo «conectores» porque el orden guardado de las secciones la usa.
      title: 'Modelos',
      aside: connectedText(props.connected),
      onTitleClick: props.onOpenConnections,
    },
    resultados: {
      title: 'Resultados',
      empty: props.artifacts.length === 0,
      body: props.artifacts.map((artifact) =>
        artifact.kind === 'code-diff' ? (
          <Openable key={artifact.id} name={artifact.name} onOpen={props.onOpenDiff}>
            <RowButton icon={<IconFileDiff size={14} />} onClick={props.onOpenDiff}>
              {artifact.name}
            </RowButton>
          </Openable>
        ) : (
          <Row key={artifact.id} icon={<IconFileText size={14} />}>
            {artifact.name}
          </Row>
        ),
      ),
    },
    cambios: {
      title: 'Cambios',
      empty: props.diff.files === 0 && !props.diffState.error,
      body:
        props.diff.files === 0 ? (
          <span className="text-ink-faint">{props.runFinished ? 'El diff ya no está' : 'No se pudo leer el diff'}</span>
        ) : (
          <Openable name="los cambios" onOpen={props.onOpenDiff}>
            <RowButton icon={<IconFileDiff size={14} />} onClick={props.onOpenDiff}>
              <span>
                {props.diff.files === 1 ? '1 archivo' : `${props.diff.files} archivos`}{' '}
                <span className="text-emerald-400">+{props.diff.additions}</span>{' '}
                <span className="text-rose-400">−{props.diff.deletions}</span>
                {props.diffState.archived && <span className="text-ink-faint"> · guardado</span>}
              </span>
            </RowButton>
          </Openable>
        ),
    },
    tareas: {
      title: 'Tareas en segundo plano',
      onTitleClick: props.onOpenTasks,
      empty: props.runs.running.length === 0 && props.runs.finished === 0,
      body: (
        <>
          {props.runs.running.map((run) => (
            <Row key={run.id} icon={<IconCircleDashed size={14} />} aside={elapsed(props.now - run.createdAt)}>
              {run.objective}
            </Row>
          ))}
          {props.runs.finished > 0 && (
            <Row icon={<IconCircleDashed size={14} />}>
              {props.runs.finished === 1 ? '1 finalizada' : `${props.runs.finished} finalizadas`}
            </Row>
          )}
        </>
      ),
    },
  };

  const visible = order.filter((id) => !sections[id].empty);

  return (
    <div ref={root} className="flex min-h-0 flex-1 flex-col overflow-y-auto text-xs text-ink-soft">
      {visible.map((id, index) => {
        return (
          <Section
            key={id}
            id={id}
            {...sections[id]}
            dropTarget={over === id && dragging !== null && dragging !== id}
            onGrab={() => startDrag(id)}
            onStep={(step) => {
              const neighbour = visible[index + step];
              if (!neighbour) return;
              move(id, neighbour);
              setRefocus(id);
            }}
          />
        );
      })}
    </div>
  );
}

interface SectionProps {
  id: SummarySection;
  title: string;
  aside?: ReactNode;
  onTitleClick?: () => void;
  body?: ReactNode;
  /** Mientras se arrastra otro bloque encima: se marca con una línea, no con una caja. */
  dropTarget: boolean;
  /** Se agarró la agarradera: arranca el arrastre. */
  onGrab: () => void;
  /** Con el teclado: −1 sube un lugar, +1 baja uno. */
  onStep: (step: -1 | 1) => void;
}

function Section({ id, title, aside, onTitleClick, body, dropTarget, onGrab, onStep }: SectionProps) {
  const heading = (
    <>
      {/* El título como rótulo y el contenido en otro color: antes todo era el mismo texto y no se
          distinguía qué era título y qué dato. */}
      <span className="shrink-0 text-2xs font-semibold uppercase tracking-wider text-ink-muted">{title}</span>
      {/* El dato va en un solo renglón, pegado a la derecha; si no entra, se corta con «…». */}
      {aside && <span className="min-w-0 truncate whitespace-nowrap text-right tabular-nums text-ink-soft">{aside}</span>}
    </>
  );
  return (
    <section
      aria-label={title}
      data-section={id}
      className={`group border-b border-divider px-3 py-3 ${dropTarget ? 'border-t-2 border-t-accent' : ''}`}
    >
      <div className="flex items-center gap-2">
        {onTitleClick ? (
          <button
            type="button"
            onClick={onTitleClick}
            className="flex min-w-0 flex-1 items-center justify-between gap-3 text-left transition hover:text-ink"
          >
            {heading}
          </button>
        ) : (
          <div className="flex min-w-0 flex-1 items-center justify-between gap-3">{heading}</div>
        )}
        <button
          type="button"
          aria-label={`Mover ${title}`}
          title="Arrastrá para cambiarlo de lugar"
          data-grip
          onPointerDown={(event) => {
            // Sólo el botón principal: el derecho o la rueda no arrastran.
            if (event.button !== 0) return;
            event.preventDefault();
            onGrab();
          }}
          onKeyDown={(event) => {
            if (event.key === 'ArrowUp') onStep(-1);
            if (event.key === 'ArrowDown') onStep(1);
          }}
          className="shrink-0 cursor-grab touch-none text-ink-faint opacity-0 transition group-hover:opacity-100 focus-visible:opacity-100"
        >
          <IconGripVertical size={14} />
        </button>
      </div>
      {body && <div className="mt-2 flex flex-col gap-1.5">{body}</div>}
    </section>
  );
}

function Row({ icon, aside, children }: { icon: ReactNode; aside?: string; children: ReactNode }) {
  return (
    <div className="flex items-center gap-2">
      <span className="shrink-0 text-(--color-repo-title)">{icon}</span>
      <span className="min-w-0 flex-1 truncate text-ink">{children}</span>
      {aside && <span className="shrink-0 text-ink-faint">{aside}</span>}
    </div>
  );
}

function RowButton({ icon, onClick, children }: { icon: ReactNode; onClick: () => void; children: ReactNode }) {
  return (
    <button type="button" onClick={onClick} className="flex items-center gap-2 text-left text-ink transition hover:text-(--color-repo-title)">
      <span className="shrink-0 text-(--color-repo-title)">{icon}</span>
      <span className="min-w-0 flex-1 truncate">{children}</span>
    </button>
  );
}

/** Un renglón que en el modo Argos también se abre en su ventana, con el botón al final. */
function Openable({ name, onOpen, children }: { name: string; onOpen?: () => void; children: ReactNode }) {
  return (
    <div className="flex items-center gap-1 [&>:first-child]:min-w-0 [&>:first-child]:flex-1">
      {children}
      {onOpen && <OpenInWindow name={name} onOpen={onOpen} />}
    </div>
  );
}

function connectedText(count: number): string {
  if (count === 0) return 'Sin nube conectada';
  return count === 1 ? '1 conectado' : `${count} conectados`;
}

function elapsed(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  if (seconds < 60) return `${seconds} s`;
  const minutes = Math.floor(seconds / 60);
  return minutes < 60 ? `${minutes} min` : `${Math.floor(minutes / 60)} h`;
}
