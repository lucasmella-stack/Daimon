import { useCallback, useRef, useState } from "react";
import { IconLayoutGrid, IconList, IconTerminal2 } from "@tabler/icons-react";

import {
  SUBSCRIPTION_CLIS,
  providerModelCount,
  providerTileState,
  tileConnections,
  type ProviderTileState,
  visibleProviders,
} from "../../app/providers/catalog";
import { probeCliAgent, type CliAgentStatus, type CliProbe } from "../../app/cliAgentsApi";
import { sendToTerminal } from "../../app/terminalInbox";
import type { ProviderConnection } from "../../app/providerConnectionsApi";
import { SearchField } from "../ui/SearchField";
import { Segmented } from "../ui/Segmented";
import { Button, FOCUS_RING, GroupLabel } from "../ui/panel";
import { HelpHint } from "../ui/HelpHint";
import { useDismissOpenTile } from "../ui/useDismissOpenTile";
import { ProviderLogo } from "./ProviderLogo";
import { messageOf } from "../../app/errorText";

/** El color va en el punto, nunca en el texto (ver ResidencyIndicator). */
const STATE_DOT: Record<ProviderTileState, string> = {
  "en uso": "bg-emerald-500",
  conectado: "bg-sky-500",
  "con problema": "bg-amber-500",
  "sin conectar": "bg-slate-400",
};

export type ProvidersView = "grid" | "list";

const VIEW_KEY = "daimon.providersView";

function readView(): ProvidersView {
  try {
    return localStorage.getItem(VIEW_KEY) === "list" ? "list" : "grid";
  } catch {
    return "grid";
  }
}

const VIEWS: { value: ProvidersView; label: string; icon: React.ReactNode; "aria-label": string }[] = [
  { value: "grid", label: "", icon: <IconLayoutGrid size={14} />, "aria-label": "Cajitas" },
  { value: "list", label: "", icon: <IconList size={14} />, "aria-label": "Lista" },
];

/**
 * Los proveedores como cajitas (igual que los módulos) o como lista: logo a
 * color, nombre y estado real. Sin borde: el relleno más claro marca el límite (`.deck-block`). Un clic abre el proveedor en su mismo lugar. En cajitas se abre
 * hacia abajo sobre su propio ancho, encima de lo que hay debajo: antes se estiraba a todo el
 * ancho y corría el resto. En lista, la fila crece. Al lado del título van el
 * buscador y el interruptor de vista (se recuerda por navegador).
 */
