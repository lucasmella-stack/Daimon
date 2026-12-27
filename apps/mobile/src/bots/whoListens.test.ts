import { describe, expect, it, vi } from "vitest";

vi.mock("./client", () => ({ hostRequest: vi.fn() }));
vi.mock("@react-native-async-storage/async-storage", () => ({
  default: { getItem: vi.fn(), setItem: vi.fn() },
}));

const { whoListens } = await import("./whoListens");

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status });
const LOCAL = {
  follows_pc: true,
  route: { target: "local", model: null, available: true },
  fallback: "android",
};

function deps(
  response: () => Promise<Response>,
  cached: "none" | "android" = "none",
) {
  const saved: string[] = [];
  return {
    saved,
    deps: {
      request: vi.fn(response),
      readFallback: async () => cached,
      saveFallback: async (value: "none" | "android") => void saved.push(value),
      timeoutMs: 50,
    },
  };
}

describe("al tocar el micrófono, quién escucha (20/12)", () => {
  it("la PC contesta: escucha ella y se guarda su respaldo para cuando no esté", async () => {
    const { deps: d, saved } = deps(async () => json(200, LOCAL));
    await expect(whoListens(d)).resolves.toBe("pc-live");
    expect(d.request).toHaveBeenCalledWith("/v1/senses/stt/phone");
    expect(saved).toEqual(["android"]);
  });

  it("sin red o con el relevo diciendo que la PC no está: el respaldo guardado", async () => {
    await expect(
      whoListens(
        deps(
          () => Promise.reject(new TypeError("Network request failed")),
          "android",
        ).deps,
      ),
    ).resolves.toBe("android");
    await expect(
      whoListens(
        deps(async () => json(503, { detail: "la PC no está" }), "android")
          .deps,
      ),
    ).resolves.toBe("android");
    await expect(
      whoListens(deps(async () => json(504, {}), "none").deps),
    ).resolves.toBe("none");
  });

  it("la PC tarda demasiado: cuenta como que no está", async () => {
    const slow = () => new Promise<Response>(() => undefined);
    await expect(whoListens(deps(slow, "android").deps)).resolves.toBe(
      "android",
    );
  });

  it("una PC vieja sin la ruta igual dicta, sin parciales", async () => {
    await expect(
      whoListens(
        deps(async () => json(404, { detail: "Not Found" }), "android").deps,
      ),
    ).resolves.toBe("pc");
  });

  it("cualquier 5xx es que la PC no está, y una respuesta rota no guarda basura", async () => {
    await expect(whoListens(deps(async () => json(500, {}), "android").deps)).resolves.toBe("android");
    const broken = deps(async () => new Response("<html>", { status: 200 }), "android");
    await expect(whoListens(broken.deps)).resolves.toBe("pc");
    expect(broken.saved).toEqual([]);
    const missing = deps(async () => json(200, { route: { target: "local" } }), "none");
    await expect(whoListens(missing.deps)).resolves.toBe("pc-live");
    expect(missing.saved).toEqual([]);
  });
});
