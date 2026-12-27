// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { createRef } from "react";

import { Modal } from "./Modal";
import { Select } from "./Select";

// `useReducedMotion` se lee en cada render; este espía deja forzar el apagado
// de la animación sin reemplazar el resto de framer-motion.
const reducedMotion = vi.hoisted(() => ({ value: false }));
vi.mock("framer-motion", async (importOriginal) => {
  const actual = await importOriginal<typeof import("framer-motion")>();
  return { ...actual, useReducedMotion: () => reducedMotion.value };
});

afterEach(() => {
  cleanup();
  reducedMotion.value = false;
  document.body.style.overflow = "";
  vi.restoreAllMocks();
});

describe("Modal", () => {
  it("cerrado no monta nada", () => {
    render(
      <Modal open={false} onClose={() => {}} title="Ajustes">
        <p>contenido</p>
      </Modal>,
    );
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("abierto es un diálogo modal con aria-labelledby al título y descripción", () => {
    render(
      <Modal open onClose={() => {}} title="Ajustes" description="Lo tuyo">
        <p>contenido</p>
      </Modal>,
    );

    const dialog = screen.getByRole("dialog", { name: "Ajustes" });
    expect(dialog.getAttribute("aria-modal")).toBe("true");
    const labelledBy = dialog.getAttribute("aria-labelledby");
    expect(labelledBy).toBeTruthy();
    expect(document.getElementById(labelledBy!)?.textContent).toBe("Ajustes");
    expect(screen.getByText("Lo tuyo")).toBeTruthy();
    expect(screen.getByText("contenido")).toBeTruthy();
  });

  it("sin descripción no apunta a ningún aria-describedby", () => {
    render(
      <Modal open onClose={() => {}} title="Ajustes">
        <p>contenido</p>
      </Modal>,
    );
    expect(screen.getByRole("dialog").getAttribute("aria-describedby")).toBeNull();
  });

  it("el panel vive en un portal, fuera del contenedor que lo monta", () => {
    const { container } = render(
      <Modal open onClose={() => {}} title="Ajustes">
        <p>contenido</p>
      </Modal>,
    );
    expect(container.contains(screen.getByRole("dialog"))).toBe(false);
  });

  it("cierra con Escape", () => {
    const onClose = vi.fn();
    render(
      <Modal open onClose={onClose} title="Ajustes">
        <p>contenido</p>
      </Modal>,
    );
    fireEvent.keyDown(window, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("cerrado no deja escuchando el Escape", () => {
    const onClose = vi.fn();
    const { rerender } = render(
      <Modal open onClose={onClose} title="Ajustes">
        <p>contenido</p>
      </Modal>,
    );
    rerender(
      <Modal open={false} onClose={onClose} title="Ajustes">
        <p>contenido</p>
      </Modal>,
    );
    fireEvent.keyDown(window, { key: "Escape" });
    expect(onClose).not.toHaveBeenCalled();
  });

  it("el velo y el botón de cerrar llaman a onClose", () => {
    const onClose = vi.fn();
    render(
      <Modal open onClose={onClose} title="Ajustes">
        <p>contenido</p>
      </Modal>,
    );
    fireEvent.click(screen.getByTestId("modal-overlay"));
    fireEvent.click(screen.getByRole("button", { name: "Cerrar Ajustes" }));
    expect(onClose).toHaveBeenCalledTimes(2);
  });

  it("closeOnOverlay={false} deja el velo sin cerrar", () => {
    const onClose = vi.fn();
    render(
      <Modal open onClose={onClose} title="Ajustes" closeOnOverlay={false}>
        <p>contenido</p>
      </Modal>,
    );
    fireEvent.click(screen.getByTestId("modal-overlay"));
    expect(onClose).not.toHaveBeenCalled();
  });

  // Un clic adentro no puede cerrar: arrastrar dentro del panel termina
  // soltando fuera del control pero dentro del panel.
  it("un clic dentro del panel no cierra", () => {
    const onClose = vi.fn();
    render(
      <Modal open onClose={onClose} title="Ajustes">
        <p>contenido</p>
      </Modal>,
    );
    fireEvent.click(screen.getByText("contenido"));
    expect(onClose).not.toHaveBeenCalled();
  });

  it("pinta la cabecera y el pie cuando se pasan", () => {
    render(
      <Modal
        open
        onClose={() => {}}
        title="Ajustes"
        description="Lo tuyo"
        footer={<button type="button">Guardar</button>}
      >
        <p>contenido</p>
      </Modal>,
    );
    expect(screen.getByRole("button", { name: "Guardar" })).toBeTruthy();
  });

  it("variant='sheet' sube desde abajo con las esquinas de arriba redondeadas", () => {
    render(
      <Modal open onClose={() => {}} title="Ajustes" variant="sheet">
        <p>contenido</p>
      </Modal>,
    );
    expect(screen.getByRole("dialog").className).toContain("rounded-t-");
  });

  it("center usa el panel redondeado de la familia y el tamaño pedido", () => {
    const { rerender } = render(
      <Modal open onClose={() => {}} title="Ajustes">
        <p>contenido</p>
      </Modal>,
    );
    expect(screen.getByRole("dialog").className).toContain("rounded-2xl");
    expect(screen.getByRole("dialog").className).toContain("max-w-md");

    rerender(
      <Modal open onClose={() => {}} title="Ajustes" size="lg">
        <p>contenido</p>
      </Modal>,
    );
    expect(screen.getByRole("dialog").className).toContain("max-w-lg");
  });

  it("mientras está abierto bloquea el scroll del body y lo devuelve al cerrar", () => {
    document.body.style.overflow = "auto";
    const { rerender } = render(
      <Modal open onClose={() => {}} title="Ajustes">
        <p>contenido</p>
      </Modal>,
    );
    expect(document.body.style.overflow).toBe("hidden");

    rerender(
      <Modal open={false} onClose={() => {}} title="Ajustes">
        <p>contenido</p>
      </Modal>,
    );
    expect(document.body.style.overflow).toBe("auto");
  });

  describe("foco", () => {
    function openWithTrigger() {
      const trigger = document.createElement("button");
      trigger.textContent = "Abrir";
      document.body.appendChild(trigger);
      trigger.focus();

      const view = render(
        <Modal open onClose={() => {}} title="Ajustes" footer={<button type="button">pie</button>}>
          <button type="button">primero</button>
          <button type="button">último</button>
        </Modal>,
      );
      return { trigger, view };
    }

    it("al abrir el foco entra al diálogo", () => {
      openWithTrigger();
      const dialog = screen.getByRole("dialog");
      expect(dialog.contains(document.activeElement)).toBe(true);
    });

    it("initialFocusRef manda el foco a ese control", () => {
      const ref = createRef<HTMLButtonElement>();
      render(
        <Modal open onClose={() => {}} title="Ajustes" initialFocusRef={ref}>
          <button ref={ref} type="button">
            objetivo
          </button>
        </Modal>,
      );
      expect(document.activeElement).toBe(ref.current);
    });

    it("el Tab desde el último foco vuelve al primero", () => {
      openWithTrigger();
      const pie = screen.getByRole("button", { name: "pie" });
      pie.focus();
      fireEvent.keyDown(pie, { key: "Tab" });
      expect(document.activeElement).toBe(screen.getByRole("button", { name: "Cerrar Ajustes" }));
    });

    it("el Shift+Tab desde el primer foco vuelve al último", () => {
      openWithTrigger();
      const close = screen.getByRole("button", { name: "Cerrar Ajustes" });
      close.focus();
      fireEvent.keyDown(close, { key: "Tab", shiftKey: true });
      expect(document.activeElement).toBe(screen.getByRole("button", { name: "pie" }));
    });

    it("al cerrar el foco vuelve a quien lo abrió", () => {
      const { trigger, view } = openWithTrigger();
      view.rerender(
        <Modal open={false} onClose={() => {}} title="Ajustes">
          <p>contenido</p>
        </Modal>,
      );
      expect(document.activeElement).toBe(trigger);
      trigger.remove();
    });
  });

  it("sale con animación: al cerrar el diálogo sigue montado un instante y luego se va", async () => {
    const { rerender } = render(
      <Modal open onClose={() => {}} title="Ajustes">
        <p>contenido</p>
      </Modal>,
    );
    expect(screen.getByRole("dialog")).toBeTruthy();

    rerender(
      <Modal open={false} onClose={() => {}} title="Ajustes">
        <p>contenido</p>
      </Modal>,
    );
    // AnimatePresence mantiene el panel durante su salida animada.
    expect(screen.getByRole("dialog")).toBeTruthy();
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  // 9/11: en la app (WebKitGTK) la salida a veces no termina (ventana tapada, repintado del tema) y
  // el modal quedaba con opacidad 0 encima de todo, comiéndose los clics. Saliendo, ya no los recibe.
  it("mientras sale no recibe clics, aunque la salida no termine", () => {
    const { rerender } = render(
      <Modal open onClose={() => {}} title="Ajustes">
        <p>contenido</p>
      </Modal>,
    );
    const layer = () => document.querySelector("[data-modal-layer]") as HTMLElement;
    expect(layer().className).not.toContain("pointer-events-none");

    rerender(
      <Modal open={false} onClose={() => {}} title="Ajustes">
        <p>contenido</p>
      </Modal>,
    );
    expect(layer().dataset.modalLayer).toBe("closing");
    expect(layer().className).toContain("pointer-events-none");
  });

  // framer-motion 11 registraba en el modal a cada hijo que usa presencia (el
  // resaltado con layoutId del Select) y no lo desregistraba al desmontarse:
  // cerrado el desplegable, el modal esperaba su salida para siempre y quedaba
  // invisible encima de la app, tragándose los clics.
  it("sale aunque adentro se haya abierto y cerrado un Select", async () => {
    const options = [
      { value: "claro", label: "Claro" },
      { value: "oscuro", label: "Oscuro" },
    ];
    const panel = (open: boolean) => (
      <Modal open={open} onClose={() => {}} title="Ajustes">
        <Select aria-label="Tema" value="claro" options={options} onChange={() => {}} />
      </Modal>
    );
    const { rerender } = render(panel(true));

    fireEvent.click(screen.getByRole("button", { name: /^Tema/ }));
    fireEvent.mouseMove(screen.getByRole("option", { name: "Oscuro" }));
    fireEvent.click(screen.getByRole("option", { name: "Oscuro" }));
    await waitFor(() => expect(screen.queryByRole("listbox")).toBeNull());

    rerender(panel(false));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull(), { timeout: 2000 });
  });

  it("con reduced motion el panel aparece ya visible, sin fundido", () => {
    reducedMotion.value = true;
    render(
      <Modal open onClose={() => {}} title="Ajustes">
        <p>contenido</p>
      </Modal>,
    );
    expect(screen.getByRole("dialog").style.opacity).toBe("1");
  });
});
