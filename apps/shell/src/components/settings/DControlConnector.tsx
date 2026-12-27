import { useEffect, useState } from 'react';

import { fetchDControlStatus, saveDControl, testDControl, type DControlStatus } from '../../app/dControlApi';
import { announceDControlChange } from '../../app/dControlConnected';
import { Button } from '../ui/panel';
import { StatusDot } from '../ui/StatusDot';
import { messageOf } from '../../app/errorText';

function originOf(value: string): string | null {
  try {
    return new URL(value.trim()).origin;
  } catch {
    return null;
  }
}

const INPUT =
  'w-full rounded-lg bg-field px-3 py-1.5 text-xs text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent placeholder:text-ink-faint';

type Result = { ok: true; text: string } | { ok: false; text: string } | null;

/**
 * El formulario del conector D-Control. El token se escribe y viaja al host al guardar; nunca se
 * vuelve a mostrar: guardado, sólo dice "•••• guardado".
 */
export function DControlConnector() {
  const [status, setStatus] = useState<DControlStatus | null>(null);
  const [url, setUrl] = useState('');
  const [token, setToken] = useState('');
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<Result>(null);

  useEffect(() => {
    let alive = true;
    fetchDControlStatus()
      .then((s) => {
        if (!alive) return;
        setStatus(s);
        setUrl(s.url);
      })
      .catch(() => alive && setResult({ ok: false, text: 'No se pudo leer la conexión con D-Control.' }));
    return () => {
      alive = false;
    };
  }, []);

  const save = async () => {
    setBusy(true);
    setResult(null);
    try {
      const saved = await saveDControl(url.trim(), token.trim());
      setStatus(saved);
      setUrl(saved.url);
      setToken('');
      announceDControlChange();
    } catch (error) {
      setResult({ ok: false, text: messageOf(error, 'No se pudo guardar.') });
    } finally {
      setBusy(false);
    }
  };

  const test = async () => {
    setBusy(true);
    setResult(null);
    try {
      const answer = await testDControl();
      setResult(
        answer.ok
          ? { ok: true, text: `Conectado (${answer.role}: ${answer.scopes.join(', ') || 'sin permisos'})` }
          : { ok: false, text: answer.error },
      );
    } catch (error) {
      setResult({ ok: false, text: messageOf(error, 'No se pudo probar.') });
    } finally {
      setBusy(false);
    }
  };

  const configured = status?.configured === true;
  // Cambiar el origen sin token nuevo mandaría el token guardado a otro servidor: el host lo rechaza.
  const needsToken = configured && !token.trim() && originOf(url) !== originOf(status?.url ?? '');
  return (
    <form
      className="mt-3 space-y-2"
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      <label className="block text-xs text-ink-muted">
        <span className="mb-1 block">URL</span>
        <input
          type="text"
          inputMode="url"
          aria-label="URL"
          value={url}
          autoComplete="off"
          placeholder="https://dcontrol.ejemplo.com"
          onChange={(e) => setUrl(e.target.value)}
          className={INPUT}
        />
      </label>
      <label className="block text-xs text-ink-muted">
        <span className="mb-1 flex items-center justify-between">
          <span>Token</span>
          {configured && <span className="text-ink-faint">•••• guardado</span>}
        </span>
        <input
          type="password"
          aria-label="Token"
          value={token}
          autoComplete="new-password"
          placeholder={configured ? 'Vacío = conservar el guardado' : 'Token de D-Control'}
          onChange={(e) => setToken(e.target.value)}
          className={INPUT}
        />
      </label>
      {needsToken && <p className="text-xs text-ink-muted">Escribí el token de nuevo al cambiar la URL</p>}
      <div className="flex items-center gap-2">
        <Button type="submit" variant="primary" disabled={busy || !url.trim() || (!configured && !token.trim()) || needsToken}>
          Guardar
        </Button>
        <Button disabled={busy || !configured} onClick={() => void test()}>
          Probar conexión
        </Button>
        {result && (
          <span
            role={result.ok ? 'status' : 'alert'}
            className={`flex items-center gap-1.5 text-xs ${result.ok ? 'text-ink-soft' : 'text-red-400'}`}
          >
            <StatusDot status={result.ok ? 'up' : 'down'} />
            {result.text}
          </span>
        )}
      </div>
    </form>
  );
}
