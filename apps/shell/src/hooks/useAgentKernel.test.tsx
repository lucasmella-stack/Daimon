// @vitest-environment jsdom

import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { fetchJson } from "../app/http.js";
import { commitMessageFor, finishMessage, useAgentKernel } from "./useAgentKernel";

vi.mock("../app/http.js", () => ({ fetchJson: vi.fn(), hostHeaders: () => ({}) }));
const approvalSecretMock = vi.hoisted(() => vi.fn());
vi.mock("../app/approvalSecret.js", () => ({ approvalSecret: approvalSecretMock }));

const session = {
  id: "ses_editor",
  title: "Corregir parser",
  workspace: ".daimon-runtime/worktrees/team-parser",
  surface: "editor",
  created_at: "2026-08-04T17:00:00+00:00",
  updated_at: "2026-08-04T17:00:01+00:00",
};

const run = {
  id: "run_editor",
  session_id: session.id,
  objective: "Corregir parser",
  surface: "editor",
  workspace: session.workspace,
  mode: "team" as const,
  status: "running" as const,
  created_at: "2026-08-04T17:00:00+00:00",
  updated_at: "2026-08-04T17:00:01+00:00",
  tasks: [
    {
      id: "task_research",
      run_id: "run_editor",
      title: "Investigar el repositorio",
      agent_id: "researcher",
      status: "running",
      depends: [],
      write_scopes: [],
      mandatory: true,
    },
  ],
};

