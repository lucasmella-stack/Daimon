// @vitest-environment jsdom
import { cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const seen = vi.hoisted(() => ({ options: [] as unknown[] }));
vi.mock("./useVoice", () => ({
  useVoice: (_profileId: string, options: unknown) => {
    seen.options.push(options);
    return { activeProfile: { id: "cloud" } };
  },
}));

import { DEFAULT_SETTINGS } from "./useDaimonSettings";
import { useShellVoice } from "./useShellVoice";

afterEach(() => {
  cleanup();
  seen.options.length = 0;
});

function optionsFor(cloudVoiceSpeaksPrivate: unknown) {
  const settings = { ...DEFAULT_SETTINGS, cloudVoiceSpeaksPrivate } as typeof DEFAULT_SETTINGS;
  renderHook(() => useShellVoice(settings, vi.fn()));
  return seen.options.at(-1) as { cloudVoiceSpeaksPrivate: boolean };
}

describe("useShellVoice · lo privado en la voz de nube", () => {
  it("sólo un sí explícito la deja decirlo", () => {
    expect(optionsFor(true).cloudVoiceSpeaksPrivate).toBe(true);
  });

  it.each([false, undefined, "true", 1])("cualquier otra cosa guardada (%s) falla cerrado", (stored) => {
    expect(optionsFor(stored).cloudVoiceSpeaksPrivate).toBe(false);
  });
});
