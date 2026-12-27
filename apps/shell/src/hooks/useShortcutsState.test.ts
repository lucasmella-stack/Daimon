import { describe, expect, it } from "vitest";

import { approvedKeys, keyLabel } from "./useShortcutsState";

describe("qué teclas se dibujan", () => {
  it("sólo las que el sistema aprobó, escritas como se leen", () => {
    expect(approvedKeys({ bound: [["talk", "Pulse <Alt>z"], ["toggle", "Pulse <Alt>c"]], failed: null })).toEqual({
      talk: "Alt+Z",
      write: null,
      toggle: "Alt+C",
      failed: null,
    });
  });

  it("ninguna si no se sabe; si el sistema no las aprobó, el motivo", () => {
    expect(approvedKeys(null)).toEqual({ talk: null, write: null, toggle: null, failed: null });
    expect(approvedKeys({ bound: [["talk", "Alt+Z"]], failed: "canceló" })).toEqual({
      talk: null,
      write: null,
      toggle: null,
      failed: "canceló",
    });
  });
});

describe("keyLabel", () => {
  it.each([
    ["Pulse <Alt>z", "Alt+Z"],
    ["Press <Control><Shift>F5", "Ctrl+Shift+F5"],
    ["<Super>d", "Super+D"],
    ["Alt+Z", "Alt+Z"],
    ["Pulse Alt+X", "Alt+X"],
  ])("%s → %s", (trigger, label) => {
    expect(keyLabel(trigger)).toBe(label);
  });
});
