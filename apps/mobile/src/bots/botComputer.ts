/**
 * La computadora de un bot y su carpeta, desde el teléfono. Las mismas rutas que usa
 * el escritorio (`apps/shell/src/app/botComputerApi.ts`); el host deja al teléfono ver, encender y
 * apagar, listar y bajar su carpeta, tomar o devolver el control, usar su bóveda y crearla en esta PC
 * o en un servidor ya agregado (23/12). Las copias y agregar servidores, en la PC.
 */

export type ComputerState = "sin_docker" | "sin_crear" | "creando" | "arrancando" | "encendida" | "apagada" | "con_problemas";

export interface ComputerStatus {
  exists: boolean;
  state: ComputerState;
  error: string | null;
  /** Quién la usa: mientras es de la persona, el bot espera. */
  control: "bot" | "persona";
  /** Para qué pidió el bot que la tomes, hasta que la tomás. */
  request: string | null;
  /** El nombre del servidor donde vive, o `null` si es en la PC. */
  server?: string | null;
}

/** Dónde puede vivir la computadora de un bot. */
export interface ComputerPlaces {
  /** Si la PC tiene Docker para crearla ahí. */
  local: boolean;
  servers: { id: string; name: string }[];
}

/** Las opciones del selector: la PC (`null`) y los servidores. */
export function placeOptions(places: ComputerPlaces): { id: string | null; name: string }[] {
  return [...(places.local ? [{ id: null, name: "Esta PC" }] : []), ...places.servers.map(({ id, name }) => ({ id, name }))];
}

/** Una clave de la bóveda del bot, como se muestra: la clave no vuelve nunca de la PC. */
export interface VaultEntry {
  id: string;
  name: string;
  site: string;
  user: string;
}

export interface NewVaultEntry {
  name: string;
  site: string;
  user: string;
  secret: string;
}

export interface BotFile {
  name: string;
  type: "dir" | "file" | "link" | "other";
  size: number;
  modified: number;
}

type Fetch = (url: string, init?: RequestInit) => Promise<Response>;

export interface BotComputerClientOptions {
  baseUrl: () => string;
  headers: () => Record<string, string>;
  fetch: Fetch;
}

/** Lo que dice el host cuando no se pudo (`detail`), o el texto de siempre. */
async function failure(res: Response, fallback: string): Promise<Error> {
  try {
    const body = (await res.json()) as { detail?: unknown };
    if (typeof body.detail === "string" && body.detail) return new Error(body.detail);
  } catch {
    // Sin cuerpo JSON: queda el texto de siempre.
  }
  return new Error(fallback);
}

