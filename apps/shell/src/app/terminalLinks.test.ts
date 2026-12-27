// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";

const invoke = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({ invoke: (...args: unknown[]) => invoke(...args) }));

import { __resetNotifyForTests, resolveConfirm, useConfirm, useNotices } from "./notify";
import { openTerminalLink, terminalLinkHost } from "./terminalLinks";
import { renderHook } from "@testing-library/react";

const LOGIN = "https://claude.com/cai/oauth/authorize?code=true&client_id=abc&state=x_y-z";

afterEach(() => {
  __resetNotifyForTests();
  invoke.mockReset();
  delete (window as Window & { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__;
  vi.restoreAllMocks();
});

describe("enlaces de la Terminal", () => {
  it("sólo se abre https a un dominio, sin usuario adelante", () => {
    expect(terminalLinkHost(LOGIN)).toBe("claude.com");
    expect(terminalLinkHost("https://github.com/lucasmella-stack/Daimon/pull/600")).toBe("github.com");
    for (const uri of [
      "http://ejemplo.com/",
      "file:///etc/passwd",
      "javascript:alert(1)",
      "tauri://localhost/",
      "https://banco.com@malo.co/entrar",
      "https://usuario:clave@ejemplo.com/",
      "https://127.0.0.1:8180/v1/config",
      "https://localhost/",
      "https://localhost./",
      "https://app.localhost/",
      "https://APP.LocalHost./",
      "https://ejemplo.com/\u0085",
      "https://[::1]/",
      "https://ejemplo.com/\u001b[31m",
      "no es una dirección",
      "",
      `https://ejemplo.com/${"a".repeat(2048)}`,
    ]) {
      expect(terminalLinkHost(uri), uri).toBeNull();
    }
  });

  // 29/11: el inicio de sesión de Claude Code se abría adentro de la ventana de Daimon.
  it("pregunta mostrando el sitio y recién con el sí lo manda al navegador del sistema", async () => {
    (window as Window & { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__ = {};
    invoke.mockResolvedValue(undefined);
    const pending = renderHook(() => useConfirm());

    const opening = openTerminalLink(LOGIN);
    pending.rerender();
    expect(pending.result.current?.title).toBe("¿Abrir claude.com en el navegador?");
    expect(pending.result.current?.detail).toBe(LOGIN);
    expect(invoke).not.toHaveBeenCalled();
    resolveConfirm(true);
    await opening;
    expect(invoke).toHaveBeenCalledWith("open_terminal_link", { url: LOGIN });
  });

  it("con el no, no abre nada", async () => {
    (window as Window & { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__ = {};
    const opening = openTerminalLink(LOGIN);
    resolveConfirm(false);
    await opening;
    expect(invoke).not.toHaveBeenCalled();
  });

  it("un enlace que no es https no pregunta ni abre: avisa", async () => {
    const open = vi.spyOn(window, "open").mockReturnValue(null);
    const notices = renderHook(() => useNotices());
    await openTerminalLink("file:///etc/passwd");
    notices.rerender();
    expect(notices.result.current.map((n) => n.message).join(" ")).toContain("sólo direcciones https");
    expect(open).not.toHaveBeenCalled();
    expect(invoke).not.toHaveBeenCalled();
  });

  it("en el navegador (sin la app) abre una pestaña nueva sin dejarle la ventana", async () => {
    const open = vi.spyOn(window, "open").mockReturnValue({} as Window);
    const opening = openTerminalLink(LOGIN);
    resolveConfirm(true);
    await opening;
    expect(open).toHaveBeenCalledWith(LOGIN, "_blank", "noopener,noreferrer");
  });
});
