// @vitest-environment jsdom
import { cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { useExternalScreenActions } from "./useExternalScreenActions";
import type { VoiceOrchestrationApi } from "./useVoiceOrchestration";

afterEach(cleanup);

function setup() {
  const surface = {
    handleDaimonCall: vi.fn(),
    summonVoice: vi.fn(),
    stopVoice: vi.fn(),
    handleCloseDaimonSurface: vi.fn(),
    voiceMode: false,
  } as unknown as VoiceOrchestrationApi;
  const shortcuts: string[] = [];
  const onShortcut = (event: Event) => shortcuts.push((event as CustomEvent<string>).detail);
  window.addEventListener("daimon-shortcut", onShortcut);
  renderHook(() => useExternalScreenActions({ surface }));
  const action = (detail: string) => window.dispatchEvent(new CustomEvent("daimon-external-screen-action", { detail }));
  return { surface, shortcuts, action, done: () => window.removeEventListener("daimon-shortcut", onShortcut) };
}

// Lucas, 20/12: con «por voz», tocar el monitor no contestaba hablando. Escuchaba la ventana principal, que
// está oculta, y WebKitGTK no le da el micrófono: tiene que grabar la pantallita, como con Alt+Z.
describe("useExternalScreenActions: tocar la pantallita para hablarle", () => {
  it("el primer toque arranca la grabación de la pantallita y el segundo la manda", () => {
    const { surface, shortcuts, action, done } = setup();
    action("voice");
    action("voice-stop");
    done();
    expect(shortcuts).toEqual(["talk-start", "talk-end"]);
    expect(surface.summonVoice).not.toHaveBeenCalled();
  });

  it("la ✕ tira lo que se estaba grabando y guarda a Daimon", () => {
    const { surface, shortcuts, action, done } = setup();
    action("voice");
    action("close");
    done();
    expect(shortcuts).toEqual(["talk-start", "talk-cancel"]);
    expect(surface.handleCloseDaimonSurface).toHaveBeenCalledTimes(1);
  });
});
