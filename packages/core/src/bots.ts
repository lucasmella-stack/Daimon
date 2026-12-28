/**
 * El contrato de los bots con el host (`services/host/daimon_host/bots/routes.py`)
 * y el cliente que lo habla. Lo comparten el escritorio y el teléfono: el bot, su
 * charla y sus fichas viven en el host, y las dos pantallas tienen que entender
 * lo mismo.
 *
 * Sin React ni nada del navegador: quien lo usa le pasa la dirección del host,
 * las cabeceras y su `fetch` (el del navegador, o el de Expo, que sabe transmitir).
 */

/** El hilo fijo del creador de bots. No es un bot. (El id es interno; no se muestra.) */
export const CREATOR_THREAD = "daimon";
/**
 * Cómo se llama el creador. El dueño del nombre es el host (viene en la lista);
 * esto es sólo lo que se muestra hasta que la lista carga, o con un host anterior.
 */
export const CREATOR_NAME = "Mr. Bot Boss";

/** Lo que manda «Ya terminé» para que el bot siga, después de devolverle su computadora. */
/** Cómo escribe el host en la charla que un bot pidió su computadora (`bots/tools.py`). */
const CONTROL_REQUEST = "Pide que tomes el control: ";

/** Para qué pidió el bot que tomes su computadora, o `null` si la fila es otra cosa. */
export function requestedControl(message: BotMessage): string | null {
  return message.role === "event" && message.content.startsWith(CONTROL_REQUEST) ? message.content.slice(CONTROL_REQUEST.length).trim() : null;
}

/**
 * El pedido que sigue en pie: el último, si después nadie le escribió al bot. Los anteriores quedan
 * como una línea de la charla.
 */
export function openRequestId(messages: readonly BotMessage[]): string | null {
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const message = messages[i]!;
    if (message.role === "user") return null;
    if (requestedControl(message) !== null) return message.id;
  }
  return null;
}

export const KEEP_GOING = "Listo, ya está. Seguí.";

export interface Bot {
  id: string;
  name: string;
  mission: string;
  personality: string;
  eye_style: string;
  shell_color: string;
  /**
   * Con qué modelo piensa este bot: una referencia del host (`local`, `cloud` o
   * `connection:<id>/<modelo>`). Nace con el ajuste general; después es suyo.
   */
  model: string;
  /** Su esfuerzo de razonamiento (`low`, `high`...); vacío = el del proveedor. */
  effort: string;
  /** Cuántas tareas programadas puede correr por día (pieza 4). Viene en 48. */
  daily_wakeups: number;
  /** Avisar cuando dijo algo y nadie lo está mirando. Un host anterior al 23/12/2026 no lo manda: avisa. */
  notify?: boolean;
  /** Su primera cuenta de correo; vacía = sin correo. Puede no estar conectada ya (ver la lista de cuentas). */
  mail_account: string;
  /** Todas sus cuentas de correo, en orden (12/12/2026). Un host viejo no lo manda: queda `mail_account`. */
  mail_accounts?: string[];
  /** Los servidores MCP que la persona le habilitó (ids). Un host viejo no lo manda. */
  mcp_servers?: string[];
  tools: string[];
  archived: boolean;
  created_at: string;
  updated_at: string;
  /** Última línea de su charla, para la lista. Vacío si nunca se le habló. */
  last_message: string;
  last_at: string;
  /** Mensajes del bot que todavía no se leyeron (lo que dijo solo, a su hora). */
  unread: number;
}

/** Algo que el bot tiene programado (pieza 4). */
export interface BotJob {
  id: string;
  bot_id: string;
  /** `reminder`: un texto fijo, sin modelo. `task`: algo que el bot hace con su modelo. */
  kind: "reminder" | "task";
  text: string;
  /** Cómo se escribió el horario (`cada 2h`, `0 9 * * 1`, `en 20m`...). */
  schedule: string;
  /** Cómo se repite, en corto: `una vez`, `cada 2h` o el cron. */
  repeat: string;
  tz: string;
  status: "active" | "paused";
  /** ISO en UTC; vacío si ya no corre más. */
  next_run_at: string | null;
  /** La próxima en palabras y en la hora de la PC ("mañana, 09:00"): la misma que dice el bot. */
  next_label?: string;
  last_run_at: string | null;
  failures: number;
  last_error: string;
  created_at: string;
}

