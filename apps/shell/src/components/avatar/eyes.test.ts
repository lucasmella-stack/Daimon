import { describe, expect, it } from "vitest";

import {
  BLINK_HEIGHT,
  EXPRESSIONS,
  EYE_STYLE_IDS,
  EYE_STYLES,
  GLASS_H,
  GLASS_W,
  STATE_SEQUENCES,
  composeEyes,
  eyeRect,
  eyeStyleHue,
  eyeStyleVars,
  isEyeStyleId,
  speakingVoice,
  withBlink,
  withGaze,
  withVoice,
  type Expression,
} from "./eyes";

describe("estilos y expresiones", () => {
  it("toda expresión sobre todo estilo deja ojos visibles y dentro del vidrio", () => {
    for (const id of EYE_STYLE_IDS) {
      for (const expr of Object.values(EXPRESSIONS)) {
        const eyes = composeEyes(EYE_STYLES[id], expr);
        for (const e of [eyes.left, eyes.right]) {
          expect(e.w).toBeGreaterThanOrEqual(3);
          expect(e.h).toBeGreaterThanOrEqual(3);
          expect(Math.abs(e.x)).toBeLessThan(GLASS_W / 2);
          expect(Math.abs(e.y)).toBeLessThan(GLASS_H / 2);
        }
      }
    }
  });

  it("neutral es la forma base del estilo", () => {
    expect(composeEyes(EYE_STYLES.ada, EXPRESSIONS.neutral)).toEqual(EYE_STYLES.ada);
  });

  it("la expresión se suma a la forma de cada estilo", () => {
    const joyful = composeEyes(EYE_STYLES.marvin, EXPRESSIONS.joyful);
    expect(joyful.left.h).toBeCloseTo(EYE_STYLES.marvin.left.h + 7);
    expect(joyful.left.angle).toBeCloseTo(EYE_STYLES.marvin.left.angle - 10);
    const down = composeEyes(EYE_STYLES.ada, EXPRESSIONS.down);
    expect(down.right.y).toBeCloseTo(EYE_STYLES.ada.right.y + 6);
  });

  it("son las 27 expresiones de las láminas más la neutral", () => {
    expect(Object.keys(EXPRESSIONS)).toHaveLength(28);
  });

  it("cada personaje tiene su color fijo", () => {
    const glows = EYE_STYLE_IDS.map((id) => eyeStyleVars(id)["--color-crt-eye-glow"]);
    expect(new Set(glows).size).toBe(3);
  });

  it("cada paso de cada estado apunta a una expresión que existe", () => {
    for (const steps of Object.values(STATE_SEQUENCES)) {
      for (const step of steps) expect(EXPRESSIONS[step.expression]).toBeDefined();
    }
  });

  it("valida el id guardado en Ajustes", () => {
    expect(isEyeStyleId("ada")).toBe(true);
    expect(isEyeStyleId("freddy")).toBe(false);
    expect(isEyeStyleId(undefined)).toBe(false);
  });
});

describe("parpadeo y mirada", () => {
  it("el parpadeo cierra sin mover el centro", () => {
    const shut = withBlink(EYE_STYLES.daimon, 1);
    expect(shut.left.h).toBe(BLINK_HEIGHT);
    expect(shut.left.y).toBe(EYE_STYLES.daimon.left.y);
  });

  it("la mirada no saca los ojos del vidrio", () => {
    const far = withGaze(EYE_STYLES.daimon, 400, 400);
    expect(eyeRect(far.right).x + far.right.w).toBeLessThanOrEqual(GLASS_W);
    expect(eyeRect(far.right).y + far.right.h).toBeLessThanOrEqual(GLASS_H);
  });
});

describe("la voz mueve los ojos", () => {
  it("sólo cuando Daimon habla, no con el micrófono mientras escucha", () => {
    expect(speakingVoice("listening", 0.8)).toBe(0);
    expect(speakingVoice("idle", 0.8)).toBe(0);
    expect(speakingVoice("speaking", 0.8)).toBe(0.8);
    expect(speakingVoice("speaking", 3)).toBe(1);
  });
});

describe("el tono de cada personaje", () => {
  it("sale de su color: Daimon cian, Marvin verde, Ada coral", () => {
    expect(eyeStyleHue("daimon")).toBeGreaterThan(180);
    expect(eyeStyleHue("daimon")).toBeLessThan(200);
    expect(eyeStyleHue("marvin")).toBeGreaterThan(130);
    expect(eyeStyleHue("marvin")).toBeLessThan(160);
    expect(eyeStyleHue("ada")).toBeLessThan(25);
  });
});

describe("withVoice", () => {
  it("callado no toca nada; hablando estira y sube los ojos", () => {
    expect(withVoice(EYE_STYLES.daimon, 0)).toBe(EYE_STYLES.daimon);
    const talking = withVoice(EYE_STYLES.daimon, 1);
    expect(talking.left.h).toBeCloseTo(EYE_STYLES.daimon.left.h * 1.35);
    expect(talking.left.y).toBeLessThan(EYE_STYLES.daimon.left.y);
  });
});

describe("movimiento reducido", () => {
  // Con movimiento reducido la ronda se queda en neutral (useExpressionCycle) y el
  // monitor toma el giro de la expresión: neutral no puede girar la cabeza.
  it("neutral no gira la cabeza ni mueve la mirada", () => {
    const neutral: Expression = EXPRESSIONS.neutral;
    expect(neutral.yaw ?? 0).toBe(0);
    expect(neutral.gaze).toBeUndefined();
  });
});

describe("withGaze: se tiene que notar adónde mira", () => {
  const { left, right } = EYE_STYLES.daimon;

  it("sin mirada no toca los ojos", () => {
    const still = withGaze(EYE_STYLES.daimon, 0, 0);
    expect(still.left).toEqual(left);
    expect(still.right).toEqual(right);
  });

  it("el ojo del lado al que mira crece y el otro se achica", () => {
    const toRight = withGaze(EYE_STYLES.daimon, 17, 0);
    expect(toRight.right.h).toBeGreaterThan(right.h);
    expect(toRight.left.h).toBeLessThan(left.h);
    const toLeft = withGaze(EYE_STYLES.daimon, -17, 0);
    expect(toLeft.left.h).toBeGreaterThan(left.h);
    expect(toLeft.right.h).toBeLessThan(right.h);
  });

  it("de costado los dos se angostan y se acercan", () => {
    const look = withGaze(EYE_STYLES.daimon, 17, 0);
    expect(look.left.w).toBeLessThan(left.w);
    expect(look.right.w).toBeLessThan(right.w);
    expect(look.right.x - look.left.x).toBeLessThan(right.x - left.x);
  });

  it("arriba o abajo achica los dos por igual", () => {
    const up = withGaze(EYE_STYLES.daimon, 0, -12);
    expect(up.left.h).toBeLessThan(left.h);
    expect(up.left.h).toBeCloseTo(up.right.h);
    expect(up.left.y).toBeLessThan(left.y);
  });

  it("a fondo nunca se sale del vidrio", () => {
    for (const [gx, gy] of [[99, 99], [-99, -99], [99, -99], [-99, 99]] as const) {
      const look = withGaze(EYE_STYLES.daimon, gx, gy);
      for (const e of [look.left, look.right]) {
        expect(Math.abs(e.x) + e.w / 2).toBeLessThanOrEqual(GLASS_W / 2);
        expect(Math.abs(e.y) + e.h / 2).toBeLessThanOrEqual(GLASS_H / 2);
      }
    }
  });
});
