// @vitest-environment jsdom
import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const picker = vi.hoisted(() => ({
  pick: vi.fn(),
  personal: vi.fn(async (_folder: string) => false),
  named: vi.fn(async (_folder: string, _text: string): Promise<string | null> => null),
}));
vi.mock("../app/workFolder", async (importOriginal) => {
  const real = await importOriginal<typeof import("../app/workFolder")>();
  return { ...real, pickWorkFolder: picker.pick, isPersonalWorkFolder: picker.personal, namedWorkFolder: picker.named };
});

vi.mock("./useProviderConnections", () => ({ useProviderConnections: () => [] }));

const uploads = vi.hoisted(() => ({ upload: vi.fn(async (_file: File) => ({ id: "att_foto" })) }));
vi.mock("../app/agentAttachments", () => ({ uploadAttachment: uploads.upload }));

import { saveTeamSelected } from "../app/teamChoice";
import { isFolderAllowed, resetWorkPermissionForTests, saveWorkAsksPermission } from "../app/workPermission";
import { isVisibleRun, useWorkMode } from "./useWorkMode";
import type { AgentKernelApi } from "./useAgentKernel";

const kernel = {
  startCodingTeam: vi.fn(async () => undefined),
  activeRun: null,
  runs: [],
  phaseLabel: "Sin ejecución",
  pendingApprovals: [],
  artifacts: [],
  runCommand: vi.fn(async () => ""),
} as unknown as AgentKernelApi;

beforeEach(() => {
  localStorage.clear();
  resetWorkPermissionForTests();
  picker.pick.mockReset();
  picker.personal.mockReset();
  picker.personal.mockResolvedValue(false);
  picker.named.mockReset();
  picker.named.mockResolvedValue(null);
});

// 9/12: «lo ideal sería que vaya a esa carpeta que se le dijo; si está en otra, que lo avise,
// pero no que se ponga a levantar un repo».
describe("useWorkMode: la carpeta que nombra el pedido", () => {
  it("«en descargas» con tienda elegida va a Descargas, avisa y no cambia la elegida", async () => {
    picker.pick.mockResolvedValue("/home/ana/tienda");
    picker.named.mockImplementation(async (_folder, text) => (text.includes("descargas") ? "/home/ana/Descargas" : null));
    picker.personal.mockImplementation(async (folder: string) => folder === "/home/ana/Descargas");
    const { result } = renderHook(() => useWorkMode(kernel, ""));
    await act(async () => result.current.onPickFolder());

    await act(async () =>
      result.current.onStartWork("buscame una imagen random en descargas", "/home/ana/tienda", "change"),
    );

    const call = (kernel.startCodingTeam as ReturnType<typeof vi.fn>).mock.calls.at(-1)!;
    expect(call[1]).toBe("/home/ana/Descargas");
    expect(call[4]).toBe("ask");
    expect(result.current.permissionRequest).toBeNull();
    expect(result.current.folderNotice).toBe("Fui a Descargas, como pediste; la carpeta elegida sigue siendo tienda.");
    expect(result.current.folder).toBe("/home/ana/tienda");
  });

  it("un pedido que no nombra carpeta va a la elegida y no avisa nada", async () => {
    picker.pick.mockResolvedValue("/home/ana/tienda");
    const { result } = renderHook(() => useWorkMode(kernel, ""));
    await act(async () => result.current.onPickFolder());

    await act(async () => result.current.onStartWork("¿qué hace el login?", "/home/ana/tienda", "ask"));

    const call = (kernel.startCodingTeam as ReturnType<typeof vi.fn>).mock.calls.at(-1)!;
    expect(call[1]).toBe("/home/ana/tienda");
    expect(result.current.folderNotice).toBeNull();
  });
});

// 8/12, Lucas: en Descargas «ni la una ni la otra tiene que actuar como work, o sea buscar en esa
// carpeta lo que le pido». En una carpeta personal no se pide permiso para escribir: se busca.
describe("useWorkMode: una carpeta personal", () => {
  it("un pedido de cambio en Descargas sale como consulta, sin pedir permiso", async () => {
    picker.personal.mockImplementation(async (folder: string) => folder === "/home/ana/Descargas");
    picker.pick.mockResolvedValue("/home/ana/Descargas");
    const { result } = renderHook(() => useWorkMode(kernel, ""));
    await act(async () => result.current.onPickFolder());

    expect(result.current.folderIsPersonal).toBe(true);
    await act(async () => result.current.onStartWork("ordená las fotos", "/home/ana/Descargas", "change"));

    expect(result.current.permissionRequest).toBeNull();
    const call = (kernel.startCodingTeam as ReturnType<typeof vi.fn>).mock.calls.at(-1)!;
    expect(call[0]).toBe("ordená las fotos");
    expect(call[4]).toBe("ask");
  });

  it("un proyecto sigue pidiendo permiso para cambiar", async () => {
    picker.pick.mockResolvedValue("/home/ana/tienda");
    const { result } = renderHook(() => useWorkMode(kernel, ""));
    await act(async () => result.current.onPickFolder());

    expect(result.current.folderIsPersonal).toBe(false);
    await act(async () => result.current.onStartWork("agregá un test", "/home/ana/tienda", "change"));
    expect(result.current.permissionRequest?.objective).toBe("agregá un test");
  });
});

