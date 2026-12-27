import { fetchJson } from "./http";
import { LOCAL_HOST_BASE_URL } from "../voice/endpoints";

/** Un CLI por suscripción (Claude Code, Codex, opencode) y si está en el PATH del host. */
export interface CliAgentStatus {
  id: string;
  binary: string;
  installed: boolean;
  /** El comando oficial que lo instala; un host anterior al 24/11 no lo manda. */
  install?: string;
  /** Los modelos que se le pueden pedir (Claude Code: sus alias); un host anterior al 30/11 no lo manda. */
  models?: { id: string; label: string }[];
  /** Los niveles de esfuerzo que acepta, del más rápido al más inteligente. */
  efforts?: string[];
  /** Si el programa tiene la sesión iniciada; `null` o ausente si el host no lo sabe. */
  signedIn?: boolean | null;
}

/** Cómo le fue a una llamada mínima al CLI: instalado no quiere decir que conteste. */
export interface CliProbe {
  id: string;
  ok: boolean;
  state: "listo" | "sin sesión" | "con problema" | "no instalado";
  detail: string;
}

/** `GET /v1/agent-kernel/cli-agents`: qué CLIs por suscripción hay instalados de verdad. */
export function listCliAgents(): Promise<{ clis: CliAgentStatus[] }> {
  return fetchJson(`${LOCAL_HOST_BASE_URL}/v1/agent-kernel/cli-agents`, { cache: "no-store" });
}

/** `POST /v1/agent-kernel/cli-agents/{id}/probe`: lo corre de verdad una vez (tarda unos segundos). */
export function probeCliAgent(id: string): Promise<CliProbe> {
  return fetchJson(`${LOCAL_HOST_BASE_URL}/v1/agent-kernel/cli-agents/${encodeURIComponent(id)}/probe`, { method: "POST" });
}
