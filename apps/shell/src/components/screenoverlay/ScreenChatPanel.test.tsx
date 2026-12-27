// @vitest-environment jsdom
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";

import { ScreenChatPanel } from "./ScreenChatPanel";

beforeAll(() => {
  window.matchMedia = ((query: string) => ({ matches: false, media: query, addEventListener: () => {}, removeEventListener: () => {} })) as unknown as typeof window.matchMedia;
});
afterEach(() => cleanup());

const props = {
  draft: "",
  dictating: false,
  onDraftChange: vi.fn(),
  onSubmit: vi.fn(),
  onDictate: vi.fn(),
};

describe("ScreenChatPanel: Daimon contesta en el globo, y el input sigue a mano", () => {
  it("esperando: el globo piensa y se puede seguir escribiendo", () => {
    render(<ScreenChatPanel {...props} answer={null} waiting />);
    expect(screen.getByLabelText("Daimon está pensando")).toBeTruthy();
    expect(screen.getByPlaceholderText("Escribile a Daimon…")).toBeTruthy();
  });

  it("con la respuesta, el globo la escribe; el input queda abajo", () => {
    render(<ScreenChatPanel {...props} answer="Hola Lucas." waiting={false} />);
    expect(screen.getByRole("status").textContent).toBe("Hola Lucas.");
    expect(screen.getByPlaceholderText("Escribile a Daimon…")).toBeTruthy();
  });

  it("sin nada que mostrar, sólo el input", () => {
    render(<ScreenChatPanel {...props} answer={null} waiting={false} />);
    expect(screen.queryByRole("status")).toBeNull();
    expect(screen.getByPlaceholderText("Escribile a Daimon…")).toBeTruthy();
  });

  it("mientras el globo escribe, le avisa al monitor para que mueva los ojos", () => {
    vi.useFakeTimers();
    try {
      const onSpeak = vi.fn();
      render(<ScreenChatPanel {...props} answer="Hola Lucas." waiting={false} onSpeak={onSpeak} />);
      act(() => vi.advanceTimersByTime(40));
      expect(onSpeak.mock.calls.some(([amp]) => (amp ?? 0) > 0)).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it("dictando, el botón para cortar sigue aunque ya haya texto en la caja", () => {
    render(<ScreenChatPanel {...props} answer={null} waiting={false} draft="abrí el" dictating />);
    expect(screen.getByRole("button", { name: "Dejar de dictar" })).toBeTruthy();
  });
});
