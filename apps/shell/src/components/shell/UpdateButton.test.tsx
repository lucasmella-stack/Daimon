// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { AppUpdate } from "../../app/appUpdateApi";
import { UpdateButton } from "./UpdateButton";

const { read, start, notify, terminal } = vi.hoisted(() => ({
  read: vi.fn(),
  start: vi.fn(),
  notify: vi.fn(),
  terminal: vi.fn(),
}));
vi.mock("../../app/appUpdateApi", () => ({ readAppUpdate: read, startAppUpdate: start }));
vi.mock("../../app/notify", () => ({ notify }));
vi.mock("../../app/terminalInbox", () => ({ sendToTerminal: terminal }));

const update = (more: Partial<AppUpdate> = {}): AppUpdate => ({
  current: "0.1.1-beta.1",
  latest: "0.1.1-beta.2",
  available: true,
  state: "quieta",
  progress: 0,
  error: null,
  command: null,
  ...more,
});

const show = async () => {
  render(<UpdateButton />);
  await act(async () => {});
};

/** Cada paso en su `act`: React recién corre los efectos al cerrarlo. */
const pass = async (ms: number) => {
  await act(async () => {});
  await act(async () => vi.advanceTimersByTimeAsync(ms));
};

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.clearAllMocks();
});

describe("el botón de actualizar, arriba del perfil", () => {
  it("sin una versión nueva no aparece", async () => {
    read.mockResolvedValue(update({ available: false, latest: "0.1.1-beta.1" }));
    await show();
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("con una nueva, un clic la baja y el botón se llena por dentro, sin número ni circulito", async () => {
    read.mockResolvedValue(update());
    await show();
    expect(document.querySelector("[data-liquid]")).toBeNull();
    start.mockResolvedValue(update({ state: "bajando" }));
    read.mockResolvedValue(update({ state: "bajando", progress: 42 }));
    fireEvent.click(screen.getByRole("button", { name: "Actualizar Daimon" }));
    await pass(1000);
    expect(start).toHaveBeenCalledTimes(1);
    const button = screen.getByRole<HTMLButtonElement>("button", { name: "Descargando" });
    const level = () => button.querySelector<HTMLElement>("[data-liquid]")!.style.width;
    expect(button.disabled).toBe(true);
    expect(button.textContent).toBe("Descargando");
    expect(button.querySelector("svg")).toBeNull();
    expect(level()).toBe("42%");
    read.mockResolvedValue(update({ state: "bajando", progress: 80 }));
    await pass(1000);
    expect(level()).toBe("80%");
    // Ya bajada queda lleno mientras se instala.
    read.mockResolvedValue(update({ state: "instalando", progress: 100 }));
    await pass(1000);
    expect(button.textContent).toBe("Instalando");
    expect(level()).toBe("100%");
  });

  it("si Ubuntu no pudo pedir la contraseña, avisa y deja el comando escrito, una sola vez", async () => {
    read.mockResolvedValue(update());
    await show();
    start.mockResolvedValue(update({ state: "instalando" }));
    read.mockResolvedValue(update({ error: "Falta tu contraseña.", command: "sudo apt install x" }));
    fireEvent.click(screen.getByRole("button"));
    await pass(1000);
    await pass(30_000);
    expect(notify.mock.calls).toEqual([["Falta tu contraseña.", "error"]]);
    expect(terminal.mock.calls).toEqual([[{ text: "sudo apt install x", run: false }]]);
    expect(screen.getByRole("button", { name: "Actualizar Daimon" })).toBeTruthy();
  });

  it("con una tarea en marcha dice por qué no", async () => {
    read.mockResolvedValue(update());
    await show();
    start.mockRejectedValue(new Error("Hay una tarea en marcha."));
    fireEvent.click(screen.getByRole("button"));
    await act(async () => {});
    expect(notify).toHaveBeenCalledWith("Hay una tarea en marcha.", "error");
  });
});