describe("useAgentKernel", () => {
  beforeEach(() => {
    localStorage.clear();
    vi.clearAllMocks();
  });

  it("starts the durable coding workflow and exposes its real phase", async () => {
    let started = false;
    vi.mocked(fetchJson).mockImplementation(async (url, init) => {
      if (url.endsWith("/coding-runs") && init?.method === "POST") {
        started = true;
        return { session, run, workflow: { worktree: session.workspace, branch: "daimon/test" } };
      }
      if (url.endsWith("/coding-runs/run_editor/diff")) {
        return { status: "## daimon/test", diff: "Sin cambios.", checksum: "a".repeat(64) };
      }
      if (url.endsWith("/runs/run_editor")) {
        return {
          ...run,
          approvals: [{
            id: "apr_write",
            status: "pending",
            action_type: "workspace:write",
            rationale: "Aplicar el cambio",
            payload_hash: "f".repeat(64),
          }],
          artifacts: [],
        };
      }
      if (url.endsWith("/approvals/apr_write") && init?.method === "PATCH") {
        return { id: "apr_write", status: "approved" };
      }
      if (url.endsWith("/sessions")) return { sessions: started ? [session] : [] };
      if (url.endsWith("/run-summaries")) return { runs: started ? [run] : [] };
      throw new Error(`unexpected request: ${url}`);
    });

    const { result } = renderHook(() => useAgentKernel());
    await waitFor(() => expect(fetchJson).toHaveBeenCalledTimes(2));

    await act(async () => {
      await result.current.startCodingTeam("Corregir parser", "repos/demo", ["att_image"], {
        writerAgent: "opencode-qwen",
        modelRef: "cloud",
      });
    });

    const codingCall = vi
      .mocked(fetchJson)
      .mock.calls.find(([url]) => url.endsWith("/coding-runs"));
    expect(codingCall).toBeDefined();
    const body = JSON.parse(String(codingCall?.[1]?.body)) as Record<string, unknown>;
    expect(body).toMatchObject({
      objective: "Corregir parser",
      workspace: "repos/demo",
      writer_agent: "opencode-qwen",
      model_ref: "cloud",
      qwen_review: true,
      attachment_ids: ["att_image"],
    });
    // Una elección explícita por referencia (la persona eligió un modelo
    // concreto en el editor, B7) nunca viaja también como etiqueta: el host
    // rechaza mandar las dos, y la app no depende de que lo atrape.
    expect(body).not.toHaveProperty("model_tag");
    expect(result.current.activeSessionId).toBe(session.id);
    expect(result.current.activeRun?.id).toBe(run.id);
    expect(result.current.busy).toBe(true);
    expect(result.current.phaseLabel).toBe("Investigar el repositorio");

    await expect(
      result.current.runCommand({ name: "status", argument: "" }),
    ).resolves.toContain("Estado: running");
    await expect(
      result.current.runCommand({ name: "diff", argument: "" }),
    ).resolves.toContain("Sin cambios.");
    await expect(
      result.current.runCommand({ name: "diff", argument: "" }),
    ).resolves.not.toContain("Checksum");
    approvalSecretMock.mockResolvedValue("clave-de-prueba");
    await expect(
      result.current.runCommand({ name: "approve", argument: "" }),
    ).resolves.toBe(
      "Aprobado.",
    );
    const approveCall = vi
      .mocked(fetchJson)
      .mock.calls.find(([url, init]) => url.endsWith("/approvals/apr_write") && init?.method === "PATCH");
    expect(approveCall).toBeDefined();
    // La huella vuelve tal cual: el host sólo aprueba el contenido que se mostró.
    expect(JSON.parse(String(approveCall?.[1]?.body))).toMatchObject({
      decision: "approved",
      payload_hash: "f".repeat(64),
    });
    // Aprobar lleva la clave de esta máquina, sólo en este pedido.
    expect(approveCall?.[1]?.headers).toMatchObject({ "x-daimon-approval": "clave-de-prueba" });

    // Fuera de la app de escritorio no hay clave: se dice por qué y no se pide nada.
    vi.mocked(fetchJson).mockClear();
    approvalSecretMock.mockResolvedValue(null);
    await expect(result.current.runCommand({ name: "approve", argument: "" })).rejects.toThrow("app de escritorio");
    expect(vi.mocked(fetchJson).mock.calls.some(([, init]) => init?.method === "PATCH")).toBe(false);
  });

  it("con el Equipo elegido, el trabajo del chat pide team y ninguna otra fuente de modelo", async () => {
    localStorage.setItem("daimon.team", "true");
    vi.mocked(fetchJson).mockImplementation(async (url, init) => {
      if (url.endsWith("/coding-runs") && init?.method === "POST") {
        return { session, run, workflow: { worktree: session.workspace, branch: "daimon/test" } };
      }
      if (url.endsWith("/runs/run_editor")) return { ...run, approvals: [], artifacts: [] };
      if (url.endsWith("/sessions")) return { sessions: [session] };
      if (url.endsWith("/run-summaries")) return { runs: [run] };
      throw new Error(`unexpected request: ${url}`);
    });

    const { result } = renderHook(() => useAgentKernel());
    await waitFor(() => expect(fetchJson).toHaveBeenCalledTimes(2));
    await act(async () => {
      await result.current.startCodingTeam("Corregir parser", "repos/demo");
    });

    const codingCall = vi
      .mocked(fetchJson)
      .mock.calls.find(([url]) => url.endsWith("/coding-runs"));
    const body = JSON.parse(String(codingCall?.[1]?.body)) as Record<string, unknown>;
    expect(body).toMatchObject({ team: true });
    expect(body).not.toHaveProperty("model_tag");
    expect(body).not.toHaveProperty("model_ref");
    localStorage.removeItem("daimon.team");
  });

  it("el modelo elegido para Claude Code viaja en el pedido; sin elegir, no viaja ninguno", async () => {
    vi.mocked(fetchJson).mockImplementation(async (url, init) => {
      if (url.endsWith("/coding-runs") && init?.method === "POST") {
        return { session, run, workflow: { worktree: session.workspace, branch: "daimon/test" } };
      }
      if (url.endsWith("/runs/run_editor")) return { ...run, approvals: [], artifacts: [] };
      if (url.endsWith("/sessions")) return { sessions: [session] };
      if (url.endsWith("/run-summaries")) return { runs: [run] };
      throw new Error(`unexpected request: ${url}`);
    });
    const { result } = renderHook(() => useAgentKernel());
    await waitFor(() => expect(fetchJson).toHaveBeenCalledTimes(2));
    const sent = () =>
      vi.mocked(fetchJson).mock.calls.filter(([url]) => url.endsWith("/coding-runs"))
        .map(([, init]) => JSON.parse(String(init?.body)) as Record<string, unknown>);

    await act(async () => {
      await result.current.startCodingTeam("Corregir parser", "repos/demo", [], {
        writerAgent: "claude-code",
        writerModel: "opus",
        writerEffort: "high",
        modelRef: "local",
      });
    });
    expect(sent()[0]).toMatchObject({ writer_agent: "claude-code", writer_model: "opus", writer_effort: "high", model_ref: "local" });

    await act(async () => {
      await result.current.startCodingTeam("Otro pedido", "repos/demo", [], { writerAgent: "claude-code", modelRef: "local" });
    });
    expect(sent()[1]).not.toHaveProperty("writer_model");
    expect(sent()[1]).not.toHaveProperty("writer_effort");

    await act(async () => {
      await result.current.startCodingTeam("Con esfuerzo", "repos/demo", [], {
        writerAgent: "native-coder",
        modelRef: "cloud",
        reasoningVariant: "high",
      });
    });
    expect(sent()[2]).toMatchObject({ model_ref: "cloud", reasoning_variant: "high" });
  });

  it("sin choice el equipo pide la etiqueta Peón por defecto, no el CLI de Qwen", async () => {
    vi.mocked(fetchJson).mockImplementation(async (url, init) => {
      if (url.endsWith("/coding-runs") && init?.method === "POST") {
        return { session, run, workflow: { worktree: session.workspace, branch: "daimon/test" } };
      }
      if (url.endsWith("/runs/run_editor")) return { ...run, approvals: [], artifacts: [] };
      if (url.endsWith("/sessions")) return { sessions: [session] };
      if (url.endsWith("/run-summaries")) return { runs: [run] };
      throw new Error(`unexpected request: ${url}`);
    });

    const { result } = renderHook(() => useAgentKernel());
    await waitFor(() => expect(fetchJson).toHaveBeenCalledTimes(2));

    await act(async () => {
      await result.current.startCodingTeam("Corregir parser", "repos/demo");
    });

    const codingCall = vi
      .mocked(fetchJson)
      .mock.calls.find(([url]) => url.endsWith("/coding-runs"));
    const body = JSON.parse(String(codingCall?.[1]?.body)) as Record<string, unknown>;
    expect(body).toMatchObject({
      writer_agent: "native-coder",
      model_tag: "peon",
      qwen_review: false,
    });
    // Sin elección no hay `model_ref` que fabricar: mandarlo a ciegas sería
    // un segundo productor de la misma verdad que la etiqueta.
    expect(body).not.toHaveProperty("model_ref");
    // Sin modo (el chat en Work) el host pide el permiso de siempre.
    expect(body).not.toHaveProperty("run_mode");
  });

  it("manda el modo elegido y dice cuando Manual cambió el agente", async () => {
    localStorage.setItem("daimon.agent-kernel.active-session", session.id);
    vi.mocked(fetchJson).mockImplementation(async (url, init) => {
      if (url.endsWith("/coding-runs") && init?.method === "POST") {
        return { session, run, workflow: { worktree: session.workspace, branch: "daimon/test" } };
      }
      if (url.endsWith("/runs/run_editor")) {
        return { ...run, policy: { writer_agent_requested: "claude-code" }, approvals: [], artifacts: [] };
      }
      if (url.endsWith("/sessions")) return { sessions: [session] };
      if (url.endsWith("/run-summaries")) return { runs: [run] };
      throw new Error(`unexpected request: ${url}`);
    });
    const { result } = renderHook(() => useAgentKernel());

    await act(async () => {
      await result.current.startCodingTeam("Corregir parser", "repos/demo", [], undefined, "manual");
    });

    const codingCall = vi.mocked(fetchJson).mock.calls.find(([url]) => url.endsWith("/coding-runs"));
    expect(JSON.parse(String(codingCall?.[1]?.body))).toMatchObject({ run_mode: "manual" });
    await waitFor(() => expect(result.current.runNotice).toMatch(/en lugar de claude-code/));
  });

  // El commit c730d63 cerró la cadena de props hasta DiffPane, pero nada
  // testeaba el eslabón real de la compuerta: que markDiffReviewed(checksum)
  // es lo que /finish manda como expected_diff_checksum. Si guardara con la
  // clave equivocada, o la compuerta leyera otro mapa, /finish seguiría
  // pidiendo /diff y la suite en verde no se enteraría.
  it("el kernel es el único que sabe qué diff se revisó, y lo dice por corrida", async () => {
    vi.mocked(fetchJson).mockImplementation(async (url) => {
      if (url.endsWith("/sessions")) return { sessions: [session] };
      if (url.endsWith("/run-summaries")) return { runs: [run] };
      if (url.endsWith("/runs/run_editor")) return { ...run, approvals: [], artifacts: [] };
      throw new Error(`unexpected request: ${url}`);
    });
    const { result } = renderHook(() => useAgentKernel());
    expect(result.current.reviewedChecksumFor("run_editor")).toBeNull();
    act(() => result.current.markDiffReviewedFor("run_editor", "abc"));
    expect(result.current.reviewedChecksumFor("run_editor")).toBe("abc");
    expect(result.current.reviewedChecksumFor("otra")).toBeNull();
  });

  it("integrar sin revisar dice dónde se revisa: el botón de Cambios", async () => {
    vi.mocked(fetchJson).mockImplementation(async (url, init) => {
      if (url.endsWith("/coding-runs") && init?.method === "POST") {
        return { session, run, workflow: { worktree: session.workspace, branch: "daimon/test" } };
      }
      if (url.endsWith("/runs/run_editor")) return { ...run, approvals: [], artifacts: [] };
      if (url.endsWith("/sessions")) return { sessions: [session] };
      if (url.endsWith("/run-summaries")) return { runs: [run] };
      throw new Error(`unexpected request: ${url}`);
    });
    const { result } = renderHook(() => useAgentKernel());
    await act(async () => {
      await result.current.startCodingTeam("Corregir parser", "repos/demo");
    });
    await expect(result.current.runCommand({ name: "finish", argument: "" })).rejects.toThrow(/Marcar como revisado/);
  });

  it("markDiffReviewed satisface la compuerta de /finish sin pasar por /diff", async () => {
    vi.mocked(fetchJson).mockImplementation(async (url, init) => {
      if (url.endsWith("/coding-runs") && init?.method === "POST") {
        return { session, run, workflow: { worktree: session.workspace, branch: "daimon/test" } };
      }
      if (url.endsWith("/coding-runs/run_editor/finish") && init?.method === "POST") {
        return { merged_commit: "abc123", cleaned: true };
      }
      if (url.endsWith("/runs/run_editor")) return { ...run, approvals: [], artifacts: [] };
      if (url.endsWith("/sessions")) return { sessions: [session] };
      if (url.endsWith("/run-summaries")) return { runs: [run] };
      throw new Error(`unexpected request: ${url}`);
    });

    const { result } = renderHook(() => useAgentKernel());
    await waitFor(() => expect(fetchJson).toHaveBeenCalledTimes(2));

    await act(async () => {
      await result.current.startCodingTeam("Corregir parser", "repos/demo");
    });
    expect(result.current.activeRun?.id).toBe(run.id);

    const checksum = "a".repeat(64);
    act(() => {
      result.current.markDiffReviewed(checksum);
    });

    await act(async () => {
      await result.current.runCommand({ name: "finish", argument: "" });
    });

    const finishCall = vi
      .mocked(fetchJson)
      .mock.calls.find(([url, init]) => url.endsWith("/finish") && init?.method === "POST");
    expect(finishCall).toBeDefined();
    expect(JSON.parse(String(finishCall?.[1]?.body))).toMatchObject({
      expected_diff_checksum: checksum,
    });
  });

  it("rejects browser-only folders before contacting the coding endpoint", async () => {
    vi.mocked(fetchJson).mockImplementation(async (url) => {
      if (url.endsWith("/sessions")) return { sessions: [] };
      if (url.endsWith("/run-summaries")) return { runs: [] };
      throw new Error(`unexpected request: ${url}`);
    });
    const { result } = renderHook(() => useAgentKernel());
    await waitFor(() => expect(fetchJson).toHaveBeenCalledTimes(2));

    await expect(
      result.current.startCodingTeam("Editar", "local:mi-carpeta"),
    ).rejects.toThrow("repo Git visible por el host");
    expect(
      vi.mocked(fetchJson).mock.calls.some(([url]) => url.endsWith("/coding-runs")),
    ).toBe(false);
  });
});

