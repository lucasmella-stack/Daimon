import { describe, expect, it } from "vitest";

import { chosenSourceId, optionVerdict, outlineRows, studyPlaceholder, StudyRequests } from "./study";

const sources = [
  { id: "a", original_name: "apunte.pdf" },
  { id: "b", original_name: "guia.md" },
];

describe("el documento elegido en Estudio", () => {
  it("se queda con el elegido mientras siga en el proyecto", () => {
    expect(chosenSourceId(sources, "b")).toBe("b");
  });

  it("si se quitó o no había ninguno elegido, pasa al primero", () => {
    expect(chosenSourceId(sources, "z")).toBe("a");
    expect(chosenSourceId(sources, "")).toBe("a");
  });

  it("sin documentos no hay elegido", () => {
    expect(chosenSourceId([], "a")).toBe("");
  });
});

describe("lo que dice el cuadro de Estudio", () => {
  it("nombra qué se arma y de qué documento, corto: en el teléfono no entra más de un renglón", () => {
    expect(studyPlaceholder("quiz", "apunte.pdf")).toBe("Cuestionario de apunte.pdf");
    expect(studyPlaceholder("summary", "guia.md")).toBe("Resumen de guia.md");
  });

  it("sin documento pide agregar uno", () => {
    expect(studyPlaceholder("outline", undefined)).toBe("Agregá documentos para estudiar");
  });
});

describe("una opción del cuestionario", () => {
  it("antes de contestar no dice nada", () => {
    expect(optionVerdict(null, 0, 0)).toBeNull();
  });

  it("al contestar marca la correcta, aunque se haya elegido otra", () => {
    expect(optionVerdict(2, 1, 1)).toBe("right");
    expect(optionVerdict(1, 1, 1)).toBe("right");
  });

  it("marca como errada sólo la elegida que no era", () => {
    expect(optionVerdict(2, 2, 1)).toBe("wrong");
    expect(optionVerdict(2, 3, 1)).toBeNull();
  });
});

describe("el esquema en renglones", () => {
  it("cada título lleva su profundidad, en el orden en que se lee", () => {
    const rows = outlineRows([
      {
        title: "Uno",
        children: [{ title: "Uno a", children: [{ title: "Uno a i", children: [] }] }],
      },
      { title: "Dos", children: [] },
    ]);
    expect(rows).toEqual([
      { title: "Uno", depth: 0 },
      { title: "Uno a", depth: 1 },
      { title: "Uno a i", depth: 2 },
      { title: "Dos", depth: 0 },
    ]);
  });
});

describe("los pedidos de Estudio", () => {
  it("el último pedido sigue vigente", () => {
    const requests = new StudyRequests();
    const mine = requests.start();
    expect(requests.current(mine)).toBe(true);
  });

  it("un pedido viejo deja de valer cuando sale otro o se descarta todo", () => {
    const requests = new StudyRequests();
    const first = requests.start();
    const second = requests.start();
    expect(requests.current(first)).toBe(false);
    expect(requests.current(second)).toBe(true);
    requests.drop();
    expect(requests.current(second)).toBe(false);
  });
});
