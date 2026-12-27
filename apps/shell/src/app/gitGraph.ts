/**
 * El grafo de commits al estilo de VS Code: cada rama corre por su carril, con
 * su color, y las bifurcaciones y merges se dibujan como curvas entre carriles.
 *
 * Dos partes puras, sin React, para poder probarlas sin DOM:
 * `parseGraphLog` lee `git log --all --topo-order` y `layoutGraph` asigna a
 * cada commit un carril y a cada fila los tramos que la cruzan.
 */

/**
 * Formato que pide `useGitRepo`. Los campos se separan con `%x1f` (el separador
 * de unidad de ASCII), no con `|`: el autor es texto libre y un `|` en el nombre
 * corría todos los campos siguientes. `%D` son las refs sin los paréntesis de `%d`.
 */
export const GRAPH_LOG_FORMAT = '%h%x1f%p%x1f%an%x1f%ar%x1f%D%x1f%s';
const FIELD_SEP = '\x1f';

export interface GraphCommit {
  hash: string;
  /** Padres abreviados; vacío en la raíz, dos o más en un merge. */
  parents: string[];
  author: string;
  /** Fecha relativa, tal cual la da git ("hace 2 horas"). */
  date: string;
  /** Ramas, remotas y tags que apuntan acá, sin el `HEAD ->`. */
  refs: string[];
  /** Si es el commit donde está parado HEAD. */
  head: boolean;
  subject: string;
}

/** Un tramo de línea dentro de una media fila: de un carril a otro. */
export interface GraphEdge {
  from: number;
  to: number;
  /** Índice de color: el del carril al que pertenece la línea. */
  color: number;
}

export interface GraphRow {
  commit: GraphCommit;
  /** Carril del punto del commit. */
  lane: number;
  /** Tramos de la mitad de arriba: del borde superior al punto (o de largo). */
  top: GraphEdge[];
  /** Tramos de la mitad de abajo: del punto (o de largo) al borde inferior. */
  bottom: GraphEdge[];
  /** Carriles que ocupa esta fila, para el ancho del dibujo. */
  width: number;
}

export function parseGraphLog(stdout: string): GraphCommit[] {
  const commits: GraphCommit[] = [];
  for (const raw of stdout.split('\n')) {
    const line = raw.trim();
    if (!line) continue;
    const [hash, parents, author, date, decorations, ...rest] = line.split(FIELD_SEP);
    if (!hash || rest.length === 0) continue;
    const decorated = (decorations ?? '').split(',').map((r) => r.trim());
    commits.push({
      hash: hash.trim(),
      parents: (parents ?? '').split(' ').map((p) => p.trim()).filter(Boolean),
      author: (author ?? '').trim(),
      date: (date ?? '').trim(),
      refs: decorated.map((r) => r.replace(/^HEAD\s*->\s*/, '')).filter((r) => r && r !== 'HEAD'),
      head: decorated.some((r) => r === 'HEAD' || r.startsWith('HEAD ->')),
      subject: rest.join(FIELD_SEP).trim(),
    });
  }
  return commits;
}

/** Primer carril libre, o uno nuevo al final. */
function freeLane(lanes: (string | null)[]): number {
  const index = lanes.indexOf(null);
  return index === -1 ? lanes.length : index;
}

function trimmed(lanes: (string | null)[]): (string | null)[] {
  const out = [...lanes];
  while (out.length > 0 && out[out.length - 1] === null) out.pop();
  return out;
}

/**
 * Asigna carriles recorriendo los commits de más nuevo a más viejo.
 *
 * `lanes[i]` es el commit que el carril i está esperando. Un commit ocupa el
 * primer carril que lo espera; si otros carriles también lo esperaban, esas
 * ramas convergen acá. Después, el carril queda esperando a su primer padre,
 * y cada padre extra (un merge) abre o reusa otro carril. Los carriles no se
 * reacomodan: una línea que no toca la fila pasa derecho, como en VS Code.
 */
