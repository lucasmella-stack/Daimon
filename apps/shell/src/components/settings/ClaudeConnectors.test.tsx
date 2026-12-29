// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

import { ClaudeConnectors } from "./ClaudeConnectors";

const { list, lend, setTool } = vi.hoisted(() => ({ list: vi.fn(), lend: vi.fn(), setTool: vi.fn() }));
vi.mock("../../app/cliAgentsApi", () => ({ listClaudeConnectors: list, lendClaudeConnector: lend, setClaudeConnectorTool: setTool }));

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
  localStorage.setItem("daimon.workspace.scope", "/repos/empresa");
  list.mockResolvedValue({ connectors: [row("empresa-ci"), row("empresa-erp", false, ["EMPRESA_MCP_TOKEN"])] });
  lend.mockResolvedValue({ connectors: [row("empresa-ci", true), row("empresa-erp", false, ["EMPRESA_MCP_TOKEN"])] });
  render(<ClaudeConnectors />);

  const ci = await screen.findByRole("switch", { name: "empresa-ci" });
  expect(list).toHaveBeenCalledWith("/repos/empresa");
  expect(ci.getAttribute("aria-checked")).toBe("false");
  // El destino a la vista: al prenderlo, la clave de la persona va ahí.
  expect(screen.getByText("empresa-ci.example")).toBeTruthy();
  expect(screen.getByText("falta EMPRESA_MCP_TOKEN")).toBeTruthy();

  fireEvent.click(ci);
  await waitFor(() => expect(screen.getByRole("switch", { name: "empresa-ci" }).getAttribute("aria-checked")).toBe("true"));
  expect(lend).toHaveBeenCalledWith("repo:empresa-ci", true, "/repos/empresa");
});

it("sin ninguno, la sección no aparece", async () => {
  list.mockResolvedValue({ connectors: [] });
  const { container } = render(<ClaudeConnectors />);
  await act(async () => {
    await list.mock.results[0]?.value;
  });
  expect(container.textContent).toBe("");
});

it("prendido, muestra sus herramientas; la que cambia algo lo dice y se prende aparte", async () => {
  const tools = [
    { name: "buscar", reads: true, enabled: true },
    { name: "borrar", reads: false, enabled: false },
  ];
  list.mockResolvedValue({ connectors: [{ ...row("empresa-ci", true), tools }] });
  setTool.mockResolvedValue({ connectors: [{ ...row("empresa-ci", true), tools: [tools[0], { ...tools[1], enabled: true }] }] });
  render(<ClaudeConnectors />);

  const toggle = await screen.findByRole("button", { name: "Herramientas de empresa-ci" });
  expect(toggle.textContent).toBe("1 de 2 herramientas");
  expect(screen.queryByRole("switch", { name: "buscar" })).toBeNull();
  fireEvent.click(toggle);
  expect(screen.getByRole("switch", { name: "buscar" }).getAttribute("aria-checked")).toBe("true");
  fireEvent.click(screen.getByRole("switch", { name: "borrar, cambia algo" }));
  await waitFor(() => expect(toggle.textContent).toBe("2 de 2 herramientas"));
  expect(setTool).toHaveBeenCalledWith("repo:empresa-ci", "borrar", true, "");
});

it("al que le falta algo no se lo puede prender", async () => {
  list.mockResolvedValue({ connectors: [row("context7", false, ["instalar el plugin en Claude Code"])] });
  render(<ClaudeConnectors />);
  expect(((await screen.findByRole("switch", { name: "context7" })) as HTMLButtonElement).disabled).toBe(true);
  expect(screen.getByText("falta instalar el plugin en Claude Code")).toBeTruthy();
});

it("mientras se prende se ve que está en eso, y si falla dice por qué", async () => {
  list.mockResolvedValue({ connectors: [row("shadcn"), row("empresa-ci")] });
  let fail: (cause: Error) => void = () => undefined;
  lend.mockReturnValue(new Promise((_, reject) => (fail = reject)));
  render(<ClaudeConnectors />);

  fireEvent.click(await screen.findByRole("switch", { name: "shadcn" }));
  expect((await screen.findAllByRole("status")).map((item) => item.textContent)).toEqual(["Prendiendo shadcn"]);
  await act(async () => fail(new Error("shadcn tardó demasiado.")));
  expect(screen.queryByRole("status")).toBeNull();
  expect(screen.getByRole("switch", { name: "shadcn" }).getAttribute("aria-checked")).toBe("false");
});

it("prender uno que tarda no traba a los demás", async () => {
  list.mockResolvedValue({ connectors: [row("shadcn"), row("empresa-ci")] });
  let finish: (saved: { connectors: unknown[] }) => void = () => undefined;
  lend.mockReturnValueOnce(new Promise((resolve) => (finish = resolve)));
  render(<ClaudeConnectors />);
  const toggle = (name: string) => screen.getByRole("switch", { name }) as HTMLButtonElement;

  fireEvent.click(await screen.findByRole("switch", { name: "shadcn" }));
  expect([toggle("shadcn").disabled, toggle("empresa-ci").disabled]).toEqual([true, false]);
  // La respuesta trae la lista entera: la de uno no pisa lo que se tocó mientras tanto en otro.
  lend.mockResolvedValueOnce({ connectors: [row("shadcn"), row("empresa-ci", true)] });
  fireEvent.click(toggle("empresa-ci"));
  await waitFor(() => expect(toggle("empresa-ci").getAttribute("aria-checked")).toBe("true"));
  expect(toggle("shadcn").disabled).toBe(true);
  await act(async () => finish({ connectors: [row("shadcn", true), row("empresa-ci")] }));
  expect(["shadcn", "empresa-ci"].map((name) => toggle(name).getAttribute("aria-checked"))).toEqual(["true", "true"]);
  expect(toggle("shadcn").disabled).toBe(false);
});
