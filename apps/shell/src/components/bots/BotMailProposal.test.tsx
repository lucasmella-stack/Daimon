// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

import type { MailProposal } from "../../app/botsApi";
import { approvalProblem } from "../../app/approvalSecret";
import { CONEXION_CORTADA, type ApproveOutcome } from "../../app/approvalText";
import { getBackendHost } from "../../app/remote";
import { BotMailProposal } from "./BotMailProposal";

vi.mock("../../app/approvalSecret", () => ({ approvalProblem: vi.fn() }));
vi.mock("../../app/remote", () => ({ getBackendHost: vi.fn(() => "") }));

const CUERPO = `Hola Marta,\n\n${"Te mando la factura de octubre.\n".repeat(40)}Saludos,\nLucas`;
const LEJOS = "2099-01-01T00:00:00+00:00";
const SIN_ERROR: ApproveOutcome = { error: null, reintentable: true };

function propuesta(over: Partial<MailProposal> = {}): MailProposal {
  return {
    id: "prop_1",
    thread_id: "bot_1",
    kind: "new",
    account: "lucas@example.com",
    to: "marta@example.com",
    cc: ["contador@example.com"],
    subject: "Factura de octubre",
    body: CUERPO,
    responder_a: null,
    reply_subject: null,
    status: "pending",
    detail: "",
    expires_at: LEJOS,
    payload_hash: "b".repeat(64),
    created_at: "2026-11-01T10:00:00+00:00",
    ...over,
  };
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.useRealTimers();
  vi.mocked(getBackendHost).mockReturnValue("");
});

function mountCard(
  over: Partial<MailProposal> = {},
  handlers: { approve?: () => Promise<ApproveOutcome>; discard?: () => Promise<string | null> } = {},
) {
  const onApprove = vi.fn(handlers.approve ?? (async () => SIN_ERROR));
  const onDiscard = vi.fn(handlers.discard ?? (async () => null));
  const onRefresh = vi.fn(async () => true);
  const view = render(
    <BotMailProposal proposal={propuesta(over)} onApprove={onApprove} onDiscard={onDiscard} onRefresh={onRefresh} />,
  );
  return { ...view, onApprove, onDiscard, onRefresh };
}

function boton(nombre: string): HTMLButtonElement {
  return screen.getByRole("button", { name: nombre }) as HTMLButtonElement;
}

/** Con la aprobación lista, Enviar se habilita: esa es la evidencia del efecto que la consulta. */
async function enviarListo() {
  vi.mocked(approvalProblem).mockResolvedValue(null);
  const view = mountCard();
  await waitFor(() => expect(boton("Enviar").disabled).toBe(false));
  return { ...view, enviar: boton("Enviar") };
}

describe("BotMailProposal: lo que se ve", () => {
  it("muestra cuenta, destinatarios, asunto, el cuerpo entero y el vencimiento", async () => {
    vi.mocked(approvalProblem).mockResolvedValue(null);
    mountCard();
    expect(await screen.findByText("marta@example.com")).toBeTruthy();
    expect(screen.getByText("lucas@example.com")).toBeTruthy();
    expect(screen.getByText(/contador@example\.com/)).toBeTruthy();
    expect(screen.getByText("Factura de octubre")).toBeTruthy();
    // El cuerpo va entero, sin cortar: lo último de un correo largo también se ve.
    expect(screen.getByTestId("propuesta-cuerpo").textContent).toBe(CUERPO);
    expect(screen.getByText(/Vence/)).toBeTruthy();
  });

  it("el destinatario va destacado: un correo inyectado puede pedir una dirección rara", async () => {
    vi.mocked(approvalProblem).mockResolvedValue(null);
    mountCard();
    const para = await screen.findByText("marta@example.com");
    expect(para.className).toMatch(/font-medium/);
    expect(para.className).toMatch(/text-ink\b/);
  });

  it.each([
    ["new", {}, "Quiere mandar un correo nuevo"],
    ["reply", { kind: "reply" as const, reply_subject: "Presupuesto de obra" }, "Quiere contestar: Presupuesto de obra"],
    ["draft", { kind: "draft" as const }, "Quiere mandar este borrador"],
  ])("el titular dice qué es (%s)", async (_, over, titular) => {
    vi.mocked(approvalProblem).mockResolvedValue(null);
    mountCard(over);
    expect(await screen.findByText(titular)).toBeTruthy();
  });
});

