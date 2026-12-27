import { describe, expect, it, vi } from "vitest";
import { fetchConnectionsStatus } from "@daimon/core";

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

function client(routes: Record<string, () => Response>) {
  const fetch = vi.fn(async (url: string) => {
    const path = new URL(url).pathname;
    return routes[path]?.() ?? json({ detail: "no" }, 404);
  });
  return { baseUrl: "http://pc:8195", headers: () => ({ Authorization: "Bearer x" }), fetch: fetch as never };
}

describe("qué conexiones están conectadas en la PC, para el teléfono", () => {
  it("junta los tokens y los servidores MCP; los agregados por dirección van aparte", async () => {
    const status = await fetchConnectionsStatus(
      client({
        "/v1/connectors": () => json({ locked: false, connectors: { github: { connected: true }, vercel: { connected: false } } }),
        "/v1/mcp/servers": () =>
          json({
            locked: false,
            servers: [
              { id: "notion", label: "Notion", connected: true },
              { id: "vercel", label: "Vercel", connected: true },
              // Conectado por token y sin el inicio de sesión MCP: sigue conectado.
              { id: "github", label: "GitHub", connected: false },
              { id: "srv-1", label: "Mi servidor", custom: true, connected: false },
            ],
          }),
      }),
    );
    expect(status.connected).toEqual({ github: true, vercel: true, notion: true });
    expect(status.custom).toEqual([{ id: "srv-1", label: "Mi servidor", connected: false }]);
    expect(status.locked).toBe(false);
  });

  it("si una de las dos lecturas falla, la otra se muestra igual", async () => {
    const status = await fetchConnectionsStatus(
      client({ "/v1/connectors": () => json({ locked: true, connectors: { github: { connected: true } } }) }),
    );
    expect(status.connected).toEqual({ github: true });
    expect(status.locked).toBe(true);
  });

  it("si fallan las dos, se dice por qué", async () => {
    await expect(fetchConnectionsStatus(client({}))).rejects.toThrow("no");
  });
});
