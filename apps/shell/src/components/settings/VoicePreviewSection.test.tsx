// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

import { BargeInRow, VoicePreviewSection } from "./VoicePreviewSection";

afterEach(() => cleanup());

describe("VoicePreviewSection", () => {
  it("muestra la voz activa y un botón para escucharla", () => {
    const onPreview = vi.fn();
    render(<VoicePreviewSection voiceLabel="Marvin (piper)" onPreview={onPreview} />);
    expect(screen.getByText(/Marvin \(piper\)/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /escuchar la voz/i }));
    expect(onPreview).toHaveBeenCalledTimes(1);
  });

  it("interrumpir por voz es un interruptor propio, que avisa el cambio", () => {
    const onChange = vi.fn();
    render(<BargeInRow checked={false} onChange={onChange} />);
    const box = screen.getByRole("switch", { name: /interrumpir a daimon por voz/i });
    expect(box.getAttribute("aria-checked")).toBe("false");
    fireEvent.click(box);
    expect(onChange).toHaveBeenCalledWith(true);
  });

  it("el interruptor muestra lo que está guardado", () => {
    render(<BargeInRow checked onChange={() => {}} />);
    expect(screen.getByRole("switch", { name: /interrumpir a daimon por voz/i }).getAttribute("aria-checked")).toBe("true");
  });

  it("explica que el audio sale por la salida de sonido del sistema", () => {
    render(<VoicePreviewSection voiceLabel="Marvin" onPreview={() => {}} />);
    fireEvent.click(screen.getByRole("button", { name: "Qué es «Voz activa»" }));
    expect(screen.getByText(/salida de sonido del sistema/i)).toBeTruthy();
  });
});
