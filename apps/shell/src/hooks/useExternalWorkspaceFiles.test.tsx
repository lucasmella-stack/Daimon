// @vitest-environment jsdom
import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../app/http", () => ({ fetchJson: vi.fn() }));

import { fetchJson } from "../app/http";
import { isAbsoluteWorkspace, useExternalWorkspaceFiles, workspaceLabelFor } from "./useExternalWorkspaceFiles";

beforeEach(() => vi.mocked(fetchJson).mockReset());

describe("useExternalWorkspaceFiles: el Editor sobre una carpeta de afuera del repo", () => {
  it("lista, lee y guarda contra /v1/workspace con la carpeta como raíz", async () => {
    vi.mocked(fetchJson).mockResolvedValueOnce([{ name: "precios.py", path: "precios.py", isDir: false }]);
    const { result } = renderHook(() => useExternalWorkspaceFiles("/home/ana/tienda"));
    await waitFor(() => expect(result.current.files).toHaveLength(1));
    expect(vi.mocked(fetchJson).mock.calls[0]?.[0]).toMatch(/\/v1\/workspace\/files\?root=%2Fhome%2Fana%2Ftienda$/);

    vi.mocked(fetchJson).mockResolvedValueOnce({ content: "IVA = 0.21\n" });
    await expect(result.current.readFile("precios.py")).resolves.toBe("IVA = 0.21\n");
    expect(vi.mocked(fetchJson).mock.calls[1]?.[0]).toMatch(/\/v1\/workspace\/read\?root=%2Fhome%2Fana%2Ftienda&path=precios\.py$/);

    vi.mocked(fetchJson).mockResolvedValueOnce({ ok: true });
    await act(async () => result.current.writeFile("precios.py", "IVA = 0.1\n"));
    const [url, init] = vi.mocked(fetchJson).mock.calls[2] ?? [];
    expect(url).toMatch(/\/v1\/workspace\/write$/);
    expect(JSON.parse(String(init?.body))).toEqual({ root: "/home/ana/tienda", path: "precios.py", content: "IVA = 0.1\n" });
  });

  it("sin carpeta de afuera no le pide nada al host", () => {
    renderHook(() => useExternalWorkspaceFiles(null));
    expect(fetchJson).not.toHaveBeenCalled();
  });
});

describe("la carpeta de la sesión, con su nombre", () => {
  it("una ruta absoluta es una carpeta de afuera; una relativa es del repo", () => {
    expect(isAbsoluteWorkspace("/home/ana/tienda")).toBe(true);
    expect(isAbsoluteWorkspace("C:\\\\Users\\\\lucas\\\\tienda")).toBe(true);
    expect(isAbsoluteWorkspace("repos/mi-app")).toBe(false);
    expect(isAbsoluteWorkspace("")).toBe(false);
  });

  it("el Entorno dice el nombre real, no «daimon» (16/11: una sesión de tienda decía daimon)", () => {
    const choices = [{ id: "", label: "daimon" }, { id: "repos/app", label: "app" }];
    expect(workspaceLabelFor("/home/ana/Documentos/tienda", choices)).toBe("tienda");
    expect(workspaceLabelFor("repos/app", choices)).toBe("app");
    expect(workspaceLabelFor("", choices)).toBe("daimon");
  });
});