export function createBotComputerClient({ baseUrl, headers, fetch }: BotComputerClientOptions) {
  const base = (botId: string) => `${baseUrl()}/v1/bots/${encodeURIComponent(botId)}/computer`;
  const vault = (botId: string) => `${baseUrl()}/v1/bots/${encodeURIComponent(botId)}/vault`;

  async function json<T>(url: string, fallback: string, init?: RequestInit): Promise<T> {
    let res: Response;
    try {
      res = await fetch(url, { ...init, headers: { ...headers(), ...(init?.body ? { "Content-Type": "application/json" } : {}) } });
    } catch {
      throw new Error("No hay conexión con la computadora.");
    }
    if (!res.ok) throw await failure(res, fallback);
    return (await res.json()) as T;
  }

  return {
    status: (botId: string) => json<ComputerStatus>(base(botId), "No se pudo leer su computadora."),
    places: () => json<ComputerPlaces>(`${baseUrl()}/v1/bot-servers`, "No se pudo leer dónde puede vivir."),
    /** La crea en un servidor, o en la PC con `null`. Tarda: el estado pasa por `creando`. */
    create: (botId: string, server: string | null) =>
      json<ComputerStatus>(base(botId), "No se pudo crear la computadora.", { method: "POST", body: JSON.stringify({ server }) }),
    start: (botId: string) => json<ComputerStatus>(`${base(botId)}/start`, "No se pudo encender.", { method: "POST", body: "{}" }),
    stop: (botId: string) => json<ComputerStatus>(`${base(botId)}/stop`, "No se pudo apagar.", { method: "POST", body: "{}" }),
    /** Toma la computadora (`true`) o se la devuelve al bot (`false`). */
    setControl: (botId: string, person: boolean) =>
      json<{ control: ComputerStatus["control"] }>(`${base(botId)}/control`, "No se pudo cambiar quién la usa.", {
        method: "POST",
        body: JSON.stringify({ person }),
      }),
    vault: async (botId: string): Promise<VaultEntry[]> =>
      (await json<{ entries: VaultEntry[] }>(vault(botId), "No se pudo leer su bóveda.")).entries,
    addToVault: (botId: string, entry: NewVaultEntry) =>
      json<VaultEntry>(vault(botId), "No se pudo guardar la clave.", { method: "POST", body: JSON.stringify(entry) }),
    /** Sin clave (`secret: ""`) sigue la guardada; con otro sitio el host la pide de nuevo. */
    editInVault: (botId: string, id: string, entry: NewVaultEntry) =>
      json<VaultEntry>(`${vault(botId)}/${encodeURIComponent(id)}`, "No se pudo guardar la clave.", { method: "PATCH", body: JSON.stringify(entry) }),
    removeFromVault: (botId: string, id: string) =>
      json<{ ok: boolean }>(`${vault(botId)}/${encodeURIComponent(id)}`, "No se pudo borrar la clave.", { method: "DELETE" }),
    list: async (botId: string, path: string): Promise<BotFile[]> => {
      const body = await json<{ files: BotFile[] }>(
        `${base(botId)}/files?path=${encodeURIComponent(path)}`,
        "No se pudo leer su carpeta.",
      );
      return body.files;
    },
    /** Un pase de un solo uso para abrir su escritorio (para usarlo, tomar antes el control): la ruta de la puerta que lo canjea. */
    screenPass: async (botId: string): Promise<string> => {
      const body = await json<{ path: string }>(`${baseUrl()}/v1/phone/screen-pass`, "No se pudo abrir su escritorio.", {
        method: "POST",
        body: JSON.stringify({ bot: botId }),
      });
      return body.path;
    },
    /** Adónde pedir un archivo para bajarlo (con `headers()`, la llave del teléfono). */
    downloadUrl: (botId: string, path: string) => `${base(botId)}/files/download?path=${encodeURIComponent(path)}`,
  };
}

export type BotComputerClient = ReturnType<typeof createBotComputerClient>;

/** Lo que se puede ver como texto dentro de la app; el resto se guarda en el teléfono. */
const TEXT = /\.(txt|md|markdown|csv|tsv|json|ya?ml|toml|ini|log|xml|html?|css|js|ts|tsx|jsx|py|sh|sql|env\.example)$/i;
export const TEXT_MAX_BYTES = 256 * 1024;

export function readableAsText(file: BotFile): boolean {
  return file.type === "file" && file.size <= TEXT_MAX_BYTES && TEXT.test(file.name);
}

/** La ruta de algo dentro de la carpeta actual. */
export function childPath(dir: string, name: string): string {
  return dir ? `${dir}/${name}` : name;
}

/** Qué decir del estado, y si se puede ver la carpeta. */
export function computerLabel(status: ComputerStatus | null): { text: string; on: boolean } {
  if (!status) return { text: "Mirando su computadora…", on: false };
  switch (status.state) {
    case "encendida":
      return { text: "Encendida", on: true };
    case "apagada":
      return { text: "Apagada: encendela para ver su carpeta.", on: false };
    case "arrancando":
    case "creando":
      return { text: "Arrancando…", on: false };
    case "sin_crear":
      return { text: "Todavía no tiene computadora.", on: false };
    case "sin_docker":
      return { text: "La PC no tiene Docker: las computadoras de los bots no andan.", on: false };
    default:
      return { text: status.error ?? "Su computadora tiene un problema.", on: false };
  }
}
