import { useState, type ReactNode } from 'react';
import { AnimatePresence, motion, useReducedMotion } from 'framer-motion';

import {
  edgePath,
  LANE_W,
  laneX,
  layoutGraph,
  passingLanes,
  PAD,
  refLabel,
  visibleRefs,
  type CommitFile,
  type GraphCommit,
  type GraphRow,
  type RefKind,
} from '../../app/gitGraph';
import { statusLetter } from './statusLetter';
import { messageOf } from '../../app/errorText';

/** Colores de carril, en el orden de VS Code: azul, ámbar, verde, violeta, rosa, turquesa, naranja. */
const LANE_COLORS = ['#4b9cff', '#e5a93b', '#3fb950', '#c084fc', '#f472b6', '#2dd4bf', '#f97316'];
const ROW_H = 26;
const FILE_H = 22;
/** Abrir un panel, según el estándar: 480 ms con la curva de bencho.dev. */
const UNFOLD = { duration: 0.48, ease: [0.22, 1, 0.36, 1] } as const;

const laneColor = (index: number) => LANE_COLORS[index % LANE_COLORS.length]!;

/** El punto de HEAD va más grande (y hueco); el de un merge, más chico. */
function dotRadius(commit: GraphCommit): number {
  if (commit.head) return 4.5;
  return commit.parents.length > 1 ? 3 : 3.75;
}

const MAX_CHIPS = 2;

interface GitGraphProps {
  commits: GraphCommit[];
  /** Rama actual: su chip va destacado y no se puede "cambiar" a ella. */
  currentBranch: string;
  /** Ramas locales (`git branch`): sólo esas se pueden elegir. */
  localBranches: string[];
  busy: boolean;
  onCheckout: (branch: string) => void;
  /** Los archivos que tocó un commit; se piden al desplegarlo. */
  loadFiles: (hash: string) => Promise<CommitFile[]>;
  onOpenFile: (path: string) => void;
}

type FilesState = { status: 'loading' } | { status: 'ok'; files: CommitFile[] } | { status: 'error'; message: string };

/**
 * El grafo de commits de todas las ramas, con carriles de color.
 *
 * Tocar el chip de una rama local cambia a esa rama (`git checkout`): es la
 * forma directa de moverse entre ramas mirando dónde está cada una. Tocar el
 * resto de la fila despliega los archivos del commit, como en VS Code, y
 * tocar un archivo lo abre en el Editor.
 */
export function GitGraph({
  commits,
  currentBranch,
  localBranches,
  busy,
  onCheckout,
  loadFiles,
  onOpenFile,
}: GitGraphProps) {
  const reduceMotion = useReducedMotion();
  const { expanded, filesFor, toggle } = useCommitFiles(loadFiles);

  if (commits.length === 0) {
    return <p className="px-3 py-1 text-xs text-ink-faint">Sin historial todavía.</p>;
  }
  const rows = layoutGraph(commits);
  const locals = new Set(localBranches);
  const svgW = PAD * 2 + (Math.max(...rows.map((r) => r.width)) - 1) * LANE_W;

  return (
    <ul aria-label="Grafo de commits" className="pb-3">
      {rows.map((row) => (
        <li key={row.commit.hash}>
          <CommitRow
            row={row}
            svgW={svgW}
            open={expanded === row.commit.hash}
            onToggle={() => toggle(row.commit.hash)}
          >
            <RefChips
              refs={visibleRefs(row.commit.refs, locals, currentBranch)}
              color={laneColor(row.lane)}
              currentBranch={currentBranch}
              busy={busy}
              onCheckout={onCheckout}
            />
          </CommitRow>
          <AnimatePresence initial={false}>
            {expanded === row.commit.hash && (
              <motion.div
                key="files"
                initial={{ height: 0, opacity: 0 }}
                animate={{ height: 'auto', opacity: 1 }}
                exit={{ height: 0, opacity: 0 }}
                transition={reduceMotion ? { duration: 0 } : UNFOLD}
                className="overflow-hidden"
              >
                <CommitFiles row={row} svgW={svgW} state={filesFor(row.commit.hash)} onOpenFile={onOpenFile} />
              </motion.div>
            )}
          </AnimatePresence>
        </li>
      ))}
    </ul>
  );
}

