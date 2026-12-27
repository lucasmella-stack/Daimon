import { useCallback, useEffect, useRef, useState } from "react";
import {
  isBadProposalStatus,
  MAX_TIMER_MS,
  proposalArgs,
  proposalDate,
  proposalReadText,
  proposalStatusText,
  proposalTitle,
  shownProposalStatus,
} from "@daimon/core";

import { approvalProblem } from "../../app/approvalSecret";
import { APROBACION_EN_LA_MAQUINA, type ApproveOutcome } from "../../app/approvalText";
import type { MailProposal, MailProposalStatus } from "../../app/botsApi";
import { getBackendHost } from "../../app/remote";
import { Button } from "../ui/panel";
import { messageOf } from "../../app/errorText";

/**
 * El correo que un bot propuso, para que la persona lo mire y decida. Muestra lo que el host guardó (ni más
 * ni menos): quién lo manda, a quién, el asunto, el cuerpo entero y el vencimiento. Enviar aprueba con la
 * propuesta que se ve; el host sólo manda si la huella coincide.
 *
 * Va en el flujo de la charla, separada por líneas (no es una tarjeta dentro de otra).
 */
export function BotMailProposal({
  proposal,
  onApprove,
  onDiscard,
  onRefresh,
}: {
  proposal: MailProposal;
  onApprove: (proposal: MailProposal) => Promise<ApproveOutcome>;
  onDiscard: (proposal: MailProposal) => Promise<string | null>;
  /** Vuelve a leer la propuesta. `false` si la lectura falló. */
  onRefresh: (proposal: MailProposal) => Promise<boolean>;
}) {
  // La hora que manda para saber si venció: un temporizador la mueve al llegar el vencimiento.
  const [ahora, setAhora] = useState(() => Date.now());
  const status: MailProposalStatus = shownProposalStatus(proposal, ahora);
  const { gate, recheck } = useApprovalGate(status === "pending");
  const [sending, setSending] = useState(false);
  const [descartando, setDescartando] = useState(false);
  // Un corte al aprobar que la relectura no confirmó: Enviar queda apagado hasta una lectura fresca.
  const [atascada, setAtascada] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [avisoLectura, setAvisoLectura] = useState<string | null>(null);
  // Un segundo toque antes de que el render apague el botón no manda otro pedido.
  const sendingRef = useRef(false);
  const descartandoRef = useRef(false);
  const atascadaRef = useRef(false);
  // La última propuesta que se vio: el efecto de abajo reacciona sólo a una propuesta nueva.
  const ultimaVista = useRef(proposal);

  // Al llegar el vencimiento, la tarjeta pasa a vencida sola: no hace falta volver a pedir la propuesta.
  useEffect(() => {
    if (proposal.status !== "pending" || !proposal.expires_at) return;
    const espera = Date.parse(proposal.expires_at) - Date.now();
    if (Number.isNaN(espera) || espera <= 0) return;
    const timer = window.setTimeout(() => setAhora(Date.now()), Math.min(espera, MAX_TIMER_MS));
    return () => window.clearTimeout(timer);
  }, [proposal.status, proposal.expires_at, ahora]);

  // Una lectura fresca de la propuesta desbloquea una tarjeta atascada: si dice pendiente, Enviar vuelve;
  // si dice otra cosa, el estado final reemplaza el aviso. El aviso de corte deja de tener sentido.
  useEffect(() => {
    if (ultimaVista.current === proposal) return;
    ultimaVista.current = proposal;
    if (!atascadaRef.current) return;
    atascadaRef.current = false;
    sendingRef.current = false;
    setAtascada(false);
    setSending(false);
    setError(null);
    setAvisoLectura(null);
  }, [proposal]);

  const enviar = () => {
    if (sendingRef.current) return;
    sendingRef.current = true;
    setSending(true);
    setError(null);
    void onApprove(proposal)
      .then(
        (resultado) => {
          if (resultado.error) setError(resultado.error);
          return resultado.reintentable;
        },
        (failure: unknown) => {
          // Un aprobar que rechaza no deja el botón apagado: se muestra el error y se puede reintentar.
          setError(messageOf(failure));
          return true;
        },
      )
      .then((libre) => {
        if (libre) {
          sendingRef.current = false;
          setSending(false);
        } else {
          atascadaRef.current = true;
          setAtascada(true);
        }
      });
  };

  const descartar = () => {
    if (descartandoRef.current) return;
    descartandoRef.current = true;
    setDescartando(true);
    setError(null);
    void onDiscard(proposal)
      .then(
        (motivo) => {
          if (motivo) setError(motivo);
        },
        (failure: unknown) => {
          setError(messageOf(failure));
        },
      )
      .finally(() => {
        descartandoRef.current = false;
        setDescartando(false);
      });
  };

  const volverALeer = () => {
    setAvisoLectura(null);
    // La clave pudo cambiar mientras tanto (o nunca haber estado): se mira de nuevo junto con la propuesta.
    recheck();
    void onRefresh(proposal).then((ok) => {
      if (!ok) setAvisoLectura("No se pudo leer. Probá de nuevo.");
    });
  };

  const esMcp = proposal.kind === "mcp";
  const nombre = esMcp ? `${proposal.tool} en ${proposal.server_label}` : `Correo a ${proposal.to}`;

  if (status === "discarded") {
    return (
      <section aria-label={nombre} className="border-y border-edge py-2 [section+&]:border-t-0">
        <p className="text-xs text-ink-faint">{proposalStatusText(proposal, "discarded")}</p>
        {proposal.detail && <p className="text-xs text-ink-faint">{proposal.detail}</p>}
      </section>
    );
  }

  const pendiente = status === "pending";

  return (
    <section aria-label={esMcp ? `Acción propuesta: ${nombre}` : `Correo propuesto a ${proposal.to}`} className="space-y-3 border-y border-edge py-3 [section+&]:border-t-0">
      {esMcp ? (
        <McpContenido proposal={proposal} />
      ) : (
        <>
          <div>
            <p className="text-2xs uppercase tracking-wide text-ink-faint">{proposalTitle(proposal)}</p>
            <p data-testid="propuesta-para" className="mt-0.5 break-all text-base font-medium text-ink">
              {proposal.to}
            </p>
          </div>

          <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-xs">
            <dt className="text-ink-faint">Desde</dt>
            <dd className="break-all text-ink-muted">{proposal.account}</dd>
            {proposal.cc.length > 0 && (
              <>
                <dt className="text-ink-faint">Cc</dt>
                <dd className="break-all text-ink-muted">{proposal.cc.join(", ")}</dd>
              </>
            )}
            <dt className="text-ink-faint">Asunto</dt>
            <dd className="break-words text-ink">{proposal.subject}</dd>
          </dl>

          {/* El cuerpo entero, con desplazamiento: nada se corta sin que la persona lo vea. */}
          <pre
            data-testid="propuesta-cuerpo"
            className="max-h-72 overflow-y-auto whitespace-pre-wrap break-words border-l border-edge pl-3 font-body text-sm leading-6 text-ink"
          >
            {proposal.body}
          </pre>
        </>
      )}

      {pendiente && proposal.expires_at && <p className="text-xs text-ink-faint">Vence el {proposalDate(proposal.expires_at)}</p>}

      {pendiente && (
        <div className="space-y-2">
          <div className="flex flex-wrap items-center gap-2">
            <Button variant="primary" disabled={gate.state !== "ready" || sending} onClick={enviar}>
              {esMcp ? "Aprobar" : "Enviar"}
            </Button>
            <Button variant="ghost" disabled={descartando} onClick={descartar}>
              Descartar
            </Button>
            {atascada && (
              <Button variant="ghost" onClick={volverALeer}>
                Volver a leer
              </Button>
            )}
          </div>
          {gate.state === "blocked" && <p className="text-xs text-ink-faint">{gate.reason}</p>}
          {error && (
            <p role="alert" className="text-xs text-rose-300">
              {error}
            </p>
          )}
          {avisoLectura && <p className="text-xs text-rose-300">{avisoLectura}</p>}
        </div>
      )}

      {status !== "pending" && (
        <p
          role="status"
          className={`text-xs ${isBadProposalStatus(status) ? "text-rose-300" : "text-ink-muted"}`}
        >
          {proposalStatusText(proposal, status)}
        </p>
      )}
      {esMcp && proposal.result && (
        <pre
          data-testid="propuesta-resultado"
          className="max-h-48 overflow-y-auto whitespace-pre-wrap break-words border-l border-edge pl-3 font-mono text-xs text-ink-muted"
        >
          {proposal.result}
        </pre>
      )}
      {(status === "failed" || status === "outcome_unknown") && proposal.detail && (
        <p className="text-xs text-ink-faint">{proposal.detail}</p>
      )}
      {status === "failed" && !proposal.detail && <p className="text-xs text-ink-faint">El motivo quedó en la charla.</p>}
    </section>
  );
}

