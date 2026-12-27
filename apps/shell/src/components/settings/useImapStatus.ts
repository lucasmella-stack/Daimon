import { useCallback, useEffect, useRef, useState } from 'react';

import { fetchImapStatus, type ImapStatus } from '../../app/imapApi';
import type { EngineDot } from '../stack/EngineTiles';

/** Lee las cuentas IMAP del host y las vuelve a leer cuando se pide. `null` mientras no contestó. */
export function useImapStatus(): { status: ImapStatus | null; failed: boolean; reload: () => void } {
  const [status, setStatus] = useState<ImapStatus | null>(null);
  const [failed, setFailed] = useState(false);
  const alive = useRef(true);
  const reload = useCallback(() => {
    fetchImapStatus()
      .then((next) => {
        if (!alive.current) return;
        // Un host viejo no tiene esta ruta: lo que no trae la forma esperada no cuenta.
        if (next && Array.isArray(next.accounts) && Array.isArray(next.providers)) {
          setStatus(next);
          setFailed(false);
        } else {
          setFailed(true);
        }
      })
      .catch(() => alive.current && setFailed(true));
  }, []);
  useEffect(() => {
    alive.current = true;
    reload();
    return () => {
      alive.current = false;
    };
  }, [reload]);
  return { status, failed, reload };
}

/** Lo que dice la cajita cerrada de «Otra cuenta». */
export function imapTileState(status: ImapStatus | null, failed: boolean): [string, EngineDot] {
  if (failed) return ['no disponible', 'falta'];
  if (status === null) return ['leyendo…', 'falta'];
  if (status.locked) return ['no se puede leer', 'problema'];
  const n = status.accounts.length;
  if (n === 0) return ['iCloud, Yahoo y más', 'falta'];
  return [n === 1 ? '1 cuenta' : `${n} cuentas`, 'en uso'];
}
