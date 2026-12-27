import { useEffect, useRef } from "react";

import { whenDesktopScreenOut } from "../app/desktopScreenOverlay";
import { shortcutCapture, type ShortcutCapture } from "../app/shortcutCapture";

/** Lo que mantener para hablar necesita de la voz. */
export interface PushToTalkVoice {
  startListening: () => void | Promise<unknown>;
  stopListening: () => Promise<void>;
  subscribeTranscripts: (listener: (text: string) => void) => () => void;
}

/**
 * Quién graba cuando la ventana principal no puede: la pantallita (`useScreenTalk`). Al
 * soltar devuelve todo lo que se dijo.
 */
export interface PushToTalkRemote {
  start: () => void;
  stop: () => Promise<string>;
}

/** Lo que necesita de la app: si el micrófono ya está tomado, si Daimon está afuera y el turno. */
export interface PushToTalkSurface {
  voiceMode: boolean;
  dictationMode: boolean;
  screenShareMode: boolean;
  setScreenShareMode: (out: boolean) => void;
  runTurn: (text: string, options: { speakReply: boolean }) => Promise<unknown>;
  /** El acompañante se sacó «por escrito»: lo dicho se contesta en la caja de la pantallita, no hablando. */
  writtenReply?: boolean;
}

/**
 * Mantener para hablar (Alt+Z). El Rust (`shortcuts.rs`) avisa cuándo se aprieta y cuándo se
 * suelta con `daimon-shortcut`: mientras dura se junta lo que se va diciendo, y al soltar se
 * manda todo junto como un solo mensaje. Se contesta como se eligió al sacar a Daimon:
 * «por voz», hablando; «por escrito», en la caja de la pantallita.
 *
 * Si una pregunta del recorrido de Ajustes tiene tomados los atajos (`shortcutCapture`),
 * lo dicho va a su casillero y Daimon no sale.
 *
 * No espera con un temporizador a "la última frase": espera a que el micrófono diga que ya
 * entregó todo.
 *
 * Con `remote` (la app de escritorio) graba la pantallita, no esta ventana: con Daimon afuera
 * la principal está oculta, y WebKitGTK no le entrega el micrófono a una ventana oculta (el
 * pedido quedaba frenado hasta tocar Daimon: medido el 17/10, 39 s; desde la pantallita, 32 ms).
 */
export function usePushToTalk(
  voice: PushToTalkVoice,
  surface: PushToTalkSurface,
  remote: PushToTalkRemote | null = null,
  act?: (text: string) => Promise<boolean>,
): void {
  const latest = useRef({ voice, surface, remote, act });
  useEffect(() => {
    latest.current = { voice, surface, remote, act };
  });
  // Lo dicho en la pulsación en curso; `null` si la tecla no está apretada.
  const held = useRef<{
    parts: string[];
    unsubscribe: () => void;
    capture: ShortcutCapture | null;
    remote: PushToTalkRemote | null;
    /** Cuándo arrancó la pantallita: cortarla antes la dejaría escuchando. */
    started: Promise<void>;
  } | null>(null);

  useEffect(() => {
    const start = () => {
      const { voice, surface, remote } = latest.current;
      if (held.current) return;
      // La voz continua y el dictado ya tienen el micrófono: no se les roba a mitad de frase.
      if (surface.voiceMode || surface.dictationMode) return;
      // Quién la atiende se decide al apretar: soltar después de cerrar la pregunta no la manda al chat.
      const capture = shortcutCapture();
      const bringOut = !capture && !surface.screenShareMode;
      if (bringOut) surface.setScreenShareMode(true);
      // Con una pregunta de Ajustes abierta la principal está a la vista y graba ella; la
      // pantallita, oculta, se quedaría esperando el micrófono.
      if (remote && !capture) {
        // Al sacarlo, el escritorio se entera en un efecto que corre después; la pantallita
        // arrancaría antes la estela de voz y el Rust la rechazaría por "guardado" (27/10).
        let started = Promise.resolve();
        if (bringOut) started = whenDesktopScreenOut().then(() => remote.start());
        else remote.start();
        held.current = { parts: [], capture, remote, started, unsubscribe: () => {} };
        return;
      }
      const parts: string[] = [];
      held.current = {
        parts,
        capture,
        remote: null,
        started: Promise.resolve(),
        unsubscribe: voice.subscribeTranscripts((text) => parts.push(text)),
      };
      void voice.startListening();
    };

    const end = async () => {
      const press = held.current;
      if (!press) return;
      held.current = null;
      let said: string;
      if (press.remote) {
        await press.started;
        said = await press.remote.stop();
      } else {
        // Las frases en camino llegan a `parts` antes de que esto se cumpla.
        await latest.current.voice.stopListening();
        press.unsubscribe();
        said = press.parts.join(" ");
      }
      const text = said.trim();
      if (!text) return;
      if (press.capture) {
        press.capture.onTranscript(text);
        return;
      }
      // Por escrito va como si se lo hubieran escrito en la caja: ahí mismo pasa por las manos y la
      // respuesta vuelve a la caja (`useExternalScreenSignals`).
      if (latest.current.surface.writtenReply) {
        window.dispatchEvent(new CustomEvent("daimon-screen-chat", { detail: text }));
        return;
      }
      // Una orden de hacer algo en la pantalla, con las manos prendidas, la hace Daimon y no el chat.
      if (await latest.current.act?.(text)) return;
      void latest.current.surface.runTurn(text, { speakReply: true });
    };

    // La ✕ del acompañante corta y tira lo grabado: cerrar no es mandar.
    const cancel = async () => {
      const press = held.current;
      if (!press) return;
      held.current = null;
      if (press.remote) {
        await press.started;
        await press.remote.stop();
        return;
      }
      press.unsubscribe();
      await latest.current.voice.stopListening();
    };

    const onShortcut = (event: Event) => {
      const action = (event as CustomEvent<string>).detail;
      if (action === "talk-start") start();
      else if (action === "talk-end") void end();
      else if (action === "talk-cancel") void cancel();
    };
    window.addEventListener("daimon-shortcut", onShortcut);
    return () => {
      window.removeEventListener("daimon-shortcut", onShortcut);
      // Si la app se desmonta con la tecla apretada, el micrófono no queda abierto.
      const press = held.current;
      held.current = null;
      if (press?.remote) {
        const remote = press.remote;
        void press.started.then(() => remote.stop());
      } else if (press) {
        press.unsubscribe();
        void latest.current.voice.stopListening();
      }
    };
  }, []);
}
