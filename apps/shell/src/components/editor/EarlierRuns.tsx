import type { AgentRunSummary } from "@daimon/core";

import { useRunSnapshot } from "../../hooks/useRunSnapshot";
import { RunTranscript, type RunAnswerActions, type RunTranscriptProps } from "./RunTranscript";

/**
 * Los pedidos anteriores de la sesión, de más viejo a más nuevo: como en una sesión de Claude, el
 * segundo pedido queda abajo del primero en vez de reemplazarlo (#19, experimento del 16/11).
 */
interface EarlierRunsProps {
  runs: readonly AgentRunSummary[];
  answerActions?: RunAnswerActions;
  bubble?: RunTranscriptProps["bubble"];
  /** La foto de cada pedido que la tenía, por id de corrida. */
  photos?: Readonly<Record<string, string>>;
}

export function EarlierRuns({ runs, answerActions, bubble, photos }: EarlierRunsProps) {
  return (
    <>
      {runs.map((run) => (
        <EarlierRun key={run.id} run={run} answerActions={answerActions} bubble={bubble} photo={photos?.[run.id]} />
      ))}
    </>
  );
}

function EarlierRun({
  run,
  answerActions,
  bubble,
  photo,
}: { run: AgentRunSummary; photo?: string } & Omit<EarlierRunsProps, "runs" | "photos">) {
  const snapshot = useRunSnapshot(run);
  return (
    <RunTranscript objective={run.objective} tasks={snapshot.tasks} answerActions={answerActions} bubble={bubble} photo={photo} />
  );
}
