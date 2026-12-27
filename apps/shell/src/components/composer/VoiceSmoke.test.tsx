// @vitest-environment jsdom
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { VoiceSmoke, smokeStrength } from "./VoiceSmoke";

afterEach(cleanup);

const body = (container: HTMLElement) => container.querySelector<HTMLElement>(".voice-smoke-body");

describe("el humo de la voz", () => {
  it("con el micrófono cerrado no existe", () => {
    const { container } = render(<VoiceSmoke active={false} level={0.8} />);
    expect(container.innerHTML).toBe("");
  });

  it("crece con la voz y en silencio apenas asoma", () => {
    const { container, rerender } = render(<VoiceSmoke active level={0} />);
    const quiet = Number(body(container)!.style.opacity);
    rerender(<VoiceSmoke active level={0.1} />);
    const talking = Number(body(container)!.style.opacity);
    expect(quiet).toBeLessThan(0.3);
    expect(talking).toBeGreaterThan(quiet + 0.3);
  });

  it("no se pasa de uno ni se rompe con un nivel raro", () => {
    expect(smokeStrength(4)).toBe(1);
    expect(smokeStrength(-1)).toBe(0);
  });
});
