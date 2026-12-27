// @vitest-environment jsdom
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

import { VoiceOverlay } from "./BubbleCompanion";

// jsdom no trae `matchMedia` y el monitor la consulta para "reducir movimiento".
beforeAll(() => {
  window.matchMedia = ((query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addEventListener: () => {},
    removeEventListener: () => {},
    addListener: () => {},
    removeListener: () => {},
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
});

afterEach(() => cleanup());

describe("VoiceOverlay: la voz avanzada ofrece que Daimon te vea", () => {
  it("el botón de la cámara prende y se ve prendido", () => {
    const onToggle = vi.fn();
    const { rerender } = render(
      <VoiceOverlay state="listening" amplitude={0} onClick={vi.fn()} camera={{ active: false, onToggle }} />,
    );
    const off = screen.getByRole("button", { name: "Que Daimon te vea (cámara)" });
    expect(off.getAttribute("aria-pressed")).toBe("false");
    fireEvent.click(off);
    expect(onToggle).toHaveBeenCalledTimes(1);

    rerender(<VoiceOverlay state="listening" amplitude={0} onClick={vi.fn()} camera={{ active: true, onToggle }} />);
    expect(screen.getByRole("button", { name: "Dejar de mostrarte" }).getAttribute("aria-pressed")).toBe("true");
  });

  it("sin cámara no hay botón (la pantallita sigue sola)", () => {
    render(<VoiceOverlay state="listening" amplitude={0} onClick={vi.fn()} />);
    expect(screen.queryByRole("button", { name: /Daimon te vea/ })).toBeNull();
  });
});
