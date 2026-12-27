/**
 * El formato de una respuesta (el Markdown que escriben los modelos) partido en piezas, para quien
 * no tiene un navegador que lo pinte: el teléfono. El escritorio usa react-markdown; acá va sólo
 * lo que los modelos escriben de verdad en una charla: párrafos, títulos, listas, citas, bloques
 * de código, tablas, código en línea, negrita, cursiva y enlaces.
 *
 * Funciona con la respuesta a medio llegar: un bloque de código sin cerrar es código hasta el final.
 */

/** El énfasis va como marca y no como pieza: una negrita puede tener código adentro. */
export interface MarkupMarks {
  bold?: true;
  italic?: true;
}

export type MarkupInline =
  | ({ kind: "text" | "code"; text: string } & MarkupMarks)
  | ({ kind: "link"; text: string; href: string } & MarkupMarks);

export type MarkupBlock =
  | { kind: "paragraph" | "quote"; inlines: MarkupInline[] }
  | { kind: "heading"; level: 1 | 2 | 3; inlines: MarkupInline[] }
  | { kind: "code"; lang: string; text: string }
  | { kind: "list"; ordered: boolean; start: number; items: MarkupInline[][] }
  /** `right`: las columnas que van a la derecha (`---:`), casi siempre números. Cada fila trae las celdas del encabezado. */
  | { kind: "table"; right: boolean[]; head: MarkupInline[][]; rows: MarkupInline[][][] };

const FENCE = /^\s*(```|~~~)\s*([\w+#.-]*)\s*$/;
const HEADING = /^(#{1,6})\s+(.*)$/;
const BULLET = /^\s*[-*+]\s+(.*)$/;
const NUMBERED = /^\s*(\d{1,9})[.)]\s+(.*)$/;
const QUOTE = /^\s*>\s?(.*)$/;
const RULE = /^\s*([-*_])(\s*\1){2,}\s*$/;

/** El renglón de rayas debajo del encabezado de una tabla: `|---|:--:|---:|`. */
const TABLE_RULE = /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/;

function tableCells(line: string): string[] {
  return line
    .trim()
    .replace(/^\|/, "")
    .replace(/(?<!\\)\|$/, "")
    .split(/(?<!\\)\|/)
    .map((cell) => cell.trim().replace(/\\\|/g, "|"));
}

/** Una tabla empieza en un renglón con `|` y, debajo, el de rayas con las mismas columnas. */
function startsTable(line: string, next: string): boolean {
  return line.includes("|") && next.includes("|") && TABLE_RULE.test(next) && tableCells(line).length === tableCells(next).length;
}

/** Sólo se abren enlaces de la web: un `javascript:` o un archivo local escrito por el modelo, no. */
const SAFE_HREF = /^https?:\/\//i;

function startsBlock(line: string): boolean {
  return FENCE.test(line) || HEADING.test(line) || BULLET.test(line) || NUMBERED.test(line) || QUOTE.test(line);
}

export function parseMarkup(source: string): MarkupBlock[] {
  const lines = source.replace(/\r\n?/g, "\n").split("\n");
  const at = (n: number): string => lines[n] ?? "";
  const blocks: MarkupBlock[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = at(i);
    if (!line.trim() || RULE.test(line)) {
      i += 1;
      continue;
    }
    const fence = FENCE.exec(line);
    if (fence) {
      const marker = fence[1] ?? "```";
      const body: string[] = [];
      i += 1;
      while (i < lines.length && !at(i).trim().startsWith(marker)) body.push(at(i++));
      i += 1;
      blocks.push({ kind: "code", lang: fence[2] ?? "", text: body.join("\n") });
      continue;
    }
    const heading = HEADING.exec(line);
    if (heading) {
      const level = Math.min((heading[1] ?? "#").length, 3) as 1 | 2 | 3;
      blocks.push({ kind: "heading", level, inlines: parseInline((heading[2] ?? "").trim()) });
      i += 1;
      continue;
    }
    if (BULLET.test(line) || NUMBERED.test(line)) {
      const ordered = !BULLET.test(line);
      const pattern = ordered ? NUMBERED : BULLET;
      const start = ordered ? Number(NUMBERED.exec(line)?.[1] ?? 1) : 1;
      const items: MarkupInline[][] = [];
      while (i < lines.length && pattern.test(at(i))) {
        const match = pattern.exec(at(i));
        items.push(parseInline((ordered ? match?.[2] : match?.[1]) ?? ""));
        i += 1;
      }
      blocks.push({ kind: "list", ordered, start, items });
      continue;
    }
    if (QUOTE.test(line)) {
      const body: string[] = [];
      while (i < lines.length && QUOTE.test(at(i))) body.push(QUOTE.exec(at(i++))?.[1] ?? "");
      blocks.push({ kind: "quote", inlines: parseInline(body.join("\n")) });
      continue;
    }
    if (startsTable(line, at(i + 1))) {
      const head = tableCells(line);
      const right = tableCells(at(i + 1)).map((cell) => /^-+:$/.test(cell));
      const rows: MarkupInline[][][] = [];
      i += 2;
      while (i < lines.length && at(i).includes("|") && !startsBlock(at(i))) {
        const cells = tableCells(at(i++));
        rows.push(head.map((_, n) => parseInline(cells[n] ?? "")));
      }
      blocks.push({ kind: "table", right, head: head.map((cell) => parseInline(cell)), rows });
      continue;
    }
    // Un párrafo sigue hasta una línea vacía o algo que abre otro bloque. Los saltos de línea se
    // conservan: en una charla, un renglón nuevo del modelo es un renglón nuevo en la pantalla.
    const body: string[] = [line];
    i += 1;
    while (i < lines.length && at(i).trim() && !startsBlock(at(i)) && !RULE.test(at(i)) && !startsTable(at(i), at(i + 1))) body.push(at(i++));
    blocks.push({ kind: "paragraph", inlines: parseInline(body.join("\n")) });
  }
  return blocks;
}

