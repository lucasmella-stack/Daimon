import { getDaimonApiKey } from "./remote";
import { LOCAL_HOST_BASE_URL } from "../voice/endpoints";
import { openTerminalLink } from "./terminalLinks";

/** Lo que usa la sesión de xterm.js. Una interfaz chica para poder probarla sin navegador. */
export interface PtyTerminal {
  cols: number;
  rows: number;
  options: { theme?: Record<string, string> };
  open: (host: HTMLElement) => void;
  write: (data: string | Uint8Array) => void;
  clear: () => void;
  focus: () => void;
  dispose: () => void;
  getSelection: () => string;
  clearSelection: () => void;
  onSelectionChange: (listener: () => void) => unknown;
  onData: (listener: (data: string) => void) => unknown;
  onResize: (listener: (size: { cols: number; rows: number }) => void) => unknown;
  attachCustomKeyEventHandler: (handler: (event: KeyboardEvent) => boolean) => void;
  fit: () => void;
  /** Todo lo escrito, con lo que ya se deslizó. */
  contents: () => string;
}

export interface PtySessionDeps {
  loadTerminal: (scheme: TerminalScheme) => Promise<PtyTerminal>;
  /** `cwd`: la carpeta relativa a la raíz de Daimon donde abre el shell; vacía, la raíz. */
  openSocket: (cwd: string, size: { cols: number; rows: number }) => WebSocket;
}

export type { TerminalScheme } from "@daimon/core";

/** Menos que esto conectada no es un shell que terminó: es un host que no puede abrirlo. */
const STABLE_CONNECTION_MS = 2_000;

/** Atenuado: los avisos de Daimon no se confunden con lo que escribe el shell. */
function dim(text: string): string {
  return `\x1b[2m${text}\x1b[0m\r\n`;
}

// El tema vive en el core: la Terminal del teléfono usa la misma paleta.
export { terminalTheme } from "@daimon/core";
import { nextPtyRetryMs, PTY_RETRY_FIRST_MS, terminalTheme, type TerminalScheme } from "@daimon/core";

function schemeOf(element: HTMLElement): TerminalScheme {
  return getComputedStyle(element).colorScheme.includes("light") ? "light" : "dark";
}

/** xterm.js recién se baja cuando se abre la Terminal: es un paquete grande. */
async function loadXterm(scheme: TerminalScheme): Promise<PtyTerminal> {
  const [{ Terminal }, { FitAddon }] = await Promise.all([
    import("@xterm/xterm"),
    import("@xterm/addon-fit"),
    import("@xterm/xterm/css/xterm.css"),
  ]);
  const rootSize = parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
  const term = new Terminal({
    allowTransparency: true,
    cursorBlink: true,
    // El tamaño sigue a «Tamaño de letra» de Ajustes, como el resto de la app.
    fontSize: Math.round(rootSize * 0.8125),
    fontFamily: getComputedStyle(document.documentElement).getPropertyValue("--font-mono").trim() || "monospace",
    lineHeight: 1.25,
    scrollback: 5000,
    theme: terminalTheme(scheme),
    // Sin esto xterm pregunta con un cartel suyo en inglés y navega la ventana de Daimon.
    linkHandler: { activate: (_event, uri) => void openTerminalLink(uri) },
  });
  const fit = new FitAddon();
  term.loadAddon(fit);
  const contents = () => {
    const { active } = term.buffer;
    let text = "";
    for (let row = 0; row < active.length; row += 1) {
      const line = active.getLine(row);
      // Una línea cortada por el ancho sigue en la próxima: un puerto no puede quedar partido.
      if (line) text += `${line.isWrapped ? "" : "\n"}${line.translateToString(true)}`;
    }
    return text;
  };
  return Object.assign(term, { fit: () => fit.fit(), contents }) as unknown as PtyTerminal;
}

