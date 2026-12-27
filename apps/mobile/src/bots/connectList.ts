import type { ConnectService, MailAccount } from "@daimon/core";

/** Una conexión que se pidió y todavía se está terminando en el navegador. */
export type Waiting = { kind: "service"; id: string } | { kind: "mail"; before: string[] };

/** Lo conectado primero (se tilda para el bot) y lo que se puede conectar, filtrado por lo escrito. */
export function connectLists(servers: readonly ConnectService[], botServers: readonly string[], query: string) {
  const wanted = plain(query);
  const matches = servers.filter((server) => !wanted || plain(`${server.label} ${server.what}`).includes(wanted));
  return {
    connected: matches.filter((server) => server.connected),
    available: matches.filter((server) => !server.connected),
    /** Los que el bot lleva y ya no están conectados: se ven, para poder sacarlos. */
    lost: botServers.filter((id) => !servers.some((server) => server.id === id && server.connected)),
  };
}

function plain(text: string): string {
  return text.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().trim();
}

/** Si la dirección escrita se puede mandar como servidor MCP (el host la vuelve a revisar). */
export function isServerAddress(text: string): boolean {
  return /^https:\/\/[^\s/]+\.[^\s]+$/i.test(text.trim());
}

/** Cómo terminó el inicio de sesión de un servicio: `null` mientras sigue esperando. */
export function serviceOutcome(id: string, servers: readonly ConnectService[]): { ok: boolean; error: string | null } | null {
  const server = servers.find((candidate) => candidate.id === id);
  if (server?.connected) return { ok: true, error: null };
  if (server?.waiting) return null;
  return { ok: false, error: server?.error ?? "No se terminó de conectar. Probá de nuevo." };
}

/** La cuenta que apareció desde que se pidió conectar un correo; `null` si todavía ninguna. */
export function newMailAccount(before: readonly string[], accounts: readonly MailAccount[]): string | null {
  return accounts.find((account) => account.status === "ok" && !before.includes(account.email))?.email ?? null;
}
