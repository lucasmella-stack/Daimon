import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Dispatch, SetStateAction } from "react";

import { replaceTail, revealStep } from "../voice/liveReveal";

const REVEAL_TICK_MS = 30;

/**
 * Escribe en el input lo que se va dictando. La cola dictada es lo último del borrador: cada
 * frase parcial la reemplaza de a poco, y la final la deja fija en el acto.
 *
 * `isBusy` sirve para no mandar a mitad de camino: el mensaje saldría sin el final de la frase.
 * `pending` es lo mismo para dibujar: del micrófono prendido a la última frase entregada.
 */
export function useLiveDictation(draft: string, setDraft: Dispatch<SetStateAction<string>>) {
  const [pending, setPending] = useState(false);
  const draftRef = useRef(draft);
  // Lo escrito que todavía no volvió renderizado. En WebKitGTK el render llega después de la
  // escritura siguiente: tomar ese valor viejo como un cambio de la persona hacía olvidar la
  // cola, y la frase se volvía a escribir detrás (1/11/2026).
  const unseenWrites = useRef<string[]>([]);
  useEffect(() => {
    const seen = unseenWrites.current.indexOf(draft);
    if (seen >= 0) {
      unseenWrites.current.splice(0, seen + 1);
      return;
    }
    unseenWrites.current = [];
    draftRef.current = draft;
  }, [draft]);

  const state = useRef({
    finals: [] as string[],
    partial: "",
    shown: "",
    listening: false,
    timer: null as number | null,
  });

  const stopTimer = useCallback(() => {
    const s = state.current;
    if (s.timer !== null) window.clearInterval(s.timer);
    s.timer = null;
  }, []);

  useEffect(() => stopTimer, [stopTimer]);

  const targetOf = () => {
    const s = state.current;
    return [...s.finals, s.partial].filter(Boolean).join(" ");
  };

  /** La persona tocó el texto o lo mandó: lo dictado hasta acá ya no es cola de nada. */
  const forget = useCallback(() => {
    const s = state.current;
    s.finals = [];
    s.partial = "";
    s.shown = "";
    stopTimer();
  }, [stopTimer]);

  // El corte entre dos palabras deja un espacio al final, que en el input no se escribe.
  const touched = () => !draftRef.current.endsWith(state.current.shown.trimEnd());

  const tick = useCallback((instant = false) => {
    const s = state.current;
    const target = targetOf();
    const next = instant || document.hidden ? target : revealStep(s.shown, target);
    const written = replaceTail(draftRef.current, s.shown.trimEnd(), next);
    if (written === null) {
      forget();
      return;
    }
    if (written !== draftRef.current) {
      draftRef.current = written;
      unseenWrites.current.push(written);
      setDraft(written);
    }
    s.shown = next;
    if (next !== target) return;
    stopTimer();
    // Lo final ya escrito queda como parte del borrador.
    if (!s.partial) {
      s.finals = [];
      s.shown = "";
    }
  }, [forget, setDraft, stopTimer]);

  const reveal = useCallback(() => {
    const s = state.current;
    if (s.timer === null) s.timer = window.setInterval(() => tick(), REVEAL_TICK_MS);
  }, [tick]);

  const api = useMemo(() => ({
    begin: () => {
      state.current.listening = true;
      setPending(true);
    },
    onText: (text: string) => {
      if (touched()) forget();
      const s = state.current;
      s.finals.push(text);
      s.partial = "";
      // Lo final no espera al temporizador: WebKitGTK los congela con la ventana tapada.
      tick(true);
    },
    live: {
      onPartial: (text: string) => {
        if (touched()) forget();
        state.current.partial = text;
        reveal();
      },
      onSettled: () => {
        if (touched()) forget();
        const s = state.current;
        s.listening = false;
        setPending(false);
        // La frase final falló: lo parcial es lo mejor que hay, y queda como texto.
        if (s.partial) {
          s.finals.push(s.partial);
          s.partial = "";
          tick(true);
        }
      },
    },
    isBusy: () => {
      const s = state.current;
      return s.listening || s.timer !== null;
    },
  }), [forget, reveal, tick]);

  return { ...api, pending };
}
