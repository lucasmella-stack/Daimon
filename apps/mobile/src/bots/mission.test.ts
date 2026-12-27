import { describe, expect, it } from "vitest";

import { tidyMission } from "@daimon/core";

describe("tidyMission", () => {
  it("deja la primera frase como resumen y cada una de las demás en su renglón, sin cambiar palabras", () => {
    const block = "Mantener LinkedIn al día. Revisá las invitaciones cada mañana. ¿Dudás? Preguntá antes de aceptar.";
    expect(tidyMission(block)).toBe("Mantener LinkedIn al día.\n\n- Revisá las invitaciones cada mañana.\n- ¿Dudás?\n- Preguntá antes de aceptar.");
    expect(tidyMission(block).replace(/\n+(- )?/g, " ")).toBe(block);
  });

  it("no toca una que ya tiene renglones, ni una corta", () => {
    expect(tidyMission("Cuidar las plantas.\n1. Regá. 2. Mirá la luz. 3. Avisá.")).toBe("Cuidar las plantas.\n1. Regá. 2. Mirá la luz. 3. Avisá.");
    expect(tidyMission("Cuidar las plantas. Avisá si falta agua.")).toBe("Cuidar las plantas. Avisá si falta agua.");
  });

  it("no corta en una abreviatura, un número ni una dirección", () => {
    const text = tidyMission("Leer daimon.soy y v2.5 a diario. Mirá p. ej. Notion o el Dr. Pérez. Avisá. Nada más.");
    expect(text.split("\n").filter(Boolean)).toEqual(["Leer daimon.soy y v2.5 a diario.", "- Mirá p. ej. Notion o el Dr. Pérez.", "- Avisá.", "- Nada más."]);
  });

  it("ordenar dos veces da lo mismo", () => {
    const once = tidyMission("Uno. Dos cosas. Tres cosas.");
    expect(tidyMission(once)).toBe(once);
  });
});
