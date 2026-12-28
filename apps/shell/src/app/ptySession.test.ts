// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { PtySession, terminalTheme, type PtyTerminal } from "./ptySession";

class FakeSocket {
  static OPEN = 1;
  readyState = 1;
  binaryType = "blob";
  sent: string[] = [];
  closed = false;
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onerror: (() => void) | null = null;
  onclose: (() => void) | null = null;
  send(data: string) {
    this.sent.push(data);
  }
  close() {
    this.closed = true;
  }
}

function fakeTerminal() {
  const listeners: { selection?: () => void; data?: (data: string) => void; resize?: (size: { cols: number; rows: number }) => void } = {};
  const term = {
    cols: 100,
    rows: 30,
    options: {},
    open: vi.fn(),
    write: vi.fn(),
    clear: vi.fn(),
    dispose: vi.fn(),
    focus: vi.fn(),
    getSelection: vi.fn(() => ""),
    clearSelection: vi.fn(),
    onSelectionChange: (listener: () => void) => { listeners.selection = listener; },
    onData: (listener: (data: string) => void) => { listeners.data = listener; },
    onResize: (listener: (size: { cols: number; rows: number }) => void) => { listeners.resize = listener; },
    attachCustomKeyEventHandler: vi.fn(),
    fit: vi.fn(),
    contents: vi.fn(() => ""),
  };
  return { term: term as unknown as PtyTerminal & typeof term, listeners };
}

function setup() {
  const { term, listeners } = fakeTerminal();
  const sockets: FakeSocket[] = [];
  const openedIn: string[] = [];
  const openedAt: { cols: number; rows: number }[] = [];
  const session = new PtySession({
    loadTerminal: async () => term,
    openSocket: (cwd, size) => {
      openedIn.push(cwd);
      openedAt.push(size);
      const socket = new FakeSocket();
      sockets.push(socket);
      return socket as unknown as WebSocket;
    },
  });
  const parent = document.createElement("div");
  document.body.appendChild(parent);
  return { session, term, listeners, sockets, parent, openedIn, openedAt };
}

const settle = () => vi.advanceTimersByTimeAsync(0);

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("WebSocket", FakeSocket);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  document.body.replaceChildren();
});

