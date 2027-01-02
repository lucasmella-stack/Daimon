// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { logger } from "../app/logger";
import { approvedKeys, keyLabel, useShortcutsState } from "./useShortcutsState";

const invoke = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", () => ({ invoke, isTauri: () => true }));

describe("useShortcutsState: lo que falla queda en el registro", () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    Reflect.deleteProperty(window, "__TAURI_INTERNALS__");
  });

  it("no poder preguntar, y un aviso que no se entiende", async () => {
    Object.defineProperty(window, "__TAURI_INTERNALS__", { value: {}, configurable: true });
    const warn = vi.spyOn(logger, "warn").mockImplementation(() => {});
    const cause = new Error("sin permiso");
    invoke.mockRejectedValue(cause);
    renderHook(() => useShortcutsState());
    await waitFor(() => expect(warn).toHaveBeenCalledWith(expect.any(String), cause));
    act(() => void window.dispatchEvent(new CustomEvent("daimon-shortcuts-state", { detail: "{roto" })));
    expect(warn).toHaveBeenCalledTimes(2);
  });
});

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