/** Qué commit está desplegado y sus archivos, pedidos una vez (y otra si fallaron). */
function useCommitFiles(loadFiles: (hash: string) => Promise<CommitFile[]>) {
  const [expanded, setExpanded] = useState<string | null>(null);
  const [filesByHash, setFilesByHash] = useState<Record<string, FilesState>>({});

  const toggle = (hash: string) => {
    if (expanded === hash) {
      setExpanded(null);
      return;
    }
    setExpanded(hash);
    const known = filesByHash[hash];
    if (known && known.status !== 'error') return;
    setFilesByHash((prev) => ({ ...prev, [hash]: { status: 'loading' } }));
    loadFiles(hash).then(
      (files) => setFilesByHash((prev) => ({ ...prev, [hash]: { status: 'ok', files } })),
      (err: unknown) =>
        setFilesByHash((prev) => ({
          ...prev,
          [hash]: { status: 'error', message: messageOf(err, 'error desconocido') },
        })),
    );
  };
  const filesFor = (hash: string): FilesState => filesByHash[hash] ?? { status: 'loading' };
  return { expanded, filesFor, toggle };
}

/** Una fila del grafo: los carriles con el punto del commit, sus ramas y el asunto. */
function CommitRow({
  row,
  svgW,
  open,
  onToggle,
  children,
}: {
  row: GraphRow;
  svgW: number;
  open: boolean;
  onToggle: () => void;
  /** Los chips de ramas, entre el dibujo y el asunto. */
  children: ReactNode;
}) {
  const mid = ROW_H / 2;
  return (
    // El clic en la fila es un atajo para el mouse: con teclado y lector se usa el botón de adentro.
    // eslint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-static-element-interactions
    <div
      title={`${row.commit.hash} · ${row.commit.author} · ${row.commit.date}\n${row.commit.subject}`}
      onClick={onToggle}
      className={`flex cursor-pointer items-center gap-1.5 pr-3 transition hover:bg-edge/60 ${open ? 'bg-edge/60' : ''}`}
      style={{ height: ROW_H }}
    >
      <svg width={svgW} height={ROW_H} className="shrink-0" aria-hidden>
        {row.top.map((edge, i) => (
          <path key={`t${i}`} d={edgePath(edge, 0, mid)} stroke={laneColor(edge.color)} strokeWidth={1.75} fill="none" />
        ))}
        {row.bottom.map((edge, i) => (
          <path key={`b${i}`} d={edgePath(edge, mid, ROW_H)} stroke={laneColor(edge.color)} strokeWidth={1.75} fill="none" />
        ))}
        <circle
          cx={laneX(row.lane)}
          cy={mid}
          r={dotRadius(row.commit)}
          fill={row.commit.head ? 'var(--color-surface-raised)' : laneColor(row.lane)}
          stroke={laneColor(row.lane)}
          strokeWidth={row.commit.head ? 2 : 0}
        />
      </svg>
      {children}
      {/* El click sube hasta la fila: el botón está para el teclado y el lector. */}
      <button
        type="button"
        aria-expanded={open}
        className={`min-w-0 flex-1 truncate text-left text-xs ${row.commit.head ? 'text-ink' : 'text-ink-muted'}`}
      >
        {row.commit.subject}
      </button>
    </div>
  );
}

