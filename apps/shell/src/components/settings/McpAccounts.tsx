import { useState } from 'react';

import { addMcpAccount, disconnectMcp, type McpServer } from '../../app/mcpApi';
import { messageOf } from '../../app/errorText';
import { Button } from '../ui/panel';
import { McpConnector } from './McpConnector';

/**
 * Un servicio de Google (YouTube, Calendar) con varias cuentas: la principal y las que se sumen,
 * cada una con su acceso, su permiso y su lista. Van una debajo de otra, separadas por una divisoria: nada de cajitas dentro de la cajita.
 */
export function McpAccounts({ primary, others, onChanged }: { primary: McpServer; others: McpServer[]; onChanged: () => void }) {
  const [created, setCreated] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  const add = async () => {
    setBusy(true);
    setProblem(null);
    try {
      const { id } = await addMcpAccount(primary.id);
      setCreated(id);
      onChanged();
    } catch (error) {
      setProblem(messageOf(error, 'No se pudo sumar otra cuenta.'));
    } finally {
      setBusy(false);
    }
  };

  const remove = async (id: string) => {
    setBusy(true);
    setProblem(null);
    try {
      await disconnectMcp(id);
      onChanged();
    } catch (error) {
      setProblem(messageOf(error, 'No se pudo quitar la cuenta.'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-3">
      <Account title={primary.account ?? (others.length > 0 ? 'Cuenta principal' : null)}>
        <McpConnector server={primary} onChanged={onChanged} />
      </Account>
      {others.map((server) => (
        <div key={server.id} className="border-t border-edge pt-3">
          <Account title={server.account ?? 'Otra cuenta'}>
            <McpConnector
              server={server}
              onChanged={onChanged}
              autoConnect={server.id === created}
              alternative={
                <Button variant="ghost" onClick={() => void remove(server.id)} disabled={busy}>
                  Quitar esta cuenta
                </Button>
              }
            />
          </Account>
        </div>
      ))}
      <div className="border-t border-edge pt-3">
        <Button variant="ghost" onClick={() => void add()} disabled={busy}>
          Agregar otra cuenta
        </Button>
        {problem && (
          <p role="alert" className="mt-1 text-xs text-rose-300">
            {problem}
          </p>
        )}
      </div>
    </div>
  );
}

function Account({ title, children }: { title: string | null; children: React.ReactNode }) {
  return (
    <div className="space-y-2">
      {title && <p className="truncate text-xs font-medium text-ink">{title}</p>}
      {children}
    </div>
  );
}
