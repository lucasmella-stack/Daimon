import { describe, expect, it, vi } from "vitest";
import { audioModels, createSensesClient, PHONE_FOLLOWS_PC, phoneSttValue, senseRouteText, sttOptions, whisperSize, whisperSummary, type ProviderConnectionSummary, type WhisperState } from "@daimon/core";

const CONNECTIONS = [{ id: "con_1", label: "OpenAI" }] as ProviderConnectionSummary[];

describe("el Stack en palabras (escritorio y teléfono)", () => {
  it("a dónde va un sentido: la PC, el proveedor con su modelo, o una conexión que ya no está", () => {
    expect(senseRouteText({ target: "local", model: null }, CONNECTIONS)).toBe("en esta PC");
    expect(senseRouteText({ target: "con_1", model: "gpt-4o-mini-tts" }, CONNECTIONS)).toBe("OpenAI · gpt-4o-mini-tts");
    expect(senseRouteText({ target: "con_9", model: "x", available: false }, CONNECTIONS)).toMatch(/ya no está/);
    expect(senseRouteText(null, CONNECTIONS)).toBe("comprobando");
  });

  it("el tamaño de un modelo de Whisper y lo que se lee del oído", () => {
    expect(whisperSize(466)).toBe("466 MB");
    expect(whisperSize(1533)).toBe("1,5 GB");
    const state: WhisperState = { chosen: "small", running: "small", restarting: false, restart_error: null, models: [{ id: "small", label: "Small", size_mb: 466, installed: true, download: null }] };
    expect(whisperSummary(state, false)).toBe("Whisper · Small · andando");
    expect(whisperSummary({ ...state, running: null }, false)).toBe("Whisper · caído");
  });
});

describe("el cliente del Stack del teléfono", () => {
  it("volver la visión al local manda sólo el destino local; instalar pide activarlo al terminar", async () => {
    const fetch = vi.fn(async (_url: string, _init?: RequestInit) => Response.json({ target: "local", model: null }));
    const senses = createSensesClient({ baseUrl: "http://pc:8190", fetch });
    await senses.visionToLocal();
    await senses.installWhisper("medium");
    expect(fetch.mock.calls[0]![0]).toBe("http://pc:8190/v1/senses/vision");
    expect(fetch.mock.calls[0]![1]).toMatchObject({ method: "PUT", body: JSON.stringify({ target: "local" }) });
    expect(fetch.mock.calls[1]![0]).toBe("http://pc:8190/v1/senses/whisper/medium/install?activate=true");
  });
});

describe("el oído del teléfono (20/12): su motor y su respaldo, desde la PC y desde el teléfono", () => {
  it("elegir un modelo de API, volver a seguir a la PC y cambiar el respaldo van a sus rutas", async () => {
    const fetch = vi.fn(async (_url: string, _init?: RequestInit) =>
      Response.json({ follows_pc: true, route: { target: "local", model: null }, fallback: "none" }),
    );
    const senses = createSensesClient({ baseUrl: "http://pc:8190", fetch });
    await senses.setPhoneStt("groq", "whisper-large-v3");
    await senses.setPhoneStt(PHONE_FOLLOWS_PC, null);
    await senses.setPhoneSttFallback("android");
    await senses.setStt("groq", "whisper-large-v3");
    expect(fetch.mock.calls.map(([url, init]) => [url, init?.method, init?.body])).toEqual([
      ["http://pc:8190/v1/senses/stt/phone", "PUT", JSON.stringify({ target: "groq", model: "whisper-large-v3" })],
      ["http://pc:8190/v1/senses/stt/phone", "PUT", JSON.stringify({ target: "pc" })],
      ["http://pc:8190/v1/senses/stt/phone/fallback", "PUT", JSON.stringify({ fallback: "android" })],
      ["http://pc:8190/v1/senses/stt", "PUT", JSON.stringify({ target: "groq", model: "whisper-large-v3" })],
    ]);
  });

  it("sólo se ofrecen los modelos que por el nombre transcriben", () => {
    expect(audioModels(["whisper-large-v3", "llama-3.3-70b", "gpt-4o-transcribe", "tts-1"], "stt")).toEqual(["whisper-large-v3", "gpt-4o-transcribe"]);
    expect(audioModels(["tts-1", "whisper-1"], "tts")).toEqual(["tts-1"]);
  });
});

describe("las opciones del oído, iguales en la PC y en el teléfono", () => {
  const GROQ = { id: "pc_groq", provider: "groq", label: "groq", api_key_configured: true } as ProviderConnectionSummary;
  const SIN_CLAVE = { id: "pc_x", provider: "openai", label: "openai", api_key_configured: false } as ProviderConnectionSummary;

  it("la PC ofrece su Whisper y los modelos que transcriben de las conexiones con clave", () => {
    expect(sttOptions([GROQ, SIN_CLAVE], { pc_groq: ["whisper-large-v3", "llama-3.3-70b"], pc_x: ["whisper-1"] }, "pc")).toEqual([
      { value: "local", label: "Whisper de la PC" },
      { value: "pc_groq/whisper-large-v3", label: "whisper-large-v3 · Groq" },
    ]);
  });

  it("el teléfono además puede seguir a la PC, primero; un elegido fuera del catálogo se muestra, uno vacío no", () => {
    expect(sttOptions([], {}, "phone").map((option) => option.label)).toEqual(["Igual que la PC", "Whisper de la PC"]);
    expect(sttOptions([], {}, "pc", { value: "pc_groq/viejo", label: "viejo" }).map((option) => option.label)).toEqual(["Whisper de la PC", "viejo"]);
    expect(sttOptions([], {}, "pc", { value: "", label: null })).toHaveLength(1);
  });

  it("lo elegido para el teléfono se lee como valor de la lista", () => {
    expect(phoneSttValue({ follows_pc: true, route: { target: "pc_groq", model: "w" }, fallback: "none" })).toBe(PHONE_FOLLOWS_PC);
    expect(phoneSttValue({ follows_pc: false, route: { target: "local", model: null }, fallback: "none" })).toBe("local");
    expect(phoneSttValue({ follows_pc: false, route: { target: "pc_groq", model: "w" }, fallback: "none" })).toBe("pc_groq/w");
  });
});
