import type { ReactNode } from "react";

import type { ProjectSource } from "../../app/projectsApi";
import { ComposerShell } from "../composer/ComposerShell";
import { EnterIcon } from "../icons/EnterIcon";
import { ShimmerText } from "../ui/ShimmerText";
import { StudyMenu } from "./StudyMenu";
import { StudyResultView } from "./StudyResultView";
import { KIND_LABEL } from "./studyKinds";
import { useStudyBuilder } from "./useStudyBuilder";

/**
 * Estudio de Proyectos, como el de MonkeyGrab: se elige un documento y qué armar con él
 * —un resumen, un esquema o un cuestionario— y el modelo elegido lo arma con lo que dice el documento.
 * Lo armado queda en la columna mientras el proyecto esté abierto; no se guarda.
 */
export function StudyPane({
  projectId,
  sources,
  model,
  modelSelect,
}: {
  projectId: string;
  sources: ProjectSource[];
  model?: string;
  modelSelect?: ReactNode;
}) {
  const { sourceId, setSourceId, kind, setKind, results, working, error, draft, setDraft, chosen, build } =
    useStudyBuilder(projectId, sources, model);

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto w-full max-w-3xl px-4 py-4">
          {error && (
            <p role="alert" className="mb-4 text-sm text-rose-300">
              {error}
            </p>
          )}
          {working && (
            <p role="status" className="mb-6 animate-pulse text-sm text-ink-muted">
              Armando {KIND_LABEL[working.kind].toLowerCase()} de «{working.name}»…
            </p>
          )}
          {results.length === 0 && !working ? (
            <div className="flex select-none flex-col items-center gap-3 pt-[22vh] text-center">
              <h2 className="font-display text-4xl font-extrabold tracking-tight md:text-5xl">
                <ShimmerText text="Estudiá tus documentos" />
              </h2>
              <p className="text-sm text-ink-muted">
                {sources.length === 0 ? "Agregá documentos desde la colección para empezar." : "Con el + elegís qué armar y de qué documento."}
              </p>
            </div>
          ) : (
            <div className="divide-y divide-divider">
              {results.map((result, index) => (
                <StudyResultView key={`${result.document}-${result.kind}-${results.length - index}`} result={result} />
              ))}
            </div>
          )}
        </div>
      </div>

      <div className="shrink-0 px-4 pb-5 pt-2">
        <ComposerShell
          draft={draft}
          onDraftChange={setDraft}
          onSubmit={(event) => {
            event.preventDefault();
            void build();
          }}
          placeholder={
            chosen ? `${KIND_LABEL[kind]} de ${chosen.original_name} · ¿algo en especial?` : "Agregá documentos para estudiar"
          }
          ariaLabel="En qué enfocar el material"
          className="max-w-3xl"
          // Como en el chat: el `+` va en la fila de abajo, después del texto (`order-1`) y antes de
          // las acciones (`order-3`), no arriba del cuadro.
          leading={
            <div className="order-2 flex shrink-0 items-center">
              <StudyMenu
                kind={kind}
                onKind={setKind}
                sources={sources}
                sourceId={sourceId}
                onSource={setSourceId}
              />
            </div>
          }
          actions={
            <div className="order-3 ml-auto flex min-w-0 items-center justify-end gap-2">
              {modelSelect && <div className="min-w-0 shrink">{modelSelect}</div>}
              <button
                type="submit"
                disabled={!chosen || working !== null}
                className="press flex h-9 w-9 shrink-0 items-center justify-center rounded-lg eye-key hover:opacity-85 disabled:opacity-40"
                title="Armar (Enter)"
                aria-label="Armar"
              >
                <EnterIcon size={17} />
              </button>
            </div>
          }
        />
      </div>
    </div>
  );
}
