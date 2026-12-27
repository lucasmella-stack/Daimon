/**
 * Audio Cache — Linux-scheduler-style optimization for Daimon voice.
 *
 * Caches synthesized PCM audio in IndexedDB so frequently spoken phrases
 * (greetings, confirmations, etc.) play back instantly without hitting
 * the XTTS voice server again.
 *
 * Usage:
 *   const cached = await audioCacheGet("Hola Lucas");
 *   if (cached) { playPcmDirect(cached); }
 *   else { synthesize(), then audioCachePut(text, pcmBlob); }
 */

const DB_NAME = 'daimon-audio-cache';
const DB_VERSION = 1;
const STORE_NAME = 'cached-audio';

export interface CachedAudioEntry {
  /** Normalized text key */
  text: string;
  /** Raw PCM int16 mono blob */
  pcmBlob: Blob;
  /** Sample rate used to generate */
  sampleRate: number;
  /** Voice profile id used */
  voiceId: string;
  /** Timestamp of creation */
  createdAt: number;
  /** Size in bytes */
  sizeBytes: number;
}

export interface CachedPhrase {
  text: string;
  voiceId: string;
  sampleRate: number;
  createdAt: number;
  sizeBytes: number;
}

function normalizeKey(text: string): string {
  return text.replace(/\s+/g, ' ').trim().toLowerCase();
}

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME, { keyPath: 'text' });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

/** Retrieve cached PCM audio for a given text phrase. */
export async function audioCacheGet(
  text: string,
  voiceId: string,
): Promise<{ pcmBlob: Blob; sampleRate: number } | null> {
  try {
    const db = await openDb();
    const key = `${voiceId}::${normalizeKey(text)}`;
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const store = tx.objectStore(STORE_NAME);
      const req = store.get(key);
      req.onsuccess = () => {
        const entry = req.result as CachedAudioEntry | undefined;
        resolve(entry ? { pcmBlob: entry.pcmBlob, sampleRate: entry.sampleRate } : null);
      };
      req.onerror = () => reject(req.error);
    });
  } catch {
    return null;
  }
}

/** Store synthesized PCM audio for a given text phrase. */
export async function audioCachePut(
  text: string,
  voiceId: string,
  pcmBlob: Blob,
  sampleRate: number,
): Promise<void> {
  try {
    const db = await openDb();
    const key = `${voiceId}::${normalizeKey(text)}`;
    const entry: CachedAudioEntry = {
      text: key,
      pcmBlob,
      sampleRate,
      voiceId,
      createdAt: Date.now(),
      sizeBytes: pcmBlob.size,
    };
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      store.put(entry);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch {
    // silently fail — cache is optional optimization
  }
}

/** Delete a specific cached phrase. */
export async function audioCacheDelete(text: string, voiceId: string): Promise<void> {
  try {
    const db = await openDb();
    const key = `${voiceId}::${normalizeKey(text)}`;
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      store.delete(key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch {
    // silently fail
  }
}

/** List all cached phrases (metadata only, no blobs). */
export async function audioCacheList(): Promise<CachedPhrase[]> {
  try {
    const db = await openDb();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const store = tx.objectStore(STORE_NAME);
      const req = store.getAll();
      req.onsuccess = () => {
        const entries = (req.result as CachedAudioEntry[]) || [];
        resolve(
          entries.map((e) => ({
            text: e.text.replace(/^[^:]*::/, ''), // strip voiceId prefix from key
            voiceId: e.voiceId,
            sampleRate: e.sampleRate,
            createdAt: e.createdAt,
            sizeBytes: e.sizeBytes,
          })),
        );
      };
      req.onerror = () => reject(req.error);
    });
  } catch {
    return [];
  }
}

/** Get total cache size in bytes. */
export async function audioCacheTotalSize(): Promise<number> {
  const entries = await audioCacheList();
  return entries.reduce((acc, e) => acc + e.sizeBytes, 0);
}

/** Clear all cached audio. */
export async function audioCacheClear(): Promise<void> {
  try {
    const db = await openDb();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      store.clear();
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch {
    // silently fail
  }
}
