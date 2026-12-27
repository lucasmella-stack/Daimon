import { useEffect, useState } from 'react';

import { fetchJson } from '../app/http';
import { logger } from '../app/logger';
import { LOCAL_HOST_BASE_URL } from '../voice/endpoints';

interface WorkspaceWire {
  install_root: string;
  name: string;
}

const STORAGE_KEY = 'daimon.install-root';
const RETRY_MS = 2000;

/**
 * Raíz de la instalación según el host.
 *
 * El panel de repositorios la necesita para reconocer que la ruta absoluta del
 * checkout y `.` son el mismo proyecto. Arranca sembrada desde `localStorage`
 * (una raíz ya conocida de una sesión anterior) para no mostrar un grupo
 * duplicado durante el round-trip inicial, y reintenta cada RETRY_MS hasta el
 * primer éxito: el shell monta apenas se abre la ventana y el host Python
 * puede todavía no estar respondiendo (levanta en paralelo, es una app
 * Tauri) — un solo fetch fallido no puede dejar `installRoot` en '' para toda
 * la sesión. Mismo patrón que `useHost`, que ya poletea por esta razón.
 */
export function useInstallRoot(): string {
  const [root, setRoot] = useState(() => localStorage.getItem(STORAGE_KEY) ?? '');

  useEffect(() => {
    let cancelled = false;
    let timer: number | undefined;

    const load = async () => {
      try {
        const wire = await fetchJson<WorkspaceWire>(`${LOCAL_HOST_BASE_URL}/v1/editor/workspace`);
        if (cancelled) return;
        setRoot(wire.install_root);
        localStorage.setItem(STORAGE_KEY, wire.install_root);
        // Ya tenemos la raíz: cortar el reintento, no seguir molestando al host.
        if (timer !== undefined) {
          window.clearInterval(timer);
          timer = undefined;
        }
      } catch (cause) {
        // No se traga: sin la raíz el panel degrada, y hay que poder verlo.
        // El próximo tick del interval reintenta solo si el host seguía
        // arrancando; si nunca arranca, el warning queda en consola.
        if (!cancelled) {
          logger.warn('No se pudo leer la raíz de la instalación del host:', cause);
        }
      }
    };

    void load();
    timer = window.setInterval(() => void load(), RETRY_MS);
    return () => {
      cancelled = true;
      if (timer !== undefined) window.clearInterval(timer);
    };
  }, []);

  return root;
}