describe("useAgentKernel · snapshot de la sesión activa", () => {
  beforeEach(() => {
    localStorage.clear();
    vi.clearAllMocks();
  });

  it("expone las aprobaciones pendientes y los artefactos del run activo sin pedirlos por comando", async () => {
    localStorage.setItem("daimon.agent-kernel.active-session", session.id);
    vi.mocked(fetchJson).mockImplementation(async (url) => {
      if (url.endsWith("/sessions")) return { sessions: [session] };
      if (url.endsWith("/run-summaries")) return { runs: [{ ...run, status: "waiting_approval" }] };
      if (url.endsWith(`/runs/${run.id}`)) {
        return {
          ...run,
          status: "waiting_approval",
          approvals: [
            {
              id: "ap_tests",
              status: "pending",
              action_type: "step:run_command",
              rationale: "Ejecutar: pytest",
              payload: { tool: "run_command", args: { command: "pytest" } },
            },
            { id: "ap_old", status: "approved", action_type: "write", rationale: "" },
          ],
          artifacts: [{ id: "art_1", kind: "diff", name: "cambios.diff", checksum: "abc", metadata: { context_used: 4300 } }],
        };
      }
      throw new Error(`unexpected ${url}`);
    });
    const { result } = renderHook(() => useAgentKernel());
    await waitFor(() => expect(result.current.pendingApprovals).toHaveLength(1));
    expect(result.current.pendingApprovals[0]).toEqual({
      id: "ap_tests",
      actionType: "step:run_command",
      rationale: "Ejecutar: pytest",
      payload: { tool: "run_command", args: { command: "pytest" } },
    });
    expect(result.current.artifacts).toEqual([{ id: "art_1", kind: "diff", name: "cambios.diff", metadata: { context_used: 4300 } }]);
  });

  it("si el snapshot del run activo falla (ej. 404), las aprobaciones pendientes se limpian en vez de quedar obsoletas", async () => {
    localStorage.setItem("daimon.agent-kernel.active-session", session.id);
    let snapshotShouldFail = false;
    vi.mocked(fetchJson).mockImplementation(async (url) => {
      if (url.endsWith("/sessions")) return { sessions: [session] };
      if (url.endsWith("/run-summaries")) return { runs: [{ ...run, status: "waiting_approval" }] };
      if (url.endsWith(`/runs/${run.id}`)) {
        if (snapshotShouldFail) throw new Error("404 Not Found");
        return {
          ...run,
          status: "waiting_approval",
          approvals: [{ id: "ap_stale", status: "pending", action_type: "write", rationale: "" }],
          artifacts: [{ id: "art_stale", kind: "diff", name: "viejo.diff", checksum: "x", metadata: {} }],
        };
      }
      throw new Error(`unexpected ${url}`);
    });
    const { result } = renderHook(() => useAgentKernel());
    await waitFor(() => expect(result.current.pendingApprovals).toHaveLength(1));

    snapshotShouldFail = true;
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    await act(async () => {
      await result.current.refresh();
    });

    expect(result.current.pendingApprovals).toEqual([]);
    expect(result.current.artifacts).toEqual([]);
    expect(warnSpy).toHaveBeenCalled();
    warnSpy.mockRestore();
  });

  /**
   * Visto el 21/10/2026 en la app: se rechaza el permiso, la corrida pasa a "Falló" y la
   * tarjeta seguía mostrando Aprobar/Rechazar. El snapshot se había cargado mientras
   * esperaba el permiso, y al terminar se lo daba por "ya cargado": nunca se volvía a pedir.
   */
  it("al terminar la corrida se vuelve a pedir su snapshot: un permiso rechazado no queda en pantalla", async () => {
    localStorage.setItem("daimon.agent-kernel.active-session", session.id);
    let status = "waiting_approval";
    vi.mocked(fetchJson).mockImplementation(async (url) => {
      if (url.endsWith("/sessions")) return { sessions: [session] };
      if (url.endsWith("/run-summaries")) return { runs: [{ ...run, status }] };
      if (url.endsWith(`/runs/${run.id}`)) {
        return {
          ...run,
          status,
          approvals: [{ id: "ap_write", status: status === "failed" ? "rejected" : "pending", action_type: "workspace:write", rationale: "" }],
          artifacts: [],
          tasks: [
            {
              id: "task_coder",
              run_id: run.id,
              title: "Implementar y probar",
              agent_id: "native-coder",
              status: status === "failed" ? "failed" : "waiting_approval",
              depends: [],
              write_scopes: [],
              mandatory: true,
            },
          ],
        };
      }
      throw new Error(`unexpected ${url}`);
    });
    const { result } = renderHook(() => useAgentKernel());
    await waitFor(() => expect(result.current.pendingApprovals).toHaveLength(1));

    status = "failed";
    await act(async () => {
      await result.current.refresh();
    });

    expect(result.current.pendingApprovals).toEqual([]);
    expect(result.current.runTasks.map((task) => task.status)).toEqual(["failed"]);
  });

  /**
   * Abrir una sesión vieja tiene que mostrar su conversación, así que el
   * detalle de una ejecución terminada también se pide. Como ya no cambia, se
   * pide UNA vez: antes esta prueba exigía no pedirlo nunca, y por eso las
   * sesiones cerradas se veían vacías.
   */
  function mockFinishedRun() {
    localStorage.setItem("daimon.agent-kernel.active-session", session.id);
    vi.mocked(fetchJson).mockImplementation(async (url) => {
      if (url.endsWith("/sessions")) return { sessions: [session] };
      if (url.endsWith("/run-summaries")) return { runs: [{ ...run, status: "completed" }] };
      if (url.endsWith(`/runs/${run.id}`)) {
        return {
          ...run,
          status: "completed",
          approvals: [],
          artifacts: [],
          tasks: [
            {
              id: "task_1",
              run_id: run.id,
              title: "Investigar el repositorio",
              agent_id: "researcher",
              status: "completed",
              depends: [],
              write_scopes: [],
              mandatory: true,
              result: { output: "Encontré el bug" },
            },
          ],
        };
      }
      throw new Error(`unexpected request: ${url}`);
    });
  }

  const snapshotCalls = () =>
    vi.mocked(fetchJson).mock.calls.filter(([url]) => url.endsWith(`/runs/${run.id}`)).length;

  /**
   * Visto el 12/10/2026 en la app: con la corrida terminada, la conversación se veía dos
   * segundos y desaparecía otros dos, sin parar. El refresco que encontraba el snapshot ya
   * cargado lo vaciaba, y el siguiente lo volvía a pedir.
   */
  it("la conversación de una corrida terminada sigue ahí en los refrescos siguientes", async () => {
    mockFinishedRun();
    const { result } = renderHook(() => useAgentKernel());
    await waitFor(() => expect(result.current.runTasks).toHaveLength(1));
    const first = snapshotCalls();

    for (let poll = 0; poll < 3; poll++) {
      await act(async () => {
        await result.current.refresh();
      });
      expect(result.current.runTasks.map((task) => task.output)).toEqual(["Encontré el bug"]);
    }
    expect(snapshotCalls()).toBe(first);
  });

  it("si la sesión activa se queda sin corrida, su conversación no queda colgada en pantalla", async () => {
    mockFinishedRun();
    const { result } = renderHook(() => useAgentKernel());
    await waitFor(() => expect(result.current.runTasks).toHaveLength(1));

    vi.mocked(fetchJson).mockImplementation(async (url) => {
      if (url.endsWith("/sessions")) return { sessions: [session] };
      if (url.endsWith("/run-summaries")) return { runs: [] };
      throw new Error(`unexpected request: ${url}`);
    });
    await act(async () => {
      await result.current.refresh();
    });

    expect(result.current.runTasks).toEqual([]);
  });

  it("pide el snapshot de un run terminado una sola vez, y de ahí saca las tareas", async () => {
    mockFinishedRun();
    const { result } = renderHook(() => useAgentKernel());

    await waitFor(() => expect(result.current.runTasks).toHaveLength(1));
    expect(result.current.runTasks[0]).toMatchObject({
      title: "Investigar el repositorio",
      agentId: "researcher",
      output: "Encontré el bug",
    });

    const first = snapshotCalls();
    await act(async () => {
      await result.current.refresh();
      await result.current.refresh();
    });
    expect(snapshotCalls()).toBe(first);
  });
});

