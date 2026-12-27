// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

import type { ProactiveNotification } from "../../app/proactive";
import { AvisosCampana } from "./AvisosCampana";

beforeEach(() => {
  window.matchMedia = ((query: string) => ({ matches: false, media: query, addEventListener: () => {}, removeEventListener: () => {} })) as unknown as typeof window.matchMedia;
});
afterEach(cleanup);

const aviso = (id: string, text: string, extra: Partial<ProactiveNotification> = {}): ProactiveNotification => ({
  id, type: "task", text, createdAt: 0, expiresAt: 9e15, ...extra,
});

describe("AvisosCampana: los avisos arriba a la derecha, con la app al frente", () => {
  it("sin avisos, la campana está quieta y no abre nada", () => {
    render(<AvisosCampana avisos={[]} />);
    expect(screen.getByRole("button", { name: "Notificaciones" })).toBeTruthy();
    expect(document.querySelector(".gb-box")).toBeNull();
  });

  it("con avisos muestra cuántos y abre sola la caja con el último y sus opciones", () => {
    const actuar = vi.fn();
    render(
      <AvisosCampana
        avisos={[
          aviso("a", "Disco casi lleno.", { propuesta: { type: "system", title: "t", description: "d", executable: false } }),
          aviso("b", "TIENDA tiene 102 cambios.", { propuesta: { type: "repos", title: "t", description: "d", executable: false } }),
        ]}
        onAct={actuar}
      />,
    );
    expect(screen.getByRole("button", { name: "2 notificaciones" })).toBeTruthy();
    expect(screen.getByRole("status").textContent).toBe("TIENDA tiene 102 cambios.");
    fireEvent.click(screen.getByRole("button", { name: "Revisar" }));
    expect(actuar).toHaveBeenCalledWith("b");
  });

  it("tocar la campana esconde y vuelve a mostrar la caja", () => {
    render(<AvisosCampana avisos={[aviso("a", "Hola")]} />);
    const campana = screen.getByRole("button", { name: "1 notificaciones" });
    fireEvent.click(campana);
    expect(document.querySelector(".gb-box")).toBeNull();
    fireEvent.click(campana);
    expect(document.querySelector(".gb-box")).toBeTruthy();
  });
});

describe("useHayCampana: el monitorcito de adentro sabe si la campanita está", () => {
  it("vale true sólo mientras la campanita está montada", async () => {
    const { renderHook } = await import("@testing-library/react");
    const { useHayCampana } = await import("./AvisosCampana");
    const hay = renderHook(() => useHayCampana());
    expect(hay.result.current).toBe(false);
    const campana = render(<AvisosCampana avisos={[]} />);
    expect(hay.result.current).toBe(true);
    campana.unmount();
    expect(hay.result.current).toBe(false);
  });
});
