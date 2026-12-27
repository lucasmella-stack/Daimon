/**
 * Parseo del diff unificado que devuelve el host.
 *
 * Vive separado de la ventana que lo dibuja porque es la parte que se puede
 * testear sin DOM y sin red: el `git diff` real trae cabeceras, archivos
 * nuevos contra /dev/null, borrados, binarios y la marca de truncado que
 * agrega `worktree_diff` cuando el patch pasa los 2 MB.
 */

export type DiffLineKind = "add" | "del" | "ctx" | "meta";

export interface DiffLine {
  kind: DiffLineKind;
  text: string;
}

export interface DiffFile {
  /** Ruta nueva; para un borrado, la vieja. */
  path: string;
  status: "added" | "deleted" | "modified" | "binary";
  additions: number;
  deletions: number;
  lines: DiffLine[];
}

const TRUNCATED = "… diff truncado …";

interface Draft {
  oldPath: string;
  newPath: string;
  binary: boolean;
  deleted: boolean;
  added: boolean;
  lines: DiffLine[];
}

function emptyDraft(): Draft {
  return { oldPath: "", newPath: "", binary: false, deleted: false, added: false, lines: [] };
}

function finish(draft: Draft | null, out: DiffFile[]): void {
  if (!draft) return;
  // Un binario borrado no siempre trae línea `--- `; si falta, cae a la ruta
  // que ya capturó la cabecera `diff --git a/x b/x` (misma ruta en ambos lados).
  const path = draft.deleted ? draft.oldPath || draft.newPath : draft.newPath || draft.oldPath;
  if (!path) return;
  out.push({
    path,
    // Añadido/borrado pesa más que binario: un binario borrado sigue siendo "deleted".
    status: draft.added
      ? "added"
      : draft.deleted
        ? "deleted"
        : draft.binary
          ? "binary"
          : "modified",
    additions: draft.lines.filter((line) => line.kind === "add").length,
    deletions: draft.lines.filter((line) => line.kind === "del").length,
    lines: draft.binary ? [] : draft.lines,
  });
}

/** Nombre del archivo a partir de la ruta con prefijo `a/` o `b/` de git. */
function stripPrefix(raw: string): string {
  const clean = raw.trim();
  if (clean === "/dev/null") return "";
  return clean.replace(/^[ab]\//, "");
}

/** Clasifica una línea de contenido del hunk (+/-/\/contexto) y la agrega al draft. */
function pushHunkLine(draft: Draft, line: string): void {
  if (draft.lines.length === 0) return; // index/mode y demás cabeceras
  // `worktree_diff` arma el patch con `"\n".join(sections)` (ver
  // git_workflow.py) para pegar el diff de `base..HEAD` con el de `HEAD`, y
  // eso deja una línea vacía entre secciones. Una línea de hunk real nunca es
  // string vacío: hasta un renglón en blanco del archivo trae el espacio
  // marcador de contexto (" "). Por eso "" es siempre ese separador y hay
  // que descartarla en vez de dibujarla como fila fantasma.
  if (line === "") return;
  if (line.startsWith("+")) draft.lines.push({ kind: "add", text: line });
  else if (line.startsWith("-")) draft.lines.push({ kind: "del", text: line });
  else if (line.startsWith("\\")) draft.lines.push({ kind: "meta", text: line });
  else draft.lines.push({ kind: "ctx", text: line });
}

/**
 * Fusiona por ruta los archivos que aparecen más de una vez en el patch.
 *
 * `worktree_diff` concatena a propósito dos secciones (`base..HEAD` y
 * `HEAD`): si el agente commiteó dentro de su worktree y siguió editando, el
 * mismo archivo aparece en las dos. Sin esto React ve dos elementos con la
 * misma key y el panel muestra los contadores partidos (+1 dos veces en vez
 * del neto +2) en la superficie que se supone que autoriza integrar.
 */
function mergeByPath(files: DiffFile[]): DiffFile[] {
  const order: string[] = [];
  const merged = new Map<string, DiffFile>();
  for (const file of files) {
    const existing = merged.get(file.path);
    if (!existing) {
      order.push(file.path);
      merged.set(file.path, { ...file, lines: [...file.lines] });
      continue;
    }
    existing.status = file.status; // Gana el último status visto.
    existing.additions += file.additions;
    existing.deletions += file.deletions;
    existing.lines.push(...file.lines);
  }
  return order.map((path) => merged.get(path)!);
}

export function parseUnifiedDiff(patch: string): DiffFile[] {
  const files: DiffFile[] = [];
  let draft: Draft | null = null;
  for (const line of patch.split("\n")) {
    if (line.startsWith("diff --git ")) {
      finish(draft, files);
      draft = emptyDraft();
      const [, right] = line.slice("diff --git ".length).split(" b/");
      if (right) draft.newPath = right.trim();
      continue;
    }
    if (line.trim() === TRUNCATED) {
      finish(draft, files);
      draft = null;
      files.push({ path: TRUNCATED, status: "binary", additions: 0, deletions: 0, lines: [] });
      continue;
    }
    if (!draft) continue;
    if (line.startsWith("GIT binary patch") || line.startsWith("Binary files ")) {
      draft.binary = true;
      continue;
    }
    if (line.startsWith("new file mode")) {
      draft.added = true;
      continue;
    }
    if (line.startsWith("deleted file mode")) {
      draft.deleted = true;
      continue;
    }
    if (line.startsWith("--- ")) {
      draft.oldPath = stripPrefix(line.slice(4));
      continue;
    }
    if (line.startsWith("+++ ")) {
      const parsed = stripPrefix(line.slice(4));
      if (parsed) draft.newPath = parsed;
      else draft.deleted = true;
      continue;
    }
    if (line.startsWith("@@")) {
      draft.lines.push({ kind: "meta", text: line });
      continue;
    }
    pushHunkLine(draft, line);
  }
  finish(draft, files);
  return mergeByPath(files);
}
