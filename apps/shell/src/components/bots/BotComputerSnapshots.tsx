import { useCallback, useEffect, useState } from 'react';

import { deleteSnapshot, fetchSnapshots, restoreSnapshot, takeSnapshot, type ComputerSnapshot } from '../../app/botComputerApi';
import { Button } from '../ui/panel';
import { messageOf } from '../../app/errorText';

const FECHA = new Intl.DateTimeFormat('es-AR', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hour12: false });

function tamano(bytes: number): string {
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  const mb = bytes / (1024 * 1024);
  return `${mb.toLocaleString('es-AR', { maximumFractionDigits: mb < 10 ? 1 : 0 })} MB`;
}

/**
 * Las copias de la computadora del bot: guardar una ahora (no la apaga), volver a una (la apaga y la
 * enciende; lo que cambió después se pierde) y borrarlas. Se guardan en esta compu.
 */
export function BotComputerSnapshots({ botId, onRestored }: { botId: string; onRestored: () => void }) {
  const [open, setOpen] = useState(false);
  const [snapshots, setSnapshots] = useState<ComputerSnapshot[] | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [asking, setAsking] = useState<string | null>(null);
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null);

  const reload = useCallback(() => {
    fetchSnapshots(botId)
      .then((r) => setSnapshots(r.snapshots))
      .catch(() => setSnapshots([]));
  }, [botId]);

  useEffect(() => {
    if (open) reload();
  }, [open, reload]);

  const run = async (key: string, action: () => Promise<string>, fallback: string) => {
    setBusy(key);
    setResult(null);
    setAsking(null);
    try {
      setResult({ ok: true, text: await action() });
    } catch (error) {
      setResult({ ok: false, text: messageOf(error, fallback) });
    } finally {
      setBusy(null);
      reload();
    }
  };

  return (
    <div className="shrink-0 border-t border-edge">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((actual) => !actual)}
        className="w-full px-3 py-2 text-left text-xs text-ink-muted hover:text-ink"
      >
        Copias {snapshots && snapshots.length > 0 ? `· ${snapshots.length}` : ''}
      </button>
      {open && (
        <div className="max-h-56 overflow-y-auto">
          <div className="flex items-center gap-2 px-3 pb-2">
            <p className="min-w-0 flex-1 text-2xs text-ink-faint">Su navegador y sus archivos, guardados en esta compu. Quedan las últimas 5.</p>
            <Button
              disabled={busy !== null}
              onClick={() => void run('nueva', async () => (await takeSnapshot(botId), 'Copia guardada.'), 'No se pudo guardar la copia.')}
            >
              {busy === 'nueva' ? 'Guardando…' : 'Guardar una copia'}
            </Button>
          </div>
          {snapshots?.map((copia) => (
            <div key={copia.id} className="flex items-center gap-2 border-t border-edge px-3 py-1.5">
              <p className="min-w-0 flex-1 text-xs text-ink">
                {FECHA.format(new Date(copia.created_at))}
                <span className="ml-2 text-2xs text-ink-faint">{tamano(copia.size)}</span>
              </p>
              {asking === copia.id ? (
                <>
                  <span className="text-2xs text-ink-muted">Lo que cambió después se pierde.</span>
                  <Button
                    variant="danger"
                    disabled={busy !== null}
                    onClick={() =>
                      void run(
                        copia.id,
                        async () => {
                          await restoreSnapshot(botId, copia.id);
                          onRestored();
                          return 'Volvió a esa copia.';
                        },
                        'No se pudo volver a esa copia.',
                      )
                    }
                  >
                    {busy === copia.id ? 'Volviendo…' : 'Sí, volver'}
                  </Button>
                  <Button variant="ghost" disabled={busy !== null} onClick={() => setAsking(null)}>
                    Cancelar
                  </Button>
                </>
              ) : (
                <>
                  <Button variant="ghost" disabled={busy !== null} onClick={() => setAsking(copia.id)}>
                    Volver a esta
                  </Button>
                  <Button
                    variant="ghost"
                    disabled={busy !== null}
                    onClick={() => void run(`borrar-${copia.id}`, async () => (await deleteSnapshot(botId, copia.id), 'Copia borrada.'), 'No se pudo borrar.')}
                  >
                    Borrar
                  </Button>
                </>
              )}
            </div>
          ))}
          {result && (
            <p role={result.ok ? 'status' : 'alert'} className={`px-3 py-2 text-xs ${result.ok ? 'text-ink-soft' : 'text-red-400'}`}>
              {result.text}
            </p>
          )}
        </div>
      )}
    </div>
  );
}
