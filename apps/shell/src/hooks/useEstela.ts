import { invoke } from "@tauri-apps/api/core";
import { useCallback, useEffect, useRef, useState } from "react";

import { composeMarkedFrame, type Point, type Stroke } from "../app/estela.js";
import { logger } from "../app/logger";
import { grabScreens, openScreenStream, sendPointedFrame } from "../app/screenCapture.js";

/** Hablando (Alt+Z: los trazos van con lo dicho) o para escribir (Alt+C, señalar: pregunta). */
export type EstelaMode = "voz" | "texto";

async function command(name: string, args?: Record<string, unknown>): Promise<void> {
  try {
    await invoke(name, args);
  } catch (cause) {
    throw cause instanceof Error ? cause : new Error(String(cause));
  }
}

/** Apagar la capa que toma el mouse no puede fallar callado. */
const stopLayer = () =>
  command("estela_stop").catch((cause: unknown) => logger.warn("No se pudo apagar la estela:", cause));

type HelperEvent =
  | { ev: "pointer"; x: number; y: number }
  | { ev: "stroke"; points: Point[] }
  | { ev: "cancel" }
  /** 20 s sin trazos: el ayudante ya escondió la capa (la cuenta es suya: esta ventana queda
   * tapada y WebKitGTK frena sus relojes). */
  | { ev: "idle" };

/**
 * La estela, del lado de la pantallita.
 * El ayudante dibuja y cuenta los trazos (`daimon-estela`); acá se decide cuándo termina y qué
 * se manda: la pantalla con los trazos encima, como "lo señalado" del próximo mensaje.
 */
export function useEstela(options: { onAsk: () => void; onError: (cause: unknown) => void }) {
  const [mode, setMode] = useState<EstelaMode | null>(null);
  const [pointer, setPointer] = useState<Point | null>(null);
  // La capa a la vista. Hablando puede apagarse antes de soltar Alt+Z (la espera), y Daimon no
  // puede seguir diciendo que mira.
  const [layerOn, setLayerOn] = useState(false);
  const modeRef = useRef<EstelaMode | null>(null);
  const strokes = useRef<Stroke[]>([]);
  const starting = useRef<Promise<void>>(Promise.resolve());
  const latest = useRef(options);
  useEffect(() => {
    latest.current = options;
  });

  const setBoth = (next: EstelaMode | null) => {
    modeRef.current = next;
    setMode(next);
    if (next === null) {
      setPointer(null);
      setLayerOn(false);
    }
  };


  /** Apaga la capa y devuelve lo dibujado. */
  const turnOff = useCallback(async (): Promise<Stroke[]> => {
    const drawn = strokes.current;
    strokes.current = [];
    setBoth(null);
    await stopLayer();
    return drawn;
  }, []);

  /** Siempre manda apagar, aunque acá se crea apagada: la capa que toma el mouse no puede
   * quedar prendida por un desacuerdo entre los dos lados (revisión final, C1). */
  const cancel = useCallback(() => {
    void turnOff();
  }, [turnOff]);

  const start = useCallback(
    async (next: EstelaMode) => {
      const current = modeRef.current;
      if (current === next) return;
      // Mirando para escribir, mantener Alt+Z la vuelve la de hablar: no se apaga.
      if (current === "texto" && next === "voz") {
        setBoth("voz");
        return;
      }
      strokes.current = [];
      setBoth(next);
      const run = (async () => {
        // Primero, que se pueda dibujar: si no (sin XWayland), no se pide la pantalla para nada.
        await command("estela_ready");
        // El diálogo del sistema (la primera vez) sale ANTES de la capa: nunca queda debajo.
        await openScreenStream();
        // Cancelada mientras el sistema preguntaba: no se prende.
        if (modeRef.current !== next) return;
        await command("estela_start", { mode: next });
        setLayerOn(true);
      })();
      starting.current = run.catch(() => {});
      try {
        await run;
      } catch (cause) {
        strokes.current = [];
        setBoth(null);
        latest.current.onError(cause);
      }
    },
    [],
  );

  const finish = useCallback(async (): Promise<boolean> => {
    // Soltaron Alt+Z enseguida: se espera a que la capa termine de prenderse para apagarla.
    await starting.current;
    if (modeRef.current === null) return false;
    const drawn = await turnOff();
    if (drawn.length === 0) return false;
    try {
      const image = await composeMarkedFrame(await grabScreens(), drawn);
      if (!image) return false;
      // Con el centro de lo marcado (en el escritorio): ahí actúa Daimon si se le pide arreglarlo.
      await sendPointedFrame(image, strokesCenter(drawn));
      return true;
    } catch (cause) {
      latest.current.onError(cause);
      return false;
    }
  }, [turnOff]);

  useEffect(() => {
    const onHelper = (event: Event) => {
      let told: HelperEvent;
      try {
        told = JSON.parse((event as CustomEvent<string>).detail) as HelperEvent;
      } catch (cause) {
        logger.warn("Un aviso de la estela que no se entiende:", cause);
        return;
      }
      if (told.ev === "cancel") {
        cancel();
        return;
      }
      if (modeRef.current === null) return;
      if (told.ev === "idle") {
        // Hablando, lo dibujado se guarda para el final de Alt+Z; escribiendo, se descarta.
        if (modeRef.current === "voz") {
          setPointer(null);
          setLayerOn(false);
          void stopLayer();
        } else cancel();
      } else if (told.ev === "pointer") setPointer([told.x, told.y]);
      else if (told.ev === "stroke") {
        strokes.current = [...strokes.current, { points: told.points }];
        if (modeRef.current === "texto") {
          void finish().then((sent) => {
            if (sent) latest.current.onAsk();
          });
        }
      }
    };
    window.addEventListener("daimon-estela", onHelper);
    return () => window.removeEventListener("daimon-estela", onHelper);
  }, [cancel, finish]);

  return { mode, looking: mode !== null && layerOn, pointer, start, finish, cancel };
}

/** El centro de la caja que encierra todos los trazos, en coordenadas del escritorio. */
function strokesCenter(strokes: Stroke[]): [number, number] {
  const points = strokes.flatMap((stroke) => stroke.points);
  const xs = points.map(([x]) => x);
  const ys = points.map(([, y]) => y);
  return [Math.round((Math.min(...xs) + Math.max(...xs)) / 2), Math.round((Math.min(...ys) + Math.max(...ys)) / 2)];
}
