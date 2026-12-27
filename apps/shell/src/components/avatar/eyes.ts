import type { BubbleState } from "@daimon/core";

/**
 * Los ojos del monitor: dos píldoras (rectángulos con las puntas redondas) dibujadas
 * sobre el vidrio. Cada estilo es una forma base y cada expresión, un delta que se le
 * suma: así cualquier expresión sirve para cualquier estilo. La idea viene del
 * Avatar Lab de Bible Strong (AGPL, https://github.com/smontlouis/bible-strong-avatar-lab);
 * el código y los valores son propios, calibrados sobre el vidrio de este monitor.
 *
 * Unidades: el vidrio mide GLASS_W × GLASS_H y el origen es su centro; y crece hacia abajo.
 */
export const GLASS_W = 100;
/** 70 × 51,2 mm en el modelo (`tools/avatar-render/monitor_model.py`). */
export const GLASS_H = (51.2 / 70) * GLASS_W;

export interface Eye {
  x: number;
  y: number;
  w: number;
  h: number;
  /** Grados, horario. */
  angle: number;
}

export interface EyePair {
  left: Eye;
  right: Eye;
}

export type EyeStyleId = "daimon" | "marvin" | "ada";

export const EYE_STYLE_IDS: readonly EyeStyleId[] = ["daimon", "marvin", "ada"];

export const EYE_STYLE_LABELS: Record<EyeStyleId, string> = {
  daimon: "Daimon",
  marvin: "Marvin",
  ada: "Ada",
};

export const DEFAULT_EYE_STYLE: EyeStyleId = "daimon";

export function isEyeStyleId(value: unknown): value is EyeStyleId {
  return typeof value === "string" && (EYE_STYLE_IDS as readonly string[]).includes(value);
}

const pair = (left: Eye, right: Eye): EyePair => ({ left, right });

export const EYE_STYLES: Record<EyeStyleId, EyePair> = {
  // Dos píldoras altas y parejas: alto ≈ 2,1 anchos, centros a 1,64 anchos.
  daimon: pair(
    { x: -10.65, y: -2, w: 13, h: 27.3, angle: 0 },
    { x: 10.65, y: -2, w: 13, h: 27.3, angle: 0 },
  ),
  // Más finas y juntas: alto 2,5 anchos.
  marvin: pair(
    { x: -7.9, y: -2.5, w: 9, h: 22.5, angle: 0 },
    { x: 7.9, y: -2.5, w: 9, h: 22.5, angle: 0 },
  ),
  // Asimétricos: uno corto y otro alto, los dos inclinados y corridos a la izquierda (". /").
  ada: pair(
    { x: -12.5, y: 1, w: 9.5, h: 18.7, angle: 7.5 },
    { x: 4, y: -4.5, w: 9.5, h: 33.2, angle: 7.8 },
  ),
};

/** Cada personaje con su color fijo: le da personalidad. */
export const EYE_STYLE_PALETTES: Record<EyeStyleId, { eye: string; hi: string; glow: string }> = {
  daimon: { eye: "#a8eef7", hi: "#e8fbfe", glow: "#46d3e6" },
  marvin: { eye: "#a6f2c4", hi: "#e9fdf1", glow: "#4fe08a" },
  ada: { eye: "#ffc2ad", hi: "#fff0ea", glow: "#ff8a65" },
};

/** El tono (grados HSL) del color de un personaje: para lo que todavía se tiñe por tono
 *  (el halo de las pantallitas en CSS y la esfera nativa de Android). */
export function eyeStyleHue(id: EyeStyleId): number {
  const hex = EYE_STYLE_PALETTES[id].glow;
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255) as [number, number, number];
  const max = Math.max(r, g, b);
  const d = max - Math.min(r, g, b);
  if (d === 0) return 0;
  const h = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return Math.round((h * 60 + 360) % 360);
}

/** Pinta las variables de color de los ojos del personaje sobre un elemento (el root de
 *  cada ventana: la app y la pantallita del escritorio). */
export function applyEyeStyleVars(element: HTMLElement, id: EyeStyleId): void {
  for (const [name, value] of Object.entries(eyeStyleVars(id))) element.style.setProperty(name, value);
}

/** Las variables de color de los ojos (`--color-crt-eye*`) del personaje. */
export function eyeStyleVars(id: EyeStyleId): Record<string, string> {
  const palette = EYE_STYLE_PALETTES[id];
  return {
    "--color-crt-eye": palette.eye,
    "--color-crt-eye-hi": palette.hi,
    "--color-crt-eye-glow": palette.glow,
  };
}