describe("PtySession", () => {
  it("avisa cuando cambia lo marcado y lo da sin renglones vacíos en los bordes", async () => {
    const { session, term, listeners, parent } = setup();
    const heard = vi.fn();
    const stop = session.onSelection(heard);
    expect(session.selection()).toBe("");
    session.attach(parent, "");
    await settle();
    term.getSelection.mockReturnValue("  \n\n  total 4\n    a.txt   \n\n");
    listeners.selection?.();
    expect(heard).toHaveBeenCalledTimes(1);
    // La sangría del primer renglón es parte de lo marcado.
    expect(session.selection()).toBe("  total 4\n    a.txt");
    session.clearSelection();
    expect(term.clearSelection).toHaveBeenCalledTimes(1);
    stop();
    listeners.selection?.();
    expect(heard).toHaveBeenCalledTimes(1);
    session.dispose();
  });

  // 24/11: Agentes le pide a la Terminal instalar o abrir un CLI, a veces antes de que abra.
  it("un comando pedido antes de abrir el shell se escribe cuando conecta; sin `run` no aprieta Enter", async () => {
    const { session, sockets, parent } = setup();
    session.type("npm install -g algo", false);
    expect(sockets).toHaveLength(0);

    session.attach(parent, "");
    await settle();
    sockets[0]!.onopen?.();
    const inputs = () => sockets[0]!.sent.map((raw) => JSON.parse(raw)).filter((m) => m.type === "input");
    // Hasta que el shell no dibuja su prompt no se escribe: saldría repetido arriba.
    expect(inputs()).toEqual([]);
    sockets[0]!.onmessage?.({ data: "lucas@pc:~$ " });
    await vi.advanceTimersByTimeAsync(200);
    expect(inputs()).toEqual([{ type: "input", data: "npm install -g algo" }]);

    session.type("opencode", true);
    expect(inputs().at(-1)).toEqual({ type: "input", data: "opencode\r" });
    session.dispose();
  });

  it("abre el shell ya con el tamaño de la pantalla: si no, dibuja el prompt dos veces", async () => {
    const { session, term, parent, openedAt } = setup();
    Object.defineProperty(session["host"], "clientWidth", { value: 500 });
    Object.defineProperty(session["host"], "clientHeight", { value: 300 });
    term.fit.mockImplementation(() => {
      term.cols = 61;
      term.rows = 17;
    });
    session.attach(parent, "");
    await settle();
    expect(openedAt).toEqual([{ cols: 61, rows: 17 }]);
    session.dispose();
  });

  it("un host que corta apenas conecta no se reintenta sin pausa", async () => {
    const { session, sockets, parent } = setup();
    session.attach(parent, "");
    await settle();
    sockets[0]!.onopen!();
    sockets[0]!.onclose!();
    await vi.advanceTimersByTimeAsync(100);
    expect(sockets).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(3_000);
    expect(sockets).toHaveLength(2);
    sockets[1]!.onopen!();
    sockets[1]!.onclose!();
    await vi.advanceTimersByTimeAsync(3_100);
    expect(sockets).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(3_000);
    expect(sockets).toHaveLength(3);
    session.dispose();
  });

  it("toma los colores de cuando terminó de cargar, no de cuando empezó", async () => {
    const { session, term, parent } = setup();
    session.attach(parent, "");
    await settle();
    expect(term.options).toEqual({ theme: terminalTheme("dark") });
    session.dispose();
  });

  it("abre el shell en la carpeta de la primera vez y vuelve a ella si se cierra", async () => {
    const { session, sockets, parent, openedIn } = setup();
    session.attach(parent, "repos/uno");
    await settle();
    sockets[0]!.onopen?.();
    session.attach(parent, "repos/otro");
    await vi.advanceTimersByTimeAsync(2_000);
    sockets[0]!.onclose?.();
    await settle();
    expect(openedIn).toEqual(["repos/uno", "repos/uno"]);
    session.dispose();
  });

  it("recién se da por empezada cuando se muestra", () => {
    const { session, parent } = setup();
    expect(session.started).toBe(false);
    session.attach(parent, "");
    expect(session.started).toBe(true);
    session.dispose();
  });

  it("toma el foco cuando le toca mostrarse", async () => {
    const { session, term, parent } = setup();
    session.focus();
    expect(term.focus).not.toHaveBeenCalled();
    session.attach(parent, "");
    await settle();
    expect(term.focus).toHaveBeenCalledTimes(1);
    session.focus();
    expect(term.focus).toHaveBeenCalledTimes(2);
    session.dispose();
  });

  it("si el tema cambió mientras estaba oculta, al volver lo relee", async () => {
    const { session, term, parent } = setup();
    const detach = session.attach(parent, "");
    await settle();
    detach();
    term.options.theme = { foreground: "viejo" };
    session.attach(parent, "");
    expect(term.options.theme).toEqual(terminalTheme("dark"));
    session.dispose();
  });

  it("no abre un shell hasta la primera vez que se muestra", async () => {
    const { session, sockets, parent } = setup();
    await settle();
    expect(sockets).toHaveLength(0);
    session.attach(parent, "");
    await settle();
    expect(sockets).toHaveLength(1);
  });

  it("los avisos de antes de abrir se escriben al abrir, atenuados", async () => {
    const { session, term, parent } = setup();
    session.notify("Carpeta abierta: daimon");
    session.attach(parent, "");
    await settle();
    expect(term.write).toHaveBeenCalledWith(expect.stringContaining("Carpeta abierta: daimon"));
    expect(term.write).toHaveBeenCalledWith(expect.stringContaining("\x1b[2m"));
  });

  it("lo que se teclea va al shell y lo que contesta el shell va a la pantalla", async () => {
    const { session, term, listeners, sockets, parent } = setup();
    session.attach(parent, "");
    await settle();
    listeners.data!("ls\r");
    expect(JSON.parse(sockets[0]!.sent.at(-1)!)).toEqual({ type: "input", data: "ls\r" });
    const bytes = new Uint8Array([104, 111, 108, 97]);
    sockets[0]!.onmessage!({ data: bytes.buffer });
    expect(term.write).toHaveBeenLastCalledWith(bytes);
  });

  it("recibe la salida en binario: un carácter puede venir partido entre dos mensajes", async () => {
    const { session, sockets, parent } = setup();
    session.attach(parent, "");
    await settle();
    expect(sockets[0]!.binaryType).toBe("arraybuffer");
  });

  it("al conectar le dice al shell el tamaño real, y también cuando cambia", async () => {
    const { session, listeners, sockets, parent } = setup();
    session.attach(parent, "");
    await settle();
    sockets[0]!.onopen!();
    expect(JSON.parse(sockets[0]!.sent[0]!)).toEqual({ type: "resize", cols: 100, rows: 30 });
    listeners.resize!({ cols: 80, rows: 20 });
    expect(JSON.parse(sockets[0]!.sent.at(-1)!)).toEqual({ type: "resize", cols: 80, rows: 20 });
  });

  it("sacarla del panel no cierra el shell, y al volver sigue el mismo", async () => {
    const { session, term, sockets, parent } = setup();
    const detach = session.attach(parent, "");
    await settle();
    detach();
    expect(sockets[0]!.closed).toBe(false);
    session.attach(parent, "");
    await settle();
    expect(sockets).toHaveLength(1);
    expect(term.open).toHaveBeenCalledTimes(1);
  });

  it("si el shell termina (exit) abre otro enseguida", async () => {
    const { session, sockets, parent } = setup();
    session.attach(parent, "");
    await settle();
    sockets[0]!.onopen!();
    await vi.advanceTimersByTimeAsync(2_000);
    sockets[0]!.onclose!();
    await settle();
    expect(sockets).toHaveLength(2);
  });

  it("si el host no contesta reintenta cada vez más espaciado", async () => {
    const { session, sockets, parent } = setup();
    session.attach(parent, "");
    await settle();
    sockets[0]!.onclose!();
    await vi.advanceTimersByTimeAsync(2_900);
    expect(sockets).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(200);
    expect(sockets).toHaveLength(2);
    sockets[1]!.onclose!();
    await vi.advanceTimersByTimeAsync(3_100);
    expect(sockets).toHaveLength(2);
  });

  it("al desmontar cierra el shell y no reintenta", async () => {
    const { session, term, sockets, parent } = setup();
    session.attach(parent, "");
    await settle();
    session.dispose();
    expect(sockets[0]!.closed).toBe(true);
    expect(term.dispose).toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(sockets).toHaveLength(1);
  });
});

