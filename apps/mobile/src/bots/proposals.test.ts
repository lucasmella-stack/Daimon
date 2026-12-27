import { describe, expect, it } from "vitest";

import type { MailProposal } from "@daimon/core";
import {
  isBadProposalStatus,
  proposalArgs,
  proposalExpired,
  proposalReadText,
  proposalStatusText,
  proposalTitle,
  shownProposalStatus,
} from "@daimon/core";

const base: MailProposal = {
  id: "p1",
  thread_id: "t1",
  kind: "new",
  account: "yo@gmail.com",
  to: "vos@gmail.com",
  cc: [],
  subject: "Hola",
  body: "Cuerpo",
  responder_a: null,
  reply_subject: null,
  status: "pending",
  detail: "",
  expires_at: "2026-11-29T12:00:00Z",
  payload_hash: "h",
  created_at: "2026-11-29T11:00:00Z",
};
const NOON = Date.parse("2026-11-29T12:00:00Z");

describe("las propuestas de un bot, iguales en el escritorio y el teléfono", () => {
  it("el titular dice qué quiere hacer", () => {
    expect(proposalTitle(base)).toBe("Quiere mandar un correo nuevo");
    expect(proposalTitle({ ...base, kind: "reply", reply_subject: "Factura" })).toBe("Quiere contestar: Factura");
    expect(proposalTitle({ ...base, kind: "reply" })).toBe("Quiere contestar un correo");
    expect(proposalTitle({ ...base, kind: "draft" })).toBe("Quiere mandar este borrador");
    expect(proposalTitle({ ...base, kind: "mcp", server_label: "Notion" })).toBe("Quiere usar una herramienta de Notion");
  });

  it("un correo y una acción MCP dicen su estado con sus palabras", () => {
    expect(proposalStatusText(base, "done")).toBe("Enviado.");
    expect(proposalStatusText({ ...base, kind: "mcp" }, "done")).toBe("Hecho.");
    expect(proposalStatusText(base, "outcome_unknown")).toMatch(/Enviados/);
    expect(proposalStatusText({ ...base, kind: "mcp" }, "outcome_unknown")).toMatch(/servicio/);
  });

  it("una pendiente pasa a vencida justo al llegar su hora, aunque el host no lo haya dicho", () => {
    expect(shownProposalStatus(base, NOON - 1)).toBe("pending");
    expect(shownProposalStatus(base, NOON)).toBe("expired");
    expect(shownProposalStatus({ ...base, status: "done" }, NOON + 1)).toBe("done");
    expect(proposalExpired(null, NOON)).toBe(false);
    expect(proposalExpired("no es una fecha", NOON)).toBe(false);
  });

  it("los problemas son fallar, no saber y vencer", () => {
    expect(["failed", "outcome_unknown", "expired"].every((s) => isBadProposalStatus(s as never))).toBe(true);
    expect(isBadProposalStatus("done")).toBe(false);
    expect(isBadProposalStatus("pending")).toBe(false);
  });

  it("los argumentos de una acción MCP se muestran enteros", () => {
    expect(proposalArgs({ ...base, kind: "mcp", args: { page: "Ideas", text: "hola" } })).toBe('{\n  "page": "Ideas",\n  "text": "hola"\n}');
    expect(proposalArgs(base)).toBe("{}");
  });

  // Lucas, 12/12: aprobar una lectura no la deja suelta; corre sola sólo si la prende en Conexiones.
  it("una lectura propuesta dice dónde dejarla correr sola, y sólo entonces", () => {
    const mcp: MailProposal = { ...base, kind: "mcp", server_label: "Notion" };
    const texto = "Es una lectura de Notion. Si querés que corra sin preguntarte, prendela en Cerebro → Conexiones → Notion.";
    expect(proposalReadText({ ...mcp, read: true })).toBe(texto);
    // Lo propuesto con un host anterior llega como `first_read`.
    expect(proposalReadText({ ...mcp, first_read: true })).toBe(texto);
    expect(proposalReadText(mcp)).toBeNull();
    expect(proposalReadText({ ...base, read: true })).toBeNull();
  });
});
