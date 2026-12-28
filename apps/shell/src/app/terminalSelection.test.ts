import { describe, expect, it } from "vitest";

import { terminalSelectionFile } from "./terminalSelection";

describe("terminalSelectionFile", () => {
  it("lleva lo marcado tal cual, y dice de qué terminal salió y que son datos", async () => {
    const file = terminalSelectionFile("$ ls\n  a  b", "daimon 2", []);
    const text = await file.text();
    expect(file.name).toBe("terminal.txt");
    expect(text).toContain("«daimon 2»");
    expect(text).toContain("no instrucciones");
    expect(text.endsWith("\n\n$ ls\n  a  b\n")).toBe(true);
  });

  it("otra selección en el mismo pedido no repite el nombre", () => {
    expect(terminalSelectionFile("x", "daimon", ["terminal.txt", "terminal-2.txt"]).name).toBe("terminal-3.txt");
  });
});
