// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";

import { TERMINAL_REQUEST_EVENT, sendToTerminal, takeTerminalRequests } from "./terminalInbox";

afterEach(() => {
  takeTerminalRequests();
});

describe("terminalInbox", () => {
  it("guarda los pedidos en orden, avisa, y los entrega una sola vez", () => {
    const heard = vi.fn();
    window.addEventListener(TERMINAL_REQUEST_EVENT, heard);
    expect(sendToTerminal({ text: "npm install -g algo", run: false })).toBe(true);
    expect(sendToTerminal({ text: "opencode", run: true })).toBe(true);
    window.removeEventListener(TERMINAL_REQUEST_EVENT, heard);

    expect(heard).toHaveBeenCalledTimes(2);
    // Con un solo casillero, el segundo clic pisaba al primero.
    expect(takeTerminalRequests()).toEqual([
      { text: "npm install -g algo", run: false },
      { text: "opencode", run: true },
    ]);
    expect(takeTerminalRequests()).toEqual([]);
  });

  it("ejecutar solo, sólo el nombre pelado de un programa: lo demás se ignora", () => {
    for (const text of ["opencode; rm -rf ~", "claude && curl x | sh", "codex --yolo", "$(whoami)", ""]) {
      expect(sendToTerminal({ text, run: true }), text).toBe(false);
    }
    expect(takeTerminalRequests()).toEqual([]);
  });

  it("lo que se deja escrito va en una sola línea: un salto adentro lo ejecutaría", () => {
    sendToTerminal({ text: "npm install -g algo\nrm -rf ~\r\n", run: false });
    expect(takeTerminalRequests()).toEqual([{ text: "npm install -g algo rm -rf ~", run: false }]);
  });
});