interface EyeDelta {
  dx?: number;
  dy?: number;
  dw?: number;
  dh?: number;
  da?: number;
}

export interface Expression {
  left?: EyeDelta;
  right?: EyeDelta;
  /** Hacia dónde mira: mueve los dos ojos. */
  gaze?: { x: number; y: number };
  /** Giro de la cabeza (grados, positivo a la derecha del que mira): mirar de reojo. */
  yaw?: number;
}

const both = (d: EyeDelta): Pick<Expression, "left" | "right"> => ({ left: d, right: d });

/**
 * Las 27 expresiones de las láminas que pasó Lucas (Freddy/Nova/Strobi del Avatar Lab,
 * 00–26), calibradas a ojo sobre las capturas: son deltas en unidades del vidrio que se
 * suman a la forma base de cada personaje. Las 25 y 26 cambiaban el color del cuerpo;
 * acá sólo se toma la forma de los ojos.
 */
export const EXPRESSIONS = {
  neutral: {},
  // 00 — mira arriba y de costado, ojitos chicos.
  glanceUp: { ...both({ dw: -2, dh: -8, da: -15 }), gaze: { x: 12, y: -10 }, yaw: 12 },
  // 01 — mira abajo.
  down: { ...both({ dh: -3 }), gaze: { x: 0, y: 6 } },
  // 02 — contento, guiña con un ojo acostado.
  wink: { left: { dh: -6, da: -12 }, right: { dh: -8, da: 75 }, gaze: { x: -2, y: 4 } },
  // 03 — chiquitos, arriba.
  small: { ...both({ dw: -2, dh: -10 }), gaze: { x: 4, y: -2 } },
  // 04 — dos puntos grandes, abajo a la derecha.
  dotsRight: { left: { dw: 4, dh: -9.5 }, right: { dw: 6, dh: -7, da: 30 }, gaze: { x: 6, y: 6 }, yaw: 8 },
  // 05 — dos puntos, abajo a la izquierda, uno más chico.
  dotsLeft: { left: { dw: 2, dh: -10, da: -20 }, right: { dw: 5, dh: -8.5 }, gaze: { x: -8, y: 4 }, yaw: -10 },
  // 06 — dos rayitas: ojos entrecerrados.
  lines: { left: { dx: -2, dw: -4, dh: -12, da: 80 }, right: { dx: 2, dw: -4, dh: -12, da: 100 }, gaze: { x: 2, y: 0 } },
  // 07 — enojado mirando a la derecha.
  angryRight: { left: { dh: -10, da: -35 }, right: { dh: -10, da: 20 }, gaze: { x: 6, y: -6 }, yaw: 10 },
  // 08 — curioso, a la izquierda.
  curiousLeft: { ...both({ dh: -6, da: -18 }), gaze: { x: -8, y: 2 }, yaw: -10 },
  // 09 — un punto grande y uno chico, abajo a la derecha.
  dotsDown: { left: { dw: 1, dh: -13 }, right: { dw: -4, dh: -17 }, gaze: { x: 4, y: 8 } },
  // 10 — atento.
  attentive: { ...both({ dh: 2, da: -8 }), gaze: { x: -2, y: 2 } },
  // 11 — feliz, ojos grandes.
  joyful: both({ dw: 5, dh: 7, da: -10 }),
  // 12 — dos guiones largos, mirando abajo.
  dashes: { left: { dx: -2, dw: -4, dh: -9, da: 95 }, right: { dx: 2, dw: -4, dh: -9, da: 80 }, gaze: { x: 0, y: 6 } },
  // 13 — grandes, abajo a la derecha.
  tallDown: { ...both({ dw: 3, dh: 5, da: 10 }), gaze: { x: 4, y: 8 } },
  // 14 — escéptico: uno parado y uno acostado.
  skeptical: { left: { dh: -3, da: -10 }, right: { dh: -12, da: 80 }, gaze: { x: -4, y: -2 } },
  // 15 — de reojo, bien a la derecha.
  farRight: { ...both({ dw: -2, dh: -10 }), gaze: { x: 16, y: -2 }, yaw: 16 },
  // 16 — enojado mirando a la izquierda.
  angryLeft: { left: { dh: -8, da: -25 }, right: { dh: -8, da: 30 }, gaze: { x: -6, y: 6 }, yaw: -8 },
  // 17 — pícaro, a la derecha.
  playful: { left: { dh: -10 }, right: { dh: -8, da: -30 }, gaze: { x: 6, y: 2 } },
  // 18 — un punto grande y uno chico, arriba a la izquierda.
  dotsUp: { left: { dw: 1, dh: -12.5 }, right: { dw: -4, dh: -17 }, gaze: { x: -6, y: -8 } },
  // 19 — tranquilo, mirando abajo.
  gentle: { ...both({ da: -10 }), gaze: { x: 0, y: 4 } },
  // 20 — grandes, abajo a la izquierda.
  wideDown: { ...both({ dw: 3, dh: 6, da: 12 }), gaze: { x: -4, y: 10 } },
  // 21 — sorprendido: dos puntos grandes.
  surprised: { left: { dw: 4, dh: -9.5 }, right: { dw: 6, dh: -8 }, gaze: { x: -6, y: 0 } },
  // 22 — dormido: dos rayitas arriba.
  drowsy: { left: { dx: -2, dw: -4, dh: -11, da: 95 }, right: { dx: 2, dw: -4, dh: -11, da: 100 }, gaze: { x: 0, y: -4 } },
  // 23 — desconfiado, a la derecha.
  suspicious: { left: { dh: -6, da: -8 }, right: { dh: -9, da: 70 }, gaze: { x: 4, y: 2 } },
  // 24 — tímido, chiquitos abajo.
  shy: { ...both({ dw: -2, dh: -12 }), gaze: { x: 0, y: 8 } },
  // 25 — enojado (sólo la forma, sin el rojo).
  angry: { left: { dx: -3, dh: -9, da: -35 }, right: { dx: 3, dh: -9, da: 35 }, gaze: { x: 0, y: -2 } },
  // 26 — triste (sólo la forma, sin el celeste).
  sad: { left: { dh: -10, da: 20 }, right: { dh: -10, da: -20 }, gaze: { x: 0, y: 6 } },
} satisfies Record<string, Expression>;

