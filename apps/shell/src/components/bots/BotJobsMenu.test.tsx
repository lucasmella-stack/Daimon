// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

import type { Bot, BotJob } from "../../app/botsApi";
import { BotJobsMenu } from "./BotJobsMenu";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const BOT = { id: "bot_1", name: "Ecobot", daily_wakeups: 48 } as Bot;
const JOB: BotJob = {
  id: "job_1",
  bot_id: "bot_1",
  kind: "reminder",
  text: "Regá el ficus",
  schedule: "0 9 * * *",
  repeat: "todos los días a las 09:00",
  tz: "Europe/Madrid",
  status: "active",
  next_run_at: "2026-10-16T07:00:00+00:00",
  next_label: "mañana, 09:00",
  last_run_at: null,
  failures: 0,
  last_error: "",
  created_at: "",
};

function host() {
  const calls: Array<{ method: string; path: string; body: unknown }> = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = new URL(String(input), "http://host.test").pathname;
      const method = init?.method ?? "GET";
      calls.push({ method, path, body: typeof init?.body === "string" ? JSON.parse(init.body) : undefined });
      if (method === "GET") return new Response(JSON.stringify([JOB]));
      if (method === "DELETE") return new Response(null, { status: 204 });
      return new Response(JSON.stringify({ ...JOB, status: "paused" }));
    }),
  );
  return calls;
}

describe("BotJobsMenu", () => {
  it("abre la lista con la próxima hora de cada una", async () => {
    host();
    render(<BotJobsMenu bot={BOT} onChangeCap={vi.fn()} onSchedule={vi.fn()} />);

    fireEvent.click(screen.getByRole("button", { name: "Programadas" }));

    await waitFor(() => expect(screen.getByText("Regá el ficus")).toBeTruthy());
    expect(screen.getByText(/todos los días a las 09:00 · mañana, 09:00/)).toBeTruthy();
  });

  it("pausar y quitar le hablan al host", async () => {
    const calls = host();
    render(<BotJobsMenu bot={BOT} onChangeCap={vi.fn()} onSchedule={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: "Programadas" }));
    await waitFor(() => expect(screen.getByText("Regá el ficus")).toBeTruthy());

    fireEvent.click(screen.getByRole("button", { name: "Pausar" }));
    await waitFor(() => expect(calls.some((c) => c.method === "PATCH")).toBe(true));
    expect(calls.find((c) => c.method === "PATCH")?.body).toEqual({ paused: true });

    fireEvent.click(screen.getByRole("button", { name: "Quitar" }));
    await waitFor(() => expect(calls.some((c) => c.method === "DELETE" && c.path.endsWith("/jobs/job_1"))).toBe(true));
  });

  it("el tope del día se guarda al salir del campo, y uno fuera de rango no viaja", async () => {
    host();
    const onChangeCap = vi.fn(async () => null);
    render(<BotJobsMenu bot={BOT} onChangeCap={onChangeCap} onSchedule={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: "Programadas" }));
    const field = await screen.findByLabelText(/Tope por día/);

    fireEvent.change(field, { target: { value: "0" } });
    fireEvent.blur(field);
    expect(onChangeCap).not.toHaveBeenCalled();
    expect(screen.getByRole("alert").textContent).toContain("1 a 1440");

    fireEvent.change(field, { target: { value: "12" } });
    fireEvent.blur(field);
    await waitFor(() => expect(onChangeCap).toHaveBeenCalledWith(12));
  });

  it("con el «+» se escribe una nueva, que va a la charla del bot", async () => {
    host();
    const onSchedule = vi.fn();
    render(<BotJobsMenu bot={BOT} onChangeCap={vi.fn()} onSchedule={onSchedule} />);
    fireEvent.click(screen.getByRole("button", { name: "Programadas" }));
    fireEvent.click(await screen.findByRole("button", { name: "Programar una nueva" }));
    const caja = screen.getByLabelText("Qué programar");
    fireEvent.keyDown(caja, { key: "Enter" });
    expect(onSchedule).not.toHaveBeenCalled();
    // El tilde aparece recién cuando hay algo escrito.
    expect(screen.queryByRole("button", { name: "Programar" })).toBeNull();
    fireEvent.change(caja, { target: { value: " los lunes a las 9, regá " } });
    fireEvent.click(screen.getByRole("button", { name: "Programar" }));
    expect(onSchedule).toHaveBeenCalledWith("los lunes a las 9, regá");
  });
});
