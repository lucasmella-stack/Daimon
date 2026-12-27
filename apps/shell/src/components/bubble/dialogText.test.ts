import { describe, expect, it } from "vitest";

import { charAmplitude, charDelay, pagePauseMs, showMs, splitPages } from "./dialogText";

describe("splitPages: el texto en páginas del globo, como en los juegos", () => {
  it("un texto corto es una sola página", () => {
    expect(splitPages("Hola, ¿en qué te ayudo?", 120)).toEqual(["Hola, ¿en qué te ayudo?"]);
  });

  it("corta entre palabras, nunca en el medio de una", () => {
    const pages = splitPages("uno dos tres cuatro cinco seis siete", 14);
    expect(pages).toEqual(["uno dos tres", "cuatro cinco", "seis siete"]);
    expect(pages.every((page) => page.length <= 14)).toBe(true);
  });

  it("prefiere cortar al final de una oración si cae dentro de la página", () => {
    const pages = splitPages("Primera frase corta. Segunda frase que sigue un poco más", 40);
    expect(pages[0]).toBe("Primera frase corta.");
  });

  it("un párrafo nuevo arranca página nueva", () => {
    expect(splitPages("Arriba.\n\nAbajo.", 120)).toEqual(["Arriba.", "Abajo."]);
  });

  it("una palabra más larga que la página se corta igual (una URL)", () => {
    const pages = splitPages("https://ejemplo.com/una/ruta/larguisima", 10);
    expect(pages.every((page) => page.length <= 10)).toBe(true);
    expect(pages.join("")).toBe("https://ejemplo.com/una/ruta/larguisima");
  });

  it("sin texto, ninguna página", () => {
    expect(splitPages("   ", 120)).toEqual([]);
  });
});

describe("charDelay: el ritmo del tipeo", () => {
  // «va muy lento». Medido en la app: el globo escribiendo era la mitad de la espera
  // (113 letras, ~3,8 s después de que el turno ya había terminado).
  it("una respuesta de dos oraciones termina de escribirse en menos de 1,8 s, y se sigue viendo tipear", () => {
    const reply = "Un pulpo tiene tres corazones y la sangre azul. Dos bombean a las branquias, y uno al resto del cuerpo.";
    const typing = [...reply].reduce((total, char) => total + charDelay(char), 0);
    expect(typing).toBeLessThan(1800);
    expect(typing).toBeGreaterThan(800);
  });


  it("las letras van parejas", () => {
    expect(charDelay("a")).toBe(charDelay("b"));
  });

  it("después de un punto hay una pausa más larga que después de una coma", () => {
    expect(charDelay(".")).toBeGreaterThan(charDelay(","));
    expect(charDelay(",")).toBeGreaterThan(charDelay("a"));
  });
});

describe("charAmplitude: cuánto se mueven los ojos con cada letra, como si hablara", () => {
  it("las vocales abren más que las consonantes", () => {
    expect(charAmplitude("a")).toBeGreaterThan(charAmplitude("t"));
    expect(charAmplitude("É")).toBe(charAmplitude("a"));
  });

  it("en los espacios y los signos se cierran", () => {
    expect(charAmplitude(" ")).toBe(0);
    expect(charAmplitude(".")).toBe(0);
    expect(charAmplitude(",")).toBe(0);
  });
});

// 18/12: tres segundos fijos no alcanzaban para leer una página entera del globo.
describe("pagePauseMs y showMs: cuánto se queda cada página", () => {
  it("una página corta espera la pausa mínima y una larga, lo que lleva leerla", () => {
    expect(pagePauseMs("Listo.", 3000)).toBe(3000);
    expect(pagePauseMs("x".repeat(150), 3000)).toBeGreaterThan(6000);
  });

  it("mostrar una respuesta de tres páginas lleva más que una de una", () => {
    const one = "Listo.";
    const three = `${"Primera parte de la respuesta. ".repeat(5)}\n\n${"Segunda. ".repeat(10)}\n\nFin.`;
    expect(showMs(one, 3000)).toBeGreaterThanOrEqual(3000);
    expect(showMs(three, 3000)).toBeGreaterThan(showMs(one, 3000) + 6000);
  });
});
