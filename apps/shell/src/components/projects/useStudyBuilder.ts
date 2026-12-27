import { useEffect, useLayoutEffect, useRef, useState } from "react";

import { studyProjectSource, type ProjectSource, type StudyKind, type StudyResult } from "../../app/projectsApi";
import { messageOf } from "../../app/errorText";

/**
 * Lo que pide Estudio y lo que va armando: el documento y el tipo elegidos, lo escrito en el cuadro,
 * la pila de resultados del proyecto abierto y el pedido en curso.
 */
export function useStudyBuilder(projectId: string, sources: ProjectSource[], model?: string) {
  const [sourceId, setSourceId] = useState(sources[0]?.id ?? "");
  const [kind, setKind] = useState<StudyKind>("summary");
  const [results, setResults] = useState<StudyResult[]>([]);
  const [working, setWorking] = useState<{ name: string; kind: StudyKind } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const chosen = sources.find((source) => source.id === sourceId);

  // Otro proyecto, otra pila; y un documento que se quitó deja de estar elegido. Cada pedido lleva un
  // número y cambiar de proyecto corre la cuenta: lo que llega de un pedido viejo se descarta, si no
  // caía en la pila del proyecto nuevo (o, al volver, pisaba lo que se estaba armando). Va en layout
  // para que la cuenta se corra antes de que una respuesta en vuelo pueda llegar.
  const request = useRef(0);
  useLayoutEffect(() => {
    request.current += 1;
    setResults([]);
    setError(null);
    setWorking(null);
  }, [projectId]);
  useEffect(() => {
    if (!sources.some((source) => source.id === sourceId)) setSourceId(sources[0]?.id ?? "");
  }, [sources, sourceId]);

  const build = async () => {
    const source = chosen;
    if (!source || working) return;
    const mine = ++request.current;
    const stillHere = () => request.current === mine;
    setWorking({ name: source.original_name, kind });
    setError(null);
    try {
      const result = await studyProjectSource(projectId, kind, source.id, model, draft.trim() || undefined);
      if (!stillHere()) return;
      setResults((current) => [result, ...current]);
      setDraft("");
    } catch (cause) {
      if (stillHere()) setError(messageOf(cause, "No se pudo armar el material de estudio"));
    } finally {
      if (stillHere()) setWorking(null);
    }
  };

  return { sourceId, setSourceId, kind, setKind, results, working, error, draft, setDraft, chosen, build };
}
