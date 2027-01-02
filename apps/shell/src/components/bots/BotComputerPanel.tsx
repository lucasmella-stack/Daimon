import { IconCheck, IconDeviceDesktop, IconHandFinger, IconPlayerPlay, IconPlayerStop, IconX } from '@tabler/icons-react';
import { useCallback, useEffect, useState } from 'react';

import {
  createComputer,
  deleteComputer,
  fetchComputer,
  fetchViewer,
  setControl,
  startComputer,
  stopComputer,
  updateComputer,
  type ComputerStatus,
} from '../../app/botComputerApi';
import { fetchBotServers, type BotServers } from '../../app/botServersApi';
import { Button } from '../ui/panel';
import { BotComputerSessions } from './BotComputerSessions';
import { BotComputerSnapshots } from './BotComputerSnapshots';
import { BotComputerVault } from './BotComputerVault';
import { messageOf } from '../../app/errorText';
import { logger } from '../../app/logger';

/** Mientras se arma o arranca, el estado se relee cada 3 s. */
const SONDEO_MS = 3_000;

const ESTADO: Record<ComputerStatus['state'], string> = {
  sin_docker: 'sin Docker',
  sin_crear: 'sin computadora',
  creando: 'armándose…',
  arrancando: 'arrancando…',
  encendida: 'encendida',
  apagada: 'apagada',
  con_problemas: 'con problemas',
};

/**
 * La computadora del bot, al costado de su charla: su escritorio en vivo (noVNC). Mientras la usa el
 * bot, sólo se mira; «Tomar el control» te deja usar mouse y teclado, y el bot espera hasta «Ya terminé». Vive en un contenedor encerrado de esta compu (o de un servidor tuyo, más adelante).
 */
