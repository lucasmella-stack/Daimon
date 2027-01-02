/**
 * Los bloques de estado del Cerebro, los mismos en el escritorio (`KernelSidebarStatus`) y en el
 * teléfono: «Salud del equipo» (`GET /v1/system/health`) y
 * «Conectado» (en el teléfono, `GET /v1/phone/status`; el host sondea la voz y Whisper, porque el
 * teléfono no llega a esos puertos). Acá viven los textos, así dicen lo mismo en los dos.
 */

import { failure, type BotModelCatalog, type BotsClientOptions } from "./bots";
import type { LocalTeam } from "./kernel";
import { localModelName } from "./localModels";
import { whisperMissing, type WhisperState } from "./senses";

/** Quién contesta el chat: la política de ruteo del host. */
export type ChatRoute = "local_only" | "cloud_always" | "ask";

/** Un servicio: arriba, caído o todavía sin saber. */
export type ServiceState = "up" | "down" | "checking";

/** `GET /v1/system/health` del host (`system_health.py`). */
export interface SystemHealth {
  platform: string;
  /** `false` fuera de Linux: todo viene en `null` y `reason` dice por qué. */
  supported: boolean;
  reason: string | null;
  cpu_percent: number | null;
  memory_used_bytes: number | null;
  memory_total_bytes: number | null;
  gpu_name: string | null;
  gpu_memory_used_mb: number | null;
  gpu_memory_total_mb: number | null;
  gpu_temperature_c: number | null;
  /** Por qué no hay datos de GPU (p. ej. "nvidia-smi no está instalado"). */
  gpu_reason: string | null;
}

/** `GET /v1/phone/status`: el bloque «Conectado» del Cerebro del teléfono. */
export interface PhoneStatus {
  local: { status: "up" | "down"; model: string | null };
  cloud: { configured: boolean; provider: string | null; model: string | null };
  voice: "up" | "down";
  stt: "up" | "down";
  chat_route: ChatRoute | null;
  /** El equipo local, para el panel «Estado» del Kernel; `null` sin equipo local. */
  team: LocalTeam | null;
}

/** Cada cuánto se pide la salud del equipo mientras se ve: la misma cadencia que el escritorio. */
export const SYSTEM_HEALTH_POLL_MS = 5000;

export const SERVICE_LABEL: Record<ServiceState, string> = { up: "listo", down: "caído", checking: "…" };

/** El modo de ruteo en pocas letras: la barra es angosta. */
export const CHAT_ROUTE_SHORT: Record<ChatRoute, string> = {
  local_only: "sólo local",
  ask: "local, pregunta",
  cloud_always: "siempre nube",
};

const GIB = 1024 ** 3;

function decimal(value: number): string {
  return value.toFixed(1).replace(".", ",");
}

/** `18,4 / 32,0 GB`; `—` si falta cualquiera de los dos. */
export function usedOfTotal(used: number | null, total: number | null, perGb: number): string {
  if (used === null || total === null) return "—";
  return `${decimal(used / perGb)} / ${decimal(total / perGb)} GB`;
}

export function cpuValue(data: SystemHealth): string {
  return data.cpu_percent === null ? "—" : `${Math.round(data.cpu_percent)} %`;
}

export function ramValue(data: SystemHealth): string {
  return usedOfTotal(data.memory_used_bytes, data.memory_total_bytes, GIB);
}

export function gpuValue(data: SystemHealth): string {
  if (!data.gpu_name) return "sin GPU";
  const parts = [usedOfTotal(data.gpu_memory_used_mb, data.gpu_memory_total_mb, 1024)];
  if (data.gpu_temperature_c !== null) parts.push(`${Math.round(data.gpu_temperature_c)} °C`);
  return parts.join(" · ");
}

/** La nube: quién y con qué modelo, o «sin nube». */
export function cloudLine(cloud: { configured: boolean; provider?: string | null; backend?: string | null; model?: string | null } | null): {
  dot: "up" | "off";
  value: string;
} {
  if (!cloud?.configured) return { dot: "off", value: "sin nube" };
  const who = [cloud.provider ?? cloud.backend, cloud.model].filter(Boolean).join(" · ");
  return { dot: "up", value: who || "configurada" };
}

/** El modelo local: su nombre si contesta, si no cómo está. */
export function localValue(status: ServiceState, model: string | null): string {
  return status === "up" ? (model ? localModelName(model) : SERVICE_LABEL.up) : SERVICE_LABEL[status];
}

