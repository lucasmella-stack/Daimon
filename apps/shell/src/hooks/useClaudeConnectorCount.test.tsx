// @vitest-environment jsdom
import { renderHook, waitFor } from "@testing-library/react";
import { expect, it, vi } from "vitest";

import { useClaudeConnectorCount } from "./useClaudeConnectorCount";

const list = vi.hoisted(() => vi.fn());
vi.mock("../app/cliAgentsApi", () => ({ listClaudeConnectors: list }));

it("cuenta los prendidos de esa carpeta, y al pasar a otra no muestra los de la anterior", async () => {
  list.mockImplementation(async (folder: string) => ({
    connectors: folder === "/empresa" ? [{ enabled: true }, { enabled: false }, { enabled: false }] : [],
  }));
  const { result, rerender } = renderHook(({ folder }) => useClaudeConnectorCount(folder), {
    initialProps: { folder: "/empresa" as string | null },
  });
  await waitFor(() => expect(result.current).toEqual({ on: 1, total: 3 }));
  rerender({ folder: "/sin" });
  expect(result.current).toBeNull();
  rerender({ folder: null });
  expect(result.current).toBeNull();
  expect(list.mock.calls.map(([folder]) => folder)).toEqual(["/empresa", "/sin"]);
});
