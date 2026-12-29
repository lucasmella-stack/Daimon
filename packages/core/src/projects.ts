/**
 * Los proyectos documentales (`/v1/projects`, el RAG): el contrato del host, el mismo para el
 * escritorio (`apps/shell/src/app/projectsApi.ts` lo envuelve) y el teléfono. desde el teléfono se ven, se crean, se pregunta y se suben archivos.
 */

import { failure, type BotsClientOptions } from "./bots";

export interface RagProject {
  id: string;
  name: string;
  description: string;
  rag_profile: string;
  source_count?: number;
  corpus_count?: number;
  /** Estado del último indexado (queued, running, completed, failed); null si nunca se indexó. */
  latest_job_status?: string | null;
  created_at: string;
  updated_at: string;
}

export interface ProjectSource {
  id: string;
  original_name: string;
  media_type: string;
  size_bytes: number;
  status: string;
  error?: string | null;
  created_at: string;
}

export interface RagCapabilities {
  profile: string;
  formats: string[];
  retrieval: string;
  citations: boolean;
  multimodal: boolean;
}

export interface RagHealth {
  ok: boolean;
  reason: string | null;
  commit: string | null;
  pin_match: boolean | null;
  cuda: Record<string, unknown>;
}

export interface RagStatus {
  ready: boolean;
  profile: string;
  corpus_version: { id: string; chunk_count: number; completed_at?: string } | null;
  /** Fragmentos del índice que responde (el último completado), también durante un reindexado. */
  ready_chunk_count?: number;
  latest_job: { id: string; status: string; chunk_count: number; error?: string | null } | null;
  capabilities: RagCapabilities;
  health: RagHealth;
}

export interface RagSource {
  sourceId: string | null;
  document: string;
  pages: number[];
  bestPage: number;
}

export interface AskResult {
  answerId: string | null;
  model: string | null;
  sources: RagSource[];
  noResults: boolean;
  error: string | null;
}

export interface ProjectAnswer {
  id: string;
  question: string;
  answer: string;
  model: string | null;
  created_at: string;
  citations: { source_id: string | null; document: string; pages: number[]; best_page: number }[];
}

/** Un chat de Proyectos tal como lo lista Recientes: su título es la primera pregunta. */
export interface ProjectConversation {
  id: string;
  project_id: string;
  project_name: string;
  title: string;
  created_at: string;
  updated_at: string;
  answer_count: number;
}

/** El host guarda el estado de cada documento en inglés y para el log: así se le dice a la persona. */
export const SOURCE_STATUS_LABELS: Record<string, string> = {
  pending: "sin indexar",
  indexed: "indexado",
  ready: "indexado",
  failed: "falló al indexar",
};

/** Lo que dice cada estado del último indexado de un proyecto. */
export const JOB_STATUS_LABELS: Record<string, string> = {
  queued: "en cola",
  running: "leyendo los documentos…",
  completed: "listo",
  failed: "falló el indexado",
};

/** Los formatos que el RAG sabe leer, para el selector de archivos. */
export const PROJECT_SOURCE_ACCEPT = ".pdf,.txt,.md,.markdown,application/pdf,text/plain,text/markdown";
export const PROJECT_SOURCE_TYPES = ["application/pdf", "text/plain", "text/markdown"] as const;

/** El fetch de los proyectos: el de bots más lo que necesitan el visor y la salud (texto, blob). */
export interface ProjectsClientOptions extends Omit<BotsClientOptions, "fetch"> {
  fetch: (url: string, init?: RequestInit) => Promise<Response>;
}

export interface ProjectsClient {
  listProjects(): Promise<{ projects: RagProject[] }>;
  createProject(name: string, description: string): Promise<RagProject>;
  getProject(projectId: string): Promise<RagProject>;
  listSources(projectId: string): Promise<{ sources: ProjectSource[] }>;
  ragStatus(projectId: string): Promise<RagStatus>;
  /** Sube un archivo (`Blob` o, en el teléfono, el archivo que da el sistema) con su nombre. */
  uploadSource(projectId: string, file: Blob, name?: string): Promise<ProjectSource>;
  index(projectId: string): Promise<{ id: string; status: string; chunk_count: number }>;
  health(): Promise<RagHealth>;
  /**
   * Pregunta a un proyecto; los trozos llegan por `onToken`, las fuentes en el resultado. `model`
   * elige quién escribe (sin él, el generador de MonkeyGrab); `conversationId`, el chat del proyecto.
   */
  ask(
    projectId: string,
    question: string,
    onToken: (token: string) => void,
    model?: string,
    signal?: AbortSignal,
    conversationId?: string,
  ): Promise<AskResult>;
  deleteProject(projectId: string): Promise<void>;
  listAnswers(projectId: string, conversationId: string): Promise<{ answers: ProjectAnswer[] }>;
  listConversations(): Promise<{ conversations: ProjectConversation[] }>;
  deleteConversation(projectId: string, conversationId: string): Promise<void>;
  sourceFile(projectId: string, sourceId: string): Promise<Blob>;
  deleteSource(projectId: string, sourceId: string): Promise<void>;
  /** Estudio: resumen, esquema o cuestionario de una fuente con el modelo elegido (sin él, el local). */
  /** `focus`: lo escrito en el cuadro de Estudio, en qué enfocar el material. */
  study(projectId: string, kind: StudyKind, sourceId: string, model?: string, focus?: string): Promise<StudyResult>;
}

