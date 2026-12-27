// @vitest-environment jsdom
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, renderHook } from "@testing-library/react";

import { useLiveDictation } from "./useLiveDictation";

function setup(initial = "") {
  return renderHook(() => {
    const [draft, setDraft] = useState(initial);
    return { draft, setDraft, dictation: useLiveDictation(draft, setDraft) };
  });
}

function runReveal() {
  act(() => {
    vi.advanceTimersByTime(3000);
  });
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("useLiveDictation", () => {
  it("lo parcial se va escribiendo en el input, de a poco", () => {
    const { result } = setup();
    act(() => {
      result.current.dictation.begin();
      result.current.dictation.live.onPartial("Hola esto se escribe mientras hablo");
    });
    act(() => {
      vi.advanceTimersByTime(60);
    });
    const parcial = result.current.draft;
    expect(parcial.length).toBeGreaterThan(0);
    expect(parcial.length).toBeLessThan("Hola esto se escribe mientras hablo".length);
    runReveal();
    expect(result.current.draft).toBe("Hola esto se escribe mientras hablo");
  });

  it("la frase final reemplaza a la parcial sin duplicarla", () => {
    const { result } = setup("Antes");
    act(() => {
      result.current.dictation.begin();
      result.current.dictation.live.onPartial("mira revisa");
    });
    runReveal();
    expect(result.current.draft).toBe("Antes mira revisa");
    act(() => result.current.dictation.onText("Mirá, revisá."));
    runReveal();
    expect(result.current.draft).toBe("Antes Mirá, revisá.");
  });

  it("dos frases seguidas quedan una detrás de la otra", () => {
    const { result } = setup();
    act(() => {
      result.current.dictation.begin();
      result.current.dictation.onText("Primera.");
    });
    runReveal();
    act(() => result.current.dictation.onText("Segunda."));
    runReveal();
    expect(result.current.draft).toBe("Primera. Segunda.");
  });

  it("si la frase final no trae nada, lo parcial se borra", () => {
    const { result } = setup("Antes");
    act(() => {
      result.current.dictation.begin();
      result.current.dictation.live.onPartial("ruido");
    });
    runReveal();
    act(() => result.current.dictation.live.onPartial(""));
    runReveal();
    expect(result.current.draft).toBe("Antes");
  });

  it("la frase final se escribe en el acto: no depende de un temporizador", () => {
    // WebKitGTK congela los temporizadores con la ventana tapada: el texto no puede esperarlos.
    const { result } = setup();
    act(() => {
      result.current.dictation.begin();
      result.current.dictation.onText("Una frase larga para escribir");
    });
    expect(result.current.draft).toBe("Una frase larga para escribir");
  });

  it("con parciales a medio escribir, la final igual queda entera en el acto", () => {
    const { result } = setup("Antes");
    act(() => {
      result.current.dictation.begin();
      result.current.dictation.live.onPartial("una frase parcial bastante larga");
      result.current.dictation.onText("Una frase final.");
    });
    expect(result.current.draft).toBe("Antes Una frase final.");
  });

  it("pending acompaña desde que se prende hasta que llegó lo último", () => {
    const { result } = setup();
    expect(result.current.dictation.pending).toBe(false);
    act(() => result.current.dictation.begin());
    expect(result.current.dictation.pending).toBe(true);
    act(() => result.current.dictation.onText("Una frase."));
    expect(result.current.dictation.pending).toBe(true);
    act(() => result.current.dictation.live.onSettled());
    expect(result.current.dictation.pending).toBe(false);
  });

  it("está ocupado hasta que termina el dictado", () => {
    const { result } = setup();
    act(() => result.current.dictation.begin());
    expect(result.current.dictation.isBusy()).toBe(true);
    act(() => result.current.dictation.onText("Una frase."));
    expect(result.current.dictation.isBusy()).toBe(true);
    act(() => result.current.dictation.live.onSettled());
    expect(result.current.dictation.isBusy()).toBe(false);
  });

  it("si lo que se dijo por último falló, lo parcial queda como texto", () => {
    const { result } = setup();
    act(() => {
      result.current.dictation.begin();
      result.current.dictation.live.onPartial("esto quedó");
    });
    runReveal();
    act(() => result.current.dictation.live.onSettled());
    runReveal();
    expect(result.current.draft).toBe("esto quedó");
    expect(result.current.dictation.isBusy()).toBe(false);
  });

  it("si la persona vacía el input, lo dictado no vuelve a aparecer", () => {
    const { result } = setup();
    act(() => {
      result.current.dictation.begin();
      result.current.dictation.live.onPartial("mensaje mandado");
    });
    runReveal();
    act(() => result.current.setDraft(""));
    runReveal();
    expect(result.current.draft).toBe("");
    act(() => result.current.dictation.onText("Lo siguiente."));
    runReveal();
    expect(result.current.draft).toBe("Lo siguiente.");
  });
});

describe("useLiveDictation con un render más lento que la escritura", () => {
  /**
   * En WebKitGTK el borrador vuelve renderizado más tarde que la escritura siguiente: el
   * input recibía un valor viejo, parecía que la persona lo había tocado y la frase se
   * volvía a escribir detrás («Necesito que transcr Necesito que transcr Necesito», 1/11).
   */
  function setupSlowRender(delayMs: number, initial = "") {
    return renderHook(() => {
      const [draft, setDraftNow] = useState(initial);
      const setDraft = (value: string | ((current: string) => string)) => {
        window.setTimeout(() => setDraftNow(value), delayMs);
      };
      return { draft, setDraftNow, dictation: useLiveDictation(draft, setDraft) };
    });
  }

  /** Tick por tick: `act` junta los renders, y acá importa que caigan entre una escritura y otra. */
  function runRevealSlowly() {
    for (let elapsed = 0; elapsed < 3000; elapsed += 30) {
      act(() => {
        vi.advanceTimersByTime(30);
      });
    }
  }

  it("no repite la frase", () => {
    const { result } = setupSlowRender(100);
    act(() => {
      result.current.dictation.begin();
      result.current.dictation.live.onPartial("Necesito que transcribas lo que digo");
    });
    runRevealSlowly();
    act(() => result.current.dictation.live.onPartial("Necesito que transcribas lo que digo ahora"));
    runRevealSlowly();
    act(() => result.current.dictation.onText("Necesito que transcribas lo que digo ahora mismo."));
    runRevealSlowly();
    expect(result.current.draft).toBe("Necesito que transcribas lo que digo ahora mismo.");
  });

  it("igual se da cuenta si la persona vacía el input", () => {
    const { result } = setupSlowRender(100);
    act(() => {
      result.current.dictation.begin();
      result.current.dictation.live.onPartial("mensaje mandado");
    });
    runRevealSlowly();
    act(() => result.current.setDraftNow(""));
    act(() => result.current.dictation.onText("Lo siguiente."));
    runRevealSlowly();
    expect(result.current.draft).toBe("Lo siguiente.");
  });
});
