// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, renderHook } from "@testing-library/react";

const tauri = vi.hoisted(() => ({
  emit: vi.fn(async (_event: string, _payload?: unknown) => {}),
  oyentes: new Map<string, (e: { payload: unknown }) => void>(),
}));
vi.mock("@tauri-apps/api/event", () => ({
  emit: tauri.emit,
  listen: vi.fn(async (event: string, handler: (e: { payload: unknown }) => void) => {
    tauri.oyentes.set(event, handler);
    return () => tauri.oyentes.delete(event);
  }),
}));

import type { ProactiveNotification } from "../app/proactive";
import {
  EVENTO_AVISOS,
  EVENTO_AVISO_ELEGIDO,
  EVENTO_AVISO_PEDIR,
  EVENTO_AVISOS_CERRAR,
  useExternalScreenAvisos,
} from "./useExternalScreenAvisos";

const repo: ProactiveNotification = {
  id: "p1", type: "task", text: "El repo TIENDA tiene 102 archivos modificados.", createdAt: 0, expiresAt: 9e15,
  propuesta: { type: "repos", title: "TIENDA: 102 cambios sin commitear", description: "d", executable: false },
};
const pc: ProactiveNotification = { id: "t1", type: "pc", text: "Reinicié el código: se había caído.", createdAt: 1, expiresAt: 9e15, traje: null };

beforeEach(() => {
  tauri.emit.mockClear();
  tauri.oyentes.clear();
});
afterEach(cleanup);

const enviados = () => tauri.emit.mock.calls.filter(([e]) => e === EVENTO_AVISOS).map(([, p]) => p);
const montar = (avisos: ProactiveNotification[], extra: Partial<Parameters<typeof useExternalScreenAvisos>[0]> = {}) =>
  renderHook((props: { avisos: ProactiveNotification[] }) =>
    useExternalScreenAvisos({ avisos: props.avisos, onAct: vi.fn(), onDismiss: vi.fn(), onOpen: vi.fn(), onDismissAll: vi.fn(), ...extra }),
  { initialProps: { avisos } });

describe("useExternalScreenAvisos: la app le pasa los avisos a la pantallita", () => {
  it("manda la lista, el más nuevo primero, con un título corto y sus opciones; vacía si no hay", async () => {
    const { rerender } = montar([repo, pc]);
    await vi.waitFor(() => expect(enviados().length).toBeGreaterThan(0));
    expect(enviados().at(-1)).toEqual([
      { id: "t1", titulo: "Reinicié el código: se había caído.", text: pc.text, private: false, opciones: [{ label: "Entendido", accion: "dismiss", disabled: false }] },
      {
        id: "p1",
        titulo: "TIENDA: 102 cambios sin commitear",
        text: repo.text,
        private: false,
        opciones: [
          { label: "Revisar", accion: "act", disabled: false },
          { label: "Ahora no", accion: "dismiss", disabled: false },
        ],
      },
    ]);
    rerender({ avisos: [] });
    await vi.waitFor(() => expect(enviados().at(-1)).toEqual([]));
  });

  it("lo que se toca en la pantallita llega a la app", async () => {
    const onAct = vi.fn();
    const onDismiss = vi.fn();
    montar([repo], { onAct, onDismiss });
    await vi.waitFor(() => expect(tauri.oyentes.has(EVENTO_AVISO_ELEGIDO)).toBe(true));
    act(() => tauri.oyentes.get(EVENTO_AVISO_ELEGIDO)!({ payload: { id: "p1", accion: "act" } }));
    expect(onAct).toHaveBeenCalledWith("p1");
    act(() => tauri.oyentes.get(EVENTO_AVISO_ELEGIDO)!({ payload: { id: "p1", accion: "dismiss" } }));
    expect(onDismiss).toHaveBeenCalledWith("p1");
  });

  it("la cruz de la pantallita descarta todos", async () => {
    const onDismissAll = vi.fn();
    montar([repo, pc], { onDismissAll });
    await vi.waitFor(() => expect(tauri.oyentes.has(EVENTO_AVISOS_CERRAR)).toBe(true));
    act(() => tauri.oyentes.get(EVENTO_AVISOS_CERRAR)!({ payload: null }));
    expect(onDismissAll).toHaveBeenCalledTimes(1);
  });

  it("si la pantallita abre tarde y lo pide, se la vuelve a mandar", async () => {
    montar([repo]);
    await vi.waitFor(() => expect(tauri.oyentes.has(EVENTO_AVISO_PEDIR)).toBe(true));
    const antes = enviados().length;
    act(() => tauri.oyentes.get(EVENTO_AVISO_PEDIR)!({ payload: null }));
    await vi.waitFor(() => expect(enviados().length).toBe(antes + 1));
  });
});
