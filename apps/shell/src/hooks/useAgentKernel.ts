import { useCallback, useEffect, useRef, useState } from "react";
import { inExecutionOrder, replyOrder, stepsFromWire, type RunStep } from "@daimon/core";
import type {
  AgentRunStatus,
  AgentRunSummary,
  AgentSessionSummary,
  AgentTaskSummary,
} from "@daimon/core";

import type { AgentInputCommand } from "../app/agentCommands.js";
import { modelChoiceWireFields, teamChoiceFor, type AgentModelChoice } from "../app/agentModels.js";
import { loadAgentTeamPrefs } from "../app/agentTeamPrefs.js";
import type { SentRunMode } from "../app/runMode.js";
import { isFinished } from "../app/runStatus.js";
import { approvalSecret } from "../app/approvalSecret.js";
import { APROBACION_DE_ESCRITORIO, APROBACION_EN_LA_MAQUINA } from "../app/approvalText.js";
import { fetchJson, hostHeaders } from "../app/http.js";
import { getBackendHost } from "../app/remote.js";
import { LOCAL_HOST_BASE_URL } from "../voice/endpoints.js";

const ACTIVE_SESSION_KEY = "daimon.agent-kernel.active-session";
/** La sesión del lado derecho en la vista dividida. */
const SPLIT_SESSION_KEY = "daimon.editor.split";
/** Cuántas sesiones se ven lado a lado como mucho (la activa más las de al lado). */
export const MAX_SESSION_COLUMNS = 4;

/** Las columnas guardadas: una lista en JSON, o el id suelto de cuando había una sola. */
function readSideSessions(): string[] {
  const raw = localStorage.getItem(SPLIT_SESSION_KEY);
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (Array.isArray(parsed)) return parsed.filter((id): id is string => typeof id === "string");
  } catch {
    // El formato viejo: un id sin comillas.
  }
  return [raw];
}
const BASE = `${LOCAL_HOST_BASE_URL}/v1/agent-kernel`;
/** La raíz de la API del kernel, para quien pida corridas por su cuenta (`useRunSnapshot`). */
export const AGENT_KERNEL_BASE = BASE;

interface SessionWire {
  id: string;
  title: string;
  workspace: string;
  surface: string;
  created_at: string;
  updated_at: string;
  /** Rail flags live inside the session metadata (no schema migration). */
  metadata?: {
    pinned?: boolean;
    archived?: boolean;
    unread?: boolean;
    order?: number;
    forked_from?: { objective?: string; answer?: string } | null;
  };
  /** La PR de su rama, de la caché del host (sólo si tiene). */
  pr?: AgentSessionSummary["pr"];
}

export interface SessionFlags {
  pinned?: boolean;
  archived?: boolean;
  unread?: boolean;
  order?: number;
}

interface TaskWire {
  id: string;
  run_id: string;
  title: string;
  agent_id: string;
  status: string;
  /** Lo que devolvió el agente al terminar la tarea: es el cuerpo de la conversación. */
  result?: { output?: string; model?: string; steps?: unknown } | null;
  /** Los pasos ya hechos de una tarea en marcha; terminada, van en `result.steps`. */
  steps?: unknown;
  error?: string | null;
  updated_at?: string;
  /** El paso en curso (host: `agent_kernel.progress`), con `since` en segundos. */
  progress?: { text: string; since: number; thought?: string; context?: { used: number; window: number | null } } | null;
  depends: string[];
  write_scopes: string[];
  mandatory: boolean;
}

interface RunWire {
  id: string;
  session_id: string;
  objective: string;
  surface: string;
  workspace: string;
  mode: "copilot" | "team";
  status: AgentRunStatus;
  created_at: string;
  updated_at: string;
  tasks: TaskWire[];
}

interface CodingWorkflowWire {
  session: SessionWire;
  run: RunWire;
  workflow: { worktree: string; branch: string };
}

interface ApprovalWire {
  id: string;
  status: string;
  action_type: string;
  rationale: string;
  /** `plan` en `plan:approve`; `tool` y `args` en un paso de Manual (`step:*`). */
  payload?: Record<string, unknown>;
  /**
   * La huella de lo que pide, sólo en las acciones que salen de la máquina. Se
   * devuelve tal cual al aprobar: el host rechaza aprobar otro contenido.
   */
  payload_hash?: string | null;
}

interface ArtifactWire {
  id: string;
  kind: string;
  name: string;
  checksum: string;
  metadata: Record<string, unknown>;
}

export interface RunSnapshotWire extends RunWire {
  policy?: { writer_agent_requested?: string | null };
  approvals: ApprovalWire[];
  artifacts: ArtifactWire[];
}

export interface PendingApproval {
  id: string;
  actionType: string;
  rationale: string;
  payload: Record<string, unknown>;
}
/** Una tarea de la ejecución con lo que dejó escrito su agente. */
export interface RunTaskDetail {
  id: string;
  title: string;
  agentId: string;
  status: string;
  output: string;
  error: string;
  /** El modelo que respondió, según el host; "" mientras no terminó. */
  model: string;
  /** Cuándo cambió por última vez (ms): terminada, es cuándo contestó. */
  updatedAt?: number;
  /** Lo que está haciendo ahora («Leyendo precios.py») y desde cuándo (ms); null si no corre. */
  progress?: TaskProgress | null;
  /** Lo que el agente fue haciendo, en orden (host: `step_text.trace_entry`). */
  steps?: RunStep[];
}

