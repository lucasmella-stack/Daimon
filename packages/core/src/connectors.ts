import { failure, type BotsClientOptions } from "./bots";

/**
 * Las conexiones que el editor puede usar (el `+` de la caja de Código, en el escritorio y en el
 * teléfono; se conectan en la PC): lo que se usa todo el tiempo
 * al trabajar en código (los servidores en D-Control, proveedores por API).
 * D-Control se conecta con URL y token; GitHub, Cloudflare, Vercel y Supabase,
 * con un token de API que el host comprueba y guarda cifrado (`token`); GitHub también con un
 * código en github.com/login/device (12/12/2026). Los que
 * tienen servidor MCP oficial (`mcp`) se conectan con un clic: inicio de sesión en
 * el servicio y listo (los de documentación abierta, ni eso). `mcp` quiere decir «está en el
 * catálogo de conexiones del host»: Google Calendar y YouTube van por ahí sin ser servidores
 * MCP. AWS sigue siendo sólo la lista.
 */
export type ConnectorId =
  | "d-control"
  | "github"
  | "cloudflare"
  | "vercel"
  | "supabase"
  | "notion"
  | "linear"
  | "sentry"
  | "huggingface"
  | "canva"
  | "aws"
  | "stripe"
  | "neon"
  | "planetscale"
  | "prisma"
  | "instant"
  | "netlify"
  | "gitlab"
  | "buildkite"
  | "semgrep"
  | "honeycomb"
  | "globalping"
  | "jam"
  | "stytch"
  | "apify"
  | "intercom"
  | "monday"
  | "clickup"
  | "airtable"
  | "shortcut"
  | "todoist"
  | "zapier"
  | "dropbox"
  | "calendly"
  | "google-calendar"
  | "youtube"
  | "granola"
  | "fireflies"
  | "figma"
  | "miro"
  | "gamma"
  | "mermaid"
  | "webflow"
  | "wix"
  | "sanity"
  | "context7"
  | "deepwiki"
  | "gitmcp"
  | "mslearn"
  | "aws-docs"
  | "cloudflare-docs"
  | "openai-docs"
  | "astro-docs"
  | "svelte"
  | "exa"
  | "mcp";

export interface Connector {
  id: ConnectorId;
  label: string;
  /** Qué se conecta, en una línea, para la sección de Ajustes. */
  what: string;
  /** Si se conecta con un token de API: dónde se crea y qué conviene darle. */
  token?: { where: string; advice: string };
  /** Tiene servidor MCP oficial en el catálogo del host (mismo id): se conecta con un clic. */
  mcp?: true;
  /** En qué grupo de Cerebro → Conexiones va su cajita. */
  group: ConnectorGroup;
  /** Va también en el `+` del editor: los de siempre, que con todos el menú no entra en la pantalla. */
  menu?: true;
}

export type ConnectorGroup = "code" | "work" | "design" | "docs";

/** Los grupos, en el orden en que se ven. Los de `docs` no piden cuenta. */
export const CONNECTOR_GROUPS: readonly { id: ConnectorGroup; label: string }[] = [
  { id: "code", label: "Código y servidores" },
  { id: "work", label: "Trabajo" },
  { id: "design", label: "Diseño y sitios" },
  { id: "docs", label: "Documentación abierta" },
];

/** Los que se conectan con un token; el host sirve exactamente estos. */
export type TokenConnectorId = "github" | "cloudflare" | "vercel" | "supabase";

