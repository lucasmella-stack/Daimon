// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

const notifySpy = vi.hoisted(() => vi.fn());
vi.mock("../../app/notify", () => ({ notify: notifySpy }));

import type { Bot } from "../../app/botsApi";
import { BotsSidebarSection } from "./BotsSidebarSection";

afterEach(() => {
  cleanup();
  localStorage.clear();
});

function bot(overrides: Partial<Bot>): Bot {
  return {
    id: "bot_1",
    name: "Ecobot",
    mission: "Cuidar las plantas.",
    personality: "",
    eye_style: "ada",
    shell_color: "rojo",
    model: "local",
    effort: "",
    daily_wakeups: 48,
    mail_account: "",
    unread: 0,
    tools: [],
    archived: false,
    created_at: "2026-10-12T10:00:00+00:00",
    updated_at: "2026-10-12T10:00:00+00:00",
    last_message: "",
    last_at: "",
    ...overrides,
  };
}

function setup(over: Partial<React.ComponentProps<typeof BotsSidebarSection>> = {}) {
  const onSelect = vi.fn();
  const view = render(
    <BotsSidebarSection
      bots={[bot({}), bot({ id: "bot_2", name: "Inbox Keeper", eye_style: "daimon", shell_color: "crema" })]}
      archived={[]}
      activeThread={null}
      collapsed={false}
      onSelect={onSelect}
      {...over}
    />,
  );
  return { onSelect, view };
}

