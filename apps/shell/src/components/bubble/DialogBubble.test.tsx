// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";

import { DialogBubble } from "./DialogBubble";
import { charDelay } from "./dialogText";

const visible = () => screen.getByTestId("dialog-text").textContent;

beforeEach(() => {
  vi.useFakeTimers();
  window.matchMedia = ((query: string) => ({ matches: false, media: query, addEventListener: () => {}, removeEventListener: () => {} })) as unknown as typeof window.matchMedia;
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("DialogBubble: la respuesta se escribe como en los juegos", () => {
  it("arranca vacía y va apareciendo letra por letra", () => {
    render(<DialogBubble text="Hola Lucas" />);
    expect(visible()).toBe("");
    act(() => vi.advanceTimersByTime(charDelay("a") * 3));
    expect(visible()).toBe("Hola");
    act(() => vi.advanceTimersByTime(5000));
    expect(visible()).toBe("Hola Lucas");
  });

  // 18/12: la respuesta llega a pedazos mientras la nube escribe. Cada pedazo volvía el globo a cero.
  it("si la respuesta crece mientras llega, sigue escribiendo desde donde iba", () => {
    const view = render(<DialogBubble text="Un pulpo" />);
    act(() => vi.advanceTimersByTime(2000));
    expect(visible()).toBe("Un pulpo");
    view.rerender(<DialogBubble text="Un pulpo tiene tres corazones." />);
    expect(visible()).toBe("Un pulpo");
    act(() => vi.advanceTimersByTime(charDelay("a") * 2));
    expect(visible()?.startsWith("Un pulpo ")).toBe(true);
    act(() => vi.advanceTimersByTime(2000));
    expect(visible()).toBe("Un pulpo tiene tres corazones.");
  });

  it("una respuesta distinta (no la continuación) empieza de cero", () => {
    const view = render(<DialogBubble text="Un pulpo" />);
    act(() => vi.advanceTimersByTime(2000));
    view.rerender(<DialogBubble text="Otra cosa" />);
    expect(visible()).toBe("");
  });

  it("un clic mientras escribe completa la página de una", () => {
    render(<DialogBubble text="Hola Lucas, ¿qué hacemos hoy?" />);
    act(() => vi.advanceTimersByTime(60));
    fireEvent.click(screen.getByRole("button", { name: /respuesta de daimon/i }));
    expect(visible()).toBe("Hola Lucas, ¿qué hacemos hoy?");
    // Y el tipeo de atrás no vuelve a pisarla con menos letras.
    act(() => vi.advanceTimersByTime(200));
    expect(visible()).toBe("Hola Lucas, ¿qué hacemos hoy?");
  });

  it("con la página completa, el clic pasa a la siguiente y el ▼ avisa que hay más", () => {
    render(<DialogBubble text={"Primera página.\n\nSegunda página."} />);
    const bubble = screen.getByRole("button", { name: /respuesta de daimon/i });
    fireEvent.click(bubble); // completa la primera
    expect(visible()).toBe("Primera página.");
    expect(screen.getByTestId("dialog-more")).toBeTruthy();
    fireEvent.click(bubble); // pasa a la segunda
    act(() => vi.advanceTimersByTime(5000));
    expect(visible()).toBe("Segunda página.");
    expect(screen.queryByTestId("dialog-more")).toBeNull();
  });

  it("si no tocás nada, avanza solo después de la pausa", () => {
    render(<DialogBubble text={"Uno.\n\nDos."} autoAdvanceMs={3000} />);
    act(() => vi.advanceTimersByTime(1000)); // termina "Uno."
    expect(visible()).toBe("Uno.");
    act(() => vi.advanceTimersByTime(3000));
    act(() => vi.advanceTimersByTime(1000));
    expect(visible()).toBe("Dos.");
  });

  // 18/12: la respuesta del color estaba en la primera página, pasaba sola a los 3 s y quedaba
  // «por supuesto no toqué nada.» sin forma de volver.
  it("una página larga no pasa sola antes de que se pueda leer", () => {
    const first = "Miré la ventana que está al frente y el fondo es gris oscuro, casi negro, con el texto en blanco y una barra de arriba un poco más clara.";
    render(<DialogBubble text={`${first}\n\nFin.`} autoAdvanceMs={3000} />);
    fireEvent.click(screen.getByRole("button", { name: /respuesta de daimon/i })); // completa la primera
    act(() => vi.advanceTimersByTime(3500));
    expect(visible()).toBe(first);
    act(() => vi.advanceTimersByTime(first.length * 60));
    act(() => vi.advanceTimersByTime(1000));
    expect(visible()).toBe("Fin.");
  });

  it("en la última página, un clic vuelve a la primera y el ▲ lo avisa", () => {
    render(<DialogBubble text={"Primera página.\n\nSegunda página."} />);
    const bubble = screen.getByRole("button", { name: /respuesta de daimon/i });
    fireEvent.click(bubble); // completa la primera
    fireEvent.click(bubble); // pasa a la segunda
    act(() => vi.advanceTimersByTime(5000));
    expect(visible()).toBe("Segunda página.");
    expect(screen.getByTestId("dialog-back")).toBeTruthy();
    expect(screen.getByRole("button", { name: /tocá para volver al principio/i })).toBeTruthy();
    fireEvent.click(bubble);
    act(() => vi.advanceTimersByTime(5000));
    expect(visible()).toBe("Primera página.");
    expect(screen.queryByTestId("dialog-back")).toBeNull();
  });

  it("con una sola página no hay ▲ y el clic no la reescribe", () => {
    render(<DialogBubble text="Una sola." />);
    const bubble = screen.getByRole("button", { name: /respuesta de daimon/i });
    act(() => vi.advanceTimersByTime(2000));
    expect(screen.queryByTestId("dialog-back")).toBeNull();
    fireEvent.click(bubble);
    expect(visible()).toBe("Una sola.");
  });

  it("los lectores de pantalla reciben la respuesta entera, no letra por letra", () => {
    render(<DialogBubble text={"Uno.\n\nDos."} />);
    expect(screen.getByRole("status").textContent).toBe("Uno.\n\nDos.");
  });

  // Tres puntitos solos durante 9 s parecen un globo vacío: quien lo usa puede decir qué está haciendo.
  it("pensando puede decir qué está haciendo, al lado de los puntitos", () => {
    render(<DialogBubble text={null} thinking thinkingLabel="Mirando lo que estás haciendo…" />);
    expect(screen.getByLabelText("Daimon está pensando").textContent).toBe("Mirando lo que estás haciendo…");
  });

  it("pensando muestra los puntitos en vez de texto", () => {
    render(<DialogBubble text={null} thinking />);
    expect(screen.getByLabelText("Daimon está pensando")).toBeTruthy();
  });

  it("con movimiento reducido se ve la página entera de una", () => {
    window.matchMedia = ((query: string) => ({ matches: query.includes("reduce"), media: query, addEventListener: () => {}, removeEventListener: () => {} })) as unknown as typeof window.matchMedia;
    render(<DialogBubble text="Hola Lucas" />);
    expect(visible()).toBe("Hola Lucas");
  });

  it("una respuesta nueva vuelve a empezar desde la primera página", () => {
    const { rerender } = render(<DialogBubble text="Vieja." />);
    act(() => vi.advanceTimersByTime(5000));
    rerender(<DialogBubble text="Nueva." />);
    expect(visible()).toBe("");
    act(() => vi.advanceTimersByTime(5000));
    expect(visible()).toBe("Nueva.");
  });

  // Los ojos se mueven mientras escribe ("le da sentimiento").
  it("avisa cuánto abrir los ojos con cada letra y avisa cuando terminó de hablar", () => {
    const onSpeak = vi.fn();
    render(<DialogBubble text="Hola." onSpeak={onSpeak} />);
    act(() => vi.advanceTimersByTime(40));
    expect(onSpeak.mock.calls.some(([amp]) => (amp ?? 0) > 0)).toBe(true);
    act(() => vi.advanceTimersByTime(5000));
    expect(onSpeak.mock.calls.at(-1)![0]).toBeNull();
  });

  it("el clic que completa la página también termina de hablar", () => {
    const onSpeak = vi.fn();
    render(<DialogBubble text="Hola Lucas, ¿qué hacemos hoy?" onSpeak={onSpeak} />);
    act(() => vi.advanceTimersByTime(60));
    fireEvent.click(screen.getByRole("button", { name: /respuesta de daimon/i }));
    expect(onSpeak.mock.calls.at(-1)![0]).toBeNull();
  });
});

describe("DialogBubble: las opciones van adentro de la caja, como en los juegos", () => {
  it("muestra las opciones y cada una hace lo suyo", () => {
    const si = vi.fn();
    const no = vi.fn();
    render(
      <DialogBubble
        text="El código se cayó. ¿Lo reinicio?"
        choices={[
          { label: "Sí", onSelect: si },
          { label: "No", onSelect: no },
        ]}
      />,
    );
    const opciones = screen.getByRole("group", { name: "Opciones" });
    fireEvent.click(within(opciones).getByRole("button", { name: "Sí" }));
    expect(si).toHaveBeenCalledTimes(1);
    fireEvent.click(within(opciones).getByRole("button", { name: "No" }));
    expect(no).toHaveBeenCalledTimes(1);
  });

  it("una opción trabada no se puede tocar", () => {
    const si = vi.fn();
    render(<DialogBubble text="Reiniciando…" choices={[{ label: "Sí", onSelect: si, disabled: true }]} />);
    const boton = screen.getByRole("button", { name: "Sí" }) as HTMLButtonElement;
    expect(boton.disabled).toBe(true);
  });

  it("sin opciones no dibuja el grupo", () => {
    render(<DialogBubble text="Hola" />);
    expect(screen.queryByRole("group", { name: "Opciones" })).toBeNull();
  });
});