export function layoutGraph(commits: GraphCommit[]): GraphRow[] {
  let lanes: (string | null)[] = [];
  return commits.map((commit) => {
    const before = trimmed(lanes);
    let lane = before.indexOf(commit.hash);
    if (lane === -1) lane = freeLane(before);

    const top: GraphEdge[] = [];
    before.forEach((waiting, j) => {
      if (waiting === null) return;
      if (waiting === commit.hash) top.push({ from: j, to: lane, color: j });
      else top.push({ from: j, to: j, color: j });
    });

    const next = [...before];
    before.forEach((waiting, j) => {
      if (waiting === commit.hash) next[j] = null;
    });
    const fromNode = new Set<number>();
    const [first, ...others] = commit.parents;
    next[lane] = first ?? null;
    if (first) fromNode.add(lane);
    for (const parent of others) {
      let target = next.indexOf(parent);
      if (target === -1) {
        target = freeLane(next);
        next[target] = parent;
      }
      fromNode.add(target);
    }
    lanes = next;

    const after = trimmed(next);
    const bottom: GraphEdge[] = [];
    after.forEach((waiting, k) => {
      if (waiting === null) return;
      bottom.push(fromNode.has(k) ? { from: lane, to: k, color: k } : { from: k, to: k, color: k });
    });

    return { commit, lane, top, bottom, width: Math.max(before.length, after.length, lane + 1) };
  });
}

export type RefKind = 'local' | 'remote' | 'tag';

const KIND_ORDER: Record<RefKind, number> = { local: 0, tag: 1, remote: 2 };

/**
 * Local o remota no se deduce de la barra: acá las ramas locales se llaman
 * `feat/...` o `fix/...`. Se compara contra la lista real de `git branch`.
 */
/** Lo que se lee en el chip: un tag se ve como `v1`, no como `tag: v1`. */
export function refLabel(ref: string): string {
  return ref.replace(/^tag:\s*/, '');
}

export function refKind(ref: string, localBranches: ReadonlySet<string>): RefKind {
  if (ref.startsWith('tag:')) return 'tag';
  return localBranches.has(ref) ? 'local' : 'remote';
}

/**
 * Las refs de un commit en el orden en que importan, sin ruido: `origin/HEAD`
 * no dice nada, y `origin/x` al lado de `x` en el mismo commit es la misma
 * información dos veces (VS Code tampoco las repite).
 */
export function visibleRefs(refs: string[], locals: ReadonlySet<string>, current: string) {
  const here = new Set(refs);
  return refs
    .filter((ref) => ref !== 'origin/HEAD')
    .filter((ref) => !(ref.includes('/') && !locals.has(ref) && here.has(ref.slice(ref.indexOf('/') + 1))))
    .map((ref) => ({ ref, kind: refKind(ref, locals) }))
    .sort((a, b) =>
      (a.ref === current ? -1 : 0) - (b.ref === current ? -1 : 0) || KIND_ORDER[a.kind] - KIND_ORDER[b.kind],
    );
}

/** Un archivo que tocó un commit, con la letra de `--name-status` (M, A, D, R, C, T). */
export interface CommitFile {
  code: string;
  path: string;
}

/**
 * El comando que lista los archivos de un commit. `--root` cubre el primer
 * commit (no tiene padre) y `-m --first-parent` hace que un merge muestre lo
 * que trajo, en vez de nada. El hash se valida: va pegado al comando.
 */
export function commitFilesCommand(hash: string): string {
  if (!/^[0-9a-f]{4,40}$/i.test(hash)) throw new Error(`hash de commit inválido: ${hash}`);
  return `git diff-tree --no-commit-id --name-status -r --root -m --first-parent ${hash}`;
}

/** Lee `--name-status`: `M\tpath`, y en renombres `R100\tviejo\tnuevo` (vale el nuevo). */
export function parseCommitFiles(stdout: string): CommitFile[] {
  const files: CommitFile[] = [];
  for (const raw of stdout.split('\n')) {
    const [status, ...paths] = raw.trim().split('\t');
    const path = paths[paths.length - 1];
    if (!status || !path) continue;
    files.push({ code: status.charAt(0), path });
  }
  return files;
}

/** Geometría del grafo: ancho de un carril y margen, en px. */
export const LANE_W = 14;
export const PAD = 8;

export const laneX = (lane: number) => PAD + lane * LANE_W;

/** Una curva de un carril a otro con tangentes verticales, como las de VS Code. */
export function edgePath(edge: GraphEdge, y1: number, y2: number): string {
  const x1 = laneX(edge.from);
  const x2 = laneX(edge.to);
  if (x1 === x2) return `M${x1} ${y1}V${y2}`;
  const mid = (y1 + y2) / 2;
  return `M${x1} ${y1}C${x1} ${mid} ${x2} ${mid} ${x2} ${y2}`;
}

/** Los carriles que siguen de largo entre esta fila y la siguiente. */
export function passingLanes(row: GraphRow): { lane: number; color: number }[] {
  const seen = new Map<number, number>();
  for (const edge of row.bottom) if (!seen.has(edge.to)) seen.set(edge.to, edge.color);
  return [...seen].map(([lane, color]) => ({ lane, color }));
}
