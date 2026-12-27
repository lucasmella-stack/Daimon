import { SOURCE_STATUS_LABELS } from "@daimon/core";

import {
  getProjectRagStatus,
  PROJECT_SOURCE_ACCEPT,
  type AskResult,
  type ProjectAnswer,
  type RagProject,
  type RagStatus,
} from "../../app/projectsApi";

const SUPPORTED_SOURCE_SUFFIXES = PROJECT_SOURCE_ACCEPT.split(',')
  .map((part) => part.trim())
  .filter((part) => part.startsWith('.'));

export function isSupportedSource(fileName: string): boolean {
  const lower = fileName.toLowerCase();
  return SUPPORTED_SOURCE_SUFFIXES.some((suffix) => lower.endsWith(suffix));
}

export const ASIDE_COLLAPSED_KEY = 'daimon.projects.asideCollapsed';

const INDEX_POLL_MS = 1500;
// ~6 horas a ritmo de poll, el mismo tope que el host (DAIMON_MONKEYGRAB_INDEX_TIMEOUT_SECS):
// con MinerU en CPU, 17 papers con fórmulas pasan de la hora. Pasado el tope,
// el busy se libera con un error en vez de bloquear el panel para siempre.
const INDEX_POLL_MAX_ATTEMPTS = 14400;

// El único llamador productivo es ProjectsPanel; exportado también para testear el tope y el aborto.
export async function waitForIndexJob(
  projectId: string,
  opts: { pollMs?: number; maxAttempts?: number; isStale?: () => boolean } = {},
): Promise<RagStatus | null> {
  const pollMs = opts.pollMs ?? INDEX_POLL_MS;
  const maxAttempts = opts.maxAttempts ?? INDEX_POLL_MAX_ATTEMPTS;
  for (let attempt = 0; ; attempt += 1) {
    if (opts.isStale?.()) return null;
    const status = await getProjectRagStatus(projectId);
    const jobStatus = status.latest_job?.status;
    if (!jobStatus || (jobStatus !== 'queued' && jobStatus !== 'running')) {
      return status;
    }
    if (attempt + 1 >= maxAttempts) {
      throw new Error("El indexado no terminó a tiempo; revisá el estado en unos minutos.");
    }
    await new Promise((resolve) => setTimeout(resolve, pollMs));
  }
}

/**
 * El prompt de MonkeyGrab numera los fragmentos y a veces el modelo los cita
 * así en el texto («(Fragment 9)», «[Fragmentos 2 y 3]»). La vista ya muestra
 * las fuentes debajo, con su documento y página: esas marcas sólo estorban.
 */
const FRAGMENT_MARKER = /\s*[([](?:Fragments?|Fragmentos?)\s*\d+(?:\s*(?:,|y|and|&)\s*(?:Fragments?|Fragmentos?)?\s*\d+)*[)\]]/gi;

export function withoutFragmentMarkers(text: string): string {
  return text.replace(FRAGMENT_MARKER, "");
}

/** Páginas de una cita que se muestran como botones; el resto queda en «…». */
export const MAX_CITED_PAGES = 6;

/** En la confirmación de borrar: entero, un nombre larguísimo dejaba los botones fuera de pantalla. */
export function shortName(name: string): string {
  return name.length > 40 ? `${name.slice(0, 40)}…` : name;
}

// El host guarda el estado de cada fuente en inglés y para el log: las etiquetas viven en el core,
// las mismas que muestra el teléfono.
export const SOURCE_STATUS = SOURCE_STATUS_LABELS;

/** La línea bajo el nombre del proyecto: cuántos documentos y si se le puede preguntar. */
export function projectSummary(project: RagProject, status: RagStatus | null): string {
  const docs = project.source_count ?? 0;
  const label = `${docs} ${docs === 1 ? "documento" : "documentos"}`;
  if (docs === 0) return label;
  const job = status ? status.latest_job?.status : project.latest_job_status;
  if (job === "queued" || job === "running") return `${label} · indexando`;
  const ready = status ? status.ready : (project.corpus_count ?? 0) > 0;
  if (job === "failed" && !ready) return `${label} · el indexado falló`;
  return `${label} · ${ready ? "listo" : "sin indexar"}`;
}

/** Una respuesta guardada en el host, como turno de la charla. */
export function turnFromAnswer(
  past: ProjectAnswer,
  describeModel?: (modelId: string) => { label: string; cloud: boolean },
): Turn {
  return {
    id: past.id,
    question: past.question,
    answer: past.answer,
    error: null,
    generator: past.model && describeModel ? describeModel(past.model) : null,
    result: {
      answerId: past.id,
      model: past.model,
      noResults: false,
      error: null,
      sources: past.citations.map((citation) => ({
        sourceId: citation.source_id,
        document: citation.document,
        pages: citation.pages,
        bestPage: citation.best_page,
      })),
    },
  };
}

export function newConversationId(): string {
  return globalThis.crypto?.randomUUID?.() ?? `c${Date.now()}${Math.random().toString(36).slice(2, 8)}`;
}

/** Una pregunta al proyecto y lo que respondió el motor. El host guarda cada
    una en su chat, que Recientes lista y vuelve a abrir. */
export interface Turn {
  id: string;
  question: string;
  answer: string;
  result: AskResult | null;
  error: string | null;
  /** Quién redactó la respuesta, tal como estaba el selector al preguntar. */
  generator: { label: string; cloud: boolean } | null;
  stopped?: boolean;
}