describe("useAgentKernel · acciones del rail (renombrar, fijar, archivar, eliminar)", () => {
  const second = { ...session, id: "ses_second", title: "Segunda", updated_at: "2026-08-04T16:00:00+00:00" };

  beforeEach(() => {
    localStorage.clear();
    vi.clearAllMocks();
  });

  /** DELETE goes through raw `fetch` (204 has no body for `fetchJson` to parse). */
  const deleteFetch = vi.fn();

  function mockHost(sessions: unknown[], deleteStatus = 204) {
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    vi.mocked(fetchJson).mockImplementation(async (url, init) => {
      calls.push({ url, init });
      if (url.endsWith("/sessions") && !init?.method) return { sessions };
      if (url.endsWith("/run-summaries")) return { runs: [run] };
      if (url.endsWith("/sessions/ses_editor") && init?.method === "PATCH") {
        const body = JSON.parse(String(init.body)) as Record<string, unknown>;
        return {
          ...session,
          title: typeof body.title === "string" ? body.title : session.title,
          metadata: { pinned: body.pinned ?? false, archived: body.archived ?? false },
        };
      }
      throw new Error(`unexpected request: ${url}`);
    });
    deleteFetch.mockReset();
    deleteFetch.mockImplementation(async (url: string, init?: RequestInit) => {
      calls.push({ url, init });
      if (deleteStatus === 204) return { ok: true, status: 204 };
      return {
        ok: false,
        status: deleteStatus,
        json: async () => ({ detail: "la sesión tiene una ejecución activa; cancelala primero" }),
      };
    });
    vi.stubGlobal("fetch", deleteFetch);
    return calls;
  }

  it("mapea metadata.pinned/archived del host a la sesión", async () => {
    mockHost([{ ...session, metadata: { pinned: true, archived: true } }, second]);
    const { result } = renderHook(() => useAgentKernel());
    await waitFor(() => expect(result.current.sessions).toHaveLength(2));
    expect(result.current.sessions[0]).toMatchObject({ id: "ses_editor", pinned: true, archived: true });
    expect(result.current.sessions[1]?.pinned).toBeUndefined();
  });

  it("renameSession hace PATCH con el título y actualiza la lista local sin esperar el refresh", async () => {
    const calls = mockHost([session, second]);
    const { result } = renderHook(() => useAgentKernel());
    await waitFor(() => expect(result.current.sessions).toHaveLength(2));

    await act(async () => {
      await result.current.renameSession("ses_editor", "Parser nuevo");
    });
    const patch = calls.find((c) => c.url.endsWith("/sessions/ses_editor") && c.init?.method === "PATCH");
    expect(JSON.parse(String(patch?.init?.body))).toEqual({ title: "Parser nuevo" });
    expect(result.current.sessions.find((s) => s.id === "ses_editor")?.title).toBe("Parser nuevo");
  });

  it("setSessionFlags hace PATCH con pinned/archived y refleja los flags localmente", async () => {
    const calls = mockHost([session, second]);
    const { result } = renderHook(() => useAgentKernel());
    await waitFor(() => expect(result.current.sessions).toHaveLength(2));

    await act(async () => {
      await result.current.setSessionFlags("ses_editor", { pinned: true });
    });
    const patch = calls.find((c) => c.url.endsWith("/sessions/ses_editor") && c.init?.method === "PATCH");
    expect(JSON.parse(String(patch?.init?.body))).toEqual({ pinned: true });
    expect(result.current.sessions.find((s) => s.id === "ses_editor")?.pinned).toBe(true);
  });

  it("deleteSession hace DELETE, saca la sesión y sus runs, y si era la activa pasa a la siguiente", async () => {
    const calls = mockHost([session, second]);
    localStorage.setItem("daimon.agent-kernel.active-session", "ses_editor");
    const { result } = renderHook(() => useAgentKernel());
    await waitFor(() => expect(result.current.sessions).toHaveLength(2));
    expect(result.current.activeRun?.id).toBe("run_editor");

    await act(async () => {
      await result.current.deleteSession("ses_editor");
    });
    expect(calls.some((c) => c.url.endsWith("/sessions/ses_editor") && c.init?.method === "DELETE")).toBe(true);
    expect(result.current.sessions.map((s) => s.id)).toEqual(["ses_second"]);
    expect(result.current.activeSessionId).toBe("ses_second");
    expect(result.current.activeRun).toBeNull();
    expect(localStorage.getItem("daimon.agent-kernel.active-session")).toBe("ses_second");
  });

  // #4 (16/11): cada «Nuevo» creaba una «Nueva sesión» vacía en el host y quedaban amontonadas.
  it("«Nuevo» deja un borrador en esa carpeta sin crear nada en el host", async () => {
    const calls = mockHost([session, second]);
    localStorage.setItem("daimon.agent-kernel.active-session", "ses_editor");
    const { result } = renderHook(() => useAgentKernel());
    await waitFor(() => expect(result.current.sessions).toHaveLength(2));

    act(() => result.current.newSession("repos/tienda"));

    expect(result.current.activeSessionId).toBeNull();
    expect(result.current.draftWorkspace).toBe("repos/tienda");
    expect(result.current.activeRun).toBeNull();
    expect(localStorage.getItem("daimon.agent-kernel.active-session")).toBeNull();
    expect(calls.some((c) => c.init?.method === "POST")).toBe(false);

    act(() => result.current.selectSession("ses_second"));
    expect(result.current.draftWorkspace).toBeNull();
  });

  it("deleteSession de la única sesión deja activeSessionId en null y limpia localStorage", async () => {
    mockHost([session]);
    localStorage.setItem("daimon.agent-kernel.active-session", "ses_editor");
    const { result } = renderHook(() => useAgentKernel());
    await waitFor(() => expect(result.current.sessions).toHaveLength(1));

    await act(async () => {
      await result.current.deleteSession("ses_editor");
    });
    expect(result.current.sessions).toEqual([]);
    expect(result.current.activeSessionId).toBeNull();
    expect(localStorage.getItem("daimon.agent-kernel.active-session")).toBeNull();
  });

  it("deleteSession propaga el detail del host (409) sin tocar la lista", async () => {
    mockHost([session, second], 409);
    const { result } = renderHook(() => useAgentKernel());
    await waitFor(() => expect(result.current.sessions).toHaveLength(2));

    await expect(result.current.deleteSession("ses_editor")).rejects.toThrow("ejecución activa");
    expect(result.current.sessions).toHaveLength(2);
  });

  // 24/11: borrar la sesión se lleva su copia de trabajo, con lo que tuviera.
  it("la primera vez sólo avisa; eliminar otra vez manda descartar", async () => {
    vi.mocked(fetchJson).mockImplementation(async (url, init) => {
      if (url.endsWith("/sessions") && !init?.method) return { sessions: [session] };
      if (url.endsWith("/run-summaries")) return { runs: [] };
      throw new Error(`unexpected request: ${url}`);
    });
    const urls: string[] = [];
    deleteFetch.mockReset();
    deleteFetch.mockImplementation(async (url: string) => {
      urls.push(url);
      if (url.includes("discard_changes=true")) return { ok: true, status: 204 };
      return {
        ok: false,
        status: 409,
        json: async () => ({ detail: "La sesión tiene cambios sin integrar: integralos, o elegí Eliminar otra vez para descartarlos." }),
      };
    });
    const { result } = renderHook(() => useAgentKernel());
    await waitFor(() => expect(result.current.sessions).toHaveLength(1));

    await expect(result.current.deleteSession("ses_editor")).rejects.toThrow("cambios sin integrar");
    expect(result.current.sessions).toHaveLength(1);
    expect(urls[0]).not.toContain("discard_changes");

    await act(async () => {
      await result.current.deleteSession("ses_editor");
    });
    expect(urls[1]).toContain("/sessions/ses_editor?discard_changes=true");
    expect(result.current.sessions).toHaveLength(0);
  });
});

