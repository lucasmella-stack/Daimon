import { describe, expect, it, vi } from "vitest";
import { createCodeClient, type CodeSession } from "@daimon/core";

// El almacenamiento del teléfono no existe en node: acá sólo se prueba qué se acepta de lo guardado.
vi.mock("@react-native-async-storage/async-storage", () => ({ default: { getItem: vi.fn(), setItem: vi.fn() } }));

const { isPinned, parseCollapsedRepos, pinnedFirst, sessionStatus, toggleRepo } = await import("./sessionList");

const session = (id: string, metadata: Record<string, unknown> = {}): CodeSession => ({
  id,
  title: id,
  created_at: "2026-12-01T00:00:00Z",
  updated_at: "2026-12-01T00:00:00Z",
  metadata,
});

describe("las sesiones fijadas", () => {
  it("una sesión está fijada sólo si el host la guardó así", () => {
    expect(isPinned(session("a", { pinned: true }))).toBe(true);
    expect(isPinned(session("b"))).toBe(false);
    expect(isPinned(session("c", { pinned: "sí" }))).toBe(false);
  });

  it("van primero, y el resto queda en el orden en que venía", () => {
    const list = [session("a"), session("b", { pinned: true }), session("c"), session("d", { pinned: true })];
    expect(pinnedFirst(list).map((item) => item.id)).toEqual(["b", "d", "a", "c"]);
  });
});

describe("los repos plegados", () => {
  it("lee la lista guardada y descarta lo que no es una lista de textos", () => {
    expect(parseCollapsedRepos('["/a","/b"]')).toEqual(["/a", "/b"]);
    expect(parseCollapsedRepos(null)).toEqual([]);
    expect(parseCollapsedRepos("no es json")).toEqual([]);
    expect(parseCollapsedRepos('{"a":1}')).toEqual([]);
    expect(parseCollapsedRepos('["/a",3]')).toEqual(["/a"]);
  });

  it("tocar un repo lo pliega, y tocarlo de nuevo lo abre", () => {
    expect(toggleRepo([], "/a")).toEqual(["/a"]);
    expect(toggleRepo(["/a", "/b"], "/a")).toEqual(["/b"]);
  });
});

describe("en qué anda una sesión, para su ícono", () => {
  it("lo que pide algo de la persona gana: esperando aprobación y fallada", () => {
    expect(sessionStatus("waiting")).toBe("approval");
    expect(sessionStatus("failed")).toBe("failed");
  });

  it("después trabajando y en pausa; quieta, nada", () => {
    expect(sessionStatus("working")).toBe("working");
    expect(sessionStatus("paused")).toBe("paused");
    expect(sessionStatus("done")).toBeNull();
    expect(sessionStatus("cancelled")).toBeNull();
    expect(sessionStatus(undefined)).toBeNull();
  });
});

describe("fijar y archivar una sesión desde el teléfono", () => {
  const client = (fetch: ReturnType<typeof vi.fn>) =>
    createCodeClient({ baseUrl: "http://pc:8195", headers: () => ({ Authorization: "Bearer llave" }), fetch: fetch as never });

  it("manda sólo lo que cambia, con la llave", async () => {
    const fetch = vi.fn(async () => new Response("{}", { status: 200 }));
    await client(fetch).updateSession("ses_1", { pinned: true });
    const [url, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("http://pc:8195/v1/agent-kernel/sessions/ses_1");
    expect(init.method).toBe("PATCH");
    expect(JSON.parse(String(init.body))).toEqual({ pinned: true });
    expect(new Headers(init.headers).get("Authorization")).toBe("Bearer llave");
  });

  it("si el host no deja, lo dice", async () => {
    const fetch = vi.fn(async () => new Response(JSON.stringify({ detail: "No se puede" }), { status: 409 }));
    await expect(client(fetch).updateSession("ses_1", { archived: true })).rejects.toThrow();
  });
});
