// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { DaimonSettings } from "../app/settingsTypes";
import { DEFAULT_SETTINGS, normalizeSettings } from "./useDaimonSettings";
import { SETTINGS_SAVE_DELAY_MS, useSharedSettingsSync } from "./useSharedSettingsSync";

type Doc = { settings: Record<string, unknown>; updated_at: string | null };

function fakeClient(host: Doc | Error) {
  return {
    fetch: vi.fn(async () => {
      if (host instanceof Error) throw host;
      return host;
    }),
    patch: vi.fn(async (changes: Record<string, unknown>) => ({ settings: changes, updated_at: "t" })),
  };
}

function useHarness(initial: DaimonSettings, client: ReturnType<typeof fakeClient>) {
  const [settings, setSettings] = useState(initial);
  useSharedSettingsSync(settings, setSettings, normalizeSettings, client as never);
  return { settings, setSettings };
}

describe("los Ajustes compartidos con el teléfono, por el host", () => {
  beforeEach(() => vi.useFakeTimers({ shouldAdvanceTime: true }));
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  it("con el host vacío, le sube lo de esta ventana una vez (la migración)", async () => {
    const client = fakeClient({ settings: {}, updated_at: null });
    renderHook(() => useHarness({ ...DEFAULT_SETTINGS, daimonName: "Bardon", fontScale: 120 }, client));
    await waitFor(() => expect(client.patch).toHaveBeenCalledTimes(1));
    const sent = client.patch.mock.calls[0]![0];
    expect(sent.daimonName).toBe("Bardon");
    // Lo que es de cada aparato no sale de la ventana.
    expect(sent).not.toHaveProperty("fontScale");
    expect(sent).not.toHaveProperty("apiKeys");
  });

  it("con Ajustes en el host, los toma (validados) y no los vuelve a mandar", async () => {
    const client = fakeClient({ settings: { daimonName: "Desde el teléfono", eyeStyle: "no-existe" }, updated_at: "t" });
    const { result } = renderHook(() => useHarness({ ...DEFAULT_SETTINGS, daimonName: "Viejo" }, client));
    await waitFor(() => expect(result.current.settings.daimonName).toBe("Desde el teléfono"));
    // Un personaje que la app no conoce vuelve al de fábrica.
    expect(result.current.settings.eyeStyle).toBe(DEFAULT_SETTINGS.eyeStyle);
    await act(async () => vi.advanceTimersByTime(SETTINGS_SAVE_DELAY_MS * 2));
    // Sólo se corrige lo que no servía; lo que vino del host no se repite.
    expect(client.patch.mock.calls.every((call) => !("daimonName" in call[0]))).toBe(true);
  });

  it("una clave compartida que el host todavía no tiene (el tema) se la sube esta ventana", async () => {
    const client = fakeClient({ settings: { daimonName: "Bardon", uiHue: 40 }, updated_at: "t" });
    renderHook(() => useHarness({ ...DEFAULT_SETTINGS, editorTheme: "monokai" }, client));
    await waitFor(() => expect(client.patch).toHaveBeenCalledTimes(1));
    const sent = client.patch.mock.calls[0]![0];
    expect(sent.editorTheme).toBe("monokai");
    // Lo que el host ya tenía no se pisa.
    expect(sent).not.toHaveProperty("daimonName");
    expect(sent).not.toHaveProperty("uiHue");
  });

  it("un cambio de una clave compartida se guarda en el host, sólo esa clave", async () => {
    const client = fakeClient({ settings: { daimonName: "Bardon" }, updated_at: "t" });
    const { result } = renderHook(() => useHarness(DEFAULT_SETTINGS, client));
    await waitFor(() => expect(result.current.settings.daimonName).toBe("Bardon"));
    client.patch.mockClear();
    act(() => result.current.setSettings((s) => ({ ...s, proactiveEnabled: true, fontScale: 130 })));
    await act(async () => vi.advanceTimersByTime(SETTINGS_SAVE_DELAY_MS + 10));
    expect(client.patch).toHaveBeenCalledTimes(1);
    expect(client.patch.mock.calls[0]![0]).toEqual({ proactiveEnabled: true });
  });

  it("sin host no manda nada y la ventana sigue con lo suyo", async () => {
    const client = fakeClient(new Error("sin host"));
    const { result } = renderHook(() => useHarness({ ...DEFAULT_SETTINGS, daimonName: "Bardon" }, client));
    await waitFor(() => expect(client.fetch).toHaveBeenCalled());
    act(() => result.current.setSettings((s) => ({ ...s, daimonName: "Otro" })));
    await act(async () => vi.advanceTimersByTime(SETTINGS_SAVE_DELAY_MS * 2));
    expect(client.patch).not.toHaveBeenCalled();
    expect(result.current.settings.daimonName).toBe("Otro");
  });
});
