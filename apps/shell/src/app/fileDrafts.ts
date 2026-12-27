/** Lo que el editor tiene abierto sin guardar de un archivo. */
export interface FileDraft {
  /** El contenido tal como lo leyó (o guardó) el editor. */
  base: string;
  /** Lo que la persona escribió encima. */
  draft: string;
}

/** El origen de los archivos: su `readFile`, que es estable mientras el origen no cambie. */
export type DraftSource = (path: string) => Promise<string>;

/**
 * Los borradores sin guardar, por origen de archivos (el host o una carpeta
 * local: la clave es su `readFile`, estable por origen) y por ruta. Viven en
 * memoria, fuera del panel: elegir otro archivo, o cerrar y abrir el panel,
 * no los pierde — como los archivos sin guardar de VS Code. Antes, abrir otro
 * archivo pisaba lo escrito sin avisar.
 */
const drafts = new WeakMap<DraftSource, Map<string, FileDraft>>();

function scope(source: DraftSource): Map<string, FileDraft> {
  let byPath = drafts.get(source);
  if (!byPath) {
    byPath = new Map();
    drafts.set(source, byPath);
  }
  return byPath;
}

export function readDraft(source: DraftSource, path: string): FileDraft | null {
  return scope(source).get(path) ?? null;
}

/** Guarda lo escrito; si volvió a ser igual a lo leído, ya no hay borrador. */
export function writeDraft(source: DraftSource, path: string, value: FileDraft): void {
  if (value.draft === value.base) scope(source).delete(path);
  else scope(source).set(path, value);
}

export function dropDraft(source: DraftSource, path: string): void {
  scope(source).delete(path);
}

/** Cuántos otros archivos de ese origen tienen cambios sin guardar. */
export function countUnsaved(source: DraftSource, except: string | null): number {
  return [...scope(source).keys()].filter((path) => path !== except).length;
}