/** Lo que el bot quiere hacer en un servicio MCP: qué herramienta, dónde, y con qué argumentos (enteros). */
function McpContenido({ proposal }: { proposal: MailProposal }) {
  return (
    <>
      <div>
        <p className="text-2xs uppercase tracking-wide text-ink-faint">{proposalTitle(proposal)}</p>
        <p data-testid="propuesta-herramienta" className="mt-0.5 break-all text-base font-medium text-ink">
          {proposal.tool}
        </p>
        {proposal.tool_description && <p className="mt-1 text-xs text-ink-muted">{proposal.tool_description}</p>}
        {/* Dónde dejarla correr sola, a la vista antes de decidir. */}
        {proposalReadText(proposal) && (
          <p data-testid="propuesta-lectura" className="mt-2 text-xs text-ink-soft">
            {proposalReadText(proposal)}
          </p>
        )}
      </div>
      <pre
        data-testid="propuesta-argumentos"
        className="max-h-72 overflow-y-auto whitespace-pre-wrap break-words border-l border-edge pl-3 font-mono text-xs leading-5 text-ink"
      >
        {proposalArgs(proposal)}
      </pre>
    </>
  );
}

type Gate = { state: "checking" } | { state: "ready" } | { state: "blocked"; reason: string };

/**
 * Si esta ventana puede aprobar. Sólo se pregunta para las propuestas pendientes, y la respuesta es un
 * sí o un motivo: la clave no pasa por acá (la lee `approvalSecret` en el momento de aprobar).
 */
