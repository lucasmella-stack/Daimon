// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { WorkPermissionCard } from "./WorkPermissionCard";

afterEach(cleanup);

describe("WorkPermissionCard (#20)", () => {
  it("pregunta por la carpeta por su nombre y manda cada respuesta", () => {
    const onAnswer = vi.fn(async () => undefined);
    render(
      <WorkPermissionCard
        request={{ objective: "Agregale un docstring a total_con_iva", folder: "/home/ana/Documentos/tienda" }}
        onAnswer={onAnswer}
      />,
    );
    expect(screen.getByText("¿Dejás que cambie archivos en tienda?")).toBeTruthy();
    // El cuadro ya se vació al mandarlo: el pedido se ve en la tarjeta.
    expect(screen.getByText("Agregale un docstring a total_con_iva")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Permitir siempre en esta carpeta" }));
    expect(onAnswer).toHaveBeenCalledWith("always");
  });
});
