import { describe, expect, it } from "vitest";
import type { PhoneSttState } from "@daimon/core";

import {
  joinDictation,
  listenerFor,
  mergeRecognized,
  MAX_DICTATION_MS,
  PARTIAL_EVERY_MS,
  PARTIAL_WINDOW_MS,
  partialDue,
} from "./dictationPlan";

const state = (
  target: string,
  fallback: "none" | "android" = "none",
): PhoneSttState => ({
  follows_pc: target === "local",
  route: {
    target,
    model: target === "local" ? null : "whisper-large-v3",
    available: true,
  },
  fallback,
});

describe("quién escucha el dictado (20/12)", () => {
  it("con el Whisper de la PC, en vivo: los parciales no cuestan nada", () => {
    expect(listenerFor(state("local"), "none")).toBe("pc-live");
  });

  it("con un modelo de API, sin parciales: cada parcial sería una llamada paga", () => {
    expect(listenerFor(state("pc_groq"), "none")).toBe("pc");
  });

  it("sin PC: Android sólo si se eligió, si no no dicta", () => {
    expect(listenerFor(null, "android")).toBe("android");
    expect(listenerFor(null, "none")).toBe("none");
  });

  it("con la PC a mano, Android no escucha aunque sea el respaldo", () => {
    expect(listenerFor(state("local", "android"), "android")).toBe("pc-live");
  });
});

describe("el texto en vivo en la caja", () => {
  it("lo dictado va detrás de lo escrito, con un espacio", () => {
    expect(joinDictation("Hola", "cómo andás")).toBe("Hola cómo andás");
    expect(joinDictation("Hola  ", "che")).toBe("Hola che");
    expect(joinDictation("", "che")).toBe("che");
    expect(joinDictation("Hola", "")).toBe("Hola");
  });

  const due = (over: Partial<Parameters<typeof partialDue>[0]>) =>
    partialDue({ now: PARTIAL_EVERY_MS, startedAt: 0, lastAt: 0, inFlight: false, gaveUp: false, ...over });

  it("un parcial sale cada tanto y nunca dos a la vez", () => {
    expect(due({})).toBe(true);
    expect(due({ now: PARTIAL_EVERY_MS - 1 })).toBe(false);
    expect(due({ now: 10 * PARTIAL_EVERY_MS, inFlight: true })).toBe(false);
  });

  // 20/12: un dictado de 33 minutos mandó la grabación entera una y otra vez y trabó a Whisper.
  it("pasado el primer minuto no salen más parciales: el texto llega al terminar", () => {
    expect(due({ now: PARTIAL_WINDOW_MS, lastAt: PARTIAL_WINDOW_MS - PARTIAL_EVERY_MS })).toBe(true);
    expect(due({ now: PARTIAL_WINDOW_MS + 1, lastAt: 0 })).toBe(false);
  });

  it("después de un parcial que falló no se manda otro en ese dictado", () => {
    expect(due({ now: 10 * PARTIAL_EVERY_MS, gaveUp: true })).toBe(false);
  });

  it("un dictado se corta solo a los cinco minutos", () => {
    expect(MAX_DICTATION_MS).toBe(5 * 60_000);
    expect(PARTIAL_WINDOW_MS).toBeLessThan(MAX_DICTATION_MS);
  });

  it("Android: las frases cerradas quedan y la que está en curso se reemplaza", () => {
    expect(mergeRecognized(["Hola", "che"], "cómo")).toBe("Hola che cómo");
    expect(mergeRecognized([], "")).toBe("");
  });
});