export function BotComputerPanel({
  botId,
  botName,
  requestAt = null,
  onDone,
  onClose,
}: {
  botId: string;
  botName: string;
  /** Cuándo el bot pidió el control en este turno: se relee el estado para mostrar el pedido. */
  requestAt?: number | null;
  /** «Ya terminé»: la computadora vuelve a ser del bot, y la charla le avisa que siga si la había pedido. */
  onDone?: () => void;
  onClose: () => void;
}) {
  const [status, setStatus] = useState<ComputerStatus | null>(null);
  const [viewer, setViewer] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [asking, setAsking] = useState(false);
  // Dónde crearla: esta compu (null) o un servidor. Se piden los lugares sólo si hace falta elegir.
  const [places, setPlaces] = useState<BotServers | null>(null);
  const [place, setPlace] = useState<string | null>(null);

  const leer = useCallback(async () => {
    try {
      const next = await fetchComputer(botId);
      setStatus(next);
      if (next.state === 'encendida' || next.state === 'arrancando') {
        const visor = await fetchViewer(botId).catch((cause: unknown) => {
          logger.warn('No se pudo pedir el visor de la computadora del bot:', cause);
          return null;
        });
        setViewer((actual) => (visor && actual !== visor.url ? visor.url : actual));
      } else {
        setViewer(null);
      }
    } catch (cause) {
      setError(messageOf(cause, 'No se pudo leer la computadora.'));
    }
  }, [botId]);

  useEffect(() => {
    setStatus(null);
    setViewer(null);
    void leer();
  }, [leer]);

  useEffect(() => {
    if (requestAt !== null) void leer();
  }, [requestAt, leer]);

  const sinCrear = status?.state === 'sin_crear';
  useEffect(() => {
    if (!sinCrear) return;
    fetchBotServers()
      .then((next) => {
        setPlaces(next);
        setPlace(next.local ? null : (next.servers[0]?.id ?? null));
      })
      .catch((cause: unknown) => {
        logger.warn('No se pudo leer dónde puede ir la computadora del bot; queda en esta PC:', cause);
        setPlaces({ local: true, servers: [] });
      });
  }, [sinCrear]);

  useEffect(() => {
    if (status?.state !== 'creando' && status?.state !== 'arrancando') return;
    const timer = window.setInterval(() => void leer(), SONDEO_MS);
    return () => window.clearInterval(timer);
  }, [status?.state, leer]);

  const hacer = async (accion: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    setAsking(false);
    try {
      await accion();
      await leer();
    } catch (cause) {
      setError(messageOf(cause, 'No se pudo.'));
    } finally {
      setBusy(false);
    }
  };

  const tomar = () => hacer(() => setControl(botId, true).then(() => setViewer(null)));
  const terminar = () =>
    hacer(async () => {
      await setControl(botId, false);
      setViewer(null);
      onDone?.();
    });

  const persona = status?.control === 'persona';
  const encendida = status?.state === 'encendida' || status?.state === 'arrancando';

  return (
    <aside aria-label={`Computadora de ${botName}`} className="flex min-h-0 min-w-0 flex-[3] flex-col border-l border-edge">
      <header className="flex shrink-0 items-center gap-2 border-b border-edge px-3 py-2">
        <IconDeviceDesktop size={16} className="shrink-0 text-ink-soft" aria-hidden />
        <p className="min-w-0 flex-1 truncate text-sm text-ink">
          Computadora de {botName}
          <span className="ml-2 text-2xs text-ink-faint">
            {status ? ESTADO[status.state] : 'leyendo…'}
            {status?.server ? ` · en ${status.server}` : ''}
          </span>
        </p>
        {/* Con un pedido del bot, el botón va en el aviso, al lado de lo que pide. */}
        {encendida && !(status?.request && !persona) && (
          <Button
            variant={persona ? 'primary' : 'secondary'}
            disabled={busy}
            onClick={() => void (persona ? terminar() : tomar())}
          >
            {persona ? <IconCheck size={14} aria-hidden /> : <IconHandFinger size={14} aria-hidden />}
            {persona ? 'Ya terminé' : 'Tomar el control'}
          </Button>
        )}
        {status?.state === 'encendida' && !persona && (
          <Button variant="ghost" disabled={busy} onClick={() => void hacer(() => stopComputer(botId))} title="Apagar">
            <IconPlayerStop size={14} aria-hidden />
          </Button>
        )}
        <button type="button" aria-label="Cerrar la computadora" onClick={onClose} className="rounded-md p-1 text-ink-muted hover:bg-field hover:text-ink">
          <IconX size={14} />
        </button>
      </header>

      {status?.request && !persona && (
        <div role="status" className="flex shrink-0 items-center gap-3 border-b border-edge bg-field px-3 py-2">
          <p className="min-w-0 flex-1 text-sm text-ink">
            <span className="text-ink-muted">{botName} te pide: </span>
            {status.request}
          </p>
          <Button variant="primary" disabled={busy} onClick={() => void tomar()}>
            Tomar el control
          </Button>
          <Button variant="ghost" disabled={busy} onClick={() => void terminar()}>
            Ya terminé
          </Button>
        </div>
      )}
      {status?.exists && status.outdated && !persona && (
        <div className="flex shrink-0 items-center gap-3 border-b border-edge px-3 py-2">
          <p className="min-w-0 flex-1 text-xs text-ink-muted">
            Hay un escritorio nuevo. Se rearma con su carpeta y sus sesiones; lo que tenga abierto se cierra.
          </p>
          <Button variant="secondary" disabled={busy} onClick={() => void hacer(() => updateComputer(botId).then(() => setViewer(null)))}>
            Actualizar
          </Button>
        </div>
      )}
      <div className="relative flex min-h-0 flex-1 flex-col items-center justify-center gap-2 p-3">
        {encendida && viewer ? (
          <>
            {/* Con la misma proporción que su pantalla (1280×800): el escritorio llena el cuadro, sin franjas. */}
            <iframe
              key={viewer}
              title={`Escritorio de ${botName}`}
              src={viewer}
              className={`aspect-[16/10] max-h-full w-full rounded-md border-none ${persona ? 'ring-2 ring-accent' : ''}`}
            />
            <p className="text-2xs text-ink-muted">
              {persona ? 'La estás usando vos: el bot espera.' : `Mirando: la usa ${botName}.`}
            </p>
          </>
        ) : (
          <div className="flex flex-col items-center justify-center gap-3 px-6 text-center">
            {status?.state === 'sin_docker' && (
              <p className="max-w-sm text-sm text-ink-muted">
                Esta compu no tiene Docker. Instalalo, o agregá un servidor tuyo en Conexiones → Servidores para que la computadora viva ahí.
              </p>
            )}
            {status?.state === 'sin_crear' && (
              <>
                <p className="max-w-sm text-sm text-ink-muted">
                  Una computadora propia para {botName}: un escritorio Linux encerrado donde opera con mouse y teclado. La ves acá y la podés
                  tomar cuando haga falta.
                </p>
                {places && places.servers.length > 0 && (
                  <div role="radiogroup" aria-label="Dónde crearla" className="flex flex-wrap justify-center gap-1.5">
                    {[...(places.local ? [{ id: null as string | null, name: 'Esta PC' }] : []), ...places.servers].map((lugar) => (
                      <button
                        key={lugar.id ?? 'local'}
                        type="button"
                        role="radio"
                        aria-checked={place === lugar.id}
                        onClick={() => setPlace(lugar.id)}
                        className={`rounded-md px-2.5 py-1 text-xs transition ${
                          place === lugar.id ? 'bg-ink text-surface' : 'text-ink-muted hover:bg-field hover:text-ink'
                        }`}
                      >
                        {lugar.name}
                      </button>
                    ))}
                  </div>
                )}
                <Button variant="primary" disabled={busy || places === null} onClick={() => void hacer(() => createComputer(botId, place))}>
                  Crear su computadora
                </Button>
              </>
            )}
            {status?.state === 'creando' && (
              <p className="max-w-sm text-sm text-ink-muted">Armando la computadora… La primera vez baja lo necesario y tarda unos minutos.</p>
            )}
            {status?.state === 'apagada' && (
              <Button variant="primary" disabled={busy} onClick={() => void hacer(() => startComputer(botId))}>
                <IconPlayerPlay size={14} aria-hidden />
                Encender
              </Button>
            )}
            {status?.state === 'con_problemas' && (
              <p className="max-w-sm text-sm text-ink-muted">La computadora no responde. Probá apagarla y encenderla.</p>
            )}
            {status?.exists && status.state === 'apagada' && (
              <div className="pt-4">
                {asking ? (
                  <div className="flex flex-wrap items-center justify-center gap-2">
                    <span className="text-xs text-ink-muted">¿Borrar la computadora y todo lo que tiene adentro?</span>
                    <Button variant="danger" disabled={busy} onClick={() => void hacer(() => deleteComputer(botId))}>
                      Sí, borrar
                    </Button>
                    <Button variant="ghost" disabled={busy} onClick={() => setAsking(false)}>
                      Cancelar
                    </Button>
                  </div>
                ) : (
                  <Button variant="ghost" onClick={() => setAsking(true)}>
                    Borrar la computadora
                  </Button>
                )}
              </div>
            )}
          </div>
        )}
      </div>
      {status?.state === 'encendida' && !persona && <BotComputerSessions botId={botId} botName={botName} />}
      {status?.exists && <BotComputerVault botId={botId} botName={botName} />}
      {status?.exists && <BotComputerSnapshots botId={botId} onRestored={() => {
            // Al volver a encenderse cambian sus puertos: el visor se pide de nuevo.
            setViewer(null);
            void leer();
          }} />}
      {(error || status?.error) && (
        <p role="alert" className="shrink-0 border-t border-edge px-3 py-2 text-xs text-red-400">
          {error ?? status?.error}
        </p>
      )}
    </aside>
  );
}