describe("useAgentKernel · abrir una sesión no leída", () => {
  beforeEach(() => {
    localStorage.clear();
    vi.clearAllMocks();
  });

  it("la marca como leída", async () => {
    const unread = { ...session, id: "ses_unread", metadata: { unread: true } };
    vi.mocked(fetchJson).mockImplementation(async (url, init) => {
      if (url.endsWith("/sessions") && !init?.method) return { sessions: [unread] };
      if (url.endsWith("/run-summaries")) return { runs: [] };
      if (url.endsWith("/sessions/ses_unread") && init?.method === "PATCH") {
        return { ...unread, metadata: { unread: false } };
      }
      return {};
    });

    const { result } = renderHook(() => useAgentKernel());
    await waitFor(() => expect(result.current.sessions[0]?.unread).toBe(true));

    act(() => result.current.selectSession("ses_unread"));

    await waitFor(() =>
      expect(vi.mocked(fetchJson)).toHaveBeenCalledWith(
        expect.stringMatching(/\/sessions\/ses_unread$/),
        expect.objectContaining({ method: "PATCH", body: JSON.stringify({ unread: false }) }),
      ),
    );
  });
});

describe("useAgentKernel · vista dividida", () => {
  const left = { ...session, id: "ses_left", title: "Izquierda" };
  const right = { ...session, id: "ses_right", title: "Derecha" };

  beforeEach(() => {
    localStorage.clear();
    vi.clearAllMocks();
  });

  function hostWith(initial: (typeof session)[]) {
    const sessions = [...initial];
    vi.mocked(fetchJson).mockImplementation(async (url, init) => {
      if (url.endsWith("/sessions") && !init?.method) return { sessions };
      if (url.endsWith("/run-summaries")) return { runs: [] };
      if (url.endsWith("/coding-runs") && init?.method === "POST") {
        // Como el host: cada pedido crea su sesión, que desde ahí viene en la lista.
        const created = { ...session, id: "ses_new", title: "Nueva" };
        sessions.unshift(created);
        return { session: created, run: { ...run, id: "run_new", session_id: "ses_new" }, workflow: {} };
      }
      return {};
    });
  }

  it("openSplit guarda la sesión de la derecha y sobrevive a recargar", async () => {
    hostWith([left, right]);
    const { result, unmount } = renderHook(() => useAgentKernel());
    await waitFor(() => expect(result.current.sessions).toHaveLength(2));
    act(() => result.current.selectSession("ses_left"));
    act(() => result.current.openSplit("ses_right"));
    expect(result.current.splitSessionId).toBe("ses_right");
    unmount();

    const { result: again } = renderHook(() => useAgentKernel());
    expect(again.current.splitSessionId).toBe("ses_right");
  });

  it("un pedido del lado derecho no cambia la sesión activa", async () => {
    hostWith([left, right]);
    const { result } = renderHook(() => useAgentKernel());
    await waitFor(() => expect(result.current.sessions).toHaveLength(2));
    act(() => result.current.selectSession("ses_left"));
    act(() => result.current.openSplit("ses_right"));

    await act(async () => {
      await result.current.startCodingTeam("hacé algo", "", [], undefined, undefined, { side: "right" });
    });

    expect(result.current.activeSessionId).toBe("ses_left");
    expect(result.current.splitSessionId).toBe("ses_new");
  });

  it("elegir en la lista la sesión de la derecha cierra la vista dividida", async () => {
    hostWith([left, right]);
    const { result } = renderHook(() => useAgentKernel());
    await waitFor(() => expect(result.current.sessions).toHaveLength(2));
    act(() => result.current.selectSession("ses_left"));
    act(() => result.current.openSplit("ses_right"));
    act(() => result.current.selectSession("ses_right"));
    expect(result.current.splitSessionId).toBeNull();
  });

  it("borrar la de la izquierda deja a la de la derecha como activa, sin la misma sesión dos veces", async () => {
    // La de la derecha viene primera: el "pasar a la siguiente" de siempre la ponía también a la izquierda.
    hostWith([right, left]);
    vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, status: 204 })));
    const { result } = renderHook(() => useAgentKernel());
    await waitFor(() => expect(result.current.sessions).toHaveLength(2));
    act(() => result.current.selectSession("ses_left"));
    act(() => result.current.openSplit("ses_right"));

    await act(async () => {
      await result.current.deleteSession("ses_left");
    });

    expect(result.current.activeSessionId).toBe("ses_right");
    expect(result.current.splitSessionId).toBeNull();
  });

  it("si la de la izquierda desaparece, la de la derecha pasa a ser la activa", async () => {
    localStorage.setItem("daimon.agent-kernel.active-session", "ses_gone");
    localStorage.setItem("daimon.editor.split", "ses_right");
    hostWith([left, right]);
    const { result } = renderHook(() => useAgentKernel());
    await waitFor(() => expect(result.current.activeSessionId).toBe("ses_right"));
    expect(result.current.splitSessionId).toBeNull();
  });

  it("varias columnas: se suman, se reemplazan, no pasan del máximo y se guardan como lista", async () => {
    const third = { ...left, id: "ses_3", title: "Tercera" };
    const fourth = { ...left, id: "ses_4", title: "Cuarta" };
    const fifth = { ...left, id: "ses_5", title: "Quinta" };
    hostWith([left, right, third, fourth, fifth]);
    const { result } = renderHook(() => useAgentKernel());
    await waitFor(() => expect(result.current.sessions).toHaveLength(5));
    act(() => result.current.selectSession("ses_left"));
    act(() => result.current.openSplit("ses_right"));
    act(() => result.current.openSplit("ses_3"));
    act(() => result.current.openSplit("ses_3"));
    expect(result.current.sideSessionIds).toEqual(["ses_right", "ses_3"]);
    act(() => result.current.openSplit("ses_4"));
    act(() => result.current.openSplit("ses_5"));
    // Llenas (4 con la activa), la nueva pisa la última.
    expect(result.current.sideSessionIds).toEqual(["ses_right", "ses_3", "ses_5"]);
    act(() => result.current.openSplit("ses_4", { replace: "ses_3" }));
    expect(result.current.sideSessionIds).toEqual(["ses_right", "ses_4", "ses_5"]);
    expect(JSON.parse(localStorage.getItem("daimon.editor.split") ?? "[]")).toEqual(["ses_right", "ses_4", "ses_5"]);
    act(() => result.current.closeSplit("ses_4"));
    expect(result.current.sideSessionIds).toEqual(["ses_right", "ses_5"]);
  });

  it("un pedido desde una columna deja la sesión nueva en esa columna", async () => {
    const third = { ...left, id: "ses_3", title: "Tercera" };
    hostWith([left, right, third]);
    const { result } = renderHook(() => useAgentKernel());
    await waitFor(() => expect(result.current.sessions).toHaveLength(3));
    act(() => result.current.selectSession("ses_left"));
    act(() => result.current.openSplit("ses_right"));
    act(() => result.current.openSplit("ses_3"));
    await act(async () => {
      await result.current.startCodingTeam("hacé algo", "", [], undefined, undefined, { column: "ses_3" });
    });
    expect(result.current.activeSessionId).toBe("ses_left");
    expect(result.current.sideSessionIds).toEqual(["ses_right", "ses_new"]);
  });

  it("si la sesión de la derecha desaparece, la vista se cierra", async () => {
    localStorage.setItem("daimon.editor.split", "ses_gone");
    hostWith([left]);
    const { result } = renderHook(() => useAgentKernel());
    await waitFor(() => expect(result.current.sessions).toHaveLength(1));
    await waitFor(() => expect(result.current.splitSessionId).toBeNull());
  });
});

