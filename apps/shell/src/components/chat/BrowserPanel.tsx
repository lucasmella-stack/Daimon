import { useEffect, useRef, useState } from "react";
import {
  IconArrowLeft,
  IconRefresh,
  IconX,
  IconWorld,
  IconBookmarkPlus,
  IconBookmarks,
} from "@tabler/icons-react";

import { hostHeaders, jsonHostHeaders } from "../../app/http";
import { logger } from "../../app/logger";
import { LOCAL_HOST_BASE_URL } from "../../voice/endpoints";
import { Popover } from "../ui/Popover";
import { Menu } from "../ui/Menu";
import { usePanelGoal, type PanelGoal } from "./panelGoal";
import { browserAgentAnswer, type BrowserAgentResult } from "./browserAgentResult";

// host-rs (:8080) reverse-proxies these GET/POST to host-python; it does NOT proxy
// WebSockets, so the panel polls frames over HTTP instead of streaming.
const ACTION_URL = `${LOCAL_HOST_BASE_URL}/v1/browser/action`;
const FRAME_URL = `${LOCAL_HOST_BASE_URL}/v1/browser/frame`;
const AGENT_URL = `${LOCAL_HOST_BASE_URL}/v1/browser/agent`;
const PIN_URL = `${LOCAL_HOST_BASE_URL}/v1/browser/pin`;
const PINS_URL = `${LOCAL_HOST_BASE_URL}/v1/browser/pins`;
const RESUME_URL = `${LOCAL_HOST_BASE_URL}/v1/browser/resume`;

/** Lo que contestó el host; si contestó mal, es un error como no contestar. */
async function answerOf<T>(response: Response): Promise<T> {
  if (!response.ok) throw new Error(`El host contestó ${response.status}`);
  return (await response.json()) as T;
}

interface Pin {
  slug: string;
  name: string;
  title?: string;
  url?: string;
}
// Must match the backend BrowserSession viewport so click coords map 1:1.
const VIEWPORT = { width: 1280, height: 800 };
const POLL_MS = 400;

interface BrowserPanelProps {
  /** Optional URL to open immediately (e.g. the agent's `browse` action or a pin). */
  initialUrl?: string;
  /** Lo que se escribió en el input del chat para este panel. */
  goal?: PanelGoal;
  /** El modelo elegido en el chat (`modelRefFor`): «local», «cloud» o «connection:<id>[/<modelo>]». */
  model?: string;
  /** La respuesta de la tarea y el modelo que la manejó, para la charla. */
  onAnswer?: (answer: string, model: string | null) => void;
  onClose: () => void;
}

/**
 * Live co-pilot browser: polls JPEG frames from the backend Playwright session and posts
 * the user's clicks/scroll/typing back, so the user and Daimon share the same page.
 */
