// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, renderHook } from "@testing-library/react";

import { useViewRouting } from "./useViewRouting";

const SHELL_VIEW_KEY = "daimon_shell_view";

function setUrl(view: string | null) {
  window.history.replaceState(null, "", view ? `/?view=${view}` : "/");
}

describe("useViewRouting (perfil workbench por defecto)", () => {
  beforeEach(() => {
    localStorage.clear();
    setUrl(null);
  });

  afterEach(() => {
    cleanup();
    localStorage.clear();
  });

  it("arranca en chat sin deep-link ni estado previo", () => {
    const { result } = renderHook(() => useViewRouting(vi.fn()));
    expect(result.current.activeView).toBe("chat");
  });

  it("acepta un deep-link a una superficie habilitada", () => {
    setUrl("editor");
    const { result } = renderHook(() => useViewRouting(vi.fn()));
    expect(result.current.activeView).toBe("editor");
  });

  it("acepta misMEM y Proyectos como superficies del Workbench, y no una oculta", () => {
    // Ni un enlace directo ni la vista guardada abren una pantalla que no está en la barra.
    setUrl("radar");
    const hidden = renderHook(() => useViewRouting(vi.fn()));
    expect(hidden.result.current.activeView).toBe("chat");
    hidden.unmount();

    setUrl("projects");
    const projects = renderHook(() => useViewRouting(vi.fn()));
    expect(projects.result.current.activeView).toBe("projects");
    projects.unmount();

    setUrl("memory");
    const memory = renderHook(() => useViewRouting(vi.fn()));
    expect(memory.result.current.activeView).toBe("memory");
    memory.unmount();
  });

  // El botón Bots de la barra llama a `handleSelectView("bots")`: si la vista no
  // está entre las que se pueden abrir, el clic no hace nada y nada lo avisa.
  it("se puede entrar a Bots, desde la barra y por deep-link", () => {
    const { result } = renderHook(() => useViewRouting(vi.fn()));
    act(() => result.current.handleSelectView("bots"));
    expect(result.current.activeView).toBe("bots");
    expect(localStorage.getItem(SHELL_VIEW_KEY)).toBe("bots");

    setUrl("bots");
    const linked = renderHook(() => useViewRouting(vi.fn()));
    expect(linked.result.current.activeView).toBe("bots");
  });

  it("rechaza un deep-link a una superficie deshabilitada y cae a chat", () => {
    setUrl("radar");
    const { result } = renderHook(() => useViewRouting(vi.fn()));
    expect(result.current.activeView).toBe("chat");
  });

  it("restaura una vista persistida habilitada", () => {
    localStorage.setItem(SHELL_VIEW_KEY, "editor");
    const { result } = renderHook(() => useViewRouting(vi.fn()));
    expect(result.current.activeView).toBe("editor");
  });

  it("rechaza una vista persistida deshabilitada y cae a chat", () => {
    localStorage.setItem(SHELL_VIEW_KEY, "radar");
    const { result } = renderHook(() => useViewRouting(vi.fn()));
    expect(result.current.activeView).toBe("chat");
  });

  it("el deep-link tiene prioridad sobre localStorage", () => {
    localStorage.setItem(SHELL_VIEW_KEY, "house");
    setUrl("chat");
    const { result } = renderHook(() => useViewRouting(vi.fn()));
    expect(result.current.activeView).toBe("chat");
  });

  it("handleSelectView rechaza vistas deshabilitadas", () => {
    const { result } = renderHook(() => useViewRouting(vi.fn()));
    act(() => result.current.handleSelectView("router"));
    expect(result.current.activeView).toBe("chat");
    act(() => result.current.handleSelectView("automations"));
    expect(result.current.activeView).toBe("chat");
  });

  it("el setter expuesto tampoco permite saltarse el perfil", () => {
    const { result } = renderHook(() => useViewRouting(vi.fn()));
    act(() => result.current.setActiveView("harband"));
    expect(result.current.activeView).toBe("chat");
    act(() => result.current.setActiveView(() => "house"));
    expect(result.current.activeView).toBe("chat");
  });

  it("handleSelectView acepta superficies habilitadas y las persiste", () => {
    const { result } = renderHook(() => useViewRouting(vi.fn()));
    act(() => result.current.handleSelectView("editor"));
    expect(result.current.activeView).toBe("editor");
    expect(localStorage.getItem(SHELL_VIEW_KEY)).toBe("editor");
  });

  it("una vista retirada que quedó guardada (el Home) abre en el chat", () => {
    localStorage.setItem(SHELL_VIEW_KEY, "home");
    const { result } = renderHook(() => useViewRouting(vi.fn()));
    expect(result.current.activeView).toBe("chat");
  });

  it("settings abre el modal sin cambiar la vista activa", () => {
    const onOpenSettings = vi.fn();
    const { result } = renderHook(() => useViewRouting(onOpenSettings));
    act(() => result.current.handleSelectView("settings"));
    expect(onOpenSettings).toHaveBeenCalledTimes(1);
    expect(result.current.activeView).toBe("chat");
  });
});
