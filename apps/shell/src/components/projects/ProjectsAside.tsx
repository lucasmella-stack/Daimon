import { useState, type FormEvent, type RefObject } from "react";
import { IconCheck, IconDatabaseSearch, IconEye, IconFileText, IconFolderPlus, IconTrash, IconUpload } from "@tabler/icons-react";
import { formatBytes } from "@daimon/core";

import {
  PROJECT_SOURCE_ACCEPT,
  ragErrorText,
  type ProjectSource,
  type RagProject,
  type RagStatus,
} from "../../app/projectsApi";
import { ConfirmButton } from "../ui/ConfirmButton";
import { StateButton } from "../ui/StateButton";
import { projectSummary, shortName, SOURCE_STATUS } from "./projectsHelpers";

/**
 * La columna de Proyectos: crear uno, la lista con su estado y, del abierto, su colección de
 * documentos, la carga (botón o arrastrar) y el índice. Sólo dibuja: el estado y los pedidos al host
 * son de `ProjectsPanel`.
 */
export function ProjectsAside({
  hidden,
  projects,
  projectsLoaded,
  activeId,
  activeProject,
  ragStatus,
  sources,
  projectLoading,
  busy,
  indexing,
  uploadProgress,
  newName,
  onNewNameChange,
  onCreate,
  onOpenProject,
  onDeleteProject,
  onOpenSource,
  onDeleteSource,
  onUpload,
  onIndex,
  fileRef,
}: {
  hidden: boolean;
  projects: RagProject[];
  projectsLoaded: boolean;
  activeId: string | null;
  activeProject: RagProject | null;
  ragStatus: RagStatus | null;
  sources: ProjectSource[];
  projectLoading: boolean;
  busy: string | null;
  indexing: boolean;
  uploadProgress: { done: number; total: number } | null;
  newName: string;
  onNewNameChange: (name: string) => void;
  onCreate: (event: FormEvent) => void;
  onOpenProject: (projectId: string) => void;
  onDeleteProject: (projectId: string) => void;
  onOpenSource: (source: ProjectSource) => void;
  onDeleteSource: (source: ProjectSource) => void;
  onUpload: (files: File[]) => void;
  onIndex: () => void;
  /** El panel vacía el input al terminar de subir, para poder elegir el mismo archivo otra vez. */
  fileRef: RefObject<HTMLInputElement | null>;
}) {
  const [dragging, setDragging] = useState(false);
  return (
    <aside hidden={hidden} className="flex max-h-[45vh] w-full shrink-0 flex-col border-b border-divider bg-surface-raised/55 lg:max-h-none lg:w-80 lg:border-b-0 lg:border-r">
      <div className="min-h-0 flex-1 space-y-5 overflow-y-auto px-4 pb-4 pt-4">
        <form onSubmit={onCreate} className="flex gap-1.5">
          <input value={newName} onChange={(event) => onNewNameChange(event.target.value)} placeholder="Nuevo proyecto" aria-label="Nuevo proyecto" className="min-w-0 flex-1 rounded-lg bg-field px-2.5 py-2 text-xs text-ink-soft focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent" />
          <button type="submit" disabled={busy === "create" || !newName.trim()} className="p-2 text-ink-faint transition hover:text-ink disabled:opacity-40" title="Crear proyecto">
            <IconFolderPlus size={17} />
          </button>
        </form>

        <section className="space-y-2">
          <p className="pl-1 text-2xs font-semibold uppercase tracking-widest text-ink-faint">Proyectos</p>
          {!projectsLoaded ? null : projects.length === 0 ? (
            <p className="rounded-lg border border-dashed border-edge px-3 py-5 text-center text-xs text-ink-faint">Creá el primer proyecto para agregar conocimiento.</p>
          ) : (
            <div className="space-y-0.5 rounded-xl border border-edge bg-field/40 p-1">
              {projects.map((project) => {
                const active = project.id === activeId;
                return (
                  <div key={project.id} className={`flex flex-wrap items-center gap-1 rounded-lg pr-1 transition ${active ? "bg-surface-raised text-ink" : "text-ink-muted hover:bg-surface-raised/50 hover:text-ink-soft"}`}>
                    <button type="button" onClick={() => onOpenProject(project.id)} aria-current={active || undefined} className="flex min-w-28 flex-1 items-center gap-2 px-2.5 py-2 text-left">
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-sm" title={project.name}>{project.name}</span>
                        <span className="mt-0.5 block font-mono text-2xs text-ink-faint">{projectSummary(project, active ? ragStatus : null)}</span>
                      </span>
                      {active && <IconCheck size={14} className="shrink-0 text-(--color-brand)" />}
                    </button>
                    {active && (
                      <div className="ml-auto">
                        <ConfirmButton
                          size="sm"
                          bare
                          icon={<IconTrash size={14} />}
                          label={<span className="sr-only">Eliminar proyecto</span>}
                          question={`¿Eliminar “${shortName(project.name)}”?`}
                          confirmLabel="Eliminar"
                          doneLabel="Eliminado"
                          danger
                          disabled={busy !== null}
                          onConfirm={() => onDeleteProject(project.id)}
                        />
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </section>

        {activeProject && (
          <section className="space-y-2">
            <p className="pl-1 text-2xs font-semibold uppercase tracking-widest text-ink-faint">Colección{projectLoading && sources.length === 0 ? "" : ` (${sources.length} docs)`}</p>
            {sources.map((source) => (
              <div key={source.id} className="group flex flex-wrap items-center gap-2.5 rounded-xl border border-edge bg-field/50 px-2.5 py-2 transition hover:border-divider">
                <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-surface-raised">
                  <IconFileText size={14} className="text-(--color-brand)" />
                </span>
                {/* Con la confirmación abierta la fila se parte en dos: el nombre no se aplasta. */}
                <span className="min-w-28 flex-1">
                  <button
                    type="button"
                    onClick={() => onOpenSource(source)}
                    title={`Ver ${source.original_name}`}
                    aria-label={`Ver ${source.original_name}`}
                    className="block w-full truncate text-left text-xs text-ink-soft hover:text-ink hover:underline"
                  >
                    {source.original_name}
                  </button>
                  <span className="mt-0.5 block font-mono text-2xs text-ink-faint">{formatBytes(source.size_bytes)} · {SOURCE_STATUS[source.status] ?? source.status}</span>
                </span>
                <div className="ml-auto flex items-center">
                {/* El ojo es para el mouse: para el teclado y el lector de pantalla la acción ya es
                    el nombre, y dos botones iguales hacían pasar el tabulador dos veces por fila. */}
                <button
                  type="button"
                  onClick={() => onOpenSource(source)}
                  aria-hidden
                  tabIndex={-1}
                  title="Ver el documento"
                  className="flex h-7 w-7 items-center justify-center text-ink-faint transition hover:text-ink"
                >
                  <IconEye size={15} />
                </button>
                <ConfirmButton
                  size="sm"
                  bare
                  icon={<IconTrash size={14} />}
                  label={<span className="sr-only">Quitar {source.original_name}</span>}
                  question="¿Quitar?"
                  confirmLabel="Quitar"
                  doneLabel="Quitado"
                  danger
                  disabled={busy !== null}
                  onConfirm={() => onDeleteSource(source)}
                />
                </div>
              </div>
            ))}
            <button
              type="button"
              disabled={busy !== null}
              onClick={() => fileRef.current?.click()}
              onDragEnter={(event) => { event.preventDefault(); setDragging(true); }}
              onDragOver={(event) => event.preventDefault()}
              onDragLeave={(event) => { event.preventDefault(); setDragging(false); }}
              onDrop={(event) => {
                event.preventDefault();
                setDragging(false);
                const dropped = Array.from(event.dataTransfer.files);
                if (dropped.length) onUpload(dropped);
              }}
              className={`flex w-full flex-col items-center justify-center rounded-xl border border-dashed px-3 py-4 text-center transition disabled:opacity-50 ${
                dragging
                  ? "border-(--color-brand) bg-(--color-brand)/8 text-ink"
                  : "border-edge text-ink-muted hover:bg-field/60"
              }`}
            >
              <IconUpload size={18} className="mb-1.5 text-(--color-brand)" />
              <span className="text-xs">
                {busy !== "upload"
                  ? "Agregar documentos"
                  : uploadProgress
                    ? `Subiendo ${uploadProgress.done + 1} de ${uploadProgress.total}…`
                    : "Indexando…"}
              </span>
              <span className="mt-0.5 text-2xs text-ink-faint">PDF, TXT o Markdown · se indexan solos</span>
            </button>
            <input
              ref={fileRef}
              type="file"
              multiple
              accept={PROJECT_SOURCE_ACCEPT}
              aria-label="Subir fuente"
              className="hidden"
              disabled={busy !== null}
              onChange={(event) => {
                const selected = Array.from(event.target.files ?? []);
                if (selected.length) onUpload(selected);
              }}
            />
            <div className="flex items-center justify-between gap-2 pt-1">
              <div className="min-w-0 text-2xs text-ink-faint">
                <p>{ragStatus?.ready ? `Índice listo · ${ragStatus.ready_chunk_count ?? ragStatus.corpus_version?.chunk_count ?? 0} fragmentos` : "Sin índice todavía"}</p>
                {indexing && <p className="mt-0.5 text-amber-200">Indexando los documentos…</p>}
                {ragStatus?.latest_job?.status === 'failed' ? (
                  <p role="alert" className="mt-0.5 text-rose-300">
                    {ragStatus.latest_job.error ? ragErrorText(ragStatus.latest_job.error) : "El indexado falló sin dar motivo."}
                  </p>
                ) : null}
              </div>
              <StateButton
                labels={{
                  idle: ragStatus?.ready ? "Reindexar" : "Crear índice",
                  busy: "Indexando...",
                }}
                state={busy === "index" ? "busy" : "idle"}
                icon={<IconDatabaseSearch size={15} />}
                disabled={busy !== null || indexing || sources.length === 0}
                onClick={() => onIndex()}
              />
            </div>
          </section>
        )}
      </div>
    </aside>
  );
}
