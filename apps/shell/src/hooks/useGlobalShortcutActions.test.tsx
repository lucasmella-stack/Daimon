// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, renderHook } from "@testing-library/react";

import { captureShortcuts } from "../app/shortcutCapture";
import { useGlobalShortcutActions, type ShortcutSurface } from "./useGlobalShortcutActions";

afterEach(cleanup);

function setup(out: boolean) {
  const surface: ShortcutSurface = {
    screenShareMode: out,
    setScreenShareMode: vi.fn(),
  };
  renderHook(() => useGlobalShortcutActions(surface));
  const press = (id: string) => window.dispatchEvent(new CustomEvent("daimon-shortcut", { detail: id }));
  return { surface, press };
}

// Los atajos globales los aprueba el sistema y llegan desde el Rust (`shortcuts.rs`), con
// Daimon al frente o no. Decisiones de Lucas (9/10/2026): Alt+C lo trae directo, sin el
// modal de «Sacar a…», con lo último que se eligió.
describe("useGlobalShortcutActions: traer o guardar a Daimon", () => {
  it("guardado, lo saca directo", () => {
    const { surface, press } = setup(false);
    press("toggle");
    expect(surface.setScreenShareMode).toHaveBeenCalledWith(true);
  });

  // Lucas, 18/10/2026: con Daimon afuera, Alt+C prende la estela (la atiende la pantallita);
  // guardarlo queda para la cruz.
  it("afuera, no lo guarda", () => {
    const { surface, press } = setup(true);
    press("toggle");
    expect(surface.setScreenShareMode).not.toHaveBeenCalled();
  });
});

describe("useGlobalShortcutActions: escribirle", () => {
  it("guardado, primero lo saca: la caja vive en la pantallita", () => {
    const { surface, press } = setup(false);
    press("write");
    expect(surface.setScreenShareMode).toHaveBeenCalledWith(true);
  });

  it("afuera, la app no tiene nada que hacer: la caja la abre la pantallita", () => {
    const { surface, press } = setup(true);
    press("write");
    expect(surface.setScreenShareMode).not.toHaveBeenCalled();
  });
});

describe("useGlobalShortcutActions: lo que no conoce", () => {
  it("un atajo desconocido no hace nada", () => {
    const { surface, press } = setup(false);
    press("otra-cosa");
    press("");
    expect(surface.setScreenShareMode).not.toHaveBeenCalled();
  });
});

describe("useGlobalShortcutActions con una pregunta del recorrido abierta", () => {
  it("Alt+X pone el cursor en su campo y no saca a Daimon", () => {
    const onWrite = vi.fn();
    const release = captureShortcuts({ onTranscript: vi.fn(), onWrite });
    const { surface, press } = setup(false);

    press("write");
    release();

    expect(onWrite).toHaveBeenCalledTimes(1);
    expect(surface.setScreenShareMode).not.toHaveBeenCalled();
  });

  it("Alt+C sigue trayendo a Daimon aunque haya una pregunta abierta", () => {
    const release = captureShortcuts({ onTranscript: vi.fn(), onWrite: vi.fn() });
    const { surface, press } = setup(false);

    press("toggle");
    release();

    expect(surface.setScreenShareMode).toHaveBeenCalledWith(true);
  });
});
