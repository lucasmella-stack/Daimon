// @vitest-environment jsdom
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { HablationxEvent } from "@daimon/core";

import { ComputerPanel } from "./ComputerPanel";
import { newPanelGoal } from "./panelGoal";
import type { HablationxChatClient } from "../../hooks/useHablationxChat";

function fakeClient() {
  let emit: (event: HablationxEvent) => void = () => {};
  const client: HablationxChatClient = {
    create: vi.fn(async () => ({ session_id: "hx_1", config: {} as never })),
    events: vi.fn(
      (_id: string, onEvent: (event: HablationxEvent) => void) =>
        new Promise<void>(() => {
          emit = onEvent;
        }),
    ),
    say: vi.fn(async () => ({ ok: true })),
    stop: vi.fn(async () => ({ stopped: true })),
    confirm: vi.fn(async () => ({ ok: true, accepted: true })),
    frame: vi.fn(async () => new Blob(["jpeg"], { type: "image/jpeg" })),
  };
  return { client, emit: (event: HablationxEvent) => emit(event) };
}

afterEach(cleanup);

describe("ComputerPanel", () => {
  it("sin pedido invita a escribir: no se queda en «Capturando la pantalla…»", () => {
    render(<ComputerPanel onClose={() => {}} client={fakeClient().client} />);
    expect(screen.getByText(/Escribile abajo/)).toBeTruthy();
    expect(screen.queryByText(/Capturando la pantalla/)).toBeNull();
  });

  it("el pedido del chat va a Hablationx y se ve la pantalla y lo que hace Daimon", async () => {
    URL.createObjectURL = vi.fn(() => "blob:cuadro");
    URL.revokeObjectURL = vi.fn();
    const fake = fakeClient();
    render(<ComputerPanel onClose={() => {}} client={fake.client} goal={newPanelGoal("buscá el clima", "computer")} />);
    await waitFor(() => expect(fake.client.say).toHaveBeenCalledWith("hx_1", "buscá el clima"));
    await waitFor(() => expect(screen.getByAltText("La pantalla que ve Daimon")).toBeTruthy());
    act(() => fake.emit({ kind: "said", text: "Abro el navegador." }));
    expect(screen.getByText("Abro el navegador.")).toBeTruthy();
  });

  it("Detener corta la sesión", async () => {
    const fake = fakeClient();
    render(<ComputerPanel onClose={() => {}} client={fake.client} goal={newPanelGoal("abrí el navegador", "computer")} />);
    const stop = await screen.findByTitle("Detener");
    await act(async () => stop.click());
    expect(fake.client.stop).toHaveBeenCalledWith("hx_1");
  });

  it("con la charla al lado, lo que dice Daimon va a la charla y no a un registro abajo (20/12)", async () => {
    const fake = fakeClient();
    const onLine = vi.fn();
    render(
      <ComputerPanel
        onClose={() => {}}
        client={fake.client}
        goal={newPanelGoal("buscá en internet", "computer")}
        onLine={onLine}
      />,
    );
    await waitFor(() => expect(fake.client.say).toHaveBeenCalled());
    act(() => fake.emit({ kind: "said", text: "¿Qué querés que busque en internet?" }));
    act(() => fake.emit({ kind: "said", text: "¿Qué querés que busque en internet?" }));
    expect(onLine).toHaveBeenCalledWith("daimon", "¿Qué querés que busque en internet?");
    expect(onLine.mock.calls.filter(([kind]) => kind === "daimon")).toHaveLength(2);
    // El pedido ya lo puso la charla: no se repite.
    expect(onLine).not.toHaveBeenCalledWith("user", expect.anything());
    expect(screen.queryByRole("log")).toBeNull();
  });

  it("la compu la maneja el modelo elegido en el chat (20/12)", async () => {
    const fake = fakeClient();
    render(
      <ComputerPanel
        onClose={() => {}}
        client={fake.client}
        goal={newPanelGoal("buscá el clima", "computer")}
        model="connection:groq/kimi-k2"
      />,
    );
    await waitFor(() =>
      expect(fake.client.create).toHaveBeenCalledWith(expect.objectContaining({ model: "connection:groq/kimi-k2" })),
    );
  });
});
