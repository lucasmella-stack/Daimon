import { useEffect, useState } from 'react';

import { fetchCookies, importCookies, importSummary, isCookiesStatus, type CookiesStatus } from '../../app/cookiesApi';
import { embeddedBrowser } from '../../app/embeddedBrowser';
import { messageOf } from '../../app/errorText';
import { CookieImportForm } from '../settings/CookieImportForm';
import { Modal } from '../ui/Modal';

/** El sitio de la página abierta, para no tener que escribirlo. */
function siteOf(url: string | null): string {
  if (!url || !URL.canParse(url)) return '';
  const host = new URL(url).hostname.replace(/^www\./, '');
  return host.includes('.') && !/^[\d.]+$/.test(host) && !host.endsWith('.localhost') ? host : '';
}

/** Importar cookies desde el menú del Navegador: la misma importación de Ajustes, y además entran ya en la página. */
export function BrowserCookiesDialog({ open, url, onClose, onLoaded }: { open: boolean; url: string | null; onClose: () => void; onLoaded: () => void }) {
  const [status, setStatus] = useState<CookiesStatus | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!open) return;
    setProblem(null);
    setDone(null);
    fetchCookies()
      .then((next) => {
        if (!isCookiesStatus(next)) throw new Error('Este host todavía no importa sesiones: actualizá y reiniciá Daimon.');
        setStatus(next);
        if (next.locked) setProblem('Las sesiones guardadas no se pueden leer desde esta compu. Se arregla en Ajustes, en «Tus sesiones».');
      })
      .catch((error: unknown) => setProblem(messageOf(error)));
  }, [open]);

  const run = async (profile: string, domains: string[]): Promise<boolean> => {
    setBusy(true);
    setProblem(null);
    setDone(null);
    try {
      const answer = await importCookies(profile, domains);
      const brought = answer.imported.filter((item) => item.count > 0).map((item) => item.domain);
      if (brought.length > 0) {
        await embeddedBrowser.loadCookies(brought);
        onLoaded();
      }
      setDone(importSummary(answer));
      return true;
    } catch (error) {
      setProblem(messageOf(error));
      return false;
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      size="sm"
      title="Importar cookies"
      help="Trae tu sesión de los sitios que elijas, para no iniciarla de nuevo. Sólo esos sitios; también le sirve al navegador del agente. Nunca van a un modelo. Para sacarlas de acá: «Borrar datos de navegación»."
    >
      {status && !status.locked && (
        <CookieImportForm key={siteOf(url)} className="space-y-2" profiles={status.profiles} busy={busy} initialDomains={siteOf(url)} onImport={run} />
      )}
      {!status && !problem && <p className="text-xs text-ink-muted">Leyendo…</p>}
      {done && <p role="status" className="pt-2.5 text-xs text-ink-soft">{done}</p>}
      {problem && <p role="alert" className="pt-2.5 text-xs text-red-400">{problem}</p>}
    </Modal>
  );
}
