import { describe, expect, it, vi } from "vitest";

import {
  codeActivityNotices,
  codeRunContext,
  codeRunAnswer,
  codeRunState,
  codeRunWork,
  codeSessions,
  continueBody,
  createCodeClient,
  lastCodeChoice,
  type CodeActivity,
  type CodeRun,
  type CodeSession,
} from "@daimon/core";

const session = (id: string, updated_at: string, over: Partial<CodeSession> = {}): CodeSession => ({
  id,
  title: id,
  created_at: "",
  updated_at,
  metadata: { workflow: "coding-team-v1" },
  ...over,
});

describe("codeSessions", () => {
  it("sólo las de Código, sin archivadas, la que se movió último primero", () => {
    const list = [
      session("vieja", "2026-11-20T10:00:00Z"),
      session("charla", "2026-11-24T10:00:00Z", { metadata: {} }),
      session("archivada", "2026-11-24T11:00:00Z", { archived: true }),
      session("archivada-adentro", "2026-11-24T12:00:00Z", { metadata: { workflow: "coding-team-v1", archived: true } }),
      session("nueva", "2026-11-23T10:00:00Z"),
    ];

    expect(codeSessions(list).map((s) => s.id)).toEqual(["nueva", "vieja"]);
  });
});

describe("codeRunState y codeRunAnswer", () => {
  it("dice en qué está cada corrida", () => {
    expect(codeRunState({ status: "waiting_approval" })).toBe("waiting");
    expect(codeRunState({ status: "completed" })).toBe("done");
    expect(codeRunState({ status: "failed" })).toBe("failed");
    expect(codeRunState({ status: "cancelled" })).toBe("cancelled");
    // En pausa no es «trabajando»: la pantalla dejaría de releer para siempre si lo fuera.
    expect(codeRunState({ status: "paused" })).toBe("paused");
    expect(codeRunState({ status: "running" })).toBe("working");
    expect(codeRunState({ status: "queued" })).toBe("working");
  });

  it("la respuesta es la última tarea que dijo algo", () => {
    const tasks = [
      { id: "t1", agent_id: "a", status: "completed", result: { output: "primero" } },
      { id: "t2", agent_id: "b", status: "completed", result: { output: "  listo, pasé los tests  " } },
      { id: "t3", agent_id: "c", status: "completed", result: { ok: true } },
      { id: "t4", agent_id: "d", status: "blocked", result: null },
    ];

    expect(codeRunAnswer({ tasks })).toBe("listo, pasé los tests");
    expect(codeRunAnswer({ tasks: [] })).toBe("");
  });
});

describe("createCodeClient", () => {
  it("lista, abre y sigue una sesión con la llave del teléfono", async () => {
    const fetch = vi.fn(async (url: string) =>
      url.endsWith("/sessions")
        ? Response.json({ sessions: [session("ses_1", "2026-11-24T10:00:00Z")] })
        : url.endsWith("/continue")
          ? Response.json({}, { status: 201 })
          : Response.json({ id: "ses_1", runs: [] }),
    );
    const code = createCodeClient({ baseUrl: "http://pc:8190", headers: () => ({ Authorization: "Bearer t" }), fetch });

    expect((await code.fetchSessions()).map((s) => s.id)).toEqual(["ses_1"]);
    expect((await code.fetchSession("ses_1")).runs).toEqual([]);
    await code.continueSession("ses_1", "sumale un test", "telefono-0001");

    const [url, init] = fetch.mock.calls[2] as unknown as [string, RequestInit];
    expect(url).toBe("http://pc:8190/v1/agent-kernel/sessions/ses_1/continue");
    expect(init.method).toBe("POST");
    expect(JSON.parse(String(init.body))).toEqual({ objective: "sumale un test", idempotency_key: "telefono-0001" });
  });

  it("una sesión que todavía trabaja devuelve el motivo del host", async () => {
    const fetch = vi.fn(async () => Response.json({ detail: "Esa sesión todavía está trabajando." }, { status: 409 }));
    const code = createCodeClient({ baseUrl: "", fetch });

    await expect(code.continueSession("ses_1", "otra")).rejects.toThrow("todavía está trabajando");
  });
});

