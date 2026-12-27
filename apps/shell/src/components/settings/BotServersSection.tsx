import { IconServer2 } from '@tabler/icons-react';
import { useCallback, useEffect, useState, type FormEvent } from 'react';

import {
  addBotServer,
  fetchBotServers,
  fetchFingerprints,
  fetchServerFingerprints,
  removeBotServer,
  trustServer,
  type BotServers,
} from '../../app/botServersApi';
import { messageOf } from '../../app/errorText';
import { EngineRow, EngineTiles, type EngineDot } from '../stack/EngineTiles';
import { Button, FOCUS_RING } from '../ui/panel';

const INPUT = `w-full rounded-lg bg-field px-3 py-1.5 text-xs text-ink placeholder:text-ink-faint ${FOCUS_RING}`;

function tileState(status: BotServers | null, failed: boolean): [string, EngineDot] {
  if (failed) return ['no disponible', 'falta'];
  if (status === null) return ['leyendo…', 'falta'];
  const n = status.servers.length;
  if (n === 0) return ['sin servidores', 'falta'];
  return [n === 1 ? '1 servidor' : `${n} servidores`, 'en uso'];
}

/** Lo que se está confirmando: la huella de un servidor nuevo o la nueva de uno que ya estaba. */
type Pending =
  | { kind: 'new'; name: string; address: string; fingerprints: string[] }
  | { kind: 'renew'; id: string; name: string; fingerprints: string[] };

/** Las huellas a confirmar, para leerlas contra las del servidor. */
function FingerprintList({ fingerprints }: { fingerprints: string[] }) {
  return (
    <ul className="space-y-0.5 font-mono text-2xs text-ink-soft">
      {fingerprints.map((f) => (
        <li key={f} className="break-all">
          {f}
        </li>
      ))}
    </ul>
  );
}

/**
 * Los servidores donde pueden vivir las computadoras de los bots. Daimon entra con tu ssh y tus llaves
 * (no guarda ninguna) y sólo a un servidor cuya huella conocías o confirmaste acá.
 */
