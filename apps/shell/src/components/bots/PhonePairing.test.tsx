// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

import { PhonePairing, QrCode } from "./PhonePairing";

const status = (devices: { id: string; name: string }[], enabled = true) => ({
  enabled,
  url: "http://192.168.1.135:8190",
  devices: devices.map((d) => ({ ...d, created_at: "2026-11-09T20:00:00+00:00", last_seen_at: "2026-11-09T20:00:00+00:00" })),
  permissions,
});

let permissions: Record<string, unknown> = { terminal: true, team: true, idle_days: 90 };

let devices: { id: string; name: string }[] = [];
let enabled = true;
const calls: string[] = [];

beforeEach(() => {
  devices = [];
  enabled = true;
  permissions = { terminal: true, team: true, idle_days: 90 };
  calls.length = 0;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      calls.push(`${init?.method ?? "GET"} ${url.replace(/^.*\/v1/, "/v1")}`);
      if (url.endsWith("/v1/phone/pairing-code")) {
        return new Response(
          JSON.stringify({
            url: "http://192.168.1.135:8190",
            expires_at: new Date(Date.now() + 600_000).toISOString(),
            qr: '{"daimon":1,"url":"http://192.168.1.135:8190","code":"abc"}',
          }),
        );
      }
      if (url.endsWith("/v1/phone/permissions")) {
        permissions = { ...permissions, ...(JSON.parse(String(init?.body)) as object) };
        return new Response(JSON.stringify(permissions));
      }
      if (init?.method === "DELETE") {
        devices = [];
        return new Response('{"ok":true}');
      }
      return new Response(JSON.stringify(status(devices, enabled)));
    }),
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("PhonePairing", () => {
  it("muestra el QR y avisa cuando el teléfono lo canjea", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    render(<PhonePairing open onClose={() => {}} />);
    fireEvent.click(await screen.findByRole("button", { name: "Mostrar el código" }));
    expect(await screen.findByRole("img", { name: /Código QR/ })).toBeTruthy();
    expect(screen.getByText(/sirve una sola vez/)).toBeTruthy();

    devices = [{ id: "tel_1", name: "Pixel de Lucas" }];
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3000);
    });
    expect(await screen.findByText("Listo: «Pixel de Lucas» quedó conectado.")).toBeTruthy();
    expect(screen.queryByRole("img", { name: /Código QR/ })).toBeNull();
  });

  it("la explicación va en el «?» al lado del título, no escrita en el cartel", async () => {
    render(<PhonePairing open onClose={() => {}} />);
    await screen.findByRole("button", { name: "Mostrar el código" });
    expect(screen.queryByText(/Por su puerta pasa/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Qué es «Conectar el teléfono»" }));
    expect(await screen.findByText(/Tailscale/)).toBeTruthy();
    expect(screen.getByText(/Por su puerta pasa/)).toBeTruthy();
  });

  it("con la puerta apagada dice cómo prenderla y no ofrece el código", async () => {
    enabled = false;
    render(<PhonePairing open onClose={() => {}} />);
    expect(await screen.findByText(/está apagada/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Mostrar el código" })).toBeNull();
  });

  it("lista los teléfonos y los quita", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    devices = [{ id: "tel_1", name: "Pixel" }];
    render(<PhonePairing open onClose={() => {}} />);
    expect(await screen.findByText("Pixel")).toBeTruthy();
    // El botón pregunta y después espera la ventana de deshacer antes de quitarlo.
    fireEvent.click(screen.getByRole("button", { name: "Quitar" }));
    fireEvent.click(screen.getByRole("button", { name: "Confirmar" }));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(8000);
    });
    await waitFor(() => expect(calls).toContain("DELETE /v1/phone/devices/tel_1"));
    await waitFor(() => expect(screen.queryByText("Pixel")).toBeNull());
  });
});

describe("Qué puede hacer el teléfono", () => {
  it("apagar la consola y cambiar el vencimiento se guarda en el host", async () => {
    render(<PhonePairing open onClose={() => {}} />);
    const terminal = await screen.findByRole("switch", { name: "Abrir la consola desde el teléfono" });
    expect(terminal.getAttribute("aria-checked")).toBe("true");
    fireEvent.click(terminal);
    await waitFor(() => expect(calls).toContain("PUT /v1/phone/permissions"));
    await waitFor(() => expect(terminal.getAttribute("aria-checked")).toBe("false"));
    expect(permissions.terminal).toBe(false);

    fireEvent.click(screen.getByRole("radio", { name: "Nunca" }));
    await waitFor(() => expect(permissions.idle_days).toBe(0));
    expect(screen.getByRole("switch", { name: "Cambiar el Equipo desde el teléfono" }).getAttribute("aria-checked")).toBe("true");
  });
});

describe("QrCode", () => {
  it("dibuja un cuadrado con sus marcas de esquina", () => {
    const { container } = render(<QrCode text="hola" />);
    const svg = container.querySelector("svg")!;
    const [, , w, h] = svg.getAttribute("viewBox")!.split(" ").map(Number);
    expect(w).toBe(h);
    // Versión 1 (21 módulos) más 2 de margen por lado.
    expect(w).toBe(25);
    expect(container.querySelector("path")!.getAttribute("d")!.length).toBeGreaterThan(100);
  });
});
