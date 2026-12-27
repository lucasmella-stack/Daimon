import { beforeEach, describe, expect, it, vi } from "vitest";

const expoFetch = vi.fn();
vi.mock("expo-crypto", () => ({ getRandomValues: (a: Uint8Array<ArrayBuffer>) => globalThis.crypto.getRandomValues(a) }));
vi.mock("expo/fetch", () => ({ fetch: (...args: unknown[]) => expoFetch(...args) }));

const stored = vi.fn(async (_key: string, _value: string) => undefined);
vi.mock("expo-secure-store", () => ({ setItemAsync: (key: string, value: string) => stored(key, value) }));
vi.mock("react-native", () => ({ Platform: { OS: "android" } }));

const client = await import("./client");

const PAIRING = { url: "http://100.64.0.10:8195", token: "llave", deviceId: "dev_1", name: "S23" };

describe("el cliente del host en el teléfono", () => {
  beforeEach(() => {
    expoFetch.mockReset();
    client.setHostPairing(null, null);
  });

  it("emparejado, le habla a la dirección del QR con la llave del teléfono", async () => {
    client.setHostPairing(PAIRING, () => undefined);
    expect(client.hostUrl()).toBe("http://100.64.0.10:8195");
    expect(client.hostHeaders()).toEqual({ Authorization: "Bearer llave" });
    expoFetch.mockResolvedValue(new Response(JSON.stringify({ text: "ok" }), { status: 200 }));
    await client.botsClient.fetchBots().catch(() => undefined);
    const [url, init] = expoFetch.mock.calls[0] as [string, RequestInit];
    expect(url.startsWith("http://100.64.0.10:8195/v1/bots")).toBe(true);
    expect(new Headers(init.headers).get("Authorization")).toBe("Bearer llave");
  });

  it("un 401 con llave quiere decir que lo quitaron en la computadora: vuelve a la pantalla de conectar", async () => {
    const unpaired = vi.fn();
    client.setHostPairing(PAIRING, unpaired);
    expoFetch.mockResolvedValue(new Response("{}", { status: 401 }));
    await client.botsClient.fetchBots().catch(() => undefined);
    expect(unpaired).toHaveBeenCalledOnce();
  });

  it("sin emparejar, un 401 no desempareja nada (la vista web de desarrollo)", async () => {
    const unpaired = vi.fn();
    client.setHostPairing(null, unpaired);
    expect(client.hostHeaders()).toEqual({});
    expoFetch.mockResolvedValue(new Response("{}", { status: 401 }));
    await client.botsClient.fetchBots().catch(() => undefined);
    expect(unpaired).not.toHaveBeenCalled();
  });

  it("si la PC ya no tiene servidor, el teléfono lo suelta y lo deja guardado", async () => {
    const standby = { relay: "https://relevo.daimon.soy", pc: "b".repeat(32), pk: "x", token: "otra" };
    client.setHostPairing({ ...PAIRING, standby }, () => undefined);
    expoFetch.mockResolvedValue(new Response('{"pc":null}', { status: 200 }));
    await client.syncStandby();
    expect(client.currentPairing()?.standby).toBeUndefined();
    expect(JSON.parse(stored.mock.calls[0]![1])).toEqual(PAIRING);
  });

  it("si lo desconectaron mientras preguntaba, no lo vuelve a guardar", async () => {
    stored.mockClear();
    client.setHostPairing({ ...PAIRING, standby: { relay: "r", pc: "b", pk: "x", token: "t" } }, () => undefined);
    expoFetch.mockImplementation(async () => {
      client.setHostPairing(null, null);
      return new Response('{"pc":null}', { status: 200 });
    });
    await client.syncStandby();
    expect(stored).not.toHaveBeenCalled();
    expect(client.currentPairing()).toBeNull();
  });
});
