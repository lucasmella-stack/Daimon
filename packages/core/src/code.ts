/**
 * Las sesiones de Código del host, vistas desde el teléfono: se
 * miran y se siguen con un pedido nuevo. Aprobar no está acá: sigue siendo de la ventana de la PC.
 */

import { failure, readEventStream, type BotModelCatalog, type BotsClientOptions } from "./bots";
import { folderName } from "./labels";

export interface CodeSession {
  id: string;
  title: string;
  created_at: string;
  updated_at: string;
  metadata?: { workflow?: string; archived?: boolean } & Record<string, unknown>;
  archived?: boolean;
}

export interface CodeTask {
  id: string;
  title?: string;
  agent_id: string;
  status: string;
  result: unknown;
  /** Por qué no salió, si falló. */
  error?: string | null;
  /** Lo que hace ahora y los renglones de lo que ya hizo, mientras corre. */
  progress?: { text?: string } | null;
  steps?: unknown;
  /** Las tareas que van antes que ésta. */
  depends?: string[];
}

/** Cómo trabajó una corrida: lo que el teléfono muestra elegido en la caja al seguirla. */
export interface CodeRunPolicy {
  run_mode?: string | null;
  model_ref?: string | null;
  model_tag?: string | null;
  team?: unknown;
}

export interface CodeRun {
  id: string;
  objective: string;
  status: string;
  created_at: string;
  tasks: CodeTask[];
  policy?: CodeRunPolicy;
}

/**
 * Cómo ejecuta el equipo de código, como los modos de Claude Code. Una sola lista para el escritorio
 * (`apps/shell/src/app/runMode.ts`) y el teléfono. El host lo recibe como `run_mode`.
 */
export type CodeRunMode = "auto" | "manual" | "plan" | "ask";

export const CODE_RUN_MODES: readonly { value: CodeRunMode; label: string; hint: string }[] = [
  { value: "auto", label: "Auto", hint: "Daimon gestiona los permisos" },
  { value: "manual", label: "Manual", hint: "Preguntar antes de cada cambio" },
  { value: "plan", label: "Plan", hint: "Armar un plan antes de tocar nada" },
  { value: "ask", label: "Consulta", hint: "Leer el repo y responder, sin tocar nada" },
];

/** Con qué modelo sigue: una referencia (`local`, `connection:<id>/<modelo>`) o el Equipo. */
export type CodeModelChoice = { modelRef: string } | { team: true };

/** Lo que se elige en la caja de Código al seguir una sesión. */
export interface CodeChoice {
  mode: CodeRunMode;
  model: CodeModelChoice;
  attachmentIds?: string[];
}

/** El selector de la caja de Código: el catálogo del chat más el Equipo. */
export interface CodeModelCatalog extends BotModelCatalog {
  team: string;
}

/** Un adjunto subido para el pedido (una foto, un texto). */
export interface CodeAttachment {
  id: string;
  name: string;
  content_type: string;
  kind: "image" | "text";
  size: number;
}

/**
 * Lo que la caja muestra elegido al abrir una sesión: lo de su última corrida. Sin modo (el que pide
 * permiso para escribir), Manual, que es lo que se ve: pregunta antes de cambiar. Sin modelo, local.
 */
export function lastCodeChoice(session: Pick<CodeSessionDetail, "runs"> | null): CodeChoice {
  const runs = [...(session?.runs ?? [])].sort((a, b) => a.created_at.localeCompare(b.created_at));
  const policy = runs.at(-1)?.policy ?? {};
  const mode = CODE_RUN_MODES.some((m) => m.value === policy.run_mode) ? (policy.run_mode as CodeRunMode) : "manual";
  const model: CodeModelChoice = policy.team ? { team: true } : { modelRef: policy.model_ref || "local" };
  return { mode, model };
}

export interface CodeSessionDetail extends CodeSession {
  runs: CodeRun[];
}

/** En qué está una corrida, en palabras de persona. */
export type CodeRunState = "working" | "waiting" | "paused" | "done" | "failed" | "cancelled";

