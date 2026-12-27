import { useEffect, useState } from 'react';

import { fetchDControlStatus } from './dControlApi';

/** Se dispara al guardar el conector: la pestaña Servidores aparece sin reiniciar la app. */
export const D_CONTROL_CHANGED = 'daimon:d-control-changed';

export function announceDControlChange(): void {
  window.dispatchEvent(new Event(D_CONTROL_CHANGED));
}

/**
 * Si hay un D-Control conectado. La pestaña Servidores sólo existe en ese caso: sin conector era
 * una pestaña de arriba que abría un cartel de «conectalo».
 * Si el host no contesta se toma como no conectado: no se dibuja una pestaña que no va a abrir.
 */
export function useDControlConnected(): boolean {
  const [connected, setConnected] = useState(false);
  useEffect(() => {
    let alive = true;
    const read = () => {
      fetchDControlStatus()
        .then((status) => alive && setConnected(status.configured))
        .catch(() => alive && setConnected(false));
    };
    read();
    window.addEventListener(D_CONTROL_CHANGED, read);
    return () => {
      alive = false;
      window.removeEventListener(D_CONTROL_CHANGED, read);
    };
  }, []);
  return connected;
}