/** Lo que arma Estudio de un documento (como el Estudio de MonkeyGrab): un resumen, un esquema o un cuestionario. */
export type StudyKind = "summary" | "outline" | "quiz";

export interface StudySummary {
  title: string;
  summary: string;
  key_points: string[];
}

export interface StudyOutlineNode {
  title: string;
  children: StudyOutlineNode[];
}

export interface StudyOutline {
  title: string;
  sections: StudyOutlineNode[];
}

export interface StudyQuizQuestion {
  question: string;
  options: string[];
  /** Índice de la opción correcta (0–3). */
  answer: number;
  explanation: string;
}

export type StudyResult =
  | { kind: "summary"; document: string; artifact: StudySummary; truncated: boolean }
  | { kind: "outline"; document: string; artifact: StudyOutline; truncated: boolean }
  | { kind: "quiz"; document: string; artifact: { questions: StudyQuizQuestion[] }; truncated: boolean };

function toSource(raw: { source_id?: string | null; document: string; pages?: number[]; best_page?: number }): RagSource {
  return { sourceId: raw.source_id ?? null, document: raw.document, pages: raw.pages ?? [], bestPage: raw.best_page ?? 0 };
}

export function createProjectsClient(options: ProjectsClientOptions): ProjectsClient {
  const base = () => `${typeof options.baseUrl === "function" ? options.baseUrl() : options.baseUrl}/v1/projects`;
  const headers = (extra: Record<string, string> = {}): Record<string, string> => ({ ...extra, ...(options.headers?.() ?? {}) });
  const json = async <T>(url: string, init: RequestInit = {}, fallback?: string): Promise<T> => {
    const res = await options.fetch(url, { cache: "no-store", ...init, headers: headers(init.headers as Record<string, string>) });
    if (!res.ok) throw await failure(res, fallback ?? `Request failed: HTTP ${res.status}`);
    return (await res.json()) as T;
  };
  const jsonBody = (body: unknown): RequestInit => ({
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });

  return {
    listProjects: () => json(base()),
    createProject: (name, description) => json(base(), jsonBody({ name, description })),
    getProject: (projectId) => json(`${base()}/${projectId}`),
    listSources: (projectId) => json(`${base()}/${projectId}/sources`),
    ragStatus: (projectId) => json(`${base()}/${projectId}/rag/status`),
    uploadSource(projectId, file, name) {
      const body = new FormData();
      if (name) body.append("file", file, name);
      else body.append("file", file);
      body.append("tenant_id", "personal");
      return json(`${base()}/${projectId}/sources`, { method: "POST", body });
    },
    index: (projectId) => json(`${base()}/${projectId}/index`, jsonBody({ tenant_id: "personal" })),

    async health() {
      const res = await options.fetch(`${base()}/health`, { headers: headers(), cache: "no-store" });
      if (!res.ok && res.status !== 503) throw new Error(`Salud del RAG (HTTP ${res.status})`);
      return (await res.json()) as RagHealth;
    },

    async ask(projectId, question, onToken, model, signal, conversationId) {
      const res = await options.fetch(`${base()}/${projectId}/ask`, {
        method: "POST",
        headers: headers({ "Content-Type": "application/json" }),
        body: JSON.stringify({
          question,
          tenant_id: "personal",
          ...(model ? { model } : {}),
          ...(conversationId ? { conversation_id: conversationId } : {}),
        }),
        signal,
      });
      if (!res.ok) throw await failure(res, `HTTP ${res.status}`);
      const result: AskResult = { answerId: null, model: null, sources: [], noResults: false, error: null };
      // El backend cierra todo stream con `sources`, `no_results` o `error`; si el SSE se corta
      // antes, la respuesta estaría vacía sin aviso.
      let closed = false;
      const handle = (block: string) => {
        const fields: Record<string, string> = {};
        for (const line of block.split("\n")) {
          const idx = line.indexOf(":");
          if (idx > 0) fields[line.slice(0, idx)] = line.slice(idx + 1).trim();
        }
        const data = fields.data ? (JSON.parse(fields.data) as Record<string, unknown>) : {};
        switch (fields.event) {
          case "token":
            onToken(String(data.token ?? ""));
            break;
          case "sources":
            result.answerId = typeof data.answer_id === "string" ? data.answer_id : null;
            result.model = typeof data.model === "string" ? data.model : null;
            result.sources = Array.isArray(data.sources) ? (data.sources as Parameters<typeof toSource>[0][]).map(toSource) : [];
            closed = true;
            break;
          case "no_results":
            result.noResults = true;
            closed = true;
            break;
          case "error":
            result.error = String(data.error ?? "error");
            closed = true;
            break;
          default:
            break;
        }
      };
      if (res.body) {
        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buffered = "";
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          buffered += decoder.decode(value, { stream: true });
          const blocks = buffered.split("\n\n");
          buffered = blocks.pop() ?? "";
          blocks.filter((b) => b.trim()).forEach(handle);
        }
        if (buffered.trim()) handle(buffered);
      }
      if (!closed) result.error = "La respuesta llegó incompleta (stream truncado).";
      return result;
    },

    async deleteProject(projectId) {
      const res = await options.fetch(`${base()}/${projectId}`, { method: "DELETE", headers: headers() });
      if (!res.ok) throw new Error(`No se pudo eliminar el proyecto (HTTP ${res.status})`);
    },
    listAnswers: (projectId, conversationId) =>
      json(`${base()}/${projectId}/answers?conversation_id=${encodeURIComponent(conversationId)}`),
    listConversations: () => json(`${base()}/conversations`),
    async deleteConversation(projectId, conversationId) {
      const res = await options.fetch(`${base()}/${projectId}/conversations/${encodeURIComponent(conversationId)}`, {
        method: "DELETE",
        headers: headers(),
      });
      if (!res.ok && res.status !== 404) throw new Error(`No se pudo eliminar el chat (HTTP ${res.status})`);
    },
    async sourceFile(projectId, sourceId) {
      const res = await options.fetch(`${base()}/${projectId}/sources/${sourceId}/file`, { headers: headers(), cache: "no-store" });
      if (!res.ok) {
        throw new Error(res.status === 404 ? "Ese documento ya no está en el proyecto." : `No se pudo abrir el documento (HTTP ${res.status})`);
      }
      return res.blob();
    },
    async deleteSource(projectId, sourceId) {
      const res = await options.fetch(`${base()}/${projectId}/sources/${sourceId}`, { method: "DELETE", headers: headers() });
      if (!res.ok) throw new Error(`No se pudo quitar el documento (HTTP ${res.status})`);
    },
    study: (projectId, kind, sourceId, model, focus) =>
      json(
        `${base()}/${projectId}/study`,
        jsonBody({
          tenant_id: "personal",
          kind,
          source_id: sourceId,
          ...(model ? { model } : {}),
          ...(focus?.trim() ? { focus: focus.trim() } : {}),
        }),
        "No se pudo armar el material de estudio",
      ),
  };
}

/** Los errores del motor llegan en inglés y pensados para el log: los conocidos se dicen bien. */
const RAG_ERROR_TEXTS: Record<string, string> = {
  "project has no completed corpus version":
    "Este proyecto todavía no tiene documentos procesados. Subí uno y esperá a que termine.",
};

export function ragErrorText(message: string): string {
  const failed = /^(\d+) document\(s\) failed to index or produced no chunks: (.+)$/s.exec(message);
  if (failed) {
    const count = Number(failed[1]);
    return `${count === 1 ? "No se pudo indexar 1 documento" : `No se pudieron indexar ${count} documentos`}: ${failed[2]}`;
  }
  if (/out of memory/i.test(message)) {
    // El reranker o MinerU no cupieron en la GPU junto al modelo de chat.
    return "La GPU se quedó sin memoria durante la búsqueda. Vuelve a intentarlo; si se repite, baja RERANKER_BATCH_SIZE o pasa el reranker a CPU (RERANKER_DEVICE=cpu).";
  }
  if (message.startsWith("MonkeyGrab service unreachable")) return "Falta MonkeyGrab, que se instala aparte, o no está andando.";
  return RAG_ERROR_TEXTS[message] ?? message;
}
