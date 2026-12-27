import { runInNewContext } from "node:vm";
import { describe, expect, it } from "vitest";

import { buildTerminalPage, type TerminalPageMessage } from "./terminalPage";

/** El puente de la página (el último `<script>`), que es lo nuestro: los otros dos son xterm.js. */
function bridgeOf(html: string): string {
  const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((match) => match[1]!);
  return scripts[scripts.length - 1]!;
}

type Listener = (event: unknown) => void;

/**
 * Corre el puente con un xterm y una página de mentira: lo que manda a la app, lo que escribe en la
 * terminal y cómo reaccionan los dedos. Así se prueba el JS que va adentro de la WebView sin un navegador.
 */
function runBridge(lines: string[] = []) {
  const sent: TerminalPageMessage[] = [];
  const written: Uint8Array[] = [];
  const windowListeners: Record<string, Listener[]> = {};
  const boxListeners: Record<string, Listener[]> = {};
  let onData: ((data: string) => void) | null = null;
  const term = {
    cols: 80,
    rows: 24,
    buffer: { active: { length: lines.length, getLine: (i: number) => ({ translateToString: () => lines[i] ?? "" }) } },
    loadAddon() {},
    open() {},
    onData(fn: (data: string) => void) {
      onData = fn;
    },
    onResize() {},
    write(bytes: Uint8Array) {
      written.push(bytes);
    },
    reset() {},
    focus() {},
    clear() {},
    scrollLines() {},
  };
  const box = {
    addEventListener: (type: string, fn: Listener) => (boxListeners[type] ??= []).push(fn),
    querySelector: () => null,
  };
  const context = {
    Terminal: function Terminal() {
      return term;
    },
    FitAddon: { FitAddon: function FitAddon() {
      return { fit() {} };
    } },
    document: { getElementById: () => box, addEventListener: () => undefined },
    window: {
      addEventListener: (type: string, fn: Listener) => (windowListeners[type] ??= []).push(fn),
      parent: { postMessage: (message: { daimonTerminal: string }) => sent.push(JSON.parse(message.daimonTerminal)) },
    },
    atob: (b64: string) => Buffer.from(b64, "base64").toString("latin1"),
    setTimeout,
    clearTimeout,
    Math,
    JSON,
    Uint8Array,
  };
  runInNewContext(bridgeOf(buildTerminalPage("#1d1c19")), context);
  const fromApp = (message: object) => windowListeners.message?.forEach((fn) => fn({ data: JSON.stringify(message) }));
  return { sent, written, fromApp, type: (data: string) => onData?.(data), box: boxListeners };
}

describe("la página de la Terminal del teléfono", () => {
  it("es JS válido y avisa que está lista con su tamaño", () => {
    const { sent } = runBridge();
    expect(sent[0]).toEqual({ t: "ready", cols: 80, rows: 24 });
  });

  it("lo que se tipea sale como input y la salida entra en bytes tal cual (colores y acentos enteros)", () => {
    const { sent, written, fromApp, type } = runBridge();
    type("ls\r");
    expect(sent[1]).toEqual({ t: "input", d: "ls\r" });

    const bytes = Buffer.from("\x1b[32mcanción\x1b[0m", "utf8");
    fromApp({ t: "write", b64: bytes.toString("base64") });
    expect(Buffer.from(written[0]!).equals(bytes)).toBe(true);
  });

  it("mantener apretado pasa el texto con un renglón por línea y sin las vacías del final", async () => {
    const { sent, box } = runBridge(["$ ls", "a.ts  b.ts", "", ""]);
    box.touchstart?.forEach((fn) => fn({ touches: [{ clientY: 10 }] }));
    await new Promise((resolve) => setTimeout(resolve, 600));
    expect(sent.at(-1)).toEqual({ t: "text", text: "$ ls\na.ts  b.ts" });
  });

  it("ignora lo que no es un mensaje de la app", () => {
    const { written, fromApp } = runBridge();
    fromApp({ t: "otra-cosa" });
    expect(written).toEqual([]);
  });
});
