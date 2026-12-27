// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, act } from "@testing-library/react";

import { confirmAction, notify, promptText, __resetNotifyForTests } from "../../app/notify";
import { NoticeHost } from "./NoticeHost";

beforeEach(() => {
  __resetNotifyForTests();
  vi.useFakeTimers();
});

afterEach(() => {
  cleanup();
  vi.runOnlyPendingTimers();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("NoticeHost · avisos", () => {
  it("pinta el aviso con role=status y lo cierra con el botón", () => {
    render(<NoticeHost />);
    act(() => {
      notify("Guardado");
    });
    expect(screen.getByRole("status").textContent).toContain("Guardado");
    fireEvent.click(screen.getByRole("button", { name: /cerrar aviso/i }));
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("los errores usan role=alert", () => {
    render(<NoticeHost />);
    act(() => {
      notify("Falló el guardado", "error");
    });
    expect(screen.getByRole("alert").textContent).toContain("Falló el guardado");
  });

  it("muestra como máximo 3 avisos a la vez", () => {
    render(<NoticeHost />);
    act(() => {
      notify("uno");
      notify("dos");
      notify("tres");
      notify("cuatro");
    });
    // Los 4 viven en el store, pero la pila visible recorta a 3.
    expect(screen.getAllByText(/uno|dos|tres|cuatro/).length).toBe(3);
    expect(screen.queryByText("uno")).toBeNull();
  });
});

describe("NoticeHost · confirmación", () => {
  it("muestra título, detalle y etiquetas; confirmar resuelve true", async () => {
    render(<NoticeHost />);
    let result: Promise<boolean> | null = null;
    act(() => {
      result = confirmAction({
        title: "¿Eliminar?",
        detail: "Esta acción no se puede deshacer.",
        confirmLabel: "Eliminar",
        destructive: true,
      });
    });
    expect(screen.getByRole("dialog").textContent).toContain("¿Eliminar?");
    expect(screen.getByText("Esta acción no se puede deshacer.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Eliminar" }));
    await expect(result).resolves.toBe(true);
  });

  it("Cancelar resuelve false y Escape también", async () => {
    render(<NoticeHost />);
    let result: Promise<boolean> | null = null;
    act(() => {
      result = confirmAction({ title: "¿Salir?" });
    });
    fireEvent.click(screen.getByRole("button", { name: "Cancelar" }));
    await expect(result).resolves.toBe(false);

    let second: Promise<boolean> | null = null;
    act(() => {
      second = confirmAction({ title: "¿Salir?" });
    });
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    await expect(second).resolves.toBe(false);
  });

  it("Enter confirma y el foco inicial cae en Cancelar si es destructivo", async () => {
    render(<NoticeHost />);
    let result: Promise<boolean> | null = null;
    act(() => {
      result = confirmAction({ title: "¿Eliminar?", destructive: true });
    });
    expect(document.activeElement?.textContent).toBe("Cancelar");
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Enter" });
    await expect(result).resolves.toBe(true);
  });
});

describe("NoticeHost · prompt", () => {
  it("pinta título, etiqueta e input con el texto inicial enfocado y seleccionado", () => {
    render(<NoticeHost />);
    act(() => {
      void promptText({
        title: "Nuevo nombre/ruta:",
        label: "Elegí un nombre",
        initial: "viejo.txt",
      });
    });
    expect(screen.getByRole("dialog").textContent).toContain("Nuevo nombre/ruta:");
    expect(screen.getByText("Elegí un nombre")).toBeTruthy();
    const input = screen.getByRole("textbox") as HTMLInputElement;
    expect(input.value).toBe("viejo.txt");
    expect(document.activeElement).toBe(input);
    expect(input.selectionStart).toBe(0);
    expect(input.selectionEnd).toBe("viejo.txt".length);
  });

  it("Enter acepta el texto escrito", async () => {
    render(<NoticeHost />);
    let result: Promise<string | null> | null = null;
    act(() => {
      result = promptText({ title: "Nuevo nombre/ruta:", initial: "viejo.txt" });
    });
    const dialog = screen.getByRole("dialog");
    const input = screen.getByRole("textbox") as HTMLInputElement;
    fireEvent.change(input, { target: { value: "nuevo.txt" } });
    fireEvent.keyDown(dialog, { key: "Enter" });
    await expect(result).resolves.toBe("nuevo.txt");
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("Enter con el campo vacío no cierra el prompt", async () => {
    render(<NoticeHost />);
    let result: Promise<string | null> | null = null;
    act(() => {
      result = promptText({ title: "¿Nombre?" });
    });
    const dialog = screen.getByRole("dialog");
    const input = screen.getByRole("textbox") as HTMLInputElement;
    fireEvent.change(input, { target: { value: "   " } });
    fireEvent.keyDown(dialog, { key: "Enter" });
    expect(screen.queryByRole("dialog")).toBeTruthy();
    fireEvent.change(input, { target: { value: "algo" } });
    fireEvent.keyDown(dialog, { key: "Enter" });
    await expect(result).resolves.toBe("algo");
  });

  it("el botón de confirmación usa confirmLabel y queda deshabilitado en vacío", async () => {
    render(<NoticeHost />);
    let result: Promise<string | null> | null = null;
    act(() => {
      result = promptText({ title: "¿Rama?", confirmLabel: "Crear" });
    });
    const confirm = screen.getByRole("button", { name: "Crear" }) as HTMLButtonElement;
    expect(confirm.disabled).toBe(true);
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "feat/x" } });
    expect(confirm.disabled).toBe(false);
    fireEvent.click(confirm);
    await expect(result).resolves.toBe("feat/x");
  });

  it("Escape y Cancelar resuelven null", async () => {
    render(<NoticeHost />);
    let first: Promise<string | null> | null = null;
    act(() => {
      first = promptText({ title: "¿Nombre?" });
    });
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    await expect(first).resolves.toBeNull();
    expect(screen.queryByRole("dialog")).toBeNull();

    let second: Promise<string | null> | null = null;
    act(() => {
      second = promptText({ title: "¿Nombre?" });
    });
    fireEvent.click(screen.getByRole("button", { name: "Cancelar" }));
    await expect(second).resolves.toBeNull();
  });
});
