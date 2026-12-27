import { useCallback, useEffect, useRef, useState } from 'react';

import { CONNECTOR_GROUPS, CONNECTORS, type Connector, type ConnectorId, type TokenConnectorId } from '../../app/connectors';
import { fetchTokenConnectors, type TokenConnectorsStatus } from '../../app/connectorsApi';
import { fetchDControlStatus } from '../../app/dControlApi';
import { fetchMcpStatus, isMcpStatus, type McpStatus } from '../../app/mcpApi';
import { ConnectorIcon } from '../connectors/ConnectorIcon';
import { EngineTiles } from '../stack/EngineTiles';
import { Button } from '../ui/panel';
import { DControlConnector } from './DControlConnector';
import { McpAccounts } from './McpAccounts';
import { McpConnector } from './McpConnector';
import { McpCustomServers } from './McpCustomServers';
import { TokenConnector } from './TokenConnector';

type WithToken = Connector & { id: TokenConnectorId; token: NonNullable<Connector['token']> };

const hasToken = (connector: Connector): connector is WithToken => connector.token !== undefined;

/** Los de documentación abierta no piden cuenta, pero son de terceros: lo que se les pregunta sale de la compu. */
const OPEN_SERVICE_NOTE = 'No pide cuenta. Conectado, lo que le preguntes sale de tu compu hacia ese servicio.';

/**
 * Conexiones: la lista a la que llevan los del `+` del editor, como cajitas iguales a las de
 * Modelos. Cada una dice su estado real y se abre en su lugar. Las que tienen
 * servidor MCP oficial se conectan con un clic (inicio de sesión en el servicio, sin pegar nada);
 * en Cloudflare, Vercel y Supabase el token de API queda como alternativa. D-Control va con URL y
 * token, GitHub con token. Las que todavía no se conectan (AWS, Stripe) lo dicen al abrirse.
 *
 * Van en grupos (28/11: el catálogo pasó de 13 a 54): código y servidores, trabajo, diseño y
 * sitios, y documentación abierta, que no pide cuenta. El «+» de cada título abre «Otro servidor
 * MCP», donde se agrega por su dirección lo que no está en la lista.
 *
 * Arrancan cerradas; se abre sola la que se pidió desde el `+`.
 */
