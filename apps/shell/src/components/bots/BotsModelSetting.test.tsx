// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

import { BotsModelSetting } from "./BotsModelSetting";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function host(initial: string, onPut?: (model: string) => Response) {
  let current = initial;
  const fetchMock = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
    if (init?.method === "PUT") {
      const requested = JSON.parse(init.body as string).model as string;
      if (onPut) return onPut(requested);
      current = requested;
    }
    return new Response(JSON.stringify({ model: current }));
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

function checked(name: string): boolean {
  return screen.getByRole("radio", { name }).getAttribute("aria-checked") === "true";
}

describe("BotsModelSetting", () => {
  it("muestra el modelo que el host tiene guardado", async () => {
    host("cloud");
    render(<BotsModelSetting />);

    await waitFor(() => expect(screen.getByRole("radiogroup", { name: "Modelo de los bots" })).toBeTruthy());
    expect(checked("Nube")).toBe(true);
    expect(checked("Local")).toBe(false);
  });

  it("la fila lleva el ícono de los bots, no un robot genérico", async () => {
    host("cloud");
    const view = render(<BotsModelSetting />);

    await waitFor(() => expect(screen.getByRole("radiogroup", { name: "Modelo de los bots" })).toBeTruthy());
    expect(view.container.querySelector(".tabler-icon-ai-agents")).not.toBeNull();
    expect(view.container.querySelector(".tabler-icon-robot")).toBeNull();
  });

  it("un modelo concreto elegido en el teléfono se ve como Nube y se nombra", async () => {
    host("connection:pc_1/deepseek-v4-pro");
    render(<BotsModelSetting />);

    await waitFor(() => expect(checked("Nube")).toBe(true));
    expect(screen.getByText(/deepseek-v4-pro, elegido en el teléfono/)).toBeTruthy();
  });

  it("cambiarlo lo guarda en el host", async () => {
    const fetchMock = host("local");
    render(<BotsModelSetting />);
    await waitFor(() => expect(screen.getByRole("radio", { name: "Nube" })).toBeTruthy());

    fireEvent.click(screen.getByRole("radio", { name: "Nube" }));

    await waitFor(() => expect(fetchMock.mock.calls.some(([, init]) => init?.method === "PUT")).toBe(true));
    const put = fetchMock.mock.calls.find(([, init]) => init?.method === "PUT");
    expect(JSON.parse(put![1]!.body as string)).toEqual({ model: "cloud", effort: "" });
    await waitFor(() => expect(checked("Nube")).toBe(true));
  });

  it("si el host no lo guarda, vuelve a mostrar lo que hay y dice por qué", async () => {
    host("local", () => new Response(JSON.stringify({ detail: "sin permiso" }), { status: 403 }));
    render(<BotsModelSetting />);
    await waitFor(() => expect(screen.getByRole("radio", { name: "Nube" })).toBeTruthy());

    fireEvent.click(screen.getByRole("radio", { name: "Nube" }));

    await waitFor(() => expect(screen.getByText("sin permiso")).toBeTruthy());
    expect(checked("Local")).toBe(true);
  });

  it("con un host sin bots no dibuja el ajuste", async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ detail: "Not Found" }), { status: 404 }));
    vi.stubGlobal("fetch", fetchMock);
    const view = render(<BotsModelSetting />);

    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    await Promise.resolve();
    expect(view.container.innerHTML).toBe("");
  });
});
