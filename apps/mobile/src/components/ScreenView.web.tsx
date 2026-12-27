import { useImperativeHandle, useRef } from "react";

import { HIDE_BAR } from "../bots/screenCommands";
import type { ScreenViewProps } from "./ScreenView";

/** En la vista web de desarrollo no hay WebView: el visor va en un marco, del mismo origen. */
export function ScreenView({ url, ref }: ScreenViewProps) {
  const frame = useRef<HTMLIFrameElement>(null);
  const run = (command: string) => {
    const page = frame.current?.contentDocument;
    const script = page?.createElement("script");
    if (!page || !script) return;
    script.textContent = command;
    page.body.append(script);
    script.remove();
  };
  useImperativeHandle(ref, () => ({ run }), []);
  return <iframe ref={frame} title="Escritorio del bot" src={url} onLoad={() => run(HIDE_BAR)} style={{ flex: 1, width: "100%", border: 0 }} />;
}
