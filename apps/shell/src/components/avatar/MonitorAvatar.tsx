import { useEffect, useId, useRef, type CSSProperties } from "react";
import type { BubbleState } from "@daimon/core";

import { logger } from "../../app/logger";

import {
  EXPRESSIONS,
  EYE_STYLES,
  GLASS_H,
  eyeStyleVars,
  GLASS_W,
  composeEyes,
  eyeRect,
  lerpEyes,
  speakingVoice,
  withBlink,
  withGaze,
  withVoice,
  type EyePair,
  type EyeStyleId,
  type Expression,
} from "./eyes";
import { MONITOR_ATLAS, MONITOR_GLASS, MONITOR_YAWS } from "./monitorFrames";
import { drawFrames, loadAtlas, type AtlasSource } from "./atlas";
import { prefersReducedMotion } from "./motion";
import { DEFAULT_SHELL_COLOR, shellAtlasSrc, type ShellColorId } from "./shells";
import { useExpressionCycle } from "./useExpressionCycle";
import {
  approach,
  ease,
  gazeForPointer,
  headYaw,
  lerpQuad,
  quadMatrix3d,
  sampleYaw,
  yawForPointer,
  type Quad,
} from "./projection";

interface MonitorAvatarProps {
  eyeStyle: EyeStyleId;
  /** Color de la carcasa. */
  shellColor?: ShellColorId;
  state?: BubbleState;
  /** Gira hacia el cursor. Sin él, mira de frente y sólo cambia de expresión. */
  follow?: boolean;
  /**
   * Hacia dónde mirar, de −1 a 1 en cada eje, cuando el mouse está fuera de su ventana (la
   * estela: el ayudante cuenta dónde está). Manda sobre el cursor mientras no sea `null`.
   */
  lookAt?: { x: number; y: number } | null;
  /** Nivel de la voz (0..1): mientras habla, los ojos se estiran y el halo se aviva. */
  amplitude?: number;
  /** Ancho en px; sin él, el que le dé `className`. */
  size?: number;
  className?: string;
}

const MAX_YAW = MONITOR_YAWS[MONITOR_YAWS.length - 1] ?? 36;
/** El cuadro de frente (0°). */
const FRONT = Math.max(0, MONITOR_YAWS.indexOf(0));
const FRONT_GLASS: Quad = MONITOR_GLASS[FRONT] ?? [[0, 0], [1, 0], [1, 1], [0, 1]];
const glassAt = (i: number): Quad => MONITOR_GLASS[i] ?? FRONT_GLASS;
const TWEEN_MS = 280;
const BLINK_MS = 220;
/**
 * Pinta a 30 fps como mucho. Medido en WebKitGTK 2.52 contra el build (28/9, canvas,
 * tema Auro oscuro): con el cursor moviéndose sin parar, el proceso web pasa de 21 % de
 * CPU a 60 fps a 12,6 % a 30; quieto, de 3,8 % a 2,4 %. Casi todo es componer la página.
 */
const MIN_FRAME_MS = 30;
/**
 * El SVG se dibuja más grande de lo que se ve y la matriz lo achica: con
 * `will-change: transform` se rasteriza a su tamaño propio y estirado quedaba borroso.
 */
const SVG_SCALE = 3;
const SVG_W = GLASS_W * SVG_SCALE;
const SVG_H = GLASS_H * SVG_SCALE;
/**
 * Sigue al cursor mientras esté en la ventana; vuelve de frente cuando sale o tras
 * este rato quieto. Con 4 s volvía solo con el cursor quieto y parecía un tic.
 */
const POINTER_IDLE_MS = 15000;

/**
 * El monitor de daimon: la carcasa es un render de Blender en 37 ángulos
 * (`tools/avatar-render/`) y los ojos, un SVG vivo pegado al vidrio con `matrix3d`.
 * No hay WebGL ni librería 3D: al girar se cambia de cuadro y se funden los dos
 * vecinos. El bucle de `requestAnimationFrame` corre sólo mientras algo se mueve
 * (cursor, parpadeo o cambio de expresión) y se apaga solo al asentarse.
 */
