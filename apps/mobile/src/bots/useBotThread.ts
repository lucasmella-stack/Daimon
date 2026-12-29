import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { BotConnectionError, BotThreadNotFound, replyOrder, type BotMessage, type BotTurnEvent, type MailProposal } from "@daimon/core";

import { followTurn, NEW_TRACE, traceTurn, wasCut } from "../daimon/followTurn";
import { useBots } from "./BotsProvider";
import { botsClient } from "./client";
import { repeat } from "../daimon/repeat";

/** Cada cuánto se vuelve a mirar un hilo que el host dice que sigue contestando. */
const BUSY_POLL_MS = 2000;
/** Con la charla abierta y quieta, cada cuánto se mira si el bot dijo algo solo (el reloj, pieza 4). */
const IDLE_POLL_MS = 15_000;

/** Lo que devuelve aprobar un correo: qué decir a la persona, y si Enviar puede volver a usarse. */
export interface ProposalOutcome {
  error: string | null;
  reintentable: boolean;
}

/** Se cortó la conexión al aprobar: no se sabe si el correo salió. La relectura dice el estado real. */
const CONEXION_CORTADA = "Se cortó la conexión y no sé si salió. Mirá Enviados antes de pedirlo de nuevo.";
/** Se cortó la conexión al descartar. */
const DESCARTE_CORTADO = "Se cortó la conexión y no pude descartarlo. Probá de nuevo.";

export interface BotThread {
  /** La charla, sin los turnos fallidos que ya se reintentaron. */
  messages: BotMessage[];
  loading: boolean;
  /** El hilo ya no existe en el host. */
  missing: boolean;
  /** Lo que el bot va escribiendo en el turno en curso. */
  streaming: string;
  busy: boolean;
  /** La herramienta que está usando ahora, si alguna. */
  step: string | null;
  turnError: string | null;
  /** El último turno falló o quedó sin respuesta, y se puede volver a correr. */
  canRetry: boolean;
  /** Los correos que el bot propuso en este hilo (de todos los estados), tal como los da el host. */
  proposals: MailProposal[];
  /** Aprueba un correo propuesto (sólo en desarrollo, ver `APPROVE_FROM_DEV`). */
  approveProposal: (proposal: MailProposal) => Promise<ProposalOutcome>;
  /** Descarta un correo propuesto. Devuelve el motivo si no se pudo, o `null`. */
  discardProposal: (proposal: MailProposal) => Promise<string | null>;
  /**
   * Manda lo escrito, y la foto si hay (un data URL). Devuelve la respuesta del bot
   * (la charla por voz la dice en voz alta), o `null` si el turno no la tuvo.
   */
  send: (text: string, image?: string | null) => Promise<{ sent: boolean; reply: BotMessage | null }>;
  retry: () => Promise<void>;
}

/** Los correos del hilo que se muestran: los de `threadId`, nunca los de otro hilo que se vio antes. */
interface ProposalState {
  thread: string;
  list: MailProposal[];
}

function appendOnce(messages: BotMessage[], message: BotMessage): BotMessage[] {
  return messages.some((existing) => existing.id === message.id) ? messages : [...messages, message];
}

/**
 * La charla de un hilo mientras su pantalla está abierta.
 *
 * Es la misma lógica que el escritorio (`apps/shell/src/hooks/useBots.ts`), más
 * simple porque acá cada hilo tiene su pantalla: al salir se desmonta. El turno
 * sigue corriendo en el host; al volver a entrar se relee la charla.
 */