/** Las sesiones que son de Código (las del Editor), sin las archivadas, la que se movió último primero. */
export function codeSessions(sessions: CodeSession[]): CodeSession[] {
  return sessions
    .filter((session) => session.metadata?.workflow === "coding-team-v1" && !session.archived && !session.metadata?.archived)
    .sort((a, b) => b.updated_at.localeCompare(a.updated_at));
}

/** Un repo con sus sesiones de Código, como los agrupa la barra del Editor en la PC. */
export interface CodeRepo {
  /** El nombre de la carpeta (`daimon-main`). */
  name: string;
  /** La ruta en la PC, tal como la guardó la sesión. */
  workspace: string;
  sessions: CodeSession[];
}

/**
 * Las sesiones de Código agrupadas por repo (`metadata.source_workspace`): primero el repo que se
 * movió último, y adentro la sesión más nueva primero. Una sesión sin repo va en «Otras».
 */
export function sessionsByRepo(sessions: CodeSession[]): CodeRepo[] {
  const repos = new Map<string, CodeRepo>();
  for (const session of codeSessions(sessions)) {
    const raw = session.metadata?.source_workspace;
    const workspace = typeof raw === "string" && raw.trim() ? raw.replace(/[\\/]+$/, "") : "";
    let repo = repos.get(workspace);
    if (!repo) {
      repo = { name: workspace ? folderName(workspace) : "Otras", workspace, sessions: [] };
      repos.set(workspace, repo);
    }
    repo.sessions.push(session);
  }
  return [...repos.values()];
}

export function codeRunState(run: Pick<CodeRun, "status">): CodeRunState {
  switch (run.status) {
    case "waiting_approval":
      return "waiting";
    case "paused":
      return "paused";
    case "completed":
      return "done";
    case "failed":
      return "failed";
    case "cancelled":
      return "cancelled";
    default:
      return "working";
  }
}

/**
 * Las tareas en el orden en que corren: cada una después de las que espera. El host las devuelve
 * por fecha de creación y se crean juntas, así que «Revisar» o «Cerrar» salían arriba de
 * «Implementar». Ante un ciclo o una dependencia desconocida, queda el orden dado.
 */
export function inExecutionOrder<T extends { id: string; depends?: string[] }>(tasks: T[]): T[] {
  const ids = new Set(tasks.map((task) => task.id));
  const placed = new Set<string>();
  const ordered: T[] = [];
  let pending = [...tasks];
  while (pending.length) {
    const ready = pending.filter((task) => (task.depends ?? []).every((dep) => placed.has(dep) || !ids.has(dep)));
    if (!ready.length) return [...ordered, ...pending];
    for (const task of ready) {
      ordered.push(task);
      placed.add(task.id);
    }
    pending = pending.filter((task) => !placed.has(task.id));
  }
  return ordered;
}

/** Lo último que contestó la corrida: la salida de su última tarea que dijo algo. */
export function codeRunAnswer(run: Pick<CodeRun, "tasks">): string {
  let answer = "";
  for (const task of inExecutionOrder(run.tasks)) {
    const output = (task.result as { output?: unknown } | null)?.output;
    if (typeof output === "string" && output.trim()) answer = output.trim();
  }
  return answer;
}

/** Un paso que el agente terminó: qué hizo, sobre qué y qué salió. */
export interface RunStep {
  tool: string;
  /** En castellano y en pasado: «Leí precios.py». */
  text: string;
  ok: boolean;
  /** El comando, la ruta o lo buscado. */
  detail?: string;
  /** La salida de un comando, o el motivo de un paso que no salió. */
  output?: string;
  /** Lo que sacó y lo que puso una edición; `new` solo, lo que escribió. */
  old?: string;
  new?: string;
  /** Hay más para ver (la salida, el cambio, el comando entero): se pide con `loadTaskSteps`. */
  more?: boolean;
}

const optionalText = (value: unknown): string | undefined => (typeof value === "string" && value ? value : undefined);