describe("BotsSidebarSection", () => {
  it("lista cada bot con su nombre y su monitor", () => {
    const { view } = setup();

    expect(screen.getByRole("button", { name: /Ecobot/ })).toBeTruthy();
    expect(screen.getByRole("button", { name: /Inbox Keeper/ })).toBeTruthy();
    const faces = [...view.container.querySelectorAll("[data-bot-avatar]")].map((img) => img.getAttribute("src"));
    expect(faces).toEqual(["/retro/logo-ada-rojo-256.webp", "/retro/logo-daimon-256.webp"]);
  });

  it("un aspecto que este shell no conoce cae al de siempre en vez de romper la imagen", () => {
    const { view } = setup({ bots: [bot({ eye_style: "robot", shell_color: "verde" })] });

    expect(view.container.querySelector("[data-bot-avatar]")?.getAttribute("src")).toBe("/retro/logo-daimon-256.webp");
  });

  it("un bot con algo nuevo lleva el punto en lugar de la hora", () => {
    setup({ bots: [bot({ unread: 3, last_at: new Date().toISOString() }), bot({ id: "bot_2", name: "Inbox Keeper" })] });

    expect(screen.getByLabelText("3 sin leer")).toBeTruthy();
    expect(screen.queryAllByLabelText(/sin leer/)).toHaveLength(1);
  });

  it("elegir un bot avisa cuál", () => {
    const { onSelect } = setup();

    fireEvent.click(screen.getByRole("button", { name: /Inbox Keeper/ }));

    expect(onSelect).toHaveBeenCalledWith("bot_2");
  });

  it("marca el bot que se está mirando", () => {
    setup({ activeThread: "bot_2" });

    expect(screen.getByRole("button", { name: /Inbox Keeper/ }).getAttribute("aria-current")).toBe("page");
    expect(screen.getByRole("button", { name: /Ecobot/ }).getAttribute("aria-current")).toBeNull();
  });

  it("se pliega y recuerda cómo quedó", () => {
    const { view } = setup();
    const header = screen.getByRole("button", { name: "Lista de bots" });
    expect(header.getAttribute("aria-expanded")).toBe("true");

    fireEvent.click(header);

    expect(header.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByRole("button", { name: /Ecobot/ })).toBeNull();

    view.unmount();
    setup();
    expect(screen.getByRole("button", { name: "Lista de bots" }).getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByRole("button", { name: /Ecobot/ })).toBeNull();
  });

  it("los archivados van aparte, al final", () => {
    setup({ archived: [bot({ id: "bot_9", name: "Viejo", archived: true })] });

    const names = screen.getAllByRole("button").map((button) => button.textContent ?? "");
    expect(names.findIndex((name) => name.includes("Viejo"))).toBeGreaterThan(
      names.findIndex((name) => name.includes("Inbox Keeper")),
    );
    expect(screen.getByText("Archivados")).toBeTruthy();
  });

  it("el encabezado dice Bots y lleva el ícono de los bots, no un robot genérico", () => {
    const { view } = setup();
    const header = screen.getByRole("button", { name: "Lista de bots" });

    expect(header.textContent).toBe("Bots");
    // `ai-agents`, el que eligió Lucas el 25/11 para los bots en toda la app.
    expect(header.querySelector(".tabler-icon-ai-agents")).not.toBeNull();
    expect(view.container.querySelector(".tabler-icon-robot")).toBeNull();
  });

  it("Mr. Bot Boss va siempre primero, con la cara de Daimon", () => {
    const { view } = setup();

    const rows = screen.getAllByRole("button").filter(
      (button) => button.getAttribute("aria-label") !== "Lista de bots",
    );
    expect(rows.map((button) => button.textContent)).toEqual(["Mr. Bot Boss", "Ecobot", "Inbox Keeper"]);
    expect(rows[0]?.querySelector("[data-brand-mark]")).toBeTruthy();
    expect(view.container.querySelectorAll("[data-bot-avatar]")).toHaveLength(2);
  });

  it("tocar a Mr. Bot Boss abre el hilo del creador, y se marca cuando es lo que se mira", () => {
    const { onSelect, view } = setup();

    fireEvent.click(screen.getByRole("button", { name: /Mr\. Bot Boss/ }));
    expect(onSelect).toHaveBeenCalledWith("daimon");

    view.unmount();
    setup({ activeThread: "daimon" });
    expect(screen.getByRole("button", { name: /Mr\. Bot Boss/ }).getAttribute("aria-current")).toBe("page");
    expect(screen.getByRole("button", { name: /Ecobot/ }).getAttribute("aria-current")).toBeNull();
  });

  it("el creador se llama como diga el host", () => {
    setup({ creatorName: "Jefe de Bots" });

    expect(screen.getByRole("button", { name: /Jefe de Bots/ })).toBeTruthy();
    expect(screen.queryByText("Mr. Bot Boss")).toBeNull();
  });

  it("sin bots creados queda Mr. Bot Boss solo: por él se crea el primero", () => {
    setup({ bots: [], archived: [] });

    expect(screen.getByRole("button", { name: "Lista de bots" })).toBeTruthy();
    expect(screen.getByRole("button", { name: /Mr\. Bot Boss/ })).toBeTruthy();
  });

  it("plegar la sección esconde también a Mr. Bot Boss, y no abre nada", () => {
    const { onSelect } = setup();

    fireEvent.click(screen.getByRole("button", { name: "Lista de bots" }));

    expect(screen.queryByRole("button", { name: /Mr\. Bot Boss/ })).toBeNull();
    expect(onSelect).not.toHaveBeenCalled();
  });

  it("con la barra plegada quedan sólo las caras, con su nombre accesible", () => {
    const { onSelect } = setup({ collapsed: true });

    expect(screen.queryByText("Ecobot")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Ecobot" }));
    expect(onSelect).toHaveBeenCalledWith("bot_1");
    // Mr. Bot Boss sigue ahí, primero: por él se llega a crear un bot.
    const faces = screen.getAllByRole("button").map((button) => button.getAttribute("aria-label"));
    expect(faces).toEqual(["Mr. Bot Boss", "Ecobot", "Inbox Keeper"]);
  });
});

describe("el «…» de cada bot en el costado", () => {
  it("archiva un bot en uso y restaura uno archivado", async () => {
    const onArchive = vi.fn(async () => undefined);
    const onRestore = vi.fn(async () => undefined);
    setup({ archived: [bot({ id: "bot_9", name: "Agenda", archived: true })], onArchive, onRestore, onDelete: vi.fn(async () => null) });

    fireEvent.click(screen.getByRole("button", { name: "Opciones de Ecobot" }));
    expect(screen.queryByRole("menuitem", { name: /Restaurar/ })).toBeNull();
    fireEvent.click(await screen.findByRole("menuitem", { name: /Archivar/ }));
    expect(onArchive).toHaveBeenCalledWith("bot_1");

    fireEvent.click(screen.getByRole("button", { name: "Opciones de Agenda" }));
    expect(screen.queryByRole("menuitem", { name: /Archivar/ })).toBeNull();
    fireEvent.click(await screen.findByRole("menuitem", { name: /Restaurar/ }));
    expect(onRestore).toHaveBeenCalledWith("bot_9");
  });

  it("Eliminar pregunta antes, borra al confirmar y avisa si el host no lo dejó", async () => {
    const onDelete = vi.fn(async () => "El bot tiene computadora: borrala primero desde su ficha.");
    setup({ onDelete });

    fireEvent.click(screen.getByRole("button", { name: "Opciones de Inbox Keeper" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: /Eliminar/ }));
    expect(onDelete).not.toHaveBeenCalled();
    expect(screen.getAllByText("¿Eliminar para siempre?").length).toBeGreaterThan(0);
    // Confirmar deja 4 s para deshacer; recién después borra.
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      fireEvent.click(screen.getByRole("button", { name: "Eliminar" }));
      expect(onDelete).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(4100);
    } finally {
      vi.useRealTimers();
    }
    await waitFor(() => expect(onDelete).toHaveBeenCalledWith("bot_2"));
    await waitFor(() => expect(notifySpy).toHaveBeenCalledWith(expect.stringContaining("computadora"), "error"));
  });

  it("el creador no tiene «…»", () => {
    setup({ onArchive: vi.fn(), onDelete: vi.fn() });
    expect(screen.queryByRole("button", { name: /Opciones de Mr\. Bot Boss/ })).toBeNull();
    expect(screen.getAllByRole("button", { name: /^Opciones de / })).toHaveLength(2);
  });
});
