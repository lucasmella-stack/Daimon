import { IconCheck } from '@tabler/icons-react';

import type { DiffFile, DiffLineKind } from '../../app/diff';
import type { RunDiffState } from '../../hooks/useRunDiff';

const LINE_CLASS: Record<DiffLineKind, string> = {
  add: 'bg-emerald-500/10 text-emerald-300',
  del: 'bg-rose-500/10 text-rose-300',
  ctx: 'text-ink-muted',
  meta: 'bg-edge/60 text-ink-faint',
};

const STATUS_LABEL: Record<DiffFile['status'], string> = {
  added: 'nuevo',
  deleted: 'borrado',
  modified: 'modificado',
  binary: 'binario',
};

interface DiffPaneProps {
  /** Ejecución cuyo worktree se inspecciona; null = todavía no hay ninguna. */
  runId: string | null;
  /** True mientras la ejecución sigue trabajando: entonces se repregunta. */
  live: boolean;
  /** "Marcar como revisado": guarda en el kernel el checksum que se ve. */
  onReviewed?: (checksum: string) => void;
  /** Lo que el kernel tiene por revisado en esta corrida (`reviewedChecksumFor`). */
  reviewedChecksum?: string | null;
  /** El diff que pidió el panel (uno solo para Resumen y Cambios). */
  diff: RunDiffState;
}

/**
 * Los cambios de la ejecución, en vivo: la ventana Cambios de la barra del chat.
 *
 * Revisar es una decisión de la persona, no abrir la ventana:
 * "Marcar como revisado" guarda el checksum de lo que se ve, que es el que el
 * host exige para integrar. Si el diff cambia después, este botón vuelve a
 * aparecer. El diff guardado de una corrida cerrada no se marca: ya no es lo que
 * se integraría. Con una marca, el cuadro de texto sugiere "Integrar los cambios".
 */
export function DiffPane({ runId, live, onReviewed, reviewedChecksum = null, diff }: DiffPaneProps) {
  // Lo revisado lo sabe el kernel (es lo que habilita integrar): acá sólo se lee.
  const isReviewed = Boolean(diff.checksum) && reviewedChecksum === diff.checksum;
  // Con el diff sin poder leerse, lo que quedó en pantalla puede no ser el worktree.
  const canReview = Boolean(onReviewed && runId && diff.checksum && !diff.archived && !diff.error && diff.files.length > 0);

  // Con la corrida cerrada su worktree ya se borró: si tampoco quedó un diff
  // guardado, no hay error que mostrar, sólo que el diff ya no está.
  if (!live && diff.error && diff.files.length === 0) {
    return (
      <p className="flex flex-1 items-center justify-center p-6 text-center text-xs text-ink-faint">
        El diff ya no está: la corrida se cerró y no guardó cambios.
      </p>
    );
  }

  if (!runId) {
    return (
      <p className="flex flex-1 items-center justify-center p-6 text-center text-xs text-ink-faint">
        Todavía no hay una ejecución en esta sesión. Pedile algo al equipo y los
        cambios aparecen acá mientras trabaja.
      </p>
    );
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {canReview && (
        <div className="flex shrink-0 items-center justify-end gap-2 border-b border-divider px-3 py-1.5">
          {isReviewed ? (
            <span className="flex items-center gap-1 text-xs text-emerald-400">
              <IconCheck size={13} /> Revisado
            </span>
          ) : (
            <button
              type="button"
              onClick={() => onReviewed?.(diff.checksum)}
              className="rounded-md border border-(--ed-border) px-2.5 py-1 text-xs text-(--ed-text) transition hover:bg-(--ed-card)"
            >
              Marcar como revisado
            </button>
          )}
        </div>
      )}
      {diff.error && (
        <p role="alert" className="border-b border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-300">
          {diff.error}
        </p>
      )}
      {diff.files.length === 0 && !diff.error ? (
        <p className="flex flex-1 items-center justify-center p-6 text-center text-xs text-ink-faint">
          {diff.loading ? 'Leyendo el worktree…' : 'Sin cambios en el worktree todavía.'}
        </p>
      ) : (
        <div className="min-h-0 flex-1 overflow-auto">
          {diff.files.map((file) => (
            <FileBlock key={file.path} file={file} />
          ))}
        </div>
      )}
    </div>
  );
}

/** Un archivo del diff con sus líneas coloreadas; lo usa también la tarjeta de Work. */
export function FileBlock({ file }: { file: DiffFile }) {
  return (
    <section aria-label={file.path} className="border-b border-divider">
      <header className="sticky top-0 flex items-center gap-2 bg-field px-3 py-1.5">
        <span className="min-w-0 flex-1 truncate font-mono text-xs text-ink-soft">{file.path}</span>
        <span className="shrink-0 text-2xs text-ink-faint">{STATUS_LABEL[file.status]}</span>
        <span className="shrink-0 text-2xs text-emerald-400">+{file.additions}</span>
        <span className="shrink-0 text-2xs text-rose-400">−{file.deletions}</span>
      </header>
      {file.lines.length > 0 && (
        <pre className="overflow-x-auto px-0 py-1 font-mono text-xs leading-[1.45]">
          {file.lines.map((line, index) => (
            <div key={`${file.path}:${index}`} className={`whitespace-pre px-3 ${LINE_CLASS[line.kind]}`}>
              {line.text}
            </div>
          ))}
        </pre>
      )}
    </section>
  );
}