/** Los pasos como los manda el host, sin fiarse de la forma: lo que no es un paso se descarta. */
export function stepsFromWire(value: unknown): RunStep[] {
  if (!Array.isArray(value)) return [];
  const steps: RunStep[] = [];
  for (const item of value) {
    if (!item || typeof item !== "object") continue;
    const raw = item as Record<string, unknown>;
    if (typeof raw.text !== "string" || !raw.text) continue;
    steps.push({
      tool: typeof raw.tool === "string" ? raw.tool : "",
      text: raw.text,
      ok: raw.ok !== false,
      detail: optionalText(raw.detail),
      output: optionalText(raw.output),
      old: optionalText(raw.old),
      new: optionalText(raw.new),
      ...(raw.more === true ? { more: true } : {}),
    });
  }
  return steps;
}

/** Cuántos pasos dio, en una línea; si fueron todos comandos, como lo dice Claude. */
export function runStepsSummary(steps: RunStep[]): string {
  const commands = steps.filter((step) => step.tool === "run_command").length;
  const count = `${steps.length} ${steps.length === 1 ? "paso" : "pasos"}`;
  if (commands === 0) return count;
  // Sólo comandos: como lo dice Claude («Ejecutó 2 comandos»).
  if (commands === steps.length) return `Ejecutó ${commands} ${commands === 1 ? "comando" : "comandos"}`;
  return `${count} · ${commands} ${commands === 1 ? "comando" : "comandos"}`;
}

/**
 * Lo que la tarea hace ahora. El host arma «Leí precios.py · pensando el siguiente paso…» para que
 * se sepa qué acaba de hacer; con ese paso ya listado justo abajo, se dice una sola vez.
 */
export function liveStepText(task: { progress?: { text?: string } | null; steps?: RunStep[] }): string {
  const text = task.progress?.text ?? "";
  const last = task.steps?.[task.steps.length - 1]?.text;
  if (!last || !text.startsWith(`${last} · `)) return text;
  const rest = text.slice(last.length + 3);
  return rest.charAt(0).toUpperCase() + rest.slice(1);
}

/** Lo que muestra una corrida además de su respuesta: qué hace ahora, sus pasos y por qué falló. */
export interface CodeRunWork {
  /** Lo que hace la tarea en marcha; vacío si no se sabe. */
  now: string;
  /** `title`, sólo si hizo más de una tarea: con una sola, el nombre no dice nada. */
  tasks: { id: string; title: string; running: boolean; steps: RunStep[] }[];
  error: string;
}

export function codeRunWork(run: Pick<CodeRun, "tasks">): CodeRunWork {
  const work: CodeRunWork = { now: "", tasks: [], error: "" };
  for (const task of inExecutionOrder(run.tasks)) {
    const steps = stepsFromWire(task.steps ?? (task.result as { steps?: unknown } | null)?.steps);
    const running = task.status === "running";
    if (running && !work.now) work.now = liveStepText({ progress: task.progress, steps });
    if (task.error && !work.error) work.error = task.error.trim();
    if (steps.length > 0) work.tasks.push({ id: task.id, title: task.title ?? "", running, steps });
  }
  if (work.tasks.length < 2) for (const task of work.tasks) task.title = "";
  return work;
}

/** En qué está la última corrida de una sesión de Código (`GET /v1/agent-kernel/coding-activity`). */
export interface CodeActivity {
  session_id: string;
  title: string;
  run_id: string;
  status: string;
  updated_at: string;
}

/** Un aviso para la persona: una sesión terminó, falló o pide aprobar. */
export interface CodeNotice {
  sessionId: string;
  kind: "done" | "failed" | "waiting";
  title: string;
  body: string;
}

const NOTICE_TEXT: Record<CodeNotice["kind"], string> = {
  done: "Terminó",
  failed: "No pudo terminar",
  waiting: "Pide aprobar algo en la PC",
};

