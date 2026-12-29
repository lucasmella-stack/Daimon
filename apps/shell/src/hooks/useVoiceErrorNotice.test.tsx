// @vitest-environment jsdom
import { cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const notify = vi.hoisted(() => vi.fn());
vi.mock("../app/notify", () => ({ notify }));

import { useVoiceErrorNotice } from "./useVoiceErrorNotice";

beforeEach(() => notify.mockClear());
afterEach(cleanup);

describe("useVoiceErrorNotice: lo que falló al dictar o al hablar", () => {
  it("avisa una vez por intento, aunque el error sea el mismo", () => {
    const { rerender } = renderHook(({ error }: { error: string | null }) => useVoiceErrorNotice(error), {
      initialProps: { error: null as string | null },
    });
    expect(notify).not.toHaveBeenCalled();

    rerender({ error: "Falta el oído." });
    rerender({ error: "Falta el oído." });
    expect(notify).toHaveBeenCalledExactlyOnceWith("Falta el oído.", "error");

    // Otro intento: `useVoice` borra el error al empezar.
    rerender({ error: null });
    rerender({ error: "Falta el oído." });
    expect(notify).toHaveBeenCalledTimes(2);
  });
});
