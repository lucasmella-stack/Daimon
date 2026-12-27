/**
 * «Contanos qué pasó»: el reporte que la persona manda desde la llavecita, igual en el escritorio y en el teléfono.
 *
 * Sale sólo lo que la persona escribió, la versión y el sistema: nunca chats, archivos, claves ni registros. Se
 * publica como issue, así que lo que parece privado se tapa ANTES de mostrarlo: se ve lo mismo que se manda.
 */

export const REPORT_REPO = "lucasmella-stack/Daimon";
export const REPORT_ENDPOINT = "https://daimon.soy/api/reporte";
export const REPORT_MIN_CHARS = 10;
export const REPORT_MAX_CHARS = 4000;
const SEND_TIMEOUT_MS = 15_000;
/** GitHub corta las direcciones largas: el issue prellenado lleva hasta acá. */
const MAX_LINK_TEXT = 1500;

export type ReportKind = "falla" | "idea";
export type ReportApp = "escritorio" | "móvil";

export interface Report {
  kind: ReportKind;
  text: string;
  app: ReportApp;
  version: string;
  system: string;
}

export type ReportResult =
  | { ok: true; url: string | null }
  | { ok: false; reason: string };

const HIDDEN = "[tapado]";
const PRIVATE: [RegExp, string][] = [
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g, HIDDEN],
  [/\b(?:sk|pk|rk)[-_][A-Za-z0-9_-]{16,}/g, HIDDEN],
  [/\b(?:gh[pousr]_|github_pat_|glpat-|hf_|xox[abposr]-|AIza|AKIA|GOCSPX-|ya29\.)[A-Za-z0-9_.-]{12,}/g, HIDDEN],
  [/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}(?:\.[A-Za-z0-9_-]*)?/g, HIDDEN],
  [/([\w-]{0,40}(?:bearer|api[_-]?key|token|password|passwd|secret|contraseña|clave))(["']?\s*[:=]\s*["']?|\s+)(?=[^\s"']*\d)[^\s"',;]{8,}/gi, `$1$2${HIDDEN}`],
  // Sin números, sólo pegada a su nombre y larga: «el token: necesario» no es una clave.
  [/([\w-]{0,40}(?:bearer|api[_-]?key|token|secret|clave))(["']?\s*[:=]\s*["']?)[A-Za-z0-9_./+-]{12,}/gi, `$1$2${HIDDEN}`],
  [/\b(password|passwd|contraseña)(["']?\s*[:=]\s*["']?)[^\s"',;]+/gi, `$1$2${HIDDEN}`],
  [/[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9-]{1,63}(?:\.[A-Za-z0-9-]{1,63})*\.[A-Za-z]{2,24}/g, "[correo]"],
  [/(\/(?:home|Users)\/)[^/\s"']+/g, "$1…"],
  [/([A-Za-z]:\\Users\\)[^\\\s"']+/gi, "$1…"],
];

/** Tapa claves, correos y el nombre de usuario de las rutas. */
export function hidePrivate(text: string): string {
  return PRIVATE.reduce((clean, [pattern, replacement]) => clean.replace(pattern, replacement), text);
}

export function prepareReport(report: Report): Report {
  return {
    ...report,
    text: hidePrivate(report.text).trim().slice(0, REPORT_MAX_CHARS),
    version: report.version.trim().slice(0, 40),
    system: report.system.trim().slice(0, 60),
  };
}

export const canSendReport = (text: string): boolean => text.trim().length >= REPORT_MIN_CHARS;

/** Lo que va además del texto, en una línea: «Escritorio 0.1.1-beta.1 · Linux». */
export function reportDetails({ app, version, system }: Pick<Report, "app" | "version" | "system">): string {
  const name = app === "móvil" ? "Móvil" : "Escritorio";
  return [[name, version].filter(Boolean).join(" "), system].filter(Boolean).join(" · ");
}

/** El sistema, del `userAgent`: sólo el nombre, sin modelo ni versión. */
export function systemName(userAgent: string): string {
  if (/android/i.test(userAgent)) return "Android";
  if (/iphone|ipad/i.test(userAgent)) return "iOS";
  if (/windows/i.test(userAgent)) return "Windows";
  if (/mac os/i.test(userAgent)) return "macOS";
  return /linux/i.test(userAgent) ? "Linux" : "";
}

/** El mismo reporte como issue prellenado: la salida cuando el servicio no contesta. Pide cuenta de GitHub. */
export function reportIssueUrl(report: Report): string {
  const clean = prepareReport(report);
  const firstLine = clean.text.split("\n")[0]!.trim();
  const params = new URLSearchParams({
    title: firstLine.length > 80 ? `${firstLine.slice(0, 79)}…` : firstLine,
    body: `${clean.text.length > MAX_LINK_TEXT ? `${clean.text.slice(0, MAX_LINK_TEXT)}\n\n[No entró entero: pegá acá el resto.]` : clean.text}\n\n---\n${reportDetails(clean)}`,
    labels: clean.kind === "idea" ? "idea" : "falla",
  });
  return `https://github.com/${REPORT_REPO}/issues/new?${params.toString()}`;
}

type Fetcher = (url: string, init: RequestInit) => Promise<Response>;

const REASONS: Record<string, string> = {
  muchos: "Mandaste varios seguidos. Probá de nuevo en un rato.",
  formato: "No se pudo leer el reporte. Probá con un texto más corto.",
};

/** Manda el reporte. Nunca tira: el motivo vuelve en palabras. */
export async function sendReport(report: Report, fetcher: Fetcher = fetch): Promise<ReportResult> {
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), SEND_TIMEOUT_MS);
  try {
    const response = await fetcher(REPORT_ENDPOINT, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(prepareReport(report)),
      signal: abort.signal,
    });
    const answer = (await response.json().catch(() => null)) as { ok?: boolean; url?: unknown; error?: string } | null;
    if (response.ok && answer?.ok === true) {
      const url = typeof answer.url === "string" && answer.url.startsWith(`https://github.com/${REPORT_REPO}/`) ? answer.url : null;
      return { ok: true, url };
    }
    const reason = answer?.error ? REASONS[answer.error] : undefined;
    return { ok: false, reason: reason ?? "No se pudo mandar ahora." };
  } catch {
    return { ok: false, reason: "No hay conexión para mandarlo." };
  } finally {
    clearTimeout(timer);
  }
}

/** Lo que explica el «?» de la llavecita: qué queda público y, si algo se tapó, cómo sale. */
export function reportHelp(report: Report): string {
  const shown = prepareReport(report);
  const base = `Queda público en GitHub, con: ${reportDetails(shown)}. Tus charlas y archivos no se mandan.`;
  return shown.text === report.text.trim() ? base : `${base} Tapamos lo que parecía privado. Sale así: «${shown.text}»`;
}