describe("BotMailProposal: Enviar", () => {
  it("manda la propuesta que recibió, una sola vez aunque le den dos toques", async () => {
    const { enviar, onApprove } = await enviarListo();
    fireEvent.click(enviar);
    fireEvent.click(enviar);
    expect(onApprove).toHaveBeenCalledTimes(1);
    expect(onApprove).toHaveBeenCalledWith(expect.objectContaining({ id: "prop_1", payload_hash: "b".repeat(64) }));
    // Mientras viaja el pedido, el botón está apagado.
    expect(boton("Enviar").disabled).toBe(true);
  });

  it("si el host rechaza (409 o 403) muestra su motivo, y vuelve a poder intentarlo", async () => {
    const { enviar, onApprove } = await enviarListo();
    onApprove.mockResolvedValueOnce({ error: "este correo ya no se puede aprobar", reintentable: true });
    fireEvent.click(enviar);
    expect(await screen.findByText("este correo ya no se puede aprobar")).toBeTruthy();
    await waitFor(() => expect(boton("Enviar").disabled).toBe(false));
  });

  it("si se cortó la conexión, Enviar sigue apagado hasta que la relectura confirme que sigue pendiente", async () => {
    const { enviar, onApprove } = await enviarListo();
    onApprove.mockResolvedValueOnce({ error: CONEXION_CORTADA, reintentable: false });
    fireEvent.click(enviar);
    expect(await screen.findByText(CONEXION_CORTADA)).toBeTruthy();
    expect(boton("Enviar").disabled).toBe(true);
  });

  it("fuera de la app de escritorio: Enviar apagado y dice por qué, sin leer la aprobación", async () => {
    vi.mocked(approvalProblem).mockResolvedValue("Esto se aprueba desde la app de escritorio.");
    mountCard();
    expect(await screen.findByText("Esto se aprueba desde la app de escritorio.")).toBeTruthy();
    expect(boton("Enviar").disabled).toBe(true);
  });

  it("sin archivo de clave: mismo estado apagado, con el motivo que dio la app", async () => {
    vi.mocked(approvalProblem).mockResolvedValue("No se pudo leer la clave de aprobación. Abrí Daimon para que la cree.");
    mountCard();
    expect(await screen.findByText(/No se pudo leer la clave de aprobación/)).toBeTruthy();
    expect(boton("Enviar").disabled).toBe(true);
  });

  it("con la charla de otra máquina, no aprueba: dice que se aprueba en la máquina donde corre Daimon", async () => {
    vi.mocked(getBackendHost).mockReturnValue("http://otra-pc:8180");
    mountCard();
    expect(
      await screen.findByText("Esto se aprueba desde la app en la máquina donde corre Daimon."),
    ).toBeTruthy();
    expect(boton("Enviar").disabled).toBe(true);
    expect(approvalProblem).not.toHaveBeenCalled();
  });

  it("una propuesta que ya no está pendiente no pregunta por la aprobación", async () => {
    mountCard({ status: "done" });
    expect(await screen.findByText("Enviado.")).toBeTruthy();
    expect(approvalProblem).not.toHaveBeenCalled();
  });

  it("una propuesta vencida no ofrece Enviar", async () => {
    vi.mocked(approvalProblem).mockResolvedValue(null);
    mountCard({ expires_at: "2000-01-01T00:00:00+00:00" });
    expect(await screen.findByText(/El correo se venció/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Enviar" })).toBeNull();
  });

  it("al vencer, la tarjeta pasa a vencida sola, sin volver a pedir nada", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: false });
    vi.setSystemTime(new Date("2026-11-01T10:00:00Z"));
    vi.mocked(approvalProblem).mockResolvedValue(null);
    mountCard({ expires_at: "2026-11-01T10:00:30+00:00" });
    await act(async () => {
      await Promise.resolve();
    });
    expect(boton("Enviar").disabled).toBe(false);

    act(() => {
      vi.advanceTimersByTime(31_000);
    });

    expect(screen.getByText(/El correo se venció/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Enviar" })).toBeNull();
    expect(approvalProblem).toHaveBeenCalledTimes(1);
  });
});

describe("BotMailProposal: la clave de aprobación se mira de nuevo", () => {
  const SIN_CLAVE = "No pude crear la clave de aprobación: mirá el log del host.";

  // Las respuestas en cola de este bloque no se pueden filtrar a los tests de abajo.
  afterEach(() => {
    vi.mocked(approvalProblem).mockReset();
  });

  it("Volver a leer vuelve a mirar la clave: si ya no está lista, Enviar queda apagado y lo dice", async () => {
    vi.mocked(approvalProblem).mockResolvedValueOnce(null).mockResolvedValueOnce(SIN_CLAVE);
    const onApprove = vi.fn(async () => ({ error: CONEXION_CORTADA, reintentable: false }));
    render(
      <BotMailProposal proposal={propuesta()} onApprove={onApprove} onDiscard={vi.fn(async () => null)} onRefresh={vi.fn(async () => true)} />,
    );
    await waitFor(() => expect(boton("Enviar").disabled).toBe(false));
    fireEvent.click(boton("Enviar"));
    expect(await screen.findByText(CONEXION_CORTADA)).toBeTruthy();

    fireEvent.click(boton("Volver a leer"));

    expect(await screen.findByText(SIN_CLAVE)).toBeTruthy();
    expect(boton("Enviar").disabled).toBe(true);
    expect(approvalProblem).toHaveBeenCalledTimes(2);
  });

  it("al volver a la ventana se mira la clave otra vez: si ya está, Enviar se habilita", async () => {
    vi.mocked(approvalProblem)
      .mockResolvedValueOnce("No pude crear la clave de aprobación: mirá el log del host.")
      .mockResolvedValueOnce(null);
    mountCard();
    expect(await screen.findByText("No pude crear la clave de aprobación: mirá el log del host.")).toBeTruthy();

    act(() => {
      window.dispatchEvent(new Event("focus"));
    });

    await waitFor(() => expect(boton("Enviar").disabled).toBe(false));
    expect(approvalProblem).toHaveBeenCalledTimes(2);
  });
});

describe("BotMailProposal: Descartar", () => {
  it("descarta la propuesta pendiente", async () => {
    const { onDiscard } = await enviarListo();
    fireEvent.click(boton("Descartar"));
    expect(onDiscard).toHaveBeenCalledWith(expect.objectContaining({ id: "prop_1" }));
  });
});

describe("BotMailProposal: cada estado tiene su texto", () => {
  it.each([
    ["done", "Enviado."],
    ["failed", "No se envió."],
    ["outcome_unknown", "No sé si salió. Mirá Enviados antes de pedirlo de nuevo."],
    ["expired", "El correo se venció: ya no se puede aprobar. Pedile al bot que lo proponga de nuevo."],
    ["executing", "Enviando…"],
  ] as const)("%s dice: %s", async (status, texto) => {
    vi.mocked(approvalProblem).mockResolvedValue(null);
    mountCard({ status });
    expect(await screen.findByText(texto)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Enviar" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Descartar" })).toBeNull();
  });

  it("el motivo del host se muestra cuando falló o no se sabe si salió", async () => {
    mountCard({ status: "failed", detail: "Gmail no dejó hacer eso con esta cuenta: puede faltar un permiso." });
    expect(await screen.findByText("Gmail no dejó hacer eso con esta cuenta: puede faltar un permiso.")).toBeTruthy();
  });

  it("descartado queda en una línea compacta, sin botones", async () => {
    vi.mocked(approvalProblem).mockResolvedValue(null);
    mountCard({ status: "discarded" });
    expect(await screen.findByText("Descartado.")).toBeTruthy();
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("toma el estado que devuelve el host: pendiente, después enviado", async () => {
    vi.mocked(approvalProblem).mockResolvedValue(null);
    const { rerender, onApprove, onDiscard, onRefresh } = mountCard();
    await waitFor(() => expect(boton("Enviar").disabled).toBe(false));
    rerender(
      <BotMailProposal proposal={propuesta({ status: "done" })} onApprove={onApprove} onDiscard={onDiscard} onRefresh={onRefresh} />,
    );
    expect(await screen.findByText("Enviado.")).toBeTruthy();
  });
});

describe("BotMailProposal: tras un corte de red", () => {
  /** Un corte al aprobar: la relectura no confirmó nada, así que Enviar queda apagado. */
  async function conCorte(onRefresh = vi.fn(async () => false)) {
    vi.mocked(approvalProblem).mockResolvedValue(null);
    const onApprove = vi.fn(async () => ({ error: CONEXION_CORTADA, reintentable: false }));
    const onDiscard = vi.fn(async () => null);
    const view = render(
      <BotMailProposal proposal={propuesta()} onApprove={onApprove} onDiscard={onDiscard} onRefresh={onRefresh} />,
    );
    await waitFor(() => expect(boton("Enviar").disabled).toBe(false));
    fireEvent.click(boton("Enviar"));
    expect(await screen.findByText(CONEXION_CORTADA)).toBeTruthy();
    return { ...view, onApprove, onDiscard, onRefresh };
  }

  it("Enviar queda apagado, Descartar sigue disponible y aparece Volver a leer", async () => {
    await conCorte();
    expect(boton("Enviar").disabled).toBe(true);
    expect(boton("Descartar").disabled).toBe(false);
    expect(boton("Volver a leer")).toBeTruthy();
  });

  it("Descartar funciona aunque la aprobación haya quedado sin confirmar", async () => {
    const { onDiscard } = await conCorte();
    fireEvent.click(boton("Descartar"));
    expect(onDiscard).toHaveBeenCalledWith(expect.objectContaining({ id: "prop_1" }));
  });

  it("Volver a leer con la lectura caída deja todo como estaba y lo dice", async () => {
    const onRefresh = vi.fn(async () => false);
    await conCorte(onRefresh);
    fireEvent.click(boton("Volver a leer"));
    expect(await screen.findByText("No se pudo leer. Probá de nuevo.")).toBeTruthy();
    expect(onRefresh).toHaveBeenCalledWith(expect.objectContaining({ id: "prop_1" }));
    expect(boton("Enviar").disabled).toBe(true);
    expect(screen.getByText(CONEXION_CORTADA)).toBeTruthy();
  });

  it("si la lectura falla y luego anda y dice que salió: el aviso desaparece y queda Enviado", async () => {
    const onRefresh = vi.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    const { rerender, onApprove, onDiscard } = await conCorte(onRefresh);
    fireEvent.click(boton("Volver a leer"));
    expect(await screen.findByText("No se pudo leer. Probá de nuevo.")).toBeTruthy();

    fireEvent.click(boton("Volver a leer"));
    await waitFor(() => expect(onRefresh).toHaveBeenCalledTimes(2));
    rerender(
      <BotMailProposal proposal={propuesta({ status: "done" })} onApprove={onApprove} onDiscard={onDiscard} onRefresh={onRefresh} />,
    );

    expect(await screen.findByText("Enviado.")).toBeTruthy();
    expect(screen.queryByText(CONEXION_CORTADA)).toBeNull();
    expect(screen.queryByText("No se pudo leer. Probá de nuevo.")).toBeNull();
  });

  it("si la lectura vuelve pendiente, Enviar vuelve a poder usarse y el aviso se va", async () => {
    const onRefresh = vi.fn(async () => true);
    const { rerender, onApprove, onDiscard } = await conCorte(onRefresh);
    fireEvent.click(boton("Volver a leer"));
    await waitFor(() => expect(onRefresh).toHaveBeenCalledTimes(1));
    rerender(
      <BotMailProposal proposal={propuesta()} onApprove={onApprove} onDiscard={onDiscard} onRefresh={onRefresh} />,
    );

    await waitFor(() => expect(boton("Enviar").disabled).toBe(false));
    expect(screen.queryByText(CONEXION_CORTADA)).toBeNull();
  });

  it("un aprobar que rechaza no deja Enviar apagado: se muestra el error y se puede reintentar", async () => {
    vi.mocked(approvalProblem).mockResolvedValue(null);
    const onApprove = vi.fn(async () => {
      throw new Error("el host no contestó");
    });
    render(
      <BotMailProposal proposal={propuesta()} onApprove={onApprove} onDiscard={vi.fn()} onRefresh={vi.fn(async () => true)} />,
    );
    await waitFor(() => expect(boton("Enviar").disabled).toBe(false));
    fireEvent.click(boton("Enviar"));

    expect(await screen.findByText("el host no contestó")).toBeTruthy();
    expect(boton("Enviar").disabled).toBe(false);
  });
});
