import { useEffect, useState } from "react";

import { lendClaudeConnector, listClaudeConnectors, type ClaudeConnector } from "../../app/cliAgentsApi";
import { messageOf } from "../../app/errorText";
import { logger } from "../../app/logger";
import { notify } from "../../app/notify";
import { GroupLabel } from "../ui/panel";
import { Switch } from "../ui/Switch";

const HELP =
  "Los conectores que Claude Code tiene en tu cuenta y en la carpeta abierta en el Editor. Prendido, Claude lo usa dentro de Daimon sin preguntar, también en una consulta. Si el conector cambia, se apaga solo.";

/** La carpeta abierta en el Editor: cada repositorio trae sus conectores. */
const openFolder = () => localStorage.getItem("daimon.workspace.scope") ?? "";

/** El sitio a donde salen los datos, o qué variable le falta para andar. */
const detail = ({ missing, target }: ClaudeConnector) => (missing.length > 0 ? `falta ${missing.join(", ")}` : target);

/**
 * Prestarle a Claude, dentro de Daimon, los conectores que ya tiene en Claude Code.
 * Sin ninguno —o sin Claude Code— no se dibuja.
 */
export function ClaudeConnectors() {
  const [connectors, setConnectors] = useState<ClaudeConnector[]>([]);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let live = true;
    listClaudeConnectors(openFolder())
      .then((next) => {
        if (live) setConnectors(next.connectors);
      })
      .catch((cause: unknown) => logger.warn("No se pudieron leer los conectores de Claude Code:", cause));
    return () => {
      live = false;
    };
  }, []);

  const lend = async (id: string, enabled: boolean) => {
    setSaving(true);
    try {
      setConnectors((await lendClaudeConnector(id, enabled, openFolder())).connectors);
    } catch (cause) {
      notify(messageOf(cause, "No se pudo guardar."), "error");
    } finally {
      setSaving(false);
    }
  };

  if (connectors.length === 0) return null;
  return (
    <section>
      <GroupLabel help={HELP}>De Claude Code</GroupLabel>
      <ul aria-label="De Claude Code" className="grid grid-cols-2 gap-2 px-4 sm:grid-cols-3 xl:grid-cols-4">
        {connectors.map((connector) => (
          <li key={connector.id} className="deck-block flex min-h-15 items-center gap-3 p-3">
            <span className="min-w-0 flex-1">
              <span className="block truncate text-sm text-ink" title={connector.name}>
                {connector.name}
              </span>
              {detail(connector) && (
                <span className="block truncate text-2xs text-ink-faint" title={detail(connector)}>
                  {detail(connector)}
                </span>
              )}
            </span>
            <Switch
              checked={connector.enabled}
              disabled={saving}
              onChange={(next) => void lend(connector.id, next)}
              aria-label={connector.name}
            />
          </li>
        ))}
      </ul>
    </section>
  );
}
