// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderHook } from "@testing-library/react";

import type { ProactiveNotification } from "../app/proactive";
import { AVISOS_CADA_MS, useTrajeAvisos } from "./useTrajeAvisos";

const AVISO_LENTO = {
  id: "lento:codigo",
  texto: "El código va más lento de lo que debería. ¿Lo recalibro?",
  accion: { accion: "recalibrar", papel: "codigo" },
};

function respuesta(cuerpo: unknown) {
  return { ok: true, status: 200, json: async () => cuerpo } as unknown as Response;
}

function fetchConAviso(aviso: unknown) {
  const fake = vi.fn(async (_url: string) => respuesta({ aviso }));
  vi.stubGlobal("fetch", fake);
  return fake;
}

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  localStorage.clear();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("useTrajeAvisos: el traje avisa en el monitorcito", () => {
  it("avisa_una_sola_vez_con_la_accion_que_ofrece_el_traje", async () => {
    fetchConAviso(AVISO_LENTO);
    const notify = vi.fn<(n: ProactiveNotification) => void>();
    renderHook(() => useTrajeAvisos({ enabled: true, canExecute: true, notify }));

    await vi.waitFor(() => expect(notify).toHaveBeenCalledTimes(1));
    const aviso = notify.mock.calls[0]![0];
    expect(aviso.type).toBe("pc");
    expect(aviso.text).toBe(AVISO_LENTO.texto);
    expect(aviso.traje).toEqual({ accion: "recalibrar", papel: "codigo" });

    // La vuelta siguiente trae el mismo aviso: no se repite.
    await vi.advanceTimersByTimeAsync(AVISOS_CADA_MS + 10);
    expect(notify).toHaveBeenCalledTimes(1);
  });

  it("sin_permiso_para_ejecutar_avisa_sin_ofrecer_la_accion", async () => {
    fetchConAviso(AVISO_LENTO);
    const notify = vi.fn<(n: ProactiveNotification) => void>();
    renderHook(() => useTrajeAvisos({ enabled: true, canExecute: false, notify }));
    await vi.waitFor(() => expect(notify).toHaveBeenCalledTimes(1));
    expect(notify.mock.calls[0]![0].traje).toBeNull();
  });

  it("apagado_no_pregunta_al_host", async () => {
    const fake = fetchConAviso(AVISO_LENTO);
    renderHook(() => useTrajeAvisos({ enabled: false, canExecute: true, notify: vi.fn() }));
    await vi.advanceTimersByTimeAsync(AVISOS_CADA_MS * 2);
    expect(fake).not.toHaveBeenCalled();
  });

  it("pide_desde_la_ultima_accion_vista_del_vigia", async () => {
    const fake = fetchConAviso({ id: "accion:1797364000", texto: "Reinicié el código.", accion: null });
    renderHook(() => useTrajeAvisos({ enabled: true, canExecute: true, notify: vi.fn() }));
    await vi.waitFor(() => expect(fake).toHaveBeenCalledTimes(1));
    await vi.advanceTimersByTimeAsync(AVISOS_CADA_MS + 10);
    await vi.waitFor(() => expect(fake).toHaveBeenCalledTimes(2));
    expect(String(fake.mock.calls[1]![0])).toContain("desde=1797364000");
  });
});