describe("PtySession: el servidor de un puerto", () => {
  it("lo reconoce por lo que escribió, sin confundir 517 con 5173", async () => {
    const { session, term, parent } = setup();
    expect(session.mentionsPort(5173)).toBe(false);
    session.attach(parent, "");
    await settle();
    term.contents.mockReturnValue("  Local:   http://localhost:5173/");
    expect(session.mentionsPort(5173)).toBe(true);
    expect(session.mentionsPort(517)).toBe(false);
    expect(session.mentionsPort(80)).toBe(false);
  });
});

describe("terminalTheme", () => {
  it("el fondo es transparente: lo pone el panel, igual al del chat", () => {
    expect(terminalTheme("dark").background).toBe("#00000000");
    expect(terminalTheme("light").background).toBe("#00000000");
  });

  // xterm mezcla la selección con el fondo, y uno transparente es negro: en claro quedaba negro sobre negro.
  it.each(["light", "dark"] as const)("lo seleccionado se lee, en %s", (scheme) => {
    const { selectionBackground, foreground } = terminalTheme(scheme) as { selectionBackground: string; foreground: string };
    const alpha = selectionBackground.length === 9 ? parseInt(selectionBackground.slice(7), 16) / 255 : 1;
    const light = (hex: string, strength = 1) => {
      const [r, g, b] = [1, 3, 5].map((at) => {
        const value = (parseInt(hex.slice(at, at + 2), 16) / 255) * strength;
        return value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
      });
      return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
    };
    const [low, high] = [light(selectionBackground, alpha), light(foreground)].sort((a, b) => a - b);
    expect((high! + 0.05) / (low! + 0.05)).toBeGreaterThan(4.5);
  });

  it("el texto cambia con el tema", () => {
    expect(terminalTheme("dark").foreground).not.toBe(terminalTheme("light").foreground);
  });
});

describe("la espera para reintentar una consola cortada (la misma en el teléfono)", () => {
  it("arranca en 3 s, crece al doble y no pasa de 30 s", async () => {
    const { nextPtyRetryMs, PTY_RETRY_FIRST_MS } = await import("@daimon/core");
    const waits = [PTY_RETRY_FIRST_MS];
    for (let i = 0; i < 5; i++) waits.push(nextPtyRetryMs(waits[waits.length - 1]!));
    expect(waits).toEqual([3_000, 6_000, 12_000, 24_000, 30_000, 30_000]);
  });
});
