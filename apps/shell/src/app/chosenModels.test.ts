// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";

import { announceChosenModels, onChosenModels } from "./chosenModels";

describe("chosenModels: el aviso de que cambió la lista (optimus 16/12)", () => {
  it("avisa a quien escucha y, al soltar, deja de avisarle", () => {
    const listener = vi.fn();
    const stop = onChosenModels(listener);

    announceChosenModels();
    expect(listener).toHaveBeenCalledTimes(1);

    stop();
    announceChosenModels();
    expect(listener).toHaveBeenCalledTimes(1);
  });
});
