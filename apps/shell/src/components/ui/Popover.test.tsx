// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useRef, useState } from "react";

import {
  Popover,
  POPOVER_EDGE,
  POPOVER_GAP,
  computePopoverPosition,
  popoverNeedsScroll,
  type PopoverPlacement,
} from "./Popover";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  // Fuera del cuerpo del test: si una aserción falla antes, el stub no se filtra.
  vi.unstubAllGlobals();
});

/** Rect plano: jsdom mide todo en 0, así que acá se falsifica a demanda. */
function rect(left: number, top: number, width: number, height: number): DOMRect {
  return {
    left,
    top,
    right: left + width,
    bottom: top + height,
    width,
    height,
    x: left,
    y: top,
    toJSON: () => ({}),
  } as DOMRect;
}

const ANCHOR = rect(100, 700, 30, 30);
const PANEL = rect(0, 0, 150, 200);

// El ancla se marca con data-anchor y el portal con data-popover: el espía
// devuelve las medidas que cada caso necesita antes de que el panel se mida.
function mockRects(anchor: DOMRect = ANCHOR, panel: DOMRect = PANEL) {
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (
    this: Element,
  ) {
    if (this.hasAttribute("data-anchor")) return anchor;
    if (this.hasAttribute("data-popover")) return panel;
    return rect(0, 0, 0, 0);
  });
  // El panel se mide por su tamaño de layout (offset*), que la escala de la
  // animación de apertura no altera.
  vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockImplementation(function (this: HTMLElement) {
    return this.hasAttribute("data-popover") ? panel.width : 0;
  });
  vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(function (this: HTMLElement) {
    return this.hasAttribute("data-popover") ? panel.height : 0;
  });
}

function ToggleHarness({ placement = "bottom-start" as PopoverPlacement }) {
  const anchorRef = useRef<HTMLButtonElement | null>(null);
  const [open, setOpen] = useState(false);
  return (
    <div>
      <button ref={anchorRef} data-anchor type="button" onClick={() => setOpen((prev) => !prev)}>
        Ancla
      </button>
      <Popover
        open={open}
        onOpenChange={setOpen}
        anchorRef={anchorRef}
        placement={placement}
        role="dialog"
        aria-label="Popover de prueba"
      >
        <p>contenido</p>
      </Popover>
    </div>
  );
}

function ControlledHarness({
  open,
  onOpenChange,
  placement = "bottom-start" as PopoverPlacement,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  placement?: PopoverPlacement;
}) {
  const anchorRef = useRef<HTMLButtonElement | null>(null);
  return (
    <div>
      <button ref={anchorRef} data-anchor type="button">
        Ancla
      </button>
      <Popover
        open={open}
        onOpenChange={onOpenChange}
        anchorRef={anchorRef}
        placement={placement}
        role="dialog"
        aria-label="Popover de prueba"
      >
        <p>contenido</p>
      </Popover>
    </div>
  );
}

describe("computePopoverPosition", () => {
  const VIEWPORT = { viewportWidth: 1024, viewportHeight: 768 };

  it("se da vuelta hacia arriba cuando no hay lugar abajo", () => {
    const pos = computePopoverPosition({
      anchor: ANCHOR, // abajo de todo: 700→730
      panelWidth: 150,
      panelHeight: 200,
      placement: "bottom-start",
      ...VIEWPORT,
    });
    expect(pos.placement).toBe("top-start");
    expect(pos.top).toBe(700 - POPOVER_GAP - 200);
    expect(pos.left).toBe(100);
    expect(pos.transformOrigin).toBe("left bottom");
  });

  it("se da vuelta hacia abajo cuando se pidió arriba y no entra", () => {
    const pos = computePopoverPosition({
      anchor: rect(100, 10, 30, 30), // arriba de todo
      panelWidth: 150,
      panelHeight: 200,
      placement: "top-start",
      ...VIEWPORT,
    });
    expect(pos.placement).toBe("bottom-start");
    expect(pos.top).toBe(10 + 30 + POPOVER_GAP);
    expect(pos.transformOrigin).toBe("left top");
  });

  it("limita el panel contra el borde derecho del viewport", () => {
    const pos = computePopoverPosition({
      anchor: rect(1000, 400, 30, 30),
      panelWidth: 200,
      panelHeight: 100,
      placement: "bottom-start",
      ...VIEWPORT,
    });
    expect(pos.left).toBe(1024 - POPOVER_EDGE - 200);
    expect(pos.transformOrigin).toBe("left top");
  });

  it("alinea al borde derecho del ancla en placement *-end", () => {
    const pos = computePopoverPosition({
      anchor: rect(500, 400, 60, 20),
      panelWidth: 200,
      panelHeight: 100,
      placement: "bottom-end",
      ...VIEWPORT,
    });
    expect(pos.left).toBe(500 + 60 - 200);
    expect(pos.top).toBe(400 + 20 + POPOVER_GAP);
    expect(pos.transformOrigin).toBe("right top");
  });

  it("nunca deja el panel fuera del viewport, en ninguna esquina", () => {
    const anchors = [
      rect(0, 0, 40, 20),
      rect(984, 0, 40, 20),
      rect(0, 748, 40, 20),
      rect(984, 748, 40, 20),
      rect(500, 400, 40, 20),
    ];
    const placements: PopoverPlacement[] = [
      "top-start",
      "top-end",
      "bottom-start",
      "bottom-end",
    ];
    for (const anchor of anchors) {
      for (const placement of placements) {
        const pos = computePopoverPosition({
          anchor,
          panelWidth: 200,
          panelHeight: 150,
          placement,
          ...VIEWPORT,
        });
        expect(pos.left).toBeGreaterThanOrEqual(0);
        expect(pos.top).toBeGreaterThanOrEqual(0);
        expect(pos.left + 200).toBeLessThanOrEqual(VIEWPORT.viewportWidth);
        expect(pos.top + 150).toBeLessThanOrEqual(VIEWPORT.viewportHeight);
      }
    }
  });
});

