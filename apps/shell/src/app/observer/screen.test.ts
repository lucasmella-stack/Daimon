// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";

import { focusText, screenText } from "./screen";

afterEach(() => {
  document.body.innerHTML = "";
});

describe("screenText: lo que la persona tiene delante", () => {
  it("lee el contenido de la app, compacto, sin la barra lateral", () => {
    document.body.innerHTML = `<aside>Kernel misMEM Agentes</aside><main><h2>Proveedores</h2>   <p>DeepSeek   en uso</p>\n\n<p>2 tests fallando</p></main>`;
    expect(screenText()).toBe("Proveedores DeepSeek en uso\n2 tests fallando");
  });

  // Si se leyera a sí mismo, cada idea alimentaría a la siguiente.
  it("no se lee a sí mismo ni a la ayuda, ni lo que está oculto", () => {
    document.body.innerHTML = `<main><p>Editor</p><div data-observer-ui>Mi idea anterior</div><div data-help-ui>Hola, ¿en qué te ayudo?</div><span aria-hidden="true">▼</span><style>.x{}</style></main>`;
    expect(screenText()).toBe("Editor");
  });

  it("recorta una pantalla enorme y no falla sin contenido", () => {
    document.body.innerHTML = `<main>${"palabra ".repeat(5000)}</main>`;
    expect(screenText().length).toBe(6000);
    document.body.innerHTML = "";
    expect(screenText()).toBe("");
  });
});

describe("focusText: dónde está la atención", () => {
  it("lo que se está escribiendo, con el nombre del campo", () => {
    document.body.innerHTML = `<main><textarea aria-label="Mensaje">arreglá el test del lanzador</textarea></main>`;
    (document.querySelector("textarea") as HTMLTextAreaElement).focus();
    expect(focusText()).toBe("Mensaje: arreglá el test del lanzador");
  });

  // Una API key pegada en un campo de contraseña no viaja como "contexto".
  it("nunca el contenido de un campo de contraseña", () => {
    document.body.innerHTML = `<main><input type="password" placeholder="API key de Groq" value="gsk_secreta_123" /></main>`;
    (document.querySelector("input") as HTMLInputElement).focus();
    expect(focusText()).toBe("API key de Groq");
    expect(focusText()).not.toContain("gsk_secreta");
  });

  it("sin foco ni selección no hay nada que decir", () => {
    document.body.innerHTML = `<main><p>Nada</p></main>`;
    expect(focusText()).toBeNull();
  });
});

describe("lo privado no se lee nunca", () => {
  it('no lee lo que está marcado como privado', () => {
    document.body.innerHTML = '<main><p>Hola</p><div data-private=""><p>Criás alpacas</p></div><p>Chau</p></main>';
    const text = screenText();
    expect(text).toContain('Hola');
    expect(text).toContain('Chau');
    expect(text).not.toContain('alpacas');
  });

  it('un campo con foco dentro de algo privado no cuenta como atención', () => {
    document.body.innerHTML = '<main><div data-private=""><textarea aria-label="A qué te dedicás">Sonidista</textarea></div></main>';
    document.querySelector('textarea')!.focus();
    expect(focusText()).toBeNull();
  });

  it('lo seleccionado dentro de algo privado no cuenta como atención', () => {
    document.body.innerHTML = '<main><p id="pub">Hola</p><div data-private=""><p id="priv">Criás alpacas</p></div></main>';
    const select = (id: string) => {
      const range = document.createRange();
      range.selectNodeContents(document.getElementById(id)!);
      const selection = document.getSelection()!;
      selection.removeAllRanges();
      selection.addRange(range);
    };

    select('priv');
    expect(focusText()).toBeNull();
    select('pub');
    expect(focusText()).toBe('Hola');
  });

  it('una selección que atraviesa algo privado tampoco se lee', () => {
    document.body.innerHTML =
      '<main><p id="a">Hola</p><div data-private=""><p>Criás alpacas</p></div><p id="b">Chau</p></main>';
    const range = document.createRange();
    range.setStart(document.getElementById('a')!.firstChild!, 0);
    range.setEnd(document.getElementById('b')!.firstChild!, 4);
    const selection = document.getSelection()!;
    selection.removeAllRanges();
    selection.addRange(range);

    expect(selection.toString()).toContain('alpacas');
    expect(focusText()).toBeNull();
  });
});
