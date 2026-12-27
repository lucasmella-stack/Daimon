import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { IconArrowLeft, IconArrowRight, IconArrowUpRight, IconDots, IconPlus, IconPointer, IconRefresh, IconWorld, IconX } from '@tabler/icons-react';

import {
  boundsFromRect,
  embeddedBrowser,
  isTauriRuntime,
  normalizeUrl,
  samePaneBounds,
  type PaneBounds,
} from '../../app/embeddedBrowser';
import { localServerPort, readKeepCookies, saveKeepCookies, viewportFrame, type ViewportId } from '../../app/browserViewport';
import { confirmAction } from '../../app/notify';
import { photoFromDataUrl, photoSrc, type PhotoAttachment } from '../../app/photoAttachment';
import { applyPick, MAX_PICKED, type PickedElement } from '../../app/pickedElements';
import { logger } from '../../app/logger';
import { messageOf } from '../../app/errorText';
import { useModalOpen } from '../../hooks/useModalOpen';
import { Popover } from '../ui/Popover';
import { BrowserCookiesDialog } from './BrowserCookiesDialog';
import { BrowserMenu } from './BrowserMenu';

interface BrowserTab {
  id: number;
  /** `null` = pestaña nueva, sin página. */
  url: string | null;
}

/** El nombre de la pestaña: el sitio (con su puerto), sin «www.», como Claude. */
function tabLabel(url: string | null): string {
  if (!url) return 'Nueva pestaña';
  try {
    // Un HTML de la compu no tiene sitio: el nombre del archivo.
    if (url.startsWith('file:')) return decodeURIComponent(new URL(url).pathname.split('/').pop() || url);
    return new URL(url).host.replace(/^www\./, '') || url;
  } catch {
    return url;
  }
}

/** Cada cuánto se le pregunta a la página qué se marcó, y cuántos silencios seguidos se le aguantan (cargando no contesta). */
const PICK_EVERY_MS = 250;
const PICK_MAX_FAILURES = 8;

export interface BrowserPicking {
  elements: PickedElement[];
  onChange: (elements: PickedElement[]) => void;
}

/** Lo que el menú hace fuera del Navegador: el pedido y la Terminal son del editor. */
export interface BrowserTools {
  /** La captura de la página, para marcarla y mandarla con el pedido. Tira si no entra. */
  annotate: (photo: PhotoAttachment) => void;
  showServerLogs: (port: number) => void;
}

/** Cuánto se espera la foto de la página antes de abrir el menú igual, sin ella detrás. */
const SHOT_WAIT_MS = 400;
/** Cuánto queda un acuse («Enlace copiado»). */
const NOTE_MS = 4000;

interface BrowserPaneProps {
  /** Modo selección: los elementos marcados, que viven en el cuadro de escritura. Sólo en la app de escritorio. */
  picking?: BrowserPicking;
  tools?: BrowserTools;
  onEmptyChange?: (empty: boolean) => void;
  /**
   * La fila del encabezado de la columna de paneles: las pestañas y su + van ahí, al lado del nombre
   * (como Claude). `null` = el Navegador está detrás de otro panel, y la webview nativa
   * se esconde; sin la prop, las pestañas van en su propia fila.
   */
  headerSlot?: HTMLElement | null;
}

/**
 * Embedded browser. In the desktop app it is a native child webview placed over
 * this pane (real cookies, JS and navigation; sites cannot refuse it). In a
 * plain web browser it falls back to a sandboxed iframe, which many sites block.
 * Con pestañas: la webview es una sola y cada pestaña recuerda su página; cambiar de pestaña la
 * lleva a esa dirección.
 */
