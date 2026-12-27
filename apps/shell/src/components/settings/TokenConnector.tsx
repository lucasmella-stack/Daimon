import { useState, type ReactNode } from 'react';

import type { Connector, TokenConnectorId } from '../../app/connectors';
import {
  connectWithToken,
  disconnectTokenConnector,
  resetTokenConnectors,
  testTokenConnector,
} from '../../app/connectorsApi';
import { messageOf } from '../../app/errorText';
import { Button } from '../ui/panel';
import { StatusDot } from '../ui/StatusDot';

const INPUT =
  'w-full rounded-lg bg-field px-3 py-1.5 text-xs text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent placeholder:text-ink-faint';

type Result = { ok: boolean; text: string } | null;

/**
 * Un complemento que se conecta con un token de API. El token se escribe una vez: el host lo
 * comprueba con el servicio y, si sirve, lo guarda cifrado. Nunca vuelve a esta pantalla.
 *
 * Desconectar borra el token de esta compu; en el servicio sigue existiendo y se dice.
 */
export function TokenConnector({
  connector,
  connected,
  available,
  locked,
  onChanged,
  back,
}: {
  connector: Connector & { id: TokenConnectorId; token: NonNullable<Connector['token']> };
  connected: boolean;
  /** El host puede guardar tokens (tiene `cryptography`). */
  available: boolean;
  /** Los tokens guardados no se pueden abrir: sólo queda empezar de nuevo. */
  locked: boolean;
  onChanged: () => void;
  /** Para volver a la otra forma de conectar, si la hay: va al lado de «Conectar». */
  back?: ReactNode;
}) {
  const [token, setToken] = useState('');
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<Result>(null);
  const [asking, setAsking] = useState<'disconnect' | 'reset' | null>(null);

  const run = async (action: () => Promise<Result>, fallback: string) => {
    setBusy(true);
    setResult(null);
    setAsking(null);
    try {
      setResult(await action());
    } catch (error) {
      setResult({ ok: false, text: messageOf(error, fallback) });
    } finally {
      setBusy(false);
    }
  };

  const connect = () => {
    const value = token.trim();
    // El token no se queda en pantalla: el campo se vacía antes de pedir nada.
    setToken('');
    return run(async () => {
      const answer = await connectWithToken(connector.id, value);
      onChanged();
      return { ok: true, text: `Conectado: ${answer.identity}` };
    }, 'No se pudo conectar.');
  };

  const test = () =>
    run(async () => {
      const answer = await testTokenConnector(connector.id);
      return answer.ok ? { ok: true, text: `Conectado: ${answer.identity}` } : { ok: false, text: answer.error };
    }, 'No se pudo probar la conexión.');

  const disconnect = () =>
    run(async () => {
      await disconnectTokenConnector(connector.id);
      onChanged();
      return {
        ok: true,
        text: `El token se borró de esta compu. En ${connector.label} sigue existiendo: borralo ahí si ya no lo usás.`,
      };
    }, 'No se pudo desconectar.');

  const reset = () =>
    run(async () => {
      await resetTokenConnectors();
      onChanged();
      return { ok: true, text: 'Listo: ya podés conectar de nuevo.' };
    }, 'No se pudo empezar de nuevo.');

  const feedback = result && (
    <p role={result.ok ? 'status' : 'alert'} className={`flex items-start gap-1.5 text-xs ${result.ok ? 'text-ink-soft' : 'text-red-400'}`}>
      <span className="mt-1 shrink-0">
        <StatusDot status={result.ok ? 'up' : 'down'} />
      </span>
      {result.text}
    </p>
  );

  if (!available) {
    return (
      <p className="text-xs text-ink-muted">
        El host no puede guardar tokens todavía: le falta una dependencia. Corré <code className="rounded bg-edge px-1 py-0.5">uv sync --inexact</code> en
        services/host y reiniciá Daimon.
      </p>
    );
  }

  if (locked) {
    return (
      <div className="space-y-2">
        <p className="text-xs text-ink-muted">
          Los tokens guardados no se pueden leer desde esta compu. Empezar de nuevo borra los tokens de todas las conexiones; después hay que
          volver a conectarlos.
        </p>
        {asking === 'reset' ? (
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-xs text-ink-muted">¿Borrar todos los tokens guardados?</span>
            <Button variant="danger" onClick={() => void reset()} disabled={busy}>
              Sí, borrar
            </Button>
            <Button variant="ghost" onClick={() => setAsking(null)} disabled={busy}>
              Cancelar
            </Button>
          </div>
        ) : (
          <Button onClick={() => setAsking('reset')} disabled={busy}>
            Empezar de nuevo
          </Button>
        )}
        {feedback}
      </div>
    );
  }

  if (connected) {
    return (
      <div className="space-y-2">
        <p className="text-xs text-ink-muted">
          El token está guardado cifrado en esta compu. Por ahora sólo queda conectado y comprobado: todavía ninguna herramienta de Daimon lo usa.
        </p>
        {asking === 'disconnect' ? (
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-xs text-ink-muted">¿Borrar el token de esta compu?</span>
            <Button variant="danger" onClick={() => void disconnect()} disabled={busy}>
              Sí, desconectar
            </Button>
            <Button variant="ghost" onClick={() => setAsking(null)} disabled={busy}>
              Cancelar
            </Button>
          </div>
        ) : (
          <div className="flex flex-wrap items-center gap-2">
            <Button onClick={() => void test()} disabled={busy}>
              Probar conexión
            </Button>
            <Button variant="ghost" onClick={() => setAsking('disconnect')} disabled={busy}>
              Desconectar
            </Button>
          </div>
        )}
        {feedback}
      </div>
    );
  }

  return (
    <form
      className="space-y-2"
      onSubmit={(event) => {
        event.preventDefault();
        if (token.trim()) void connect();
      }}
    >
      <input
        type="password"
        aria-label="Token"
        value={token}
        autoComplete="new-password"
        placeholder={`Token de ${connector.label}`}
        onChange={(event) => setToken(event.target.value)}
        className={INPUT}
      />
      <div className="flex flex-wrap items-center gap-2">
        <Button type="submit" variant="primary" disabled={busy || !token.trim()}>
          Conectar
        </Button>
        <a
          href={connector.token.where}
          target="_blank"
          rel="noreferrer"
          aria-label={`Dónde se crea el token de ${connector.label}`}
          className="text-xs text-ink-muted underline-offset-2 hover:text-ink hover:underline"
        >
          Crear el token
        </a>
        {back}
      </div>
      {feedback}
    </form>
  );
}
