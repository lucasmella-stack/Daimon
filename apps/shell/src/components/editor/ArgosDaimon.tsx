import { useEffect, useRef, useState } from "react";
import { IconExternalLink, IconX } from "@tabler/icons-react";

import type { ArgosLayout } from "../../app/argosLayout";
import { useArgosDaimonChat } from "../../hooks/useArgosDaimonChat";
import { useDialogVoice } from "../../hooks/useDialogVoice";
import { useEyeStyleSetting } from "../../hooks/useEyeStyleSetting";
import { EYE_STYLES, eyeRect, GLASS_H, GLASS_W, withBlink, withGaze, type EyePair } from "../avatar/eyes";
import { prefersReducedMotion } from "../avatar/motion";
import { gazeForPointer } from "../avatar/projection";
import { CrtMonitor } from "../bubble/CrtMonitor";
import type { DialogChoice } from "../bubble/DialogBubble";
import { PRESENCE_MONITOR_SIZE } from "../bubble/presence";
import { ScreenChatPanel } from "../screenoverlay/ScreenChatPanel";
import { ScreenKey, ScreenKeypad } from "../screenoverlay/ScreenSideButtons";
import { rectStyle } from "./ArgosBoard";

export interface ArgosDaimonLink {
  /** Está suelto: la bola anda por el escritorio y el nodo queda vacío. */
  out: boolean;
  /** Lo que se va escribiendo de la respuesta en curso. */
  streaming: string;
  onSend: (text: string) => Promise<string>;
  /** Desprenderlo, o traerlo de vuelta: lo mismo que «Daimon acompañante» en el costado. */
  onToggleOut: () => void;
  /** Otras sesiones que esperan un permiso. */
  asking: readonly { id: string; title: string }[];
  onGo: (id: string) => void;
}

/** Cuánto hay que tirar del monitor para que se desprenda. */
const DETACH_PX = 90;
const TAP_PX = 4;
/** Lugar de las teclas, a la derecha del monitor: su ancho más el aire. */
const KEYS_W = 46;
const MAX_GO = 2;
/** Un título largo haría crecer el globo hasta la pantalla de arriba. */
const brief = (title: string, max: number) => (title.length > max ? `${title.slice(0, max - 1).trimEnd()}…` : title);

function askingText(asking: ArgosDaimonLink["asking"]): string {
  return asking.length === 1
    ? `«${brief(asking[0]!.title, 44)}» espera tu permiso.`
    : `${asking.length} sesiones esperan tu permiso.`;
}

/**
 * Daimon en el tablero de Argos: un nodo con sus ojos que, al tocarlo, abre el
 * mismo monitor de la bola, con sus teclas y su caja. Se desprende tirando de él o con su tecla: ahí
 * sale la bola de siempre, y tocar el nodo vacío la trae de vuelta.
 */
export function ArgosDaimon({
  place,
  link,
  open,
  onOpenChange,
}: {
  place: NonNullable<ArgosLayout["daimon"]>;
  link: ArgosDaimonLink;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const calls = link.asking.length > 0 && !open;
  const label = link.out ? "Traer a Daimon de vuelta" : open ? "Cerrar a Daimon" : "Abrir a Daimon";
  const press = () => {
    if (link.out) link.onToggleOut();
    else onOpenChange(!open);
  };
  return (
    <>
      <button
        type="button"
        data-argos-daimon={link.out ? "out" : open ? "open" : "idle"}
        aria-label={calls ? `${label}: ${askingText(link.asking)}` : label}
        title={calls ? askingText(link.asking) : label}
        aria-expanded={link.out ? undefined : open}
        onClick={press}
        style={rectStyle(place.node)}
        className={`argos-daimon absolute z-10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent ${calls ? "argos-asks" : ""}`}
      >
        {!link.out && <NodeEyes closed={open} />}
        {calls && <span className="argos-daimon-count">{link.asking.length}</span>}
      </button>
      {open && place.block && <OpenDaimon place={{ node: place.node, block: place.block }} link={link} onClose={() => onOpenChange(false)} />}
    </>
  );
}

/** Los ojos del personaje elegido, siguiendo al mouse. */
function NodeEyes({ closed }: { closed: boolean }) {
  const style = useEyeStyleSetting();
  const ref = useRef<SVGSVGElement>(null);
  const [gaze, setGaze] = useState({ x: 0, y: 0 });
  useEffect(() => {
    if (closed || prefersReducedMotion()) return;
    let frame = 0;
    const onMove = (event: PointerEvent) => {
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        const box = ref.current?.getBoundingClientRect();
        if (!box) return;
        const next = gazeForPointer(event.clientX - box.left - box.width / 2, event.clientY - box.top - box.height / 2);
        // Redondeado: lejos del nodo la mirada casi no cambia y no hace falta redibujar.
        setGaze((prev) => {
          const x = Math.round(next.x);
          const y = Math.round(next.y);
          return prev.x === x && prev.y === y ? prev : { x, y };
        });
      });
    };
    window.addEventListener("pointermove", onMove);
    return () => {
      window.removeEventListener("pointermove", onMove);
      cancelAnimationFrame(frame);
    };
  }, [closed]);
  const eyes: EyePair = closed ? withBlink(EYE_STYLES[style], 1) : withGaze(EYE_STYLES[style], gaze.x, gaze.y);
  return (
    <svg ref={ref} aria-hidden viewBox={`0 0 ${GLASS_W} ${GLASS_H}`} className="h-full w-full">
      <g className={closed ? undefined : "argos-daimon-eyes"} fill="var(--color-crt-eye)">
        <rect {...eyeRect(eyes.left)} />
        <rect {...eyeRect(eyes.right)} />
      </g>
    </svg>
  );
}

