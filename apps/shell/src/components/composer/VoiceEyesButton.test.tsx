// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";

import { VoiceEyesButton } from "./VoiceEyesButton";

beforeEach(() => {
  vi.useFakeTimers();
  window.matchMedia = ((query: string) => ({ matches: false, media: query, addEventListener: () => {}, removeEventListener: () => {} })) as unknown as typeof window.matchMedia;
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const boton = (onToggleVoice: () => void) =>
  render(<VoiceEyesButton voiceMode={false} onToggleVoice={onToggleVoice} bubbleState="idle" bubbleAmplitude={0} />);

describe("VoiceEyesButton: el clic que iba al stop no abre la voz", () => {
  it("recién aparecido (en el lugar del stop) no hace caso al clic", () => {
    const toggle = vi.fn();
    boton(toggle);
    fireEvent.click(screen.getByRole("button", { name: "Activar voz" }));
    expect(toggle).not.toHaveBeenCalled();
  });

  it("pasado el momento, el clic prende la voz", () => {
    const toggle = vi.fn();
    boton(toggle);
    act(() => vi.advanceTimersByTime(800));
    fireEvent.click(screen.getByRole("button", { name: "Activar voz" }));
    expect(toggle).toHaveBeenCalledTimes(1);
  });
});

describe("VoiceEyesButton: mientras Daimon habla, tocarlo lo corta", () => {
  const hablando = (onToggleVoice: () => void, onStopSpeaking: () => void) =>
    render(
      <VoiceEyesButton
        voiceMode
        onToggleVoice={onToggleVoice}
        onStopSpeaking={onStopSpeaking}
        bubbleState="speaking"
        bubbleAmplitude={0.5}
      />,
    );

  it("los ojos forman el cuadrado de stop y el clic va al stop, no al interruptor", () => {
    const toggle = vi.fn();
    const stop = vi.fn();
    const { container } = hablando(toggle, stop);
    act(() => vi.advanceTimersByTime(800));

    expect(container.querySelector("[data-eye-stop]")).not.toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Cortar a Daimon" }));
    expect(stop).toHaveBeenCalledTimes(1);
    expect(toggle).not.toHaveBeenCalled();
  });

  it("recién aparecido también corta: parar no espera", () => {
    const stop = vi.fn();
    hablando(vi.fn(), stop);
    fireEvent.click(screen.getByRole("button", { name: "Cortar a Daimon" }));
    expect(stop).toHaveBeenCalledTimes(1);
  });

  // El stop cierra la voz y los ojos quedan en el mismo lugar: el segundo clic la volvía a prender.
  it("el doble clic en el stop no vuelve a prender la voz; más tarde sí se puede", () => {
    const toggle = vi.fn();
    const stop = vi.fn();
    const { rerender } = hablando(toggle, stop);
    act(() => vi.advanceTimersByTime(800));
    fireEvent.click(screen.getByRole("button", { name: "Cortar a Daimon" }));
    rerender(
      <VoiceEyesButton voiceMode={false} onToggleVoice={toggle} onStopSpeaking={stop} bubbleState="idle" bubbleAmplitude={0} />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Activar voz" }));
    expect(toggle).not.toHaveBeenCalled();

    act(() => vi.advanceTimersByTime(800));
    fireEvent.click(screen.getByRole("button", { name: "Activar voz" }));
    expect(toggle).toHaveBeenCalledTimes(1);
  });

  it("callado, son los ojos de siempre", () => {
    const { container } = render(
      <VoiceEyesButton voiceMode onToggleVoice={vi.fn()} onStopSpeaking={vi.fn()} bubbleState="listening" bubbleAmplitude={0} />,
    );
    expect(container.querySelector("[data-eye-stop]")).toBeNull();
    expect(screen.getByRole("button", { name: "Desactivar voz" })).toBeTruthy();
  });
});
