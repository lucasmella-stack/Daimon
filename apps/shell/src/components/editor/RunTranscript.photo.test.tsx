// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { RunTranscript } from "./RunTranscript";

afterEach(() => cleanup());

describe("RunTranscript: la foto del pedido (16/12)", () => {
  it("se dibuja arriba del globo del pedido", () => {
    render(<RunTranscript objective="¿qué dice esta captura?" tasks={[]} bubble="chat" photo="data:image/png;base64,QUJD" />);
    const img = screen.getByAltText("Foto del pedido") as HTMLImageElement;
    expect(img.src).toBe("data:image/png;base64,QUJD");
    expect(img.compareDocumentPosition(screen.getByText("¿qué dice esta captura?")) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("sin foto no hay imagen", () => {
    render(<RunTranscript objective="hola" tasks={[]} bubble="chat" />);
    expect(screen.queryByAltText("Foto del pedido")).toBeNull();
  });
});
