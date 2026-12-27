// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";

import {
  DEFAULT_BRAKES,
  canObserve,
  clampBrakes,
  initialPolicy,
  isStuck,
  loadBrakes,
  onActivity,
  onDismissed,
  onObserved,
  onOpened,
  onSection,
  saveBrakes,
} from "./policy";

const MIN = 60_000;
const brakes = { cooldownMin: 5, stuckMin: 4 };

afterEach(() => localStorage.clear());

describe("policy: cuándo el Observador mira por su cuenta", () => {
  it("la primera vez puede; después espera el tiempo configurado entre ideas", () => {
    let state = initialPolicy("Editor", 0);
    expect(canObserve(state, 0, brakes)).toBe(true);
    state = onObserved(state, 1000);
    expect(canObserve(state, 1000 + 5 * MIN - 1, brakes)).toBe(false);
    expect(canObserve(state, 1000 + 5 * MIN, brakes)).toBe(true);
  });

  it("trabada: el tiempo configurado en la misma sección, y todavía presente", () => {
    let state = initialPolicy("Editor", 0);
    expect(isStuck(state, 4 * MIN - 1, brakes)).toBe(false);
    // Pasó el tiempo pero no tocó nada en ese rato: no está trabada, se fue.
    expect(isStuck(state, 4 * MIN, brakes)).toBe(false);
    state = onActivity(state, 3 * MIN);
    expect(isStuck(state, 4 * MIN, brakes)).toBe(true);
  });

  it("cambiar de sección reinicia la cuenta; observar también", () => {
    let state = onActivity(initialPolicy("Editor", 0), 3 * MIN);
    state = onSection(state, "Chat", 3.5 * MIN);
    expect(isStuck(state, 4 * MIN, brakes)).toBe(false);
    state = onActivity(onObserved(onSection(state, "Editor", 4 * MIN), 8 * MIN), 8.5 * MIN);
    expect(isStuck(state, 9 * MIN, brakes)).toBe(false);
    expect(isStuck(onActivity(state, 11.9 * MIN), 12 * MIN, brakes)).toBe(true);
  });

  // "Si descartás dos seguidas se calla hasta que cambies de tarea."
  it("dos ideas descartadas seguidas lo callan en esa sección, hasta cambiar de sección", () => {
    let state = initialPolicy("Editor", 0);
    state = onDismissed(state);
    expect(canObserve(state, 0, brakes)).toBe(true);
    state = onDismissed(state);
    expect(canObserve(state, 10 * 60 * MIN, brakes)).toBe(false);
    // Volver a la misma sección no lo destraba; ir a otra, sí.
    expect(canObserve(onSection(state, "Editor", 1), 10 * 60 * MIN, brakes)).toBe(false);
    expect(canObserve(onSection(state, "Chat", 1), 10 * 60 * MIN, brakes)).toBe(true);
  });

  it("abrir una idea corta la racha de descartes", () => {
    const state = onDismissed(onOpened(onDismissed(initialPolicy("Editor", 0))));
    expect(state.mutedSection).toBeNull();
    expect(canObserve(state, 0, brakes)).toBe(true);
  });
});

describe("policy: los frenos se guardan y se acotan", () => {
  it("de fábrica: 5 minutos entre ideas y 4 para darse por trabada", () => {
    expect(loadBrakes()).toEqual({ cooldownMin: 5, stuckMin: 4 });
    expect(DEFAULT_BRAKES).toEqual({ cooldownMin: 5, stuckMin: 4 });
  });

  it("guarda lo elegido y acota lo que no tiene sentido", () => {
    expect(saveBrakes({ cooldownMin: 10, stuckMin: 2 })).toEqual({ cooldownMin: 10, stuckMin: 2 });
    expect(loadBrakes()).toEqual({ cooldownMin: 10, stuckMin: 2 });
    expect(clampBrakes({ cooldownMin: 0, stuckMin: 999 })).toEqual({ cooldownMin: 1, stuckMin: 30 });
    expect(clampBrakes({ cooldownMin: "raro" })).toEqual({ cooldownMin: 5, stuckMin: 4 });
    localStorage.setItem("daimon.observer", "no es json");
    expect(loadBrakes()).toEqual({ cooldownMin: 5, stuckMin: 4 });
  });
});