describe("useAgentKernel · ventana de una sesión", () => {
  const left = { ...session, id: "ses_left", title: "Izquierda" };
  const right = { ...session, id: "ses_right", title: "Derecha" };

  beforeEach(() => {
    localStorage.clear();
    vi.clearAllMocks();
  });

  function hostWith(initial: (typeof session)[]) {
    const sessions = [...initial];
    vi.mocked(fetchJson).mockImplementation(async (url, init) => {
      if (url.endsWith("/sessions") && !init?.method) return { sessions };
      if (url.endsWith("/run-summaries")) return { runs: [] };
      if (url.endsWith("/coding-runs") && init?.method === "POST") {
        const created = { ...session, id: "ses_new", title: "Nueva" };
        sessions.unshift(created);
        return { session: created, run: { ...run, id: "run_new", session_id: "ses_new" }, workflow: {} };
      }
      return {};
    });
    return sessions;
  }

  it("no toca la sesión activa de la ventana principal", async () => {
    localStorage.setItem("daimon.agent-kernel.active-session", "ses_left");
    hostWith([left, right]);
    const { result } = renderHook(() => useAgentKernel({ sessionId: "ses_right" }));
    expect(result.current.activeSessionId).toBe("ses_right");
    await waitFor(() => expect(result.current.sessions).toHaveLength(2));

    await act(async () => {
      await result.current.startCodingTeam("hacé algo", "", []);
    });
    expect(result.current.activeSessionId).toBe("ses_new");
    expect(localStorage.getItem("daimon.agent-kernel.active-session")).toBe("ses_left");
  });

  it("no tiene vista dividida ni lee la de la principal", async () => {
    localStorage.setItem("daimon.editor.split", "ses_left");
    hostWith([left, right]);
    const { result } = renderHook(() => useAgentKernel({ sessionId: "ses_right" }));
    expect(result.current.splitSessionId).toBeNull();
    act(() => result.current.openSplit("ses_left"));
    expect(result.current.splitSessionId).toBeNull();
    expect(localStorage.getItem("daimon.editor.split")).toBe("ses_left");
  });

  it("si su sesión desaparece, queda vacía en vez de saltar a otra", async () => {
    hostWith([left]);
    const { result } = renderHook(() => useAgentKernel({ sessionId: "ses_gone" }));
    await waitFor(() => expect(result.current.sessions).toHaveLength(1));
    await waitFor(() => expect(result.current.activeSessionId).toBeNull());
  });
});

describe("commitMessageFor", () => {
  it("el mensaje del commit entra en los 500 caracteres del host aunque el pedido sea largo", () => {
    // Con un pedido de más de ~490 caracteres, Integrar fallaba con 422 (optimus, 25/10).
    const long = commitMessageFor("x".repeat(800));
    expect(long.length).toBeLessThanOrEqual(500);
    expect(long.startsWith("Daimon: xxx")).toBe(true);
    expect(commitMessageFor("Agregá mul")).toBe("Daimon: Agregá mul");
  });
});

describe("finishMessage", () => {
  it("con merge dice en qué commit; en modo aplicar, dónde quedaron los cambios y nunca «null»", () => {
    expect(finishMessage({ merged_commit: "abc1234def", cleaned: true })).toBe("Listo: integrado en el commit abc1234.");
    const applied = finishMessage({ merged_commit: null, applied_to: "/home/ana/repo", cleaned: false });
    expect(applied).toBe("Listo: los cambios ya están en /home/ana/repo (sin commit).");
    expect(applied).not.toContain("null");
  });
});

