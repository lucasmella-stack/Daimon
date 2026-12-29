import { useState, type FormEvent, type ReactNode, type RefObject } from "react";
import { IconCheck, IconCloud, IconCopy, IconDeviceLaptop, IconFileText, IconPlayerStopFilled } from "@tabler/icons-react";

import { ragErrorText, type RagStatus } from "../../app/projectsApi";
import { MessageBubble } from "../chat/MessageBubble";
import { ComposerShell } from "../composer/ComposerShell";
import { AgentMarkdown } from "../editor/AgentMarkdown";
import { EnterIcon } from "../icons/EnterIcon";
import { ShimmerText } from "../ui/ShimmerText";
import { MAX_CITED_PAGES, withoutFragmentMarkers, type Turn } from "./projectsHelpers";

/**
 * La charla RAG de un proyecto: los avisos del motor, las preguntas con su respuesta, quién la
 * escribió y las citas (cada una abre el documento al costado), y el cuadro para preguntar. Sólo
 * dibuja: las preguntas y el visor son de `ProjectsPanel`.
 */
export function ProjectConversation({
  hidden,
  turns,
  error,
  ragStatus,
  projectLoading,
  hasSources,
  indexing,
  scrollRef,
  onOpenCitation,
  draft,
  onDraftChange,
  onSubmit,
  asking,
  canAsk,
  onStop,
  modelSelect,
  idleAction,
}: {
  hidden: boolean;
  turns: Turn[];
  error: string | null;
  ragStatus: RagStatus | null;
  projectLoading: boolean;
  hasSources: boolean;
  indexing: boolean;
  /** El panel baja la charla con cada token de la respuesta. */
  scrollRef: RefObject<HTMLDivElement | null>;
  onOpenCitation: (sourceId: string, name: string, page: number) => void;
  draft: string;
  onDraftChange: (draft: string) => void;
  onSubmit: (event: FormEvent) => void;
  asking: boolean;
  canAsk: boolean;
  onStop: () => void;
  modelSelect?: ReactNode;
  idleAction?: ReactNode;
}) {
  return (
    <div hidden={hidden} className="relative flex min-h-0 min-w-0 flex-1 flex-col">
    <div ref={scrollRef} className="min-h-0 flex-1 overflow-y-auto">
    <div className={`mx-auto w-full max-w-3xl space-y-4 px-4 py-4 ${turns.length === 0 ? "h-full" : ""}`}>
    {error && (
      <div role="alert" className="rounded-xl border border-rose-400/30 bg-rose-400/8 p-3 text-sm text-rose-300">
        {error}
      </div>
    )}
    {ragStatus && !ragStatus.health.ok && (
      <p role="alert" title={ragStatus.health.reason ?? undefined} className="rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs text-red-200">
        {`No se puede buscar en los documentos.${ragStatus.health.reason ? ` ${ragErrorText(ragStatus.health.reason)}` : ""}`}
      </p>
    )}
    {ragStatus?.health.ok && ragStatus.health.pin_match === false && (
      <p className="text-xs text-amber-200">
        MonkeyGrab corre en una versión distinta de la que se probó con Daimon
        {ragStatus.health.commit ? ` (commit ${ragStatus.health.commit.slice(0, 7)})` : ""}. Funciona, pero las respuestas pueden no coincidir con las medidas.
      </p>
    )}

    {turns.length === 0 && (
      // Grande, arriba del medio y con brillo, como el saludo de MonkeyGrab.
      <div className="flex h-full select-none flex-col items-center justify-start gap-3 pt-[22vh] text-center">
        <h2 className="font-display text-4xl font-extrabold tracking-tight md:text-5xl">
          <ShimmerText text="Preguntale a tus documentos" />
        </h2>
        <p className="text-sm text-ink-muted">
          {projectLoading
            ? "Cargando el proyecto…"
            : !hasSources
            ? "Agregá documentos desde la colección para empezar."
            : ragStatus?.ready
              ? "El índice está listo para preguntar."
              : indexing
                ? "Indexando los documentos: podrás preguntar en cuanto termine."
                : "Creá el índice para poder preguntar."}
        </p>
      </div>
    )}

    {turns.map((turn, index) => (
      <div key={turn.id} className="space-y-3">
        <MessageBubble message={{ role: "user", content: turn.question }} index={index * 2} />
        {turn.answer ? (
          // Como en MonkeyGrab, la respuesta con formato: el chat de Daimon
          // pinta texto plano y dejaba los `**` y `##` a la vista.
          <div className="text-ink-soft">
            <AgentMarkdown text={withoutFragmentMarkers(turn.answer)} prose />
            <CopyAnswer text={turn.answer} />
          </div>
        ) : !turn.result && !turn.error ? (
          <p role="status" className="animate-pulse px-1 text-xs text-ink-faint">Buscando en los documentos…</p>
        ) : null}
        {turn.result?.noResults && <p className="px-1 text-xs text-ink-faint">No hay información relevante en los documentos del proyecto.</p>}
        {turn.stopped && <p className="px-1 text-xs text-ink-faint">Detenida.</p>}
        {/* Sin resultados no se genera nada: no hay a quién atribuir la respuesta. */}
        {turn.generator && turn.answer && (
          <p className="flex items-center gap-1.5 px-1 font-mono text-2xs text-ink-faint">
            {turn.generator.cloud ? <IconCloud size={12} /> : <IconDeviceLaptop size={12} />}
            {/* La búsqueda siempre corre en esta máquina; a la nube sólo va la redacción. */}
            <span>
              Búsqueda local · respondió {turn.generator.label.replace(/ \+ Daimon$/, "")}
              {turn.generator.cloud ? " en la nube" : " en local"}
            </span>
          </p>
        )}
        {(turn.error ?? turn.result?.error) && (
          <p role="alert" className="px-1 text-xs text-rose-300">{ragErrorText((turn.error ?? turn.result?.error)!)}</p>
        )}
        {turn.result && turn.result.sources.length > 0 && (
          <div className="flex flex-wrap gap-1.5 px-1">
            {turn.result.sources.map((source, sourceIndex) => {
              const best = source.bestPage || source.pages[0] || 1;
              // La mejor página primero y luego el resto: el tema suele repartirse
              // por varias, y quedarse sólo con una escondía las demás.
              const pages = source.document.toLowerCase().endsWith(".pdf")
                ? [best, ...source.pages.filter((n) => n !== best)].slice(0, MAX_CITED_PAGES)
                : [];
              const sourceId = source.sourceId;
              return (
                <span
                  key={`${sourceId ?? source.document}-${sourceIndex}`}
                  className="inline-flex max-w-full flex-wrap items-center gap-1 rounded-2xl border border-edge bg-field/60 px-2 py-1 text-xs text-ink-muted"
                >
                  <button
                    type="button"
                    disabled={!sourceId}
                    onClick={() => sourceId && onOpenCitation(sourceId, source.document, best)}
                    title="Ver el documento"
                    className="inline-flex min-w-0 items-center gap-1.5 rounded-full px-1 text-ink-soft transition hover:text-ink disabled:cursor-default"
                  >
                    <IconFileText size={13} className="shrink-0 text-(--color-brand)" />
                    <span className="min-w-0 truncate">{source.document}</span>
                  </button>
                  {pages.map((n, pageIndex) => (
                    <button
                      key={n}
                      type="button"
                      disabled={!sourceId}
                      onClick={() => sourceId && onOpenCitation(sourceId, source.document, n)}
                      aria-label={`${source.document} p. ${n}`}
                      title={pageIndex === 0 ? `Página ${n}, la más relevante` : `Página ${n}`}
                      className={`rounded-full px-1.5 font-mono text-2xs transition hover:bg-surface-raised hover:text-ink disabled:cursor-default ${pageIndex === 0 ? "text-ink-soft" : "text-ink-faint"}`}
                    >
                      p. {n}
                    </button>
                  ))}
                  {source.pages.length > MAX_CITED_PAGES && <span className="text-2xs text-ink-faint">…</span>}
                </span>
              );
            })}
          </div>
        )}
      </div>
    ))}
    </div>
    </div>

    <div className="shrink-0 px-4 pb-5 pt-2">
    <ComposerShell
    draft={draft}
    onDraftChange={onDraftChange}
    onSubmit={onSubmit}
    placeholder={
      ragStatus?.ready && hasSources
        ? "¿Qué dicen mis fuentes sobre…?"
        : indexing
          ? "Indexando los documentos…"
          : projectLoading
            ? "Cargando el proyecto…"
            : "Primero indexá algún documento"
    }
    ariaLabel="Pregunta al proyecto"
    className="max-w-3xl"
    actions={
      <div className="order-3 flex w-full min-w-0 items-center justify-end gap-2">
        {/* Toda la fila: así el selector puede recortarse en un móvil en vez de tapar el botón. */}
        {/* Como en el chat: `min-w-0 shrink` sin recorte, el desplegable sube desde acá. */}
        {modelSelect && <div className="min-w-0 shrink">{modelSelect}</div>}
        {asking ? (
          <button
            type="button"
            onClick={onStop}
            className="press flex h-9 w-9 shrink-0 items-center justify-center rounded-lg eye-key hover:opacity-85"
            title="Detener la respuesta"
            aria-label="Detener la respuesta"
          >
            <IconPlayerStopFilled size={15} />
          </button>
        ) : draft.trim() || !idleAction ? (
          <button
            type="submit"
            disabled={!canAsk || !draft.trim()}
            data-send-button
            className="press flex h-9 w-9 shrink-0 items-center justify-center rounded-lg eye-key hover:opacity-85 disabled:opacity-40"
            title="Preguntar (Enter)"
            aria-label="Preguntar"
          >
            <EnterIcon size={17} />
          </button>
        ) : (
          idleAction
        )}
      </div>
    }
    />
    </div>
    </div>
  );
}

function CopyAnswer({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      title="Copiar respuesta"
      aria-label="Copiar respuesta"
      onClick={() => void navigator.clipboard?.writeText(text).then(() => setCopied(true), () => undefined)}
      className="mt-1 rounded-md p-1 text-ink-faint hover:bg-field hover:text-ink-soft"
    >
      {copied ? <IconCheck size={13} className="text-emerald-400" /> : <IconCopy size={13} />}
    </button>
  );
}
