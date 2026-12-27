// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

import { PlugButton } from "./PlugButton";

afterEach(cleanup);

describe("PlugButton: el enchufe de cada API (optimus 16/12)", () => {
  it("en uso no vuelve a activar la conexión", () => {
    const onClick = vi.fn();
    render(<PlugButton active onClick={onClick} />);

    fireEvent.click(screen.getByRole("button", { name: "En uso" }));
    expect(onClick).not.toHaveBeenCalled();
  });

  it("sin usar, el clic la activa; deshabilitado, no", () => {
    const onClick = vi.fn();
    const { rerender } = render(<PlugButton active={false} onClick={onClick} />);
    fireEvent.click(screen.getByRole("button", { name: "Usar" }));
    expect(onClick).toHaveBeenCalledTimes(1);

    rerender(<PlugButton active={false} disabled onClick={onClick} />);
    fireEvent.click(screen.getByRole("button", { name: "Usar" }));
    expect(onClick).toHaveBeenCalledTimes(1);
  });
});
