// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

import { MecanicoSection } from "./MecanicoSection";

function respuesta(cuerpo: unknown) {
  return { ok: true, status: 200, json: async () => cuerpo } as unknown as Response;
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("MecanicoSection: quién repara y adapta la PC (16/12)", () => {
  it("muestra sólo «Mecánico» con Nube / Local / Nadie, sin textos extra", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => respuesta({ modelo: "local" })));
    const { container } = render(<MecanicoSection />);
    expect(await screen.findByRole("radio", { name: "Local", checked: true })).toBeTruthy();
    expect(screen.getByRole("group", { name: "Mecánico" })).toBeTruthy();
    expect(screen.getByRole("radio", { name: "Nube" })).toBeTruthy();
    expect(screen.getByRole("radio", { name: "Nadie" })).toBeTruthy();
    expect(container.textContent).not.toMatch(/traje|vigía|monitorcito|perillas/i);
  });

  it("elegir Nadie lo guarda en el host", async () => {
    const fake = vi.fn(async (_url: string, init?: RequestInit) =>
      respuesta(init?.method === "PUT" ? JSON.parse(String(init.body)) : { modelo: "local" }),
    );
    vi.stubGlobal("fetch", fake);
    render(<MecanicoSection />);
    fireEvent.click(await screen.findByRole("radio", { name: "Nadie" }));
    expect(await screen.findByRole("radio", { name: "Nadie", checked: true })).toBeTruthy();
    const put = fake.mock.calls.find(([, init]) => init?.method === "PUT");
    expect(put && JSON.parse(String(put[1]?.body))).toEqual({ modelo: "ninguno" });
  });

  it("si no puede leer al mecánico lo dice, en vez de esconder la fila (optimus 16/12)", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => ({ ok: false, status: 502, json: async () => ({}) }) as unknown as Response));
    render(<MecanicoSection />);
    expect(await screen.findByText("No se pudo leer el mecánico.")).toBeTruthy();
  });
});
