import { useEffect, useRef, useState } from "react";
import { ragErrorText, type ProjectSource, type StudyKind, type StudyResult } from "@daimon/core";

import { projectsClient } from "../bots/client";
import { chosenSourceId, StudyRequests } from "./study";

/**
 * Estudio de un proyecto, como el `useStudyBuilder` del escritorio: el documento y el tipo elegidos,
 * lo escrito en el cuadro, la pila de lo armado y el pedido en curso. Lo armado no se guarda: vive
 * mientras la pantalla del proyecto esté abierta.
 */
export function useStudy(projectId: string, sources: ProjectSource[]) {
  const [picked, setSourceId] = useState("");
  const [kind, setKind] = useState<StudyKind>("summary");
  const [results, setResults] = useState<StudyResult[]>([]);
  const [working, setWorking] = useState<{
    name: string;
    kind: StudyKind;
  } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const sourceId = chosenSourceId(sources, picked);
  const chosen = sources.find((source) => source.id === sourceId);

  // Al salir de la pantalla, lo que todavía esté en vuelo no escribe sobre un componente desmontado.
  const requests = useRef(new StudyRequests()).current;
  useEffect(() => () => requests.drop(), [requests]);

  const build = async () => {
    if (!chosen || working) return;
    const mine = requests.start();
    setWorking({ name: chosen.original_name, kind });
    setError(null);
    try {
      const result = await projectsClient.study(projectId, kind, chosen.id, undefined, draft.trim() || undefined);
      if (!requests.current(mine)) return;
      setResults((current) => [result, ...current]);
      setDraft("");
    } catch (cause) {
      if (requests.current(mine)) setError(ragErrorText(cause instanceof Error ? cause.message : String(cause)));
    } finally {
      if (requests.current(mine)) setWorking(null);
    }
  };

  return {
    sourceId,
    setSourceId,
    kind,
    setKind,
    results,
    working,
    error,
    draft,
    setDraft,
    chosen,
    build,
  };
}