// 16/12, Lucas: en Work no dejaba mandar una captura («La foto va por Chat»).
describe("useWorkMode: la foto del pedido", () => {
  it("la sube como adjunto y la corrida sale con su id", async () => {
    picker.pick.mockResolvedValue("/home/ana/Descargas");
    picker.personal.mockResolvedValue(true);
    const { result } = renderHook(() => useWorkMode(kernel, ""));
    await act(async () => result.current.onPickFolder());

    await act(async () =>
      result.current.onStartWork("¿qué dice esta captura?", "/home/ana/Descargas", "ask", { base64: "QUJD", mime: "image/png" }),
    );

    expect(uploads.upload).toHaveBeenCalledOnce();
    const call = (kernel.startCodingTeam as ReturnType<typeof vi.fn>).mock.calls.at(-1)!;
    expect(call[2]).toEqual(["att_foto"]);
  });

  it("la foto queda atada a su corrida para dibujarla arriba del pedido", async () => {
    const k = { ...kernel, startCodingTeam: vi.fn(async () => ({ id: "run_foto", status: "running" })) } as unknown as AgentKernelApi;
    picker.pick.mockResolvedValue("/home/ana/Descargas");
    picker.personal.mockResolvedValue(true);
    const { result } = renderHook(() => useWorkMode(k, ""));
    await act(async () => result.current.onPickFolder());

    await act(async () =>
      result.current.onStartWork("¿qué dice?", "/home/ana/Descargas", "ask", { base64: "QUJD", mime: "image/png" }),
    );

    expect(result.current.runPhotos).toEqual({ run_foto: "data:image/png;base64,QUJD" });
  });

  it("si hay que pedir permiso, la foto espera con el pedido y sale al darlo", async () => {
    uploads.upload.mockClear();
    picker.pick.mockResolvedValue("/home/ana/tienda");
    const { result } = renderHook(() => useWorkMode(kernel, ""));
    await act(async () => result.current.onPickFolder());

    await act(async () =>
      result.current.onStartWork("hacé la pantalla como esta", "/home/ana/tienda", "change", { base64: "QUJD", mime: "image/png" }),
    );
    expect(result.current.permissionRequest?.attachmentIds).toEqual(["att_foto"]);

    await act(async () => result.current.onAnswerPermission?.("once"));
    const call = (kernel.startCodingTeam as ReturnType<typeof vi.fn>).mock.calls.at(-1)!;
    expect(call[0]).toBe("hacé la pantalla como esta");
    expect(call[2]).toEqual(["att_foto"]);
  });
});

// «unifiquemos work y chat, que sea un solo chat y que haga lo que le pidas». La carpeta se
// adjunta como un archivo: con carpeta trabaja ahí (y pide permiso antes de cambiar), sin carpeta charla.
describe("useWorkMode: un solo chat, la carpeta se adjunta", () => {
  it("no hay selector de modo: sin carpeta charla y al adjuntar una trabaja ahí", async () => {
    picker.pick.mockResolvedValue("/home/ana/tienda");
    const { result } = renderHook(() => useWorkMode(kernel, ""));
    expect(result.current.onModeChange).toBeUndefined();
    expect(result.current.mode).toBe("chat");

    await act(async () => result.current.onPickFolder());
    expect(result.current.mode).toBe("work");

    act(() => result.current.onClearFolder?.());
    expect(result.current.mode).toBe("chat");
  });

  it("la carpeta de la vez anterior no queda adjunta al abrir: cada chat empieza charlando", () => {
    localStorage.setItem("daimon.chat.work-folder", "/home/ana/tienda");
    const { result } = renderHook(() => useWorkMode(kernel, ""));
    expect(result.current.folder).toBeNull();
    expect(result.current.mode).toBe("chat");
  });

  it("un chat nuevo suelta la carpeta adjunta", async () => {
    picker.pick.mockResolvedValue("/home/ana/tienda");
    const { result, rerender } = renderHook(({ epoch }) => useWorkMode(kernel, "", undefined, epoch), {
      initialProps: { epoch: 0 },
    });
    await act(async () => result.current.onPickFolder());
    expect(result.current.mode).toBe("work");

    rerender({ epoch: 1 });
    expect(result.current.folder).toBeNull();
    expect(result.current.mode).toBe("chat");
  });
});

