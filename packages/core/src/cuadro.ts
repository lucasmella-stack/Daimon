/**
 * El cuadro explicativo. El modelo escribe un bloque
 * ```cuadro con un JSON corto y el chat lo dibuja siempre igual de prolijo, también con el modelo local.
 * La lectura es una sola para el escritorio (`cuadro.tsx`) y el teléfono (`CuadroCard.tsx`):
 *
 *   {"titulo": "…", "tipo": "pasos" | "partes" | "barras",
 *    "items": [{"nombre": "…", "nota": "…", "valor": 3}],
 *    "definiciones": [{"termino": "…", "significado": "…"}]}
 *
 * Es salida de un modelo: sólo se leen esos campos, como texto, y un bloque que no cumple se muestra tal
 * cual, para que no se pierda lo que escribió.
 */

export type CuadroTipo = "pasos" | "partes" | "barras";

export interface CuadroItem {
  nombre: string;
  nota?: string;
  valor?: number;
}

export interface Cuadro {
  titulo: string;
  tipo: CuadroTipo;
  items: CuadroItem[];
  definiciones: { termino: string; significado: string }[];
}

export type CuadroPart =
  | { kind: "text"; text: string }
  | { kind: "cuadro"; data: Cuadro }
  | { kind: "roto"; raw: string }
  | { kind: "dibujando" };

const TIPOS: readonly CuadroTipo[] = ["pasos", "partes", "barras"];
const MAX_ITEMS = 8;
const MAX_DEFINICIONES = 6;

function text(value: unknown, max: number): string | null {
  if (typeof value !== "string") return null;
  const clean = value.trim();
  return clean && clean.length <= max ? clean : null;
}

/** El cuadro si el JSON cumple la forma; null si no. */
export function parseCuadro(raw: string): Cuadro | null {
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!value || typeof value !== "object") return null;
  const data = value as Record<string, unknown>;
  const titulo = text(data.titulo, 120);
  const tipo = TIPOS.find((candidate) => candidate === data.tipo);
  if (!titulo || !tipo || !Array.isArray(data.items)) return null;
  if (data.items.length === 0 || data.items.length > MAX_ITEMS) return null;
  const items: CuadroItem[] = [];
  for (const entry of data.items) {
    const item = (entry ?? {}) as Record<string, unknown>;
    const nombre = text(item.nombre, 60);
    if (!nombre) return null;
    const nota = text(item.nota, 140) ?? undefined;
    const valor = typeof item.valor === "number" && Number.isFinite(item.valor) && item.valor >= 0 ? item.valor : undefined;
    if (tipo === "barras" && valor === undefined) return null;
    items.push({ nombre, nota, valor });
  }
  const definiciones: Cuadro["definiciones"] = [];
  const rawDefs = Array.isArray(data.definiciones) ? data.definiciones.slice(0, MAX_DEFINICIONES) : [];
  for (const entry of rawDefs) {
    const def = (entry ?? {}) as Record<string, unknown>;
    const termino = text(def.termino, 60);
    const significado = text(def.significado, 240);
    if (termino && significado) definiciones.push({ termino, significado });
  }
  return { titulo, tipo, items, definiciones };
}

/**
 * El texto partido en prosa y cuadros, en orden. Un ```cuadro sin cerrar es uno que se está escribiendo.
 * El modelo local (19/12, 3 de 3) escribe el cuadro bien pero lo marca ```json: un bloque json con la forma
 * del cuadro también se dibuja; cualquier otro json queda como texto.
 */
export function splitCuadros(content: string): CuadroPart[] {
  const parts: CuadroPart[] = [];
  const fence = /```(cuadro|json)[ \t]*\n?/g;
  let index = 0;
  for (let open = fence.exec(content); open; open = fence.exec(content)) {
    const bodyStart = open.index + open[0].length;
    const end = content.indexOf("```", bodyStart);
    const isCuadro = open[1] === "cuadro";
    if (end === -1) {
      // Un json a medio escribir que ya empezó como un cuadro (así lo marca el modelo local) no se muestra crudo.
      if (!isCuadro && !/^\s*\{\s*"titulo"/.test(content.slice(bodyStart))) break;
      if (open.index > index) parts.push({ kind: "text", text: content.slice(index, open.index) });
      parts.push({ kind: "dibujando" });
      return parts;
    }
    const data = parseCuadro(content.slice(bodyStart, end).trim());
    fence.lastIndex = end + 3;
    if (!data && !isCuadro) continue;
    if (open.index > index) parts.push({ kind: "text", text: content.slice(index, open.index) });
    parts.push(data ? { kind: "cuadro", data } : { kind: "roto", raw: content.slice(open.index, end + 3) });
    index = end + 3;
  }
  if (index < content.length) parts.push({ kind: "text", text: content.slice(index) });
  return parts;
}

/** Barras que valen todas lo mismo no comparan nada (el modelo local las usó así, 19/12): van como partes. */
export function cuadroDibujo(data: Cuadro): CuadroTipo {
  const flat = data.tipo === "barras" && new Set(data.items.map((item) => item.valor)).size === 1;
  return flat ? "partes" : data.tipo;
}