/** La ficha que propone Daimon: todavía no es un bot. */
export interface BotDraft {
  id: string;
  name: string;
  mission: string;
  personality: string;
  eye_style: string;
  shell_color: string;
  status: "pending" | "confirmed" | "discarded";
  bot_id: string | null;
  created_at: string;
}

export interface BotMessage {
  id: string;
  seq: number;
  thread_id: string;
  /** `event` es una marca del sistema en la charla ("Bot creado: …"). */
  role: "user" | "assistant" | "event";
  content: string;
  steps: Array<{ tool: string; args?: Record<string, unknown> }>;
  /** `failed`: el turno no pudo cerrar. `retried`: falló y ya se reintentó. */
  status: "ok" | "failed" | "retried";
  error: string;
  created_at: string;
}

/** Un correo que un bot propuso y la persona todavía no mandó (`services/host/daimon_host/bots/proposals.py`). */
export type MailProposalStatus = "pending" | "executing" | "done" | "failed" | "outcome_unknown" | "expired" | "discarded";

export interface MailProposal {
  id: string;
  thread_id: string;
  /** `mcp`: una acción de un servicio MCP que escribe (las ve quien pide `includeMcp`: el escritorio y el teléfono). */
  kind: "new" | "reply" | "draft" | "mcp";
  /** La cuenta de Gmail desde la que sale. */
  account: string;
  to: string;
  cc: string[];
  subject: string;
  /** El cuerpo entero, como sale. La tarjeta lo muestra sin cortar. */
  body: string;
  /** El mensaje al que responde, si es una respuesta. */
  responder_a: string | null;
  /** El asunto del mensaje original, si es una respuesta: la tarjeta lo muestra en el titular. */
  reply_subject: string | null;
  status: MailProposalStatus;
  /** Por qué falló o no se sabe si salió, en texto para la persona (lo da el host). Vacío en los demás. */
  detail: string;
  /** ISO en UTC; después de esto ya no se puede aprobar. */
  expires_at: string | null;
  /** La huella de lo que se ve: aprobar la manda de vuelta y el host sólo manda si coincide. */
  payload_hash: string;
  created_at: string;
  /** Sólo en las de `kind: "mcp"`: el servicio, la herramienta, sus argumentos y lo que devolvió. */
  server_label?: string;
  tool?: string;
  tool_description?: string;
  args?: Record<string, unknown>;
  result?: string;
  /** Es una lectura que la persona no prendió en su lista (Cerebro → Conexiones): por eso se propone. */
  read?: boolean;
  /** Como llegaba `read` de un host anterior al 12/12/2026. */
  first_read?: boolean;
}

export interface BotsListing {
  creator: { id: string; name?: string; last_message: string; last_at: string; unread?: number };
  bots: Bot[];
  drafts: BotDraft[];
}

/** Lo que una persona puede cambiarle a un bot desde su ficha (el modelo, sólo ella: el bot no). */
export type BotChanges = Partial<
  Pick<
    Bot,
    | "name"
    | "mission"
    | "personality"
    | "eye_style"
    | "shell_color"
    | "model"
    | "effort"
    | "daily_wakeups"
    | "notify"
    | "mail_account"
    | "mail_accounts"
    | "mcp_servers"
  >
>;

/** Por dónde piensa un bot: en la máquina del host o en la nube. */
export type BotsModel = "local" | "cloud";

/** La ruta de una referencia de modelo. */
export function modelRoute(ref: string): BotsModel {
  return ref === "local" || ref === "" ? "local" : "cloud";
}

/** El ajuste general: el modelo y el esfuerzo de Mr. Bot Boss, y con los que nace un bot. */
export interface BotsSettings {
  model: string;
  effort: string;
}