export function ConnectorsSection({ focus }: { focus: ConnectorId | null }) {
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const [open, setOpen] = useState<ConnectorId | null>(focus);
  useEffect(() => {
    if (!focus) return;
    setOpen(focus);
    wrapRef.current?.querySelector('[data-engine-open]')?.scrollIntoView?.({ block: 'center' });
  }, [focus]);
  // Sólo para el estado de la cajita; si el host no contesta, queda sin conectar.
  const [dControlConnected, setDControlConnected] = useState(false);
  useEffect(() => {
    let alive = true;
    fetchDControlStatus()
      .then((status) => alive && setDControlConnected(status.configured))
      .catch(() => alive && setDControlConnected(false));
    return () => {
      alive = false;
    };
  }, [open]);
  // Los que van por token: qué hay guardado en el host. Si no contesta, quedan sin conectar.
  const [tokens, setTokens] = useState<TokenConnectorsStatus | null>(null);
  const readTokens = useCallback(() => {
    fetchTokenConnectors()
      // Un host viejo no tiene esta ruta: lo que no trae la forma esperada no cuenta.
      .then((status) => setTokens(status && typeof status.connectors === 'object' && status.connectors ? status : null))
      .catch(() => setTokens(null));
  }, []);
  useEffect(readTokens, [readTokens]);
  // Los servidores MCP (catálogo y agregados por dirección). Un host viejo no tiene la ruta.
  const [mcp, setMcp] = useState<McpStatus | null>(null);
  const readMcp = useCallback(() => {
    fetchMcpStatus()
      .then((status) => setMcp(isMcpStatus(status) ? status : null))
      .catch(() => setMcp(null));
  }, []);
  useEffect(readMcp, [readMcp]);
  const mcpServer = (id: string) => mcp?.servers.find((server) => server.id === id && !server.custom);
  /** Las otras cuentas de un servicio de Google (`youtube--a1b2c3`). */
  const accountsOf = (id: string) => mcp?.servers.filter((server) => server.account_of === id) ?? [];
  const customServers = mcp?.servers.filter((server) => server.custom) ?? [];
  const isConnected = (id: ConnectorId) =>
    id === 'd-control'
      ? dControlConnected
      : id === 'mcp'
        ? customServers.some((server) => server.connected)
        : mcpServer(id)?.connected === true ||
          accountsOf(id).some((server) => server.connected) ||
          tokens?.connectors[id as TokenConnectorId]?.connected === true;
  const current = CONNECTORS.find((c) => c.id === open);
  // Con servidor MCP y token a la vez, primero va el clic; el token se despliega si se lo pide.
  const [byToken, setByToken] = useState(false);
  useEffect(() => setByToken(false), [open]);
  const withMcp = current?.mcp ? mcpServer(current.id) : undefined;
  const tokenConnected = current ? tokens?.connectors[current.id as TokenConnectorId]?.connected === true : false;
  const viaToken = byToken && withMcp?.connected !== true;

  const openGroup = current?.group;

  return (
    <div ref={wrapRef} className="space-y-6">
      {CONNECTOR_GROUPS.map((group) => (
      <EngineTiles
        key={group.id}
        label={group.label}
        tiles={CONNECTORS.filter((c) => c.group === group.id).map((c) => {
          const connected = isConnected(c.id);
          return {
            id: c.id,
            name: c.label,
            logo: (
              <span className="flex h-5 w-5 shrink-0 items-center justify-center text-ink-soft">
                <ConnectorIcon id={c.id} size={18} />
              </span>
            ),
            status: connected ? 'conectado' : 'sin conectar',
            dot: connected ? 'en uso' : 'falta',
            quiet: !connected,
            // Para qué sirve y, si se está por pegar un token, cómo crearlo: detrás del «?».
            hint: `${c.what}.${c.group === 'docs' ? ` ${OPEN_SERVICE_NOTE}` : ''}${c.id === open && hasToken(c) && (!withMcp || viaToken) ? ` ${c.token.advice}` : ''}`,
          };
        })}
        // Sólo el grupo que tiene la cajita abierta la da por abierta: los demás la cerrarían
        // al primer clic, que para ellos siempre cae «afuera».
        selected={openGroup === group.id ? open : null}
        onSelect={(id) => setOpen((current) => (current === id ? null : (id as ConnectorId)))}
        // Lo que no está en la lista se agrega por su dirección, en «Otro servidor MCP».
        add={{ what: 'otro servidor MCP', open: () => setOpen('mcp') }}
      >
        {open && openGroup === group.id && (
          <div className="space-y-2 px-4 py-3">
            {withMcp?.accounts === true && <McpAccounts primary={withMcp} others={accountsOf(withMcp.id)} onChanged={readMcp} />}
            {withMcp && withMcp.accounts !== true && !tokenConnected && !viaToken && (
              <McpConnector
                server={withMcp}
                onChanged={readMcp}
                alternative={
                  current && hasToken(current) && tokens ? (
                    <Button variant="ghost" onClick={() => setByToken(true)}>
                      Usar un token
                    </Button>
                  ) : undefined
                }
              />
            )}
            {current?.mcp && !mcp && !hasToken(current) && <p className="text-xs text-ink-faint">No se pudo leer el estado desde el host.</p>}
            {open === 'mcp' ? (
              mcp ? (
                <McpCustomServers servers={customServers} onChanged={readMcp} />
              ) : (
                <p className="text-xs text-ink-faint">No se pudo leer el estado desde el host.</p>
              )
            ) : open === 'd-control' ? (
              <DControlConnector />
            ) : current && hasToken(current) && withMcp && !tokenConnected && !viaToken ? null : current && hasToken(current) && tokens ? (
              <TokenConnector
                key={current.id}
                connector={current}
                connected={tokenConnected}
                available={tokens.available}
                locked={tokens.locked}
                onChanged={readTokens}
                back={
                  withMcp && !tokenConnected ? (
                    <Button variant="ghost" onClick={() => setByToken(false)}>
                      Volver
                    </Button>
                  ) : undefined
                }
              />
            ) : current && hasToken(current) ? (
              <p className="text-xs text-ink-faint">No se pudo leer el estado desde el host.</p>
            ) : current?.mcp ? null : (
              <p className="text-xs text-ink-faint">Todavía no se conecta desde acá.</p>
            )}

          </div>
        )}
      </EngineTiles>
      ))}
    </div>
  );
}
