import { createElement, forwardRef, useEffect, useImperativeHandle, useRef } from "react";

import type { TerminalAppMessage, TerminalPageMessage } from "./terminalPage";

export interface TerminalSurfaceHandle {
  post: (message: TerminalAppMessage) => void;
}

/** La página de xterm en la vista web de la app: un iframe con el mismo puente que la WebView. */
export const TerminalSurface = forwardRef<TerminalSurfaceHandle, { html: string; onMessage: (message: TerminalPageMessage) => void }>(
  function TerminalSurface({ html, onMessage }, ref) {
    const frame = useRef<HTMLIFrameElement | null>(null);
    const handler = useRef(onMessage);
    handler.current = onMessage;
    useImperativeHandle(ref, () => ({ post: (message) => frame.current?.contentWindow?.postMessage({ daimonApp: JSON.stringify(message) }, "*") }), []);
    useEffect(() => {
      const listen = (event: MessageEvent) => {
        // Sólo lo que manda este iframe: otra página de la app no le habla a la terminal.
        if (event.source !== frame.current?.contentWindow) return;
        const text = (event.data as { daimonTerminal?: unknown } | null)?.daimonTerminal;
        if (typeof text !== "string") return;
        try {
          handler.current(JSON.parse(text) as TerminalPageMessage);
        } catch {
          // Un mensaje que no es de la terminal no se procesa.
        }
      };
      window.addEventListener("message", listen);
      return () => window.removeEventListener("message", listen);
    }, []);
    return createElement("iframe", {
      ref: frame,
      srcDoc: html,
      title: "Terminal",
      sandbox: "allow-scripts",
      style: { flex: 1, border: 0, width: "100%", height: "100%", background: "transparent" },
    });
  },
);
