import { useEffect, useId, useMemo, useState, type CSSProperties } from "react";
import type { BubbleState } from "@daimon/core";

import { useEyeStyleSetting } from "../../hooks/useEyeStyleSetting";
import {
  EXPRESSIONS,
  EYE_STYLES,
  GLASS_H,
  composeEyes,
  eyeRect,
  eyeStyleVars,
  withBlink,
  withGaze,
  type ExpressionId,
} from "../avatar/eyes";
import { prefersReducedMotion } from "../avatar/motion";

interface CrtEyesProps {
  state: BubbleState;
  amplitude?: number;
  size?: number;
  transparent?: boolean;
  className?: string;
  /** Los ojos se juntan en el cuadrado de stop: tocar corta a Daimon mientras habla. */
  stop?: boolean;
}

const BAR = { x: 24, y: 44, width: 52, height: 8, segment: 18 };

/**
 * Lo que muestra la pantallita mientras daimon piensa: una barra indeterminada
 * en lugar de los ojos. La primera respuesta del motor local puede tardar
 * decenas de segundos y con los ojos animando no se distinguía de un cuelgue;
 * una barra dice "estoy trabajando" sin sumar una línea de texto a la interfaz.
 */
function LoadingBar({ reduce }: { reduce: boolean }) {
  const clipId = useId();
  return (
    <g>
      <rect
        x={BAR.x}
        y={BAR.y}
        width={BAR.width}
        height={BAR.height}
        rx={BAR.height / 2}
        fill="var(--color-crt-screen-deep)"
        opacity={0.6}
      />
      <defs>
        <clipPath id={clipId}>
          <rect
            x={BAR.x}
            y={BAR.y}
            width={BAR.width}
            height={BAR.height}
            rx={BAR.height / 2}
          />
        </clipPath>
      </defs>
      <g clipPath={`url(#${clipId})`}>
        <rect
          className={reduce ? undefined : "crt-load-bar"}
          x={BAR.x}
          y={BAR.y}
          width={reduce ? BAR.width * 0.4 : BAR.segment}
          height={BAR.height}
          rx={BAR.height / 2}
          fill="var(--color-crt-eye)"
        />
      </g>
    </g>
  );
}

/** La expresión de la pantallita según el estado (las mismas del monitor). */
function expressionFor(state: BubbleState, hover: boolean): ExpressionId {
  if (state === "speaking") return "joyful";
  if (state === "listening" || hover) return "attentive";
  return "neutral";
}

