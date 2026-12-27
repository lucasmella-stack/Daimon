import { describe, expect, it } from "vitest";

import { parseAgentInputCommand } from "./EditorPanel";

describe("parseAgentInputCommand", () => {
  it("recognizes only exact editor control commands", () => {
    expect(parseAgentInputCommand(" /STATUS ")).toEqual({ name: "status", argument: "" });
    expect(parseAgentInputCommand("/approve apr_1")).toEqual({
      name: "approve",
      argument: "apr_1",
    });
    expect(parseAgentInputCommand("/diff")).toEqual({ name: "diff", argument: "" });
    expect(parseAgentInputCommand("/finish cambio seguro")).toEqual({
      name: "finish",
      argument: "cambio seguro",
    });
    expect(parseAgentInputCommand("/artifact")).toBeNull();
    expect(parseAgentInputCommand("/cancel ahora")).toBeNull();
    expect(parseAgentInputCommand("/spore analizar")).toBeNull();
    expect(parseAgentInputCommand("Implementar /status endpoint")).toBeNull();
  });
});
