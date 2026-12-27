// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

import type { Bot } from "../../app/botsApi";
import { BotMailPicker } from "./BotMailPicker";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const LUCAS = { email: "lucas@example.com", status: "ok", connected_at: "2026-11-01T10:00:00+00:00" };
const PARA_RECONECTAR = { email: "vieja@example.com", status: "reconnect", connected_at: "2026-10-01T10:00:00+00:00" };
const CON_CLIENTE = { client_id: "cliente-de-prueba.apps.googleusercontent.com", locked: false };

function bot(over: Partial<Bot> = {}): Bot {
  return { id: "bot_1", name: "Ecobot", mail_account: "", ...over } as Bot;
}

/** Un host falso con el estado de correo que se le pase; el 404 simula un host sin correo. */
function host(estado: unknown, status = 200) {
  const fetchMock = vi.fn(async () => new Response(JSON.stringify(estado), { status }));
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

describe("BotMailPicker", () => {
  it("lista las cuentas conectadas y guarda la elegida", async () => {
    const fetchMock = host({ ...CON_CLIENTE, accounts: [LUCAS] });
    const onChange = vi.fn(async () => null);
    render(<BotMailPicker bot={bot()} onChange={onChange} />);

    // El efecto de carga corrió: el estado se pidió al host.
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    fireEvent.click(await screen.findByRole("checkbox", { name: /lucas@example\.com/ }));

    expect(onChange).toHaveBeenCalledWith(["lucas@example.com"]);
  });

  it("ofrece también las cuentas que no son Gmail (IMAP)", async () => {
    host({ ...CON_CLIENTE, accounts: [LUCAS, { email: "ana@icloud.com", status: "ok", connected_at: "ahora", kind: "imap" }] });
    const onChange = vi.fn(async () => null);
    render(<BotMailPicker bot={bot()} onChange={onChange} />);

    fireEvent.click(await screen.findByRole("checkbox", { name: /ana@icloud\.com/ }));

    expect(onChange).toHaveBeenCalledWith(["ana@icloud.com"]);
  });

  it("Sin correo guarda una cadena vacía, que quita la cuenta", async () => {
    host({ ...CON_CLIENTE, accounts: [LUCAS] });
    const onChange = vi.fn(async () => null);
    render(<BotMailPicker bot={bot({ mail_account: "lucas@example.com" })} onChange={onChange} />);

    fireEvent.click(await screen.findByRole("checkbox", { name: "Sin correo" }));

    expect(onChange).toHaveBeenCalledWith([]);
  });

  it("Sin correo cuando ya no tiene ninguna no le habla al host", async () => {
    host({ ...CON_CLIENTE, accounts: [LUCAS] });
    const onChange = vi.fn(async () => null);
    render(<BotMailPicker bot={bot()} onChange={onChange} />);

    fireEvent.click(await screen.findByRole("checkbox", { name: "Sin correo" }));

    expect(onChange).not.toHaveBeenCalled();
  });

  it("lleva varias cuentas: tildar suma, destildar saca", async () => {
    const OUTLOOK = { email: "yo@outlook.com", status: "ok", connected_at: "ahora", kind: "imap" };
    host({ ...CON_CLIENTE, accounts: [LUCAS, OUTLOOK] });
    const onChange = vi.fn(async () => null);
    const { rerender } = render(<BotMailPicker bot={bot({ mail_account: "lucas@example.com" })} onChange={onChange} />);

    fireEvent.click(await screen.findByRole("checkbox", { name: /yo@outlook\.com/ }));
    expect(onChange).toHaveBeenLastCalledWith(["lucas@example.com", "yo@outlook.com"]);

    const conDos = bot({ mail_account: "lucas@example.com", mail_accounts: ["lucas@example.com", "yo@outlook.com"] });
    rerender(<BotMailPicker bot={conDos} onChange={onChange} />);
    // Sigue a la vista para tildar o destildar otra.
    fireEvent.click(await screen.findByRole("checkbox", { name: /lucas@example\.com/ }));
    expect(onChange).toHaveBeenLastCalledWith(["yo@outlook.com"]);
  });

  it("sin cuentas, la ayuda dice dónde se conectan", async () => {
    host({ ...CON_CLIENTE, accounts: [] });
    render(<BotMailPicker bot={bot()} onChange={vi.fn(async () => null)} />);
    expect(await screen.findByRole("img", { name: /Cerebro → Conexiones → Correo/ })).toBeTruthy();
    expect(screen.queryByRole("checkbox", { name: /lucas@example/ })).toBeNull();
  });

  it("una cuenta que pide reconectar lo marca y dice dónde hacerlo", async () => {
    host({ ...CON_CLIENTE, accounts: [PARA_RECONECTAR] });
    render(<BotMailPicker bot={bot()} onChange={vi.fn(async () => null)} />);

    expect(await screen.findByText(/pide reconectar/)).toBeTruthy();
    expect(screen.getByText(/Cerebro → Conexiones → Correo/)).toBeTruthy();
  });

  it("una cuenta asignada que ya no está conectada se muestra como valor actual, con marca", async () => {
    host({ ...CON_CLIENTE, accounts: [LUCAS] });
    render(<BotMailPicker bot={bot({ mail_account: "vieja@example.com" })} onChange={vi.fn(async () => null)} />);

    const actual = await screen.findByRole("checkbox", { name: /vieja@example\.com/ });
    expect(actual.getAttribute("aria-checked")).toBe("true");
    expect(screen.getByText(/ya no está conectada/)).toBeTruthy();
  });

  it("con la bóveda cerrada no dice que la cuenta del bot ya no está conectada", async () => {
    host({ client_id: null, locked: true, accounts: [] });
    render(<BotMailPicker bot={bot({ mail_account: "lucas@example.com" })} onChange={vi.fn(async () => null)} />);

    expect(await screen.findByText(/no se pueden leer desde esta compu/)).toBeTruthy();
    expect(screen.queryByText(/ya no está conectada/)).toBeNull();
  });

  it("si el host no tiene correo (404) no ofrece nada y dice por qué en una línea", async () => {
    host({ detail: "Not Found" }, 404);
    render(<BotMailPicker bot={bot()} onChange={vi.fn(async () => null)} />);

    expect(await screen.findByText("Para usar el correo hay que actualizar y reiniciar el host de Daimon.")).toBeTruthy();
    expect(screen.queryAllByRole("checkbox")).toHaveLength(0);
    expect(screen.queryByText("Not Found")).toBeNull();
  });

  it("si el host rechaza la cuenta, muestra su motivo y no cierra", async () => {
    host({ ...CON_CLIENTE, accounts: [LUCAS] });
    const motivo = "la cuenta otra@example.com no está conectada en el correo del host.";
    const onChange = vi.fn(async () => motivo);
    render(<BotMailPicker bot={bot()} onChange={onChange} />);

    fireEvent.click(await screen.findByRole("checkbox", { name: /lucas@example\.com/ }));

    expect(await screen.findByRole("alert")).toBeTruthy();
    expect(screen.getByText(motivo)).toBeTruthy();
  });

  it("con la bóveda cerrada no ofrece Sin correo ni manda cambios", async () => {
    host({ client_id: null, locked: true, accounts: [] });
    const onChange = vi.fn(async () => null);
    render(<BotMailPicker bot={bot({ mail_account: "lucas@example.com" })} onChange={onChange} />);

    expect(await screen.findByText(/no se pueden leer desde esta compu/)).toBeTruthy();
    expect(screen.queryByRole("checkbox", { name: "Sin correo" })).toBeNull();
    const actual = screen.getByRole("checkbox", { name: /lucas@example\.com/ });
    expect(actual.getAttribute("aria-checked")).toBe("true");
    fireEvent.click(actual);
    expect(onChange).not.toHaveBeenCalled();
  });

  it("con la bóveda cerrada y sin cuenta, no ofrece ninguna opción", async () => {
    host({ client_id: null, locked: true, accounts: [] });
    render(<BotMailPicker bot={bot()} onChange={vi.fn(async () => null)} />);

    expect(await screen.findByText(/no se pueden leer desde esta compu/)).toBeTruthy();
    expect(screen.queryAllByRole("checkbox")).toHaveLength(0);
  });

  it("mientras carga no ofrece Sin correo ni dice que la cuenta está desconectada", async () => {
    const pendientes: Array<(valor: Response) => void> = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(() => new Promise<Response>((resolve) => pendientes.push(resolve))),
    );
    render(<BotMailPicker bot={bot({ mail_account: "vieja@example.com" })} onChange={vi.fn(async () => null)} />);

    expect(screen.getByText("Leyendo las cuentas…")).toBeTruthy();
    expect(screen.queryByRole("checkbox", { name: "Sin correo" })).toBeNull();
    expect(screen.queryByText(/ya no está conectada/)).toBeNull();

    await act(async () => pendientes[0]?.(new Response(JSON.stringify({ ...CON_CLIENTE, accounts: [LUCAS] }))));
    expect(await screen.findByText(/ya no está conectada/)).toBeTruthy();
  });

  it("un fallo al leer dice el motivo", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Promise.reject(new TypeError("Failed to fetch"))));
    render(<BotMailPicker bot={bot()} onChange={vi.fn(async () => null)} />);
    expect(await screen.findByText(/No se pudo hablar con el host de Daimon/)).toBeTruthy();
  });
});