/**
 * Los pasos de una tarea con todo lo que salió. La consulta de la corrida trae sólo el renglón de
 * cada paso (viaja cada 2 s); esto se pide una vez, cuando la persona abre uno.
 */
export async function loadTaskSteps(taskId: string): Promise<RunStep[]> {
  const body = await fetchJson<{ steps?: unknown }>(`${BASE}/tasks/${encodeURIComponent(taskId)}/steps`);
  return stepsFromWire(body.steps);
}

/** De dónde viene una sesión bifurcada: lo que se pidió y lo que Daimon contestó en la otra. */
export interface ForkSeed {
  objective: string;
  answer: string;
}

export interface TaskProgress {
  text: string;
  since: number;
  /** Lo que el modelo pensó antes de su último paso, si lo dejó dicho. Sólo mientras corre. */
  thought?: string;
  /** Cuánto de la ventana ocupó la última vuelta del modelo, y la ventana si se sabe. */
  context?: { used: number; window: number | null };
}

export interface RunArtifact {
  id: string;
  kind: string;
  name: string;
  /** Lo que el host anotó del artefacto (modelo, tokens, `context_used`...). */
  metadata: Record<string, unknown>;
}
export interface AgentKernelApi {
  sessions: AgentSessionSummary[];
  runs: AgentRunSummary[];
  activeSessionId: string | null;
  activeRun: AgentRunSummary | null;
  /** Pending approvals and artifacts of the active run, refreshed with the poll. */
  pendingApprovals: PendingApproval[];
  /** Algo que la corrida hizo distinto de lo pedido y hay que decir (p. ej. Manual con un CLI). */
  runNotice: string | null;
  artifacts: RunArtifact[];
  /** Tareas de la ejecución activa con el texto que dejó cada agente. */
  runTasks: RunTaskDetail[];
  busy: boolean;
  phaseLabel: string;
  selectSession: (id: string) => void;
  /**
   * «Nuevo»: deja el cuadro vacío en esa carpeta, sin crear nada. La sesión nace
   * con el primer pedido; antes cada «Nuevo» dejaba una «Nueva sesión» vacía en la lista.
   */
  newSession: (workspace?: string) => void;
  /** La carpeta del borrador de «Nuevo» mientras no hay sesión elegida (`null` si no hay borrador). */
  draftWorkspace: string | null;
  /** La respuesta desde la que se bifurcó el borrador de «Nuevo»; viaja con su primer pedido. */
  forkSeed: ForkSeed | null;
  /** De dónde viene la sesión abierta, si nació de una bifurcación: se sigue viendo arriba del hilo. */
  activeForkOrigin: ForkSeed | null;
  /** Abre un borrador de sesión nueva que arranca con esa respuesta como contexto. */
  forkFrom: (workspace: string, seed: ForkSeed) => void;
  clearFork: () => void;
  startCodingTeam: (
    objective: string,
    workspace: string,
    attachmentIds?: string[],
    choice?: AgentModelChoice,
    runMode?: SentRunMode,
    /**
     * `column`: el pedido salió de la columna de esa sesión; la nueva queda en su lugar. `right`
     * sin columna es la primera de al lado (lo de cuando había una sola).
     */
    options?: { side?: "left" | "right"; column?: string; sessionId?: string | null; accepts?: boolean },
  ) => Promise<AgentRunSummary>;
  runCommand: (command: AgentInputCommand) => Promise<string>;
  /** Lo mismo que `runCommand`, para la corrida de cualquier chat (el derecho de la vista dividida). */
  runCommandFor: (run: AgentRunSummary | null, command: AgentInputCommand) => Promise<string>;
  /** Las sesiones abiertas al lado de la activa, en orden (varias). */
  sideSessionIds: string[];
  /** La primera de al lado; `null` sin columnas. Lo de cuando había una sola. */
  splitSessionId: string | null;
  /** Abre una sesión al lado; con `replace`, en el lugar de esa columna. Llenas, pisa la última. */
  openSplit: (id: string, options?: { replace?: string }) => void;
  /** Cierra esa columna; sin id, todas las de al lado. */
  closeSplit: (id?: string) => void;
  refresh: () => Promise<void>;
  /** Registra el checksum de un diff que el usuario ya vio en pantalla, para
   *  que "Finalizar" no exija volver a ejecutar /diff. */
  markDiffReviewed: (checksum: string) => void;
  markDiffReviewedFor: (runId: string, checksum: string) => void;
  /** El checksum del diff que la persona marcó como revisado en esa corrida (el que exige integrar). */
  reviewedChecksumFor: (runId: string | null) => string | null;
  /** Rail actions: update the local list right away instead of waiting a poll. */
  renameSession: (id: string, title: string) => Promise<AgentSessionSummary>;
  setSessionFlags: (id: string, flags: SessionFlags) => Promise<AgentSessionSummary>;
  /** Rejects with the host `detail` (409 while a run is still active). */
  deleteSession: (id: string) => Promise<void>;
}

