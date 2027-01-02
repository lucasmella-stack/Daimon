// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { logger } from "../../app/logger";
import { BrowserPanel } from "./BrowserPanel";

const PIN = { slug: "diario", name: "El diario", url: "https://diario.example" };
/** Un host que sólo falla en la ruta que se le diga: `corte` no contesta, `500` contesta mal. */
function host(fails: string, how: "corte" | 500) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => {
      if (url.endsWith(fails)) {
        if (how === "corte") throw new TypeError("sin conexión");
        return new Response("{}", { status: how });
      }
      if (url.endsWith("/frame")) return new Response(null, { status: 204 });
      return new Response(JSON.stringify({ pins: [PIN] }));
    }),
  );
}

beforeEach(() => vi.spyOn(logger, "warn").mockImplementation(() => {}));
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe.each(["corte", 500] as const)("BrowserPanel: lo que falla queda en el registro (%s)", (how) => {
  const logged = (text: string) =>
    waitFor(() => expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining(text), expect.any(Error)));

  it("leer las páginas guardadas", async () => {
    host("/pins", how);
    render(<BrowserPanel onClose={() => {}} />);
    await logged("leer las páginas guardadas del navegador");
  });

  it("guardar una", async () => {
    host("/pin", how);
    render(<BrowserPanel onClose={() => {}} />);
    fireEvent.click(screen.getByRole("button", { name: /Fijar esta sesión/ }));
    await logged("guardar la página");
  });

  it("volver a abrirla", async () => {
    host("/resume", how);
    render(<BrowserPanel onClose={() => {}} />);
    const open = await waitFor(() => screen.getByRole("button", { name: "Sesiones fijadas" }));
    fireEvent.click(open);
    fireEvent.click(await screen.findByText("El diario"));
    await logged("abrir la página guardada");
  });

  it("ir a una página", async () => {
    host("/action", how);
    render(<BrowserPanel initialUrl="https://diario.example" onClose={() => {}} />);
    await logged("no hizo lo que se le pidió");
  });

  it("pedirle una tarea, y la persona se entera", async () => {
    host("/agent", how);
    const onAnswer = vi.fn();
    render(<BrowserPanel goal={{ id: 1, panel: "browser", text: "buscá el clima" }} onAnswer={onAnswer} onClose={() => {}} />);
    await logged("hacer la tarea del navegador");
    expect(onAnswer).toHaveBeenCalledWith("No pude completar la tarea.", null);
  });
});
