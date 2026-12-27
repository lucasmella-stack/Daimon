import { describe, expect, it } from "vitest";

import { typeText, zoom } from "./screenCommands";

/** La página del visor, con lo justo que tocan los comandos. */
function page(selected = false) {
  const field = { value: "___", sent: 0, dispatchEvent: () => (field.sent += 1) };
  const mode = { value: "scale", dispatchEvent: () => true };
  const drag = { clicks: 0, classList: { contains: () => selected }, click: () => (drag.clicks += 1) };
  const ids: Record<string, unknown> = { noVNC_keyboardinput: field, noVNC_setting_resize: mode, noVNC_view_drag_button: drag };
  const run = (code: string) => new Function("document", "Event", code)({ getElementById: (id: string) => ids[id] ?? null }, class {});
  return { field, mode, drag, run };
}

describe("los comandos del escritorio", () => {
  it("escribe el texto tal cual, con comillas, barras y acentos, sin que se vuelva código", () => {
    const { field, run } = page();
    const text = "ñ\"'`\\ ${1+1}</script>\u2028fin";
    run(typeText(text));
    expect(field.value).toBe(`___${text}`);
    expect(field.sent).toBe(1);
  });

  it("acercar va a tamaño real con arrastre; alejar no lo vuelve a prender", () => {
    const near = page();
    near.run(zoom(true));
    expect([near.mode.value, near.drag.clicks]).toEqual(["off", 1]);
    const far = page();
    far.run(zoom(false));
    expect([far.mode.value, far.drag.clicks]).toEqual(["scale", 0]);
  });
});