describe("useWorkMode: proyecto o carpeta", () => {
  it("arranca en Chat sin carpeta", () => {
    const { result } = renderHook(() => useWorkMode(kernel, "repos/daimon"));
    expect(result.current.mode).toBe("chat");
    expect(result.current.folder).toBeNull();
    expect(result.current.folderSource).toBeNull();
  });

  it("elegir una carpeta la marca como elegida y la recuerda", async () => {
    picker.pick.mockResolvedValue("/home/ana/proyectos/mi-app");
    const { result } = renderHook(() => useWorkMode(kernel, "repos/daimon"));
    await act(async () => result.current.onPickFolder());
    expect(result.current.folder).toBe("/home/ana/proyectos/mi-app");
    expect(result.current.folderSource).toBe("picked");
    expect(localStorage.getItem("daimon.chat.work-folder")).toBe("/home/ana/proyectos/mi-app");
  });

  it("Omitir trabaja sobre el proyecto abierto en el editor, sin persistirlo como carpeta", () => {
    const { result } = renderHook(() => useWorkMode(kernel, "repos/daimon"));
    act(() => result.current.onSkipFolder?.());
    expect(result.current.folder).toBe("repos/daimon");
    expect(result.current.folderSource).toBe("editor");
    expect(localStorage.getItem("daimon.chat.work-folder")).toBeNull();
  });

  it("Omitir sin proyecto en el editor no inventa carpeta", () => {
    const { result } = renderHook(() => useWorkMode(kernel, ""));
    act(() => result.current.onSkipFolder?.());
    expect(result.current.folder).toBeNull();
    expect(result.current.folderSource).toBeNull();
  });

  it("Quitar vuelve a no tener carpeta y la olvida", async () => {
    picker.pick.mockResolvedValue("/home/ana/x");
    const { result } = renderHook(() => useWorkMode(kernel, "repos/daimon"));
    await act(async () => result.current.onPickFolder());
    act(() => result.current.onClearFolder?.());
    expect(result.current.folder).toBeNull();
    expect(result.current.folderSource).toBeNull();
    expect(localStorage.getItem("daimon.chat.work-folder")).toBeNull();
  });
});

describe("useWorkMode: qué ejecución se muestra", () => {
  it("una ejecución viva siempre; una terminada sólo si se lanzó desde acá", () => {
    const started = new Set(["run_mia"]);
    expect(isVisibleRun({ id: "run_x", status: "running" }, started)).toBe(true);
    expect(isVisibleRun({ id: "run_x", status: "waiting_approval" }, started)).toBe(true);
    expect(isVisibleRun({ id: "run_vieja", status: "cancelled" }, started)).toBe(false);
    expect(isVisibleRun({ id: "run_vieja", status: "completed" }, started)).toBe(false);
    expect(isVisibleRun({ id: "run_mia", status: "completed" }, started)).toBe(true);
    expect(isVisibleRun(null, started)).toBe(false);
  });

  it("la ejecución cancelada de ayer no aparece al abrir Work; la lanzada acá sí, aunque termine", async () => {
    saveWorkAsksPermission(false);
    const old = { id: "run_vieja", status: "cancelled" };
    const k = { ...kernel, activeRun: old, startCodingTeam: vi.fn(async () => ({ id: "run_mia", status: "running" })) } as unknown as AgentKernelApi;
    const { result, rerender } = renderHook(({ kernel: kk }) => useWorkMode(kk, ""), { initialProps: { kernel: k } });
    expect(result.current.activeRun).toBeNull();
    await act(async () => result.current.onStartWork("hola", "/x", "change"));
    const done = { ...k, activeRun: { id: "run_mia", status: "completed" } } as unknown as AgentKernelApi;
    rerender({ kernel: done });
    expect(result.current.activeRun?.id).toBe("run_mia");
  });
});

