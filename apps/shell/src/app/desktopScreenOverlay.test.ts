// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const invoke = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({ invoke: (...args: unknown[]) => invoke(...args) }));

type Bridge = typeof import("./desktopScreenOverlay");

/** El módulo recuerda lo último que se le dijo al escritorio: cada test arranca de cero. */
async function fresh(): Promise<Bridge> {
  vi.resetModules();
  return import("./desktopScreenOverlay");
}

/** Cuántas vueltas de microtareas hacen falta para que una promesa ya resuelta avise. */
async function flush() {
  for (let i = 0; i < 5; i++) await Promise.resolve();
}

describe("whenDesktopScreenOut", () => {
  beforeEach(() => {
    invoke.mockReset().mockResolvedValue(undefined);
    (window as Window & { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__ = {};
  });
  afterEach(() => {
    delete (window as Window & { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__;
    vi.useRealTimers();
  });

  it("espera a que el escritorio sepa que Daimon salió", async () => {
    const bridge = await fresh();
    let out = false;
    void bridge.whenDesktopScreenOut().then(() => (out = true));
    await flush();
    expect(out).toBe(false);

    await bridge.setDesktopScreenOverlayActive(true);
    await flush();
    expect(invoke).toHaveBeenCalledWith("set_screen_overlay_enabled", { enabled: true });
    expect(out).toBe(true);
  });

  it("con Daimon ya afuera no espera; guardado de nuevo, vuelve a esperar", async () => {
    const bridge = await fresh();
    await bridge.setDesktopScreenOverlayActive(true);
    let first = false;
    void bridge.whenDesktopScreenOut().then(() => (first = true));
    await flush();
    expect(first).toBe(true);

    await bridge.setDesktopScreenOverlayActive(false);
    let second = false;
    void bridge.whenDesktopScreenOut().then(() => (second = true));
    await flush();
    expect(second).toBe(false);
  });

  it("si el escritorio no contesta, no deja a nadie esperando para siempre", async () => {
    const bridge = await fresh();
    invoke.mockRejectedValue(new Error("sin ventana"));
    let out = false;
    void bridge.whenDesktopScreenOut().then(() => (out = true));
    await bridge.setDesktopScreenOverlayActive(true);
    await flush();
    expect(out).toBe(true);
  });

  it("si nadie lo saca, se rinde a tiempo", async () => {
    vi.useFakeTimers();
    const bridge = await fresh();
    let out = false;
    void bridge.whenDesktopScreenOut().then(() => (out = true));
    await vi.advanceTimersByTimeAsync(bridge.OUT_WAIT_MS - 1);
    expect(out).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(out).toBe(true);
  });

  it("fuera de la app de escritorio no hay a quién esperar", async () => {
    delete (window as Window & { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__;
    const bridge = await fresh();
    let out = false;
    void bridge.whenDesktopScreenOut().then(() => (out = true));
    await flush();
    expect(out).toBe(true);
  });
});
