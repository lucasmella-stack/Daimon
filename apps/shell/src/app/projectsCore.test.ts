import { describe, expect, it, vi } from "vitest";

import { createProjectsClient, JOB_STATUS_LABELS, SOURCE_STATUS_LABELS } from "@daimon/core";

function client(respond: () => Response) {
  const fetch = vi.fn(async (_url: string, _init?: RequestInit) => respond());
  return { fetch, projects: createProjectsClient({ baseUrl: "http://pc:8190", headers: () => ({ Authorization: "Bearer t" }), fetch }) };
}

describe("createProjectsClient (el mismo para el escritorio y el teléfono)", () => {
  it("sube un archivo con su nombre (el teléfono lo da aparte) y la cuenta personal", async () => {
    const { fetch, projects } = client(() => Response.json({ id: "src_1" }));
    await projects.uploadSource("prj_1", new Blob(["hola"], { type: "text/markdown" }), "notas.md");
    const [url, init] = fetch.mock.calls[0]!;
    expect(url).toBe("http://pc:8190/v1/projects/prj_1/sources");
    const body = init?.body as FormData;
    expect((body.get("file") as File).name).toBe("notas.md");
    expect(body.get("tenant_id")).toBe("personal");
    expect(init?.headers).toEqual({ Authorization: "Bearer t" });
  });

  it("un proyecto por id, y un error del host se lanza con su motivo", async () => {
    const ok = client(() => Response.json({ id: "prj_1", name: "Recetas" }));
    expect((await ok.projects.getProject("prj_1")).name).toBe("Recetas");
    expect(ok.fetch.mock.calls[0]![0]).toBe("http://pc:8190/v1/projects/prj_1");
    const caido = client(() => Response.json({ detail: "no existe" }, { status: 404 }));
    await expect(caido.projects.getProject("x")).rejects.toThrow("no existe");
  });

  it("Estudio manda el documento, el tipo y el foco recortado; sin modelo ni foco no los manda", async () => {
    const { fetch, projects } = client(() => Response.json({ kind: "quiz" }));
    await projects.study("prj_1", "quiz", "src_1", "deepseek-flash", "  sólo el capítulo 2  ");
    await projects.study("prj_1", "summary", "src_2", undefined, "   ");
    const [url, init] = fetch.mock.calls[0]!;
    expect(url).toBe("http://pc:8190/v1/projects/prj_1/study");
    expect(init?.method).toBe("POST");
    expect(JSON.parse(init?.body as string)).toEqual({
      tenant_id: "personal", kind: "quiz", source_id: "src_1", model: "deepseek-flash", focus: "sólo el capítulo 2",
    });
    expect(JSON.parse(fetch.mock.calls[1]![1]?.body as string)).toEqual({ tenant_id: "personal", kind: "summary", source_id: "src_2" });
  });

  it("los estados se dicen igual en los dos", () => {
    expect(SOURCE_STATUS_LABELS.indexed).toBe("indexado");
    expect(JOB_STATUS_LABELS.running).toBe("leyendo los documentos…");
  });
});