export const CONNECTORS: readonly Connector[] = [
  { id: "d-control", group: "code", menu: true, label: "D-Control", what: "D-Control — Servidores y proyectos: estado, incidentes y acciones con aprobación" },
  {
    id: "github",
    group: "code",
    menu: true,
    mcp: true,
    label: "GitHub",
    what: "Repos, PRs e issues",
    token: {
      where: "https://github.com/settings/personal-access-tokens",
      advice: "Creá un token de acceso personal de los nuevos (fine-grained), sólo de lectura y sólo sobre los repos que quieras.",
    },
  },
  {
    id: "cloudflare",
    group: "code",
    menu: true,
    mcp: true,
    label: "Cloudflare",
    what: "DNS, Workers y túneles por API",
    token: {
      where: "https://dash.cloudflare.com/profile/api-tokens",
      advice: "Creá un token de API de usuario con permisos de sólo lectura.",
    },
  },
  {
    id: "vercel",
    group: "code",
    menu: true,
    mcp: true,
    label: "Vercel",
    what: "Deploys y dominios",
    token: {
      where: "https://vercel.com/account/tokens",
      advice: "Creá un token de tu cuenta, con vencimiento. Vercel no tiene tokens de sólo lectura: da acceso completo a lo que elijas.",
    },
  },
  {
    id: "supabase",
    group: "code",
    menu: true,
    mcp: true,
    label: "Supabase",
    what: "Base de datos, auth y storage",
    token: {
      where: "https://supabase.com/dashboard/account/tokens",
      advice: "Creá un token de acceso de tu cuenta. Supabase no tiene tokens de sólo lectura: da acceso completo a tus proyectos.",
    },
  },
  { id: "notion", group: "work", menu: true, label: "Notion", what: "Páginas y bases de datos", mcp: true },
  { id: "linear", group: "work", menu: true, label: "Linear", what: "Issues y proyectos", mcp: true },
  { id: "sentry", group: "code", menu: true, label: "Sentry", what: "Errores y avisos", mcp: true },
  { id: "huggingface", group: "code", menu: true, label: "Hugging Face", what: "Modelos, datasets y Spaces", mcp: true },
  { id: "canva", group: "design", menu: true, label: "Canva", what: "Diseños", mcp: true },
  { id: "aws", group: "code", menu: true, label: "AWS", what: "Cuenta de AWS por API" },
  // Por MCP desde el 29/11/2026: mueve plata, y como toda conexión nace en «sólo lectura».
  { id: "stripe", group: "code", menu: true, label: "Stripe", what: "Pagos, clientes y facturas", mcp: true },
  // Sondeados el 28/11/2026 (ver `mcp_conexiones.py`): servidor MCP oficial, un clic.
  { id: "neon", label: "Neon", what: "Postgres sin servidor", mcp: true, group: "code" },
  { id: "planetscale", label: "PlanetScale", what: "Bases de datos MySQL y Postgres", mcp: true, group: "code" },
  { id: "prisma", label: "Prisma", what: "Prisma Postgres y sus bases", mcp: true, group: "code" },
  { id: "instant", label: "InstantDB", what: "Bases en tiempo real", mcp: true, group: "code" },
  { id: "netlify", label: "Netlify", what: "Sitios y deploys", mcp: true, group: "code" },
  { id: "gitlab", label: "GitLab", what: "Repos, merge requests e issues", mcp: true, group: "code" },
  { id: "buildkite", label: "Buildkite", what: "Pipelines y builds", mcp: true, group: "code" },
  { id: "semgrep", label: "Semgrep", what: "Análisis de seguridad del código", mcp: true, group: "code" },
  { id: "honeycomb", label: "Honeycomb", what: "Trazas y observabilidad", mcp: true, group: "code" },
  { id: "globalping", label: "Globalping", what: "Ping, traceroute y DNS desde todo el mundo", mcp: true, group: "code" },
  { id: "jam", label: "Jam", what: "Reportes de bugs con su grabación", mcp: true, group: "code" },
  { id: "stytch", label: "Stytch", what: "Inicio de sesión de tus apps", mcp: true, group: "code" },
  { id: "apify", label: "Apify", what: "Scrapers y automatización web", mcp: true, group: "code" },
  { id: "intercom", label: "Intercom", what: "Conversaciones con clientes", mcp: true, group: "work" },
  { id: "monday", label: "monday.com", what: "Tableros y tareas", mcp: true, group: "work" },
  { id: "clickup", label: "ClickUp", what: "Tareas y documentos", mcp: true, group: "work" },
  { id: "airtable", label: "Airtable", what: "Bases y tablas", mcp: true, group: "work" },
  { id: "shortcut", label: "Shortcut", what: "Historias y épicas", mcp: true, group: "work" },
  { id: "todoist", label: "Todoist", what: "Tareas", mcp: true, group: "work" },
  { id: "zapier", label: "Zapier", what: "Acciones en las apps que tengas en Zapier", mcp: true, group: "work" },
  { id: "dropbox", label: "Dropbox", what: "Archivos", mcp: true, group: "work" },
  { id: "calendly", label: "Calendly", what: "Agenda y reuniones", mcp: true, group: "work" },
  { id: "google-calendar", label: "Google Calendar", what: "Tu agenda: calendarios y eventos, sólo lectura", mcp: true, group: "work" },
  { id: "youtube", label: "YouTube", what: "Tu canal: videos, comentarios y listas. Con «Leer y escribir», tus bots también responden, editan y suben", mcp: true, group: "work" },
  { id: "granola", label: "Granola", what: "Notas de reuniones", mcp: true, group: "work" },
  { id: "fireflies", label: "Fireflies", what: "Transcripciones de reuniones", mcp: true, group: "work" },
  { id: "figma", label: "Figma", what: "Diseños y componentes", mcp: true, group: "design" },
  { id: "miro", label: "Miro", what: "Pizarras", mcp: true, group: "design" },
  { id: "gamma", label: "Gamma", what: "Presentaciones", mcp: true, group: "design" },
  { id: "mermaid", label: "Mermaid Chart", what: "Diagramas", mcp: true, group: "design" },
  { id: "webflow", label: "Webflow", what: "Sitios y CMS", mcp: true, group: "design" },
  { id: "wix", label: "Wix", what: "Sitios", mcp: true, group: "design" },
  { id: "sanity", label: "Sanity", what: "Contenido estructurado", mcp: true, group: "design" },
  { id: "context7", label: "Context7", what: "Documentación al día de miles de librerías", mcp: true, group: "docs" },
  { id: "deepwiki", label: "DeepWiki", what: "Preguntas sobre cualquier repo público de GitHub", mcp: true, group: "docs" },
  { id: "gitmcp", label: "GitMCP", what: "Documentación y código de repos públicos", mcp: true, group: "docs" },
  { id: "mslearn", label: "Microsoft Learn", what: "Documentación de Microsoft y Azure", mcp: true, group: "docs" },
  { id: "aws-docs", label: "AWS Docs", what: "Documentación de AWS y qué hay en cada región", mcp: true, group: "docs" },
  { id: "cloudflare-docs", label: "Cloudflare Docs", what: "Documentación de Cloudflare", mcp: true, group: "docs" },
  { id: "openai-docs", label: "OpenAI Docs", what: "Documentación de la API de OpenAI", mcp: true, group: "docs" },
  { id: "astro-docs", label: "Astro Docs", what: "Documentación de Astro", mcp: true, group: "docs" },
  { id: "svelte", label: "Svelte", what: "Documentación de Svelte y SvelteKit", mcp: true, group: "docs" },
  { id: "exa", label: "Exa", what: "Búsqueda en la web", mcp: true, group: "docs" },
  { id: "mcp", group: "code", menu: true, label: "Otro servidor MCP", what: "Cualquier servidor MCP remoto, por su dirección" },
];

