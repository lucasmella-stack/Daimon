import { failure, type Bot, type BotsClientOptions } from "./bots";

/**
 * «Conectar» desde el teléfono: un solo lugar para el correo, los servicios del
 * catálogo y cualquier servidor MCP por su dirección. El teléfono pide la conexión y el host abre el
 * inicio de sesión en el navegador de la PC, que es donde vuelve; GitHub da un código, que se escribe
 * en cualquier navegador. Acá nunca viaja una clave ni un token.
 */

/** Los correos que se conectan iniciando sesión. Los demás van con contraseña de aplicación, en la PC. */
export type MailProvider = "gmail" | "outlook";

/** Qué pasó al pedir una conexión. */
export type ConnectStart =
  /** Ya quedó conectada: no pide iniciar sesión. */
  | { kind: "connected" }
  /** Se termina en el navegador de la PC; `opened` si el host lo pudo abrir. */
  | { kind: "on-pc"; opened: boolean }
  /** Un código para escribir en `url`, desde cualquier navegador (GitHub). */
  | { kind: "code"; code: string; url: string };

/** Un servicio que un bot puede usar, como lo cuenta el host: los del catálogo y los agregados por dirección. */
export interface ConnectService {
  id: string;
  label: string;
  what: string;
  connected: boolean;
  /** Hay un inicio de sesión en curso, esperando que la persona autorice. */
  waiting: boolean;
  /** Por qué falló el último intento. */
  error: string | null;
}

export interface ConnectClient {
  /** Los servicios que hay, conectados o no. `locked`: la bóveda de conexiones no se puede leer. */
  services(): Promise<{ locked: boolean; servers: ConnectService[] }>;
  /** Un servicio del catálogo (`notion`) o un servidor agregado (`srv-…`). */
  service(id: string): Promise<ConnectStart>;
  /** Agrega un servidor MCP por su dirección y devuelve su id, sin conectar. */
  addServer(url: string): Promise<string>;
  mail(provider: MailProvider): Promise<ConnectStart>;
}

/** Sólo una página web segura se abre desde la app: la dirección la manda el servicio. */
function webPage(value: unknown): string | null {
  return typeof value === "string" && /^https:\/\/[^\s]+$/i.test(value) ? value : null;
}

export function createConnectClient(options: BotsClientOptions): ConnectClient {
  const base = () => (typeof options.baseUrl === "function" ? options.baseUrl() : options.baseUrl);

  async function post<T>(path: string, fallback: string, body: unknown = {}): Promise<T> {
    const res = await options.fetch(`${base()}/v1${path}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...(options.headers?.() ?? {}) },
      body: JSON.stringify(body),
    });
    if (!res.ok) throw await failure(res, fallback);
    return (await res.json()) as T;
  }

  return {
    async services() {
      const res = await options.fetch(`${base()}/v1/mcp/servers`, { headers: { ...(options.headers?.() ?? {}) } });
      if (!res.ok) throw await failure(res, "No se pudo leer qué servicios hay.");
      return (await res.json()) as { locked: boolean; servers: ConnectService[] };
    },
    async service(id) {
      const answer = await post<{ status?: string; auth_url?: unknown; user_code?: unknown; opened?: boolean }>(
        `/mcp/servers/${encodeURIComponent(id)}/connect`,
        "No se pudo conectar.",
      );
      if (answer.status === "connected") return { kind: "connected" };
      const url = webPage(answer.auth_url);
      if (typeof answer.user_code === "string" && answer.user_code && url) return { kind: "code", code: answer.user_code, url };
      return { kind: "on-pc", opened: Boolean(answer.opened) };
    },
    async addServer(url) {
      return (await post<{ id: string }>("/mcp/servers", "No se pudo agregar el servidor.", { url: url.trim(), label: "" })).id;
    },
    async mail(provider) {
      const path = provider === "gmail" ? "/mail/connect" : "/mail/imap/outlook";
      return { kind: "on-pc", opened: Boolean((await post<{ opened?: boolean }>(path, "No se pudo conectar el correo.")).opened) };
    },
  };
}

/** Un aviso de un bot, listo para mostrar. */
export interface BotNotice {
  botId: string;
  title: string;
  body: string;
}

const NOTICE_CHARS = 160;

/**
 * Qué bots dijeron algo nuevo entre dos lecturas de la lista: terminaron, o esperan a la persona. No
 * avisa el que tiene los avisos apagados ni el que se está mirando (`openThread`); la primera lectura
 * (`previous` en `null`) no avisa lo que ya estaba.
 */
export function botNotices(previous: readonly Bot[] | null, next: readonly Bot[], openThread: string | null = null): BotNotice[] {
  if (!previous) return [];
  const before = new Map(previous.map((bot) => [bot.id, bot.unread ?? 0]));
  return next
    .filter((bot) => {
      const had = before.get(bot.id);
      return !bot.archived && bot.notify !== false && bot.id !== openThread && had !== undefined && (bot.unread ?? 0) > had;
    })
    .map((bot) => {
      const text = bot.last_message.replace(/\s+/g, " ").trim();
      return { botId: bot.id, title: bot.name, body: text.length > NOTICE_CHARS ? `${text.slice(0, NOTICE_CHARS - 1).trimEnd()}…` : text };
    });
}