// 19/11/2026: con la app quieta, el Editor le preguntaba al host por sesiones y corridas cada
// 2 s y volvía a dibujar todo aunque la respuesta fuera la misma.
describe("useAgentKernel · en reposo", () => {
  beforeEach(() => {
    localStorage.clear();
    vi.clearAllMocks();
  });

  const hostWith = (status: string) =>
    vi.mocked(fetchJson).mockImplementation(async (url) => {
      // Objetos nuevos en cada respuesta, como los que llegan de la red.
      if (url.endsWith("/sessions")) return { sessions: [{ ...session }] };
      if (url.endsWith("/run-summaries")) return { runs: [{ ...run, status, tasks: run.tasks.map((task) => ({ ...task })) }] };
      if (url.endsWith(`/runs/${run.id}`)) return { ...run, status, approvals: [], artifacts: [] };
      throw new Error(`unexpected ${url}`);
    });
  const polls = () => vi.mocked(fetchJson).mock.calls.filter(([url]) => String(url).endsWith("/sessions")).length;

  it("sin ninguna corrida en marcha consulta cada 10 s", async () => {
    vi.useFakeTimers();
    try {
      hostWith("completed");
      renderHook(() => useAgentKernel());
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0);
      });
      expect(polls()).toBe(1);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(9000);
      });
      expect(polls()).toBe(1);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1500);
      });
      expect(polls()).toBe(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it("con una corrida en marcha sigue consultando cada 2 s", async () => {
    vi.useFakeTimers();
    try {
      hostWith("running");
      renderHook(() => useAgentKernel());
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0);
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(6100);
      });
      expect(polls()).toBe(4);
    } finally {
      vi.useRealTimers();
    }
  });

  it("si el host no contesta, vuelve a probar a los 2 s", async () => {
    vi.useFakeTimers();
    try {
      vi.mocked(fetchJson).mockRejectedValue(new Error("host arrancando"));
      renderHook(() => useAgentKernel());
      await act(async () => {
        await vi.advanceTimersByTimeAsync(4100);
      });
      expect(polls()).toBe(3);
    } finally {
      vi.useRealTimers();
    }
  });

  it("si la respuesta es la misma, sesiones y corridas no cambian: nada se vuelve a dibujar", async () => {
    vi.useFakeTimers();
    try {
      hostWith("completed");
      const { result } = renderHook(() => useAgentKernel());
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0);
      });
      const { sessions, runs } = result.current;
      expect(sessions).toHaveLength(1);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(10_500);
      });
      expect(polls()).toBe(2);
      expect(result.current.sessions).toBe(sessions);
      expect(result.current.runs).toBe(runs);
    } finally {
      vi.useRealTimers();
    }
  });
});

// 21/11/2026, en la ventana real: al elegir otra sesión, el hilo mostraba las tareas de la anterior
// hasta la consulta siguiente, que desde el reposo de 10 s tardaba hasta 10 s en llegar.
describe("useAgentKernel · cambiar de sesión", () => {
  beforeEach(() => {
    localStorage.clear();
    vi.clearAllMocks();
  });

  const otra = { ...session, id: "ses_otra", title: "Otra" };
  const runDe = (id: string, sessionId: string, title: string) => ({
    ...run,
    id,
    session_id: sessionId,
    status: "completed",
    tasks: [{ ...run.tasks[0]!, id: `task_${id}`, run_id: id, title, status: "completed" }],
  });
  const host = () =>
    vi.mocked(fetchJson).mockImplementation(async (url) => {
      if (url.endsWith("/sessions")) return { sessions: [{ ...session }, { ...otra }] };
      if (url.endsWith("/run-summaries")) return { runs: [runDe("run_a", session.id, "Tarea de A"), runDe("run_b", otra.id, "Tarea de B")] };
      if (url.endsWith("/runs/run_a")) return { ...runDe("run_a", session.id, "Tarea de A"), approvals: [], artifacts: [] };
      if (url.endsWith("/runs/run_b")) return { ...runDe("run_b", otra.id, "Tarea de B"), approvals: [], artifacts: [] };
      throw new Error(`unexpected ${url}`);
    });

  it("trae la corrida de la sesión elegida en el momento, sin esperar la consulta del reposo", async () => {
    vi.useFakeTimers();
    try {
      localStorage.setItem("daimon.agent-kernel.active-session", session.id);
      host();
      const { result } = renderHook(() => useAgentKernel());
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0);
      });
      expect(result.current.runTasks.map((task) => task.title)).toEqual(["Tarea de A"]);
      await act(async () => {
        result.current.selectSession(otra.id);
        await vi.advanceTimersByTimeAsync(50);
      });
      expect(result.current.runTasks.map((task) => task.title)).toEqual(["Tarea de B"]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("mientras llega la corrida nueva no muestra las tareas de la sesión anterior", async () => {
    vi.useFakeTimers();
    try {
      localStorage.setItem("daimon.agent-kernel.active-session", session.id);
      host();
      const { result } = renderHook(() => useAgentKernel());
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0);
      });
      act(() => {
        result.current.selectSession(otra.id);
      });
      expect(result.current.runTasks.map((task) => task.title)).not.toContain("Tarea de A");
    } finally {
      vi.useRealTimers();
    }
  });
});