/** La API del navegador no deja mandar cabeceras: la key va en el subprotocolo (ver `auth.rs`). */
function openHostSocket(cwd: string, { cols, rows }: { cols: number; rows: number }): WebSocket {
  const query = new URLSearchParams({ cols: String(cols), rows: String(rows) });
  if (cwd) query.set("cwd", cwd);
  const url = `${LOCAL_HOST_BASE_URL.replace(/^http/, "ws")}/ws/pty?${query}`;
  const key = getDaimonApiKey();
  return key ? new WebSocket(url, [`daimon-key.${key}`]) : new WebSocket(url);
}

/**
 * Una terminal de verdad contra el host. Vive aparte del panel: cerrar la pestaña y volver a
 * abrirla encuentra el mismo shell y lo que había escrito. No abre nada hasta la primera vez
 * que se muestra.
 */
export class PtySession {
  private term: PtyTerminal | null = null;
  private socket: WebSocket | null = null;
  private retryTimer: number | undefined;
  private retryDelay = PTY_RETRY_FIRST_MS;
  private wasConnected = false;
  private connectedAt = 0;
  private disposed = false;
  private loading = false;
  private cwd: string | null = null;
  private wantsFocus = false;
  private readonly waiting: string[] = [];
  /** Lo que hay que escribirle al shell apenas esté conectado. */
  private typing: string[] = [];
  /** El shell ya escribió algo (su prompt): antes de eso, lo tipeado saldría repetido arriba. */
  private shellSpoke = false;
  private readonly selectionListeners = new Set<() => void>();
  private readonly host: HTMLDivElement;
  private readonly deps: PtySessionDeps;

  constructor(deps: PtySessionDeps = { loadTerminal: loadXterm, openSocket: openHostSocket }) {
    this.deps = deps;
    this.host = document.createElement("div");
    this.host.style.width = "100%";
    this.host.style.height = "100%";
  }

  /** Ya se mostró alguna vez: su carpeta quedó fija. */
  get started(): boolean {
    return this.cwd !== null;
  }

  /**
   * Muestra la terminal dentro de `parent`. Devuelve cómo sacarla, sin cerrar el shell.
   * `cwd` cuenta sólo la primera vez: el shell se queda en la carpeta donde abrió.
   */
  attach(parent: HTMLElement, cwd: string): () => void {
    parent.appendChild(this.host);
    this.disposed = false;
    this.cwd ??= cwd;
    this.syncTheme();
    void this.start(parent).then(() => {
      // El tema pudo cambiar mientras se bajaba xterm.
      this.syncTheme();
      this.fit();
      if (this.wantsFocus) this.focus();
    });
    const observer =
      typeof ResizeObserver === "undefined" ? null : new ResizeObserver(() => this.fit());
    observer?.observe(parent);
    return () => {
      observer?.disconnect();
      this.host.remove();
    };
  }

  /** Un aviso de Daimon («Archivo guardado»), aunque la terminal todavía no se haya abierto. */
  notify(text: string): void {
    if (this.term) this.term.write(dim(text));
    else this.waiting.push(text);
  }

  /**
   * Escribe en el shell como si lo tipeara la persona; con `run`, además aprieta Enter. Si el
   * shell todavía no abrió, espera a que conecte.
   */
  type(text: string, run: boolean): void {
    this.typing.push(run ? `${text}\r` : text);
    this.flushTyping();
  }

  private flushTyping(): void {
    if (this.socket?.readyState !== WebSocket.OPEN || !this.shellSpoke) return;
    for (const data of this.typing.splice(0)) this.send({ type: "input", data });
  }

  /** Si lo escrito nombra ese puerto: así se encuentra el servidor que muestra el Navegador. */
  mentionsPort(port: number): boolean {
    return new RegExp(`:${port}(?!\\d)`).test(this.term?.contents() ?? "");
  }

  clear(): void {
    this.term?.clear();
  }

  /** Lo marcado con el mouse, sin los renglones vacíos de los bordes. */
  selection(): string {
    return (this.term?.getSelection() ?? "").replace(/^(?:[ \t]*\n)+|\s+$/g, "");
  }

  clearSelection(): void {
    this.term?.clearSelection();
  }

  /** Avisa cada vez que cambia lo marcado, también si se desmarca solo. Devuelve cómo dejar de escuchar. */
  onSelection(listener: () => void): () => void {
    this.selectionListeners.add(listener);
    return () => this.selectionListeners.delete(listener);
  }

