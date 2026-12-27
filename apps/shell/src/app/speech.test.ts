import { describe, expect, it } from "vitest";

import { createSpokenSentenceFilter, MAX_SPOKEN_CHARS, speechText, spokenSentences } from "./speech";

describe("createSpokenSentenceFilter", () => {
  it("no dice nada de adentro de un bloque de código, aunque la línea no tenga marca", () => {
    // El comienzo real de una respuesta que se leyó entera en voz alta (2/11).
    const isSpeakable = createSpokenSentenceFilter();
    const said = [
      "Te armé una guía.",
      "```html\n<!DOCTYPE html>",
      ":root{ --bg:#0e1117;",
      "--card:#161b24;",
      "```",
      "Avisame si querés otra.",
    ].filter(isSpeakable);
    expect(said).toEqual(["Te armé una guía.", "Avisame si querés otra."]);
  });

  it("un bloque que nunca cierra calla el resto de la respuesta", () => {
    const isSpeakable = createSpokenSentenceFilter();
    expect(isSpeakable("```html")).toBe(false);
    expect(isSpeakable("body{ margin:0;")).toBe(false);
    expect(isSpeakable("Listo.")).toBe(false);
  });

  it("abrir y cerrar en la misma frase no deja el resto callado", () => {
    const isSpeakable = createSpokenSentenceFilter();
    expect(isSpeakable("Corré ```ls``` y fijate.")).toBe(false);
    expect(isSpeakable("Después contame.")).toBe(true);
  });

  it("tampoco dice etiquetas sueltas fuera de un bloque", () => {
    const isSpeakable = createSpokenSentenceFilter();
    expect(isSpeakable("<div class=\"x\">hola</div>")).toBe(false);
    expect(isSpeakable("Hola, ¿cómo va?")).toBe(true);
  });
});

describe("speechText", () => {
  it("saca los bloques de código y las etiquetas, y deja el texto", () => {
    expect(speechText("Listo. ```js\nconsole.log(1)\n``` Ya <b>está</b>.")).toBe("Listo. Ya está .");
  });

  it("un bloque que no se cerró (respuesta cortada) no se lee hasta el final", () => {
    expect(speechText("Mirá esto:\n```css\nbody { color: red }")).toBe("Mirá esto:");
  });
});

describe("spokenSentences", () => {
  it("corta la respuesta en oraciones, como el chat, y sin el código", () => {
    const reply =
      "Mañana tenés dentista a las diez de la mañana. ```js\nconsole.log(1)\n``` Después tenés la reunión con Nacho en la oficina. ¿Querés que te lo recuerde una hora antes?";

    expect(spokenSentences(reply)).toEqual([
      "Mañana tenés dentista a las diez de la mañana.",
      "Después tenés la reunión con Nacho en la oficina.",
      "¿Querés que te lo recuerde una hora antes?",
    ]);
  });

  it("respeta el tope total de lo que se dice", () => {
    const reply = Array.from({ length: 80 }, (_, i) => `Esta es la oración número ${i} de la respuesta.`).join(" ");

    const spoken = spokenSentences(reply).join(" ");
    expect(spoken.length).toBeLessThanOrEqual(MAX_SPOKEN_CHARS + 3);
    expect(spoken.startsWith("Esta es la oración número 0")).toBe(true);
  });

  it("una respuesta que es sólo código no dice nada", () => {
    expect(spokenSentences("```py\nprint(1)\n```")).toEqual([]);
  });
});
