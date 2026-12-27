// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";

import { approvalProblem, approvalSecret } from "./approvalSecret";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));

import { invoke } from "@tauri-apps/api/core";

const SIN_CLAVE = "No pude crear la clave de aprobación: mirá el log del host.";

afterEach(() => {
  vi.clearAllMocks();
  delete (window as Window & { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__;
});

function enTauri() {
  (window as Window & { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__ = {};
}

describe("approvalProblem", () => {
  it("si la clave no se puede leer, dice que no pudo crear la clave y que mire el log del host", async () => {
    enTauri();
    vi.mocked(invoke).mockRejectedValueOnce(new Error("No hay carpeta de configuración para la clave de aprobación."));

    expect(await approvalProblem()).toBe(SIN_CLAVE);
  });

  it("con la clave lista, no hay problema", async () => {
    enTauri();
    vi.mocked(invoke).mockResolvedValueOnce(undefined);

    expect(await approvalProblem()).toBeNull();
  });
});

describe("approvalSecret", () => {
  it("si no se puede leer la clave, el aprobar muestra el mismo texto, no el error crudo", async () => {
    enTauri();
    vi.mocked(invoke).mockRejectedValueOnce(new Error("permiso denegado"));

    await expect(approvalSecret()).rejects.toThrow(SIN_CLAVE);
  });
});
