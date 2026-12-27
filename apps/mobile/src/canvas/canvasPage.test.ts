import { describe, expect, it } from "vitest";

import { CANVAS_DRAFT, canvasDraft, canvasMayLoad, canvasPage, splitAnswer } from "./canvasPage";

const answer = "Acá va:\n```html\n<h1>Truco</h1><button>Cantar</button>\n```\nDecime si te gusta.";

describe("el canvas del teléfono", () => {
  it("separa lo que se lee del prototipo que se abre", () => {
    const { prose, artifacts } = splitAnswer(answer);
    expect(artifacts.map((artifact) => artifact.title)).toEqual(["Truco"]);
    expect(prose).toContain("Decime si te gusta.");
    expect(prose).not.toContain("<h1>");
  });

  it("mientras llega, el prototipo a medio escribir no se muestra como código", () => {
    const { prose, artifacts } = splitAnswer("Acá va:\n```html\n<h1>Tru");
    expect(artifacts).toHaveLength(1);
    expect(prose).toBe("Acá va:");
  });

  it("un código común queda en la charla", () => {
    const code = "```python\nprint(1)\n```";
    expect(splitAnswer(code)).toEqual({ prose: code, artifacts: [] });
  });

  it("el prototipo corre en un marco sin origen propio", () => {
    const page = canvasPage(splitAnswer(answer).artifacts[0]!);
    const sandbox = /<iframe[^>]* sandbox="([^"]*)"/.exec(page)?.[1];
    expect(sandbox).toContain("allow-scripts");
    expect(sandbox).not.toContain("allow-same-origin");
    // El HTML del modelo va adentro del marco, nunca suelto en la página de afuera.
    expect(page).not.toContain("<h1>Truco</h1>");
    expect(page).toContain("&lt;h1&gt;Truco&lt;/h1&gt;");
  });

  it("la ventana no navega a otro lado", () => {
    expect(canvasMayLoad("about:blank")).toBe(true);
    expect(canvasMayLoad("https://ejemplo.com")).toBe(false);
    expect(canvasMayLoad("http://100.64.0.1:8195/v1/chats")).toBe(false);
    expect(canvasMayLoad("file:///data/data/x")).toBe(false);
    expect(canvasMayLoad("intent://x")).toBe(false);
  });

  it("elegirlo en el + no borra lo escrito ni se repite", () => {
    expect(canvasDraft("")).toBe(CANVAS_DRAFT);
    expect(canvasDraft("un truco")).toBe(`${CANVAS_DRAFT}un truco`);
    expect(canvasDraft(canvasDraft("un truco"))).toBe(`${CANVAS_DRAFT}un truco`);
    expect(canvasDraft(CANVAS_DRAFT)).toBe(CANVAS_DRAFT);
  });
});
