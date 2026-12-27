// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";

import { ConfirmButton } from "./ConfirmButton";

// `useReducedMotion` se lee en cada render; este espía permite forzarlo sin
// reemplazar el resto de framer-motion.
const reducedMotion = vi.hoisted(() => ({ value: false }));
vi.mock("framer-motion", async (importOriginal) => {
  const actual = await importOriginal<typeof import("framer-motion")>();
  return { ...actual, useReducedMotion: () => reducedMotion.value };
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  reducedMotion.value = false;
  vi.useRealTimers();
});

describe("ConfirmButton", () => {
  it("en reposo es un botón con la acción", () => {
    render(<ConfirmButton label="Eliminar archivo" onConfirm={() => {}} />);
    expect(screen.getByRole("button", { name: "Eliminar archivo" })).toBeTruthy();
  });

  it("el clic despliega la pregunta con Cancelar y Confirmar en el mismo botón", () => {
    render(<ConfirmButton label="Eliminar archivo" question="¿Borrar?" onConfirm={() => {}} />);
    fireEvent.click(screen.getByRole("button", { name: "Eliminar archivo" }));
    // La pregunta aparece visible y también en la región aria-live.
    expect(screen.getAllByText("¿Borrar?").length).toBeGreaterThan(0);
    expect(screen.getByRole("button", { name: "Cancelar" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Confirmar" })).toBeTruthy();
    // La acción no se ha pedido todavía: sólo se preguntó.
    expect(screen.queryByRole("button", { name: "Eliminar archivo" })).toBeNull();
  });

  it("Cancelar vuelve al reposo sin confirmar", () => {
    const onConfirm = vi.fn();
    render(<ConfirmButton label="Eliminar archivo" onConfirm={onConfirm} />);
    fireEvent.click(screen.getByRole("button", { name: "Eliminar archivo" }));
    fireEvent.click(screen.getByRole("button", { name: "Cancelar" }));
    expect(screen.getByRole("button", { name: "Eliminar archivo" })).toBeTruthy();
    expect(onConfirm).not.toHaveBeenCalled();
  });

  it("Escape cancela la pregunta y devuelve el foco a la acción", () => {
    const onConfirm = vi.fn();
    render(<ConfirmButton label="Eliminar archivo" onConfirm={onConfirm} />);
    const trigger = screen.getByRole("button", { name: "Eliminar archivo" });
    fireEvent.click(trigger);
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.getByRole("button", { name: "Eliminar archivo" })).toBeTruthy();
    expect(onConfirm).not.toHaveBeenCalled();
  });

  it("un clic fuera de la pregunta la cancela", () => {
    const onConfirm = vi.fn();
    render(<ConfirmButton label="Eliminar archivo" onConfirm={onConfirm} />);
    fireEvent.click(screen.getByRole("button", { name: "Eliminar archivo" }));
    fireEvent.pointerDown(document.body);
    expect(screen.getByRole("button", { name: "Eliminar archivo" })).toBeTruthy();
    expect(onConfirm).not.toHaveBeenCalled();
  });

  it("al preguntar, el foco va a Cancelar", () => {
    render(<ConfirmButton label="Eliminar archivo" onConfirm={() => {}} />);
    fireEvent.click(screen.getByRole("button", { name: "Eliminar archivo" }));
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Cancelar" }));
  });

  it("anuncia el cambio de fase a lectores de pantalla", () => {
    render(<ConfirmButton label="Eliminar archivo" question="¿Borrar?" onConfirm={() => {}} />);
    fireEvent.click(screen.getByRole("button", { name: "Eliminar archivo" }));
    expect(screen.getByRole("status").textContent).toContain("¿Borrar?");
  });

  it("estando deshabilitado no pregunta", () => {
    const onConfirm = vi.fn();
    render(<ConfirmButton label="Eliminar archivo" onConfirm={onConfirm} disabled />);
    fireEvent.click(screen.getByRole("button", { name: "Eliminar archivo" }));
    expect(screen.queryByRole("button", { name: "Confirmar" })).toBeNull();
  });

  it("con onUndo la acción corre al confirmar y Deshacer llama onUndo", () => {
    const onConfirm = vi.fn();
    const onUndo = vi.fn();
    render(
      <ConfirmButton
        label="Archivar"
        doneLabel="Archivado"
        onConfirm={onConfirm}
        onUndo={onUndo}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Archivar" }));
    fireEvent.click(screen.getByRole("button", { name: "Confirmar" }));
    expect(onConfirm).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: "Deshacer" }));
    expect(onUndo).toHaveBeenCalledTimes(1);
    // Deshacer no vuelve a confirmar ni deja el temporizador corriendo.
    expect(onConfirm).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("button", { name: "Archivar" })).toBeTruthy();
  });

  it("con onUndo, al vencer la ventana vuelve al reposo sin llamar onUndo", () => {
    vi.useFakeTimers();
    const onConfirm = vi.fn();
    const onUndo = vi.fn();
    render(
      <ConfirmButton
        label="Archivar"
        doneLabel="Archivado"
        onConfirm={onConfirm}
        onUndo={onUndo}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Archivar" }));
    fireEvent.click(screen.getByRole("button", { name: "Confirmar" }));
    act(() => {
      vi.advanceTimersByTime(4000);
    });
    expect(onUndo).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Archivar" })).toBeTruthy();
  });

  it("sin onUndo la acción se difiere hasta vencer la ventana", () => {
    vi.useFakeTimers();
    const onConfirm = vi.fn();
    render(<ConfirmButton label="Eliminar archivo" doneLabel="Eliminado" onConfirm={onConfirm} />);
    fireEvent.click(screen.getByRole("button", { name: "Eliminar archivo" }));
    fireEvent.click(screen.getByRole("button", { name: "Confirmar" }));
    expect(onConfirm).not.toHaveBeenCalled();
    act(() => {
      vi.advanceTimersByTime(4000);
    });
    expect(onConfirm).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("button", { name: "Eliminar archivo" })).toBeTruthy();
  });

  it("sin onUndo, Deshacer cancela la acción diferida", () => {
    vi.useFakeTimers();
    const onConfirm = vi.fn();
    render(<ConfirmButton label="Eliminar archivo" doneLabel="Eliminado" onConfirm={onConfirm} />);
    fireEvent.click(screen.getByRole("button", { name: "Eliminar archivo" }));
    fireEvent.click(screen.getByRole("button", { name: "Confirmar" }));
    fireEvent.click(screen.getByRole("button", { name: "Deshacer" }));
    act(() => {
      vi.advanceTimersByTime(8000);
    });
    expect(onConfirm).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Eliminar archivo" })).toBeTruthy();
  });

  it("con startAsking arranca preguntando y con el foco en Cancelar", () => {
    render(<ConfirmButton label="Eliminar" question="¿Borrar?" startAsking onConfirm={() => {}} />);
    expect(screen.getAllByText("¿Borrar?").length).toBeGreaterThan(0);
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Cancelar" }));
  });

  it("onSettle avisa al volver al reposo: tras cancelar y tras vencer la ventana", () => {
    vi.useFakeTimers();
    const onSettle = vi.fn();
    const onConfirm = vi.fn();
    render(<ConfirmButton label="Eliminar" startAsking onSettle={onSettle} onConfirm={onConfirm} />);
    expect(onSettle).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Cancelar" }));
    expect(onSettle).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole("button", { name: "Eliminar" }));
    fireEvent.click(screen.getByRole("button", { name: "Confirmar" }));
    expect(onSettle).toHaveBeenCalledTimes(1);
    act(() => {
      vi.advanceTimersByTime(4000);
    });
    expect(onConfirm).toHaveBeenCalledTimes(1);
    expect(onSettle).toHaveBeenCalledTimes(2);
  });

  it("confirmado, desmontarlo durante la ventana no lo cancela: sólo Deshacer cancela", () => {
    vi.useFakeTimers();
    const onConfirm = vi.fn();
    const { unmount } = render(<ConfirmButton label="Eliminar" startAsking onConfirm={onConfirm} />);
    fireEvent.click(screen.getByRole("button", { name: "Confirmar" }));
    unmount();
    expect(onConfirm).toHaveBeenCalledTimes(1);
    act(() => {
      vi.advanceTimersByTime(8000);
    });
    expect(onConfirm).toHaveBeenCalledTimes(1);
  });

  it("desmontarlo mientras pregunta no confirma nada", () => {
    const onConfirm = vi.fn();
    const { unmount } = render(<ConfirmButton label="Eliminar" startAsking onConfirm={onConfirm} />);
    unmount();
    expect(onConfirm).not.toHaveBeenCalled();
  });

  it("con onUndo la acción ya corrió: desmontarlo no la repite", () => {
    const onConfirm = vi.fn();
    const { unmount } = render(<ConfirmButton label="Eliminar" startAsking onUndo={() => {}} onConfirm={onConfirm} />);
    fireEvent.click(screen.getByRole("button", { name: "Confirmar" }));
    unmount();
    expect(onConfirm).toHaveBeenCalledTimes(1);
  });

  it("con onSettle no se lleva el foco al reposo: lo devuelve quien lo monta", () => {
    render(<ConfirmButton label="Eliminar" startAsking onSettle={() => {}} onConfirm={() => {}} />);
    fireEvent.click(screen.getByRole("button", { name: "Cancelar" }));
    expect(document.activeElement).not.toBe(screen.getByRole("button", { name: "Eliminar" }));
  });

  it("deshabilitado, startAsking tampoco deja confirmar", () => {
    vi.useFakeTimers();
    const onConfirm = vi.fn();
    render(<ConfirmButton label="Eliminar" startAsking disabled onConfirm={onConfirm} />);
    fireEvent.click(screen.getByRole("button", { name: "Confirmar" }));
    act(() => {
      vi.advanceTimersByTime(8000);
    });
    expect(onConfirm).not.toHaveBeenCalled();
  });

  it("la pregunta describe a Cancelar y Confirmar: con startAsking no hay cambio que anunciar", () => {
    render(<ConfirmButton label="Eliminar" question="¿Borrar la sesión?" startAsking onConfirm={() => {}} />);
    const cancel = screen.getByRole("button", { name: "Cancelar" });
    const described = document.getElementById(cancel.getAttribute("aria-describedby") ?? "");
    expect(described?.textContent).toBe("¿Borrar la sesión?");
    expect(screen.getByRole("button", { name: "Confirmar" }).getAttribute("aria-describedby")).toBe(cancel.getAttribute("aria-describedby"));
  });

  it("respeta la ventana de deshacer configurada", () => {
    vi.useFakeTimers();
    const onConfirm = vi.fn();
    render(
      <ConfirmButton label="Eliminar" doneLabel="Eliminado" undoMs={1000} onConfirm={onConfirm} />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Eliminar" }));
    fireEvent.click(screen.getByRole("button", { name: "Confirmar" }));
    act(() => {
      vi.advanceTimersByTime(999);
    });
    expect(onConfirm).not.toHaveBeenCalled();
    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(onConfirm).toHaveBeenCalledTimes(1);
  });

  it("el ancho sigue a la fase medida, no a un salto", () => {
    vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockImplementation(function (
      this: HTMLElement,
    ) {
      const phase = this.getAttribute("data-measure");
      return phase === "asking" ? 218 : phase === "done" ? 206 : 148;
    });
    const { container } = render(
      <ConfirmButton label="Eliminar archivo" doneLabel="Eliminado" onConfirm={() => {}} />,
    );
    const shell = container.querySelector('[data-part="shell"]') as HTMLElement;
    expect(shell.style.width).toBe("148px");
    expect(shell.style.transition).toContain("width 340ms");
    fireEvent.click(screen.getByRole("button", { name: "Eliminar archivo" }));
    expect(shell.style.width).toBe("218px");
    fireEvent.click(screen.getByRole("button", { name: "Confirmar" }));
    expect(shell.style.width).toBe("206px");
  });

  it("con reduced motion no anima el ancho", () => {
    reducedMotion.value = true;
    vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(148);
    const { container } = render(<ConfirmButton label="Eliminar" onConfirm={() => {}} />);
    const shell = container.querySelector('[data-part="shell"]') as HTMLElement;
    expect(shell.style.transition).toBe("");
  });
});
