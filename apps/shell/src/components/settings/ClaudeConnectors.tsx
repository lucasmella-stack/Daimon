import { useEffect, useState } from "react";
import { IconChevronDown } from "@tabler/icons-react";

import { lendClaudeConnector, listClaudeConnectors, setClaudeConnectorTool, type ClaudeConnector } from "../../app/cliAgentsApi";
import { messageOf } from "../../app/errorText";
import { logger } from "../../app/logger";
import { notify } from "../../app/notify";
import { FOCUS_RING, GroupLabel } from "../ui/panel";
import { Spinner } from "../ui/Spinner";
import { Switch } from "../ui/Switch";

const HELP =
  "Los conectores que Claude Code tiene en tu cuenta y en la carpeta abierta en el Editor. Prendido, Claude usa sin preguntar las herramientas que el servicio dice que sólo leen. Las que cambian algo nacen apagadas: las prendés vos, una por una, y en una consulta no se usan nunca. Si el conector cambia, se apaga solo.";

/** La carpeta abierta en el Editor: cada repositorio trae sus conectores. */
const openFolder = () => localStorage.getItem("daimon.workspace.scope") ?? "";

/** El sitio a donde salen los datos, o qué le falta para andar. */
const detail = ({ missing, target }: ClaudeConnector) => (missing.length > 0 ? `falta ${missing.join(", ")}` : target);

/**
 * Prestarle a Claude, dentro de Daimon, los conectores que ya tiene en Claude Code.
 * Sin ninguno —o sin Claude Code— no se dibuja.
 */
export function ClaudeConnectors() {
  const [connectors, setConnectors] = useState<ClaudeConnector[]>([]);
  /** Los que están guardando. Prender uno puede bajarlo de internet y ser minutos: los demás siguen andando. */
  const [busy, setBusy] = useState<ReadonlySet<string>>(new Set());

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

  const save = async (id: string, request: Promise<{ connectors: ClaudeConnector[] }>) => {
    setBusy((ids) => new Set([...ids, id]));
    try {
      const saved = (await request).connectors.find((connector) => connector.id === id);
      // Sólo el que se tocó: la lista entera puede traer a otro como estaba antes de tocarlo.
      if (saved) setConnectors((all) => all.map((connector) => (connector.id === id ? saved : connector)));
    } catch (cause) {
      notify(messageOf(cause, "No se pudo guardar."), "error");
    } finally {
      setBusy((ids) => new Set([...ids].filter((item) => item !== id)));
    }
  };

  if (connectors.length === 0) return null;
  return (
    <section>
      <GroupLabel help={HELP}>De Claude Code</GroupLabel>
      <ul aria-label="De Claude Code" className="grid grid-cols-2 items-start gap-2 px-4 sm:grid-cols-3 xl:grid-cols-4">
        {connectors.map((connector) => (
          <Connector
            key={connector.id}
            connector={connector}
            saving={busy.has(connector.id)}
            onLend={(enabled) => void save(connector.id, lendClaudeConnector(connector.id, enabled, openFolder()))}
            onTool={(tool, enabled) =>
              void save(connector.id, setClaudeConnectorTool(connector.id, tool, enabled, openFolder()))
            }
          />
        ))}
      </ul>
    </section>
  );
}

function Connector({
  connector,
  saving,
  onLend,
  onTool,
}: {
  connector: ClaudeConnector;
  saving: boolean;
  onLend: (enabled: boolean) => void;
  onTool: (tool: string, enabled: boolean) => void;
}) {
  const [open, setOpen] = useState(false);
  // Un motor anterior no dice qué herramientas tiene.
  const tools = connector.tools ?? [];
  const line = detail(connector);
  return (
    <li className="deck-block p-3">
      <div className="flex min-h-9 items-center gap-3">
        <span className="min-w-0 flex-1">
          <span className="block truncate text-sm text-ink" title={connector.name}>
            {connector.name}
          </span>
          {line && (
            <span className="block truncate text-2xs text-ink-faint" title={line}>
              {line}
            </span>
          )}
        </span>
        {saving && !connector.enabled && <Spinner size={14} label={`Prendiendo ${connector.name}`} />}
        <Switch
          checked={connector.enabled}
          // Lo que le falta se pone afuera de Daimon: prenderlo así no haría nada.
          disabled={saving || (!connector.enabled && connector.missing.length > 0)}
          onChange={onLend}
          aria-label={connector.name}
        />
      </div>
      {tools.length > 0 && (
        <>
          <button
            type="button"
            aria-expanded={open}
            aria-label={`Herramientas de ${connector.name}`}
            onClick={() => setOpen((value) => !value)}
            className={`mt-2 flex h-6 w-full items-center justify-between rounded text-xs text-ink-soft transition hover:text-ink ${FOCUS_RING}`}
          >
            {`${tools.filter((tool) => tool.enabled).length} de ${tools.length} herramientas`}
            <IconChevronDown size={14} aria-hidden="true" className={`transition ${open ? "rotate-180" : ""}`} />
          </button>
          {open && (
            <ul className="max-h-48 overflow-y-auto pr-1.5">
              {tools.map((tool) => (
                <li key={tool.name} className="flex h-8 items-center gap-2 border-b border-edge last:border-b-0">
                  <span className="min-w-0 flex-1 truncate text-2xs text-ink-soft" title={tool.name}>
                    {tool.name}
                  </span>
                  {!tool.reads && <span className="shrink-0 text-2xs text-amber-500">cambia</span>}
                  <Switch
                    checked={tool.enabled}
                    disabled={saving}
                    onChange={(next) => onTool(tool.name, next)}
                    aria-label={tool.reads ? tool.name : `${tool.name}, cambia algo`}
                  />
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </li>
  );
}
