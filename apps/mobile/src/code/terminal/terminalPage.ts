import { terminalTheme } from "@daimon/core";

import { XTERM_CSS, XTERM_FIT_JS, XTERM_JS } from "./xtermAssets.generated";

/** Lo que la página de la terminal le manda a la app. */
export type TerminalPageMessage =
  | { t: "ready"; cols: number; rows: number }
  | { t: "input"; d: string }
  | { t: "resize"; cols: number; rows: number }
  /** Mantener apretado: el texto de la terminal, para seleccionarlo con la selección del teléfono. */
  | { t: "text"; text: string };

/** Lo que la app le manda a la página. */
export type TerminalAppMessage = { t: "write"; b64: string } | { t: "reset" } | { t: "focus" } | { t: "clear" };

/** Cuántas líneas del historial se pasan para seleccionar. */
const SELECT_LINES = 2000;

/**
 * La página con xterm.js (la terminal del escritorio, adentro de la app) y el puente con la app: lo
 * que se tipea sale como `input`, el tamaño como `resize`, y la salida entra como `write` en base64
 * (bytes tal cual: colores y caracteres de varios bytes llegan enteros aunque se corten en el medio).
 * La misma página para la WebView del teléfono y el iframe de la vista web.
 */
export function buildTerminalPage(background: string): string {
  const theme = { ...terminalTheme("dark"), background };
  const bridge = `
(function () {
  var send = function (message) {
    var text = JSON.stringify(message);
    if (window.ReactNativeWebView) window.ReactNativeWebView.postMessage(text);
    else window.parent.postMessage({ daimonTerminal: text }, "*");
  };
  var term = new Terminal({
    cursorBlink: true,
    fontSize: 12.5,
    lineHeight: 1.15,
    fontFamily: "'JetBrains Mono', ui-monospace, 'DejaVu Sans Mono', monospace",
    scrollback: 5000,
    theme: ${JSON.stringify(theme)},
  });
  var fit = new FitAddon.FitAddon();
  term.loadAddon(fit);
  term.open(document.getElementById("t"));
  // fit() tira si la página todavía no tiene tamaño (WebView oculta o recién montada): no hay nada que
  // ajustar y el próximo "resize" de la ventana lo hace.
  var resize = function () { try { fit.fit(); } catch (e) {} };
  resize();
  term.onData(function (d) { send({ t: "input", d: d }); });
  // El dedo en el teléfono: deslizar recorre el historial, tocar abre el teclado y mantener apretado
  // pasa el texto para seleccionarlo (xterm no tiene selección táctil).
  var box = document.getElementById("t");
  var touch = null, carry = 0, pressTimer = null;
  var cellHeight = function () {
    var rows = box.querySelector(".xterm-rows");
    return rows && rows.firstElementChild ? rows.firstElementChild.getBoundingClientRect().height || 16 : 16;
  };
  var bufferText = function () {
    var buffer = term.buffer.active, lines = [];
    for (var i = Math.max(0, buffer.length - ${SELECT_LINES}); i < buffer.length; i++) {
      var line = buffer.getLine(i);
      lines.push(line ? line.translateToString(true) : "");
    }
    while (lines.length && !lines[lines.length - 1]) lines.pop();
    return lines.join("\\n");
  };
  box.addEventListener("touchstart", function (event) {
    if (event.touches.length !== 1) return;
    touch = { y: event.touches[0].clientY, moved: false };
    carry = 0;
    pressTimer = setTimeout(function () {
      pressTimer = null;
      if (touch && !touch.moved) { touch = null; send({ t: "text", text: bufferText() }); }
    }, 550);
  }, { passive: true });
  box.addEventListener("touchmove", function (event) {
    if (!touch) return;
    var y = event.touches[0].clientY;
    carry += touch.y - y;
    touch.y = y;
    if (Math.abs(carry) > 4) {
      touch.moved = true;
      if (pressTimer) { clearTimeout(pressTimer); pressTimer = null; }
    }
    var lines = Math.trunc(carry / cellHeight());
    if (lines !== 0) { term.scrollLines(lines); carry -= lines * cellHeight(); }
    event.preventDefault();
  }, { passive: false });
  box.addEventListener("touchend", function () {
    if (pressTimer) { clearTimeout(pressTimer); pressTimer = null; }
    if (touch && !touch.moved) term.focus();
    touch = null;
  });
  term.onResize(function (size) { send({ t: "resize", cols: size.cols, rows: size.rows }); });
  window.addEventListener("resize", resize);
  var bytes = function (b64) {
    var raw = atob(b64), out = new Uint8Array(raw.length);
    for (var i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
    return out;
  };
  var receive = function (event) {
    var data = event.data;
    if (data && typeof data === "object" && data.daimonApp) data = data.daimonApp;
    if (typeof data !== "string") return;
    var message;
    try { message = JSON.parse(data); } catch (e) { return; }
    if (message.t === "write") term.write(bytes(message.b64));
    else if (message.t === "reset") term.reset();
    else if (message.t === "focus") term.focus();
    else if (message.t === "clear") term.clear();
  };
  document.addEventListener("message", receive);
  window.addEventListener("message", receive);
  send({ t: "ready", cols: term.cols, rows: term.rows });
})();`;
  return `<!doctype html><html><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1, user-scalable=no">
<style>${XTERM_CSS}
html, body { margin: 0; height: 100%; background: ${background}; overflow: hidden; }
#t { position: absolute; inset: 8px 8px 8px 12px; touch-action: none; }
.xterm .xterm-viewport { background: transparent !important; }</style>
</head><body><div id="t"></div>
<script>${XTERM_JS}</script><script>${XTERM_FIT_JS}</script><script>${bridge}</script>
</body></html>`;
}