export type ExpressionId = keyof typeof EXPRESSIONS;

const MIN_SIZE = 3;

function applyDelta(eye: Eye, d: EyeDelta | undefined, gaze: { x: number; y: number }): Eye {
  return {
    x: eye.x + (d?.dx ?? 0) + gaze.x,
    y: eye.y + (d?.dy ?? 0) + gaze.y,
    w: Math.max(MIN_SIZE, eye.w + (d?.dw ?? 0)),
    h: Math.max(MIN_SIZE, eye.h + (d?.dh ?? 0)),
    angle: eye.angle + (d?.da ?? 0),
  };
}

/** La forma de un estilo con una expresión encima. */
export function composeEyes(style: EyePair, expression: Expression): EyePair {
  const gaze = expression.gaze ?? { x: 0, y: 0 };
  return {
    left: applyDelta(style.left, expression.left, gaze),
    right: applyDelta(style.right, expression.right, gaze),
  };
}

const lerp = (a: number, b: number, t: number) => a + (b - a) * t;

function lerpEye(a: Eye, b: Eye, t: number): Eye {
  return {
    x: lerp(a.x, b.x, t),
    y: lerp(a.y, b.y, t),
    w: lerp(a.w, b.w, t),
    h: lerp(a.h, b.h, t),
    angle: lerp(a.angle, b.angle, t),
  };
}

export function lerpEyes(a: EyePair, b: EyePair, t: number): EyePair {
  return { left: lerpEye(a.left, b.left, t), right: lerpEye(a.right, b.right, t) };
}

/**
 * Cuánto mueve la voz a los ojos: sólo mientras Daimon habla. Escuchando, la
 * amplitud es la del micrófono (tu voz, el ruido del cuarto): los ojos temblaban
 * con cualquier sonido y el bucle de animación no se apagaba nunca.
 */
export function speakingVoice(state: BubbleState, amplitude: number): number {
  if (state !== "speaking") return 0;
  return Math.min(1, Math.max(0, amplitude));
}

/** Hablando, los ojos se estiran y suben un poco con la voz. */
export function withVoice(eyes: EyePair, voice: number): EyePair {
  if (voice < 0.01) return eyes;
  const talk = (e: EyePair["left"]) => ({ ...e, w: e.w * (1 + 0.1 * voice), h: e.h * (1 + 0.35 * voice), y: e.y - 1.5 * voice });
  return { left: talk(eyes.left), right: talk(eyes.right) };
}

