// @vitest-environment jsdom
import { renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const attention = vi.hoisted(() => vi.fn(async () => undefined));
vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({ requestUserAttention: attention }),
  UserAttentionType: { Informational: 2 },
}));
vi.mock("../app/embeddedBrowser", () => ({ isTauriRuntime: () => true }));

import { useApprovalAlert } from "./useApprovalAlert";

let tones = 0;
class FakeAudioContext {
  currentTime = 0;
  destination = {};
  createGain() {
    return { gain: { value: 0 }, connect: () => undefined };
  }
  createOscillator() {
    tones += 1;
    return { type: "", frequency: { value: 0 }, connect: () => undefined, start: () => undefined, stop: () => undefined };
  }
  close() {
    return Promise.resolve();
  }
}

beforeEach(() => {
  tones = 0;
  attention.mockClear();
  vi.stubGlobal("AudioContext", FakeAudioContext);
});
afterEach(() => vi.unstubAllGlobals());

describe("useApprovalAlert: un permiso pendiente no llega en silencio", () => {
  it("suena una vez por permiso nuevo, no en cada refresco", () => {
    vi.spyOn(document, "hasFocus").mockReturnValue(true);
    const { rerender } = renderHook(({ list }) => useApprovalAlert(list), { initialProps: { list: [] as { id: string }[] } });
    expect(tones).toBe(0);
    rerender({ list: [{ id: "apr_1" }] });
    expect(tones).toBe(2);
    rerender({ list: [{ id: "apr_1" }] });
    expect(tones).toBe(2);
    expect(attention).not.toHaveBeenCalled();
  });

  it("con la ventana atrás, además pide atención", () => {
    vi.spyOn(document, "hasFocus").mockReturnValue(false);
    const { rerender } = renderHook(({ list }) => useApprovalAlert(list), { initialProps: { list: [] as { id: string }[] } });
    rerender({ list: [{ id: "apr_2" }] });
    expect(attention).toHaveBeenCalledWith(2);
  });
});
