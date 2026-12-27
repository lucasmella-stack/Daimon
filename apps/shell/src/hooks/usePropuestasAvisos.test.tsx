// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderHook } from "@testing-library/react";

import type { ProactiveNotification } from "../app/proactive";
import type { ProposalTypeId } from "../app/settingsTypes";
import { PRIMERA_VUELTA_MS, usePropuestasAvisos } from "./usePropuestasAvisos";

const REPO = {
  type: "repos",
  title: "TIENDA: 102 cambios sin commitear",
  description: "El repo TIENDA tiene 102 archivos modificados o sin seguimiento.",
  executable: false,
};
const BASURA = {
  type: "cleanup",
  title: "Temporales: 2 GB",
  description: "Hay 2 GB de temporales viejos. ¿Los borro?",
  executable: true,
};
const CADA_MS = 10 * 60_000;

function conPropuestas(...listas: unknown[][]) {
  let vuelta = 0;
  const fake = vi.fn(async (_url: string, _init?: RequestInit) => {
    const proposals = listas[Math.min(vuelta, listas.length - 1)];
    vuelta += 1;
    return { ok: true, status: 200, json: async () => ({ proposals }) } as unknown as Response;
  });
  vi.stubGlobal("fetch", fake);
  return fake;
}

function montar(over: Partial<Parameters<typeof usePropuestasAvisos>[0]> = {}) {
  const notify = vi.fn<(n: ProactiveNotification) => void>();
  renderHook(() =>
    usePropuestasAvisos({
      enabled: true,
      types: ["repos", "cleanup"] as ProposalTypeId[],
      canExecute: () => true,
      cadaMs: CADA_MS,
      quiet: () => false,
      notify,
      ...over,
    }),
  );
  return notify;
}

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  localStorage.clear();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("usePropuestasAvisos: las propuestas avisan como los arreglos de la PC", () => {
  it("avisa cada propuesta una sola vez, con lo que se puede hacer", async () => {
    conPropuestas([REPO, BASURA]);
    const notify = montar();
    await vi.advanceTimersByTimeAsync(PRIMERA_VUELTA_MS + 10);
    await vi.waitFor(() => expect(notify).toHaveBeenCalledTimes(2));
    const repo = notify.mock.calls[0]![0];
    expect(repo.type).toBe("task");
    expect(repo.text).toBe(REPO.description);
    expect(repo.propuesta).toEqual({ type: "repos", title: REPO.title, description: REPO.description, executable: false });
    expect(notify.mock.calls[1]![0].propuesta?.executable).toBe(true);

    // La vuelta siguiente trae lo mismo: no se repite.
    await vi.advanceTimersByTimeAsync(CADA_MS + 10);
    expect(notify).toHaveBeenCalledTimes(2);
  });

  it("si la propuesta cambió (otro número de cambios), vuelve a avisar", async () => {
    conPropuestas([REPO], [{ ...REPO, title: "TIENDA: 110 cambios sin commitear" }]);
    const notify = montar();
    await vi.advanceTimersByTimeAsync(PRIMERA_VUELTA_MS + 10);
    await vi.waitFor(() => expect(notify).toHaveBeenCalledTimes(1));
    await vi.advanceTimersByTimeAsync(CADA_MS + 10);
    await vi.waitFor(() => expect(notify).toHaveBeenCalledTimes(2));
  });

  it("la misma propuesta repetida en un escaneo sale una sola vez", async () => {
    conPropuestas([REPO, REPO]);
    const notify = montar();
    await vi.advanceTimersByTimeAsync(PRIMERA_VUELTA_MS + 10);
    await vi.waitFor(() => expect(notify).toHaveBeenCalledTimes(1));
  });

  it("sin permiso para ejecutar, la limpieza sólo avisa", async () => {
    conPropuestas([BASURA]);
    const notify = montar({ canExecute: () => false });
    await vi.advanceTimersByTimeAsync(PRIMERA_VUELTA_MS + 10);
    await vi.waitFor(() => expect(notify).toHaveBeenCalledTimes(1));
    expect(notify.mock.calls[0]![0].propuesta?.executable).toBe(false);
  });

  it("pide sólo los tipos prendidos y nunca el de la PC", async () => {
    const fake = conPropuestas([]);
    montar({ types: ["repos", "pc"] as ProposalTypeId[] });
    await vi.advanceTimersByTimeAsync(PRIMERA_VUELTA_MS + 10);
    await vi.waitFor(() => expect(fake).toHaveBeenCalledTimes(1));
    expect(JSON.parse(String(fake.mock.calls[0]![1]?.body))).toEqual({ types: ["repos"] });
  });

  it("apagado (modo proactivo off) no escanea", async () => {
    const fake = conPropuestas([REPO]);
    montar({ enabled: false });
    await vi.advanceTimersByTimeAsync(PRIMERA_VUELTA_MS + CADA_MS + 10);
    expect(fake).not.toHaveBeenCalled();
  });

  it("en el horario de no molestar no escanea", async () => {
    const fake = conPropuestas([REPO]);
    montar({ quiet: () => true });
    await vi.advanceTimersByTimeAsync(PRIMERA_VUELTA_MS + CADA_MS + 10);
    expect(fake).not.toHaveBeenCalled();
  });
});