describe("BotMailPicker: un bot de Outlook", () => {
  const OUTLOOK_BOT = bot({ name: "Outlook Keeper", mission: "Gestionar la cuenta de Outlook de la persona." });

  it("avisa que falta conectar Outlook y dónde, en vez de ofrecer el Gmail como si fuera su cuenta", async () => {
    host({ ...CON_CLIENTE, accounts: [LUCAS] });
    render(<BotMailPicker bot={OUTLOOK_BOT} onChange={vi.fn(async () => null)} />);


    expect(await screen.findByText(/no hay ninguna cuenta de Outlook conectada\. Conectala con el botón Conectar\s+Outlook en Cerebro → Conexiones → Correo/)).toBeTruthy();
    // La cuenta de otro proveedor sigue estando, por si se la quiere dar igual.
    expect(screen.getByRole("checkbox", { name: /lucas@example\.com/ })).toBeTruthy();
  });

  it("con una cuenta de Outlook conectada no avisa nada", async () => {
    host({ ...CON_CLIENTE, accounts: [{ email: "ana@outlook.com", status: "ok", connected_at: "ahora" }] });
    render(<BotMailPicker bot={OUTLOOK_BOT} onChange={vi.fn(async () => null)} />);

    await screen.findByRole("checkbox", { name: /ana@outlook\.com/ });

    expect(screen.queryByText(/ninguna cuenta de Outlook conectada/)).toBeNull();
    // Cada cuenta de la lista con el logo de su proveedor.
    expect(screen.getByRole("checkbox", { name: /ana@outlook\.com/ }).querySelector('[data-mail-logo="outlook"]')).not.toBeNull();
  });

  it("un bot que no habla de Outlook no lleva el aviso", async () => {
    host({ ...CON_CLIENTE, accounts: [LUCAS] });
    render(<BotMailPicker bot={bot()} onChange={vi.fn(async () => null)} />);

    await screen.findByRole("checkbox", { name: /lucas@example\.com/ });

    expect(screen.queryByText(/ninguna cuenta de Outlook conectada/)).toBeNull();
  });
});
