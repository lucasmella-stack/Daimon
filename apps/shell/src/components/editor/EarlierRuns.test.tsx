// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AgentRunSummary } from "@daimon/core";

vi.mock("../../hooks/useRunSnapshot", () => ({
  useRunSnapshot: (run: AgentRunSummary) => ({
    tasks: [{ id: `${run.id}-t`, title: "Implementar", agentId: "native-coder", status: "completed", output: `respuesta de ${run.id}` }],
  }),
}));

import { EarlierRuns } from "./EarlierRuns";

afterEach(cleanup);

const run = (id: string, objective: string) =>
  ({ id, sessionId: "ses_1", objective, status: "completed", tasks: [] }) as unknown as AgentRunSummary;

describe("EarlierRuns: el hilo de la sesión (#19)", () => {
  it("cada pedido anterior con su respuesta, en orden", () => {
    render(<EarlierRuns runs={[run("run_1", "Agregá doble"), run("run_2", "Ahora un test")]} />);
    const text = document.body.textContent ?? "";
    expect(text.indexOf("Agregá doble")).toBeLessThan(text.indexOf("Ahora un test"));
    expect(screen.getByText("respuesta de run_1")).toBeTruthy();
    expect(screen.getByText("respuesta de run_2")).toBeTruthy();
  });
});