export function ProviderTiles({
  connections,
  selected,
  onSelect,
  actions,
  children,
}: {
  connections: ProviderConnection[];
  selected: string | null;
  onSelect: (providerId: string) => void;
  /** Las acciones del proveedor abierto: van en la línea de su nombre. */
  actions?: React.ReactNode;
  /** Lo que va adentro del proveedor abierto. */
  children?: React.ReactNode;
}) {
  const [query, setQuery] = useState("");
  const [view, setView] = useState<ProvidersView>(readView);
  const providers = visibleProviders(query, connections);
  const list = view === "list";
  const openRef = useRef<HTMLDivElement | null>(null);

  // Abierto como desplegable (cajitas), se cierra con Escape o tocando afuera.
  const close = useCallback(() => {
    if (selected) onSelect(selected);
  }, [selected, onSelect]);
  useDismissOpenTile(openRef, !list && Boolean(selected), close);

  const changeView = (next: ProvidersView) => {
    setView(next);
    try {
      localStorage.setItem(VIEW_KEY, next);
    } catch {
      // Sin almacenamiento (ventana privada) la vista vale igual, sólo no se recuerda.
    }
  };

  return (
    <section aria-label="Proveedores">
      <div className="mb-2 flex items-center gap-3 px-4">
        <p className="flex items-center gap-1.5 text-2xs uppercase tracking-wide text-ink-faint">
          Proveedores
          <HelpHint label="Proveedores">Los servicios de nube que podés conectar con tu API key. Tocá uno para pegar la key, probarlo o ver sus modelos.</HelpHint>
        </p>
        <div className="min-w-0 max-w-xs flex-1">
          <SearchField size="sm" value={query} onChange={setQuery} placeholder="Buscar proveedor" aria-label="Buscar proveedor" />
        </div>
        <Segmented size="sm" className="ml-auto shrink-0" aria-label="Vista de proveedores" value={view} options={VIEWS} onChange={changeView} />
      </div>
      <div
        data-providers-view={view}
        className={list ? "divide-y divide-edge border-y border-edge" : "grid grid-cols-2 gap-2 px-4 sm:grid-cols-3 xl:grid-cols-4"}
      >
        {providers.map((provider) => {
          const own = tileConnections(provider.id, connections);
          const state = providerTileState(own);
          const models = providerModelCount(own);
          const open = selected === provider.id;
          const shape = list ? "px-4 py-2.5" : "p-3";
          const head = (
            <button
              type="button"
              aria-pressed={open}
              onClick={() => onSelect(provider.id)}
              className={`press flex min-w-0 flex-1 items-center gap-3 text-left ${shape} ${open || list ? "" : "deck-block"} ${FOCUS_RING}`}
            >
              <ProviderLogo provider={provider} />
              <TileText name={provider.name} dot={STATE_DOT[state]} quiet={state === "sin conectar"}>
                {state}
                {models > 0 && ` · ${models} modelos`}
              </TileText>
            </button>
          );
          if (!open) return <div key={provider.id} className="flex">{head}</div>;
          const headLine = (
            <div className="flex items-center">
              {head}
              {actions && <div className={`flex shrink-0 items-center gap-1.5 ${list ? "pr-4" : "pr-2"}`}>{actions}</div>}
            </div>
          );
          if (list) {
            return (
              <div key={provider.id} data-provider-open={provider.id} className="divide-y divide-edge">
                {headLine}
                {children}
              </div>
            );
          }
          // Cajitas: la cabecera queda en su celda y el resto cuelga debajo, del mismo ancho,
          // por encima de las cajitas de abajo. Nada se corre.
          return (
            <div key={provider.id} ref={openRef} data-provider-open={provider.id} className="relative">
              {/* Opacos, como los menús: la cajita común es translúcida y dejaría ver lo de abajo. */}
              <div className="rounded-t-xl border border-b-0 border-edge bg-(--color-popover)">{headLine}</div>
              <div
                data-provider-panel
                className="absolute inset-x-0 top-full z-20 divide-y divide-edge rounded-b-xl border border-edge bg-(--color-popover) shadow-[0_12px_32px_-8px_rgb(0_0_0/0.55)]"
              >
                {children}
              </div>
            </div>
          );
        })}
      </div>
      {providers.length === 0 && <p className="px-4 py-3 text-xs text-ink-faint">Ningún proveedor coincide con “{query}”.</p>}
    </section>
  );
}

/** El renglón de estado de una cajita de CLI y el color de su punto. */
function cliTileState(status: CliAgentStatus | undefined, probing: boolean, probed: CliProbe | undefined): { label: string; dot: string; quiet?: boolean } {
  if (!status) return { label: "sin datos", dot: "bg-slate-400" };
  if (!status.installed) return { label: "no instalado", dot: "bg-slate-400", quiet: true };
  if (probing) return { label: "probando…", dot: probed ? PROBE_DOT[probed.state] : "bg-sky-500" };
  if (probed) return { label: probed.state, dot: PROBE_DOT[probed.state] };
  // El host ya le preguntó al programa si tiene la sesión iniciada (no gasta): se dice sin
  // esperar a que alguien toque «Probar», que es lo que comprueba que además conteste.
  if (status.signedIn === false) return { label: "sin sesión", dot: PROBE_DOT["sin sesión"] };
  if (status.signedIn === true) return { label: "con sesión", dot: "bg-emerald-500" };
  return { label: "instalado", dot: "bg-sky-500" };
}

const PROBE_DOT: Record<CliProbe["state"], string> = {
  listo: "bg-emerald-500",
  "sin sesión": "bg-amber-500",
  "con problema": "bg-rose-500",
  "no instalado": "bg-slate-400",
};