/** El estado de D-Control en el host: si hay un token guardado (nunca cuál) y su dirección. */
export interface DControlStatus {
  configured: boolean;
  url: string;
}

/** `GET /v1/connectors/d-control`, para el teléfono: conectarlo (con su token) es de la PC. */
export async function fetchDControlStatus(options: BotsClientOptions): Promise<DControlStatus> {
  const base = typeof options.baseUrl === "function" ? options.baseUrl() : options.baseUrl;
  const res = await options.fetch(`${base}/v1/connectors/d-control`, { headers: { ...(options.headers?.() ?? {}) } });
  if (!res.ok) throw await failure(res, "No se pudo leer la conexión con D-Control");
  return (await res.json()) as DControlStatus;
}

/** Qué conexiones tienen algo guardado en la PC: por token (`/v1/connectors`) y por MCP (`/v1/mcp/servers`). */
export interface ConnectionsStatus {
  /** `true` si el host guarda la conexión de ese id; los que no están, sin conectar. */
  connected: Partial<Record<string, boolean>>;
  /** Los servidores MCP agregados por dirección (no están en `CONNECTORS`). */
  custom: { id: string; label: string; connected: boolean }[];
  /** La bóveda de conexiones está cerrada en la PC: no se sabe qué hay. */
  locked: boolean;
}

/**
 * El estado de las conexiones, para el teléfono (en la PC lo lee cada cajita). Una de las dos
 * lecturas que falle no tapa la otra: un host sin MCP sigue diciendo qué tokens hay.
 */
export async function fetchConnectionsStatus(options: BotsClientOptions): Promise<ConnectionsStatus> {
  const base = typeof options.baseUrl === "function" ? options.baseUrl() : options.baseUrl;
  const headers = { ...(options.headers?.() ?? {}) };
  const [tokens, mcp] = await Promise.allSettled([
    options.fetch(`${base}/v1/connectors`, { headers }).then(async (res) => {
      if (!res.ok) throw await failure(res, "No se pudo leer qué servicios están conectados");
      return (await res.json()) as { locked?: boolean; connectors?: Record<string, { connected?: boolean }> };
    }),
    options.fetch(`${base}/v1/mcp/servers`, { headers }).then(async (res) => {
      if (!res.ok) throw await failure(res, "No se pudo leer qué servidores MCP están conectados");
      return (await res.json()) as { locked?: boolean; servers?: { id: string; label: string; custom?: boolean; connected?: boolean }[] };
    }),
  ]);
  if (tokens.status === "rejected" && mcp.status === "rejected") throw tokens.reason;
  const connected: Partial<Record<string, boolean>> = {};
  const custom: ConnectionsStatus["custom"] = [];
  let locked = false;
  if (tokens.status === "fulfilled") {
    locked ||= Boolean(tokens.value.locked);
    for (const [id, row] of Object.entries(tokens.value.connectors ?? {})) connected[id] = Boolean(row.connected);
  }
  if (mcp.status === "fulfilled") {
    locked ||= Boolean(mcp.value.locked);
    for (const server of mcp.value.servers ?? []) {
      if (server.custom) custom.push({ id: server.id, label: server.label, connected: Boolean(server.connected) });
      else connected[server.id] = Boolean(server.connected) || Boolean(connected[server.id]);
    }
  }
  return { connected, custom, locked };
}