export function BrowserPane({ onEmptyChange, headerSlot, picking, tools }: BrowserPaneProps = {}) {
  const native = isTauriRuntime();
  const [tabs, setTabs] = useState<BrowserTab[]>([{ id: 1, url: null }]);
  const [activeId, setActiveId] = useState(1);
  const nextId = useRef(2);
  const activeRef = useRef(activeId);
  activeRef.current = activeId;
  const active = tabs.find((tab) => tab.id === activeId) ?? tabs[0]!;
  const src = active.url;
  const [draft, setDraft] = useState('');
  const hidden = headerSlot === null;
  // Sin página abierta sólo hay la barra y un aviso: la columna le da menos alto (5/11).
  useEffect(() => onEmptyChange?.(src === null), [src, onEmptyChange]);
  const [error, setError] = useState<string | null>(null);
  const hostRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const lastBounds = useRef<PaneBounds | null>(null);
  const lastZoom = useRef(1);
  const menuAnchor = useRef<HTMLButtonElement | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const [importing, setImporting] = useState(false);
  const [viewport, setViewport] = useState<ViewportId>('panel');
  const viewportRef = useRef(viewport);
  viewportRef.current = viewport;
  const [keepsCookies, setKeepsCookies] = useState(readKeepCookies);
  const keepRef = useRef(keepsCookies);
  const [note, setNote] = useState<string | null>(null);
  useEffect(() => {
    if (!note) return;
    const timer = window.setTimeout(() => setNote(null), NOTE_MS);
    return () => window.clearTimeout(timer);
  }, [note]);
  // La webview se dibuja encima de la app: con el menú o un diálogo abierto se esconde, y en su
  // lugar queda la foto de la página, así no pestañea en blanco.
  const [shot, setShot] = useState<string | null>(null);
  const modalOpen = useModalOpen();
  const covered = menuOpen || modalOpen;
  useEffect(() => {
    if (!covered) setShot(null);
  }, [covered]);

  const [pickOn, setPickOn] = useState(false);
  const pickingRef = useRef(picking);
  pickingRef.current = picking;
  // La página no puede llamar a la app (es ajena): se le pregunta. De a una pregunta por vez.
  const picks = native && pickOn && src !== null && !hidden && picking !== undefined;
  useEffect(() => {
    if (!picks) return;
    let disposed = false;
    let failures = 0;
    let timer = 0;
    const ask = async () => {
      try {
        const answer = await embeddedBrowser.pick((pickingRef.current?.elements ?? []).map((item) => item.id));
        failures = 0;
        // Lo marcado justo antes de apagar el modo también vale.
        if (answer.added.length > 0 || answer.removed.length > 0) {
          const current = pickingRef.current;
          if (current) {
            const elements = applyPick(current.elements, answer);
            pickingRef.current = { ...current, elements };
            current.onChange(elements);
          }
        }
        if (answer.full) setError(`Entran hasta ${MAX_PICKED} elementos por pedido.`);
        else if (answer.added.length > 0) setError(null);
        if (answer.stopped) setPickOn(false);
      } catch (err) {
        failures += 1;
        if (failures >= PICK_MAX_FAILURES && !disposed) {
          setPickOn(false);
          fail(err);
        }
      }
      if (!disposed) timer = window.setTimeout(() => void ask(), PICK_EVERY_MS);
    };
    void ask();
    return () => {
      disposed = true;
      window.clearTimeout(timer);
      void embeddedBrowser.pickStop().catch((err) => logger.error('No se pudo apagar el modo selección:', err));
    };
  }, [picks]);

  const currentFrame = () => {
    const el = hostRef.current;
    return el ? viewportFrame(boundsFromRect(el.getBoundingClientRect()), viewportRef.current) : null;
  };
  const applyZoom = async (zoom: number) => {
    if (zoom === lastZoom.current) return;
    lastZoom.current = zoom;
    await embeddedBrowser.setZoom(zoom);
  };
  const fail = (err: unknown) => setError(messageOf(err));
  const setTabUrl = (id: number, url: string) =>
    setTabs((prev) => prev.map((tab) => (tab.id === id ? { ...tab, url } : tab)));

  /** Lleva la webview nativa a `url`; una pestaña sin página la esconde (ver el efecto de abajo). */
  const showNative = async (id: number, url: string | null) => {
    if (!native || !url) return;
    const { bounds, zoom } = currentFrame() ?? { bounds: { x: 0, y: 0, width: 1, height: 1 }, zoom: 1 };
    try {
      const opened = await embeddedBrowser.open(url, bounds, keepRef.current);
      lastBounds.current = bounds;
      await applyZoom(zoom);
      setTabUrl(id, opened);
      if (activeRef.current === id) setDraft(opened);
    } catch (err) {
      // A webview that fails to appear must say why: a silent blank pane is the old bug.
      fail(err);
    }
  };

  const navigate = async (e: React.FormEvent) => {
    e.preventDefault();
    // Un HTML abierto desde el menú se puede volver a cargar; el lado nativo decide si vale.
    const url = normalizeUrl(draft) ?? (native && draft.startsWith('file://') ? draft : null);
    if (!url) {
      setError('Escribí una dirección válida (por ejemplo: daimon.localhost).');
      return;
    }
    setError(null);
    if (!native) {
      setTabUrl(activeId, url);
      return;
    }
    await showNative(activeId, url);
  };

  const selectTab = (tab: BrowserTab) => {
    if (tab.id === activeId) return;
    setActiveId(tab.id);
    setDraft(tab.url ?? '');
    setError(null);
    void showNative(tab.id, tab.url);
  };

  const addTab = () => {
    const tab = { id: nextId.current++, url: null };
    setTabs((prev) => [...prev, tab]);
    setActiveId(tab.id);
    setDraft('');
    setError(null);
    void showNative(tab.id, null);
    // El cursor va a la dirección, como un navegador al abrir una pestaña.
    requestAnimationFrame(() => inputRef.current?.focus());
  };

  const closeTab = (id: number) => {
    const index = tabs.findIndex((tab) => tab.id === id);
    const rest = tabs.filter((tab) => tab.id !== id);
    if (rest.length === 0) return;
    setTabs(rest);
    if (id !== activeId) return;
    const next = rest[Math.min(index, rest.length - 1)]!;
    setActiveId(next.id);
    setDraft(next.url ?? '');
    void showNative(next.id, next.url);
  };

  // Detrás de otro panel o en una pestaña sin página la webview se esconde (si no, quedaba encima
  // de ese panel); al volver, se ve. Sin webview creada, el comando no hace nada.
  useEffect(() => {
    if (!native) return;
    void embeddedBrowser.setVisible(!hidden && !covered && src !== null).catch(fail);
  }, [native, src, hidden, covered]);

  // Keep the native webview glued to the pane: split drags, window resizes, layout shifts.
  useEffect(() => {
    if (!native || !src || hidden) return;
    const sync = () => {
      const frame = currentFrame();
      if (!frame) return;
      void applyZoom(frame.zoom).catch(fail);
      if (samePaneBounds(lastBounds.current, frame.bounds)) return;
      lastBounds.current = frame.bounds;
      void embeddedBrowser.setBounds(frame.bounds).catch(fail);
    };
    sync();
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(sync);
    if (hostRef.current && observer) observer.observe(hostRef.current);
    window.addEventListener('resize', sync);
    // Capture phase: a scroll on any ancestor (not just `window`) moves the
    // pane's rect too, and scroll events don't bubble — only capture sees them.
    window.addEventListener('scroll', sync, true);
    const timer = window.setInterval(sync, 500);
    return () => {
      observer?.disconnect();
      window.removeEventListener('resize', sync);
      window.removeEventListener('scroll', sync, true);
      window.clearInterval(timer);
    };
  }, [native, src, hidden, viewport]);

  // The address bar follows the page the webview really loaded (redirects, clicks).
  useEffect(() => {
    if (!native) return;
    let unlisten: (() => void) | null = null;
    let disposed = false;
    void embeddedBrowser
      .onNavigated((url) => {
        setDraft(url);
        setTabUrl(activeRef.current, url);
      })
      .then(
        (fn) => {
          if (disposed) fn();
          else unlisten = fn;
        },
        // Sin esto la barra deja de seguir a la página y nadie se entera.
        (err: unknown) => {
          logger.error('No se pudo seguir la navegación del Navegador:', err);
          setError(`La barra puede no seguir a la página: ${messageOf(err)}`);
        },
      );
    return () => {
      disposed = true;
      unlisten?.();
      void embeddedBrowser.close().catch((err) => logger.error('No se pudo cerrar la webview nativa:', err));
    };
  }, [native]);

  const history = (action: 'back' | 'forward' | 'reload') => void embeddedBrowser.history(action).catch(fail);

  /** Una acción del menú: el error se muestra, y lo que devuelva es el acuse. */
  const act = async (action: () => Promise<string | null | void> | string | void) => {
    setError(null);
    setNote(null);
    try {
      const done = await action();
      if (done) setNote(done);
    } catch (err) {
      fail(err);
    }
  };

  const openMenu = async () => {
    if (native && src !== null) {
      const png = await Promise.race([
        embeddedBrowser.capture().catch(() => null),
        new Promise<null>((resolve) => window.setTimeout(() => resolve(null), SHOT_WAIT_MS)),
      ]);
      setShot(png ? photoSrc({ base64: png, mime: 'image/png' }) : null);
    }
    setMenuOpen(true);
  };

  const openExternal = () =>
    void act(async () => {
      if (!src) return;
      if (native) await embeddedBrowser.openExternal(src);
      else window.open(src, '_blank', 'noopener,noreferrer');
    });

  const menuActions = {
    copyLink: () =>
      void act(async () => {
        await navigator.clipboard.writeText(src ?? '');
        return 'Enlace copiado.';
      }),
    saveCapture: () =>
      void act(async () => {
        const path = await embeddedBrowser.saveCapture();
        return path && `Captura guardada en ${path}`;
      }),
    annotate: () => void act(async () => tools?.annotate((shot && photoFromDataUrl(shot)) || { base64: await embeddedBrowser.capture(), mime: 'image/png' })),
    openHtml: () =>
      void act(async () => {
        const url = await embeddedBrowser.pickHtml();
        if (url) await showNative(activeRef.current, url);
      }),
    chooseViewport: setViewport,
    showServerLogs: () =>
      void act(() => {
        const port = localServerPort(src);
        if (port !== null) tools?.showServerLogs(port);
      }),
    importCookies: () => setImporting(true),
    keepCookies: (keep: boolean) =>
      void act(async () => {
        if (keep === keepRef.current) return;
        keepRef.current = keep;
        saveKeepCookies(keep);
        setKeepsCookies(keep);
        // Se decide al crear la webview: hay que abrirla de nuevo, y nace sin zoom.
        lastZoom.current = 1;
        await showNative(activeRef.current, src);
      }),
    clearData: () =>
      void act(async () => {
        const sure = await confirmAction({
          title: '¿Borrar los datos de navegación?',
          detail: 'Se cierran tus sesiones en las páginas de este Navegador. Las de Daimon siguen.',
          confirmLabel: 'Borrar',
          destructive: true,
        });
        if (!sure) return;
        await embeddedBrowser.clearData();
        await embeddedBrowser.history('reload');
        return 'Datos de navegación borrados.';
      }),
  };

  const inHeader = headerSlot !== undefined;
  const tabStrip = (
    <>
      <div role="tablist" aria-label="Pestañas del navegador" className="flex min-w-0 items-center gap-0.5 overflow-x-auto">
        {tabs.map((tab) => {
          const selected = tab.id === activeId;
          const label = tabLabel(tab.url);
          return (
            <div
              key={tab.id}
              className={`group/btab flex min-w-0 shrink items-center rounded-md ${
                selected ? 'keycap text-ink' : 'text-ink-muted hover:bg-edge/60 hover:text-ink-soft'
              }`}
            >
              <button
                type="button"
                role="tab"
                aria-selected={selected}
                title={tab.url ?? label}
                onClick={() => selectTab(tab)}
                className="flex min-w-0 items-center gap-1.5 py-1 pl-2 pr-1 text-sm"
              >
                <IconWorld size={14} className="shrink-0" />
                <span className="max-w-32 truncate">{label}</span>
              </button>
              {tabs.length > 1 && (
                <button
                  type="button"
                  aria-label={`Cerrar ${label}`}
                  title={`Cerrar ${label}`}
                  onClick={() => closeTab(tab.id)}
                  className={`mr-1 flex h-5 w-5 shrink-0 items-center justify-center rounded text-ink-faint transition hover:bg-edge hover:text-ink-soft ${
                    selected ? '' : 'opacity-0 group-hover/btab:opacity-100 focus-visible:opacity-100'
                  }`}
                >
                  <IconX size={12} />
                </button>
              )}
            </div>
          );
        })}
      </div>
      <button
        type="button"
        aria-label="Nueva pestaña"
        title="Nueva pestaña"
        onClick={addTab}
        className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-ink-muted transition hover:bg-edge/60 hover:text-ink-soft"
      >
        <IconPlus size={16} />
      </button>
    </>
  );

  const navButton =
    'flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-ink-muted transition hover:bg-edge/60 hover:text-ink-soft disabled:pointer-events-none disabled:opacity-40';

  return (
    <div className="flex flex-1 min-h-0 flex-col">
      {inHeader ? (
        headerSlot && createPortal(tabStrip, headerSlot)
      ) : (
        <div className="flex shrink-0 items-center gap-1 border-b border-divider px-2 py-1">{tabStrip}</div>
      )}
      {/* `@container/nav`: con el panel angosto la dirección se quedaba en 45 px; ceden los huecos, el globo y Adelante. */}
      <div className="@container/nav shrink-0">
        <form onSubmit={(e) => void navigate(e)} className="flex items-center border-b border-divider px-2 py-1.5 @min-[22rem]/nav:gap-1">
          {native && (
            <>
              <button type="button" aria-label="Atrás" title="Atrás" className={navButton} disabled={!src} onClick={() => history('back')}>
                <IconArrowLeft size={16} />
              </button>
              <button type="button" aria-label="Adelante" title="Adelante" className={`${navButton} @max-[22rem]/nav:hidden`} disabled={!src} onClick={() => history('forward')}>
                <IconArrowRight size={16} />
              </button>
              <button type="button" aria-label="Recargar" title="Recargar" className={navButton} disabled={!src} onClick={() => history('reload')}>
                <IconRefresh size={16} />
              </button>
            </>
          )}
          <label className="ml-1 flex h-8 min-w-0 flex-1 items-center gap-2 rounded-lg bg-field px-2.5 text-ink-faint focus-within:text-ink-muted">
            <IconWorld size={14} className="shrink-0 @max-[22rem]/nav:hidden" />
            <input
              ref={inputRef}
              type="text"
              aria-label="Dirección"
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              onFocus={(e) => e.currentTarget.select()}
              placeholder="Escribí una dirección"
              spellCheck={false}
              className="min-w-0 flex-1 bg-transparent text-sm text-ink placeholder:text-ink-faint focus:outline-none"
            />
          </label>
          {native && picking && (
            <button
              type="button"
              aria-label="Marcar elementos"
              aria-pressed={pickOn}
              title={pickOn ? 'Dejar de marcar (Esc)' : 'Marcar elementos para el pedido'}
              className={pickOn ? `${navButton} bg-ink text-surface hover:bg-ink hover:text-surface` : navButton}
              disabled={!src}
              onClick={() => setPickOn((on) => !on)}
            >
              <IconPointer size={16} />
            </button>
          )}
          <button type="button" aria-label="Abrir en tu navegador" title="Abrir en tu navegador" className={navButton} disabled={!src} onClick={openExternal}>
            <IconArrowUpRight size={16} />
          </button>
          <button
            ref={menuAnchor}
            type="button"
            aria-label="Más del Navegador"
            title="Más"
            aria-haspopup="menu"
            aria-expanded={menuOpen}
            className={navButton}
            onClick={() => (menuOpen ? setMenuOpen(false) : void openMenu())}
          >
            <IconDots size={16} />
          </button>
        </form>
      </div>
      <Popover open={menuOpen} onOpenChange={setMenuOpen} anchorRef={menuAnchor} placement="bottom-end">
        <BrowserMenu
          native={native}
          hasPage={src !== null}
          canAnnotate={tools !== undefined}
          localServer={tools !== undefined && localServerPort(src) !== null}
          viewport={viewport}
          keepsCookies={keepsCookies}
          actions={menuActions}
          onClose={() => setMenuOpen(false)}
        />
      </Popover>
      {native && (
        <BrowserCookiesDialog
          open={importing}
          url={src}
          onClose={() => setImporting(false)}
          onLoaded={() => {
            if (src !== null) history('reload');
          }}
        />
      )}
      {error && <p role="alert" className="shrink-0 px-3 py-1.5 text-xs text-rose-300">{error}</p>}
      {note && <p role="status" className="shrink-0 truncate px-3 py-1.5 text-xs text-ink-muted" title={note}>{note}</p>}
      {native ? (
        // The native webview is drawn by the desktop shell over this box; keep it empty.
        <div ref={hostRef} className={`relative min-h-0 w-full flex-1 ${src ? (viewport === 'panel' ? 'bg-white' : 'bg-field') : ''}`} aria-label="Navegador nativo">
          {!src && <EmptyBrowser />}
          {src && covered && shot && <PageShot src={shot} pane={hostRef.current} viewport={viewport} />}
        </div>
      ) : src ? (
        <FramedPage key={active.id} src={src} viewport={viewport} />
      ) : (
        <EmptyBrowser note="En el navegador web algunos sitios no se dejan mostrar y se ven en blanco; la app de escritorio usa un navegador de verdad." />
      )}
    </div>
  );
}