/**
 * Qué avisar entre dos lecturas de la actividad: lo que estaba trabajando y ya terminó, falló o pide
 * aprobar, y una corrida entera que empezó y terminó entre las dos. Detener no se avisa (lo hizo la
 * persona). La primera lectura (`previous` en `null`) no avisa nada: es el punto de partida.
 */
export function codeActivityNotices(previous: CodeActivity[] | null, next: CodeActivity[]): CodeNotice[] {
  if (previous === null) return [];
  const before = new Map(previous.map((item) => [item.session_id, item]));
  const notices: CodeNotice[] = [];
  for (const item of next) {
    const state = codeRunState(item);
    if (state !== "done" && state !== "failed" && state !== "waiting") continue;
    const old = before.get(item.session_id);
    const sameRun = old?.run_id === item.run_id;
    const wasWorking = old ? codeRunState(old) === "working" : false;
    // La misma corrida que trabajaba cambió; o es otra corrida (que no se vio trabajar) y ya terminó.
    const changed = sameRun ? wasWorking : Boolean(old) && state !== "waiting";
    if (!changed) continue;
    notices.push({
      sessionId: item.session_id,
      kind: state,
      title: NOTICE_TEXT[state],
      body: item.title || "Una sesión de Código",
    });
  }
  return notices;
}

/** Una entrada de la Carpeta de la sesión: un enlace se muestra pero no se abre. */
export interface SessionFileEntry {
  name: string;
  /** Relativa a la copia de la sesión, con `/`. */
  path: string;
  type: "dir" | "file" | "link";
  size: number;
}

/** Un archivo leído, con el hash con el que se guarda sin pisar cambios ajenos. */
export interface SessionFile {
  path: string;
  content: string;
  sha256: string;
  size: number;
}

/** El estado de git de la copia de una sesión, como el panel Git del escritorio. */
export interface SessionGit {
  branch: string;
  /** La rama del remoto que sigue y cuánto le falta subir (`ahead`) o traer (`behind`); `null` sin publicar. */
  upstream: { name: string; ahead: number; behind: number } | null;
  /** Una letra por archivo, como la lista del escritorio: M, A, D, R o ? (nuevo). */
  changes: { path: string; status: string }[];
  log: { hash: string; short: string; subject: string; author: string; date: string }[];
}

/** Un evento de la salida en vivo de la consola: un trozo (base64, con sus posiciones) o el final. */
export type PtyEvent = { type: "data"; start: number; end: number; b64: string } | { type: "exit"; code: number | null };