describe("Popover", () => {
  it("no dibuja nada cerrado y al abrir sale en un portal fuera del contenedor", () => {
    mockRects();
    const { container } = render(<ToggleHarness />);
    expect(screen.queryByRole("dialog")).toBeNull();

    fireEvent.click(screen.getByText("Ancla"));
    const panel = screen.getByRole("dialog");
    expect(container.contains(panel)).toBe(false);
    expect(document.body.contains(panel)).toBe(true);
    expect(panel.getAttribute("data-popover")).not.toBeNull();
  });

  it("posiciona con vuelta y origen del ancla al abrir hacia arriba", () => {
    mockRects();
    render(<ControlledHarness open onOpenChange={vi.fn()} placement="bottom-start" />);
    const panel = screen.getByRole("dialog");
    expect(panel.style.top).toBe("494px"); // 700 − 6 − 200
    expect(panel.style.left).toBe("100px");
    expect(panel.style.transformOrigin).toBe("left bottom");
  });

  it("un pointerdown fuera de la caja visible lo cierra", () => {
    mockRects();
    const onOpenChange = vi.fn();
    render(<ControlledHarness open onOpenChange={onOpenChange} />);
    fireEvent.pointerDown(document.body, { clientX: 600, clientY: 600 });
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it("un pointerdown dentro del panel no lo cierra", () => {
    mockRects();
    const onOpenChange = vi.fn();
    render(<ControlledHarness open onOpenChange={onOpenChange} />);
    fireEvent.pointerDown(document.body, { clientX: 10, clientY: 10 });
    expect(onOpenChange).not.toHaveBeenCalled();
  });

  it("un pointerdown dentro de un submenú (que vive en su propio portal) no lo cierra", () => {
    mockRects();
    const onOpenChange = vi.fn();
    render(<ControlledHarness open onOpenChange={onOpenChange} />);
    const submenu = document.createElement("div");
    submenu.setAttribute("data-menu-submenu", "");
    const row = document.createElement("button");
    submenu.appendChild(row);
    document.body.appendChild(submenu);
    fireEvent.pointerDown(row, { clientX: 600, clientY: 600 });
    expect(onOpenChange).not.toHaveBeenCalled();
    submenu.remove();
  });

  it("un pointerdown sobre el ancla no lo cierra: el ancla lo alterna con su clic", () => {
    mockRects();
    const onOpenChange = vi.fn();
    render(<ControlledHarness open onOpenChange={onOpenChange} />);
    fireEvent.pointerDown(document.body, { clientX: 110, clientY: 710 });
    expect(onOpenChange).not.toHaveBeenCalled();
  });

  it("Escape cierra y devuelve el foco al ancla", () => {
    mockRects();
    const onOpenChange = vi.fn();
    render(<ControlledHarness open onOpenChange={onOpenChange} />);
    const anchor = screen.getByText("Ancla");
    anchor.focus();
    fireEvent.keyDown(document, { key: "Escape" });
    expect(onOpenChange).toHaveBeenCalledWith(false);
    expect(document.activeElement).toBe(anchor);
  });

  it("scrollear la página lo cierra, que ya no seguiría al ancla", () => {
    mockRects();
    const onOpenChange = vi.fn();
    render(<ControlledHarness open onOpenChange={onOpenChange} />);
    fireEvent.scroll(window);
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it("cambiar el tamaño de la ventana lo cierra", () => {
    mockRects();
    const onOpenChange = vi.fn();
    render(<ControlledHarness open onOpenChange={onOpenChange} />);
    fireEvent(window, new Event("resize"));
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });
});

describe("Popover: el contenido cambia de tamaño abierto", () => {
  it("se vuelve a ubicar pegado al ancla (el selector de modelo al pasar de Local a Nube)", async () => {
    const panel = { ...PANEL } as DOMRect;
    mockRects(ANCHOR, panel);
    let onResize: (() => void) | null = null;
    vi.stubGlobal(
      "ResizeObserver",
      class {
        constructor(cb: () => void) {
          onResize = cb;
        }
        observe() {}
        disconnect() {}
      },
    );
    render(<ControlledHarness open onOpenChange={vi.fn()} placement="top-start" />);
    const el = screen.getByRole("dialog");
    expect(el.style.top).toBe("494px"); // 700 − 6 − 200

    // El panel crece 100 px: su borde de abajo tiene que seguir a 6 px del ancla.
    (panel as { height: number }).height = 300;
    const { act } = await import("@testing-library/react");
    act(() => onResize!());
    expect(el.style.top).toBe("394px"); // 700 − 6 − 300
  });
});

describe('popoverNeedsScroll', () => {
  it('decide por la altura de layout: la traslación de las filas que entran no es desborde', () => {
    expect(popoverNeedsScroll(440, 440)).toBe(false);
    expect(popoverNeedsScroll(600, 568)).toBe(true);
  });
});