  /** Oculta o sin cargar todavía, el foco espera a que se muestre. */
  focus(): void {
    this.wantsFocus = !(this.term && this.host.isConnected);
    if (!this.wantsFocus) this.term?.focus();
  }

  /** El tema pudo cambiar: los colores los lee de lo que hay alrededor. */
  syncTheme(): void {
    if (this.term && this.host.isConnected) this.term.options.theme = terminalTheme(schemeOf(this.host));
  }

  dispose(): void {
    this.disposed = true;
    if (this.retryTimer !== undefined) clearTimeout(this.retryTimer);
    this.retryTimer = undefined;
    if (this.socket) {
      this.socket.onopen = this.socket.onmessage = this.socket.onerror = this.socket.onclose = null;
      this.socket.close();
      this.socket = null;
    }
    this.term?.dispose();
    this.term = null;
    this.wasConnected = false;
    this.host.replaceChildren();
  }

  private fit(): void {
    // Sin medidas (panel oculto) xterm calcula cero columnas y parte todo lo escrito.
    if (this.term && this.host.clientWidth > 0 && this.host.clientHeight > 0) this.term.fit();
  }

  private async start(parent: HTMLElement): Promise<void> {
    if (this.term || this.loading) return;
    this.loading = true;
    try {
      const term = await this.deps.loadTerminal(schemeOf(parent));
      if (this.disposed) {
        term.dispose();
        return;
      }
      this.term = term;
      term.open(this.host);
      term.attachCustomKeyEventHandler((event) => this.handleKey(event));
      term.onSelectionChange(() => this.selectionListeners.forEach((listener) => listener()));
      term.onData((data) => this.send({ type: "input", data }));
      term.onResize(({ cols, rows }) => this.send({ type: "resize", cols, rows }));
      for (const text of this.waiting.splice(0)) term.write(dim(text));
      this.fit();
      this.connect();
    } finally {
      this.loading = false;
    }
  }

  /** Ctrl+Shift+C copia. Ctrl+C sigue siendo cortar el programa, como en toda terminal. */
  private handleKey(event: KeyboardEvent): boolean {
    if (event.type === "keydown" && event.ctrlKey && event.shiftKey && event.code === "KeyC") {
      const selected = this.term?.getSelection();
      if (selected) void navigator.clipboard?.writeText(selected);
      return false;
    }
    return true;
  }

  private send(message: object): void {
    if (this.socket?.readyState === WebSocket.OPEN) this.socket.send(JSON.stringify(message));
  }

  private connect(): void {
    if (this.disposed) return;
    if (!this.term) return;
    const { cols, rows } = this.term;
    const socket = this.deps.openSocket(this.cwd ?? "", { cols, rows });
    socket.binaryType = "arraybuffer";
    this.socket = socket;

    socket.onopen = () => {
      this.wasConnected = true;
      this.connectedAt = Date.now();
      if (this.term) this.send({ type: "resize", cols: this.term.cols, rows: this.term.rows });
    };
    this.shellSpoke = false;
    socket.onmessage = (event: MessageEvent<ArrayBuffer | string>) => {
      this.term?.write(typeof event.data === "string" ? event.data : new Uint8Array(event.data));
      if (!this.shellSpoke) {
        this.shellSpoke = true;
        // Un respiro para que termine de dibujar el prompt.
        window.setTimeout(() => this.flushTyping(), 150);
      }
    };
    socket.onclose = () => {
      if (this.disposed) return;
      const stable = this.wasConnected && Date.now() - this.connectedAt >= STABLE_CONNECTION_MS;
      if (this.wasConnected) this.term?.write(dim("\r\nSe cerró el shell: abriendo otro…"));
      this.wasConnected = false;
      if (stable) {
        this.retryDelay = PTY_RETRY_FIRST_MS;
        this.retryTimer = window.setTimeout(() => this.connect(), 0);
        return;
      }
      this.retryTimer = window.setTimeout(() => this.connect(), this.retryDelay);
      this.retryDelay = nextPtyRetryMs(this.retryDelay);
    };
  }
}
