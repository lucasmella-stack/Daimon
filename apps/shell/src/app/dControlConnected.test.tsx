// @vitest-environment jsdom
import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const status = vi.fn();
vi.mock("./dControlApi", () => ({ fetchDControlStatus: () => status() }));

import { announceDControlChange, useDControlConnected } from "./dControlConnected";

afterEach(() => status.mockReset());

describe("useDControlConnected", () => {
  it("dice que no hasta que el host confirma un conector", async () => {
    status.mockResolvedValue({ configured: true, url: "https://x" });
    const { result } = renderHook(() => useDControlConnected());
    expect(result.current).toBe(false);
    await waitFor(() => expect(result.current).toBe(true));
  });

  it("sin conector, o con el host caído, es que no", async () => {
    status.mockRejectedValue(new Error("caído"));
    const { result } = renderHook(() => useDControlConnected());
    await waitFor(() => expect(status).toHaveBeenCalled());
    expect(result.current).toBe(false);
  });

  it("vuelve a mirar cuando se guarda el conector", async () => {
    status.mockResolvedValue({ configured: false, url: "" });
    const { result } = renderHook(() => useDControlConnected());
    await waitFor(() => expect(status).toHaveBeenCalledTimes(1));
    status.mockResolvedValue({ configured: true, url: "https://x" });
    act(() => announceDControlChange());
    await waitFor(() => expect(result.current).toBe(true));
  });
});