describe("useWorkMode: la consulta viaja al host como modo Consulta", () => {
  beforeEach(() => vi.mocked(kernel.startCodingTeam).mockClear());

  it("una consulta pide el modo ask sin permiso; un cambio permitido va en Auto", async () => {
    const { result } = renderHook(() => useWorkMode(kernel, ""));

    await act(async () => result.current.onStartWork("¿qué hace?", "/home/ana/mi-app", "ask"));
    await act(async () => result.current.onStartWork("arreglalo", "/home/ana/mi-app", "change"));
    await act(async () => result.current.onAnswerPermission?.("once"));

    const calls = vi.mocked(kernel.startCodingTeam).mock.calls;
    expect(calls.map((c) => [c[0], c[1], c[2], c[4]])).toEqual([
      ["¿qué hace?", "/home/ana/mi-app", [], "ask"],
      ["arreglalo", "/home/ana/mi-app", [], "auto"],
    ]);
  });

  it("la corrección de la persona vale para un pedido y se olvida", async () => {
    const { result } = renderHook(() => useWorkMode(kernel, ""));

    act(() => result.current.onIntentOverride("change"));
    expect(result.current.intentOverride).toBe("change");
    await act(async () => result.current.onStartWork("explicame", "/home/ana/mi-app", "change"));

    expect(result.current.intentOverride).toBeNull();
  });
});

describe("useWorkMode: la corrida usa el modelo elegido en el selector del chat", () => {
  beforeEach(() => {
    vi.mocked(kernel.startCodingTeam).mockClear();
    saveWorkAsksPermission(false);
  });

  // 16/11: con «DeepSeek V4.1 Flash» elegido en Work, la corrida usó Mellum local. Sin modelo,
  // el host caía a la etiqueta «peón», que resuelve al local.
  it("con la nube elegida, la corrida viaja con la nube", async () => {
    const selector = { mode: "cloud" as const, canUseRemoteModels: true, cloudModelId: "deepseek-flash" };
    const { result } = renderHook(() => useWorkMode(kernel, "", selector));

    await act(async () => result.current.onStartWork("arreglalo", "/home/ana/mi-app", "change"));

    expect(vi.mocked(kernel.startCodingTeam).mock.calls[0]?.[3]).toMatchObject({ modelRef: "cloud" });
  });

  it("con local elegido, viaja con el local", async () => {
    const selector = { mode: "local" as const, canUseRemoteModels: true };
    const { result } = renderHook(() => useWorkMode(kernel, "", selector));

    await act(async () => result.current.onStartWork("arreglalo", "/home/ana/mi-app", "change"));

    expect(vi.mocked(kernel.startCodingTeam).mock.calls[0]?.[3]).toMatchObject({ modelRef: "local" });
  });

  it("con el Equipo elegido, viaja como Equipo", async () => {
    saveTeamSelected(true);
    const selector = { mode: "cloud" as const, canUseRemoteModels: true };
    const { result } = renderHook(() => useWorkMode(kernel, "", selector));

    await act(async () => result.current.onStartWork("arreglalo", "/home/ana/mi-app", "change"));

    expect(vi.mocked(kernel.startCodingTeam).mock.calls[0]?.[3]).toMatchObject({ team: true });
  });
});

describe("useWorkMode: el hilo de Work es del chat, como en Claude (#19)", () => {
  beforeEach(() => saveWorkAsksPermission(false));
  const run = (id: string, sessionId: string, status = "completed") => ({ id, sessionId, status, objective: id });

  it("el segundo pedido sigue en la sesión del primero; un chat nuevo empieza otro hilo", async () => {
    const start = vi.fn(async () => run("run_1", "ses_1", "running"));
    const k = { ...kernel, startCodingTeam: start } as unknown as AgentKernelApi;
    const { result, rerender } = renderHook(({ epoch }) => useWorkMode(k, "", undefined, epoch), {
      initialProps: { epoch: 0 },
    });

    await act(async () => result.current.onStartWork("agregá doble", "/home/ana/mi-app", "change"));
    await act(async () => result.current.onStartWork("ahora un test", "/home/ana/mi-app", "change"));
    rerender({ epoch: 1 });
    await act(async () => result.current.onStartWork("otra cosa", "/home/ana/mi-app", "change"));

    expect(start.mock.calls.map((call) => (call as unknown[])[5])).toEqual([
      { sessionId: null },
      { sessionId: "ses_1" },
      { sessionId: null },
    ]);
  });

  it("«¿por?» después de un pedido se contesta con lo conversado; sin nada antes, lee el repositorio", async () => {
    const start = vi.fn(async () => run("run_1", "ses_1"));
    const k = { ...kernel, startCodingTeam: start } as unknown as AgentKernelApi;
    const { result } = renderHook(() => useWorkMode(k, ""));

    await act(async () => result.current.onStartWork("¿por?", "/home/ana/mi-app", "ask"));
    await act(async () => result.current.onStartWork("¿por?", "/home/ana/mi-app", "ask"));
    await act(async () => result.current.onStartWork("¿hay tests?", "/home/ana/mi-app", "ask"));

    expect(start.mock.calls.map((call) => (call as unknown[])[4])).toEqual(["ask", "talk", "ask"]);
  });

  it("los pedidos anteriores de la sesión van arriba del activo, del más viejo al más nuevo", async () => {
    const active = run("run_3", "ses_1", "running");
    const k = {
      ...kernel,
      activeRun: active,
      // Como los da el host: el más nuevo primero, y de otras sesiones también.
      runs: [active, run("run_2", "ses_1"), run("run_x", "ses_otra"), run("run_1", "ses_1")],
    } as unknown as AgentKernelApi;
    const { result } = renderHook(() => useWorkMode(k, ""));

    expect(result.current.earlierRuns?.map((item) => item.id)).toEqual(["run_1", "run_2"]);
  });

  it("lo que se lanzó en otro chat, ya terminado, no se muestra en este", async () => {
    const start = vi.fn(async () => run("run_1", "ses_1", "running"));
    const k = { ...kernel, startCodingTeam: start } as unknown as AgentKernelApi;
    const { result, rerender } = renderHook(({ kk, epoch }) => useWorkMode(kk, "", undefined, epoch), {
      initialProps: { kk: k, epoch: 0 },
    });
    await act(async () => result.current.onStartWork("agregá doble", "/x", "change"));
    const done = { ...k, activeRun: run("run_1", "ses_1") } as unknown as AgentKernelApi;
    rerender({ kk: done, epoch: 0 });
    expect(result.current.activeRun?.id).toBe("run_1");
    rerender({ kk: done, epoch: 1 });
    expect(result.current.activeRun).toBeNull();
  });
});