/** Un modelo que se le puede elegir a un bot, con los esfuerzos que tiene de verdad. */
export interface BotModelOption {
  ref: string;
  model: string;
  provider: string | null;
  variants: string[];
  /** El proveedor lo publica a precio cero (hoy sólo OpenRouter lo dice). */
  free?: boolean;
  /** El nombre real (models.dev), el mismo que muestra la charla; sin él se muestra el id. */
  name?: string;
}

/** Lo que ofrece el selector: el local, los de cada conexión, y a cuál equivale `cloud`. */
export interface BotModelCatalog {
  local: BotModelOption;
  cloud: BotModelOption[];
  cloud_default: string | null;
}

/** El modelo de una referencia según el catálogo (`cloud` es el de la conexión activa). */
export function modelOption(ref: string, catalog: BotModelCatalog | null): BotModelOption | null {
  if (!catalog) return null;
  if (modelRoute(ref) === "local") return catalog.local;
  const wanted = ref === "cloud" ? catalog.cloud_default : ref;
  return catalog.cloud.find((option) => option.ref === wanted) ?? null;
}

const EFFORT_LABELS: Record<string, string> = {
  "": "Default",
  default: "Default",
  none: "Sin razonar",
  minimal: "Mínimo",
  low: "Bajo",
  medium: "Medio",
  high: "Alto",
  xhigh: "Muy alto",
  max: "Máximo",
};

/** Nombre para mostrar de un esfuerzo; uno que no conocemos se muestra tal cual. */
export function effortLabel(variant: string): string {
  return EFFORT_LABELS[variant] ?? variant;
}

/** Lo que el host va contando de un turno, en orden. */
export type BotTurnEvent =
  | { type: "user"; message: BotMessage }
  | { type: "delta"; text: string }
  | { type: "step"; tool: string }
  | { type: "draft"; draft: BotDraft }
  | { type: "bot"; bot: Bot }
  | { type: "job"; job: BotJob }
  | { type: "proposal"; proposal: MailProposal }
  /** El bot pidió que la persona tome el control de su computadora (una clave, un pago…). */
  | { type: "computer_request"; request: string }
  | { type: "done"; message: BotMessage; model?: string }
  | { type: "error"; message?: BotMessage; error?: string };

/** El hilo pedido no existe en este host (el bot se borró, o es otro host). */
export class BotThreadNotFound extends Error {}

/**
 * La conexión se cortó en un pedido que cambia algo (aprobar, descartar): no se sabe si el host
 * llegó a actuar. Distinto de un error que el host contestó, que sí dice qué pasó.
 */
export class BotConnectionError extends Error {}

/** Lo mínimo de `Response` que el cliente usa; lo cumplen el navegador y `expo/fetch`. */
export interface StreamResponse {
  ok: boolean;
  status: number;
  body: ReadableStream<Uint8Array> | null;
  json(): Promise<unknown>;
}

export type BotsFetch = (url: string, init?: RequestInit) => Promise<StreamResponse>;

export interface BotsClientOptions {
  /** Dirección del host, sin barra final (`http://localhost:8180`). Vacía = mismo origen. */
  baseUrl: string | (() => string);
  /** Cabeceras de cada pedido (clave del host, sesión). Se piden en cada llamada. */
  headers?: () => Record<string, string>;
  fetch: BotsFetch;
}

/**
 * Lee el flujo SSE de un turno y entrega cada evento apenas está completo.
 *
 * Un evento puede llegar partido entre dos trozos de red, y un trozo puede traer
 * varios: se acumula hasta el salto de línea. Una línea que no es JSON se saltea
 * (los comentarios `:` de keep-alive lo son).
 */
export async function readBotStream(
  res: Pick<StreamResponse, "body">,
  onEvent: (event: BotTurnEvent) => void,
): Promise<void> {
  return readEventStream<BotTurnEvent>(res, onEvent);
}

export interface EventStreamOptions {
  /** El campo que distingue cada evento JSON: `type` en las charlas, `kind` en Hablationx. */
  field?: "type" | "kind";
  signal?: AbortSignal;
}