// /optimus del 21/11/2026 sobre el sondeo del Editor.
describe("useAgentKernel · respuestas del host fuera de orden", () => {
  beforeEach(() => {
    localStorage.clear();
    vi.clearAllMocks();
  });

  it("una consulta lenta que llega después de otra más nueva no pisa lo que ya se sabe", async () => {
    vi.useFakeTimers();
    try {
      localStorage.setItem("daimon.agent-kernel.active-session", session.id);
      let status = "running";
      let demora = 0;
      vi.mocked(fetchJson).mockImplementation(async (url) => {
        const visto = status;
        const espera = demora;
        if (url.endsWith("/sessions")) {
          if (espera) await new Promise((resolve) => setTimeout(resolve, espera));
          return { sessions: [{ ...session }] };
        }
        if (url.endsWith("/run-summaries")) return { runs: [{ ...run, status: visto }] };
        if (url.endsWith(`/runs/${run.id}`)) return { ...run, status: visto, approvals: [], artifacts: [] };
        throw new Error(`unexpected ${url}`);
      });
      const { result } = renderHook(() => useAgentKernel());
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0);
      });
      // La consulta de los 2 s sale lenta y con la corrida todavía en marcha…
      demora = 13_000;
      await act(async () => {
        await vi.advanceTimersByTimeAsync(2000);
      });
      // …y la de los 12 s, rápida, ya la ve terminada.
      demora = 0;
      status = "completed";
      await act(async () => {
        await vi.advanceTimersByTimeAsync(10_100);
      });
      expect(result.current.activeRun?.status).toBe("completed");
      // Llega la lenta, con el estado viejo: no vuelve a «en marcha».
      await act(async () => {
        await vi.advanceTimersByTimeAsync(4000);
      });
      expect(result.current.activeRun?.status).toBe("completed");
    } finally {
      vi.useRealTimers();
    }
  });

  /** Un host que tarda `demora` ms en cada respuesta y contesta con lo que había al preguntarle. */
  const hostLento = (demora: (url: string) => number, foto: () => { sessions: unknown[]; status: string }) => {
    const vuelo = { ahora: 0, maximo: 0 };
    vi.mocked(fetchJson).mockImplementation(async (url) => {
      const { sessions, status } = foto();
      vuelo.ahora += 1;
      vuelo.maximo = Math.max(vuelo.maximo, vuelo.ahora);
      await new Promise((resolve) => setTimeout(resolve, demora(url)));
      vuelo.ahora -= 1;
      if (url.endsWith("/sessions")) return { sessions };
      if (url.endsWith("/run-summaries")) return { runs: [{ ...run, status }] };
      if (url.endsWith(`/runs/${run.id}`)) {
        return { ...run, status, tasks: [{ ...run.tasks[0]!, title: `Tarea ${status}` }], approvals: [], artifacts: [] };
      }
      throw new Error(`unexpected ${url}`);
    });
    return vuelo;
  };

  // 28/12/2026: con la PC cargada cada respuesta tardaba más que los 2 s del sondeo, siempre había otra
  // consulta en camino y se descartaban todas. La tarea terminaba y la ventana seguía «trabajando».
  it("con el host lento la corrida igual se ve avanzar y terminar", async () => {
    vi.useFakeTimers();
    try {
      localStorage.setItem("daimon.agent-kernel.active-session", session.id);
      let status = "running";
      hostLento(() => 2500, () => ({ sessions: [{ ...session }], status }));
      const { result } = renderHook(() => useAgentKernel());
      await act(async () => {
        await vi.advanceTimersByTimeAsync(20_000);
      });
      expect(result.current.runTasks.map((task) => task.title)).toEqual(["Tarea running"]);
      status = "completed";
      await act(async () => {
        await vi.advanceTimersByTimeAsync(20_000);
      });
      expect(result.current.activeRun?.status).toBe("completed");
      expect(result.current.busy).toBe(false);
      expect(result.current.runTasks.map((task) => task.title)).toEqual(["Tarea completed"]);
    } finally {
      vi.useRealTimers();
    }
  });

  // El navegador abre seis conexiones por host: si las ocupa el sondeo, «Frenar» hace cola atrás.
  it("a un host lento se le pregunta a su ritmo: las consultas no se amontonan", async () => {
    vi.useFakeTimers();
    try {
      localStorage.setItem("daimon.agent-kernel.active-session", session.id);
      const vuelo = hostLento(() => 5500, () => ({ sessions: [{ ...session }], status: "running" }));
      renderHook(() => useAgentKernel());
      await act(async () => {
        await vi.advanceTimersByTimeAsync(60_000);
      });
      expect(vuelo.maximo).toBeLessThanOrEqual(3);
    } finally {
      vi.useRealTimers();
    }
  });

  it("una foto vieja de la corrida que llega tarde no pisa la de la corrida terminada", async () => {
    vi.useFakeTimers();
    try {
      localStorage.setItem("daimon.agent-kernel.active-session", session.id);
      let status = "running";
      let demoraFoto = 0;
      hostLento((url) => (url.endsWith(`/runs/${run.id}`) ? demoraFoto : 0), () => ({ sessions: [{ ...session }], status }));
      const { result } = renderHook(() => useAgentKernel());
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0);
      });
      // La foto de los 2 s sale lenta, todavía en marcha; la de los 4 s, rápida, ya la ve terminada.
      demoraFoto = 5000;
      await act(async () => {
        await vi.advanceTimersByTimeAsync(2100);
      });
      demoraFoto = 0;
      status = "completed";
      await act(async () => {
        await vi.advanceTimersByTimeAsync(2000);
      });
      expect(result.current.runTasks.map((task) => task.title)).toEqual(["Tarea completed"]);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(4000);
      });
      expect(result.current.runTasks.map((task) => task.title)).toEqual(["Tarea completed"]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("pasado el apuro del host, se lo vuelve a consultar cada 2 s", async () => {
    vi.useFakeTimers();
    try {
      localStorage.setItem("daimon.agent-kernel.active-session", session.id);
      let demora = 6000;
      hostLento(() => demora, () => ({ sessions: [{ ...session }], status: "running" }));
      renderHook(() => useAgentKernel());
      await act(async () => {
        await vi.advanceTimersByTimeAsync(20_000);
      });
      demora = 0;
      await act(async () => {
        await vi.advanceTimersByTimeAsync(20_000);
      });
      const listas = () => vi.mocked(fetchJson).mock.calls.filter(([url]) => String(url).endsWith("/run-summaries")).length;
      const antes = listas();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(10_000);
      });
      expect(listas() - antes).toBe(5);
    } finally {
      vi.useRealTimers();
    }
  });

  it("una consulta que salió antes de abrir otra sesión no vuelve a la anterior", async () => {
    vi.useFakeTimers();
    try {
      localStorage.setItem("daimon.agent-kernel.active-session", session.id);
      const nueva = { ...session, id: "ses_nueva", title: "Nueva" };
      let demora = 0;
      let sessions = [{ ...session }];
      hostLento(() => demora, () => ({ sessions, status: "running" }));
      const { result } = renderHook(() => useAgentKernel());
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0);
      });
      // La de los 2 s sale lenta y sin la sesión nueva; al abrirla sale otra, más lenta todavía.
      demora = 3000;
      await act(async () => {
        await vi.advanceTimersByTimeAsync(2100);
      });
      sessions = [{ ...session }, nueva];
      demora = 4000;
      await act(async () => {
        result.current.selectSession(nueva.id);
        await vi.advanceTimersByTimeAsync(3500);
      });
      expect(result.current.activeSessionId).toBe(nueva.id);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(12_000);
      });
      expect(result.current.activeSessionId).toBe(nueva.id);
      expect(result.current.sessions.map((s) => s.id)).toEqual([session.id, nueva.id]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("con una corrida en marcha, si la foto no cambió las tareas no cambian: nada se vuelve a dibujar", async () => {
    vi.useFakeTimers();
    try {
      localStorage.setItem("daimon.agent-kernel.active-session", session.id);
      vi.mocked(fetchJson).mockImplementation(async (url) => {
        if (url.endsWith("/sessions")) return { sessions: [{ ...session }] };
        if (url.endsWith("/run-summaries")) return { runs: [{ ...run, tasks: run.tasks.map((task) => ({ ...task })) }] };
        if (url.endsWith(`/runs/${run.id}`)) return { ...run, tasks: run.tasks.map((task) => ({ ...task })), approvals: [], artifacts: [] };
        throw new Error(`unexpected ${url}`);
      });
      const { result } = renderHook(() => useAgentKernel());
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0);
      });
      const antes = result.current.runTasks;
      expect(antes).toHaveLength(1);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(2100);
      });
      expect(result.current.runTasks).toBe(antes);
    } finally {
      vi.useRealTimers();
    }
  });

  it("si el host no contesta lo avisa una vez, no en cada consulta", async () => {
    vi.useFakeTimers();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      vi.mocked(fetchJson).mockRejectedValue(new Error("host caído"));
      renderHook(() => useAgentKernel());
      await act(async () => {
        await vi.advanceTimersByTimeAsync(6100);
      });
      expect(warn).toHaveBeenCalledTimes(1);
      expect(String(warn.mock.calls[0]?.[0])).toContain("sesiones");
    } finally {
      warn.mockRestore();
      vi.useRealTimers();
    }
  });
});
