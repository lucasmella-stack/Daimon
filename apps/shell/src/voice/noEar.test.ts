import { afterEach, expect, it, vi } from "vitest";

import { logger } from "../app/logger";
import { getWhisper } from "../app/sensesApi";
import { noEarReason } from "./noEar";

vi.mock("../app/sensesApi", () => ({ getWhisper: vi.fn() }));
afterEach(() => vi.restoreAllMocks());

it("si no se pudo preguntar por el oído, lo deja en el registro y no promete que falta", async () => {
  const warn = vi.spyOn(logger, "warn").mockImplementation(() => {});
  const cause = new Error("el host no respondió");
  vi.mocked(getWhisper).mockRejectedValue(cause);
  expect(await noEarReason()).toContain("todavía no contesta");
  expect(warn).toHaveBeenCalledWith(expect.any(String), cause);
});
