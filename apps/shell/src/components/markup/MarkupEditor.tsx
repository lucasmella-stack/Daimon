import { useEffect, useRef, useState, type SVGProps, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import {
  IconArrowUpRight,
  IconChevronDown,
  IconCircle,
  IconCircleNumber1,
  IconEyeOff,
  IconLetterT,
  IconLine,
  IconPencil,
  IconSquare,
  IconX,
} from "@tabler/icons-react";

import {
  MARK_COLORS,
  MARK_WIDTHS,
  REDACT_FILL,
  SHAPES,
  TEXT_SCALE,
  arrowHead,
  composeMarkedImage,
  markFont,
  pixelBlock,
  pixelPatch,
  rectBox,
  stepInk,
  stepLabel,
  textBaseline,
  toImagePoint,
  type Mark,
  type MarkTool,
  type Point,
  type ShapeTool,
} from "../../app/imageMarkup";
import type { PhotoAttachment } from "../../app/photoAttachment";
import { Popover } from "../ui/Popover";
import { messageOf } from "../../app/errorText";

interface MarkupEditorProps {
  /** La foto, como `data:` URL. */
  src: string;
  /** La foto con las marcas encima. No se llama si no se marcó nada. */
  onSave: (image: PhotoAttachment) => void;
  onClose: () => void;
  /** Para los tests: arma la imagen final (en la app, con un canvas). */
  compose?: typeof composeMarkedImage;
  /** Para los tests: la zona de Ocultar pixelada, como `data:` URL (en la app, con un canvas). */
  pixelate?: (image: HTMLImageElement, box: { x: number; y: number; w: number; h: number }, block: number) => string | null;
}

function pixelateOnScreen(image: HTMLImageElement, box: { x: number; y: number; w: number; h: number }, block: number) {
  return pixelPatch(image, box, block, () => document.createElement("canvas"))?.toDataURL() ?? null;
}

const SHAPE_ICONS: Record<ShapeTool, ReactNode> = {
  line: <IconLine size={18} />,
  arrow: <IconArrowUpRight size={18} />,
  rect: <IconSquare size={18} />,
  ellipse: <IconCircle size={18} />,
  step: <IconCircleNumber1 size={18} />,
  redact: <IconEyeOff size={18} />,
};

/**
 * Marcar una foto antes de mandarla, con la barrita de Claude: lápiz, formas (línea,
 * flecha, rectángulo, elipse, paso, ocultar), texto, color, grosor, Guardar y cerrar. Lo dibujado se ve en un SVG del tamaño de la foto
 * original y se pega en la imagen recién al guardar.
 */
export function MarkupEditor({ src, onSave, onClose, compose = composeMarkedImage, pixelate = pixelateOnScreen }: MarkupEditorProps) {
  const [natural, setNatural] = useState<{ width: number; height: number } | null>(null);
  const [tool, setTool] = useState<MarkTool>("pen");
  const [color, setColor] = useState<string>(MARK_COLORS[0].value);
  const [screenWidth, setScreenWidth] = useState<number>(MARK_WIDTHS[1].value);
  const [marks, setMarks] = useState<Mark[]>([]);
  const [draft, setDraft] = useState<Mark | null>(null);
  const [text, setText] = useState<{ at: Point; left: number; top: number; value: string; size: number } | null>(null);
  const [shape, setShape] = useState<ShapeTool>("rect");
  const [menu, setMenu] = useState<"shape" | "color" | "width" | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const surface = useRef<SVGSVGElement | null>(null);
  const picture = useRef<HTMLImageElement | null>(null);
  // Cada zona de Ocultar se pixela una vez, al soltarla: no en cada movimiento del arrastre.
  const patches = useRef(new WeakMap<Mark, string | null>());
  const patchOf = (mark: Mark & { kind: "redact" }) => {
    if (!patches.current.has(mark)) {
      patches.current.set(mark, picture.current ? pixelate(picture.current, rectBox(mark.from, mark.to), mark.block) : null);
    }
    return patches.current.get(mark) ?? null;
  };
  const shapeButton = useRef<HTMLButtonElement | null>(null);
  const colorButton = useRef<HTMLButtonElement | null>(null);
  const widthButton = useRef<HTMLButtonElement | null>(null);

  // Las escuchas leen lo último sin volver a colgarse en cada marca.
  const latest = useRef({ onClose, menu, text, saving });
  latest.current = { onClose, menu, text, saving };
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const now = latest.current;
      if (now.text) return; // el cuadro de texto maneja sus teclas
      // Guardando, cerrar dejaría la foto marcada llegando a un editor que ya no está.
      if (event.key === "Escape" && !now.menu && !now.saving) now.onClose();
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "z") {
        event.preventDefault();
        setMarks((current) => current.slice(0, -1));
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  /** Píxeles de la foto por píxel de pantalla: el grosor elegido se ve igual a cualquier zoom. */
  const measure = (event: ReactPointerEvent) => {
    const box = surface.current!.getBoundingClientRect();
    const size = natural!;
    return { point: toImagePoint(event.clientX, event.clientY, box, size), scale: size.width / box.width, box };
  };

  const commitText = () => {
    if (text && text.value.trim()) {
      setMarks((current) => [...current, { kind: "text", at: text.at, text: text.value.trim(), color, size: text.size }]);
    }
    setText(null);
  };

  const onPointerDown = (event: ReactPointerEvent<SVGSVGElement>) => {
    if (!natural || saving) return;
    const { point, scale, box } = measure(event);
    if (tool === "text") {
      // Sin esto el clic le saca el foco al cuadro recién abierto y se cierra vacío.
      event.preventDefault();
      commitText();
      setText({
        at: point,
        left: event.clientX - box.left,
        top: event.clientY - box.top,
        value: "",
        size: Math.round(screenWidth * TEXT_SCALE * scale),
      });
      return;
    }
    if (tool === "step") {
      // Un clic, un número: el siguiente a los que hay (Ctrl+Z lo devuelve).
      const radius = Math.round((10 + screenWidth * 1.5) * scale);
      setMarks((current) => [...current, { kind: "step", at: point, n: current.filter((mark) => mark.kind === "step").length + 1, color, radius }]);
      return;
    }
    event.currentTarget.setPointerCapture?.(event.pointerId);
    const width = screenWidth * scale;
    if (tool === "pen") setDraft({ kind: "pen", points: [point], color, width });
    else if (tool === "redact") setDraft({ kind: "redact", from: point, to: point, block: pixelBlock(natural) });
    else setDraft({ kind: tool, from: point, to: point, color, width });
  };

  const onPointerMove = (event: ReactPointerEvent<SVGSVGElement>) => {
    if (!draft || !natural) return;
    const { point } = measure(event);
    if (draft.kind === "pen") setDraft({ ...draft, points: [...draft.points, point] });
    else if ("to" in draft) setDraft({ ...draft, to: point });
  };

  const onPointerUp = () => {
    if (!draft) return;
    // Un clic suelto con una forma no dibuja nada: no se guarda una marca invisible que Ctrl+Z tenga que sacar.
    const empty = "to" in draft && draft.from[0] === draft.to[0] && draft.from[1] === draft.to[1];
    if (!empty) setMarks((current) => [...current, draft]);
    setDraft(null);
  };

  const pick = (next: MarkTool) => {
    commitText();
    setTool(next);
  };

  const save = async () => {
    if (marks.length === 0) {
      onClose();
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const image = await compose(src, marks);
      if (!image) throw new Error("este equipo no puede dibujar la imagen");
      onSave(image);
    } catch (cause) {
      setError(`No se pudo guardar la foto marcada: ${messageOf(cause)}`);
      setSaving(false);
    }
  };

  const shown = draft ? [...marks, draft] : marks;
  const toolButton = "flex h-9 w-9 items-center justify-center rounded-lg text-ink-muted transition hover:bg-edge/60 hover:text-ink";

  return createPortal(
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Marcar la foto"
      className="fixed inset-0 z-[60] flex flex-col items-center justify-center gap-4 bg-black/85 p-6"
    >
      <div className="relative">
        <img
          ref={picture}
          src={src}
          alt="Foto a marcar"
          draggable={false}
          onLoad={(event) => setNatural({ width: event.currentTarget.naturalWidth, height: event.currentTarget.naturalHeight })}
          className="block max-h-[calc(100vh-9rem)] max-w-[calc(100vw-3rem)] select-none rounded-md"
        />
        {natural && (
          <svg
            ref={surface}
            data-testid="markup-surface"
            viewBox={`0 0 ${natural.width} ${natural.height}`}
            preserveAspectRatio="none"
            onPointerDown={onPointerDown}
            onPointerMove={onPointerMove}
            onPointerUp={onPointerUp}
            onPointerCancel={onPointerUp}
            className={`absolute inset-0 h-full w-full touch-none ${tool === "text" ? "cursor-text" : "cursor-crosshair"}`}
          >
            {shown.map((mark, index) => (
              <MarkShape
                key={index}
                mark={mark}
                patch={mark.kind === "redact" && mark !== draft ? patchOf(mark) : undefined}
              />
            ))}
          </svg>
        )}
        {text && (
          <input
            autoFocus
            aria-label="Texto de la marca"
            value={text.value}
            onChange={(event) => setText({ ...text, value: event.target.value })}
            onKeyDown={(event) => {
              if (event.key === "Enter") commitText();
              if (event.key === "Escape") setText(null);
            }}
            onBlur={commitText}
            style={{ left: text.left, top: text.top, color }}
            className="absolute min-w-24 rounded border border-white/40 bg-black/40 px-1 text-sm font-semibold outline-none"
          />
        )}
      </div>

      {error && (
        <p role="alert" className="text-sm text-rose-300">
          {error}
        </p>
      )}

      <div className="flex max-w-full flex-wrap items-center justify-center gap-1 rounded-xl border border-edge bg-surface-raised p-1 shadow-lg">
        <button
          type="button"
          aria-label="Lápiz"
          title="Lápiz"
          aria-pressed={tool === "pen"}
          onClick={() => pick("pen")}
          className={`${toolButton} ${tool === "pen" ? "bg-edge text-ink" : ""}`}
        >
          <IconPencil size={18} />
        </button>
        <button
          ref={shapeButton}
          type="button"
          aria-label={`Formas: ${SHAPES.find((item) => item.id === shape)!.label}`}
          title="Formas"
          aria-pressed={tool === shape}
          onClick={() => setMenu(menu === "shape" ? null : "shape")}
          className={`${toolButton} w-auto gap-0.5 px-2 ${tool === shape ? "bg-edge text-ink" : ""}`}
        >
          {SHAPE_ICONS[shape]}
          <IconChevronDown size={12} />
        </button>
        <Popover open={menu === "shape"} onOpenChange={(open) => setMenu(open ? "shape" : null)} anchorRef={shapeButton} placement="top-start" role="dialog" aria-label="Formas">
          <div className="flex min-w-36 flex-col gap-0.5 p-1">
            {SHAPES.map((option) => (
              <button
                key={option.id}
                type="button"
                aria-pressed={tool === option.id}
                onClick={() => {
                  setShape(option.id);
                  pick(option.id);
                  setMenu(null);
                }}
                className={`flex items-center gap-2.5 rounded-md px-2 py-1.5 text-sm text-ink-soft hover:bg-edge/60 ${tool === option.id ? "bg-edge/60 text-ink" : ""}`}
              >
                <span aria-hidden="true">{SHAPE_ICONS[option.id]}</span>
                {option.label}
              </button>
            ))}
          </div>
        </Popover>
        <button
          type="button"
          aria-label="Texto"
          title="Texto"
          aria-pressed={tool === "text"}
          onClick={() => pick("text")}
          className={`${toolButton} ${tool === "text" ? "bg-edge text-ink" : ""}`}
        >
          <IconLetterT size={18} />
        </button>
        <span aria-hidden="true" className="mx-1 h-5 w-px bg-divider" />
        <button
          ref={colorButton}
          type="button"
          aria-label="Color"
          title="Color"
          onClick={() => setMenu(menu === "color" ? null : "color")}
          className={toolButton}
        >
          <span className="h-4 w-4 rounded-full border border-white/30" style={{ background: color }} />
        </button>
        <Popover open={menu === "color"} onOpenChange={(open) => setMenu(open ? "color" : null)} anchorRef={colorButton} placement="top-start" aria-label="Color">
          <div className="flex gap-1 p-1">
            {MARK_COLORS.map((option) => (
              <button
                key={option.id}
                type="button"
                aria-label={option.label}
                title={option.label}
                aria-pressed={color === option.value}
                onClick={() => {
                  setColor(option.value);
                  setMenu(null);
                }}
                className={`h-7 w-7 rounded-full border-2 ${color === option.value ? "border-ink" : "border-transparent"}`}
                style={{ background: option.value }}
              />
            ))}
          </div>
        </Popover>
        <button
          ref={widthButton}
          type="button"
          aria-label="Grosor"
          title="Grosor"
          onClick={() => setMenu(menu === "width" ? null : "width")}
          className={toolButton}
        >
          <span className="block w-5 rounded-full bg-ink-muted" style={{ height: Math.max(2, screenWidth / 1.5) }} />
        </button>
        <Popover open={menu === "width"} onOpenChange={(open) => setMenu(open ? "width" : null)} anchorRef={widthButton} placement="top-start" aria-label="Grosor">
          <div className="flex flex-col gap-0.5 p-1">
            {MARK_WIDTHS.map((option) => (
              <button
                key={option.id}
                type="button"
                aria-label={option.label}
                aria-pressed={screenWidth === option.value}
                onClick={() => {
                  setScreenWidth(option.value);
                  setMenu(null);
                }}
                className={`flex items-center gap-3 rounded-md px-2 py-1.5 text-xs text-ink-soft hover:bg-edge/60 ${screenWidth === option.value ? "bg-edge/60" : ""}`}
              >
                <span className="block w-6 rounded-full bg-ink-muted" style={{ height: option.value }} />
                {option.label}
              </button>
            ))}
          </div>
        </Popover>
        <span aria-hidden="true" className="mx-1 h-5 w-px bg-divider" />
        <button
          type="button"
          onClick={() => void save()}
          disabled={saving}
          className="rounded-lg bg-ink px-3 py-1.5 text-sm font-semibold text-surface transition hover:opacity-90 disabled:opacity-50"
        >
          {saving ? "Guardando…" : "Guardar"}
        </button>
        <button
          type="button"
          aria-label="Cerrar sin guardar"
          title="Cerrar sin guardar"
          onClick={onClose}
          disabled={saving}
          className={`${toolButton} disabled:opacity-40`}
        >
          <IconX size={18} />
        </button>
      </div>
    </div>,
    document.body,
  );
}

/** `patch`: la zona de Ocultar ya pixelada; sin él (mientras se arrastra) se ve el recuadro. */
function MarkShape({ mark, patch }: { mark: Mark; patch?: string | null }) {
  if (mark.kind === "text") {
    return (
      <text x={mark.at[0]} y={textBaseline(mark.at, mark.size)} fill={mark.color} style={{ font: markFont(mark.size) }}>
        {mark.text}
      </text>
    );
  }
  if (mark.kind === "redact") {
    const box = rectBox(mark.from, mark.to);
    const at: SVGProps<SVGRectElement> = { x: box.x, y: box.y, width: box.w, height: box.h };
    if (patch === undefined) {
      return <rect {...at} fill="rgba(0,0,0,0.35)" stroke="#ffffff" strokeWidth={2} strokeDasharray="6 4" vectorEffect="non-scaling-stroke" />;
    }
    if (patch === null) return <rect {...at} fill={REDACT_FILL} />;
    return <image href={patch} x={box.x} y={box.y} width={box.w} height={box.h} preserveAspectRatio="none" />;
  }
  if (mark.kind === "step") {
    const label = stepLabel(mark.at, mark.radius);
    return (
      <g>
        <circle cx={mark.at[0]} cy={mark.at[1]} r={mark.radius} fill={mark.color} />
        <text x={label.x} y={label.y} textAnchor="middle" fill={stepInk(mark.color)} style={{ font: markFont(label.size) }}>
          {mark.n}
        </text>
      </g>
    );
  }
  const stroke = { stroke: mark.color, strokeWidth: mark.width, fill: "none", strokeLinecap: "round" as const, strokeLinejoin: "round" as const };
  if (mark.kind === "rect") {
    const box = rectBox(mark.from, mark.to);
    return <rect x={box.x} y={box.y} width={box.w} height={box.h} {...stroke} />;
  }
  if (mark.kind === "ellipse") {
    const box = rectBox(mark.from, mark.to);
    return <ellipse cx={box.x + box.w / 2} cy={box.y + box.h / 2} rx={box.w / 2} ry={box.h / 2} {...stroke} />;
  }
  if (mark.kind === "line") {
    return <line x1={mark.from[0]} y1={mark.from[1]} x2={mark.to[0]} y2={mark.to[1]} {...stroke} />;
  }
  if (mark.kind === "arrow") {
    const [left, right] = arrowHead(mark.from, mark.to, mark.width);
    return (
      <g>
        <line x1={mark.from[0]} y1={mark.from[1]} x2={mark.to[0]} y2={mark.to[1]} {...stroke} />
        <polyline points={([left, mark.to, right] as Point[]).map(([x, y]) => `${x},${y}`).join(" ")} {...stroke} />
      </g>
    );
  }
  const [first] = mark.points;
  if (!first) return null;
  const points = mark.points.length > 1 ? mark.points : [first, first];
  return <polyline points={points.map(([x, y]) => `${x},${y}`).join(" ")} {...stroke} />;
}
