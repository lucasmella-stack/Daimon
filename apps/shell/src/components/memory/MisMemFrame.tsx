import { useCallback, useEffect, useRef, useState } from 'react';

import { getBackendHost } from '../../app/remote';
import { isLightTheme, type EditorTheme } from '../../app/themes';
import { Button } from '../ui/panel';
import { MISMEM_VIEWER_URL } from '../../voice/endpoints';

type Reachability = 'checking' | 'up' | 'down';

const THIS_PC_HOSTS = new Set(['localhost', '127.0.0.1', 'tauri.localhost']);

function runsOnThisPc(): boolean {
  return !getBackendHost() && THIS_PC_HOSTS.has(window.location.hostname);
}

/** misMEM sólo tiene claro y oscuro; los temas de Daimon caen en uno de los dos. */
function viewerTheme(): 'light' | 'dark' {
  return isLightTheme(document.documentElement.dataset.theme as EditorTheme) ? 'light' : 'dark';
}

function Notice({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 p-8 text-center text-sm text-txt-muted">
      {children}
    </div>
  );
}

/**
 * La interfaz real de misMEM, no una copia: la sirve la puerta local del host,
 * que pone la clave. Un iframe no avisa si no cargó, por eso se prueba antes;
 * `no-cors` alcanza porque sólo importa si el puerto contesta.
 */
export function MisMemFrame() {
  const [thisPc] = useState(runsOnThisPc);
  const [reachability, setReachability] = useState<Reachability>('checking');
  const frameRef = useRef<HTMLIFrameElement>(null);
  // El tema inicial va en la URL; los cambios, por mensaje: cambiar la URL recargaría la interfaz.
  const [src] = useState(() => `${MISMEM_VIEWER_URL}?theme=${viewerTheme()}`);

  const check = useCallback(async () => {
    setReachability('checking');
    try {
      await fetch(MISMEM_VIEWER_URL, { mode: 'no-cors', cache: 'no-store' });
      setReachability('up');
    } catch {
      setReachability('down');
    }
  }, []);

  useEffect(() => {
    if (thisPc) void check();
  }, [thisPc, check]);

  useEffect(() => {
    const observer = new MutationObserver(() => {
      frameRef.current?.contentWindow?.postMessage(
        { type: 'daimon-theme', theme: viewerTheme() },
        new URL(MISMEM_VIEWER_URL).origin,
      );
    });
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
    return () => observer.disconnect();
  }, []);

  if (!thisPc) return <Notice>misMEM sólo se abre en la PC donde corre Daimon.</Notice>;
  if (reachability === 'checking') return <Notice>Abriendo misMEM…</Notice>;
  if (reachability === 'down') {
    return (
      <Notice>
        <p>No se pudo abrir misMEM: el host de Daimon no responde.</p>
        <Button onClick={() => void check()}>Reintentar</Button>
      </Notice>
    );
  }
  return (
    <iframe
      ref={frameRef}
      src={src}
      title="misMEM"
      sandbox="allow-scripts allow-same-origin"
      className="min-h-0 w-full flex-1 border-0"
    />
  );
}