/** La foto de la página en el lugar exacto de la webview, mientras está escondida. */
function PageShot({ src, pane, viewport }: { src: string; pane: HTMLElement | null; viewport: ViewportId }) {
  if (!pane) return null;
  const { bounds } = viewportFrame({ x: 0, y: 0, width: pane.clientWidth, height: pane.clientHeight }, viewport);
  return <img src={src} alt="" className="absolute" style={{ left: bounds.x, top: bounds.y, width: bounds.width, height: bounds.height }} />;
}

/** Fuera de la app: un iframe, achicado con CSS si el viewport elegido no entra. */
function FramedPage({ src, viewport }: { src: string; viewport: ViewportId }) {
  const paneRef = useRef<HTMLDivElement | null>(null);
  const [pane, setPane] = useState({ width: 1, height: 1 });
  useEffect(() => {
    const el = paneRef.current;
    if (!el) return;
    const measure = () => setPane({ width: el.clientWidth || 1, height: el.clientHeight || 1 });
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  const { bounds, zoom } = viewportFrame({ x: 0, y: 0, ...pane }, viewport);
  return (
    <div ref={paneRef} className="relative min-h-0 w-full flex-1 overflow-hidden bg-field">
      <iframe
        src={src}
        title="Navegador embebido"
        sandbox="allow-scripts allow-same-origin allow-forms allow-popups"
        className="absolute origin-top-left bg-white"
        style={
          viewport === 'panel'
            ? { inset: 0, width: '100%', height: '100%' }
            : { left: bounds.x, top: bounds.y, width: bounds.width / zoom, height: bounds.height / zoom, transform: `scale(${zoom})` }
        }
      />
    </div>
  );
}

function EmptyBrowser({ note }: { note?: string }) {
  return (
    <div className="flex h-full flex-1 flex-col items-center justify-center gap-2 p-8 text-center">
      <IconWorld size={28} stroke={1.5} className="text-ink-faint" />
      <p className="text-sm text-ink-muted">Escribí una dirección arriba para abrir una página.</p>
      {note && <p className="max-w-72 text-xs text-ink-faint">{note}</p>}
    </div>
  );
}