/** Una línea de «Conectado»: el color del punto y lo que dice. `off` es apagado, que no es una falla. */
export interface StatusLine {
  dot: ServiceState | "off";
  value: string;
}

/** El modelo local. Quien charla siempre con la nube no tiene por qué tener uno prendido. */
export function localLine(local: PhoneStatus["local"], route: ChatRoute | null): StatusLine {
  if (local.status === "down" && route === "cloud_always") return { dot: "off", value: "apagado" };
  return { dot: local.status, value: localValue(local.status, local.model) };
}

/** El oído de la PC: sin ningún modelo bajado, falta instalarlo. */
export function hearingLine(status: PhoneStatus["stt"], whisper: WhisperState | null): StatusLine {
  if (status === "down" && whisper && whisperMissing(whisper)) return { dot: "off", value: "sin instalar" };
  return { dot: status, value: SERVICE_LABEL[status] };
}

/** Sin nada elegido en el teléfono, el modelo de la PC: el de la nube si ahí contesta siempre la nube; si no, el local. */
export function modelOfPc(route: ChatRoute | null, catalog: BotModelCatalog): string {
  return (route === "cloud_always" ? catalog.cloud_default : null) ?? catalog.local.ref;
}

function base(options: BotsClientOptions): string {
  return typeof options.baseUrl === "function" ? options.baseUrl() : options.baseUrl;
}

export async function fetchPhoneStatus(options: BotsClientOptions): Promise<PhoneStatus> {
  const res = await options.fetch(`${base(options)}/v1/phone/status`, { headers: { ...(options.headers?.() ?? {}) } });
  if (!res.ok) throw await failure(res, "No se pudo leer el estado de la PC");
  return (await res.json()) as PhoneStatus;
}

export async function fetchSystemHealth(options: BotsClientOptions, signal?: AbortSignal): Promise<SystemHealth> {
  const res = await options.fetch(`${base(options)}/v1/system/health`, { headers: { ...(options.headers?.() ?? {}) }, signal });
  if (!res.ok) throw await failure(res, "No se pudo leer la salud de la PC");
  return (await res.json()) as SystemHealth;
}

/** Quién usa Daimon en la PC: lo que muestra el pie del panel del teléfono, como el del escritorio. */
export interface PhoneAccount {
  name: string;
  email: string;
}

/** La cuenta de la PC, o `null` si nadie entró (o el host es anterior a la ruta). */
export async function fetchPhoneAccount(options: BotsClientOptions): Promise<PhoneAccount | null> {
  const res = await options.fetch(`${base(options)}/v1/phone/account`, { headers: { ...(options.headers?.() ?? {}) } });
  // Un host sin la ruta todavía: el pie queda como antes, no es una falla para la persona.
  if (res.status === 404) return null;
  if (!res.ok) throw await failure(res, "No se pudo leer la cuenta de la PC");
  const body = (await res.json()) as { account?: PhoneAccount | null };
  return body.account ?? null;
}

/** La versión publicada más nueva que la `current` del móvil, o `null` si está al día. */
export async function fetchPhoneUpdate(options: BotsClientOptions, current: string): Promise<string | null> {
  const url = `${base(options)}/v1/phone/app-update?current=${encodeURIComponent(current)}`;
  const res = await options.fetch(url, { headers: { ...(options.headers?.() ?? {}) } });
  // Una PC con un Daimon anterior, o el servidor que atiende sin ella, no tienen la ruta.
  if (res.status === 404) return null;
  if (!res.ok) throw await failure(res, "No se pudo mirar si hay una versión nueva");
  return ((await res.json()) as { version?: string | null }).version ?? null;
}

/**
 * Un pase de un solo uso para abrir la interfaz de misMEM en el teléfono (`POST /v1/phone/mismem-pass`,
 * sólo en la puerta del teléfono): `path` se abre en la WebView y la puerta lo canjea por una cookie
 * corta que sólo sirve para leer misMEM. `null` si el host no lo da (en la vista web de desarrollo
 * no hay puerta).
 */
export async function fetchMismemPass(options: BotsClientOptions): Promise<{ pass: string; path: string } | null> {
  const res = await options.fetch(`${base(options)}/v1/phone/mismem-pass`, { method: "POST", headers: { ...(options.headers?.() ?? {}) } });
  if (res.status === 404) return null;
  if (!res.ok) throw await failure(res, "No se pudo abrir misMEM");
  return (await res.json()) as { pass: string; path: string };
}