/** El origen de una sesión bifurcada, si el host lo guardó entero. */
function forkOrigin(raw: { objective?: string; answer?: string } | null | undefined): ForkSeed | undefined {
  return raw && typeof raw.objective === "string" && typeof raw.answer === "string"
    ? { objective: raw.objective, answer: raw.answer }
    : undefined;
}

function fromWire(session: SessionWire): AgentSessionSummary {
  return {
    id: session.id,
    title: session.title,
    workspace: session.workspace,
    surface: session.surface,
    createdAt: Date.parse(session.created_at),
    updatedAt: Date.parse(session.updated_at),
    pinned: session.metadata?.pinned,
    archived: session.metadata?.archived,
    unread: session.metadata?.unread,
    order: session.metadata?.order,
    pr: session.pr,
  };
}

function taskFromWire(task: TaskWire): AgentTaskSummary {
  return {
    id: task.id,
    runId: task.run_id,
    title: task.title,
    agentId: task.agent_id,
    status: task.status,
    model: task.result?.model,
    dependsOn: task.depends,
    writeScopes: task.write_scopes,
    mandatory: task.mandatory,
  };
}

/** Lo que se muestra de una corrida: sus tareas, artefactos y permisos pendientes. */
export interface RunSnapshot {
  runId: string | null;
  /** Si la corrida ya había terminado cuando se tomó: sólo entonces no cambia más. */
  finished: boolean;
  approvals: PendingApproval[];
  notice: string | null;
  artifacts: RunArtifact[];
  tasks: RunTaskDetail[];
}

export const EMPTY_SNAPSHOT: RunSnapshot = { runId: null, finished: false, approvals: [], notice: null, artifacts: [], tasks: [] };

/** La foto de una corrida, armada desde lo que manda el host (un solo lugar para los dos chats). */
export function snapshotFromWire(detail: RunSnapshotWire, runId: string, finished: boolean): RunSnapshot {
  return {
    approvals: detail.approvals
      .filter((item) => item.status === "pending")
      .map((item) => ({
        id: item.id,
        actionType: item.action_type,
        rationale: item.rationale,
        payload: item.payload ?? {},
      })),
    notice: writerNotice(detail.policy?.writer_agent_requested),
    artifacts: detail.artifacts.map((item) => ({
      id: item.id,
      kind: item.kind,
      name: item.name,
      metadata: item.metadata ?? {},
    })),
    runId,
    finished,
    tasks: inExecutionOrder(detail.tasks).map((task) => ({
      id: task.id,
      title: task.title,
      agentId: task.agent_id,
      status: task.status,
      output: task.result?.output ?? "",
      error: task.error ?? "",
      model: task.result?.model ?? "",
      ...(task.updated_at && !Number.isNaN(Date.parse(task.updated_at)) ? { updatedAt: Date.parse(task.updated_at) } : {}),
      progress: task.progress
        ? {
            text: task.progress.text,
            since: Math.round(task.progress.since * 1000),
            ...(task.progress.thought ? { thought: task.progress.thought } : {}),
            ...(task.progress.context ? { context: task.progress.context } : {}),
          }
        : null,
      steps: stepsFromWire(task.steps ?? task.result?.steps),
    })),
  };
}

/** Manual sólo puede frenar al agente nativo: si se pidió otro, se dice. */
function writerNotice(requested: string | null | undefined): string | null {
  if (!requested) return null;
  return `Manual pregunta antes de cada cambio y sólo el agente nativo puede frenar a mitad de camino: esta corrida usa el nativo en lugar de ${requested}.`;
}

function runFromWire(run: RunWire): AgentRunSummary {
  return {
    id: run.id,
    sessionId: run.session_id,
    objective: run.objective,
    surface: run.surface,
    workspace: run.workspace,
    mode: run.mode,
    status: run.status,
    createdAt: Date.parse(run.created_at),
    updatedAt: Date.parse(run.updated_at),
    tasks: inExecutionOrder(run.tasks).map(taskFromWire),
  };
}

export function phaseForRun(run: AgentRunSummary | null): string {
  if (!run) return "Sin ejecución";
  if (run.status === "waiting_approval") return "Requiere aprobación";
  if (run.status === "queued") return "Preparando equipo…";
  if (run.status === "paused") return "En pausa";
  if (run.status === "failed") return "Falló";
  if (run.status === "cancelled") return "Cancelado";
  if (run.status === "completed") return "Completado";
  const activeTask = run.tasks.find((task) => task.status === "running");
  return activeTask?.title ?? "Trabajando…";
}

interface FinishResult {
  merged_commit: string | null;
  /** Modo aplicar: el diff cae en el árbol de la persona, sin commit ni merge. */
  applied_to?: string | null;
  cleaned: boolean;
}

/** El host acepta hasta 500 caracteres de mensaje (`CodingFinishRequest.message`). */
const COMMIT_MESSAGE_MAX = 500;

/**
 * El mensaje del commit al integrar: el pedido, recortado a lo que acepta el host.
 * Con un pedido de más de ~490 caracteres, Integrar fallaba con 422.
 */
export function commitMessageFor(objective: string): string {
  const message = `Daimon: ${objective}`;
  return message.length <= COMMIT_MESSAGE_MAX ? message : `${message.slice(0, COMMIT_MESSAGE_MAX - 1)}…`;
}

