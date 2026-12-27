import { daimonKeyHeaders } from '../app/remote';
import { LOCAL_TTS_BASE_URL } from './endpoints.js';
import { getStringParam } from './params.js';
import type { VoiceProfile } from './types.js';

const DB_NAME = 'daimon-voice-packs';
const DB_VERSION = 1;
const STORE_NAME = 'custom-packs';

interface StoredVoicePack {
  id: string;
  profile: VoiceProfile;
  wavBlob: Blob;
  sourceName: string;
  createdAt: string;
}

export async function saveCustomVoicePack(
  profile: VoiceProfile,
  wavBlob: Blob,
  sourceName: string,
): Promise<void> {
  const db = await openVoicePackDb();
  await requestToPromise(
    db.transaction(STORE_NAME, 'readwrite').objectStore(STORE_NAME).put({
      id: profile.id,
      profile,
      wavBlob,
      sourceName,
      createdAt: new Date().toISOString(),
    } satisfies StoredVoicePack),
  );
  db.close();
}

export async function loadCustomVoiceProfiles(): Promise<VoiceProfile[]> {
  const db = await openVoicePackDb();
  const result = await requestToPromise(db.transaction(STORE_NAME).objectStore(STORE_NAME).getAll());
  db.close();

  return (result as unknown[])
    .filter(isStoredVoicePack)
    .map((pack) => pack.profile);
}

export function voicePackBlobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        resolve(reader.result);
        return;
      }
      reject(new Error('No se pudo leer la voz convertida.'));
    };
    reader.onerror = () => reject(new Error('No se pudo leer la voz convertida.'));
    reader.readAsDataURL(blob);
  });
}

export async function uploadVoicePackToLocalServer(
  profile: VoiceProfile,
  wavBlob: Blob,
): Promise<boolean> {
  // El endpoint del perfil manda; si falta, el resolver (no un localhost fijo,
  // que en el móvil apunta al propio teléfono).
  const endpoint = getStringParam(profile.params, 'endpoint') ?? LOCAL_TTS_BASE_URL;
  const response = await fetch(`${endpoint.replace(/\/$/, '')}/v1/voices/import`, {
    method: 'POST',
    // La clave compartida: el servidor de voz la pide para escribir si lo abrieron a la red.
    headers: { 'Content-Type': 'application/json', ...daimonKeyHeaders() },
    body: JSON.stringify({
      id: profile.voiceRef,
      label: profile.label,
      language: getStringParam(profile.params, 'language') ?? 'es',
      reference_audio_base64: await voicePackBlobToDataUrl(wavBlob),
    }),
  }).catch(() => null);

  return response?.ok ?? false;
}

function openVoicePackDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);

    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME, { keyPath: 'id' });
      }
    };

    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(new Error('No se pudo abrir el almacén local de voces.'));
  });
}

function requestToPromise<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(new Error('No se pudo completar la operación de voces.'));
  });
}

function isStoredVoicePack(value: unknown): value is StoredVoicePack {
  if (!value || typeof value !== 'object') return false;
  const pack = value as Partial<StoredVoicePack>;
  return (
    typeof pack.id === 'string' &&
    typeof pack.sourceName === 'string' &&
    typeof pack.createdAt === 'string' &&
    pack.wavBlob instanceof Blob &&
    isVoiceProfile(pack.profile)
  );
}

function isVoiceProfile(value: unknown): value is VoiceProfile {
  if (!value || typeof value !== 'object') return false;
  const profile = value as Partial<VoiceProfile>;
  return (
    typeof profile.id === 'string' &&
    typeof profile.label === 'string' &&
    typeof profile.voiceRef === 'string' &&
    (profile.providerId === 'browser' ||
      profile.providerId === 'elevenlabs' ||
      profile.providerId === 'local')
  );
}

/** Las voces que el servidor de voz puede usar ahora mismo, por su id. */
export async function listInstalledVoices(endpoint: string = LOCAL_TTS_BASE_URL): Promise<string[]> {
  const response = await fetch(`${endpoint.replace(/\/$/, '')}/v1/voices`, { headers: daimonKeyHeaders() });
  if (!response.ok) throw new Error(`voices ${response.status}`);
  const body = (await response.json()) as { voices?: { id?: unknown }[] };
  return (body.voices ?? []).map((item) => item.id).filter((id): id is string => typeof id === 'string');
}