/**
 * Los CLIs por suscripción: no llevan API key. Cada cajita dice su estado real y trae sus
 * acciones (24/11): sin instalar, «Instalar» deja el comando oficial escrito en la Terminal para
 * correrlo con Enter; instalado, «Probar» hace una llamada mínima (instalado no es lo mismo que
 * con sesión) y la terminal lo abre en una pestaña. `clis` en `null` = el host no lo dijo.
 */
export function SubscriptionTiles({ clis }: { clis: CliAgentStatus[] | null }) {
  const [probes, setProbes] = useState<Record<string, CliProbe>>({});
  const [probing, setProbing] = useState<string | null>(null);

  const probe = async (id: string) => {
    setProbing(id);
    try {
      const result = await probeCliAgent(id);
      setProbes((current) => ({ ...current, [id]: result }));
    } catch (cause) {
      const detail = messageOf(cause, "el host no respondió");
      setProbes((current) => ({ ...current, [id]: { id, ok: false, state: "con problema", detail } }));
    } finally {
      setProbing(null);
    }
  };

  return (
    <section>
      <GroupLabel help="Programas de consola que usan tu cuenta de suscripción, sin API key. «Instalar» deja el comando escrito en la Terminal; «Probar» comprueba que tenga la sesión iniciada.">Por suscripción</GroupLabel>
      <ul aria-label="Por suscripción" className="grid grid-cols-2 gap-2 px-4 sm:grid-cols-3 xl:grid-cols-4">
        {SUBSCRIPTION_CLIS.map((cli) => {
          const status = clis?.find((item) => item.id === cli.id);
          const probed = status?.installed ? probes[cli.id] : undefined;
          const install = status?.install;
          const { label, dot, quiet } = cliTileState(status, probing === cli.id, probed);
          return (
            <li key={cli.id} data-cli={cli.id} className="deck-block flex items-center gap-3 p-3" title={probed && !probed.ok ? probed.detail : undefined}>
              <ProviderLogo provider={cli} />
              <TileText name={cli.name} dot={dot} quiet={quiet}>
                {label}
              </TileText>
              {status && (
                <span className="ml-auto flex shrink-0 items-center gap-1.5">
                  {status.installed ? (
                    <>
                      <Button variant="secondary" onClick={() => void probe(cli.id)} disabled={probing !== null} aria-label={`Probar ${cli.name}`}>
                        Probar
                      </Button>
                      <Button
                        variant="secondary"
                        aria-label={`Abrir ${cli.name} en la terminal`}
                        title="Abrir en la terminal"
                        onClick={() => sendToTerminal({ text: status.binary, run: true })}
                      >
                        <IconTerminal2 size={14} aria-hidden />
                      </Button>
                    </>
                  ) : (
                    install && (
                      <Button
                        variant="secondary"
                        aria-label={`Instalar ${cli.name}`}
                        title={install}
                        onClick={() => sendToTerminal({ text: install, run: false })}
                      >
                        Instalar
                      </Button>
                    )
                  )}
                </span>
              )}
            </li>
          );
        })}
      </ul>
      {/* El motivo del último CLI que no pasó la prueba, a la vista (no sólo al pasar el cursor). */}
      {Object.values(probes)
        .filter((result) => !result.ok)
        .map((result) => (
          <p key={result.id} data-cli-problem={result.id} className="mt-2 px-4 text-xs text-ink-muted">
            {SUBSCRIPTION_CLIS.find((cli) => cli.id === result.id)?.name}: {result.detail}
          </p>
        ))}
    </section>
  );
}

/** `quiet`: lo normal no se escribe (casi todas están sin conectar); queda para el lector de pantalla. */
function TileText({ name, dot, quiet, children }: { name: string; dot: string; quiet?: boolean; children: React.ReactNode }) {
  return (
    <span className="flex min-h-9 min-w-0 flex-col justify-center">
      <span className="block truncate text-sm text-ink">{name}</span>
      <span className={quiet ? "sr-only" : "flex items-center gap-1.5 text-2xs text-ink-faint"}>
        <span aria-hidden className={`h-1.5 w-1.5 shrink-0 rounded-full ${dot}`} />
        <span className="truncate">{children}</span>
      </span>
    </span>
  );
}