/** Lo que se le dice a la persona al integrar. En modo aplicar no hay commit: decía «Integrado en null». */
export function finishMessage(result: FinishResult): string {
  if (result.merged_commit) return `Listo: integrado en el commit ${result.merged_commit.slice(0, 7)}.`;
  return `Listo: los cambios ya están en ${result.applied_to ?? "tu carpeta"} (sin commit).`;
}

export interface AgentKernelOptions {
  /**
   * La ventana de una sesión (`?window=session`): arranca en esa sesión y no lee
   * ni escribe lo que eligió la ventana principal (el `localStorage` es de las
   * dos). Sin vista dividida; si la sesión desaparece, queda vacía.
   */
  sessionId?: string;
}

/** Cada cuánto se consulta al host con una corrida en marcha, y cada cuánto en reposo. */
const POLL_LIVE_MS = 2000;
const POLL_IDLE_MS = 10_000;

function sameData(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

export function useAgentKernel(options: AgentKernelOptions = {}): AgentKernelApi {
  const pinned = useRef(options.sessionId !== undefined).current;
  // Hasta la primera respuesta no se sabe si hay algo en marcha: se consulta rápido.
  const liveRef = useRef(true);
  /** Una respuesta vieja no pisa a otra más nueva: las listas por un lado, la foto de la corrida por otro. */
  const [listOrder] = useState(replyOrder);
  const [photoOrder] = useState(replyOrder);
  /** Consultas de las listas que el host todavía no contestó. */
  const unansweredRef = useRef(0);
  const warnedHostDown = useRef(false);
  const lastRefreshRef = useRef(0);
  const [sessions, setSessions] = useState<AgentSessionSummary[]>([]);
  const [runs, setRuns] = useState<AgentRunSummary[]>([]);
  const [activeSessionId, setActiveSessionId] = useState<string | null>(
    () => (pinned ? options.sessionId ?? null : localStorage.getItem(ACTIVE_SESSION_KEY)),
  );
  const [snapshot, setSnapshot] = useState<RunSnapshot>(EMPTY_SNAPSHOT);
  const [draftWorkspace, setDraftWorkspace] = useState<string | null>(null);
  // La semilla vive con el borrador: elegir otra sesión o abrir un «Nuevo» limpio la descarta.
  const [forkSeed, setForkSeedState] = useState<ForkSeed | null>(null);
  const [forkOrigins, setForkOrigins] = useState<Record<string, ForkSeed>>({});
  const forkRef = useRef<ForkSeed | null>(null);
  const setForkSeed = useCallback((seed: ForkSeed | null) => {
    forkRef.current = seed;
    setForkSeedState(seed);
  }, []);
  const [sideSessionIds, setSideSessionIds] = useState<string[]>(() => (pinned ? [] : readSideSessions()));
  // Lo que eligió esta ventana se guarda sólo si es la principal.
  const remember = useCallback(
    (key: string, value: string | null) => {
      if (pinned) return;
      if (value) localStorage.setItem(key, value);
      else localStorage.removeItem(key);
    },
    [pinned],
  );
  const sideRef = useRef(sideSessionIds);
  sideRef.current = sideSessionIds;
  const activeRef = useRef(activeSessionId);
  /** Espejo del snapshot: el poll corre cada 2 s y no puede depender del render. */
  const snapshotRef = useRef<{ runId: string | null; finished: boolean }>({ runId: null, finished: false });
  const reviewedDiffs = useRef(new Map<string, string>());
  // Lo mismo, como estado: Cambios lo lee para decir "Revisado" (el ref es el que lee /finish).
  const [reviewedChecksums, setReviewedChecksums] = useState<Record<string, string>>({});
  /** Espejo de la ejecución activa: `markDiffReviewed` puede llegar desde un callback viejo. */
  const activeRunRef = useRef<AgentRunSummary | null>(null);
  // Snapshot failures are logged once per cause (not per poll tick, every 2s)
  // so a down host doesn't flood the console — mirrors the knowledge-injection
  // dedupe in chat_support.py (`_KNOWLEDGE_FAILURE`).
  const warnedSnapshotFailures = useRef(new Set<string>());
  activeRef.current = activeSessionId;

  // La lista más reciente, para que abrir una sesión sepa si estaba sin leer.
  const sessionsRef = useRef(sessions);
  sessionsRef.current = sessions;
  // `patchSession` se define más abajo; se llama a través de este ref.
  const markReadRef = useRef<(id: string) => void>(() => {});

  const writeSide = useCallback(
    (next: string[]) => {
      sideRef.current = next;
      setSideSessionIds(next);
      remember(SPLIT_SESSION_KEY, next.length > 0 ? JSON.stringify(next) : null);
    },
    [remember],
  );

  const closeSplit = useCallback(
    (id?: string) => writeSide(id === undefined ? [] : sideRef.current.filter((item) => item !== id)),
    [writeSide],
  );

  const openSplit = useCallback(
    (id: string, options: { replace?: string } = {}) => {
      // La misma sesión no se muestra dos veces; la ventana de una sesión no se divide.
      if (pinned || id === activeRef.current) return;
      const current = sideRef.current;
      const at = options.replace ? current.indexOf(options.replace) : -1;
      let next: string[];
      if (at >= 0) next = current.map((item, index) => (index === at ? id : item)).filter((item, index, all) => all.indexOf(item) === index);
      else if (current.includes(id)) return;
      else if (current.length >= MAX_SESSION_COLUMNS - 1) next = [...current.slice(0, -1), id];
      else next = [...current, id];
      writeSide(next);
    },
    [pinned, writeSide],
  );

  // Cuando la sesión de la izquierda se va (borrada o desaparecida), la de la
  // derecha pasa a la izquierda, como al cerrar el chat izquierdo; sin vista
  // dividida, la primera de la lista. Nunca queda la misma sesión a los dos lados.
  const successorOf = useCallback(
    (remaining: AgentSessionSummary[]): string | null => {
      if (pinned) return null;
      // La primera de al lado que siga existiendo pasa a ser la activa (y deja de estar al lado).
      const next = sideRef.current.find((id) => remaining.some((session) => session.id === id));
      if (next) {
        closeSplit(next);
        return next;
      }
      return remaining[0]?.id ?? null;
    },
    [closeSplit, pinned],
  );

  // `refresh` se define más abajo y depende de lo que esta función cambia: se llega por una ref.
  const refreshRef = useRef<() => Promise<void>>(async () => {});
  const selectSession = useCallback((id: string) => {
    // Elegir en la lista una que estaba al lado la trae a la primera columna: deja de estar al lado.
    if (sideRef.current.includes(id)) closeSplit(id);
    setActiveSessionId(id);
    setDraftWorkspace(null);
    setForkSeed(null);
    remember(ACTIVE_SESSION_KEY, id);
    // Trae su corrida en el momento: en reposo la consulta siguiente puede tardar 10 s, y mientras
    // tanto el hilo mostraba las tareas de la sesión anterior (21/11/2026).
    activeRef.current = id;
    void refreshRef.current();
    // Abrir una sesión marcada como no leída la marca como leída.
    if (sessionsRef.current.find((session) => session.id === id)?.unread) markReadRef.current(id);
  }, [closeSplit, remember, setForkSeed]);

  const load = useCallback(async () => {
    lastRefreshRef.current = Date.now();
    const turn = listOrder.start();
    unansweredRef.current += 1;
    try {
      const [sessionPayload, runPayload] = await Promise.all([
        fetchJson<{ sessions: SessionWire[] }>(`${BASE}/sessions`),
        fetchJson<{ runs: RunWire[] }>(`${BASE}/run-summaries`),
      ]).finally(() => {
        unansweredRef.current -= 1;
      });
      // Llegó después de otra más nueva: volvía a poner «en marcha» una corrida ya vista terminada.
      if (!listOrder.accept(turn)) return;
      warnedHostDown.current = false;
      const next = sessionPayload.sessions.map(fromWire);
      const origins: Record<string, ForkSeed> = {};
      for (const session of sessionPayload.sessions) {
        const origin = forkOrigin(session.metadata?.forked_from);
        if (origin) origins[session.id] = origin;
      }
      setForkOrigins((current) => (sameData(current, origins) ? current : origins));
      const nextRuns = runPayload.runs.map(runFromWire);
      // La misma respuesta no cambia el estado: sin esto cada consulta volvía a dibujar el Editor.
      setSessions((current) => (sameData(current, next) ? current : next));
      setRuns((current) => (sameData(current, nextRuns) ? current : nextRuns));
      liveRef.current = runPayload.runs.some((run) => !isFinished(run.status));
      const activeWire = runPayload.runs.find((run) => run.session_id === activeRef.current);
      // Las columnas de sesiones borradas o que ya no existen se cierran.
      const alive = sideRef.current.filter((id) => next.some((session) => session.id === id));
      if (alive.length !== sideRef.current.length) writeSide(alive);
      if (activeRef.current && !next.some((session) => session.id === activeRef.current)) {
        const fallback = successorOf(next);
        setActiveSessionId(fallback);
        remember(ACTIVE_SESSION_KEY, fallback);
      }
      // The centre pane shows approvals and artifacts; fetch them with the same
      // poll instead of making the user type /status to discover them. Kept in
      // its own try/catch: a failed snapshot fetch must reset to empty instead of
      // leaving stale approvals on screen.
      const finished = activeWire
        ? isFinished(activeWire.status)
        : false;
      // Una ejecución terminada también se pide: es la conversación de una
      // sesión vieja, y sin esto abrir una sesión del panel no mostraba nada.
      // Ya terminada no cambia, así que se trae una sola vez por ejecución.
      // Y tiene que ser la foto de la corrida YA terminada: la que se tomó mientras esperaba
      // un permiso seguía mostrando Aprobar/Rechazar después de rechazarlo (21/10/2026).
      const alreadyLoaded =
        finished && snapshotRef.current.runId === activeWire?.id && snapshotRef.current.finished;
      if (activeWire && !alreadyLoaded) {
        const photo = photoOrder.start();
        try {
          const detail = await fetchJson<RunSnapshotWire>(`${BASE}/runs/${activeWire.id}`);
          if (!photoOrder.accept(photo)) return;
          warnedSnapshotFailures.current.clear();
          // La misma foto no cambia el estado: una corrida viva se consulta cada 2 s.
          const next = snapshotFromWire(detail, activeWire.id, finished);
          setSnapshot((current) => (sameData(current, next) ? current : next));
        } catch (cause) {
          if (!photoOrder.accept(photo)) return;
          // A failed snapshot must not leave stale approvals/artifacts on
          // screen (they could be stale, e.g. from a since-approved item).
          const key = cause instanceof Error ? `${cause.name}:${cause.message}` : String(cause);
          if (!warnedSnapshotFailures.current.has(key)) {
            warnedSnapshotFailures.current.add(key);
            console.warn("No se pudo refrescar el snapshot del run activo:", cause);
          }
          setSnapshot(EMPTY_SNAPSHOT);
        }
      } else if (!activeWire) {
        // Sin corrida activa no hay nada que mostrar. Con una terminada y ya cargada, se deja
        // como está: vaciarla acá la hacía desaparecer hasta el refresco siguiente, cada 2 s.
        setSnapshot(EMPTY_SNAPSHOT);
      }
    } catch (cause) {
      // El host puede estar arrancando: la consulta siguiente se recupera sola. Se avisa una vez,
      // no en cada consulta, para que un host caído no quede sin rastro.
      liveRef.current = true;
      if (!warnedHostDown.current) {
        warnedHostDown.current = true;
        console.warn("No se pudieron traer las sesiones y corridas del host:", cause);
      }
    }
  }, [listOrder, photoOrder, remember, successorOf, writeSide]);

  /** Después de un cambio hecho acá: lo que ya se había preguntado trae lo de antes y se descarta. */
  const refresh = useCallback(() => {
    listOrder.discardPending();
    return load();
  }, [listOrder, load]);

  // Con algo en marcha se consulta cada 2 s. En reposo, cada 10: lo que arranca desde esta
  // ventana refresca en el momento (y prende `liveRef`), así que la espera larga sólo demora
  // enterarse de lo que arrancó en otro lado. Sin contestar la anterior no sale otra —amontonadas
  // ocupan las conexiones y «Frenar» haría cola atrás—, salvo que en 10 s se la dé por perdida.
  useEffect(() => {
    void refresh();
    const timer = window.setInterval(() => {
      const now = liveRef.current && unansweredRef.current === 0;
      if (now || Date.now() - lastRefreshRef.current >= POLL_IDLE_MS) void load();
    }, POLL_LIVE_MS);
    return () => window.clearInterval(timer);
  }, [load, refresh]);

  refreshRef.current = refresh;

  const newSession = useCallback((workspace = "") => {
    // Una que estaba al lado sigue al lado: el borrador ocupa la columna principal.
    setActiveSessionId(null);
    remember(ACTIVE_SESSION_KEY, null);
    setDraftWorkspace(workspace);
    setForkSeed(null);
  }, [remember, setForkSeed]);

  const forkFrom = useCallback(
    (workspace: string, seed: ForkSeed) => {
      newSession(workspace);
      setForkSeed(seed);
    },
    [newSession, setForkSeed],
  );
  const clearFork = useCallback(() => setForkSeed(null), [setForkSeed]);

  const startCodingTeam = useCallback(async (
    objective: string,
    workspace: string,
    attachmentIds: string[] = [],
    choice: AgentModelChoice = teamChoiceFor(),
    runMode?: SentRunMode,
    options: { side?: "left" | "right"; column?: string; sessionId?: string | null; accepts?: boolean } = {},
  ) => {
    if (workspace.startsWith("local:")) {
      throw new Error(
        "Los agentes necesitan un repo Git visible por el host; clonalo en repos/ para usar Equipo.",
      );
    }
    // Escritor y revisor del Equipo (pestaña Modelos), más los límites guardados:
    // se leen en cada corrida. Los límites se ven y se cambian en Cerebro → Modelos
    // (`TeamLimitsSection`).
    const prefs = loadAgentTeamPrefs();
    const response = await fetchJson<CodingWorkflowWire>(`${BASE}/coding-runs`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        objective,
        workspace,
        writer_agent: choice.writerAgent,
        // El modelo del programa que escribe, si se eligió uno en el desplegable (`programChoice.ts`).
        writer_model: choice.writerModel,
        writer_effort: choice.writerEffort,
        reasoning_variant: choice.reasoningVariant,
        // Referencia o etiqueta, nunca las dos: modelChoiceWireFields es el
        // único traductor de la FUENTE de modelo al body (agentModels.ts).
        ...modelChoiceWireFields(choice),
        // Pref independiente (default nativo): una elección explícita de
        // `opencode-qwen` como escritor también pide revisión Qwen, porque esa
        // corrida ya exige `opencode` instalado — el OR conserva lo que el
        // shell mandaba antes sin pisar la pref cuando el escritor es otro.
        qwen_review: prefs.qwenReview || choice.writerAgent === "opencode-qwen",
        max_steps: prefs.maxSteps,
        max_tokens: prefs.maxTokens,
        timeout_seconds: prefs.timeoutSeconds,
        attachment_ids: attachmentIds,
        // Sin modo (el chat en Work), el host pide el permiso de siempre.
        ...(runMode ? { run_mode: runMode } : {}),
        // Seguir la sesión: el pedido nuevo va en la misma copia y sabe lo de antes. El host
        // arranca una nueva si esa copia ya no está o la carpeta es otra.
        ...(options.sessionId ? { session_id: options.sessionId } : {}),
        // Bifurcada: el primer pedido de la sesión nueva lleva la respuesta de la que salió.
        // «dale»: acepta lo que el agente propuso en su respuesta anterior de esta sesión.
        ...(options.sessionId && options.accepts ? { accepts_previous: true } : {}),
        ...(!options.sessionId && forkRef.current ? { fork_from: forkRef.current } : {}),
        idempotency_key: crypto.randomUUID(),
      }),
    });
    const session = fromWire(response.session);
    const run = runFromWire(response.run);
    setSessions((current) => [session, ...current.filter((item) => item.id !== session.id)]);
    setRuns((current) => [run, ...current.filter((item) => item.id !== run.id)]);
    // Cada pedido crea su sesión: queda en el chat desde donde se escribió.
    if (options.column) openSplit(session.id, { replace: options.column });
    else if (options.side === "right") openSplit(session.id, { replace: sideRef.current[0] });
    else selectSession(session.id);
    await refresh();
    return run;
  }, [openSplit, refresh, selectSession]);

  const patchSession = useCallback(async (id: string, body: { title?: string } & SessionFlags) => {
    const wire = await fetchJson<SessionWire>(`${BASE}/sessions/${id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    const session = fromWire(wire);
    setSessions((current) => current.map((item) => (item.id === id ? session : item)));
    return session;
  }, []);

  const renameSession = useCallback(
    (id: string, title: string) => patchSession(id, { title: title.trim() }),
    [patchSession],
  );

  const setSessionFlags = useCallback(
    (id: string, flags: SessionFlags) => patchSession(id, flags),
    [patchSession],
  );
  markReadRef.current = (id: string) => {
    patchSession(id, { unread: false }).catch((cause: unknown) => {
      // Sin red el puntito queda; se vuelve a intentar la próxima vez que se abra.
      console.warn("No se pudo marcar la sesión como leída:", cause);
    });
  };

  // Las sesiones que el host ya avisó que tienen cambios sin integrar: eliminar otra vez los descarta.
  const warnedUnintegrated = useRef(new Set<string>());
  const deleteSession = useCallback(async (id: string) => {
    const discard = warnedUnintegrated.current.has(id);
    // Raw fetch: the host answers 204 with no body, which `fetchJson` can't parse.
    const response = await fetch(`${BASE}/sessions/${id}${discard ? "?discard_changes=true" : ""}`, {
      method: "DELETE",
      headers: hostHeaders(),
    });
    if (!response.ok) {
      let detail = `No se pudo eliminar la sesión (HTTP ${response.status})`;
      try {
        const body = (await response.json()) as { detail?: unknown };
        if (typeof body.detail === "string" && body.detail) detail = body.detail;
      } catch {
        // Non-JSON error body — keep the generic message.
      }
      // Borrar se lleva la copia de trabajo: con cambios sin integrar, la primera vez sólo avisa.
      if (response.status === 409 && detail.includes("cambios sin integrar")) warnedUnintegrated.current.add(id);
      throw new Error(detail);
    }
    warnedUnintegrated.current.delete(id);
    setRuns((current) => current.filter((run) => run.sessionId !== id));
    setSessions((current) => {
      const remaining = current.filter((item) => item.id !== id);
      if (activeRef.current === id) {
        const fallback = successorOf(remaining);
        activeRef.current = fallback;
        setActiveSessionId(fallback);
        remember(ACTIVE_SESSION_KEY, fallback);
      }
      return remaining;
    });
  }, [remember, successorOf]);

  const activeRun =
    runs.find((run) => run.sessionId === activeSessionId) ?? null;
  activeRunRef.current = activeRun;
  snapshotRef.current = { runId: snapshot.runId, finished: snapshot.finished };
  // La foto de otra corrida no es de esta sesión: hasta que llegue la suya, no se muestra nada.
  const shown = snapshot.runId !== null && snapshot.runId !== activeRun?.id ? EMPTY_SNAPSHOT : snapshot;
  const busy = Boolean(
    activeRun && !isFinished(activeRun.status),
  );

  const markDiffReviewedFor = useCallback((runId: string, checksum: string) => {
    if (!runId || !checksum) return;
    reviewedDiffs.current.set(runId, checksum);
    setReviewedChecksums((current) => (current[runId] === checksum ? current : { ...current, [runId]: checksum }));
  }, []);

  const reviewedChecksumFor = useCallback(
    (runId: string | null) => (runId ? reviewedChecksums[runId] ?? null : null),
    [reviewedChecksums],
  );

  const markDiffReviewed = useCallback((checksum: string) => {
    const run = activeRunRef.current;
    if (run) markDiffReviewedFor(run.id, checksum);
  }, [markDiffReviewedFor]);

  const runCommandFor = useCallback(async (activeRun: AgentRunSummary | null, command: AgentInputCommand) => {
    if (!activeRun) throw new Error("No hay una ejecución activa en esta sesión.");
    const { name, argument } = command;
    if (name === "status") {
      const snapshot = await fetchJson<RunSnapshotWire>(`${BASE}/runs/${activeRun.id}`);
      const tasks = snapshot.tasks
        .map((task) => `- ${task.title}: ${task.status}`)
        .join("\n");
      const pending = snapshot.approvals.filter((item) => item.status === "pending");
      const approvalText = pending.length
        ? `\nPendientes:\n${pending.map((item) => `- ${item.id}: ${item.action_type} — ${item.rationale || "sin detalle"}`).join("\n")}`
        : "";
      return `${snapshot.objective}\nEstado: ${snapshot.status}\n${tasks}${approvalText}`;
    }
    if (name === "diff") {
      const payload = await fetchJson<{ status: string; diff: string; checksum: string }>(
        `${BASE}/coding-runs/${activeRun.id}/diff`,
      );
      markDiffReviewedFor(activeRun.id, payload.checksum);
      // El checksum queda guardado para integrar exactamente esto; a la persona no le dice nada.
      return `${payload.status}\n${payload.diff}`;
    }
    if (name === "finish") {
      const checksum = reviewedDiffs.current.get(activeRun.id);
      if (!checksum) {
        throw new Error("Revisá los cambios antes de integrar: «Marcar como revisado» en Cambios (o /diff).");
      }
      const result = await fetchJson<FinishResult>(
        `${BASE}/coding-runs/${activeRun.id}/finish`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            expected_diff_checksum: checksum,
            message: argument ? argument.slice(0, COMMIT_MESSAGE_MAX) : commitMessageFor(activeRun.objective),
            cleanup: true,
            idempotency_key: `finish:${activeRun.id}:${checksum}`,
          }),
        },
      );
      await refresh();
      return finishMessage(result);
    }
    if (name === "cleanup") {
      const result = await fetchJson<{ cleaned: boolean }>(
        `${BASE}/coding-runs/${activeRun.id}/cleanup`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ idempotency_key: `cleanup:${activeRun.id}` }),
        },
      );
      return result.cleaned ? "Worktree limpiado." : "No se pudo limpiar el worktree.";
    }
    if (name === "cancel") {
      await fetchJson(`${BASE}/runs/${activeRun.id}/cancel`, { method: "POST" });
      await refresh();
      return "Cancelada.";
    }
    const snapshot = await fetchJson<RunSnapshotWire>(`${BASE}/runs/${activeRun.id}`);
    if (name === "artifacts") {
      if (snapshot.artifacts.length === 0) return "No hay artefactos todavía.";
      return snapshot.artifacts
        .map((item) => `- ${item.id}: ${item.kind} — ${item.name || "sin nombre"}`)
        .join("\n");
    }
    if (name === "artifact") {
      const artifact = snapshot.artifacts.find((item) => item.id === argument);
      if (!artifact) throw new Error(`El artefacto ${argument} no pertenece a este run.`);
      const payload = await fetchJson<{ content: string | null; artifact: ArtifactWire }>(
        `${BASE}/artifacts/${artifact.id}/content`,
      );
      return payload.content ?? JSON.stringify(payload.artifact.metadata, null, 2);
    }
    const pending = snapshot.approvals.filter((approval) => approval.status === "pending");
    if (pending.length === 0) throw new Error("No hay approvals pendientes.");
    const target = argument
      ? pending.find((approval) => approval.id === argument)
      : pending.length === 1
        ? pending[0]
        : null;
    if (!target) {
      throw new Error(
        `Indicá el ID: ${pending.map((approval) => approval.id).join(", ")}`,
      );
    }
    const decision = name === "reject" ? "rejected" : "approved";
    const headers: Record<string, string> = { "Content-Type": "application/json" };
    if (decision === "approved") {
      // Aprobar pide la clave de esta máquina (ver `approvalSecret`): rechazar no autoriza nada.
      if (getBackendHost() !== "") throw new Error(APROBACION_EN_LA_MAQUINA);
      const secret = await approvalSecret();
      if (secret === null) throw new Error(APROBACION_DE_ESCRITORIO);
      headers["x-daimon-approval"] = secret;
    }
    await fetchJson(`${BASE}/approvals/${target.id}`, {
      method: "PATCH",
      headers,
      body: JSON.stringify({ decision, resolved_by: "editor-user", payload_hash: target.payload_hash ?? null }),
    });
    await refresh();
    return decision === "approved" ? "Aprobado." : "Rechazado.";
  }, [markDiffReviewedFor, refresh]);

  const runCommand = useCallback(
    (command: AgentInputCommand) => runCommandFor(activeRun, command),
    [activeRun, runCommandFor],
  );

  return {
    sessions,
    runs,
    activeSessionId,
    activeRun,
    pendingApprovals: shown.approvals,
    runNotice: shown.notice,
    artifacts: shown.artifacts,
    runTasks: shown.tasks,
    busy,
    phaseLabel: phaseForRun(activeRun),
    selectSession,
    newSession,
    draftWorkspace,
    forkSeed,
    activeForkOrigin: (activeSessionId && forkOrigins[activeSessionId]) || null,
    forkFrom,
    clearFork,
    startCodingTeam,
    runCommand,
    runCommandFor,
    sideSessionIds,
    splitSessionId: sideSessionIds[0] ?? null,
    openSplit,
    closeSplit,
    refresh,
    markDiffReviewed,
    markDiffReviewedFor,
    reviewedChecksumFor,
    renameSession,
    setSessionFlags,
    deleteSession,
  };
}