export function useBotThread(threadId: string): BotThread {
  const { applyBot, applyDraft, refresh } = useBots();
  const [messages, setMessages] = useState<BotMessage[]>([]);
  const [loading, setLoading] = useState(true);
  const [missing, setMissing] = useState(false);
  const [sending, setSending] = useState(false);
  /** El host dice que el hilo contesta un turno que esta pantalla no lanzó. */
  const [remoteBusy, setRemoteBusy] = useState(false);
  const [streaming, setStreaming] = useState("");
  const [step, setStep] = useState<string | null>(null);
  const [turnError, setTurnError] = useState<string | null>(null);
  const [proposalState, setProposalState] = useState<ProposalState>({ thread: "", list: [] });

  const alive = useRef(true);
  const sendingRef = useRef(false);
  // Una lectura vieja de la charla no pisa a otra más nueva, y la que salió antes de un
  // envío (o de cambiar de hilo) se descarta: volvería con la charla de antes.
  const [readOrder] = useState(replyOrder);
  // Lo mismo para los correos: como en el escritorio, sólo la lectura más nueva escribe.
  const proposalSeq = useRef(0);
  // Si el host decía que el hilo estaba ocupado en la lectura anterior: al terminar se relee los correos.
  const wasBusy = useRef(false);

  /**
   * Los correos propuestos del hilo. Un fallo no tira nada: lo que se veía queda hasta la próxima lectura.
   * Devuelve la lista leída, o `null` si la lectura falló.
   */
  const loadProposals = useCallback(async (): Promise<MailProposal[] | null> => {
    const seq = ++proposalSeq.current;
    try {
      // También las acciones MCP, como el escritorio: se ven y se descartan desde acá; aprobarlas, en la PC.
      const list = await botsClient.fetchProposals(threadId, true);
      if (seq === proposalSeq.current && alive.current) setProposalState({ thread: threadId, list });
      return list;
    } catch (cause) {
      console.warn("Daimon: no se pudieron leer las propuestas de correo:", cause);
      return null;
    }
  }, [threadId]);

  const replaceProposal = useCallback(
    (next: MailProposal) =>
      setProposalState((current) =>
        current.thread === threadId
          ? { thread: threadId, list: current.list.map((p) => (p.id === next.id ? next : p)) }
          : current,
      ),
    [threadId],
  );

  const load = useCallback(async () => {
    const turn = readOrder.start();
    const current = () => alive.current && readOrder.accept(turn);
    try {
      const result = await botsClient.fetchMessages(threadId);
      if (!current()) return;
      setMessages(result.messages);
      setRemoteBusy(result.busy);
      // Un turno que terminó sin esta pantalla (se lanzó desde el escritorio): sus correos recién salen ahora.
      if (wasBusy.current && !result.busy) void loadProposals();
      wasBusy.current = result.busy;
    } catch (error) {
      if (!current()) return;
      // Un 404 dice que el hilo ya no está; cualquier otro fallo es un corte y se
      // deja lo que había en pantalla.
      if (error instanceof BotThreadNotFound) setMissing(true);
    } finally {
      if (current()) setLoading(false);
    }
  }, [threadId, loadProposals, readOrder]);

  // Al abrir el hilo (y al cambiar de hilo) se leen la charla y sus correos.
  useEffect(() => {
    alive.current = true;
    readOrder.discardPending();
    void load();
    void loadProposals();
    return () => {
      alive.current = false;
    };
  }, [load, loadProposals, readOrder]);

  useEffect(() => {
    if (sending) return;
    return repeat(load, remoteBusy ? BUSY_POLL_MS : IDLE_POLL_MS);
  }, [remoteBusy, sending, load]);

  const apply = useCallback(
    (event: BotTurnEvent) => {
      if (event.type === "draft") applyDraft(event.draft);
      if (event.type === "bot") applyBot(event.bot);
      // Un correo propuesto: se relee la lista del hilo (la propuesta trae su huella, que sólo el host da bien).
      if (event.type === "proposal") void loadProposals();
      if (!alive.current) return;
      switch (event.type) {
        case "user":
          setMessages((current) => appendOnce(current, event.message));
          break;
        case "delta":
          setStreaming((current) => current + event.text);
          break;
        case "step":
          // Lo dicho antes de usar la herramienta era un preámbulo, no la respuesta.
          setStreaming("");
          setStep(event.tool);
          break;
        case "done":
          setMessages((current) => appendOnce(current, event.message));
          setStreaming("");
          setStep(null);
          break;
        case "error":
          if (event.message) setMessages((current) => appendOnce(current, event.message!));
          else setTurnError(event.error ?? "El turno falló");
          setStreaming("");
          setStep(null);
          break;
        default:
          break;
      }
    },
    [applyBot, applyDraft, loadProposals],
  );

  const runTurn = useCallback(
    async (text: string | null, image?: string): Promise<{ sent: boolean; reply: BotMessage | null }> => {
      if (sendingRef.current) return { sent: false, reply: null };
      sendingRef.current = true;
      setSending(true);
      readOrder.discardPending(); // una lectura en vuelo es de antes de este turno
      setLoading(false);
      setTurnError(null);
      setStreaming("");
      setStep(null);
      if (text === null) {
        // Sólo el fallo que se reintenta deja de mostrarse.
        setMessages((current) => {
          const last = current[current.length - 1];
          return last?.status === "failed" ? current.slice(0, -1) : current;
        });
      }
      let reply: BotMessage | null = null;
      let trace = NEW_TRACE;
      try {
        try {
          await botsClient.sendTurn(
            threadId,
            text,
            (event) => {
              trace = traceTurn(trace, { type: event.type, message: "message" in event ? event.message : undefined });
              if (event.type === "done" && event.message) reply = event.message;
              apply(event);
            },
            image ? { image } : undefined,
          );
        } catch (error) {
          if (!wasCut(trace)) throw error;
        }
        if (wasCut(trace)) {
          // Se cortó con el pedido ya guardado: el bot sigue contestando en la PC y se relee hasta que termine.
          setStreaming("");
          const result = await followTurn({
            askedId: trace.askedId,
            read: () => botsClient.fetchMessages(threadId),
            live: () => alive.current,
          });
          reply = result?.reply ?? null;
        }
      } catch (error) {
        if (alive.current) setTurnError(error instanceof Error ? error.message : String(error));
      } finally {
        sendingRef.current = false;
        if (alive.current) {
          setSending(false);
          setStreaming("");
          setStep(null);
          // El host es el dueño de la charla: al cerrar el turno se relee la charla y sus correos.
          void load();
          void loadProposals();
        }
        void refresh();
      }
      return { sent: trace.askedId !== null, reply };
    },
    [apply, load, loadProposals, readOrder, refresh, threadId],
  );

  const approveProposal = useCallback(
    async (proposal: MailProposal): Promise<ProposalOutcome> => {
      try {
        // Sin clave: en desarrollo la cabecera la pone Metro (ver `metro.config.js`).
        const next = await botsClient.approveProposal(threadId, proposal.id, proposal.payload_hash);
        replaceProposal(next);
        // Lo que salió (o no) queda como nota en la charla: se relee para mostrarla.
        void load();
        return { error: null, reintentable: true };
      } catch (error) {
        if (error instanceof BotConnectionError) {
          // Un corte no dice si salió: se relee, y Enviar sólo vuelve si la lectura lo confirma pendiente.
          const lista = await loadProposals();
          const sigue = lista?.some((p) => p.id === proposal.id && p.status === "pending") ?? false;
          return { error: CONEXION_CORTADA, reintentable: sigue };
        }
        // Un 403/409 puede venir de una propuesta que ya cambió: se relee para mostrar su estado real.
        void loadProposals();
        return { error: error instanceof Error ? error.message : String(error), reintentable: true };
      }
    },
    [load, loadProposals, replaceProposal, threadId],
  );

  const discardProposal = useCallback(
    async (proposal: MailProposal): Promise<string | null> => {
      try {
        replaceProposal(await botsClient.discardProposal(threadId, proposal.id));
        return null;
      } catch (error) {
        const lista = await loadProposals();
        if (error instanceof BotConnectionError) {
          // Un corte no dice si se descartó: si la lectura dice que ya no está pendiente, la tarjeta lo muestra.
          const sigue = lista === null || lista.some((p) => p.id === proposal.id && p.status === "pending");
          return sigue ? DESCARTE_CORTADO : null;
        }
        return error instanceof Error ? error.message : String(error);
      }
    },
    [loadProposals, replaceProposal, threadId],
  );

  const visible = useMemo(() => messages.filter((message) => message.status !== "retried"), [messages]);
  // Un hilo recién abierto no muestra los correos del anterior hasta que llegue su lista.
  const proposals = proposalState.thread === threadId ? proposalState.list : [];
  const busy = sending || remoteBusy;
  const canRetry = useMemo(() => {
    if (busy) return false;
    const turns = visible.filter((message) => message.role !== "event");
    const last = turns[turns.length - 1];
    return Boolean(last) && (last!.role === "user" || last!.status === "failed");
  }, [busy, visible]);

  return {
    messages: visible,
    loading,
    missing,
    streaming,
    busy,
    step,
    turnError,
    canRetry,
    proposals,
    approveProposal,
    discardProposal,
    send: useCallback(
      async (text: string, image?: string | null) => {
        const clean = text.trim();
        return clean || image ? runTurn(clean, image ?? undefined) : { sent: false, reply: null };
      },
      [runTurn],
    ),
    retry: useCallback(async () => {
      await runTurn(null);
    }, [runTurn]),
  };
}
