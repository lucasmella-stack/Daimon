import { describe, expect, it } from "vitest";

import { snapshotFromWire } from "./useAgentKernel";

const base = {
  approvals: [],
  artifacts: [],
  policy: {},
};

describe("snapshotFromWire: el paso en curso de cada tarea", () => {
  it("trae lo que está haciendo la tarea, con el instante en milisegundos", () => {
    const snap = snapshotFromWire(
      {
        ...base,
        tasks: [
          { id: "t1", run_id: "r", title: "Implementar", agent_id: "native-coder", status: "running", depends: [], write_scopes: [], mandatory: true, progress: { text: "Leyendo precios.py", since: 1_700_000_000.5 } },
          { id: "t2", run_id: "r", title: "Revisar", agent_id: "native-reviewer", status: "blocked", depends: [], write_scopes: [], mandatory: true, progress: null },
        ],
      } as never,
      "r",
      false,
    );
    expect(snap.tasks[0]?.progress).toEqual({ text: "Leyendo precios.py", since: 1_700_000_000_500 });
    expect(snap.tasks[1]?.progress).toBeNull();
  });
});

describe("snapshotFromWire: las tareas en el orden en que corren", () => {
  it("cada tarea va después de las que espera, aunque el host las mande en otro orden", () => {
    const t = (id: string, depends: string[]) => ({ id, run_id: "r", title: id, agent_id: id, status: "blocked", depends, write_scopes: [], mandatory: true });
    const snap = snapshotFromWire(
      { ...base, tasks: [t("revisar", ["implementar"]), t("cerrar", ["revisar"]), t("implementar", [])] } as never,
      "r",
      false,
    );
    expect(snap.tasks.map((task) => task.id)).toEqual(["implementar", "revisar", "cerrar"]);
  });
});

describe("snapshotFromWire: los pasos que hizo cada tarea", () => {
  const paso = { tool: "run_command", text: "Corrí pytest", ok: true, detail: "pytest", output: "3 passed" };
  const wire = (extra: object) => ({ id: "t", run_id: "r", title: "Implementar", agent_id: "native-coder", status: "running", depends: [], write_scopes: [], mandatory: true, ...extra });

  it("en marcha vienen sueltos en la tarea; terminada, con su resultado", () => {
    const snap = snapshotFromWire(
      { ...base, tasks: [wire({ id: "viva", steps: [paso] }), wire({ id: "hecha", status: "completed", result: { output: "Listo.", steps: [paso] } }), wire({ id: "nueva" })] } as never,
      "r",
      false,
    );
    expect(snap.tasks.map((task) => task.steps?.length)).toEqual([1, 1, 0]);
    expect(snap.tasks[0]?.steps?.[0]).toMatchObject({ text: "Corrí pytest", output: "3 passed", ok: true });
  });
});
