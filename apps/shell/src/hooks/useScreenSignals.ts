import { useEffect, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import type { BubbleState } from "@daimon/core";

export interface ScreenSignals {
  bubble: { state: BubbleState; amplitude: number };
}

/** Lo que la pantallita sólo MIRA: el estado de la carita (el color lo da el personaje). */
export function useScreenSignals(): ScreenSignals {
  const [bubble, setBubble] = useState<{ state: BubbleState; amplitude: number }>({
    state: "idle",
    amplitude: 0,
  });
  // El estado real de la voz vive en la app (idle -> listening -> thinking -> speaking).
  // Esta ventana es OTRO webview y no lo conoce: sin escucharlo, la pantallita se queda en
  // "listening" y la animación de hablar nunca corre (la carita no se mueve).
  useEffect(() => {
    const off = listen<{ state: BubbleState; amplitude: number }>(
      "daimon-screen-bubble",
      (event) => setBubble(event.payload),
    );
    return () => {
      void off.then((unlisten) => unlisten()).catch(() => {});
    };
  }, []);

  return { bubble };
}
