// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

import { ProfileMenu } from "./SidebarPrimitives";

afterEach(() => cleanup());

describe("ProfileMenu", () => {
  // La ayuda se configura en Ajustes: el menú queda corto. Se llama igual que la
  // ventana que abre: antes el menú decía «Configuración» y la ventana «Ajustes» (20/11).
  it("lleva Ajustes y Cerrar sesión, sin opciones de la ayuda", () => {
    render(<ProfileMenu settingsActive={false} onOpenSettings={vi.fn()} user={null} onSignOut={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { expanded: false }));

    expect(screen.getByRole("menuitem", { name: "Ajustes" })).toBeTruthy();
    expect(screen.queryByText(/configuración/i)).toBeNull();
    expect(screen.getByRole("menuitem", { name: /cerrar sesión/i })).toBeTruthy();
    expect(screen.queryByText(/ayuda de daimon/i)).toBeNull();
  });

  // Abajo a la izquierda va sólo el nombre: el correo local parecía de prueba.
  it("muestra el nombre y no el correo", () => {
    render(
      <ProfileMenu
        settingsActive={false}
        onOpenSettings={vi.fn()}
        user={{ id: "u", name: "Lucas", email: "lucas@daimon.local" } as never}
        onSignOut={vi.fn()}
      />,
    );

    expect(screen.getByText("Lucas")).toBeTruthy();
    expect(screen.queryByText(/@daimon\.local/)).toBeNull();
  });

  // Conectar el teléfono se mudó acá desde el encabezado de los bots, donde no se entendía.
  it("abre Conectar el teléfono desde el menú", () => {
    vi.stubGlobal("fetch", vi.fn(() => new Promise(() => {})));
    render(<ProfileMenu settingsActive={false} onOpenSettings={vi.fn()} user={null} onSignOut={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { expanded: false }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Conectar el teléfono" }));

    expect(screen.getByRole("dialog", { name: "Conectar el teléfono" })).toBeTruthy();
    vi.unstubAllGlobals();
  });
});
