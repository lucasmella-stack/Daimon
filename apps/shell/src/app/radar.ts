import type { RingtoneName } from './ringtones';

export type TagKind =
  | 'telefono'
  | 'harband'
  | 'llaves'
  | 'mochila'
  | 'mascota'
  | 'salud'
  | 'bici'
  | 'billetera'
  | 'otro';

/** Where a tracker comes from: a BLE iTag, the daimon phone, or a D-Hårband. */
export type TrackerSource = 'itag' | 'phone' | 'harband';

export type ConnectionStatus = 'connected' | 'connecting' | 'disconnected' | 'out-of-range';

export interface RadarTag {
  id: string;
  name: string;
  kind: TagKind;
  source: TrackerSource;
  /** 0-100; trackers report it on each sighting. */
  battery: number;
  /** Epoch ms of the last sighting. */
  lastSeenAt: number;
  /** Ringtone played when locating it or when the proximity alarm fires. */
  sound: RingtoneName;
  /** Meters of leeway before the leaving alarm fires. 0 disables it. */
  alertDistance: number;
  /** Sound the alarm the moment the tag drops connection. */
  alertOnDisconnect: boolean;
  /** Underlying Web Bluetooth device id (only for source 'itag'). */
  bleDeviceId?: string;
  connectionStatus: ConnectionStatus;
  /** Last RSSI in dBm, when advertisements are available. */
  rssi?: number;
}

export type TagPresence = 'cerca' | 'lejos' | 'sin-senal';

export const TAG_KINDS: Array<{ kind: TagKind; label: string; emoji: string }> = [
  { kind: 'telefono', label: 'Teléfono', emoji: '📱' },
  { kind: 'harband', label: 'D-Hårband', emoji: '⌚' },
  { kind: 'llaves', label: 'Llaves', emoji: '🔑' },
  { kind: 'mochila', label: 'Mochila', emoji: '🎒' },
  { kind: 'mascota', label: 'Mascota', emoji: '🐕' },
  { kind: 'salud', label: 'Salud', emoji: '🩺' },
  { kind: 'bici', label: 'Bici', emoji: '🚲' },
  { kind: 'billetera', label: 'Billetera', emoji: '👛' },
  { kind: 'otro', label: 'Otro', emoji: '📍' },
];

export function kindEmoji(kind: TagKind): string {
  return TAG_KINDS.find((k) => k.kind === kind)?.emoji ?? '📍';
}

/** Auto-pick a kind from free text, so naming "Inhalador asma" tags it as health. */
export function kindFromText(text: string): TagKind {
  const t = text.toLowerCase();
  if (/(tel[eé]fono|m[oó]vil|phone|celular|smartphone)/.test(t)) return 'telefono';
  if (/(h[aå]rband|harband|pulsera|wristband)/.test(t)) return 'harband';
  if (/(asma|inhalad|medic|salud|pastill|insulin)/.test(t)) return 'salud';
  if (/(llave|key|casa)/.test(t)) return 'llaves';
  if (/(perro|gato|mascota|pet|dog|cat)/.test(t)) return 'mascota';
  if (/(mochila|maleta|bolso|backpack)/.test(t)) return 'mochila';
  if (/(bici|moto|bike)/.test(t)) return 'bici';
  if (/(billetera|cartera|wallet)/.test(t)) return 'billetera';
  return 'otro';
}

const NEAR_MS = 5 * 60_000;
const FAR_MS = 60 * 60_000;

/** Sighting age → presence ring: ≤5min cerca, ≤1h lejos, después sin señal. */
export function presenceFor(tag: RadarTag, now: number): TagPresence {
  const age = now - tag.lastSeenAt;
  if (age <= NEAR_MS) return 'cerca';
  if (age <= FAR_MS) return 'lejos';
  return 'sin-senal';
}

interface CreateTagOptions {
  source?: TrackerSource;
  sound?: RingtoneName;
  alertDistance?: number;
  alertOnDisconnect?: boolean;
  bleDeviceId?: string;
}

export function createTag(
  name: string,
  kind: TagKind,
  now: number,
  options: CreateTagOptions = {},
): RadarTag {
  return {
    id: crypto.randomUUID(),
    name: name.trim(),
    kind,
    source: options.source ?? 'itag',
    battery: 100,
    lastSeenAt: now,
    sound: options.sound ?? 'Radar',
    alertDistance: options.alertDistance ?? 10,
    alertOnDisconnect: options.alertOnDisconnect ?? true,
    bleDeviceId: options.bleDeviceId,
    connectionStatus: 'disconnected',
  };
}

/** Deterministic angle (degrees) per tag so dots don't jump between renders. */
export function ringAngle(id: string): number {
  let hash = 0;
  for (let i = 0; i < id.length; i += 1) {
    hash = (hash * 31 + id.charCodeAt(i)) | 0;
  }
  return ((hash % 360) + 360) % 360;
}

/** Human label for the last sighting, in the radar's voice. */
export function lastSeenLabel(lastSeenAt: number, now: number): string {
  const age = Math.max(0, now - lastSeenAt);
  const minutes = Math.floor(age / 60_000);
  if (minutes < 1) return 'recién';
  if (minutes < 60) return `hace ${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `hace ${hours}h`;
  return `hace ${Math.floor(hours / 24)}d`;
}

// Log-distance path-loss model. txPower is the RSSI at 1m; n the environment
// factor (2 free space, 2.7-3.5 indoors). Good enough for "warmer/colder".
export const RSSI_AT_1M = -59;
export const PATH_LOSS_N = 2.2;

export function rssiToDistance(rssi: number, txPower = RSSI_AT_1M, n = PATH_LOSS_N): number {
  const meters = 10 ** ((txPower - rssi) / (10 * n));
  return Math.min(100, Math.max(0.1, Math.round(meters * 10) / 10));
}

export type ProximityTier = 'here' | 'very-close' | 'near' | 'warm' | 'cold';

export interface Proximity {
  tier: ProximityTier;
  label: string;
  /** 0.6-1.4 — how big to render the focus blip. */
  scale: number;
}

export function proximityFor(distance: number): Proximity {
  if (distance <= 1) return { tier: 'here', label: '¡Está aquí!', scale: 1.4 };
  if (distance <= 3) return { tier: 'very-close', label: '¡Muy cerca!', scale: 1.2 };
  if (distance <= 7) return { tier: 'near', label: 'Te estás acercando', scale: 1.0 };
  if (distance <= 15) return { tier: 'warm', label: 'Tibio…', scale: 0.82 };
  return { tier: 'cold', label: 'Frío — buscá cerca', scale: 0.66 };
}

export function distanceLabel(distance: number | null): string {
  if (distance == null) return '—';
  return `${distance.toFixed(1)} m`;
}

/** 0 (nothing/far) → 1 (right here). Drives the sweep detector's pitch/cadence. */
export function proximityScore(distance: number | null): number {
  if (distance == null) return 0;
  if (distance <= 1) return 1;
  if (distance >= 30) return 0;
  return 1 - (distance - 1) / 29;
}

/** Should the leaving-alarm fire? Distance breach OR a disconnect we care about. */
export function shouldAlarm(
  tag: Pick<RadarTag, 'alertDistance' | 'alertOnDisconnect'>,
  distance: number | null,
  connected: boolean,
): boolean {
  if (tag.alertOnDisconnect && !connected) return true;
  if (tag.alertDistance > 0 && distance != null && distance > tag.alertDistance) return true;
  return false;
}
