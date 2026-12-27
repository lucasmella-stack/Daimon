import { useState, type FormEvent } from 'react';

import { addMcpServer, type McpServer } from '../../app/mcpApi';
import { Button, FOCUS_RING } from '../ui/panel';
import { McpConnector } from './McpConnector';
import { messageOf } from '../../app/errorText';

const INPUT = `w-full rounded-lg bg-field px-3 py-1.5 text-xs text-ink placeholder:text-ink-faint ${FOCUS_RING}`;

/**
 * «Otro servidor MCP»: los agregados por dirección, cada uno con su conexión, y el formulario para
 * sumar otro. Agregar sólo lo suma a la lista: se conecta con su botón, que muestra la autorización.
 */
export function McpCustomServers({ servers, onChanged }: { servers: McpServer[]; onChanged: () => void }) {
  const [url, setUrl] = useState('');
  const [label, setLabel] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const add = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await addMcpServer(url.trim(), label.trim());
      setUrl('');
      setLabel('');
      onChanged();
    } catch (cause) {
      setError(messageOf(cause, 'No se pudo agregar el servidor.'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-3">
      {servers.map((server) => (
        <div key={server.id} className="border-t border-edge pt-2">
          <p className="truncate text-sm text-ink" title={server.url}>
            {server.label}
          </p>
          <McpConnector server={server} onChanged={onChanged} />
        </div>
      ))}
      <form className="space-y-2 border-t border-edge pt-3" onSubmit={(event) => void add(event)}>
        <input
          aria-label="Dirección del servidor MCP"
          placeholder="https://servidor.ejemplo.com/mcp"
          inputMode="url"
          autoComplete="off"
          value={url}
          onChange={(event) => setUrl(event.target.value)}
          className={INPUT}
        />
        <input
          aria-label="Nombre"
          placeholder="Nombre (opcional)"
          autoComplete="off"
          value={label}
          onChange={(event) => setLabel(event.target.value)}
          className={INPUT}
        />
        <Button type="submit" variant="primary" disabled={busy || !url.trim()}>
          Agregar
        </Button>
        {error && (
          <p role="alert" className="text-xs text-red-400">
            {error}
          </p>
        )}
      </form>
    </div>
  );
}