export interface CodeClient {
  fetchSessions(): Promise<CodeSession[]>;
  fetchSession(sessionId: string): Promise<CodeSessionDetail>;
  /**
   * Sigue la sesión con un pedido nuevo. Con `choice`, con ese modo, modelo y adjuntos (la caja de
   * Código); sin él, como su última corrida. Si todavía trabaja, el 409 se lanza.
   * `idempotencyKey`, la misma en cada reintento del mismo pedido: el host no arma otra corrida.
   */
  continueSession(sessionId: string, objective: string, idempotencyKey?: string, choice?: CodeChoice): Promise<void>;
  /**
   * Una sesión nueva en un repo que ya se usó desde la PC (el host lo controla). Devuelve la sesión
   * para abrirla. `idempotencyKey`, la misma en cada reintento del mismo pedido.
   */
  startSession(workspace: string, objective: string, idempotencyKey: string, choice: CodeChoice): Promise<{ id: string }>;
  /** Detiene una corrida que trabaja. No escribe nada en el repo. */
  cancelRun(runId: string): Promise<void>;
  /** Un nivel de la Carpeta de la sesión (`dir` relativo a su copia; vacío, la raíz). */
  listFiles(sessionId: string, dir: string): Promise<SessionFileEntry[]>;
  readFile(sessionId: string, path: string): Promise<SessionFile>;
  /** Abre una consola real en la copia de la sesión (hasta 3 por sesión) y devuelve su id. */
  openPty(sessionId: string, cols: number, rows: number): Promise<string>;
  /** Las consolas abiertas de la sesión (para volver a una al reabrir el panel). */
  listPty(sessionId: string): Promise<string[]>;
  /**
   * La salida en vivo desde `since` (los bytes que ya se tienen): termina cuando la consola se cierra
   * o se corta la conexión; para retomar, se vuelve a pedir desde el último `end`.
   */
  streamPty(sessionId: string, ptyId: string, since: number, onEvent: (event: PtyEvent) => void, signal?: AbortSignal): Promise<void>;
  sendPty(sessionId: string, ptyId: string, data: string): Promise<void>;
  resizePty(sessionId: string, ptyId: string, cols: number, rows: number): Promise<void>;
  closePty(sessionId: string, ptyId: string): Promise<void>;
  /** El estado de git de la copia de la sesión. */
  fetchGit(sessionId: string): Promise<SessionGit>;
  /** Confirma todo lo de la copia con ese mensaje; devuelve el estado después. */
  commitGit(sessionId: string, message: string): Promise<SessionGit>;
  /** Trae lo nuevo sin merge y sube la rama (la publica si todavía no está en el remoto). */
  syncGit(sessionId: string): Promise<SessionGit>;
  /** Guarda con el hash de lo leído: si el archivo cambió mientras tanto, el 409 se lanza y no pisa. */
  writeFile(sessionId: string, path: string, content: string, expectedSha256: string | null): Promise<{ sha256: string }>;
  /** En qué está cada sesión de Código: para avisar cuando termina y mostrar que trabaja. */
  fetchActivity(): Promise<CodeActivity[]>;
  /** Le cambia el nombre a una sesión (el título de la pantalla, manteniéndolo apretado). */
  renameSession(sessionId: string, title: string): Promise<void>;
  /** Fija o archiva una sesión desde la lista (las mismas acciones de la barra del Editor en la PC). */
  updateSession(sessionId: string, changes: { pinned?: boolean; archived?: boolean }): Promise<void>;
  /** Los cambios de una corrida contra su base: el diff unificado y el `git status` de su copia. */
  fetchRunDiff(runId: string): Promise<{ diff: string; status: string }>;
  /** Los pasos de una tarea con todo lo que salió: se piden al abrir uno. */
  fetchTaskSteps(taskId: string): Promise<RunStep[]>;
  /** Sube un archivo o una foto para el pedido; su `id` viaja en `choice.attachmentIds`. */
  uploadAttachment(file: Blob, name: string): Promise<CodeAttachment>;
  /** El Equipo, el local y los modelos de las conexiones con clave. */
  fetchModels(): Promise<CodeModelCatalog>;
}

/** El cuerpo de `/continue` para una elección: un modo y una sola fuente de modelo. */
export function continueBody(objective: string, idempotencyKey?: string, choice?: CodeChoice): Record<string, unknown> {
  return {
    objective,
    ...(idempotencyKey ? { idempotency_key: idempotencyKey } : {}),
    ...(choice
      ? {
          run_mode: choice.mode,
          ...("team" in choice.model ? { team: true } : { model_ref: choice.model.modelRef }),
          ...(choice.attachmentIds?.length ? { attachment_ids: choice.attachmentIds } : {}),
        }
      : {}),
  };
}