function useApprovalGate(enabled: boolean): { gate: Gate; recheck: () => void } {
  const [gate, setGate] = useState<Gate>({ state: "checking" });
  // Cada vez que sube, se vuelve a preguntar: al montar, al volver a la ventana y al pedir "Volver a leer".
  const [consultas, setConsultas] = useState(0);
  useEffect(() => {
    if (!enabled) return;
    // Con la charla de otra máquina, la clave que hace falta está en esa máquina: acá no se aprueba.
    if (getBackendHost() !== "") {
      setGate({ state: "blocked", reason: APROBACION_EN_LA_MAQUINA });
      return;
    }
    let alive = true;
    approvalProblem().then(
      (problema) => {
        if (alive) setGate(problema === null ? { state: "ready" } : { state: "blocked", reason: problema });
      },
      (error: unknown) => {
        if (alive) setGate({ state: "blocked", reason: messageOf(error) });
      },
    );
    return () => {
      alive = false;
    };
  }, [enabled, consultas]);
  useEffect(() => {
    if (!enabled) return;
    const alVolverALaVentana = () => setConsultas((n) => n + 1);
    window.addEventListener("focus", alVolverALaVentana);
    return () => window.removeEventListener("focus", alVolverALaVentana);
  }, [enabled]);
  const recheck = useCallback(() => setConsultas((n) => n + 1), []);
  return { gate, recheck };
}
