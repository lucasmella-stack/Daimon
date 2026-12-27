import { describe, expect, it } from "vitest";

import android from "./speechWatch.android-28-11.json";
import { LONGEST_MS, NOTHING_MS, QUIET_MS, startSpeechWatch, watchSpeech, type SpeechVerdict } from "@daimon/core";

/** Pasa lecturas de nivel (dBFS) cada 100 ms y devuelve el veredicto de cada una. */
function feed(levels: (number | undefined)[]): SpeechVerdict[] {
  let watch = startSpeechWatch(0);
  return levels.map((level, index) => {
    const step = watchSpeech(watch, level, (index + 1) * 100);
    watch = step.watch;
    return step.verdict;
  });
}

const quiet = (ms: number, level = -58) => Array<number>(ms / 100).fill(level);

describe("watchSpeech", () => {
  it("cierra lo dicho después de un silencio, no antes", () => {
    const verdicts = feed([...quiet(500), -25, -22, -28, ...quiet(QUIET_MS + 100)]);
    expect(verdicts.indexOf("done")).toBeGreaterThan(0);
    // El silencio cuenta desde la primera lectura callada después de hablar.
    const firstQuiet = 8;
    expect(verdicts.slice(0, firstQuiet + QUIET_MS / 100)).not.toContain("done");
  });

  it("una pausa corta en medio de una frase no la corta", () => {
    const verdicts = feed([...quiet(300), -24, -26, ...quiet(800), -25, -23, ...quiet(QUIET_MS + 100)]);
    expect(verdicts.filter((v) => v === "done")).toHaveLength(1);
    expect(verdicts.indexOf("done")).toBeGreaterThan(3 + 2 + 8 + 2);
  });

  it("el ruido de fondo parejo no es habla, aunque sea fuerte", () => {
    const verdicts = feed(quiet(NOTHING_MS + 100, -35));
    expect(verdicts).not.toContain("done");
    expect(verdicts.at(-1)).toBe("nothing");
  });

  it("un micrófono mudo (-160) no vuelve habla cualquier cosa", () => {
    const verdicts = feed([-160, -160, -60, -58, ...quiet(QUIET_MS + 200)]);
    expect(verdicts).not.toContain("done");
  });

  it("sin lecturas, sólo valen los plazos", () => {
    expect(feed(Array(NOTHING_MS / 100 + 1).fill(undefined)).at(-1)).toBe("nothing");
  });

  it("quien habla sin parar se corta en el plazo máximo", () => {
    const verdicts = feed([...quiet(200), ...Array<number>(LONGEST_MS / 100).fill(-20)]);
    expect(verdicts.at(-1)).toBe("done");
  });

  it("en Android un -160 suelto (ninguna muestra nueva) no hunde el piso: el ruido de la pieza no cuenta como habla", () => {
    // El grabador de Android da -160 cuando no hubo muestras desde la lectura anterior; con eso el
    // piso quedaba en -65 y una pieza a -40 contaba como habla para siempre.
    const room = (ms: number) => Array.from({ length: ms / 100 }, (_, i) => (i % 4 === 0 ? -160 : -40));
    const verdicts = feed([...room(600), -18, -16, -20, ...room(QUIET_MS + 400)]);
    expect(verdicts).toContain("done");
  });

  describe("con los niveles reales del teléfono del autor (28/11, Android)", () => {
    // Cada lectura es la que dio el grabador cada 100 ms en una charla de verdad.
    it("el primer turno corta cuando queda sólo el ruido de la pieza", () => {
      const verdicts = feed([...android.turn1, ...Array<number>(QUIET_MS / 100 + 2).fill(-24)]);
      expect(verdicts).toContain("done");
      // Mientras hablaba (las lecturas de -18 a -21), no.
      expect(verdicts.slice(0, 12)).not.toContain("done");
    });

    it("el segundo turno, con la pieza 10 dB más fuerte, también corta: antes escuchaba para siempre", () => {
      const verdicts = feed(android.turn2);
      const done = verdicts.indexOf("done");
      expect(done).toBeGreaterThan(25); // después de lo que dijo (las lecturas 24 y 25)
      expect(done).toBeLessThan(25 + QUIET_MS / 100 + 6);
    });
  });
});

