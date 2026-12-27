import { hostHeaders } from "./http";
import { LOCAL_HOST_BASE_URL } from "../voice/endpoints";

/**
 * Emparejar el teléfono, desde la computadora: pedir el QR, ver los teléfonos y quitarlos.
 * El teléfono no pasa por acá: entra por su puerta (`services/host/daimon_host/phone/door.py`).
 */
export interface PairedPhone {
  id: string;
  name: string;
  created_at: string;
  last_seen_at: string;
}

/** Lo que la computadora le deja hacer al teléfono por su puerta (`PhoneStore.permissions` del host). */
export interface PhonePermissions {
  /** Abrir la consola de una sesión de Código. */
  terminal: boolean;
  /** Cambiar la política, el Proactivo, los puestos del Equipo y la conexión activa (verlos, siempre). */
  team: boolean;
  /** Días sin usarse tras los que vence la llave del teléfono; 0 es nunca. */
  idle_days: 0 | 7 | 30 | 90;
}

export interface PhoneStatus {
  /** La puerta del teléfono está prendida (`DAIMON_PHONE_DOOR=1`). */
  enabled: boolean;
  /** Adónde le habla el teléfono; `null` si la computadora no está en una red. */
  url: string | null;
  devices: PairedPhone[];
  /** Un host anterior no lo manda. */
  permissions?: PhonePermissions;
}

export interface PairingCode {
  url: string | null;
  expires_at: string;
  /** Lo que va adentro del QR (versión, dirección y el código de un uso). */
  qr: string;
}

async function reason(res: Response, fallback: string): Promise<Error> {
  try {
    const body = (await res.json()) as { detail?: unknown };
    if (typeof body.detail === "string" && body.detail) return new Error(body.detail);
  } catch {
    // Sin cuerpo JSON: queda el mensaje de respaldo.
  }
  return new Error(fallback);
}

export async function fetchPhoneStatus(): Promise<PhoneStatus> {
  const res = await fetch(`${LOCAL_HOST_BASE_URL}/v1/phone`, { headers: hostHeaders() });
  if (!res.ok) throw await reason(res, "No pude leer los teléfonos.");
  return (await res.json()) as PhoneStatus;
}

export async function newPairingCode(): Promise<PairingCode> {
  const res = await fetch(`${LOCAL_HOST_BASE_URL}/v1/phone/pairing-code`, { method: "POST", headers: hostHeaders() });
  if (!res.ok) throw await reason(res, "No pude armar el código.");
  return (await res.json()) as PairingCode;
}

export async function removePhone(id: string): Promise<void> {
  const res = await fetch(`${LOCAL_HOST_BASE_URL}/v1/phone/devices/${encodeURIComponent(id)}`, {
    method: "DELETE",
    headers: hostHeaders(),
  });
  if (!res.ok) throw await reason(res, "No pude quitar el teléfono.");
}

export async function savePhonePermissions(changes: Partial<PhonePermissions>): Promise<PhonePermissions> {
  const res = await fetch(`${LOCAL_HOST_BASE_URL}/v1/phone/permissions`, {
    method: "PUT",
    headers: { ...hostHeaders(), "Content-Type": "application/json" },
    body: JSON.stringify(changes),
  });
  if (!res.ok) throw await reason(res, "No pude guardar lo que puede hacer el teléfono.");
  return (await res.json()) as PhonePermissions;
}
