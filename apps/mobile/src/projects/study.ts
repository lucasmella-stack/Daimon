import type { StudyKind, StudyOutlineNode } from "@daimon/core";

/** Lo que arma Estudio, en el orden del menú del escritorio. */
export const STUDY_KINDS: StudyKind[] = ["summary", "outline", "quiz"];
export const KIND_LABEL: Record<StudyKind, string> = {
  summary: "Resumen",
  outline: "Esquema",
  quiz: "Cuestionario",
};

/** El documento elegido: el mismo mientras siga en el proyecto; si se quitó, el primero. */
export function chosenSourceId(sources: { id: string }[], current: string): string {
  return sources.some((source) => source.id === current) ? current : (sources[0]?.id ?? "");
}

/** El cuadro dice qué se va a armar y de qué: lo elegido en el `+` no necesita otra fila. Corto, que entre en un renglón. */
export function studyPlaceholder(kind: StudyKind, documentName: string | undefined): string {
  return documentName ? `${KIND_LABEL[kind]} de ${documentName}` : "Agregá documentos para estudiar";
}

/** Contestada una pregunta: la correcta se marca siempre, y la elegida si no era. */
export function optionVerdict(picked: number | null, index: number, answer: number): "right" | "wrong" | null {
  if (picked === null) return null;
  if (index === answer) return "right";
  return picked === index ? "wrong" : null;
}

/** El esquema anidado, en renglones con su sangría (una lista plana se dibuja sin recursión). */
export function outlineRows(nodes: StudyOutlineNode[], depth = 0): { title: string; depth: number }[] {
  return nodes.flatMap((node) => [{ title: node.title, depth }, ...outlineRows(node.children, depth + 1)]);
}

/**
 * Cada pedido lleva un número: lo que llega de uno viejo (salió otro, o se cerró el proyecto) se
 * descarta en vez de caer en la pila de lo que se está viendo.
 */
export class StudyRequests {
  private last = 0;

  start(): number {
    this.last += 1;
    return this.last;
  }

  drop(): void {
    this.last += 1;
  }

  current(request: number): boolean {
    return request === this.last;
  }
}