export function CrtEyes({
  state,
  amplitude = 0,
  size,
  transparent = false,
  className,
  stop = false,
}: CrtEyesProps) {
  // Los ojos y el color del personaje elegido en Ajustes (Daimon, Marvin o Ada).
  const eyeStyle = useEyeStyleSetting();
  const bloomId = useId();
  const [hover, setHover] = useState(false);
  const [blink, setBlink] = useState(false);
  const [wander, setWander] = useState({ x: 0, y: 0 });

  const reduce = useMemo(prefersReducedMotion, []);

  const expr = useMemo(() => expressionFor(state, hover), [state, hover]);
  const activity = Math.min(1, Math.max(0, amplitude));

  const eyes = useMemo(
    () =>
      withBlink(
        withGaze(
          composeEyes(EYE_STYLES[eyeStyle], EXPRESSIONS[expr]),
          reduce ? 0 : wander.x,
          reduce ? 0 : wander.y,
        ),
        blink ? 1 : 0,
      ),
    [eyeStyle, expr, reduce, wander, blink],
  );

  useEffect(() => {
    if (reduce) return;
    let alive = true;
    let next = 0;
    const loop = () => {
      next = window.setTimeout(() => {
        if (!alive) return;
        setWander({ x: (Math.random() - 0.5) * 4.4, y: (Math.random() - 0.5) * 3 });
        loop();
      }, 2600 + Math.random() * 1800);
    };
    loop();
    return () => {
      alive = false;
      clearTimeout(next);
    };
  }, [reduce]);

  useEffect(() => {
    if (reduce) {
      setBlink(false);
      return;
    }
    let alive = true;
    let openTimer = 0;
    let nextTimer = 0;
    const schedule = () => {
      nextTimer = window.setTimeout(() => {
        if (!alive) return;
        setBlink(true);
        openTimer = window.setTimeout(() => {
          if (alive) setBlink(false);
        }, 150);
        schedule();
      }, 2400 + Math.random() * 3600);
    };
    schedule();
    return () => {
      alive = false;
      clearTimeout(openTimer);
      clearTimeout(nextTimer);
    };
  }, [reduce]);

  const voiceOpacity = activity > 0.03 ? 0.3 + 0.6 * activity : 0;
  const eyeVars = eyeStyleVars(eyeStyle) as CSSProperties;

  return (
    <div
      data-state={state}
      onMouseEnter={() => setHover(true)}
      onMouseLeave={() => setHover(false)}
      className={`relative block overflow-hidden ${transparent ? "" : "rounded-[14%]"} ${
        className ?? ""
      }`}
      style={{
        ...eyeVars,
        width: size,
        height: size,
        ...(transparent
          ? {}
          : {
              // El vidrio toma un poco de la luz de los ojos, como en el logo.
              background:
                "radial-gradient(70% 55% at 50% 48%, color-mix(in srgb, var(--color-crt-eye-glow) 14%, transparent), transparent 70%), radial-gradient(120% 120% at 50% 32%, #2c2926 0%, var(--color-crt-screen) 58%, var(--color-crt-screen-deep) 100%)",
              boxShadow:
                "inset 0 0 14px rgba(0,0,0,0.85), inset 0 2px 5px rgba(255,255,255,0.05)",
            }),
      }}
    >
      <svg
        viewBox="0 0 100 100"
        className="pointer-events-none absolute inset-0 h-full w-full"
        style={{ overflow: "visible" }}
      >
        <defs>
          {/* Filtro SVG y no CSS: WebKitGTK sí lo aplica dentro del SVG. */}
          <filter id={bloomId} x="-80%" y="-80%" width="260%" height="260%">
            <feGaussianBlur stdDeviation="3" />
          </filter>
        </defs>
        {stop ? (
          <g data-eye-stop="">
            <rect x={31} y={31} width={38} height={38} rx={7} fill="var(--color-crt-eye-glow)" filter={`url(#${bloomId})`} opacity={0.6} />
            <rect x={31} y={31} width={38} height={38} rx={7} fill="var(--color-crt-eye-glow)" />
          </g>
        ) : state === "thinking" ? (
          <LoadingBar reduce={reduce} />
        ) : (
          // Los ojos del personaje, en unidades del vidrio del monitor: se centran en el
          // cuadrado y se agrandan para que se lean en una pantallita de 30 px.
          <g transform={`translate(50 50) scale(1.4) translate(-50 ${-GLASS_H / 2})`}>
            {[eyes.left, eyes.right].map((eye, i) => {
              const r = eyeRect(eye);
              return (
                <g key={i}>
                  <rect
                    {...r}
                    fill="var(--color-crt-eye-glow)"
                    filter={`url(#${bloomId})`}
                    style={{ opacity: 0.5 + 0.5 * voiceOpacity, transition: "opacity 120ms ease" }}
                  />
                  <rect {...r} fill="var(--color-crt-eye-glow)" data-eye-core="" />
                </g>
              );
            })}
          </g>
        )}
      </svg>

      {/* Las líneas del vidrio, fijas y sin blend. Antes había además una franja
          que bajaba sin parar, un parpadeo de todo el vidrio y el halo de los
          ojos respirando, y las líneas iban en `mix-blend-mode: overlay`:
          WebKitGTK redibujaba la pantallita en cada cuadro (medido el 27/9 en
          la app real: 19 % de CPU del proceso web en reposo; así, 6 %) y el
          input "pestañeaba". Los ojos siguen parpadeando y mirando por timers. */}
      <div
        aria-hidden
        className="pointer-events-none absolute inset-0"
        style={{
          backgroundImage:
            "repeating-linear-gradient(to bottom, rgba(255,255,255,0.03) 0 1px, transparent 1px 3px)",
        }}
      />
      <div
        aria-hidden
        className="pointer-events-none absolute -left-[20%] -top-[25%] h-[60%] w-[70%] rotate-[-12deg] blur-md"
        style={{
          background:
            "radial-gradient(ellipse at 30% 30%, rgba(255,255,255,0.14), transparent 62%)",
        }}
      />
    </div>
  );
}
