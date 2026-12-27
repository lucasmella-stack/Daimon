// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render } from "@testing-library/react";

import { CodeEditor } from "./CodeEditor";

afterEach(cleanup);

/**
 * Con dos copias de `@codemirror/state` (los lenguajes con una, `@uiw/react-codemirror` con otra),
 * abrir cualquier archivo tiraba abajo el Editor: «Unrecognized extension value in extension set»
 * (visto en la app el 16/11; venía desde la suba de dependencias del 31/10). `pnpm-workspace.yaml`
 * fija una sola.
 */
describe("CodeEditor", () => {
  it.each(["precios.py", "README.md", "main.ts", "lib.rs"])("abre %s sin romperse", (path) => {
    const { container } = render(
      <CodeEditor path={path} value={"hola = 1\n"} onChange={() => {}} theme="dark" />,
    );
    expect(container.querySelector(".cm-content")?.textContent).toContain("hola = 1");
  });
});
