import { useEffect } from "react";
import { IconExternalLink, IconFileText, IconX } from "@tabler/icons-react";

import { AgentMarkdown } from "../editor/AgentMarkdown";

export interface OpenSource {
  sourceId: string;
  name: string;
  /** Página citada (1 = la primera); el visor de PDF del navegador salta a ella. */
  page: number;
  /** URL local (blob) del fichero ya descargado del host; null mientras llega. */
  url: string | null;
  error: string | null;
  /** Markdown o texto plano: se muestra leído, no en el visor de PDF. */
  text?: string | null;
  /**
   * Como en MonkeyGrab: `full` (abierto desde la columna) ocupa el lugar de la charla; `split` (desde
   * una cita) va a la izquierda y la charla queda a la derecha.
   */
  mode: "full" | "split";
}

/** Markdown se renderiza (tablas, fórmulas); el resto de texto, tal cual. */
function isMarkdown(name: string): boolean {
  return /\.(md|markdown)$/i.test(name);
}

/**
 * El documento, como el visor de MonkeyGrab: se abre en la página de la cita y se puede llevar a una
 * pestaña nueva si el visor embebido no alcanza (o en la app de escritorio, que no trae uno).
 */
export function SourceViewer({ source, onClose }: { source: OpenSource; onClose: () => void }) {
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const isText = source.text != null;
  // La página sólo significa algo en un PDF; en texto el fragmento no lleva número.
  const target = source.url ? (isText ? source.url : `${source.url}#page=${source.page}`) : null;

  return (
    <aside
      aria-label={`Documento ${source.name}`}
      data-viewer-mode={source.mode}
      className={`flex min-h-0 w-full flex-col bg-surface-raised/40 ${source.mode === "split" ? "border-r border-divider lg:w-1/2" : "flex-1"}`}
    >
      <header className="flex shrink-0 items-center gap-2 border-b border-divider px-3 py-2">
        <IconFileText size={15} className="shrink-0 text-(--color-brand)" />
        <span className="min-w-0 flex-1 truncate text-xs text-ink-soft" title={source.name}>{source.name}</span>
        {!isText && <span className="shrink-0 font-mono text-2xs text-ink-faint">p. {source.page}</span>}
        {target && (
          <a
            href={target}
            target="_blank"
            rel="noreferrer"
            title="Abrir en una pestaña nueva"
            aria-label="Abrir en una pestaña nueva"
            className="rounded-md p-1.5 text-ink-faint hover:bg-field hover:text-ink-soft"
          >
            <IconExternalLink size={15} />
          </a>
        )}
        <button
          type="button"
          onClick={onClose}
          title="Cerrar (Esc)"
          aria-label="Cerrar documento"
          className="rounded-md p-1.5 text-ink-faint hover:bg-field hover:text-ink-soft"
        >
          <IconX size={15} />
        </button>
      </header>
      <div className="relative min-h-0 flex-1">
        {source.error ? (
          <p role="alert" className="p-4 text-xs text-rose-300">{source.error}</p>
        ) : isText ? (
          <div className="h-full overflow-y-auto px-5 py-4 text-ink-soft">
            {isMarkdown(source.name) ? (
              <AgentMarkdown text={source.text ?? ""} prose />
            ) : (
              <pre className="whitespace-pre-wrap break-words font-mono text-xs leading-relaxed">{source.text}</pre>
            )}
          </div>
        ) : target ? (
          // `key`: cambiar de página en el mismo documento recarga el visor en esa página.
          <iframe key={target} src={target} title={source.name} className="h-full w-full border-none bg-field" />
        ) : (
          <p role="status" className="animate-pulse p-4 text-xs text-ink-faint">Abriendo el documento…</p>
        )}
      </div>
    </aside>
  );
}
