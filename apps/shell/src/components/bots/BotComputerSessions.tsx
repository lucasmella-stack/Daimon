import { useEffect, useState } from 'react';

import { sendSessions } from '../../app/botComputerApi';
import { fetchCookies, isCookiesStatus } from '../../app/cookiesApi';
import { Button } from '../ui/panel';
import { messageOf } from '../../app/errorText';

/**
 * Tus sesiones en el navegador de la computadora del bot: elegís sitios de los que ya trajiste a Daimon
 * (Conexiones → Navegador) y el bot entra a ellos como vos. Para guardarlas se cierra su navegador.
 */
export function BotComputerSessions({ botId, botName }: { botId: string; botName: string }) {
  const [open, setOpen] = useState(false);
  const [domains, setDomains] = useState<string[] | null>(null);
  const [chosen, setChosen] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null);

  useEffect(() => {
    if (!open) return;
    fetchCookies()
      .then((status) => setDomains(isCookiesStatus(status) && !status.locked ? status.imported.map((d) => d.domain) : []))
      .catch(() => setDomains([]));
  }, [open]);

  const toggle = (domain: string) =>
    setChosen((actual) => (actual.includes(domain) ? actual.filter((d) => d !== domain) : [...actual, domain]));

  const send = async () => {
    setBusy(true);
    setResult(null);
    try {
      const { sites } = await sendSessions(botId, chosen);
      const total = Object.values(sites).reduce((a, b) => a + b, 0);
      setResult({ ok: true, text: `Listo: ${total} cookies de ${Object.keys(sites).join(', ')} en su navegador.` });
      setChosen([]);
    } catch (error) {
      setResult({ ok: false, text: messageOf(error, 'No se pudieron llevar las sesiones.') });
    } finally {
      setBusy(false);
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
        Tus sesiones
      </button>
      {open && (
        <div className="space-y-2 px-3 pb-3">
          {domains === null ? (
            <p className="text-2xs text-ink-faint">Leyendo…</p>
          ) : domains.length === 0 ? (
            <p className="text-2xs text-ink-faint">Todavía no trajiste sesiones a Daimon: hacelo en Conexiones → Navegador.</p>
          ) : (
            <>
              <p className="text-2xs text-ink-muted">
                {botName} va a entrar a estos sitios como vos, con tu cuenta. Elegí sólo los que necesita.
              </p>
              <div className="flex flex-wrap gap-1.5">
                {domains.map((domain) => (
                  <button
                    key={domain}
                    type="button"
                    role="checkbox"
                    aria-checked={chosen.includes(domain)}
                    onClick={() => toggle(domain)}
                    className={`rounded-md px-2 py-1 text-xs transition ${
                      chosen.includes(domain) ? 'bg-ink text-surface' : 'text-ink-muted hover:bg-field hover:text-ink'
                    }`}
                  >
                    {domain}
                  </button>
                ))}
              </div>
              <Button variant="primary" disabled={busy || chosen.length === 0} onClick={() => void send()}>
                {busy ? 'Llevando…' : 'Llevar a su navegador'}
              </Button>
              <p className="text-2xs text-ink-faint">Se cierra su navegador para guardarlas.</p>
            </>
          )}
          {result && (
            <p role={result.ok ? 'status' : 'alert'} className={`text-xs ${result.ok ? 'text-ink-soft' : 'text-red-400'}`}>
              {result.text}
            </p>
          )}
        </div>
      )}
    </div>
  );
}
