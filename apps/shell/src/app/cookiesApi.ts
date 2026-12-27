import { fetchJson, jsonHostHeaders } from './http';
import { LOCAL_HOST_BASE_URL } from '../voice/endpoints';

/**
 * Importar la sesión de tu navegador al de Daimon. El host lee las cookies de los dominios que
 * elegís y las guarda cifradas: acá sólo llegan dominios, cantidades y de qué navegador vinieron.
 */
const ENDPOINT = `${LOCAL_HOST_BASE_URL}/v1/browser/cookies`;

export interface BrowserProfile {
  id: string;
  browser: string;
  profile: string;
  label: string;
}

export interface ImportedDomain {
  domain: string;
  count: number;
  source: string;
  imported_at: string;
}

export interface CookiesStatus {
  locked: boolean;
  profiles: BrowserProfile[];
  imported: ImportedDomain[];
}

export interface ImportResult {
  imported: { domain: string; count: number }[];
  /** Las que el navegador guarda con el llavero del sistema: todavía no se pueden traer. */
  unreadable: number;
}

export const fetchCookies = (): Promise<CookiesStatus> =>
  fetchJson<CookiesStatus>(ENDPOINT, { fallbackError: 'No se pudieron leer las sesiones del navegador.' });

export const importCookies = (profile: string, domains: string[]): Promise<ImportResult> =>
  fetchJson<ImportResult>(ENDPOINT, {
    method: 'POST',
    headers: jsonHostHeaders(),
    body: JSON.stringify({ profile, domains }),
    fallbackError: 'No se pudo importar.',
  });

export const removeCookies = (domain: string): Promise<{ ok: true }> =>
  fetchJson(`${ENDPOINT}/${encodeURIComponent(domain)}`, { method: 'DELETE', fallbackError: 'No se pudo quitar.' });

export const resetCookies = (): Promise<{ ok: true }> =>
  fetchJson(ENDPOINT, { method: 'DELETE', fallbackError: 'No se pudo empezar de nuevo.' });

export function isCookiesStatus(value: unknown): value is CookiesStatus {
  return typeof value === 'object' && value !== null && Array.isArray((value as CookiesStatus).profiles);
}

/** Lo que escribió la persona («github.com, notion.so») como lista. */
export function splitDomains(text: string): string[] {
  return text
    .split(/[\s,;]+/)
    .map((d) => d.trim())
    .filter(Boolean);
}

/** Qué contarle a la persona después de importar: lo que entró, lo que no tenía sesión y lo que no se pudo leer. */
export function importSummary(answer: ImportResult): string {
  const traidos = answer.imported.filter((d) => d.count > 0).map((d) => d.domain);
  const vacios = answer.imported.filter((d) => d.count === 0).map((d) => d.domain);
  const partes = [traidos.length ? `Listo: ${traidos.join(', ')}.` : 'No había sesión de esos sitios en ese navegador.'];
  if (vacios.length && traidos.length) partes.push(`Sin sesión en: ${vacios.join(', ')}.`);
  if (answer.unreadable > 0) {
    partes.push(`${answer.unreadable} las guarda el llavero del sistema y todavía no se pueden traer.`);
  }
  return partes.join(' ');
}
