// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";

import { helpQuestion, helpTarget } from "./helpTarget";

afterEach(() => {
  document.body.innerHTML = "";
});

const mount = (html: string) => {
  document.body.innerHTML = html;
  return document.body;
};

describe("helpTarget: qué señalaste con el clic", () => {
  it("un botón se nombra por su etiqueta accesible, aunque el clic caiga en el ícono", () => {
    mount(`<button aria-label="Probar el kernel"><svg id="icono"></svg></button>`);
    const target = helpTarget(document.getElementById("icono")!);
    expect(target).toMatchObject({ label: "Probar el kernel", kind: "botón" });
  });

  it("sin etiqueta, usa el texto visible, recortado", () => {
    mount(`<button><span id="t">Nuevo</span></button>`);
    expect(helpTarget(document.getElementById("t")!)?.label).toBe("Nuevo");
  });

  it("suma la región y el grupo donde está, para que el modelo sepa de qué parte hablamos", () => {
    mount(`
      <section aria-label="Salud del equipo">
        <p class="text-2xs uppercase">Conectado</p>
        <div><span id="voz">Voz</span></div>
      </section>`);
    expect(helpTarget(document.getElementById("voz")!)).toMatchObject({ label: "Voz", region: "Salud del equipo" });
  });

  it("un campo de texto se nombra por su placeholder", () => {
    mount(`<input id="i" placeholder="Escribe un mensaje..." />`);
    expect(helpTarget(document.getElementById("i")!)).toMatchObject({ label: "Escribe un mensaje...", kind: "campo de texto" });
  });

  it("lo de la propia ayuda no se explica", () => {
    mount(`<div data-help-ui><button id="x" aria-label="Cerrar la ayuda"></button></div>`);
    expect(helpTarget(document.getElementById("x")!)).toBeNull();
  });

  it("el fondo vacío no es nada que explicar", () => {
    mount(`<div id="fondo"></div>`);
    expect(helpTarget(document.getElementById("fondo")!)).toBeNull();
  });
});

describe("helpTarget: el contexto de alrededor", () => {
  it("separa los textos vecinos en vez de pegarlos", () => {
    mount(`<nav><button id="k">Kernel</button><button>Agentes</button><button>misMEM</button></nav>`);
    expect(helpTarget(document.getElementById("k")!)?.text).toBe("Kernel · Agentes · misMEM");
  });
});

describe("helpQuestion: lo que se le pregunta al modelo", () => {
  it("lleva qué es, dónde está y en qué sección, y pide una explicación corta", () => {
    const question = helpQuestion(
      { label: "Probar el kernel", kind: "botón", region: "Prueba en vivo", text: "" },
      "Cerebro → Kernel",
    );
    expect(question).toContain("Probar el kernel");
    expect(question).toContain("botón");
    expect(question).toContain("Prueba en vivo");
    expect(question).toContain("Cerebro → Kernel");
  });
});

describe("helpTarget: lo privado no sale por la ayuda", () => {
  it('de algo privado no se lleva el texto: sólo dice qué es', () => {
    document.body.innerHTML = '<main><div data-private=""><p id="x">Criás alpacas en Tandil</p></div></main>';
    const target = helpTarget(document.getElementById('x')!);
    expect(target).not.toBeNull();
    expect(JSON.stringify(target)).not.toContain('alpacas');
    expect(target!.label).toBe('algo con datos privados');
    expect(target!.text).toBe('');
  });

  it('al señalar un contenedor, lo privado que tiene adentro no entra ni en el nombre ni en el contexto', () => {
    document.body.innerHTML =
      '<main><div id="lista"><div data-private=""><p>Criás alpacas en Tandil</p></div><p>Usás pnpm</p></div></main>';
    const target = helpTarget(document.getElementById('lista')!);
    expect(JSON.stringify(target)).not.toContain('alpacas');
    expect(target!.label).toBe('Usás pnpm');
  });

  it('el vecino privado de lo señalado no entra en el contexto', () => {
    document.body.innerHTML =
      '<main><div><button id="b">Enviar</button><div data-private=""><p>Criás alpacas</p></div><span>Chat</span></div></main>';
    const target = helpTarget(document.getElementById('b')!);
    expect(target!.label).toBe('Enviar');
    expect(target!.text).toContain('Chat');
    expect(target!.text).not.toContain('alpacas');
  });

  it('de un campo privado dice cómo se llama, no qué tiene escrito', () => {
    document.body.innerHTML =
      '<main><div data-private=""><textarea id="t" aria-label="A qué te dedicás">Sonidista</textarea></div></main>';
    const target = helpTarget(document.getElementById('t')!);
    expect(target!.label).toBe('A qué te dedicás');
    expect(JSON.stringify(target)).not.toContain('Sonidista');
  });
});
