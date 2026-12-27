// @vitest-environment jsdom
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

vi.mock("../bubble/CrtMonitor", () => ({
  CrtMonitor: ({ state, amplitude }: { state: string; amplitude: number }) => (
    <div data-testid="monitor" data-state={state} data-amplitude={amplitude} />
  ),
}));

import { setHelpOpen } from "../../hooks/useHelpOpen";
import { DaimonHelp } from "./DaimonHelp";

beforeAll(() => {
  window.matchMedia = ((query: string) => ({ matches: query.includes("reduce"), media: query, addEventListener: () => {}, removeEventListener: () => {} })) as unknown as typeof window.matchMedia;
});
afterEach(() => {
  cleanup();
  act(() => setHelpOpen(false));
});

function setup(ask = vi.fn(async (_question: string): Promise<string | null> => "Sirve para probar si el kernel contesta.")) {
  const appAction = vi.fn();
  render(
    <>
      <button type="button" aria-label="Probar el kernel" onClick={appAction}>Probar</button>
      <DaimonHelp corner="bottom-right" section="Cerebro → Kernel" ask={ask} />
    </>,
  );
  return { ask, appAction };
}

const open = () => act(() => setHelpOpen(true));

describe("DaimonHelp: Daimon sale y explica lo que señalás", () => {
  it("al abrirla saluda y pide que señales algo", () => {
    setup();
    open();
    expect(screen.getByRole("status").textContent).toContain("¿en qué puedo ayudarte?");
  });

  it("la burbuja va un tono más clara que la app, para que se distinga", () => {
    setup();
    open();
    // Desde el 15/12 la caja envuelve el texto y las opciones: la clase la lleva ella, no el botón.
    const bubble = screen.getByRole("button", { name: /Respuesta de Daimon/ }).closest(".gb-box");
    expect(bubble?.className).toContain("gb-lifted");
  });

  it("la caja va al costado del monitor, del lado que da a la pantalla", () => {
    setup();
    open();
    const help = screen.getByTestId("daimon-help");
    const box = screen.getByTestId("help-bubble");
    // Con Daimon en el rincón de la derecha, la caja queda a su izquierda, a la altura del monitor.
    expect(help.className).toContain("bottom-4 right-4");
    expect(box.className).toContain("right-full");
    expect(box.className).toContain("bottom-2");
  });

  it("se arrastra a otro lugar, queda ahí la próxima vez y la caja se da vuelta hacia el centro", () => {
    localStorage.clear();
    Object.defineProperty(window, "innerWidth", { configurable: true, value: 1200 });
    Object.defineProperty(window, "innerHeight", { configurable: true, value: 900 });
    setup();
    open();
    const handle = screen.getByTestId("help-handle");
    handle.getBoundingClientRect = () => ({ left: 1000, top: 700, width: 150, height: 180 }) as DOMRect;
    fireEvent.pointerDown(handle, { button: 0, clientX: 1010, clientY: 710, pointerId: 1 });
    fireEvent.pointerMove(handle, { clientX: 110, clientY: 60, pointerId: 1 });
    fireEvent.pointerUp(handle, { clientX: 110, clientY: 60, pointerId: 1 });
    const help = screen.getByTestId("daimon-help");
    expect(help.style.left).toBe("100px");
    expect(help.style.top).toBe("50px");
    expect(help.className).not.toContain("bottom-4");
    // Arriba a la izquierda: la caja va a la derecha y para abajo.
    const box = screen.getByTestId("help-bubble");
    expect(box.className).toContain("left-full");
    expect(box.className).toContain("top-8");
    expect(JSON.parse(localStorage.getItem("daimon.help.position") ?? "null")).toEqual({ x: 100, y: 50 });
    // La X no arrastra: cierra.
    fireEvent.pointerDown(screen.getByRole("button", { name: "Cerrar la ayuda" }), { button: 0, clientX: 5, clientY: 5, pointerId: 2 });
    fireEvent.pointerMove(handle, { clientX: 600, clientY: 600, pointerId: 2 });
    expect(help.style.left).toBe("100px");
    cleanup();
    act(() => setHelpOpen(false));
    setup();
    open();
    expect(screen.getByTestId("daimon-help").style.left).toBe("100px");
    localStorage.clear();
  });

  it("señalar con el clic no ejecuta el botón: le pregunta al modelo qué es y lo explica", async () => {
    const { ask, appAction } = setup();
    open();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Probar el kernel" }));
    });
    expect(appAction).not.toHaveBeenCalled();
    expect(ask).toHaveBeenCalledTimes(1);
    expect(ask.mock.calls[0]![0]).toContain("Probar el kernel");
    expect(ask.mock.calls[0]![0]).toContain("Cerebro → Kernel");
    await waitFor(() => expect(screen.getByRole("status").textContent).toBe("Sirve para probar si el kernel contesta."));
  });

  it("lo señalado queda marcado mientras Daimon lo explica, aunque el mouse se vaya, y se apaga al cerrar", async () => {
    let answer: (text: string) => void = () => {};
    setup(vi.fn((_question: string) => new Promise<string | null>((resolve) => (answer = resolve))));
    open();
    expect(screen.queryByTestId("help-pinned")).toBeNull();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Probar el kernel" }));
    });
    // Pensando: ya está marcado.
    expect(screen.getByTestId("help-pinned")).toBeTruthy();
    fireEvent.mouseMove(document.body);
    await act(async () => answer("Sirve para probar el kernel."));
    // Hablando, con el mouse en otro lado: sigue marcado.
    expect(screen.getByTestId("help-pinned")).toBeTruthy();
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByTestId("help-pinned")).toBeNull();
    // Al volver a abrir no queda marcado lo de la vez anterior.
    open();
    expect(screen.queryByTestId("help-pinned")).toBeNull();
  });

  it("si el modelo no contesta, lo dice en vez de quedarse pensando", async () => {
    setup(vi.fn(async (_question: string): Promise<string | null> => null));
    open();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Probar el kernel" }));
    });
    await waitFor(() => expect(screen.getByRole("status").textContent).toMatch(/no pude/i));
  });

  it("Esc la cierra y la app vuelve a responder a los clics", async () => {
    const { ask, appAction } = setup();
    open();
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("status")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Probar el kernel" }));
    expect(appAction).toHaveBeenCalledTimes(1);
    expect(ask).not.toHaveBeenCalled();
  });

  it("los controles de la propia ayuda no se explican: la X la cierra", () => {
    const { ask } = setup();
    open();
    fireEvent.click(screen.getByRole("button", { name: "Cerrar la ayuda" }));
    expect(ask).not.toHaveBeenCalled();
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("aparece en el rincón elegido", () => {
    render(<DaimonHelp corner="bottom-left" section="Chat" ask={vi.fn()} />);
    open();
    expect(screen.getByTestId("daimon-help").className).toContain("left-4");
  });

  // Se abre desde "Ayuda" en el Cerebro: cerrada no deja nada flotando.
  it("cerrada no deja ningún botón flotando sobre la app", () => {
    render(<DaimonHelp corner="bottom-right" section="Chat" ask={vi.fn()} />);
    expect(screen.queryByTestId("daimon-help")).toBeNull();
    expect(screen.queryByRole("button", { name: /ayuda/i })).toBeNull();
  });

  it("mueve los ojos mientras escribe y los deja quietos al terminar", async () => {
    window.matchMedia = ((query: string) => ({ matches: false, media: query, addEventListener: () => {}, removeEventListener: () => {} })) as unknown as typeof window.matchMedia;
    vi.useFakeTimers();
    try {
      setup();
      open();
      act(() => vi.advanceTimersByTime(40));
      expect(screen.getByTestId("monitor").dataset.state).toBe("speaking");
      act(() => vi.advanceTimersByTime(20000));
      expect(screen.getByTestId("monitor").dataset.state).toBe("idle");
    } finally {
      vi.useRealTimers();
      window.matchMedia = ((query: string) => ({ matches: query.includes("reduce"), media: query, addEventListener: () => {}, removeEventListener: () => {} })) as unknown as typeof window.matchMedia;
    }
  });
});
