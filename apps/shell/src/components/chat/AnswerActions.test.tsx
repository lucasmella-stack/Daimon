// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";

import { answerTime } from "../../app/answerTime";
import { AnswerVoiceContext, type AnswerVoice } from "../../app/answerVoice";
import { AnswerActions } from "./AnswerActions";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

function voice(busy = false): AnswerVoice {
  return { speak: vi.fn(), stop: vi.fn(), busy };
}

describe("AnswerActions: los botones al pie de lo que contesta Daimon", () => {
  it("copia lo que contestó", async () => {
    const writeText = vi.fn(async () => undefined);
    Object.assign(navigator, { clipboard: { writeText } });
    render(<AnswerActions text="una respuesta" />);

    fireEvent.click(screen.getByTitle("Copiar"));

    expect(writeText).toHaveBeenCalledWith("una respuesta");
    expect(await screen.findByTitle("Copiado")).toBeTruthy();
  });

  it("sin voz no ofrece leer", () => {
    render(<AnswerActions text="una respuesta" />);
    expect(screen.queryByTitle("Leer en voz alta")).toBeNull();
  });

  it("al leer una respuesta privada lo avisa: con voz de nube el texto salía de la máquina", () => {
    const v = voice();
    render(
      <AnswerVoiceContext.Provider value={v}>
        <AnswerActions text="algo privado" isPrivate />
      </AnswerVoiceContext.Provider>,
    );

    fireEvent.click(screen.getByTitle("Leer en voz alta"));

    expect(v.speak).toHaveBeenCalledWith("algo privado", { private: true });
  });

  it("lee en voz alta y el mismo botón corta", () => {
    const v = voice();
    render(
      <AnswerVoiceContext.Provider value={v}>
        <AnswerActions text="una respuesta" />
      </AnswerVoiceContext.Provider>,
    );

    fireEvent.click(screen.getByTitle("Leer en voz alta"));
    expect(v.speak).toHaveBeenCalledWith("una respuesta", { private: false });

    fireEvent.click(screen.getByTitle("Dejar de leer"));
    expect(v.stop).toHaveBeenCalledTimes(1);
    expect(screen.getByTitle("Leer en voz alta")).toBeTruthy();
  });

  it("cuando la voz termina, el botón vuelve solo", () => {
    const speak = vi.fn();
    const stop = vi.fn();
    const tree = (busy: boolean) => (
      <AnswerVoiceContext.Provider value={{ speak, stop, busy }}>
        <AnswerActions text="una respuesta" />
      </AnswerVoiceContext.Provider>
    );
    const { rerender } = render(tree(false));
    fireEvent.click(screen.getByTitle("Leer en voz alta"));

    rerender(tree(true));
    expect(screen.getByTitle("Dejar de leer")).toBeTruthy();
    rerender(tree(false));

    expect(screen.getByTitle("Leer en voz alta")).toBeTruthy();
    expect(stop).not.toHaveBeenCalled();
  });

  it("si la voz nunca arranca, el botón no queda trabado", () => {
    vi.useFakeTimers();
    render(
      <AnswerVoiceContext.Provider value={voice()}>
        <AnswerActions text="una respuesta" />
      </AnswerVoiceContext.Provider>,
    );
    fireEvent.click(screen.getByTitle("Leer en voz alta"));
    expect(screen.getByTitle("Dejar de leer")).toBeTruthy();

    act(() => {
      vi.advanceTimersByTime(20_000);
    });

    expect(screen.getByTitle("Leer en voz alta")).toBeTruthy();
  });

  it("muestra la hora sólo si se sabe", () => {
    const { container } = render(<AnswerActions text="x" />);
    expect(container.querySelector("time")).toBeNull();
    cleanup();

    render(<AnswerActions text="x" at={Date.now()} />);
    expect(screen.getByText("Ahora")).toBeTruthy();
  });
});

describe("AnswerActions: bifurcar y fijar", () => {
  it("sin sesión que los sostenga no se ofrecen", () => {
    render(<AnswerActions text="x" />);
    expect(screen.queryByTitle("Seguir desde acá en una sesión nueva")).toBeNull();
    expect(screen.queryByTitle("Fijar la sesión arriba")).toBeNull();
  });

  it("bifurca y fija; fijada, el mismo botón la suelta", () => {
    const onFork = vi.fn();
    const onTogglePin = vi.fn();
    const { rerender } = render(<AnswerActions text="x" onFork={onFork} onTogglePin={onTogglePin} />);

    fireEvent.click(screen.getByTitle("Seguir desde acá en una sesión nueva"));
    fireEvent.click(screen.getByTitle("Fijar la sesión arriba"));
    expect(onFork).toHaveBeenCalledTimes(1);
    expect(onTogglePin).toHaveBeenCalledTimes(1);

    rerender(<AnswerActions text="x" onFork={onFork} pinned onTogglePin={onTogglePin} />);
    expect(screen.getByTitle("Soltar la sesión")).toBeTruthy();
  });
});

describe("answerTime", () => {
  const now = new Date(2026, 10, 22, 15, 30, 0).getTime();

  it("recién contestado", () => {
    expect(answerTime(now - 20_000, now)).toBe("Ahora");
  });

  it("hace unos minutos", () => {
    expect(answerTime(now - 5 * 60_000, now)).toBe("hace 5 min");
  });

  it("hoy más temprano, la hora", () => {
    expect(answerTime(new Date(2026, 10, 22, 9, 5).getTime(), now)).toBe("09:05");
  });

  it("otro día, el día y la hora", () => {
    expect(answerTime(new Date(2026, 10, 20, 18, 40).getTime(), now)).toBe("20/11 18:40");
  });
});
