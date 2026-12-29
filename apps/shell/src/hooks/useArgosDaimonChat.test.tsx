// @vitest-environment jsdom
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

const mic = vi.hoisted(() => ({ problem: (_message: string) => {} }));
vi.mock("./useScreenDictation", () => ({
  useScreenDictation: (_onText: unknown, _live: unknown, onProblem: (message: string) => void) => {
    mic.problem = onProblem;
    return { dictating: false, toggle: vi.fn(), stop: vi.fn() };
  },
}));

import { useArgosDaimonChat } from "./useArgosDaimonChat";

afterEach(cleanup);

it("si el micrófono no anda, Daimon lo dice en su caja del tablero", () => {
  const { result } = renderHook(() => useArgosDaimonChat({ streaming: "", onSend: async () => "" }));
  act(() => mic.problem("Falta el oído."));
  expect(result.current.answer).toBe("Falta el oído.");
});