// En orden de prioridad: el código en línea primero, porque adentro no vale ningún otro formato.
const INLINE =
  /`([^`\n]+)`|\*\*([^*\n]+?)\*\*|__([^_\n]+?)__|\*([^*\s][^*\n]*?)\*|(?<![\w])_([^_\s][^_\n]*?)_(?![\w])|\[([^\]\n]+)\]\(([^)\s]+)\)/g;

function sameMarks(a: MarkupMarks, b: MarkupMarks): boolean {
  return a.bold === b.bold && a.italic === b.italic;
}

export function parseInline(source: string, marks: MarkupMarks = {}): MarkupInline[] {
  const out: MarkupInline[] = [];
  const push = (piece: MarkupInline) => {
    const last = out[out.length - 1];
    if (piece.kind === "text" && last?.kind === "text" && sameMarks(last, piece)) last.text += piece.text;
    else if (piece.text) out.push(piece);
  };
  let cursor = 0;
  for (const match of source.matchAll(INLINE)) {
    const at = match.index ?? 0;
    push({ kind: "text", text: source.slice(cursor, at), ...marks });
    const [whole, code, bold, boldAlt, italic, italicAlt, linkText, href] = match;
    if (code !== undefined) push({ kind: "code", text: code, ...marks });
    else if (bold !== undefined || boldAlt !== undefined)
      parseInline(bold ?? boldAlt ?? "", { ...marks, bold: true }).forEach(push);
    else if (italic !== undefined || italicAlt !== undefined)
      parseInline(italic ?? italicAlt ?? "", { ...marks, italic: true }).forEach(push);
    else if (linkText !== undefined && href !== undefined && SAFE_HREF.test(href))
      push({ kind: "link", text: linkText, href, ...marks });
    else push({ kind: "text", text: linkText ?? whole, ...marks });
    cursor = at + whole.length;
  }
  push({ kind: "text", text: source.slice(cursor), ...marks });
  return out;
}