/** El lector de `readBotStream` para cualquier turno que hable el mismo SSE (las charlas también). */
export async function readEventStream<T extends object>(
  res: Pick<StreamResponse, "body">,
  onEvent: (event: T) => void,
  options: EventStreamOptions = {},
): Promise<void> {
  if (!res.body) return;
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  const field = options.field ?? "type";
  let buffered = "";

  const handleLine = (line: string) => {
    if (!line.startsWith("data:")) return;
    try {
      const event = JSON.parse(line.slice(5).trim()) as unknown;
      if (event && typeof event === "object" && typeof (event as Record<string, unknown>)[field] === "string") {
        onEvent(event as T);
      }
    } catch {
      // Línea incompleta o ajena: no rompe el turno.
    }
  };

  let aborted = false;
  const onAbort = () => {
    aborted = true;
    void reader.cancel().catch(() => {});
  };
  if (options.signal?.aborted) {
    await reader.cancel().catch(() => {});
    return;
  }
  options.signal?.addEventListener("abort", onAbort, { once: true });
  let finished = false;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buffered += decoder.decode(value, { stream: true });
      let newline = buffered.indexOf("\n");
      while (newline >= 0) {
        if (!aborted) handleLine(buffered.slice(0, newline).trimEnd());
        buffered = buffered.slice(newline + 1);
        newline = buffered.indexOf("\n");
      }
    }
    if (!aborted) {
      buffered += decoder.decode();
      if (buffered.trim()) handleLine(buffered.trim());
    }
    finished = true;
  } finally {
    options.signal?.removeEventListener("abort", onAbort);
    if (!finished) await reader.cancel().catch(() => {});
  }
}

export interface BotsClient {
  /** Todos los bots, archivados incluidos: cada pantalla los separa. */
  fetchBots(): Promise<BotsListing>;
  /** La charla de un hilo. Un 404 lanza `BotThreadNotFound`; un corte, un `Error` común. */
  fetchMessages(threadId: string): Promise<{ messages: BotMessage[]; busy: boolean }>;
  confirmDraft(draftId: string): Promise<Bot>;
  discardDraft(draftId: string): Promise<BotDraft>;
  /** Cambia lo que venga (nombre, misión, personalidad, ojos, carcasa, modelo). El host valida. */
  updateBot(botId: string, changes: BotChanges): Promise<Bot>;
  archiveBot(botId: string): Promise<Bot>;
  restoreBot(botId: string): Promise<Bot>;
  /**
   * Borra un bot para siempre, con su charla y sus programadas. Archivar es `archiveBot`. Si tiene
   * computadora, el host lo rechaza salvo con `computer`, que se la lleva con sus archivos.
   */
  deleteBot(botId: string, options?: { computer?: boolean }): Promise<{ deleted: string }>;
  /** El ajuste general: el modelo y el esfuerzo del creador, y con los que nace un bot. */
  fetchModel(): Promise<BotsSettings>;
  saveModel(model: string, effort?: string): Promise<BotsSettings>;
  /** Los modelos que se le pueden elegir a un bot. */
  fetchModels(): Promise<BotModelCatalog>;
  /** Lo que un bot tiene programado, lo más próximo primero. */
  fetchJobs(botId: string): Promise<BotJob[]>;
  setJobPaused(botId: string, jobId: string, paused: boolean): Promise<BotJob>;
  removeJob(botId: string, jobId: string): Promise<void>;
  /** Abrir una charla la marca leída, en el teléfono y en el escritorio. */
  markRead(threadId: string): Promise<void>;
  /** Los correos propuestos del hilo (los últimos, de todos los estados). */
  /** Con `includeMcp`, también las acciones MCP propuestas (el escritorio y el teléfono las piden). */
  fetchProposals(threadId: string, includeMcp?: boolean): Promise<MailProposal[]>;
  /**
   * Aprueba una propuesta con la clave de aprobación de la ventana (`approval`). Sólo esta llamada
   * lleva la clave. Sin `approval` no va la cabecera: el teléfono en desarrollo la pone Metro
   * (`apps/mobile/metro.config.js`). El host devuelve la propuesta con su estado final; un 403 o 409 lanza su motivo.
   */
  approveProposal(threadId: string, proposalId: string, payloadHash: string, approval?: string): Promise<MailProposal>;
  discardProposal(threadId: string, proposalId: string): Promise<MailProposal>;
  /**
   * Manda un mensaje a un hilo (o, con `text` nulo, reintenta el último turno) y
   * transmite la respuesta. Lo que no puede empezar —hilo ocupado, bot archivado,
   * texto vacío— vuelve como error HTTP y se lanza; de ahí en más las fallas
   * llegan como evento `error`. Con `image` (un data URL png, jpeg o webp), la
   * foto viaja con el mensaje; el host no la guarda.
   */
  sendTurn(
    threadId: string,
    text: string | null,
    onEvent: (event: BotTurnEvent) => void,
    options?: { image?: string },
  ): Promise<void>;
}