describe("la caja de Código del teléfono", () => {
  const run = (created_at: string, policy: CodeRun["policy"]): CodeRun => ({
    id: created_at,
    objective: "x",
    status: "completed",
    created_at,
    tasks: [],
    policy,
  });

  it("al abrir muestra el modo y el modelo de la última corrida", () => {
    const runs = [
      run("2026-11-25T10:00:00Z", { run_mode: "plan", model_ref: "local" }),
      run("2026-11-25T11:00:00Z", { run_mode: "auto", model_ref: "connection:c1/deepseek-flash" }),
    ];
    expect(lastCodeChoice({ runs })).toEqual({ mode: "auto", model: { modelRef: "connection:c1/deepseek-flash" } });
    expect(lastCodeChoice({ runs: [run("a", { run_mode: "plan", team: { roles: [] } })] })).toEqual({
      mode: "plan",
      model: { team: true },
    });
  });

  it("sin modo (pide permiso para escribir) se ve Manual; sin modelo, local", () => {
    expect(lastCodeChoice({ runs: [run("a", { run_mode: null, model_tag: "peon" })] })).toEqual({
      mode: "manual",
      model: { modelRef: "local" },
    });
    expect(lastCodeChoice(null)).toEqual({ mode: "manual", model: { modelRef: "local" } });
  });

  it("el cuerpo de /continue lleva una sola fuente de modelo y los adjuntos sólo si hay", () => {
    expect(continueBody("seguí", "k-0001", { mode: "auto", model: { team: true } })).toEqual({
      objective: "seguí",
      idempotency_key: "k-0001",
      run_mode: "auto",
      team: true,
    });
    expect(continueBody("seguí", undefined, { mode: "ask", model: { modelRef: "local" }, attachmentIds: ["ctx_1"] })).toEqual({
      objective: "seguí",
      run_mode: "ask",
      model_ref: "local",
      attachment_ids: ["ctx_1"],
    });
    expect(continueBody("seguí")).toEqual({ objective: "seguí" });
  });

  it("detiene, adjunta y lee los modelos por las rutas que deja pasar la puerta", async () => {
    const fetch = vi.fn(async (url: string) =>
      url.endsWith("/attachments")
        ? Response.json({ id: "ctx_1", name: "foto.png", content_type: "image/png", kind: "image", size: 3 }, { status: 201 })
        : url.endsWith("/code-models")
          ? Response.json({ local: { ref: "local", model: "m", provider: null, variants: [] }, cloud: [], cloud_default: null, team: "team" })
          : Response.json({}),
    );
    const code = createCodeClient({ baseUrl: "http://pc:8190", headers: () => ({ Authorization: "Bearer t" }), fetch });

    await code.cancelRun("run_1");
    expect((await code.uploadAttachment(new Blob(["abc"]), "foto.png")).id).toBe("ctx_1");
    expect((await code.fetchModels()).team).toBe("team");

    const urls = fetch.mock.calls.map((call) => (call as unknown as [string])[0]);
    expect(urls).toEqual([
      "http://pc:8190/v1/agent-kernel/runs/run_1/cancel",
      "http://pc:8190/v1/agent-context/attachments",
      "http://pc:8190/v1/phone/code-models",
    ]);
    const upload = (fetch.mock.calls[1] as unknown as [string, RequestInit])[1];
    expect(upload.body).toBeInstanceOf(FormData);
    expect((upload.headers as Record<string, string>).Authorization).toBe("Bearer t");
  });

  it("crea una sesión en un repo conocido y devuelve su id", async () => {
    const fetch = vi.fn(async () => Response.json({ session: { id: "ses_9" }, run: { id: "run_9" } }, { status: 201 }));
    const code = createCodeClient({ baseUrl: "http://pc:8190", fetch });

    const created = await code.startSession("repos/daimon", "sumale un test", "tel-0001", { mode: "plan", model: { team: true } });

    expect(created.id).toBe("ses_9");
    const [url, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("http://pc:8190/v1/agent-kernel/coding-sessions");
    expect(JSON.parse(String(init.body))).toEqual({
      objective: "sumale un test",
      idempotency_key: "tel-0001",
      run_mode: "plan",
      team: true,
      workspace: "repos/daimon",
    });
  });

  it("un repo que no se usó desde la PC devuelve el motivo del host", async () => {
    const fetch = vi.fn(async () => Response.json({ detail: "Ese repo todavía no se usó desde la PC" }, { status: 409 }));
    const code = createCodeClient({ baseUrl: "", fetch });
    await expect(code.startSession("/etc", "x", "tel-0002", { mode: "ask", model: { modelRef: "local" } })).rejects.toThrow("todavía no se usó");
  });
});

describe("codeActivityNotices", () => {
  const act = (session_id: string, run_id: string, status: string): CodeActivity => ({
    session_id,
    title: `Sesión ${session_id}`,
    run_id,
    status,
    updated_at: "",
  });

  it("la primera lectura no avisa nada", () => {
    expect(codeActivityNotices(null, [act("s1", "r1", "completed")])).toEqual([]);
  });

  it("avisa lo que trabajaba y terminó, falló o pide aprobar", () => {
    const before = [act("s1", "r1", "running"), act("s2", "r2", "running"), act("s3", "r3", "queued")];
    const after = [act("s1", "r1", "completed"), act("s2", "r2", "failed"), act("s3", "r3", "waiting_approval")];
    expect(codeActivityNotices(before, after)).toEqual([
      { sessionId: "s1", kind: "done", title: "Terminó", body: "Sesión s1" },
      { sessionId: "s2", kind: "failed", title: "No pudo terminar", body: "Sesión s2" },
      { sessionId: "s3", kind: "waiting", title: "Pide aprobar algo en la PC", body: "Sesión s3" },
    ]);
  });

  it("no repite: lo que ya estaba terminado, lo detenido y lo que sigue trabajando no avisan", () => {
    const before = [act("s1", "r1", "completed"), act("s2", "r2", "running"), act("s3", "r3", "running")];
    const after = [act("s1", "r1", "completed"), act("s2", "r2", "cancelled"), act("s3", "r3", "running")];
    expect(codeActivityNotices(before, after)).toEqual([]);
  });

  it("una corrida nueva que empezó y terminó entre dos lecturas también avisa", () => {
    const before = [act("s1", "r1", "completed")];
    expect(codeActivityNotices(before, [act("s1", "r2", "completed")]).map((n) => n.kind)).toEqual(["done"]);
    // Una sesión que no estaba (la acaban de crear) recién avisa cuando se la vio trabajar.
    expect(codeActivityNotices(before, [act("s1", "r1", "completed"), act("s9", "r9", "completed")])).toEqual([]);
  });
});

describe("renombrar y leer los cambios", () => {
  it("renombra con PATCH del título y lee el diff de la corrida", async () => {
    const fetch = vi.fn(async (url: string) =>
      url.endsWith("/diff") ? Response.json({ run_id: "run_1", status: " M a.py", diff: "diff --git a/a.py b/a.py" }) : Response.json({}),
    );
    const code = createCodeClient({ baseUrl: "http://pc:8190", fetch });

    await code.renameSession("ses_1", "Nuevo nombre");
    await expect(code.fetchRunDiff("run_1")).resolves.toEqual({ diff: "diff --git a/a.py b/a.py", status: " M a.py" });

    const [url, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("http://pc:8190/v1/agent-kernel/sessions/ses_1");
    expect(init.method).toBe("PATCH");
    expect(JSON.parse(String(init.body))).toEqual({ title: "Nuevo nombre" });
    expect((fetch.mock.calls[1] as unknown as [string])[0]).toBe("http://pc:8190/v1/agent-kernel/coding-runs/run_1/diff");
  });
});

describe("codeRunContext", () => {
  const task = (result: unknown) => ({ id: "t5", agent_id: "a", status: "completed", result });

  it("el contexto de la última tarea que lo informó", () => {
    expect(codeRunContext({ tasks: [task({ context_used: 900, context_window: 8192 }), task({ context_used: 2048, context_window: 8192 })] })).toEqual({
      used: 2048,
      window: 8192,
    });
    expect(codeRunContext({ tasks: [task({ context_used: 1200, context_window: null })] })).toEqual({ used: 1200, window: null });
  });

  it("si la última no lo dijo, no hay dato (no se muestra el de otra)", () => {
    expect(codeRunContext({ tasks: [task({ context_used: 900 }), task({ output: "listo" })] })).toBeNull();
    expect(codeRunContext(null)).toBeNull();
  });
});

describe("la Carpeta de la sesión", () => {
  it("lista, lee y guarda en la sesión, con la ruta en la URL codificada", async () => {
    const fetch = vi.fn(async (url: string) =>
      url.includes("/files?")
        ? Response.json({ dir: "src", entries: [{ name: "a b.ts", path: "src/a b.ts", type: "file", size: 3 }] })
        : url.includes("/file?")
          ? Response.json({ path: "src/a b.ts", content: "x", sha256: "h".repeat(64), size: 1 })
          : Response.json({ sha256: "n".repeat(64) }),
    );
    const code = createCodeClient({ baseUrl: "http://pc:8190", fetch });

    expect((await code.listFiles("ses_1", "src"))[0]!.name).toBe("a b.ts");
    expect((await code.readFile("ses_1", "src/a b.ts")).content).toBe("x");
    await code.writeFile("ses_1", "src/a b.ts", "y", "h".repeat(64));

    const urls = fetch.mock.calls.map((call) => (call as unknown as [string])[0]);
    expect(urls).toEqual([
      "http://pc:8190/v1/agent-kernel/sessions/ses_1/files?dir=src",
      "http://pc:8190/v1/agent-kernel/sessions/ses_1/file?path=src%2Fa%20b.ts",
      "http://pc:8190/v1/agent-kernel/sessions/ses_1/file",
    ]);
    const put = (fetch.mock.calls[2] as unknown as [string, RequestInit])[1];
    expect(put.method).toBe("PUT");
    expect(JSON.parse(String(put.body))).toEqual({ path: "src/a b.ts", content: "y", expected_sha256: "h".repeat(64) });
  });

  it("si cambió mientras se editaba, el motivo del host llega", async () => {
    const fetch = vi.fn(async () => Response.json({ detail: "El archivo cambió desde que lo abriste" }, { status: 409 }));
    const code = createCodeClient({ baseUrl: "", fetch });
    await expect(code.writeFile("ses_1", "a.ts", "y", "h".repeat(64))).rejects.toThrow("cambió");
  });
});

describe("el Git de la sesión", () => {
  const estado = { branch: "daimon/login", upstream: null, changes: [], log: [] };

  it("lee el estado, confirma con el mensaje y sincroniza, todo bajo la sesión", async () => {
    const fetch = vi.fn(async (url: string) =>
      url.endsWith("/git/commit") ? Response.json({ commit: "c".repeat(40), status: estado }) : Response.json(estado),
    );
    const code = createCodeClient({ baseUrl: "http://pc:8190", fetch });

    expect((await code.fetchGit("ses_1")).branch).toBe("daimon/login");
    expect((await code.commitGit("ses_1", "Tope a 9 s")).changes).toEqual([]);
    await code.syncGit("ses_1");

    const calls = fetch.mock.calls.map((call) => call as unknown as [string, RequestInit | undefined]);
    expect(calls.map(([url]) => url)).toEqual([
      "http://pc:8190/v1/agent-kernel/sessions/ses_1/git",
      "http://pc:8190/v1/agent-kernel/sessions/ses_1/git/commit",
      "http://pc:8190/v1/agent-kernel/sessions/ses_1/git/sync",
    ]);
    expect(JSON.parse(String(calls[1]![1]!.body))).toEqual({ message: "Tope a 9 s" });
    expect(calls[2]![1]!.method).toBe("POST");
  });

  it("sin remoto, el motivo del host llega", async () => {
    const fetch = vi.fn(async () => Response.json({ detail: "Esta copia no tiene remoto" }, { status: 409 }));
    await expect(createCodeClient({ baseUrl: "", fetch }).syncGit("ses_1")).rejects.toThrow("no tiene remoto");
  });
});

describe("la consola de la sesión", () => {
  const sse = (lines: string[]) =>
    new Response(
      new ReadableStream({
        start(controller) {
          for (const line of lines) controller.enqueue(new TextEncoder().encode(line));
          controller.close();
        },
      }),
    );

  it("abre, transmite desde una posición, escribe, cambia el tamaño y cierra", async () => {
    const fetch = vi.fn(async (url: string) =>
      url.endsWith("/stream?since=7")
        ? sse([`data: {"type":"data","start":7,"end":9,"b64":"aG8="}\n\n`, ": latido\n\n", `data: {"type":"exit","code":0}\n\n`])
        : url.endsWith("/pty")
          ? Response.json({ id: "pty_1" })
          : Response.json({ ok: true }),
    );
    const code = createCodeClient({ baseUrl: "http://pc:8190", fetch });

    expect(await code.openPty("ses_1", 80, 24)).toBe("pty_1");
    const events: unknown[] = [];
    await code.streamPty("ses_1", "pty_1", 7, (event) => events.push(event));
    await code.sendPty("ses_1", "pty_1", "ls\r");
    await code.resizePty("ses_1", "pty_1", 50, 20);
    await code.closePty("ses_1", "pty_1");

    expect(events).toEqual([
      { type: "data", start: 7, end: 9, b64: "aG8=" },
      { type: "exit", code: 0 },
    ]);
    const calls = fetch.mock.calls.map((call) => call as unknown as [string, RequestInit | undefined]);
    expect(calls.map(([url, init]) => `${init?.method ?? "GET"} ${url}`)).toEqual([
      "POST http://pc:8190/v1/agent-kernel/sessions/ses_1/pty",
      "GET http://pc:8190/v1/agent-kernel/sessions/ses_1/pty/pty_1/stream?since=7",
      "POST http://pc:8190/v1/agent-kernel/sessions/ses_1/pty/pty_1/input",
      "POST http://pc:8190/v1/agent-kernel/sessions/ses_1/pty/pty_1/resize",
      "DELETE http://pc:8190/v1/agent-kernel/sessions/ses_1/pty/pty_1",
    ]);
    expect(JSON.parse(String(calls[2]![1]!.body))).toEqual({ data: "ls\r" });
    expect(JSON.parse(String(calls[3]![1]!.body))).toEqual({ cols: 50, rows: 20 });
  });

  it("cerrar una que ya no está no es una falla; abrir una de más dice el motivo", async () => {
    const code = createCodeClient({ baseUrl: "", fetch: async () => new Response("", { status: 404 }) });
    await expect(code.closePty("ses_1", "pty_1")).resolves.toBeUndefined();
    const full = createCodeClient({ baseUrl: "", fetch: async () => Response.json({ detail: "Ya hay 3 consolas abiertas" }, { status: 409 }) });
    await expect(full.openPty("ses_1", 80, 24)).rejects.toThrow("Ya hay 3 consolas");
  });
});

describe("codeRunWork: lo que el teléfono muestra además de la respuesta", () => {
  const step = (text: string) => ({ tool: "file_read", text, ok: true });

  it("en marcha dice qué hace ahora y sus pasos, sin repetir el último", () => {
    const work = codeRunWork({
      tasks: [
        {
          id: "a",
          agent_id: "native-coder",
          status: "running",
          result: null,
          progress: { text: "Leí a.py · pensando el siguiente paso…" },
          steps: [step("Leí a.py")],
        },
      ],
    });
    expect(work.now).toBe("Pensando el siguiente paso…");
    expect(work.tasks).toEqual([{ id: "a", title: "", running: true, steps: [expect.objectContaining({ text: "Leí a.py" })] }]);
  });

  it("si falló, el motivo; terminada, los pasos guardados con el resultado", () => {
    expect(codeRunWork({ tasks: [{ id: "a", agent_id: "x", status: "failed", result: null, error: " Siguen en rojo. " }] }).error).toBe(
      "Siguen en rojo.",
    );
    const done = codeRunWork({ tasks: [{ id: "a", agent_id: "x", status: "completed", result: { steps: [step("Leí a.py")] } }] });
    expect(done.tasks[0]).toMatchObject({ id: "a", running: false });
  });

  it("las tareas van en el orden en que se hicieron, no en el que vinieron", () => {
    const tasks = [
      { id: "revisar", title: "Revisar", agent_id: "r", status: "completed", result: { output: "Revisado", steps: [step("Miré")] }, depends: ["hacer"] },
      { id: "hacer", title: "Hacer", agent_id: "c", status: "completed", result: { output: "Hecho", steps: [step("Edité")] } },
    ];
    expect(codeRunAnswer({ tasks })).toBe("Revisado");
    expect(codeRunWork({ tasks }).tasks.map((task) => task.title)).toEqual(["Hacer", "Revisar"]);
  });
});