export function createCodeClient(options: BotsClientOptions): CodeClient {
  const root = () => (typeof options.baseUrl === "function" ? options.baseUrl() : options.baseUrl);
  const base = () => `${root()}/v1/agent-kernel/sessions`;
  const headers = (json: boolean): Record<string, string> => ({
    ...(json ? { "Content-Type": "application/json" } : {}),
    ...(options.headers?.() ?? {}),
  });
  const id = encodeURIComponent;

  return {
    async fetchSessions() {
      const res = await options.fetch(base(), { headers: headers(false) });
      if (!res.ok) throw await failure(res, "No se pudieron cargar las sesiones de Código");
      return codeSessions(((await res.json()) as { sessions: CodeSession[] }).sessions);
    },

    async fetchSession(sessionId) {
      const res = await options.fetch(`${base()}/${id(sessionId)}`, { headers: headers(false) });
      if (!res.ok) throw await failure(res, `No se pudo cargar la sesión (HTTP ${res.status})`);
      return (await res.json()) as CodeSessionDetail;
    },

    async continueSession(sessionId, objective, idempotencyKey, choice) {
      const res = await options.fetch(`${base()}/${id(sessionId)}/continue`, {
        method: "POST",
        headers: headers(true),
        body: JSON.stringify(continueBody(objective, idempotencyKey, choice)),
      });
      if (!res.ok) throw await failure(res, "No se pudo seguir la sesión");
    },

    async startSession(workspace, objective, idempotencyKey, choice) {
      const res = await options.fetch(`${root()}/v1/agent-kernel/coding-sessions`, {
        method: "POST",
        headers: headers(true),
        body: JSON.stringify({ ...continueBody(objective, idempotencyKey, choice), workspace }),
      });
      if (!res.ok) throw await failure(res, "No se pudo crear la sesión");
      return ((await res.json()) as { session: { id: string } }).session;
    },

    async fetchActivity() {
      const res = await options.fetch(`${root()}/v1/agent-kernel/coding-activity`, { headers: headers(false) });
      if (!res.ok) throw await failure(res, "No se pudo leer en qué está Código");
      return ((await res.json()) as { sessions: CodeActivity[] }).sessions;
    },

    async renameSession(sessionId, title) {
      const res = await options.fetch(`${base()}/${id(sessionId)}`, {
        method: "PATCH",
        headers: headers(true),
        body: JSON.stringify({ title }),
      });
      if (!res.ok) throw await failure(res, "No se pudo cambiar el nombre");
    },

    async updateSession(sessionId, changes) {
      const res = await options.fetch(`${base()}/${id(sessionId)}`, {
        method: "PATCH",
        headers: headers(true),
        body: JSON.stringify(changes),
      });
      if (!res.ok) throw await failure(res, "No se pudo guardar el cambio en la sesión");
    },

    async fetchRunDiff(runId) {
      const res = await options.fetch(`${root()}/v1/agent-kernel/coding-runs/${id(runId)}/diff`, { headers: headers(false) });
      if (!res.ok) throw await failure(res, "No se pudieron leer los cambios");
      const body = (await res.json()) as { diff?: string; status?: string };
      return { diff: body.diff ?? "", status: body.status ?? "" };
    },

    async listFiles(sessionId, dir) {
      const res = await options.fetch(`${base()}/${id(sessionId)}/files?dir=${encodeURIComponent(dir)}`, { headers: headers(false) });
      if (!res.ok) throw await failure(res, "No se pudo leer la carpeta");
      return ((await res.json()) as { entries: SessionFileEntry[] }).entries;
    },

    async readFile(sessionId, path) {
      const res = await options.fetch(`${base()}/${id(sessionId)}/file?path=${encodeURIComponent(path)}`, { headers: headers(false) });
      if (!res.ok) throw await failure(res, "No se pudo abrir el archivo");
      return (await res.json()) as SessionFile;
    },

    async writeFile(sessionId, path, content, expectedSha256) {
      const res = await options.fetch(`${base()}/${id(sessionId)}/file`, {
        method: "PUT",
        headers: headers(true),
        body: JSON.stringify({ path, content, expected_sha256: expectedSha256 }),
      });
      if (!res.ok) throw await failure(res, "No se pudo guardar");
      return (await res.json()) as { sha256: string };
    },

    async openPty(sessionId, cols, rows) {
      const res = await options.fetch(`${base()}/${id(sessionId)}/pty`, {
        method: "POST",
        headers: headers(true),
        body: JSON.stringify({ cols, rows }),
      });
      if (!res.ok) throw await failure(res, "No se pudo abrir la consola");
      return ((await res.json()) as { id: string }).id;
    },

    async listPty(sessionId) {
      const res = await options.fetch(`${base()}/${id(sessionId)}/pty`, { headers: headers(false) });
      if (!res.ok) throw await failure(res, "No se pudieron leer las consolas");
      return ((await res.json()) as { consoles: { id: string }[] }).consoles.map((console) => console.id);
    },

    async streamPty(sessionId, ptyId, since, onEvent, signal) {
      const res = await options.fetch(`${base()}/${id(sessionId)}/pty/${id(ptyId)}/stream?since=${since}`, {
        headers: { ...headers(false), Accept: "text/event-stream" },
        signal,
      });
      if (!res.ok) throw await failure(res, "Se cortó la consola");
      await readEventStream<PtyEvent>(res, onEvent);
    },

    async sendPty(sessionId, ptyId, data) {
      const res = await options.fetch(`${base()}/${id(sessionId)}/pty/${id(ptyId)}/input`, {
        method: "POST",
        headers: headers(true),
        body: JSON.stringify({ data }),
      });
      if (!res.ok) throw await failure(res, "No llegó a la consola");
    },

    async resizePty(sessionId, ptyId, cols, rows) {
      const res = await options.fetch(`${base()}/${id(sessionId)}/pty/${id(ptyId)}/resize`, {
        method: "POST",
        headers: headers(true),
        body: JSON.stringify({ cols, rows }),
      });
      if (!res.ok) throw await failure(res, "No se pudo cambiar el tamaño");
    },

    async closePty(sessionId, ptyId) {
      const res = await options.fetch(`${base()}/${id(sessionId)}/pty/${id(ptyId)}`, { method: "DELETE", headers: headers(false) });
      if (!res.ok && res.status !== 404) throw await failure(res, "No se pudo cerrar la consola");
    },

    async fetchGit(sessionId) {
      const res = await options.fetch(`${base()}/${id(sessionId)}/git`, { headers: headers(false) });
      if (!res.ok) throw await failure(res, "No se pudo leer git");
      return (await res.json()) as SessionGit;
    },

    async commitGit(sessionId, message) {
      const res = await options.fetch(`${base()}/${id(sessionId)}/git/commit`, {
        method: "POST",
        headers: headers(true),
        body: JSON.stringify({ message }),
      });
      if (!res.ok) throw await failure(res, "No se pudo confirmar");
      return ((await res.json()) as { status: SessionGit }).status;
    },

    async syncGit(sessionId) {
      const res = await options.fetch(`${base()}/${id(sessionId)}/git/sync`, { method: "POST", headers: headers(false) });
      if (!res.ok) throw await failure(res, "No se pudo sincronizar");
      return (await res.json()) as SessionGit;
    },

    async cancelRun(runId) {
      const res = await options.fetch(`${root()}/v1/agent-kernel/runs/${id(runId)}/cancel`, {
        method: "POST",
        headers: headers(false),
      });
      if (!res.ok) throw await failure(res, "No se pudo detener");
    },

    async fetchTaskSteps(taskId) {
      const res = await options.fetch(`${root()}/v1/agent-kernel/tasks/${id(taskId)}/steps`, { headers: headers(false) });
      if (!res.ok) throw await failure(res, "No se pudo traer lo que salió");
      return stepsFromWire(((await res.json()) as { steps?: unknown }).steps);
    },

    async uploadAttachment(file, name) {
      const body = new FormData();
      body.append("file", file, name);
      body.append("tenant_id", "personal");
      const res = await options.fetch(`${root()}/v1/agent-context/attachments`, {
        method: "POST",
        headers: headers(false),
        body,
      });
      if (!res.ok) throw await failure(res, "No se pudo adjuntar");
      return (await res.json()) as CodeAttachment;
    },

    async fetchModels() {
      const res = await options.fetch(`${root()}/v1/phone/code-models`, { headers: headers(false) });
      if (!res.ok) throw await failure(res, "No se pudieron leer los modelos de Código");
      return (await res.json()) as CodeModelCatalog;
    },
  };
}
