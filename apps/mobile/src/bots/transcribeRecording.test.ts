import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("react", () => ({}));
vi.mock("react-native", () => ({ Platform: { OS: "android" } }));
vi.mock("expo-audio", () => ({ RecordingPresets: { HIGH_QUALITY: { android: {} } } }));
vi.mock("expo-speech-recognition", () => ({}));
vi.mock("./whoListens", () => ({}));
vi.mock("../files/assetBlob", () => ({ assetBlob: ({ uri }: { uri: string }) => new Blob([uri]) }));
// `hostRequest` elige casa o relevo; acá, la casa: arma la dirección y suma la llave como el cliente de verdad.
vi.mock("./client", () => ({
  hostRequest: (path: string, init: RequestInit) =>
    fetch(`http://pc:8195${path}`, { ...init, headers: { Authorization: "Bearer llave" } }),
}));

const { transcribeRecording } = await import("./useDictation");

describe("transcribeRecording", () => {
  afterEach(() => vi.unstubAllGlobals());

  const respond = (status: number, body: string) =>
    vi.stubGlobal("fetch", vi.fn(async () => new Response(body, { status })));

  it("sube el audio grabado como archivo con la llave del teléfono y devuelve el texto sin espacios de más", async () => {
    respond(200, JSON.stringify({ text: "  ¿cómo estás?  " }));
    await expect(transcribeRecording("file:///grabacion.m4a")).resolves.toBe("¿cómo estás?");
    const [url, init] = vi.mocked(fetch).mock.calls[0] as [string, RequestInit];
    expect(url).toBe("http://pc:8195/v1/bots/stt");
    expect(init.headers).toEqual({ Authorization: "Bearer llave" });
    const file = (init.body as FormData).get("file") as File;
    expect(file.name).toBe("dictado.m4a");
  });

  it("si Whisper no contestó, muestra el motivo del host", async () => {
    respond(502, JSON.stringify({ detail: "whisper no respondió" }));
    await expect(transcribeRecording("file:///grabacion.m4a")).rejects.toThrow("whisper no respondió");
  });

  it("un error que no es JSON dice el código HTTP", async () => {
    respond(500, "Internal Server Error");
    await expect(transcribeRecording("file:///grabacion.m4a")).rejects.toThrow("HTTP 500");
  });

  it("sin habla, el host devuelve texto vacío y no es un error", async () => {
    respond(200, JSON.stringify({ text: "" }));
    await expect(transcribeRecording("file:///grabacion.m4a")).resolves.toBe("");
  });
});

describe("el nombre del audio lleva su formato (20/12)", () => {
  afterEach(() => vi.unstubAllGlobals());
  it("el dictado en vivo graba AAC: el host tiene que saberlo para leerlo", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ text: "hola" }), { status: 200 })));
    await transcribeRecording("file:///cache/dictado-123.aac");
    const [, init] = vi.mocked(fetch).mock.calls[0] as [string, RequestInit];
    expect(((init.body as FormData).get("file") as File).name).toBe("dictado.aac");
  });
});

describe("un parcial va marcado (20/12)", () => {
  afterEach(() => vi.unstubAllGlobals());
  it("el host sabe que es un parcial: si ya hay otro en curso, lo rechaza sin pasarlo a Whisper", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ text: "hola" }), { status: 200 })));
    await transcribeRecording("file:///cache/dictado-123.aac", { partial: true });
    await transcribeRecording("file:///cache/dictado-123.aac");
    const bodies = vi.mocked(fetch).mock.calls.map(([, init]) => (init as RequestInit).body as FormData);
    expect(bodies[0]?.get("partial")).toBe("1");
    expect(bodies[1]?.get("partial")).toBeNull();
  });
});