/** La lista de archivos de un commit, con los carriles del grafo corriendo a su lado. */
function CommitFiles({
  row,
  svgW,
  state,
  onOpenFile,
}: {
  row: GraphRow;
  svgW: number;
  state: FilesState;
  onOpenFile: (path: string) => void;
}) {
  const lanes = passingLanes(row);
  const rail = (
    <svg width={svgW} height={FILE_H} className="shrink-0" aria-hidden>
      {lanes.map(({ lane, color }) => (
        <path key={lane} d={`M${laneX(lane)} 0V${FILE_H}`} stroke={laneColor(color)} strokeWidth={1.75} />
      ))}
    </svg>
  );
  const note = (text: string, tone = 'text-ink-faint') => (
    <div className={`flex items-center gap-1.5 text-xs italic ${tone}`} style={{ height: FILE_H }}>
      {rail}
      {text}
    </div>
  );

  if (state.status === 'loading') return note('Leyendo archivos…');
  if (state.status === 'error') return <div role="alert">{note(`No se pudieron leer: ${state.message}`, 'text-rose-400')}</div>;
  if (state.files.length === 0) return note('Sin archivos.');
  return (
    <ul aria-label={`Archivos de ${row.commit.hash}`}>
      {state.files.map((file) => {
        const status = statusLetter(file.code);
        const slash = file.path.lastIndexOf('/');
        return (
          <li key={file.path}>
            <button
              type="button"
              onClick={() => onOpenFile(file.path)}
              disabled={status.letter === 'D'}
              title={file.path}
              className="flex w-full items-center gap-1.5 pr-3 text-left text-xs transition hover:bg-edge disabled:cursor-not-allowed disabled:opacity-50"
              style={{ height: FILE_H }}
            >
              {rail}
              <span className="shrink-0 text-ink-soft">{file.path.slice(slash + 1)}</span>
              <span className="min-w-0 flex-1 truncate text-ink-faint">{slash > 0 ? file.path.slice(0, slash) : ''}</span>
              <span className={`w-4 shrink-0 text-right font-mono font-bold ${status.tone}`}>{status.letter}</span>
            </button>
          </li>
        );
      })}
    </ul>
  );
}

/** Hasta `MAX_CHIPS` a la vista; el resto en un `+N` con la lista en el tooltip. */
function RefChips({
  refs,
  color,
  currentBranch,
  busy,
  onCheckout,
}: {
  refs: { ref: string; kind: RefKind }[];
  color: string;
  currentBranch: string;
  busy: boolean;
  onCheckout: (branch: string) => void;
}) {
  const shown = refs.slice(0, MAX_CHIPS);
  const hidden = refs.slice(MAX_CHIPS);
  return (
    <>
      {shown.map(({ ref, kind }) => (
        <RefChip
          key={ref}
          label={ref}
          kind={kind}
          color={color}
          current={ref === currentBranch}
          disabled={busy}
          onCheckout={onCheckout}
        />
      ))}
      {hidden.length > 0 && (
        <span
          title={hidden.map((h) => h.ref).join('\n')}
          className="shrink-0 font-mono text-2xs text-ink-faint"
        >
          +{hidden.length}
        </span>
      )}
    </>
  );
}

function RefChip({
  label,
  kind,
  color,
  current,
  disabled,
  onCheckout,
}: {
  label: string;
  kind: RefKind;
  color: string;
  current: boolean;
  disabled: boolean;
  onCheckout: (branch: string) => void;
}) {
  const style = { borderColor: color, color: kind === 'remote' ? undefined : color };
  const chip = `max-w-24 shrink-0 truncate rounded-full border px-1.5 py-px font-mono text-2xs leading-tight ${
    kind === 'remote' ? 'border-dashed text-ink-faint' : ''
  } ${current ? 'font-bold' : ''}`;
  if (kind !== 'local' || current) {
    return (
      <span className={chip} style={style} title={label}>
        {refLabel(label)}
      </span>
    );
  }
  return (
    <button
      type="button"
      onClick={(e) => {
        e.stopPropagation();
        onCheckout(label);
      }}
      disabled={disabled}
      title={`Cambiar a ${label} (git checkout)`}
      className={`${chip} transition hover:bg-edge disabled:opacity-50`}
      style={style}
    >
      {label}
    </button>
  );
}
