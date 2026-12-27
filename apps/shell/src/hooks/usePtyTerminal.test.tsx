// @vitest-environment jsdom
import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { usePtyTerminal } from "./usePtyTerminal";

const created: FakeSession[] = [];

class FakeSession {
  started = false;
  attach = vi.fn((_parent: HTMLElement, _cwd: string) => {
    this.started = true;
    return () => {};
  });
  notify = vi.fn();
  type = vi.fn();
  clear = vi.fn();
  focus = vi.fn();
  syncTheme = vi.fn();
  dispose = vi.fn();
  mentionsPort = vi.fn((_port: number) => false);
  constructor() {
    created.push(this);
  }
}

vi.mock("../app/ptySession", () => ({
  PtySession: function PtySession() {
    return new FakeSession();
  },
}));

const parent = document.createElement("div");

function setup(folder = "") {
  return renderHook(({ folder }) => usePtyTerminal(folder), { initialProps: { folder } });
}

const labels = (result: { current: ReturnType<typeof usePtyTerminal> }) =>
  result.current.tabs.map((tab) => tab.label);

beforeEach(() => {
  created.length = 0;
});

describe("usePtyTerminal", () => {
  it("se llama como la carpeta del proyecto, y la raíz se llama daimon", () => {
    expect(labels(setup("repos/uno").result)).toEqual(["uno"]);
    expect(labels(setup("").result)).toEqual(["daimon"]);
    expect(labels(setup(".").result)).toEqual(["daimon"]);
  });

  it("mientras no se mostró sigue al proyecto; después se queda donde abrió", () => {
    const { result, rerender } = setup("repos/uno");
    rerender({ folder: "repos/dos" });
    expect(labels(result)).toEqual(["dos"]);
    act(() => void result.current.attach(parent));
    expect(created[0]!.attach).toHaveBeenCalledWith(parent, "repos/dos");
    rerender({ folder: "repos/tres" });
    expect(labels(result)).toEqual(["dos"]);
  });

  it("el + abre otra en el proyecto actual, y es la activa", () => {
    const { result, rerender } = setup("repos/uno");
    act(() => void result.current.attach(parent));
    rerender({ folder: "repos/dos" });
    act(() => result.current.addTab());
    expect(labels(result)).toEqual(["uno", "dos"]);
    expect(result.current.activeId).toBe(result.current.tabs[1]!.id);
    expect(created[1]!.focus).toHaveBeenCalled();
    result.current.attach(parent);
    expect(created[1]!.attach).toHaveBeenCalledWith(parent, "repos/dos");
  });

  it("dos en la misma carpeta se distinguen", () => {
    const { result } = setup("");
    act(() => result.current.addTab());
    act(() => result.current.addTab());
    expect(labels(result)).toEqual(["daimon", "daimon 2", "daimon 3"]);
  });

  it("los avisos y Limpiar van a la activa", () => {
    const { result } = setup("");
    act(() => result.current.addTab());
    result.current.notify("hola");
    result.current.clear();
    expect(created[1]!.notify).toHaveBeenCalledWith("hola");
    expect(created[1]!.clear).toHaveBeenCalledTimes(1);
    expect(created[0]!.notify).not.toHaveBeenCalled();
  });

  it("cerrar una cierra su shell y activa la vecina; la última no se cierra", () => {
    const { result } = setup("");
    act(() => result.current.addTab());
    const [first, second] = result.current.tabs;
    act(() => result.current.closeTab(second!.id));
    expect(created[1]!.dispose).toHaveBeenCalledTimes(1);
    expect(result.current.activeId).toBe(first!.id);
    act(() => result.current.closeTab(first!.id));
    expect(created[0]!.dispose).not.toHaveBeenCalled();
    expect(result.current.tabs).toHaveLength(1);
  });

  it("al desmontar cierra todos los shells", () => {
    const { result, unmount } = setup("");
    act(() => result.current.addTab());
    unmount();
    expect(created[0]!.dispose).toHaveBeenCalledTimes(1);
    expect(created[1]!.dispose).toHaveBeenCalledTimes(1);
  });

  // 24/11: un comando pedido desde Agentes se escribe en la pestaña que se está viendo.
  it("los registros de un servidor: pone al frente la última terminal que nombra su puerto", () => {
    const { result } = setup();
    act(() => result.current.addTab());
    act(() => result.current.addTab());
    created[0]!.mentionsPort.mockReturnValue(true);
    created[1]!.mentionsPort.mockReturnValue(true);
    let found = false;
    act(() => {
      found = result.current.showPort(5173);
    });
    expect([found, result.current.activeId]).toEqual([true, 2]);
    created[0]!.mentionsPort.mockReturnValue(false);
    created[1]!.mentionsPort.mockReturnValue(false);
    act(() => {
      found = result.current.showPort(9999);
    });
    expect([found, result.current.activeId]).toEqual([false, 2]);
  });

  it("escribe el comando en la terminal activa y le da el foco", () => {
    const { result } = setup();
    act(() => result.current.addTab());
    const active = created.at(-1)!;

    act(() => result.current.type("opencode", true));

    expect(active.type).toHaveBeenCalledWith("opencode", true);
    expect(created[0]!.type).not.toHaveBeenCalled();
    expect(active.focus).toHaveBeenCalled();
  });
});
