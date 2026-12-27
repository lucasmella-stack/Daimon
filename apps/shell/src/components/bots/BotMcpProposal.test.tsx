// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

import type { MailProposal } from "../../app/botsApi";
import { approvalProblem } from "../../app/approvalSecret";
import { BotMailProposal } from "./BotMailProposal";

vi.mock("../../app/approvalSecret", () => ({ approvalProblem: vi.fn() }));
vi.mock("../../app/remote", () => ({ getBackendHost: vi.fn(() => "") }));

function accion(over: Partial<MailProposal> = {}): MailProposal {
  return {
    id: "prop_9",
    thread_id: "bot_1",
    kind: "mcp",
    account: "",
    to: "",
    cc: [],
    subject: "",
    body: "",
    responder_a: null,
    reply_subject: null,
    status: "pending",
    detail: "",
    expires_at: "2099-01-01T00:00:00+00:00",
    payload_hash: "c".repeat(64),
    created_at: "2026-11-26T10:00:00+00:00",
    server_label: "Notion",
    tool: "crear_pagina",
    tool_description: "Crea una página nueva.",
    args: { titulo: "Plan de la semana", padre: "p-1" },
    result: "",
    ...over,
  };
}

function montar(proposal: MailProposal) {
  vi.mocked(approvalProblem).mockResolvedValue(null);
  const onApprove = vi.fn(async () => ({ error: null, reintentable: true }));
  const onDiscard = vi.fn(async () => null);
  render(<BotMailProposal proposal={proposal} onApprove={onApprove} onDiscard={onDiscard} onRefresh={vi.fn(async () => true)} />);
  return { onApprove, onDiscard };
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("Acción MCP propuesta", () => {
  it("muestra qué herramienta, en qué servicio y con qué argumentos, y Aprobar manda la huella", async () => {
    const { onApprove } = montar(accion());
    expect(screen.getByText("Quiere usar una herramienta de Notion")).toBeTruthy();
    expect(screen.getByTestId("propuesta-herramienta").textContent).toBe("crear_pagina");
    expect(screen.getByText("Crea una página nueva.")).toBeTruthy();
    expect(JSON.parse(screen.getByTestId("propuesta-argumentos").textContent!)).toEqual({ titulo: "Plan de la semana", padre: "p-1" });
    expect(screen.queryByTestId("propuesta-para")).toBeNull();
    const aprobar = screen.getByRole("button", { name: "Aprobar" }) as HTMLButtonElement;
    await waitFor(() => expect(aprobar.disabled).toBe(false));
    fireEvent.click(aprobar);
    await waitFor(() => expect(onApprove).toHaveBeenCalledWith(expect.objectContaining({ id: "prop_9", payload_hash: "c".repeat(64) })));
  });

  // Lucas, 12/12: una lectura que no prendió en su lista se propone; la tarjeta dice dónde prenderla.
  it("una lectura propuesta dice dónde dejarla correr sola", () => {
    montar(accion({ read: true }));
    expect(screen.getByTestId("propuesta-lectura").textContent).toBe(
      "Es una lectura de Notion. Si querés que corra sin preguntarte, prendela en Cerebro → Conexiones → Notion.",
    );
  });

  it("una propuesta común no lo dice", () => {
    montar(accion());
    expect(screen.queryByTestId("propuesta-lectura")).toBeNull();
  });

  it("hecha, muestra lo que devolvió el servicio", () => {
    montar(accion({ status: "done", result: "página creada: p-77" }));
    expect(screen.getByRole("status").textContent).toBe("Hecho.");
    expect(screen.getByTestId("propuesta-resultado").textContent).toBe("página creada: p-77");
    expect(screen.queryByRole("button", { name: "Aprobar" })).toBeNull();
  });

  it("sin la clave de esta ventana no se puede aprobar", async () => {
    vi.mocked(approvalProblem).mockResolvedValue("Esto sólo se aprueba desde la ventana de Daimon.");
    render(<BotMailProposal proposal={accion()} onApprove={vi.fn()} onDiscard={vi.fn()} onRefresh={vi.fn(async () => true)} />);
    expect(await screen.findByText("Esto sólo se aprueba desde la ventana de Daimon.")).toBeTruthy();
    expect((screen.getByRole("button", { name: "Aprobar" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("descartada dice por qué si el host lo sabe", () => {
    montar(accion({ status: "discarded", detail: "ese servicio no está habilitado para este bot" }));
    expect(screen.getByText("Descartada.")).toBeTruthy();
    expect(screen.getByText("ese servicio no está habilitado para este bot")).toBeTruthy();
  });

  it("fallida o incierta lo dice con sus palabras", () => {
    montar(accion({ status: "outcome_unknown" }));
    expect(screen.getByRole("status").textContent).toContain("No sé si se hizo");
  });
});
