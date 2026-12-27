import { Platform } from "react-native";
import * as SecureStore from "expo-secure-store";

import { fromBase64 } from "../relay/crypto";
import { relayFetch } from "../relay/transport";

/**
 * El teléfono conectado a la computadora: adónde le habla y con qué llave. Se consigue
 * escaneando el QR que muestra el escritorio (Bots → ícono de teléfono) y se guarda en el
 * almacén seguro del teléfono. La llave es de este teléfono: quitarlo en la computadora la anula.
 */
export interface Pairing {
  /** La puerta en la red de casa. Vacía si el QR sólo trajo el relevo. */
  url: string;
  token: string;
  deviceId: string;
  name: string;
  /** El relevo para cuando no está en casa (`https://relevo.daimon.soy`), el id de la PC y su llave pública. */
  relay?: string;
  pc?: string;
  pk?: string;
  /** El servidor que contesta las charlas con la PC apagada, si la PC tiene uno (`../relay/standby`). */
  standby?: Standby;
}

/** Otro Daimon en el mismo relevo, con la llave que le dio a este teléfono. */
export interface Standby {
  relay: string;
  pc: string;
  pk: string;
  token: string;
}

/** Lo que trae el QR. */
export interface PairingQr {
  url: string;
  code: string;
  relay?: string;
  pc?: string;
  pk?: string;
}

const KEY = "daimon.pairing";

/** En la vista web de desarrollo no hace falta: Metro reenvía al host de esta máquina. */
export const PAIRING_NEEDED = Platform.OS !== "web";

function homeUrl(raw: string): string | null {
  const url = new URL(raw);
  if (url.protocol !== "http:" && url.protocol !== "https:") return null;
  return raw.replace(/\/+$/, "");
}

/** El relevo del QR 2: sólo por https, con el id de la PC en hex y una llave de 32 bytes. */
function relayOf(data: Record<string, unknown>): { relay: string; pc: string; pk: string } | null {
  const { relay, pc, pk } = data;
  if (typeof relay !== "string" || typeof pc !== "string" || typeof pk !== "string") return null;
  if (new URL(relay).protocol !== "https:" || !/^[0-9a-f]{32}$/.test(pc) || fromBase64(pk).length !== 32) return null;
  return { relay: relay.replace(/\/+$/, ""), pc, pk };
}

/** El QR del escritorio: `daimon: 1` (la casa) o `daimon: 2` (además el relevo, y la casa si la PC está en un wifi). */
export function parsePairingQr(text: string): PairingQr | null {
  try {
    const data = JSON.parse(text) as Record<string, unknown>;
    if (typeof data.code !== "string" || !data.code) return null;
    if (data.daimon === 1) {
      const url = typeof data.url === "string" ? homeUrl(data.url) : null;
      return url ? { url, code: data.code } : null;
    }
    if (data.daimon !== 2) return null;
    const relay = relayOf(data);
    if (!relay) return null;
    const url = typeof data.url === "string" ? homeUrl(data.url) : "";
    if (url === null) return null;
    return { url, code: data.code, ...relay };
  } catch {
    return null;
  }
}

/**
 * El mismo texto del QR, pegado a mano: para conectar sin tener la pantalla de la computadora
 * delante (lejos de casa, por Tailscale). Un chat o un teclado pueden sumarle espacios o cambiar
 * las comillas por curvas.
 */
export function parsePastedPairing(text: string): PairingQr | null {
  return parsePairingQr(text.trim().replace(/[\u201c\u201d]/g, '"'));
}

export async function loadPairing(): Promise<Pairing | null> {
  if (!PAIRING_NEEDED) return null;
  const raw = await SecureStore.getItemAsync(KEY);
  if (!raw) return null;
  try {
    const value = JSON.parse(raw) as Pairing;
    return (value.url || value.relay) && value.token ? value : null;
  } catch {
    return null;
  }
}

export async function savePairing(pairing: Pairing): Promise<void> {
  await SecureStore.setItemAsync(KEY, JSON.stringify(pairing));
}

export async function clearPairing(): Promise<void> {
  await SecureStore.deleteItemAsync(KEY);
}

/** Cuánto se espera a la casa al canjear cuando hay relevo: una IP de casa desde afuera puede tardar en fallar. */
const HOME_PAIR_MS = 4000;

/** Sin relevo no hay a dónde más ir, pero tampoco se espera para siempre a una PC que no contesta. */
const ONLY_HOME_PAIR_MS = 15_000;

async function pairAtHome(qr: PairingQr, init: RequestInit): Promise<Response> {
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), qr.relay ? HOME_PAIR_MS : ONLY_HOME_PAIR_MS);
  try {
    return await fetch(`${qr.url}/v1/phone/pair`, { ...init, signal: abort.signal });
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Canjea el código del QR: en la puerta de casa si contesta, y si no (o si el QR no trajo la casa) por el relevo,
 * cifrado para la PC. El error trae el motivo para la persona.
 */
export async function redeemQr(qr: PairingQr, name: string): Promise<Pairing> {
  const init: RequestInit = {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ code: qr.code, name }),
  };
  const relay = qr.relay && qr.pc && qr.pk ? { relay: qr.relay, pc: qr.pc, pk: qr.pk } : null;
  let res: Response | null = null;
  if (qr.url) {
    try {
      res = await pairAtHome(qr, init);
    } catch {
      if (!relay) throw new Error("No llego a la computadora. ¿El teléfono está en el mismo wifi, o con Tailscale prendido?");
    }
  }
  if (!res && relay) {
    res = await relayFetch({ url: qr.url, token: "", deviceId: "", name: "", ...relay }, "/v1/phone/pair", init);
  }
  if (!res) throw new Error("No llego a la computadora.");
  const body = (await res.json().catch(() => ({}))) as {
    detail?: string;
    token?: string;
    device?: { id: string; name: string };
  };
  if (!res.ok || !body.token || !body.device) throw new Error(body.detail || `No se pudo conectar (HTTP ${res.status}).`);
  return { url: qr.url, token: body.token, deviceId: body.device.id, name: body.device.name, ...(relay ?? {}) };
}