export function MonitorAvatar({
  eyeStyle,
  shellColor = DEFAULT_SHELL_COLOR,
  state = "idle",
  follow = true,
  lookAt = null,
  amplitude = 0,
  size,
  className,
}: MonitorAvatarProps) {
  const rootRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const svgRef = useRef<SVGSVGElement>(null);
  const leftRef = useRef<SVGRectElement>(null);
  const rightRef = useRef<SVGRectElement>(null);
  const leftGlowRef = useRef<SVGRectElement>(null);
  const rightGlowRef = useRef<SVGRectElement>(null);
  const clipId = useId();
  const glowId = useId();
  const shineId = useId();

  // Todo lo que anima vive en un ref: el bucle escribe el DOM sin pasar por React.
  const sim = useRef({
    yaw: 0,
    yawTarget: 0,
    /** El giro se arma con lo que pide el cursor más lo que pide la expresión. */
    pointerYaw: 0,
    exprYaw: 0,
    voice: 0,
    voiceSm: 0,
    gx: 0,
    gy: 0,
    gxTarget: 0,
    gyTarget: 0,
    from: EYE_STYLES[eyeStyle],
    to: EYE_STYLES[eyeStyle],
    tweenStart: 0,
    blinkStart: -Infinity,
    width: 0,
    frame: 0,
    last: 0,
    atlas: null as AtlasSource | null,
    /** Qué hay dibujado en el canvas: sólo se repinta si cambia. */
    drawn: "",
  });

  const kickRef = useRef<() => void>(() => {});
  const repaintRef = useRef<() => void>(() => {});

  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    const s = sim.current;
    const reduce = prefersReducedMotion();

    const paint = (eyes: EyePair) => {
      const sample = sampleYaw(MONITOR_YAWS, s.yaw);
      const canvas = canvasRef.current;
      const ctx = canvas?.getContext("2d");
      const key = `${sample.lower}:${sample.upper}:${sample.t.toFixed(2)}:${canvas?.width}`;
      if (ctx && s.atlas && key !== s.drawn) {
        drawFrames(ctx, s.atlas, sample.lower, sample.upper, sample.t);
        s.drawn = key;
      }
      const w = s.width;
      const h = w / MONITOR_ATLAS.aspect;
      const [a, b, c, d] = lerpQuad(glassAt(sample.lower), glassAt(sample.upper), sample.t);
      const px: Quad = [
        [a[0] * w, a[1] * h],
        [b[0] * w, b[1] * h],
        [c[0] * w, c[1] * h],
        [d[0] * w, d[1] * h],
      ];
      svgRef.current!.style.transform = quadMatrix3d(SVG_W, SVG_H, px);
      const rects: [SVGRectElement | null, SVGRectElement | null, typeof eyes.left][] = [
        [leftRef.current, leftGlowRef.current, eyes.left],
        [rightRef.current, rightGlowRef.current, eyes.right],
      ];
      for (const [el, glow, eye] of rects) {
        const r = eyeRect(eye);
        for (const node of [el, glow]) {
          if (!node) continue;
          node.setAttribute("x", r.x.toFixed(2));
          node.setAttribute("y", r.y.toFixed(2));
          node.setAttribute("width", r.width.toFixed(2));
          node.setAttribute("height", r.height.toFixed(2));
          node.setAttribute("rx", r.rx.toFixed(2));
          node.setAttribute("transform", r.transform);
        }
      }
    };

    const step = (now: number) => {
      if (s.last && now - s.last < MIN_FRAME_MS) {
        s.frame = requestAnimationFrame(step);
        return;
      }
      const dt = s.last ? Math.min(64, now - s.last) : 16;
      s.last = now;
      s.yaw = approach(s.yaw, s.yawTarget, dt, 7);
      s.gx = approach(s.gx, s.gxTarget, dt, 10);
      s.gy = approach(s.gy, s.gyTarget, dt, 10);
      s.voiceSm = approach(s.voiceSm, s.voice, dt, 18);
      const tween = Math.min(1, (now - s.tweenStart) / TWEEN_MS);
      const blinkT = (now - s.blinkStart) / BLINK_MS;
      const closed = blinkT >= 0 && blinkT < 1 ? Math.sin(Math.PI * blinkT) : 0;
      const eyes = withBlink(
        withVoice(withGaze(lerpEyes(s.from, s.to, ease(tween)), s.gx, s.gy), s.voiceSm),
        closed,
      );
      paint(eyes);
      const settled =
        Math.abs(s.yaw - s.yawTarget) < 0.02 &&
        Math.abs(s.gx - s.gxTarget) < 0.01 &&
        Math.abs(s.gy - s.gyTarget) < 0.01 &&
        Math.abs(s.voiceSm - s.voice) < 0.01 &&
        tween >= 1 &&
        closed === 0;
      if (settled) {
        s.frame = 0;
        s.last = 0;
        return;
      }
      s.frame = requestAnimationFrame(step);
    };

    const kick = () => {
      if (!s.frame && s.width) s.frame = requestAnimationFrame(step);
    };
    kickRef.current = kick;

    const measure = () => {
      s.width = root.clientWidth;
      const canvas = canvasRef.current;
      if (canvas && s.width) {
        const dpr = Math.min(2, window.devicePixelRatio || 1);
        canvas.width = Math.round(s.width * dpr);
        canvas.height = Math.round((s.width / MONITOR_ATLAS.aspect) * dpr);
        s.drawn = "";
      }
      if (s.width) paint(withGaze(s.to, s.gx, s.gy));
    };
    repaintRef.current = measure;
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(measure);
    observer?.observe(root);
    measure();

    let idleTimer = 0;
    const onPointer = (event: PointerEvent) => {
      const box = root.getBoundingClientRect();
      const dx = event.clientX - (box.left + box.width / 2);
      const dy = event.clientY - (box.top + box.height * 0.45);
      s.pointerYaw = yawForPointer(dx, MAX_YAW);
      s.yawTarget = headYaw(s.pointerYaw, s.exprYaw, MAX_YAW);
      const gaze = gazeForPointer(dx, dy);
      s.gxTarget = gaze.x;
      s.gyTarget = gaze.y;
      kick();
      clearTimeout(idleTimer);
      idleTimer = window.setTimeout(lookAhead, POINTER_IDLE_MS);
    };
    function lookAhead() {
      s.pointerYaw = 0;
      s.yawTarget = headYaw(0, s.exprYaw, MAX_YAW);
      s.gxTarget = 0;
      s.gyTarget = 0;
      kick();
    }
    const onLeave = (event: MouseEvent) => {
      if (!event.relatedTarget) lookAhead();
    };
    if (follow && !reduce) {
      window.addEventListener("pointermove", onPointer, { passive: true });
      document.addEventListener("mouseout", onLeave);
    }

    // Parpadeo: cada 2,8–5 s, como en el Avatar Lab.
    let blinkTimer = 0;
    const scheduleBlink = () => {
      blinkTimer = window.setTimeout(() => {
        s.blinkStart = performance.now();
        kick();
        scheduleBlink();
      }, 2800 + Math.random() * 2200);
    };
    if (!reduce) scheduleBlink();

    return () => {
      observer?.disconnect();
      window.removeEventListener("pointermove", onPointer);
      document.removeEventListener("mouseout", onLeave);
      clearTimeout(idleTimer);
      clearTimeout(blinkTimer);
      cancelAnimationFrame(s.frame);
      s.frame = 0;
      s.last = 0;
    };
  }, [follow]);

  // Mirar hacia afuera de la ventana: lo mismo que el cursor, con la distancia que daría un
  // mouse a media pantalla en esa dirección.
  const lookX = lookAt?.x ?? null;
  const lookY = lookAt?.y ?? null;
  useEffect(() => {
    if (lookX === null || lookY === null) return;
    const s = sim.current;
    const dx = lookX * 640;
    const dy = lookY * 480;
    s.pointerYaw = yawForPointer(dx, MAX_YAW);
    s.yawTarget = headYaw(s.pointerYaw, s.exprYaw, MAX_YAW);
    const gaze = gazeForPointer(dx, dy);
    s.gxTarget = gaze.x;
    s.gyTarget = gaze.y;
    kickRef.current();
  }, [lookX, lookY]);

  // La carcasa del color elegido. Hasta que la hoja nueva está lista queda dibujada la
  // anterior: cambiar de color en Ajustes no deja el monitor vacío ni parpadea.
  useEffect(() => {
    let alive = true;
    loadAtlas(shellAtlasSrc(shellColor))
      .then((atlas) => {
        if (!alive) return;
        sim.current.atlas = atlas;
        repaintRef.current();
      })
      .catch((err: unknown) => {
        // Sin atlas el monitor queda sin carcasa (sólo los ojos): que se sepa por qué.
        logger.error("No se pudo cargar la carcasa del monitor:", err);
      });
    return () => {
      alive = false;
    };
  }, [shellColor]);

  // La ronda de expresiones del estado (useExpressionCycle), sobre el estilo elegido:
  // cada cambio arranca un fundido desde donde esté la cara ahora.
  const expression = useExpressionCycle(state);
  useEffect(() => {
    const s = sim.current;
    const now = performance.now();
    const tween = Math.min(1, (now - s.tweenStart) / TWEEN_MS);
    s.from = lerpEyes(s.from, s.to, ease(tween));
    const expr: Expression = EXPRESSIONS[expression];
    s.to = composeEyes(EYE_STYLES[eyeStyle], expr);
    s.exprYaw = expr.yaw ?? 0;
    s.yawTarget = headYaw(s.pointerYaw, s.exprYaw, MAX_YAW);
    s.tweenStart = now;
    kickRef.current();
  }, [eyeStyle, expression]);

  // La voz: sólo despierta el bucle si cambia de verdad.
  const voice = speakingVoice(state, amplitude);
  useEffect(() => {
    const s = sim.current;
    if (Math.abs(voice - s.voice) < 0.01) return;
    s.voice = voice;
    kickRef.current();
  }, [voice]);

  return (
    <div
      ref={rootRef}
      data-eye-style={eyeStyle}
      data-shell-color={shellColor}
      className={`relative ${className ?? ""}`}
      style={{
        width: size,
        aspectRatio: String(MONITOR_ATLAS.aspect),
        ["--voice" as string]: voice.toFixed(2),
        // Cada personaje con su color: no depende del tema.
        ...(eyeStyleVars(eyeStyle) as CSSProperties),
      }}
    >
      {/* Sombra de contacto: fija, no se recalcula al girar. */}
      <div
        aria-hidden
        className="pointer-events-none absolute"
        style={{
          left: "12%",
          right: "12%",
          bottom: "-3%",
          height: "12%",
          background: "radial-gradient(closest-side, rgba(0,0,0,0.28), rgba(0,0,0,0.12) 55%, transparent)",
        }}
      />
      <canvas ref={canvasRef} aria-hidden className="absolute inset-0 h-full w-full" />
      <svg
        ref={svgRef}
        aria-hidden
        viewBox={`0 0 ${GLASS_W} ${GLASS_H}`}
        width={SVG_W}
        height={SVG_H}
        className="pointer-events-none absolute left-0 top-0"
        style={{ transformOrigin: "0 0", willChange: "transform", overflow: "visible" }}
      >
        <defs>
          <clipPath id={clipId}>
            <rect width={GLASS_W} height={GLASS_H} rx={10} />
          </clipPath>
          {/* Filtro SVG y no CSS: WebKitGTK sí lo aplica dentro del SVG. Sólo se
              recalcula cuando los ojos cambian; quieto no cuesta. */}
          <filter id={glowId} x="-60%" y="-60%" width="220%" height="220%">
            <feGaussianBlur stdDeviation="3" />
          </filter>
          <linearGradient id={shineId} x1="0" y1="0" x2="0.6" y2="1">
            <stop offset="0%" stopColor="#fff" stopOpacity="0.07" />
            <stop offset="45%" stopColor="#fff" stopOpacity="0" />
          </linearGradient>
        </defs>
        <g clipPath={`url(#${clipId})`}>
          <g
            filter={`url(#${glowId})`}
            fill="var(--color-crt-eye-glow)"
            style={{ opacity: "calc(0.55 + 0.45 * var(--voice, 0))", transition: "opacity 120ms ease" }}
          >
            <rect ref={leftGlowRef} />
            <rect ref={rightGlowRef} />
          </g>
          <g fill="var(--color-crt-eye-glow)">
            <rect ref={leftRef} data-eye="left" />
            <rect ref={rightRef} data-eye="right" />
          </g>
          <rect width={GLASS_W} height={GLASS_H} fill={`url(#${shineId})`} />
        </g>
      </svg>
    </div>
  );
}
