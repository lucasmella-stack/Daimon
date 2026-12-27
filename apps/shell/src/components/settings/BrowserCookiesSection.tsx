import { IconWorldWww } from '@tabler/icons-react';
import { useCallback, useEffect, useState } from 'react';

import {
  fetchCookies,
  importCookies,
  importSummary,
  isCookiesStatus,
  removeCookies,
  resetCookies,
  type CookiesStatus,
} from '../../app/cookiesApi';
import { messageOf } from '../../app/errorText';
import { EngineRow, EngineTiles, type EngineDot } from '../stack/EngineTiles';
import { Button } from '../ui/panel';
import { CookieImportForm } from './CookieImportForm';

function tileState(status: CookiesStatus | null, failed: boolean): [string, EngineDot] {
  if (failed) return ['no disponible', 'falta'];
  if (status === null) return ['leyendo…', 'falta'];
  if (status.locked) return ['no se puede leer', 'problema'];
  const n = status.imported.length;
  if (n === 0) return [status.profiles.length ? 'sin sesiones' : 'sin navegadores', 'falta'];
  return [n === 1 ? '1 sitio' : `${n} sitios`, 'en uso'];
}

/**
 * Las sesiones de tu navegador dentro del de Daimon, como hace Claude: elegís el navegador y los
 * dominios (sólo esos), y Daimon entra con tu sesión sin salir de la app. Quedan cifradas en esta
 * compu; nunca van a un modelo ni vuelven a la pantalla.
 */
export function BrowserCookiesSection() {
  const [open, setOpen] = useState(false);
  const [status, setStatus] = useState<CookiesStatus | null>(null);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null);
  const [asking, setAsking] = useState<string | null>(null);

  const reload = useCallback(() => {
    fetchCookies()
      .then((next) => {
        if (!isCookiesStatus(next)) return setFailed(true);
        setStatus(next);
        setFailed(false);
      })
      .catch(() => setFailed(true));
  }, []);
  useEffect(reload, [reload]);

  const run = async (action: () => Promise<string>, fallback: string): Promise<boolean> => {
    setBusy(true);
    setResult(null);
    setAsking(null);
    try {
      setResult({ ok: true, text: await action() });
      return true;
    } catch (error) {
      setResult({ ok: false, text: messageOf(error, fallback) });
      return false;
    } finally {
      setBusy(false);
    }
  };

  const importar = (profile: string, domains: string[]) =>
    run(async () => {
      const answer = await importCookies(profile, domains);
      reload();
      return importSummary(answer);
    }, 'No se pudo importar.');

  const [estado, punto] = tileState(status, failed);

  return (
    <EngineTiles
      label="Navegador"
      tiles={[
        {
          id: 'cookies',
          name: 'Tus sesiones',
          logo: <IconWorldWww aria-hidden size={18} className="shrink-0 text-ink-soft" />,
          status: estado,
          dot: punto,
          hint: 'Traé tu sesión de los sitios que elijas para que el navegador de Daimon entre sin pedirte que inicies sesión. Sólo esos sitios; quedan cifradas en esta compu y nunca van a un modelo.',
        },
      ]}
      selected={open ? 'cookies' : null}
      onSelect={() => setOpen((actual) => !actual)}
      add={{ what: 'la sesión de un sitio', open: () => setOpen(true) }}
    >
      {failed ? (
        <p className="px-4 py-3 text-xs text-ink-muted">Este host todavía no importa sesiones: actualizá y reiniciá Daimon.</p>
      ) : status === null ? (
        <p className="px-4 py-3 text-xs text-ink-muted">Leyendo…</p>
      ) : status.locked ? (
        <div className="space-y-2 px-4 py-3">
          <p className="text-xs text-ink-muted">Las sesiones guardadas no se pueden leer desde esta compu. Empezar de nuevo las borra.</p>
          {asking === '*' ? (
            <div className="flex flex-wrap items-center gap-2">
              <Button variant="danger" disabled={busy} onClick={() => void run(async () => (await resetCookies(), reload(), 'Listo.'), 'No se pudo.')}>
                Sí, borrar
              </Button>
              <Button variant="ghost" disabled={busy} onClick={() => setAsking(null)}>
                Cancelar
              </Button>
            </div>
          ) : (
            <Button onClick={() => setAsking('*')}>Empezar de nuevo</Button>
          )}
        </div>
      ) : (
        <>
          {status.imported.map((item) => (
            <EngineRow key={item.domain} title={item.domain} detail={`${item.count} cookies · de ${item.source}`}>
              {asking === item.domain ? (
                <>
                  <Button
                    variant="danger"
                    disabled={busy}
                    onClick={() =>
                      void run(async () => {
                        await removeCookies(item.domain);
                        reload();
                        return `Se quitó la sesión de ${item.domain} del navegador de Daimon.`;
                      }, 'No se pudo quitar.')
                    }
                  >
                    Sí, quitar
                  </Button>
                  <Button variant="ghost" disabled={busy} onClick={() => setAsking(null)}>
                    Cancelar
                  </Button>
                </>
              ) : (
                <Button variant="ghost" disabled={busy} onClick={() => setAsking(item.domain)}>
                  Quitar
                </Button>
              )}
            </EngineRow>
          ))}
          <CookieImportForm profiles={status.profiles} busy={busy} onImport={importar} />
        </>
      )}
      {result && (
        <p role={result.ok ? 'status' : 'alert'} className={`px-4 py-2.5 text-xs ${result.ok ? 'text-ink-soft' : 'text-red-400'}`}>
          {result.text}
        </p>
      )}
    </EngineTiles>
  );
}
