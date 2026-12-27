import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { IconCheck, IconPlug } from '@tabler/icons-react';

import type { Bot } from '../../app/botsApi';
import { fetchMcpStatus, isMcpStatus, type McpServer } from '../../app/mcpApi';
import { CONNECTORS, type ConnectorId } from '../../app/connectors';
import { ConnectorIcon } from '../connectors/ConnectorIcon';
import { BotBarTitle } from './BotBar';

const DONDE = 'Cerebro → Conexiones';
const AYUDA = 'Lo que lee lo usa solo; lo que escribe te lo propone en la charla, si en Conexiones le diste permiso de escritura.';

/** El logo de color de un servicio; `youtube--abc` es otra cuenta de YouTube y lleva el mismo. */
export function ServiceLogo({ id, size = 14 }: { id: string; size?: number }) {
  const base = id.split('--')[0] ?? id;
  return CONNECTORS.some((c) => c.id === base) ? (
    <ConnectorIcon id={base as ConnectorId} size={size} />
  ) : (
    <IconPlug size={size} className="opacity-70" />
  );
}

/**
 * Los servicios (servidores MCP) que un bot puede usar, dentro de su «Conectar», junto al correo. Se marcan
 * varios; el host sólo acepta los conectados. El bot usa sólo las herramientas que leen: las que
 * escriben necesitan aprobación, que todavía no está.
 */
export function BotMcpPicker({
  bot,
  onChange,
}: {
  bot: Bot;
  /** Guarda la lista; devuelve el motivo si el host la rechazó. */
  onChange: (servers: string[]) => Promise<string | null>;
}) {
  const [servers, setServers] = useState<McpServer[] | null>(null);
  const [unavailable, setUnavailable] = useState(false);
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  const leer = useCallback(() => {
    fetchMcpStatus()
      .then((status) => {
        if (isMcpStatus(status)) {
          setServers(status.servers.filter((s) => s.connected));
          setUnavailable(false);
        } else {
          setUnavailable(true);
        }
      })
      .catch(() => setUnavailable(true));
  }, []);
  useEffect(leer, [leer]);

  const actuales = bot.mcp_servers ?? [];
  // Un host viejo no tiene MCP: no se ofrece nada.
  if (unavailable || bot.mcp_servers === undefined) return null;

  const toggle = async (id: string) => {
    const siguiente = actuales.includes(id) ? actuales.filter((s) => s !== id) : [...actuales, id];
    setSaving(true);
    setProblem(null);
    const motivo = await onChange(siguiente);
    setSaving(false);
    if (motivo) setProblem(motivo);
  };

  // Los habilitados que ya no están conectados también se ven, para poder quitarlos.
  const conectados = servers ?? [];
  const sueltos = actuales.filter((id) => !conectados.some((s) => s.id === id));

  return (
    <section>
      <BotBarTitle help={AYUDA}>Servicios</BotBarTitle>
      <div role="group" aria-label="Servicios" className="max-h-72 overflow-y-auto">
        {conectados.map((s) => (
          <Opcion
            key={s.id}
            logo={<ServiceLogo id={s.id} />}
            label={s.label}
            mark={`${s.tools.length} herramientas`}
            checked={actuales.includes(s.id)}
            disabled={saving}
            onPick={() => void toggle(s.id)}
          />
        ))}
        {sueltos.map((id) => (
          <Opcion key={id} label={id} mark={`ya no está conectado · ${DONDE}`} checked disabled={saving} onPick={() => void toggle(id)} />
        ))}
      </div>
      {servers === null && <p className="px-2 pb-1 pt-2 text-xs text-ink-muted">Leyendo los servicios…</p>}
      {servers !== null && conectados.length + sueltos.length === 0 && (
        <p className="px-2 pb-1 text-xs text-ink-muted">Ninguno conectado.</p>
      )}
      {problem && (
        <p role="alert" className="px-2 pb-1 pt-2 text-2xs text-rose-300">
          {problem}
        </p>
      )}
    </section>
  );
}

function Opcion({
  label,
  mark,
  checked,
  disabled,
  onPick,
  logo,
}: {
  label: string;
  mark: string;
  checked: boolean;
  disabled: boolean;
  onPick: () => void;
  logo?: ReactNode;
}) {
  return (
    <button
      type="button"
      role="checkbox"
      aria-checked={checked}
      disabled={disabled}
      onClick={onPick}
      className={`flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs transition hover:bg-field disabled:opacity-60 ${checked ? 'text-ink' : 'text-ink-soft'}`}
    >
      <span className="flex h-3.5 w-3.5 shrink-0 items-center justify-center">{checked && <IconCheck size={13} />}</span>
      {logo}
      <span className="min-w-0 flex-1 truncate">{label}</span>
      <span className="shrink-0 text-2xs text-ink-faint">{mark}</span>
    </button>
  );
}
