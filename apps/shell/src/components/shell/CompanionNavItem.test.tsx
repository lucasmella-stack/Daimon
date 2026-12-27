// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { EYE_STYLE_CHANGED_EVENT, SETTINGS_STORAGE_KEY } from "../../app/identity";
import { CompanionNavItem } from "./CompanionNavItem";

afterEach(() => {
  cleanup();
  localStorage.clear();
});

describe("CompanionNavItem: sacar a Daimon de la app", () => {
  it("lleva el nombre del personaje elegido y lo sigue cuando cambia", () => {
    localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify({ eyeStyle: "marvin" }));
    render(<CompanionNavItem active={false} collapsed={false} onClick={vi.fn()} />);
    expect(screen.getByRole("button", { name: "Marvin acompañante" })).toBeTruthy();

    localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify({ eyeStyle: "ada" }));
    act(() => {
      window.dispatchEvent(new Event(EYE_STYLE_CHANGED_EVENT));
    });
    expect(screen.getByRole("button", { name: "Ada acompañante" })).toBeTruthy();
  });

  it("el nombre va aparte para pintarlo con el color de los ojos", () => {
    render(<CompanionNavItem active={false} collapsed={false} onClick={vi.fn()} />);
    expect(document.querySelector("[data-companion-name]")?.textContent).toBe("Daimon");
  });

  it("tocarlo lo saca, y encendido se ve elegido", () => {
    const onClick = vi.fn();
    const { rerender } = render(<CompanionNavItem active={false} collapsed={false} onClick={onClick} />);
    fireEvent.click(screen.getByRole("button", { name: "Daimon acompañante" }));
    expect(onClick).toHaveBeenCalledTimes(1);

    rerender(<CompanionNavItem active collapsed={false} onClick={onClick} />);
    expect(screen.getByRole("button", { name: "Daimon acompañante" }).getAttribute("aria-current")).toBe("page");
  });
});
