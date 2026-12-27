import { useCallback, useEffect, useRef, useState } from 'react';

import { fetchDControlStatus, testDControl } from '../../app/dControlApi';
import { getBackendHost } from '../../app/remote';
import { D_CONTROL_URL } from '../../voice/endpoints';
import { Button } from '../ui/panel';

type State =
  | { kind: 'checking' }
  | { kind: 'unconfigured' }
  | { kind: 'down'; reason: string }
  | { kind: 'up' };

const THIS_PC_HOSTS = new Set(['localhost', '127.0.0.1', 'tauri.localhost']);
const GATE_ORIGIN = new URL(D_CONTROL_URL).origin;

function runsOnThisPc(): boolean {
  return !getBackendHost() && THIS_PC_HOSTS.has(window.location.hostname);
}

/** D-Control entiende los temas de Daimon y los mapea él mismo: se le pasa el nombre tal cual. */
function daimonTheme(): string {
  return document.documentElement.dataset.theme || 'dark';
}

function Notice({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 p-8 text-center text-sm text-txt-muted">
      {children}
    </div>
  );
}

/**
 * La web real de D-Control, no una copia: la sirve la puerta local del host, que pone el token
 * (el navegador nunca lo ve). Antes de mostrarla se mira que haya conector, que la puerta conteste
 * (un iframe no avisa si no cargó; `no-cors` alcanza) y que D-Control responda con ese token.
 */
export function DControlFrame({ onOpenSettings }: { onOpenSettings: () => void }) {
  const [thisPc] = useState(runsOnThisPc);
  const [state, setState] = useState<State>({ kind: 'checking' });
  const frameRef = useRef<HTMLIFrameElement>(null);
  // El tema inicial va en la URL; los cambios, por mensaje: cambiar la URL recargaría la web.
  const [src] = useState(() => `${D_CONTROL_URL}?theme=${encodeURIComponent(daimonTheme())}`);

  const check = useCallback(async () => {
    setState({ kind: 'checking' });
    try {
      const status = await fetchDControlStatus();
      if (!status.configured) return setState({ kind: 'unconfigured' });
    } catch {
      return setState({ kind: 'down', reason: 'No se pudo abrir D-Control: el host de Daimon no responde.' });
    }
    try {
      await fetch(D_CONTROL_URL, { mode: 'no-cors', cache: 'no-store' });
    } catch {
      return setState({ kind: 'down', reason: 'No se pudo abrir D-Control: el host de Daimon no responde.' });
    }
    try {
      const test = await testDControl();
      setState(test.ok ? { kind: 'up' } : { kind: 'down', reason: test.error });
    } catch {
      setState({ kind: 'down', reason: 'No se pudo abrir D-Control: el host de Daimon no responde.' });
    }
  }, []);

  useEffect(() => {
    if (thisPc) void check();
  }, [thisPc, check]);

  useEffect(() => {
    const observer = new MutationObserver(() => {
      frameRef.current?.contentWindow?.postMessage({ type: 'daimon-theme', theme: daimonTheme() }, GATE_ORIGIN);
    });
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
    return () => observer.disconnect();
  }, []);

  if (!thisPc) return <Notice>D-Control sólo se abre en la PC donde corre Daimon.</Notice>;
  if (state.kind === 'checking') return <Notice>Abriendo D-Control…</Notice>;
  if (state.kind === 'unconfigured') {
    return (
      <Notice>
        <p>Conecta D-Control en Ajustes</p>
        <Button variant="primary" onClick={onOpenSettings}>
          Abrir Ajustes
        </Button>
      </Notice>
    );
  }
  if (state.kind === 'down') {
    return (
      <Notice>
        <p>{state.reason}</p>
        <Button onClick={() => void check()}>Reintentar</Button>
      </Notice>
    );
  }
  return (
    <iframe
      ref={frameRef}
      src={src}
      title="D-Control"
      sandbox="allow-scripts allow-same-origin allow-popups"
      className="min-h-0 w-full flex-1 border-0"
    />
  );
}
