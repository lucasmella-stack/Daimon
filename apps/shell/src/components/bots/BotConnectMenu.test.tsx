// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

import type { Bot } from "../../app/botsApi";
import { OPEN_CONNECTIONS_EVENT } from "../../app/openConnections";
import { BotConnectMenu } from "./BotConnectMenu";

const bot = (over: Partial<Bot> = {}) => ({ id: "bot_1", name: "Notas", mail_account: "", mcp_servers: [], ...over }) as Bot;
const servidor = (id: string) => ({ id, label: id, url: "", what: "", custom: false, connected: true, waiting: false, tools: [], error: null });

beforeEach(() => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) =>
      new Response(
        JSON.stringify(
          String(url).includes("/v1/mcp")
            ? { locked: false, servers: [servidor("notion"), servidor("github")] }
            : { client_id: "x", locked: false, accounts: [{ email: "lucas@example.com", status: "ok", connected_at: "" }] },
        ),
      ),
    ),
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("BotConnectMenu", () => {
  it("un solo botón junta el correo y los servicios, y cada uno guarda lo suyo", async () => {
    const onChange = vi.fn(async () => null);
    render(<BotConnectMenu bot={bot({ mcp_servers: ["github"] })} onChange={onChange} />);
    fireEvent.click(screen.getByRole("button", { name: "Conectar Notas: 1 conexión" }));
    fireEvent.click(await screen.findByRole("checkbox", { name: /lucas@example\.com/ }));
    await waitFor(() => expect(onChange).toHaveBeenLastCalledWith({ mail_accounts: ["lucas@example.com"] }));
    fireEvent.click(await screen.findByRole("checkbox", { name: /notion/ }));
    await waitFor(() => expect(onChange).toHaveBeenLastCalledWith({ mcp_servers: ["github", "notion"] }));
  });

  it("vacío lleva sólo el enchufe, sin «+»; con cosas, el logo de cada marca una sola vez, solapados", () => {
    const { rerender } = render(<BotConnectMenu bot={bot()} onChange={vi.fn()} />);
    expect(screen.getByRole("button", { name: "Conectar Notas: nada" }).getAttribute("data-empty")).toBe("true");
    expect(screen.getByRole("button", { name: "Conectar Notas: nada" }).querySelector(".tabler-icon-plus")).toBeNull();
    rerender(<BotConnectMenu bot={bot({ mail_accounts: ["yo@gmail.com"], mcp_servers: ["youtube", "youtube--abc"] })} onChange={vi.fn()} />);
    const boton = screen.getByRole("button", { name: "Conectar Notas: 3 conexiones" });
    expect(boton.getAttribute("data-empty")).toBeNull();
    expect(boton.querySelectorAll("[data-bar-logo]")).toHaveLength(2);
    expect(boton.querySelector('[data-mail-logo="gmail"]')).not.toBeNull();
  });

  it("«Conectar algo nuevo» lleva a Cerebro → Conexiones", () => {
    const abrir = vi.fn();
    window.addEventListener(OPEN_CONNECTIONS_EVENT, abrir);
    render(<BotConnectMenu bot={bot()} onChange={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: /^Conectar Notas/ }));
    const nuevo = screen.getByRole("button", { name: "Conectar algo nuevo" });
    expect(nuevo.textContent).toBe("Conectar");
    fireEvent.click(nuevo);
    expect(abrir).toHaveBeenCalledTimes(1);
    window.removeEventListener(OPEN_CONNECTIONS_EVENT, abrir);
  });
});
