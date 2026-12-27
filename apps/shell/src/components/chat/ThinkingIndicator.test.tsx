// @vitest-environment jsdom
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import type { ChatTurnPhase } from "../../hooks/useChat";
import { ThinkingIndicator } from "./ThinkingIndicator";

afterEach(cleanup);

describe("ThinkingIndicator", () => {
  // Lucas, 27/10: en vez de la lamparita (y la ruta, el escudo, la nube), los dos ojitos de
  // Daimon girando y haciendo formas, como el asterisco de Claude Code.
  it.each<ChatTurnPhase>(["routing", "local_thinking", "quality_gate", "cloud_escalating", "cloud_thinking"])(
    "en %s piensa con los dos ojitos, no con un ícono",
    (phase) => {
      const { container } = render(<ThinkingIndicator phase={phase} startedAt={Date.now()} />);
      const eyes = container.querySelector("[data-thinking-eyes]");
      expect(eyes).not.toBeNull();
      expect(eyes?.getAttribute("aria-hidden")).toBe("true");
      expect(eyes?.querySelectorAll("[data-thinking-eye]")).toHaveLength(2);
      expect(container.querySelector("svg")).toBeNull();
    },
  );
});
