import { useEffect, useState } from "react";

import { listClaudeConnectors } from "../app/cliAgentsApi";
import { logger } from "../app/logger";

/**
 * Cuántos conectores de Claude Code hay en esa carpeta y cuántos están prendidos (28/12: en un repo con
 * los suyos, Claude arrancaba sin ninguno y no se decía en ningún lado). `null` = no hay nada que decir.
 */
export function useClaudeConnectorCount(workspace: string | null): { on: number; total: number } | null {
  const [found, setFound] = useState<{ workspace: string; on: number; total: number } | null>(null);
  useEffect(() => {
    if (workspace === null) return;
    let live = true;
    listClaudeConnectors(workspace)
      .then(({ connectors }) => {
        if (live) setFound({ workspace, on: connectors.filter((item) => item.enabled).length, total: connectors.length });
      })
      .catch((cause: unknown) => logger.warn("editor: no se pudieron leer los conectores de Claude Code", cause));
    return () => {
      live = false;
    };
  }, [workspace]);
  return found && found.workspace === workspace && found.total > 0 ? { on: found.on, total: found.total } : null;
}