function OpenDaimon({
  place,
  link,
  onClose,
}: {
  place: { node: ArgosLayout["chat"]; block: ArgosLayout["chat"] };
  link: ArgosDaimonLink;
  onClose: () => void;
}) {
  const chat = useArgosDaimonChat({ streaming: link.streaming, onSend: link.onSend });
  const talk = useDialogVoice();
  // Si lo llamaron, abre contando por qué; si no, como la bola: el monitor solo.
  const [panel, setPanel] = useState(link.asking.length > 0);
  const quiet = chat.answer === null && !chat.waiting;
  const notice = quiet && link.asking.length > 0 ? askingText(link.asking) : null;
  const choices: DialogChoice[] | undefined = notice
    ? link.asking.slice(0, MAX_GO).map(({ id, title }) => ({
        label: link.asking.length === 1 ? "Ir a verla" : `Ir a ${brief(title, 24)}`,
        onSelect: () => {
          onClose();
          link.onGo(id);
        },
      }))
    : undefined;

  // Escape adentro lo cierra a él, no a lo que haya detrás.
  const box = useRef<HTMLDivElement>(null);
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    const here = box.current!;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.stopPropagation();
      close.current();
    };
    here.addEventListener("keydown", onKey);
    return () => here.removeEventListener("keydown", onKey);
  }, []);

  const monitor = useRef<HTMLButtonElement>(null);
  const drag = useRef<{ x: number; y: number; far: number } | null>(null);
  const dragged = useRef(false);
  const settle = (event: React.PointerEvent) => {
    const start = drag.current;
    drag.current = null;
    if (!start) return;
    monitor.current!.style.translate = "";
    dragged.current = start.far > TAP_PX;
    if (event.type === "pointerup" && Math.hypot(event.clientX - start.x, event.clientY - start.y) > DETACH_PX) link.onToggleOut();
  };

  const { block, node } = place;
  const center = block.x + block.w - KEYS_W - PRESENCE_MONITOR_SIZE / 2;
  const cord = { left: center, top: block.y + block.h, width: node.x + node.w / 2 - center, height: node.y - block.y - block.h };
  return (
    <>
      <svg aria-hidden className="pointer-events-none absolute overflow-visible" style={cord} fill="none">
        <path
          d={`M0,0C0,${cord.height} ${cord.width},0 ${cord.width},${cord.height}`}
          stroke="var(--color-crt-eye-glow)"
          strokeWidth={2}
          strokeLinecap="round"
        />
      </svg>
      <div
        ref={box}
        data-argos-daimon-block
        role="group"
        aria-label="Daimon"
        style={rectStyle(block)}
        className="pointer-events-none absolute z-20 flex items-end justify-end"
      >
        {panel && (
          <div className="pointer-events-auto flex min-w-0 flex-1 flex-col justify-end">
            <ScreenChatPanel
              draft={chat.draft}
              answer={notice ?? chat.answer}
              waiting={chat.waiting}
              dictating={chat.dictating}
              onDraftChange={chat.setDraft}
              onSubmit={() => void chat.send()}
              onDictate={() => void chat.dictate()}
              onSpeak={talk.onSpeak}
              choices={choices}
              ownWindow={false}
            />
          </div>
        )}
        <div className="pointer-events-auto relative shrink-0" style={{ marginRight: KEYS_W }}>
          <button
            ref={monitor}
            type="button"
            aria-label={panel ? "Cerrar la caja de Daimon" : "Escribirle a Daimon"}
            title={panel ? "Tocá para cerrar" : "Tocá para escribirle; tirá para desprenderlo"}
            onPointerDown={(event) => {
              if (event.button !== 0) return;
              dragged.current = false;
              drag.current = { x: event.clientX, y: event.clientY, far: 0 };
              event.currentTarget.setPointerCapture?.(event.pointerId);
            }}
            onPointerMove={(event) => {
              const start = drag.current;
              if (!start) return;
              const dx = event.clientX - start.x;
              const dy = event.clientY - start.y;
              start.far = Math.max(start.far, Math.hypot(dx, dy));
              if (start.far > TAP_PX) event.currentTarget.style.translate = `${dx}px ${dy}px`;
            }}
            onPointerUp={settle}
            onPointerCancel={settle}
            onClick={() => {
              if (!dragged.current) setPanel((shown) => !shown);
              dragged.current = false;
            }}
            className="relative z-10 block cursor-pointer touch-none rounded-xl transition-transform hover:scale-110 focus:outline-none focus-visible:ring-2 focus-visible:ring-(--color-crt-eye)/60"
          >
            <CrtMonitor
              follow
              state={chat.dictating ? "listening" : chat.waiting ? "thinking" : talk.speaking ? "speaking" : "idle"}
              amplitude={talk.amplitude}
              size={PRESENCE_MONITOR_SIZE}
            />
          </button>
          <ScreenKeypad side="right">
            <ScreenKey label="Desprender a Daimon" onClick={link.onToggleOut}>
              <IconExternalLink size={16} />
            </ScreenKey>
            <ScreenKey label="Cerrar a Daimon" danger onClick={onClose}>
              <IconX size={16} />
            </ScreenKey>
          </ScreenKeypad>
        </div>
      </div>
    </>
  );
}