/** FastAPI manda los errores como `{"detail": "..."}`: ese texto es el motivo. */
export async function failure(res: StreamResponse, fallback: string): Promise<Error> {
  try {
    const body = (await res.json()) as { detail?: unknown };
    if (typeof body.detail === "string" && body.detail.length > 0) return new Error(body.detail);
  } catch {
    // Error sin cuerpo JSON: queda el mensaje de respaldo.
  }
  return new Error(fallback);
}

export function createBotsClient(options: BotsClientOptions): BotsClient {
  const base = () => `${typeof options.baseUrl === "function" ? options.baseUrl() : options.baseUrl}/v1/bots`;
  const headers = (json: boolean): Record<string, string> => ({
    ...(json ? { "Content-Type": "application/json" } : {}),
    ...(options.headers?.() ?? {}),
  });

  /**
   * Un pedido que decide algo (aprobar o descartar). Si la red se corta, el host pudo haber actuado:
   * por eso el corte sale como `BotConnectionError`, y un error que el host contestó sale con su `detail`.
   */
  async function decide<T>(path: string, fallback: string, body?: unknown, extra?: Record<string, string>): Promise<T> {
    let res: StreamResponse;
    try {
      res = await options.fetch(`${base()}${path}`, {
        method: "POST",
        headers: { ...headers(body !== undefined), ...extra },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
    } catch {
      throw new BotConnectionError("Se cortó la conexión con el host.");
    }
    if (!res.ok) throw await failure(res, fallback);
    try {
      return (await res.json()) as T;
    } catch {
      throw new BotConnectionError("Se cortó la conexión con el host.");
    }
  }

  async function call<T>(
    path: string,
    fallback: string,
    method = "GET",
    body?: unknown,
    extra?: Record<string, string>,
  ): Promise<T> {
    const res = await options.fetch(`${base()}${path}`, {
      method,
      headers: { ...headers(method !== "GET"), ...extra },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    if (!res.ok) throw await failure(res, fallback);
    return (await res.json()) as T;
  }

  const id = encodeURIComponent;

  return {
    fetchBots: () => call("?include_archived=true", "No se pudieron cargar los bots"),

    async fetchMessages(threadId) {
      const res = await options.fetch(`${base()}/${id(threadId)}/messages?limit=200`, { headers: headers(false) });
      if (res.status === 404) throw new BotThreadNotFound(threadId);
      if (!res.ok) throw new Error(`No se pudo cargar la conversación (HTTP ${res.status})`);
      return (await res.json()) as { messages: BotMessage[]; busy: boolean };
    },

    confirmDraft: (draftId) => call(`/drafts/${id(draftId)}/confirm`, "No se pudo crear el bot", "POST"),
    discardDraft: (draftId) => call(`/drafts/${id(draftId)}/discard`, "No se pudo descartar la ficha", "POST"),
    updateBot: (botId, changes) => call(`/${id(botId)}`, "No se pudo guardar el cambio", "PATCH", changes),
    archiveBot: (botId) => call(`/${id(botId)}`, "No se pudo archivar el bot", "DELETE"),
    restoreBot: (botId) => call(`/${id(botId)}/restore`, "No se pudo restaurar el bot", "POST"),
    deleteBot: (botId, { computer = false } = {}) =>
      call(`/${id(botId)}/forever${computer ? "?computer=true" : ""}`, "No se pudo borrar el bot", "DELETE"),
    fetchModel: () => call("/settings", "No se pudo leer el modelo de los bots"),
    saveModel: (model, effort = "") =>
      call("/settings", "No se pudo cambiar el modelo de los bots", "PUT", { model, effort }),
    fetchModels: () => call("/models", "No se pudieron leer los modelos"),
    fetchJobs: (botId) => call(`/${id(botId)}/jobs`, "No se pudieron leer las programadas"),
    setJobPaused: (botId, jobId, paused) =>
      call(`/${id(botId)}/jobs/${id(jobId)}`, "No se pudo cambiar la programada", "PATCH", { paused }),
    async removeJob(botId, jobId) {
      const res = await options.fetch(`${base()}/${id(botId)}/jobs/${id(jobId)}`, {
        method: "DELETE",
        headers: headers(false),
      });
      if (!res.ok) throw await failure(res, "No se pudo quitar la programada");
    },
    async markRead(threadId) {
      const res = await options.fetch(`${base()}/${id(threadId)}/read`, { method: "POST", headers: headers(false) });
      if (!res.ok) throw await failure(res, "No se pudo marcar como leído");
    },
    fetchProposals: (threadId, includeMcp) =>
      call(`/${id(threadId)}/proposals${includeMcp ? "?mcp=1" : ""}`, "No se pudieron leer las propuestas"),
    approveProposal: (threadId, proposalId, payloadHash, approval) =>
      decide(
        `/${id(threadId)}/proposals/${id(proposalId)}/approve`,
        "No se pudo aprobar el correo",
        { payload_hash: payloadHash },
        approval === undefined ? undefined : { "x-daimon-approval": approval },
      ),
    discardProposal: (threadId, proposalId) =>
      decide(`/${id(threadId)}/proposals/${id(proposalId)}/discard`, "No se pudo descartar el correo"),

    async sendTurn(threadId, text, onEvent, extra) {
      const res = await options.fetch(
        text === null ? `${base()}/${id(threadId)}/retry` : `${base()}/${id(threadId)}/messages`,
        {
          method: "POST",
          headers: headers(true),
          body: text === null ? undefined : JSON.stringify(extra?.image ? { text, image: extra.image } : { text }),
        },
      );
      if (!res.ok) throw await failure(res, `No se pudo enviar (HTTP ${res.status})`);
      await readBotStream(res, onEvent);
    },
  };
}

/** "ahora", "5m", "3h", "2d" o la fecha: cuánto hace de un momento ISO del host. */
export function botTimeAgo(iso: string, now: number = Date.now()): string {
  const at = Date.parse(iso);
  if (!iso || Number.isNaN(at)) return "";
  const minutes = Math.floor((now - at) / 60000);
  if (minutes < 1) return "ahora";
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h`;
  const days = Math.floor(hours / 24);
  if (days < 7) return `${days}d`;
  return new Date(at).toLocaleDateString("es", { day: "numeric", month: "short" });
}

const WEEKDAYS = ["dom", "lun", "mar", "mié", "jue", "vie", "sáb"];
const MONTHS = ["ene", "feb", "mar", "abr", "may", "jun", "jul", "ago", "sep", "oct", "nov", "dic"];

/**
 * La hora de un mensaje, en la hora de quien mira: "14:05" si es de hoy, "ayer
 * 14:05", el día de la semana en los últimos siete ("lun 14:05") y si no la fecha
 * ("12 oct 14:05"). Sin `Intl`: el motor del teléfono no siempre lo trae entero.
 */
export function botMessageTime(iso: string, now: number = Date.now()): string {
  const at = new Date(iso);
  if (!iso || Number.isNaN(at.getTime())) return "";
  const clock = `${String(at.getHours()).padStart(2, "0")}:${String(at.getMinutes()).padStart(2, "0")}`;
  const today = new Date(now);
  const startOf = (date: Date) => new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
  const days = Math.round((startOf(today) - startOf(at)) / 86_400_000);
  if (days <= 0) return clock;
  if (days === 1) return `ayer ${clock}`;
  if (days < 7) return `${WEEKDAYS[at.getDay()]} ${clock}`;
  return `${at.getDate()} ${MONTHS[at.getMonth()]} ${clock}`;
}
