import { useEffect, useMemo, useRef, useState } from 'react';
import {
  IconRefresh,
  IconExternalLink,
  IconCopy,
  IconCheck,
  IconDeviceDesktop,
  IconDeviceTablet,
  IconDeviceMobile,
  IconArrowsDiagonal,
  IconArrowsDiagonalMinimize2,
  IconX,
} from '@tabler/icons-react';
import { buildSrcDoc, CANVAS_SANDBOX, CANVAS_STATE_MESSAGE, isolatedPage, withCanvasReporter, type ArtifactData } from './artifacts.js';
import { Segmented } from '../ui/Segmented';

// Re-exported so existing imports from './ArtifactCanvas' keep working.
export { extractArtifacts, stripArtifactCode } from './artifacts.js';
export type { ArtifactData } from './artifacts.js';

interface ArtifactCanvasProps {
  artifact: ArtifactData;
  /** La respuesta de la que sale todavía se está escribiendo. */
  writing?: boolean;
  onClose: () => void;
  /** El canvas ocupa toda la ventana (el chat se esconde). */
  expanded?: boolean;
  onToggleExpanded?: () => void;
}

type ViewportSize = 'desktop' | 'tablet' | 'mobile';

const VIEWPORT_WIDTHS: Record<ViewportSize, number> = {
  desktop: 1024,
  tablet: 768,
  mobile: 375,
};

/**
 * Live preview canvas for HTML/CSS/JS artifacts.
 * Renders in a sandboxed iframe — same concept as Claude Artifacts or Gemini Canvas.
 */
