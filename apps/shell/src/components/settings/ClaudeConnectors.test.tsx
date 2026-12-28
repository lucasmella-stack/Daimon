// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

import { ClaudeConnectors } from "./ClaudeConnectors";

const { list, lend } = vi.hoisted(() => ({ list: vi.fn(), lend: vi.fn() }));
vi.mock("../../app/cliAgentsApi", () => ({ listClaudeConnectors: list, lendClaudeConnector: lend }));

const row = (name: string, enabled = false, missing: string[] = []) => ({
  id: `repo:${name}`,
  name,
  source: "repo",
  target: `${name}.example`,
  enabled,
  missing,
});

afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.clearAllMocks();
});

it("muestra los de la carpeta abierta en Código, apagados, y prende el que se toca", async () => {
  localStorage.setItem("daimon.workspace.scope", "/repos/auro");
  list.mockResolvedValue({ connectors: [row("auro-ci"), row("auro-erp", false, ["AURO_MCP_TOKEN"])] });
  lend.mockResolvedValue({ connectors: [row("auro-ci", true), row("auro-erp", false, ["AURO_MCP_TOKEN"])] });
  render(<ClaudeConnectors />);

  const ci = await screen.findByRole("switch", { name: "auro-ci" });
  expect(list).toHaveBeenCalledWith("/repos/auro");
  expect(ci.getAttribute("aria-checked")).toBe("false");
  // El destino a la vista: al prenderlo, la clave de la persona va ahí.
  expect(screen.getByText("auro-ci.example")).toBeTruthy();
  expect(screen.getByText("falta AURO_MCP_TOKEN")).toBeTruthy();

  fireEvent.click(ci);
  await waitFor(() => expect(screen.getByRole("switch", { name: "auro-ci" }).getAttribute("aria-checked")).toBe("true"));
  expect(lend).toHaveBeenCalledWith("repo:auro-ci", true, "/repos/auro");
});

it("sin ninguno, la sección no aparece", async () => {
  list.mockResolvedValue({ connectors: [] });
  const { container } = render(<ClaudeConnectors />);
  await act(async () => {
    await list.mock.results[0]?.value;
  });
  expect(container.textContent).toBe("");
});
