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

import { EVENTO_AVISOS, EVENTO_AVISO_ELEGIDO, EVENTO_AVISO_PEDIR, EVENTO_AVISOS_CERRAR } from "./useExternalScreenAvisos";
import { useScreenAviso } from "./useScreenAviso";

beforeEach(() => {
  tauri.emit.mockClear();
  tauri.oyentes.clear();
});
afterEach(cleanup);

const aviso = (id: string) => ({ id, titulo: `t-${id}`, text: `texto ${id}`, private: false, opciones: [{ label: "Revisar", accion: "act", disabled: false }] });

async function montar() {
  const hook = renderHook(() => useScreenAviso());
  await vi.waitFor(() => expect(tauri.oyentes.has(EVENTO_AVISOS)).toBe(true));
  const llegan = (lista: unknown[]) => act(() => tauri.oyentes.get(EVENTO_AVISOS)!({ payload: lista }));
  return { ...hook, llegan };
}

describe("useScreenAviso: número primero, lista al tocar, diálogo al elegir", () => {
  it("al abrir pide los avisos; cuando llegan no abre nada solo", async () => {
    const { result, llegan } = await montar();
    expect(tauri.emit).toHaveBeenCalledWith(EVENTO_AVISO_PEDIR, null);
    llegan([aviso("a"), aviso("b")]);
    expect(result.current.avisos).toHaveLength(2);
    expect(result.current.vista).toBe("cerrado");
  });

  it("tocar el monitor abre la lista y tocarlo otra vez la cierra", async () => {
    const { result, llegan } = await montar();
    llegan([aviso("a")]);
    act(() => result.current.tocarMonitor());
    expect(result.current.vista).toBe("lista");
    act(() => result.current.tocarMonitor());
    expect(result.current.vista).toBe("cerrado");
  });

  it("elegir uno de la lista abre su diálogo, y la opción le avisa a la app", async () => {
    const { result, llegan } = await montar();
    llegan([aviso("a"), aviso("b")]);
    act(() => result.current.tocarMonitor());
    act(() => result.current.abrir("b"));
    expect(result.current.vista).toBe("aviso");
    expect(result.current.abierto?.id).toBe("b");
    act(() => result.current.elegir("act"));
    expect(tauri.emit).toHaveBeenCalledWith(EVENTO_AVISO_ELEGIDO, { id: "b", accion: "act" });
  });

  it("si el aviso abierto se va, vuelve a la lista; sin ninguno, se cierra", async () => {
    const { result, llegan } = await montar();
    llegan([aviso("a"), aviso("b")]);
    act(() => result.current.tocarMonitor());
    act(() => result.current.abrir("b"));
    llegan([aviso("a")]);
    expect(result.current.vista).toBe("lista");
    llegan([]);
    expect(result.current.vista).toBe("cerrado");
  });

  it("la cruz le pide a la app que los descarte todos", async () => {
    const { result, llegan } = await montar();
    llegan([aviso("a")]);
    act(() => result.current.cerrarTodos());
    expect(tauri.emit).toHaveBeenCalledWith(EVENTO_AVISOS_CERRAR, null);
    expect(result.current.vista).toBe("cerrado");
  });
});