export function BrowserPanel({ initialUrl, goal, model = "local", onAnswer, onClose }: BrowserPanelProps) {
  const imgRef = useRef<HTMLImageElement | null>(null);
  const objectUrlRef = useRef<string | null>(null);
  const pinsAnchorRef = useRef<HTMLButtonElement | null>(null);
  const [frameSrc, setFrameSrc] = useState<string | null>(null);
  const [addr, setAddr] = useState(initialUrl ?? "");
  const [agentRunning, setAgentRunning] = useState(false);
  const [agentAnswer, setAgentAnswer] = useState<string | null>(null);
  const [pins, setPins] = useState<Pin[]>([]);
  const [pinsOpen, setPinsOpen] = useState(false);

  const act = (body: Record<string, unknown>) =>
    fetch(ACTION_URL, {
      method: "POST",
      headers: jsonHostHeaders(),
      body: JSON.stringify(body),
    })
      .then((r) => answerOf<{ url?: string }>(r))
      .then((d) => {
        if (d.url) setAddr(d.url);
      })
      .catch((cause: unknown) => logger.warn("El navegador no hizo lo que se le pidió:", cause));

  // Open the initial URL once (a propósito no depende de `act`, que se
  // redefine en cada render: sólo queremos navegar cuando cambia la URL).
  useEffect(() => {
    if (initialUrl) void act({ type: "navigate", url: initialUrl });
  }, [initialUrl]);

  // Poll frames; swap the <img> via object URLs (revoking the previous one).
  useEffect(() => {
    let alive = true;
    const tick = async () => {
      try {
        const r = await fetch(FRAME_URL, { cache: "no-store", headers: hostHeaders() });
        if (!alive || !r.ok || r.status === 204) return;
        const blob = await r.blob();
        const next = URL.createObjectURL(blob);
        if (objectUrlRef.current) URL.revokeObjectURL(objectUrlRef.current);
        objectUrlRef.current = next;
        setFrameSrc(next);
      } catch {
        /* backend not ready */
      }
    };
    void tick();
    const id = window.setInterval(() => void tick(), POLL_MS);
    return () => {
      alive = false;
      window.clearInterval(id);
      if (objectUrlRef.current) URL.revokeObjectURL(objectUrlRef.current);
    };
  }, []);

  const go = () => {
    const u = addr.trim();
    if (u) void act({ type: "navigate", url: u });
  };

  // Pins: persist + restore a session (cookies/localStorage) so logged-in state survives.
  const fetchPins = () =>
    fetch(PINS_URL, { headers: hostHeaders() })
      .then((r) => answerOf<{ pins?: Pin[] }>(r))
      .then((d) => setPins(d.pins ?? []))
      .catch((cause: unknown) => logger.warn("No se pudieron leer las páginas guardadas del navegador:", cause));

  useEffect(() => {
    void fetchPins();
  }, []);

  const pinCurrent = () =>
    fetch(PIN_URL, {
      method: "POST",
      headers: jsonHostHeaders(),
      body: JSON.stringify({ name: addr.trim() || "pin" }),
    })
      .then((r) => answerOf<unknown>(r))
      .then(() => fetchPins())
      .catch((cause: unknown) => logger.warn("No se pudo guardar la página del navegador:", cause));

  const resumePin = (slug: string) => {
    setPinsOpen(false);
    void fetch(RESUME_URL, {
      method: "POST",
      headers: jsonHostHeaders(),
      body: JSON.stringify({ slug }),
    })
      .then((r) => answerOf<{ url?: string }>(r))
      .then((d) => {
        if (d.url) setAddr(d.url);
      })
      .catch((cause: unknown) => logger.warn("No se pudo abrir la página guardada del navegador:", cause));
  };

  const mapCoords = (e: React.MouseEvent) => {
    const img = imgRef.current;
    if (!img) return null;
    const r = img.getBoundingClientRect();
    return {
      x: ((e.clientX - r.left) / r.width) * VIEWPORT.width,
      y: ((e.clientY - r.top) / r.height) * VIEWPORT.height,
    };
  };

  const onImgClick = (e: React.MouseEvent) => {
    const c = mapCoords(e);
    if (c) void act({ type: "click", x: c.x, y: c.y });
  };

  // Hand the page to Daimon: it drives toward the goal while the user watches the frames.
  const runAgent = (goalText: string) => {
    const g = goalText.trim();
    if (!g || agentRunning) return;
    setAgentRunning(true);
    setAgentAnswer(null);
    fetch(AGENT_URL, {
      method: "POST",
      headers: jsonHostHeaders(),
      // Con el freno de bucles en el host, 12 pasos alcanzan para un cartel, buscar y leer.
      body: JSON.stringify({ goal: g, max_steps: 12, model }),
    })
      .then((r) => answerOf<BrowserAgentResult>(r))
      .then((d) => {
        const answer = browserAgentAnswer(d);
        setAgentAnswer(answer);
        onAnswer?.(answer, d.model ?? null);
      })
      .catch((cause: unknown) => {
        logger.warn("No se pudo hacer la tarea del navegador:", cause);
        setAgentAnswer("No pude completar la tarea.");
        onAnswer?.("No pude completar la tarea.", null);
      })
      .finally(() => setAgentRunning(false));
  };

  // Lo que se escribe en el input del chat corre acá.
  usePanelGoal(goal, 'browser', agentRunning, runAgent);

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) {
      void act({ type: "type", text: e.key });
    } else if (
      ["Enter", "Backspace", "Tab", "ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(e.key)
    ) {
      e.preventDefault();
      void act({ type: "key", key: e.key });
    }
  };

  return (
    <div className="flex h-full w-full min-w-0 flex-col overflow-hidden border-l border-edge bg-surface-raised">
      {/* Toolbar */}
      <div className="flex items-center gap-2 border-b border-edge px-3 py-2">
        <button
          type="button"
          onClick={() => void act({ type: "back" })}
          title="Atrás"
          className="rounded-lg p-1.5 text-ink-faint transition hover:bg-field hover:text-ink-soft"
        >
          <IconArrowLeft size={14} />
        </button>
        <span className="text-ink-faint">
          <IconWorld size={14} />
        </span>
        <input
          value={addr}
          onChange={(e) => setAddr(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && go()}
          placeholder="https://…"
          className="min-w-0 flex-1 rounded-lg bg-field px-2 py-1 text-xs text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent"
        />
        <button
          type="button"
          onClick={go}
          title="Recargar"
          className="rounded-lg p-1.5 text-ink-faint transition hover:bg-field hover:text-ink-soft"
        >
          <IconRefresh size={14} />
        </button>
        <button
          type="button"
          onClick={() => void pinCurrent()}
          title="Fijar esta sesión (cookies/login)"
          className="rounded-lg p-1.5 text-ink-faint transition hover:bg-field hover:text-ink-soft"
        >
          <IconBookmarkPlus size={14} />
        </button>
        <div className="relative">
          <button
            ref={pinsAnchorRef}
            type="button"
            onClick={() => setPinsOpen((v) => !v)}
            title="Sesiones fijadas"
            className="rounded-lg p-1.5 text-ink-faint transition hover:bg-field hover:text-ink-soft"
          >
            <IconBookmarks size={14} />
          </button>
          <Popover
            open={pinsOpen}
            onOpenChange={setPinsOpen}
            anchorRef={pinsAnchorRef}
            placement="bottom-end"
          >
            {pins.length === 0 ? (
              <p className="px-3 py-2 text-xs text-ink-faint">Sin sesiones fijadas</p>
            ) : (
              <Menu
                aria-label="Sesiones fijadas"
                onClose={() => setPinsOpen(false)}
                items={pins.map((p) => ({
                  id: p.slug,
                  label: p.title || p.name,
                  hint: p.url,
                  onSelect: () => resumePin(p.slug),
                }))}
              />
            )}
          </Popover>
        </div>
        <button
          type="button"
          onClick={onClose}
          title="Cerrar navegador"
          className="rounded-lg p-1.5 text-ink-faint transition hover:bg-field hover:text-ink-soft"
        >
          <IconX size={14} />
        </button>
      </div>

      {/* Live page: fit to width, anchored top (no letterbox band above). */}
      <div className="relative min-h-0 flex-1 overflow-auto bg-surface">
        {frameSrc ? (
          // La página viva se dibuja como <img> con foco y handlers de teclado/
          // click: es el lienzo interactivo del navegador remoto, no una imagen
          // decorativa. (jsx-a11y no está instalado en este paquete; si se
          // agrega, esta línea necesita su disable de
          // no-noninteractive-element-interactions.)
          // El cuadro es la pantalla del navegador remoto: clics y teclas van para allá.
          // eslint-disable-next-line jsx-a11y/no-noninteractive-element-interactions
          <img
            ref={imgRef}
            src={frameSrc}
            alt="Daimon browser"
            // eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex
            tabIndex={0}
            onClick={onImgClick}
            onKeyDown={onKeyDown}
            onWheel={(e) => void act({ type: "scroll", dy: e.deltaY })}
            className="block w-full cursor-pointer object-top outline-none"
          />
        ) : (
          <div className="flex h-full items-center justify-center text-xs text-ink-muted">
            Navegá a una página…
          </div>
        )}
      </div>

      {/* Lo que se le pide se escribe en el input del chat; acá queda el estado. */}
      {/* Con la charla al lado, la respuesta va ahí: acá sólo «Navegando…». */}
      {(agentRunning || (agentAnswer && !onAnswer)) && (
        <div className="whitespace-pre-line border-t border-edge px-3 py-2 text-xs leading-relaxed text-ink-muted" role="status">
          {agentRunning ? "Navegando…" : agentAnswer}
        </div>
      )}
    </div>
  );
}
