// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

import { CodeAgentPanel } from "./CodeAgentPanel";
import { newPanelGoal } from "./panelGoal";

const fetchMock = vi.fn();
beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const answers = (steps: unknown[]) => fetchMock.mockResolvedValueOnce(Response.json({ steps }));
const sent = (call: number) => JSON.parse((fetchMock.mock.calls[call] as [string, { body: string }])[1].body) as Record<string, unknown>;
const ask = () => render(<CodeAgentPanel onClose={vi.fn()} goal={newPanelGoal("limpiá build", "code")} />);

it("«Permitir y seguir» aprueba sólo la acción que se mostró, no la tarea entera", async () => {
  const waiting = [
    { action: "read_file", path: "a.ts", observation: "…" },
    { action: "run", command: "git clean build", needs_confirm: true },
  ];
  answers(waiting);
  ask();
  answers([]);

  fireEvent.click(await screen.findByText("Permitir y seguir"));

  await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
  expect(sent(1)).toMatchObject({ task: "limpiá build", approved: waiting });
  expect(sent(1).allow_edits).toBeUndefined();
});

it("si el host falla lo dice, en vez de quedar como si no se hubiera pedido nada", async () => {
  fetchMock.mockResolvedValueOnce(new Response("", { status: 500 }));
  ask();
  expect(await screen.findByRole("alert")).toBeTruthy();
});

it("si no hay conexión lo dice", async () => {
  fetchMock.mockRejectedValueOnce(new TypeError("Failed to fetch"));
  ask();
  expect(await screen.findByRole("alert")).toBeTruthy();
});

it("un paso que falló muestra el motivo", async () => {
  answers([{ action: "error", error: "LLM: conexión rechazada" }]);
  ask();
  expect(await screen.findByText(/conexión rechazada/)).toBeTruthy();
});

it("si falla justo al permitir, la acción sigue ahí para volver a intentarlo", async () => {
  answers([{ action: "run", command: "git clean build", needs_confirm: true }]);
  ask();
  fetchMock.mockRejectedValueOnce(new TypeError("Failed to fetch"));

  fireEvent.click(await screen.findByText("Permitir y seguir"));

  expect((await screen.findByRole("alert")).textContent).toContain("Puede que la acción sí se haya hecho");
  expect(screen.getByText("Permitir y seguir")).toBeTruthy();
});

it("si no se pudo detener dice eso, no que el pedido falló, y se borra al volver a probar", async () => {
  fetchMock.mockReturnValueOnce(new Promise(() => {}));
  ask();
  fetchMock.mockResolvedValueOnce(new Response("", { status: 500 }));
  fireEvent.click(await screen.findByTitle("Detener"));
  const text = (await screen.findByRole("alert")).textContent;
  expect(text).toContain("No se pudo detener");
  expect(text).not.toContain("No pude trabajar");

  fetchMock.mockResolvedValueOnce(Response.json({}));
  fireEvent.click(screen.getByTitle("Detener"));
  await vi.waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
});