export function BotServersSection() {
  const [open, setOpen] = useState(false);
  const [status, setStatus] = useState<BotServers | null>(null);
  const [failed, setFailed] = useState(false);
  const [name, setName] = useState('');
  const [address, setAddress] = useState('');
  const [pending, setPending] = useState<Pending | null>(null);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null);
  const [asking, setAsking] = useState<string | null>(null);

  const reload = useCallback(() => {
    fetchBotServers()
      .then((next) => {
        setStatus(next);
        setFailed(false);
      })
      .catch(() => setFailed(true));
  }, []);
  useEffect(reload, [reload]);

  const run = async (action: () => Promise<string | null>, fallback: string) => {
    setBusy(true);
    setResult(null);
    setAsking(null);
    try {
      const text = await action();
      if (text) setResult({ ok: true, text });
    } catch (error) {
      setResult({ ok: false, text: messageOf(error, fallback) });
    } finally {
      setBusy(false);
    }
  };

  const agregar = async (nombre: string, direccion: string, huellas: string[]) => {
    const nuevo = await addBotServer(nombre, direccion, huellas);
    setName('');
    setAddress('');
    setPending(null);
    reload();
    return `Listo: ${nuevo.name} ya puede tener computadoras de bots.`;
  };

  const mirar = (event: FormEvent) => {
    event.preventDefault();
    void run(async () => {
      const vista = await fetchFingerprints(address);
      // Ya la conocías (está en tu known_hosts): no hay nada que confirmar.
      if (vista.known) return agregar(name, vista.address, []);
      setPending({ kind: 'new', name, address: vista.address, fingerprints: vista.fingerprints });
      return null;
    }, 'No se pudo llegar al servidor.');
  };

  const [estado, punto] = tileState(status, failed);

  return (
    <EngineTiles
      label="Computadoras de los bots"
      tiles={[
        {
          id: 'servers',
          name: 'Servidores',
          logo: <IconServer2 aria-hidden size={18} className="shrink-0 text-ink-soft" />,
          status: estado,
          dot: punto,
          hint: 'Para que las computadoras de los bots vivan en un servidor tuyo. Hace falta Docker allá y que «ssh usuario@servidor» entre desde esta compu sin pedir contraseña. Daimon usa tus llaves y no guarda ninguna.',
        },
      ]}
      selected={open ? 'servers' : null}
      onSelect={() => setOpen((actual) => !actual)}
      add={{ what: 'un servidor', open: () => setOpen(true) }}
    >
      {failed ? (
        <p className="px-4 py-3 text-xs text-ink-muted">Este host todavía no maneja servidores: actualizá y reiniciá Daimon.</p>
      ) : status === null ? (
        <p className="px-4 py-3 text-xs text-ink-muted">Leyendo…</p>
      ) : (
        <>
          {status.servers.map((server) => (
            <EngineRow key={server.id} title={server.name} detail={server.address}>
              {asking === server.id ? (
                <>
                  <Button
                    variant="danger"
                    disabled={busy}
                    onClick={() =>
                      void run(async () => {
                        await removeBotServer(server.id);
                        reload();
                        return `Se quitó ${server.name}.`;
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
                <>
                  <Button
                    variant="ghost"
                    disabled={busy}
                    title="Si reinstalaste el servidor, su huella cambia"
                    onClick={() =>
                      void run(async () => {
                        const vista = await fetchServerFingerprints(server.id);
                        setPending({ kind: 'renew', id: server.id, name: server.name, fingerprints: vista.fingerprints });
                        return null;
                      }, 'No se pudo llegar al servidor.')
                    }
                  >
                    Huella
                  </Button>
                  <Button variant="ghost" disabled={busy} onClick={() => setAsking(server.id)}>
                    Quitar
                  </Button>
                </>
              )}
            </EngineRow>
          ))}
          {pending ? (
            <div className="space-y-2 px-4 py-3">
              <p className="text-xs text-ink">
                {pending.kind === 'new'
                  ? `Es la primera vez que Daimon entra a ${pending.address}. Estas son sus huellas:`
                  : `Las huellas que muestra hoy ${pending.name}:`}
              </p>
              <FingerprintList fingerprints={pending.fingerprints} />
              <p className="text-xs text-ink-muted">
                Comparalas con las del servidor (en el servidor: <code className="text-ink-soft">ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub</code>). Si
                no coinciden, no sigas: podría ser otro.
              </p>
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  variant="primary"
                  disabled={busy}
                  onClick={() =>
                    void run(async () => {
                      if (pending.kind === 'new') return agregar(pending.name, pending.address, pending.fingerprints);
                      await trustServer(pending.id, pending.fingerprints);
                      setPending(null);
                      return `Listo: ${pending.name} vuelve a estar confirmado.`;
                    }, 'No se pudo confirmar.')
                  }
                >
                  {busy ? 'Probando…' : 'Son las de mi servidor'}
                </Button>
                <Button variant="ghost" disabled={busy} onClick={() => setPending(null)}>
                  Cancelar
                </Button>
              </div>
            </div>
          ) : (
            <form className="space-y-2 px-4 py-3" onSubmit={mirar}>
              <input
                aria-label="Nombre del servidor"
                placeholder="Nombre (Hetzner, oficina…)"
                autoComplete="off"
                value={name}
                onChange={(e) => setName(e.target.value)}
                className={INPUT}
              />
              <input
                aria-label="Dirección del servidor"
                placeholder="usuario@servidor o usuario@servidor:puerto"
                autoComplete="off"
                spellCheck={false}
                value={address}
                onChange={(e) => setAddress(e.target.value)}
                className={INPUT}
              />
              <Button type="submit" variant="primary" disabled={busy || !address.trim()}>
                {busy ? 'Conectando…' : 'Agregar'}
              </Button>
            </form>
          )}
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