export function ArtifactCanvas({ artifact, writing = false, onClose, expanded = false, onToggleExpanded }: ArtifactCanvasProps) {
  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const [viewport, setViewport] = useState<ViewportSize>('desktop');
  const [copied, setCopied] = useState(false);
  const [refreshKey, setRefreshKey] = useState(0);
  const [failed, setFailed] = useState(false);
  const previewRef = useRef<HTMLDivElement | null>(null);
  const [availHeight, setAvailHeight] = useState(0);
  const [availWidth, setAvailWidth] = useState(0);

  // Build the full HTML document.
  // `refreshKey` es una dependencia deliberada aunque `buildSrcDoc` no la use:
  // el botón "Recargar" la incrementa para forzar un srcDoc nuevo y que el
  // iframe vuelva a ejecutar el prototipo desde cero. Sacarla (como pide la
  // regla) dejaría el botón sin efecto.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const srcDoc = useMemo(() => withCanvasReporter(buildSrcDoc(artifact.html)), [artifact.html, refreshKey]);

  // Cada prototipo nuevo abre en vista de ESCRITORIO. El selector es por
  // sesión: si alguna vez tocaste "móvil", todos los prototipos siguientes se
  // dibujaban a 375px dentro de un panel enorme — se veía como si el canvas no
  // se ampliara, con todo el fondo oscuro alrededor.
  useEffect(() => {
    setViewport('desktop');
  }, [artifact.id]);

  // Una vista previa en blanco no dice nada. Si el documento quedó vacío se
  // muestra el CÓDIGO que llegó, que es lo único útil en ese momento: casi
  // siempre significa que el modelo cortó el prototipo por la mitad.
  //
  // El marco corre aislado, sin el origen de la app (ver `CANVAS_SANDBOX`), así que no
  // se le puede mirar el documento: el prototipo avisa él con `postMessage`
  // (`withCanvasReporter`). Sólo vale el aviso que viene de ESTE marco.
  useEffect(() => {
    setFailed(false);
    const onMessage = (event: MessageEvent) => {
      if (event.source !== iframeRef.current?.contentWindow) return;
      const data = event.data as { type?: unknown; empty?: unknown } | null;
      if (!data || data.type !== CANVAS_STATE_MESSAGE) return;
      if (data.empty === true) {
        // Queda en el log del sistema: con esto se diagnostica sin adivinar.
        console.warn(
          `[canvas] prototipo vacío — html=${artifact.html.length} srcDoc=${srcDoc.length}`
          + ` inicio=${JSON.stringify(artifact.html.slice(0, 120))}`,
        );
      }
      setFailed(data.empty === true);
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [srcDoc, viewport, artifact.html]);

  // Track the visible panel height so short artifacts fill it (no dark gap) while
  // taller ones grow past it and the panel scrolls.
  useEffect(() => {
    const el = previewRef.current;
    if (!el) return;
    const update = () => {
      const cs = getComputedStyle(el);
      const padY = parseFloat(cs.paddingTop) + parseFloat(cs.paddingBottom);
      const padX = parseFloat(cs.paddingLeft) + parseFloat(cs.paddingRight);
      setAvailHeight(Math.max(0, el.clientHeight - padY));
      setAvailWidth(Math.max(0, el.clientWidth - padX));
    };
    const ro = new ResizeObserver(update);
    ro.observe(el);
    update();
    return () => ro.disconnect();
  }, []);

  // Tablet y móvil son anchos LÓGICOS fijos: se dibujan a su ancho real y se
  // escalan para entrar en el panel (como el modo dispositivo del navegador).
  // Escritorio no escala nada: ocupa el panel por CSS.
  const isDesktop = viewport === 'desktop';
  const deviceWidth = VIEWPORT_WIDTHS[viewport];
  const scale = availWidth > 0 ? Math.min(1, availWidth / deviceWidth) : 1;

  const handleCopy = async () => {
    // El portapapeles del navegador exige contexto seguro y a veces un gesto:
    // en el webview de escritorio tiraba y el botón no hacía NADA. El textarea
    // + execCommand es el camino viejo, feo y confiable.
    try {
      await navigator.clipboard.writeText(artifact.html);
    } catch {
      const area = document.createElement('textarea');
      area.value = artifact.html;
      area.style.position = 'fixed';
      area.style.opacity = '0';
      document.body.appendChild(area);
      area.select();
      try {
        document.execCommand('copy');
      } finally {
        document.body.removeChild(area);
      }
    }
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  const handleOpenExternal = async () => {
    // En la app de escritorio `window.open` no abre nada (el webview no crea
    // ventanas), así que el prototipo se guarda en un archivo y lo abre el
    // navegador del sistema. En la web sigue el camino del blob.
    const native = (window as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__;
    if (native) {
      try {
        const { invoke } = await import('@tauri-apps/api/core');
        await invoke('open_artifact_in_browser', { html: artifact.html });
        return;
      } catch {
        // Si el comando no está (build viejo), cae al camino de abajo.
      }
    }
    // Nunca el HTML del modelo a secas: un `blob:` hereda el origen de la app.
    const blob = new Blob([isolatedPage(artifact.html, artifact.title)], { type: 'text/html' });
    const url = URL.createObjectURL(blob);
    window.open(url, '_blank');
  };

  return (
    <div className="flex h-full w-full min-w-0 flex-col overflow-hidden border-l border-edge bg-surface-raised">
      {/* Toolbar */}
      <div className="flex items-center gap-2 border-b border-edge px-3 py-2">
        <span className="flex-1 truncate text-xs font-medium text-ink">
          {artifact.title}
        </span>

        {/* Viewport toggle - hidden on mobile */}
        <div className="hidden md:flex">
          <Segmented
            value={viewport}
            options={[
              { value: 'desktop', icon: <IconDeviceDesktop size={13} />, label: '', 'aria-label': 'desktop' },
              { value: 'tablet', icon: <IconDeviceTablet size={13} />, label: '', 'aria-label': 'tablet' },
              { value: 'mobile', icon: <IconDeviceMobile size={13} />, label: '', 'aria-label': 'mobile' },
            ]}
            onChange={setViewport}
            variant="radio"
            size="sm"
            aria-label="Tamaño de vista"
          />
        </div>

        {onToggleExpanded && (
          <button
            type="button"
            onClick={onToggleExpanded}
            title={expanded ? "Volver a ver el chat" : "Ampliar a toda la ventana"}
            aria-label={expanded ? "Volver a ver el chat" : "Ampliar a toda la ventana"}
            className="rounded-lg p-1.5 text-ink-faint transition hover:bg-field hover:text-ink-soft"
          >
            {expanded ? <IconArrowsDiagonalMinimize2 size={14} /> : <IconArrowsDiagonal size={14} />}
          </button>
        )}
        <button
          type="button"
          onClick={() => setRefreshKey((k) => k + 1)}
          title="Recargar"
          className="rounded-lg p-1.5 text-ink-faint transition hover:bg-field hover:text-ink-soft"
        >
          <IconRefresh size={14} />
        </button>
        <button
          type="button"
          onClick={handleCopy}
          title="Copiar código"
          className="rounded-lg p-1.5 text-ink-faint transition hover:bg-field hover:text-ink-soft"
        >
          {copied ? <IconCheck size={14} className="text-emerald-400" /> : <IconCopy size={14} />}
        </button>
        <button
          type="button"
          onClick={handleOpenExternal}
          title="Abrir en nueva pestaña"
          className="rounded-lg p-1.5 text-ink-faint transition hover:bg-field hover:text-ink-soft"
        >
          <IconExternalLink size={14} />
        </button>
        <button
          type="button"
          onClick={onClose}
          title="Cerrar canvas"
          className="rounded-lg p-1.5 text-ink-faint transition hover:bg-field hover:text-ink-soft"
        >
          <IconX size={14} />
        </button>
      </div>

      {/* Área de vista previa.
          En escritorio el marco OCUPA el panel por CSS (100%), sin depender de
          ninguna medición: así, al arrastrar el divisor, el prototipo se
          agranda solo. El escalado calculado en JS quedó sólo para tablet y
          móvil, que son anchos fijos y sí necesitan achicarse para entrar. */}
      <div
        ref={previewRef}
        className="min-h-0 min-w-0 flex-1 overflow-auto bg-surface p-2 md:p-4"
      >
        {failed ? (
          <div className="flex h-full flex-col gap-2">
            <p className="shrink-0 text-xs text-ink-faint">
              {writing
                ? 'Todavía lo está escribiendo.'
                : 'El prototipo no tiene nada que mostrar — suele pasar cuando la respuesta quedó cortada por la mitad. Este es el código que llegó; pedile que lo complete y volvé a abrirlo.'}
            </p>
            <pre className="min-h-0 flex-1 overflow-auto rounded-xl border border-edge bg-field p-3 text-xs leading-relaxed text-ink-soft">
              <code>{artifact.html || '(vacío)'}</code>
            </pre>
          </div>
        ) : isDesktop ? (
          <iframe
            ref={iframeRef}
            title={artifact.title}
            srcDoc={srcDoc}
            sandbox={CANVAS_SANDBOX}
            className="block h-full w-full rounded-xl border-0 bg-white shadow-[0_8px_40px_rgba(0,0,0,0.4)]"
          />
        ) : (
          <div
            className="mx-auto overflow-hidden rounded-xl bg-white"
            style={{ width: deviceWidth * scale, height: availHeight || undefined }}
          >
            <iframe
              ref={iframeRef}
              title={artifact.title}
              srcDoc={srcDoc}
              sandbox={CANVAS_SANDBOX}
              className="block border-0 bg-white"
              style={{
                width: deviceWidth,
                height: scale > 0 ? Math.ceil((availHeight || 600) / scale) : 600,
                transform: `scale(${scale})`,
                transformOrigin: 'top left',
              }}
            />
          </div>
        )}
      </div>
    </div>
  );
}

// ─── Helpers ─────────────────────────────────────────────────────────────────