/** Altura del ojo cerrado. */
export const BLINK_HEIGHT = 2.5;

/** `closed` de 0 (abierto) a 1 (cerrado): baja la altura sin mover el centro. */
export function withBlink(eyes: EyePair, closed: number): EyePair {
  if (closed <= 0) return eyes;
  const shut = (e: Eye): Eye => ({ ...e, h: lerp(e.h, Math.min(e.h, BLINK_HEIGHT), closed) });
  return { left: shut(eyes.left), right: shut(eyes.right) };
}

/** Lo más lejos que se corre la mirada dentro del vidrio. */
export const GAZE_MAX_X = 17;
export const GAZE_MAX_Y = 12;

/**
 * Corre la mirada (el cursor) sin sacar los ojos del vidrio. Correrlos no alcanza: dos píldoras
 * sin pupila leen igual en cualquier lugar. Lo que dice adónde miran es la forma: de costado el
 * ojo de ese lado crece, el otro se achica y los dos se angostan y se acercan, como si girara
 * algo redondo; arriba o abajo se aplastan los dos.
 */
export function withGaze(eyes: EyePair, gx: number, gy: number): EyePair {
  const side = Math.max(-1, Math.min(1, gx / GAZE_MAX_X));
  const updown = Math.min(1, Math.abs(gy) / GAZE_MAX_Y);
  const move = (e: Eye, leading: boolean): Eye => {
    const turn = Math.abs(side);
    const w = e.w * (1 - 0.14 * turn);
    const h = e.h * (1 + (leading ? 0.16 : -0.2) * turn) * (1 - 0.12 * updown);
    const halfW = GLASS_W / 2 - w / 2 - 4;
    const halfH = GLASS_H / 2 - h / 2 - 4;
    // El de adelante recorre menos, como lo que se acerca al borde de algo redondo: se juntan.
    const dx = leading ? gx * 0.8 : gx;
    return {
      ...e,
      w,
      h,
      x: Math.max(-halfW, Math.min(halfW, e.x + dx)),
      y: Math.max(-halfH, Math.min(halfH, e.y + gy)),
    };
  };
  return { left: move(eyes.left, side < 0), right: move(eyes.right, side > 0) };
}

export interface ExpressionStep {
  expression: ExpressionId;
  holdMs: number;
}

/** Lo que hace cada estado de daimon: una ronda de expresiones que se repite. */
export const STATE_SEQUENCES: Record<BubbleState, readonly ExpressionStep[]> = {
  idle: [
    { expression: "neutral", holdMs: 3200 },
    { expression: "glanceUp", holdMs: 1800 },
    { expression: "neutral", holdMs: 2600 },
    { expression: "gentle", holdMs: 2200 },
    { expression: "small", holdMs: 1600 },
    { expression: "neutral", holdMs: 2800 },
    { expression: "farRight", holdMs: 1500 },
    { expression: "dotsUp", holdMs: 1400 },
    { expression: "neutral", holdMs: 2400 },
    { expression: "shy", holdMs: 1600 },
    { expression: "wink", holdMs: 1200 },
  ],
  listening: [
    { expression: "attentive", holdMs: 2600 },
    { expression: "surprised", holdMs: 1200 },
    { expression: "curiousLeft", holdMs: 1600 },
  ],
  thinking: [
    { expression: "glanceUp", holdMs: 1300 },
    { expression: "skeptical", holdMs: 1100 },
    { expression: "dotsUp", holdMs: 1200 },
    { expression: "suspicious", holdMs: 1100 },
  ],
  speaking: [
    { expression: "joyful", holdMs: 1100 },
    { expression: "attentive", holdMs: 900 },
    { expression: "playful", holdMs: 900 },
    { expression: "neutral", holdMs: 800 },
    { expression: "wink", holdMs: 800 },
    { expression: "tallDown", holdMs: 900 },
  ],
};

/** La píldora como `<rect>`: centro en el vidrio, radio de punta redonda y giro. */
export function eyeRect(e: Eye) {
  return {
    x: GLASS_W / 2 + e.x - e.w / 2,
    y: GLASS_H / 2 + e.y - e.h / 2,
    width: e.w,
    height: e.h,
    rx: Math.min(e.w, e.h) / 2,
    transform: `rotate(${e.angle.toFixed(2)} ${(GLASS_W / 2 + e.x).toFixed(2)} ${(GLASS_H / 2 + e.y).toFixed(2)})`,
  };
}