describe("useWorkMode: el permiso se pide al mandar, como en Claude (#20)", () => {
  beforeEach(() => vi.mocked(kernel.startCodingTeam).mockClear());
  const runMode = () => vi.mocked(kernel.startCodingTeam).mock.calls.map((call) => call[4]);

  it("un cambio espera el permiso antes de arrancar; Cancelar no arranca nada", async () => {
    const { result } = renderHook(() => useWorkMode(kernel, ""));
    await act(async () => result.current.onStartWork("arreglalo", "/home/ana/tienda", "change"));
    expect(kernel.startCodingTeam).not.toHaveBeenCalled();
    expect(result.current.permissionRequest).toEqual({ objective: "arreglalo", folder: "/home/ana/tienda" });

    await act(async () => result.current.onAnswerPermission?.("no"));
    expect(result.current.permissionRequest).toBeNull();
    expect(kernel.startCodingTeam).not.toHaveBeenCalled();
  });

  it("«Permitir siempre en esta carpeta» no vuelve a preguntar ahí, hasta «Volver a preguntar»", async () => {
    const { result } = renderHook(() => useWorkMode(kernel, ""));
    await act(async () => result.current.onStartWork("uno", "/home/ana/tienda", "change"));
    await act(async () => result.current.onAnswerPermission?.("always"));
    expect(isFolderAllowed("/home/ana/tienda")).toBe(true);

    await act(async () => result.current.onStartWork("dos", "/home/ana/tienda", "change"));
    expect(result.current.permissionRequest).toBeNull();
    expect(runMode()).toEqual(["auto", "auto"]);

    // Otra carpeta pregunta igual.
    await act(async () => result.current.onStartWork("tres", "/home/ana/otra", "change"));
    expect(result.current.permissionRequest?.folder).toBe("/home/ana/otra");
  });

  it("revocar vuelve a preguntar en esa carpeta", async () => {
    picker.pick.mockResolvedValue("/home/ana/tienda");
    const { result } = renderHook(() => useWorkMode(kernel, ""));
    await act(async () => result.current.onPickFolder());
    await act(async () => result.current.onStartWork("uno", "/home/ana/tienda", "change"));
    await act(async () => result.current.onAnswerPermission?.("always"));
    expect(result.current.allowedFolder).toBe("/home/ana/tienda");

    act(() => result.current.onRevokeFolder?.());
    expect(result.current.allowedFolder).toBeNull();
    await act(async () => result.current.onStartWork("dos", "/home/ana/tienda", "change"));
    expect(result.current.permissionRequest?.objective).toBe("dos");
  });

  it("con el permiso apagado en Ajustes, arranca en Auto sin preguntar", async () => {
    saveWorkAsksPermission(false);
    const { result } = renderHook(() => useWorkMode(kernel, ""));
    await act(async () => result.current.onStartWork("arreglalo", "/home/ana/tienda", "change"));
    expect(result.current.permissionRequest).toBeNull();
    expect(runMode()).toEqual(["auto"]);
  });
});
