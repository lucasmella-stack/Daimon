import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { replyOrder, savedSetting } from "@daimon/core";

import {
  approveBotProposal,
  archiveBot,
  deleteBot,
  BotConnectionError,
  BotThreadNotFound,
  confirmBotDraft,
  CREATOR_THREAD,
  discardBotDraft,
  discardBotProposal,
  fetchBotMessages,
  fetchBotModels,
  fetchBotProposals,
  fetchBots,
  fetchBotsModel,
  markBotRead,
  restoreBot,
  saveBotsSettings,
  sendBotTurn,
  updateBot as patchBot,
  type Bot,
  type BotChanges,
  type BotDraft,
  type BotModelCatalog,
  type BotsSettings,
  type BotMessage,
  type BotsListing,
  type BotTurnEvent,
  type MailProposal,
} from "../app/botsApi";
import { approvalSecret } from "../app/approvalSecret";
import { APROBACION_EN_LA_MAQUINA, CONEXION_CORTADA, type ApproveOutcome } from "../app/approvalText";
import { getBackendHost } from "../app/remote";
import { logger } from "../app/logger";
import { loadFromStorage, saveToStorage } from "../app/storage";
import { messageOf } from "../app/errorText";

const THREAD_KEY = "daimon.bots.thread";
/** Cada cuánto se vuelve a mirar un hilo que el host dice que sigue contestando. */
const BUSY_POLL_MS = 2000;
/** Cuánto espera una fila que el host rechazó antes de volver a probar, si nada la liberó antes. */
const HELD_RETRY_MS = 5000;
/** Cada cuánto se relee la lista: lo que un bot dijo solo aparece como nuevo. */
const LIST_POLL_MS = 30_000;

export interface BotsApi {
  /** `null` mientras carga; `false` si el host no respondió (apagado o sin bots). */
  available: boolean | null;
  listError: string | null;
  /** Los bots en uso, el de actividad más reciente primero. */
  bots: Bot[];
  archived: Bot[];
  /** Fichas que Daimon propuso y esperan confirmación. */
  drafts: BotDraft[];
  creator: BotsListing["creator"] | null;
  /** Un id de bot o `CREATOR_THREAD`. */
  activeThread: string;
  /** El bot del hilo activo; `null` en el del creador. */
  activeBot: Bot | null;
  selectThread: (threadId: string) => void;
  /** La charla del hilo activo, sin los turnos fallidos que ya se reintentaron. */
  messages: BotMessage[];
  loadingMessages: boolean;
  /** Los correos que el bot propuso en este hilo. Viven aparte de la charla: releerla no los borra. */
  proposals: MailProposal[];
  /**
   * Aprueba un correo propuesto, en el hilo que es suyo (`proposal.thread_id`). La clave sólo viaja en ese
   * pedido. El resultado dice qué mostrar y si Enviar puede volver a usarse.
   */
  approveProposal: (proposal: MailProposal) => Promise<ApproveOutcome>;
  /** Descarta un correo propuesto, en su hilo. Devuelve el motivo si el host no lo dejó. */
  discardProposal: (proposal: MailProposal) => Promise<string | null>;
  /** Vuelve a leer las propuestas del hilo. `false` si la lectura falló (la lista queda como estaba). */
  refreshProposals: (proposal: MailProposal) => Promise<boolean>;
  /** Lo que el bot va escribiendo en el turno en curso. */
  streaming: string;
  /** La respuesta que terminó de llegar con el hilo a la vista: la charla la escribe de a poco. */
  freshReplyId: string | null;
  busy: boolean;
  /** La herramienta que está usando ahora, si alguna. */
  step: string | null;
  /**
   * El último pedido del bot del hilo activo de que tomes el control de su computadora, en este
   * turno: la charla abre su computadora. `null` si no pidió nada.
   */
  computerRequest: { request: string; at: number } | null;
  turnError: string | null;
  /** El último turno falló o quedó sin respuesta, y se puede volver a correr. */
  canRetry: boolean;
  /**
   * Manda un mensaje al hilo activo y devuelve lo que el bot contestó ("" si no contestó).
   * Con el bot ocupado no se pierde: queda en `queued` y sale cuando termine. Lo que sale junto
   * tiene una sola respuesta, y la devuelve el último envío; los demás (y lo que se quitó de la
   * fila) devuelven `null`: no hay nada que decir de ellos.
   */
  /**
   * Con `image` (data URL png, jpeg o webp) la foto viaja con el mensaje. Una foto no espera en
   * fila: si el bot está contestando, no se manda y queda el motivo en `turnError`.
   */
  send: (text: string, image?: string) => Promise<string | null>;
  /** Lo escrito mientras el bot contestaba, en orden: sale todo junto en el próximo turno. */
  queued: string[];
  /** Saca un mensaje de la fila antes de que salga. */
  unqueue: (index: number) => void;
  retry: () => Promise<void>;
  confirmDraft: (draftId: string) => Promise<void>;
  discardDraft: (draftId: string) => Promise<void>;
  archive: (botId: string) => Promise<void>;
  restore: (botId: string) => Promise<void>;
  /** Borra un bot para siempre. Devuelve el motivo si el host no lo dejó (está contestando, tiene computadora). */
  remove: (botId: string) => Promise<string | null>;
  refresh: () => Promise<void>;
  /** Relee la charla abierta: lo que el bot dijo solo (el reloj) aparece sin tocar nada. */
  reloadThread: () => Promise<void>;
  /** Marca leído un hilo: lo nuevo deja de serlo, acá y en el teléfono. */
  markRead: (threadId: string) => Promise<void>;
  /** Los modelos que se le pueden elegir a un bot; `null` hasta que el host contesta. */
  catalog: BotModelCatalog | null;
  /** Relee esa lista y el ajuste general: cambian en Cerebro y al conectar una nube. */
  refreshModels: () => void;
  /** El modelo y el esfuerzo generales: los de Mr. Bot Boss y con los que nace un bot. */
  settings: BotsSettings | null;
  setSettings: (next: BotsSettings) => Promise<void>;
  /** Cambia algo de un bot (modelo, esfuerzo, tope del día). Devuelve el motivo si el host no quiso. */
  updateBot: (botId: string, changes: BotChanges) => Promise<string | null>;
}

/** Un mensaje en fila y la promesa de `send` que espera su respuesta. */
interface Queued {
  text: string;
  resolve: (reply: string | null) => void;
}

/** Cómo terminó un turno: lo que contestó el bot y si el host llegó a tomarlo. */
interface TurnResult {
  reply: string;
  /** El host empezó el turno (mandó algún evento). Un 409 o un corte antes, no. */
  accepted: boolean;
}

function without(set: ReadonlySet<string>, item: string): ReadonlySet<string> {
  if (!set.has(item)) return set;
  const next = new Set(set);
  next.delete(item);
  return next;
}

function appendOnce(messages: BotMessage[], message: BotMessage): BotMessage[] {
  return messages.some((existing) => existing.id === message.id) ? messages : [...messages, message];
}

/**
 * Los bots del host y la charla del hilo abierto.
 *
 * El host es el dueño de todo: acá sólo vive lo que la pantalla necesita mientras
 * mira. Un turno sigue corriendo en el host aunque se cambie de hilo o se cierre
 * la app; al volver se relee la charla.
 */
export function useBots(): BotsApi {
  const [listing, setListing] = useState<BotsListing | null>(null);
  const [available, setAvailable] = useState<boolean | null>(null);
  const [listError, setListError] = useState<string | null>(null);
  const [activeThread, setActiveThread] = useState<string>(() => loadFromStorage<string>(THREAD_KEY, CREATOR_THREAD));
  const [messages, setMessages] = useState<BotMessage[]>([]);
  const [proposals, setProposals] = useState<MailProposal[]>([]);
  const [loadingMessages, setLoadingMessages] = useState(false);
  /** Los hilos con un turno que lanzó esta pantalla y todavía no terminó. */
  const [inFlight, setInFlight] = useState<ReadonlySet<string>>(() => new Set());
  // El mismo dato, legible al instante: dos Enter seguidos no esperan un render.
  const inFlightRef = useRef(new Set<string>());
  /** El host dice que el hilo activo está contestando un turno que no lanzamos nosotros. */
  const [remoteBusy, setRemoteBusy] = useState(false);
  const [streaming, setStreaming] = useState("");
  const [freshReply, setFreshReply] = useState<{ thread: string; id: string } | null>(null);
  const [step, setStep] = useState<string | null>(null);
  const [computerRequest, setComputerRequest] = useState<BotsApi["computerRequest"]>(null);
  const [turnError, setTurnError] = useState<string | null>(null);
  /** Por hilo: lo que la persona escribió mientras el bot contestaba, con quién espera su respuesta. */
  const [queues, setQueues] = useState<Readonly<Record<string, Queued[]>>>({});
  const queuesRef = useRef(queues);
  queuesRef.current = queues;
  /**
   * Hilos cuya fila el host rechazó (seguía ocupado, o se cortó): esperan a que una lectura de la
   * charla lo diga libre, o `HELD_RETRY_MS`, en vez de reintentar al instante. Un hilo que no se
   * mira no se relee: sin la espera con tope, quien aguarda su respuesta (la voz) no volvería nunca.
   */
  const [held, setHeld] = useState<ReadonlySet<string>>(() => new Set());

  // El hilo que se está mirando AHORA: los eventos de un turno lanzado en otro
  // hilo no tienen que pintarse acá.
  const threadRef = useRef(activeThread);
  threadRef.current = activeThread;
  // Al volver a un hilo, su última respuesta ya se leyó: no se escribe de nuevo.
  useEffect(() => {
    setFreshReply(null);
  }, [activeThread]);
  // Cuenta cada vez que se abre un hilo. Un turno recuerda con cuál arrancó: si
  // cambió, la persona se fue y volvió, y lo que siga llegando de su texto ya no
  // tiene principio en pantalla.
  const viewEpochRef = useRef(0);

  const refresh = useCallback(async () => {
    try {
      const next = await fetchBots();
      setListing(next);
      setAvailable(true);
      setListError(null);
    } catch (error) {
      // Un corte al refrescar no apaga lo que ya se estaba viendo: la barra
      // perdería el botón y la lista por un fallo de un segundo.
      setAvailable((current) => current === true);
      setListError(messageOf(error));
    }
  }, []);

  useEffect(() => {
    void refresh();
    const onFocus = () => void refresh();
    window.addEventListener("focus", onFocus);
    // Los bots hablan solos a su hora (pieza 4): la barra se entera sin esperar al foco.
    const timer = window.setInterval(() => void refresh(), LIST_POLL_MS);
    return () => {
      window.removeEventListener("focus", onFocus);
      window.clearInterval(timer);
    };
  }, [refresh]);

  // Una lectura vieja de la charla no pisa a otra más nueva, y la que salió antes de un
  // envío se descarta: volvería sin el mensaje recién mandado.
  const [readOrder] = useState(replyOrder);

  const loadMessages = useCallback(async (threadId: string) => {
    const turn = readOrder.start();
    const current = () => threadRef.current === threadId && readOrder.accept(turn);
    try {
      const result = await fetchBotMessages(threadId);
      if (!current()) return;
      setMessages(result.messages);
      setRemoteBusy(result.busy);
      if (!result.busy) setHeld((current) => without(current, threadId));
    } catch (error) {
      if (!current()) return;
      if (error instanceof BotThreadNotFound) {
        // El hilo guardado ya no existe en este host: se vuelve al creador.
        if (threadId !== CREATOR_THREAD) setActiveThread(CREATOR_THREAD);
        setMessages([]);
        setRemoteBusy(false);
      }
      // Cualquier otro fallo es un corte: se deja lo que había en pantalla. Si el
      // hilo estaba ocupado, el sondeo lo vuelve a intentar solo.
    } finally {
      if (current()) setLoadingMessages(false);
    }
  }, [readOrder]);

  // Como con la charla: cada lectura lleva un número y sólo la más nueva escribe. Una lectura vieja que
  // llega tarde no pisa una propuesta ya aprobada o descartada.
  const proposalsSeqRef = useRef(0);
  /**
   * Las propuestas del hilo. Un fallo no tira nada: lo que se veía queda hasta la próxima lectura.
   * Devuelve la lista leída, o `null` si la lectura falló.
   */
  const loadProposals = useCallback(async (threadId: string): Promise<MailProposal[] | null> => {
    const seq = ++proposalsSeqRef.current;
    try {
      const list = await fetchBotProposals(threadId);
      if (seq === proposalsSeqRef.current && threadRef.current === threadId) setProposals(list);
      return list;
    } catch {
      // Sin conexión: la tarjeta sigue como estaba.
      return null;
    }
  }, []);

  useEffect(() => {
    viewEpochRef.current += 1;
    saveToStorage(THREAD_KEY, activeThread);
    setMessages([]);
    setProposals([]);
    setStreaming("");
    setStep(null);
    setComputerRequest(null);
    setTurnError(null);
    setRemoteBusy(false);
    setLoadingMessages(true);
    void loadMessages(activeThread);
    void loadProposals(activeThread);
  }, [activeThread, loadMessages, loadProposals]);

  // Un turno que corre en el host sin que esta pantalla lo escuche (se lanzó desde
  // el teléfono, o se recargó la app a mitad): se relee hasta que termine.
  useEffect(() => {
    if (!remoteBusy || inFlight.has(activeThread)) return;
    const timer = window.setInterval(() => void loadMessages(activeThread), BUSY_POLL_MS);
    return () => window.clearInterval(timer);
  }, [remoteBusy, inFlight, activeThread, loadMessages]);

  const applyEvent = useCallback((threadId: string, event: BotTurnEvent, live: boolean) => {
    // Un correo propuesto: se relee la lista del hilo (la propuesta trae su huella, que sólo el host da bien).
    if (event.type === "proposal") void loadProposals(threadId);
    if (event.type === "draft") {
      setListing((current) =>
        current && !current.drafts.some((draft) => draft.id === event.draft.id)
          ? { ...current, drafts: [...current.drafts, event.draft] }
          : current,
      );
    }
    if (event.type === "bot") {
      setListing((current) =>
        current && { ...current, bots: current.bots.map((bot) => (bot.id === event.bot.id ? event.bot : bot)) },
      );
    }
    if (threadRef.current !== threadId) return;
    switch (event.type) {
      case "computer_request":
        if (live) setComputerRequest({ request: event.request, at: Date.now() });
        break;
      case "user":
        setMessages((current) => appendOnce(current, event.message));
        break;
      case "delta":
        if (live) setStreaming((current) => current + event.text);
        break;
      case "step":
        if (!live) break;
        // Lo dicho antes de usar la herramienta era un preámbulo, no la respuesta.
        setStreaming("");
        setStep(event.tool);
        break;
      case "done":
        setMessages((current) => appendOnce(current, event.message));
        if (live) setFreshReply({ thread: threadId, id: event.message.id });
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
  }, [loadProposals]);

  const runTurn = useCallback(
    async (threadId: string, text: string | null, image?: string): Promise<TurnResult> => {
      // Un turno por hilo. Otro hilo puede tener el suyo en curso: son bots distintos.
      if (inFlightRef.current.has(threadId)) return { reply: "", accepted: false };
      inFlightRef.current.add(threadId);
      setInFlight(new Set(inFlightRef.current));
      const epoch = viewEpochRef.current;
      const live = () => viewEpochRef.current === epoch;
      // Una lectura de la charla que siga en vuelo es de antes de este turno.
      readOrder.discardPending();
      setLoadingMessages(false);
      setTurnError(null);
      setStreaming("");
      setStep(null);
      if (text === null) {
        // El fallo que se reintenta deja de mostrarse: el host lo marca `retried`.
        // Sólo ése, que es el último: uno más viejo sigue siendo parte de la charla.
        setMessages((current) => {
          const last = current[current.length - 1];
          return last?.status === "failed" ? current.slice(0, -1) : current;
        });
      }
      let reply = "";
      let accepted = false;
      try {
        await sendBotTurn(
          threadId,
          text,
          (event) => {
            accepted = true;
            if (event.type === "done") reply = event.message.content;
            applyEvent(threadId, event, live());
          },
          image,
        );
        return { reply, accepted };
      } catch (error) {
        if (threadRef.current === threadId) setTurnError(messageOf(error));
        else logger.warn(`El turno del hilo ${threadId} falló sin estar a la vista:`, error);
        return { reply: "", accepted };
      } finally {
        inFlightRef.current.delete(threadId);
        setInFlight(new Set(inFlightRef.current));
        if (live()) {
          setStreaming("");
          setStep(null);
        }
        // El host es el dueño de la charla: al cerrar el turno se relee. Si la
        // transmisión se cortó, ahí aparece la respuesta que el host sí guardó; si
        // el host rechazó el turno porque el bot ya contestaba otro, ahí se entera
        // de que está ocupado y lo espera.
        if (threadRef.current === threadId) {
          void loadMessages(threadId);
          void loadProposals(threadId);
        }
        void refresh();
      }
    },
    [applyEvent, loadMessages, loadProposals, readOrder, refresh],
  );

  const busy = inFlight.has(activeThread) || remoteBusy;
  const busyRef = useRef(busy);
  busyRef.current = busy;

  const send = useCallback(
    async (text: string, image?: string) => {
      const clean = text.trim();
      if (!clean && !image) return "";
      const threadId = threadRef.current;
      // Con algo ya en fila, lo nuevo va detrás: no se adelanta. Escribir de nuevo es también la
      // forma de reintentar una fila que el host rechazó.
      if (inFlightRef.current.has(threadId) || busyRef.current || queuesRef.current[threadId]?.length) {
        if (image) {
          // La fila junta los textos en un solo mensaje y el host recibe una foto por turno: una
          // foto en fila se perdería o caería en el mensaje equivocado. No se manda, y se dice.
          setTurnError("Esperá a que termine de contestar para mandar la foto.");
          return null;
        }
        setHeld((current) => without(current, threadId));
        return new Promise<string | null>((resolve) => {
          setQueues((current) => ({ ...current, [threadId]: [...(current[threadId] ?? []), { text: clean, resolve }] }));
        });
      }
      return (await runTurn(threadId, clean, image)).reply;
    },
    [runTurn],
  );

  // Un hilo que se liberó con mensajes en fila: salen todos juntos, como un solo mensaje.
  // Del hilo abierto se sabe si el host lo tiene ocupado por otro lado (el teléfono);
  // de los demás, sólo si el turno es nuestro.
  useEffect(() => {
    for (const [threadId, waiting] of Object.entries(queues)) {
      if (!waiting.length || inFlight.has(threadId) || held.has(threadId)) continue;
      if (threadId === activeThread && remoteBusy) continue;
      // Sólo lo que sale: lo que llegue mientras tanto queda para el turno siguiente.
      setQueues((current) => ({ ...current, [threadId]: (current[threadId] ?? []).slice(waiting.length) }));
      void runTurn(threadId, waiting.map((entry) => entry.text).join("\n\n")).then(({ reply, accepted }) => {
        if (!accepted) {
          // El host no lo tomó: vuelve adelante de la fila, a esperar que el hilo se libere.
          setQueues((current) => ({ ...current, [threadId]: [...waiting, ...(current[threadId] ?? [])] }));
          setHeld((current) => new Set(current).add(threadId));
          window.setTimeout(() => setHeld((current) => without(current, threadId)), HELD_RETRY_MS);
          return;
        }
        waiting.forEach((entry, index) => entry.resolve(index === waiting.length - 1 ? reply : null));
      });
    }
  }, [queues, inFlight, held, remoteBusy, activeThread, runTurn]);

  const unqueue = useCallback((index: number) => {
    const threadId = threadRef.current;
    const removed = queuesRef.current[threadId]?.[index];
    if (!removed) return;
    // Fuera del updater: React puede correrlo dos veces.
    removed.resolve(null);
    setQueues((current) => ({ ...current, [threadId]: (current[threadId] ?? []).filter((entry) => entry !== removed) }));
  }, []);

  const retry = useCallback(async () => {
    await runTurn(threadRef.current, null);
  }, [runTurn]);

  const confirmDraft = useCallback(
    async (draftId: string) => {
      try {
        const bot = await confirmBotDraft(draftId);
        await refresh();
        // Se abre la charla del bot nuevo, salvo que la persona ya se haya ido a otra.
        if (threadRef.current === CREATOR_THREAD) setActiveThread(bot.id);
      } catch (error) {
        setTurnError(messageOf(error));
        await refresh();
      }
    },
    [refresh],
  );

  const discardDraft = useCallback(
    async (draftId: string) => {
      try {
        await discardBotDraft(draftId);
      } catch (error) {
        setTurnError(messageOf(error));
      }
      await refresh();
    },
    [refresh],
  );

  const approveProposal = useCallback(
    async (proposal: MailProposal): Promise<ApproveOutcome> => {
      const threadId = proposal.thread_id;
      // La clave sólo es de esta máquina: con la charla de otra, no se lee ni se pide nada.
      if (getBackendHost() !== "") return { error: APROBACION_EN_LA_MAQUINA, reintentable: true };
      let secret: string | null;
      try {
        secret = await approvalSecret();
      } catch (error) {
        return { error: messageOf(error), reintentable: true };
      }
      if (secret === null) return { error: "Esto se aprueba desde la app de escritorio.", reintentable: true };
      try {
        const next = await approveBotProposal(threadId, proposal.id, proposal.payload_hash, secret);
        // Una lectura que empezó antes de aprobar ya no puede devolver el correo a pendiente.
        proposalsSeqRef.current += 1;
        if (threadRef.current === threadId) {
          setProposals((current) => current.map((p) => (p.id === next.id ? next : p)));
        }
        // Lo que salió (o no) queda como nota en la charla: se relee para mostrarla.
        void loadMessages(threadId);
        return { error: null, reintentable: true };
      } catch (error) {
        if (error instanceof BotConnectionError) {
          // Un corte no dice si salió: se relee, y Enviar sólo vuelve si la lectura lo confirma pendiente.
          const lista = await loadProposals(threadId);
          const sigue = lista?.some((p) => p.id === proposal.id && p.status === "pending") ?? false;
          return { error: CONEXION_CORTADA, reintentable: sigue };
        }
        // Un 403/409 puede venir de una propuesta que ya cambió: se relee para mostrar su estado real.
        void loadProposals(threadId);
        return { error: messageOf(error), reintentable: true };
      }
    },
    [loadMessages, loadProposals],
  );

  const discardProposal = useCallback(
    async (proposal: MailProposal): Promise<string | null> => {
      const threadId = proposal.thread_id;
      try {
        const next = await discardBotProposal(threadId, proposal.id);
        proposalsSeqRef.current += 1;
        if (threadRef.current === threadId) {
          setProposals((current) => current.map((p) => (p.id === next.id ? next : p)));
        }
        return null;
      } catch (error) {
        void loadProposals(threadId);
        return messageOf(error);
      }
    },
    [loadProposals],
  );

  const refreshProposals = useCallback(
    async (proposal: MailProposal): Promise<boolean> => (await loadProposals(proposal.thread_id)) !== null,
    [loadProposals],
  );

  const archive = useCallback(
    async (botId: string) => {
      try {
        await archiveBot(botId);
      } catch (error) {
        setTurnError(messageOf(error));
      }
      await refresh();
    },
    [refresh],
  );

  const restore = useCallback(
    async (botId: string) => {
      try {
        await restoreBot(botId);
      } catch (error) {
        setTurnError(messageOf(error));
      }
      await refresh();
    },
    [refresh],
  );

  const remove = useCallback(
    async (botId: string): Promise<string | null> => {
      try {
        await deleteBot(botId);
      } catch (error) {
        return messageOf(error);
      }
      // Si era el hilo abierto, se vuelve al del creador: el del bot ya no existe.
      if (threadRef.current === botId) setActiveThread(CREATOR_THREAD);
      await refresh();
      return null;
    },
    [refresh],
  );

  const [catalog, setCatalog] = useState<BotModelCatalog | null>(null);
  const [settings, setSettingsState] = useState<BotsSettings | null>(null);
  const [generalSetting] = useState(() => savedSetting<BotsSettings>(setSettingsState));
  const refreshModels = useCallback(() => {
    fetchBotModels()
      .then(setCatalog)
      .catch((cause: unknown) => logger.warn("No se pudo leer qué modelos hay para los bots:", cause));
    generalSetting
      .read(fetchBotsModel)
      .catch((cause: unknown) => logger.warn("No se pudo leer el modelo general de los bots:", cause));
  }, [generalSetting]);
  useEffect(refreshModels, [refreshModels]);
  const setSettings = useCallback(
    async (next: BotsSettings) => {
      const { error, replaced } = await generalSetting.save(next, () => saveBotsSettings(next));
      if (error === null) return;
      if (replaced) logger.warn("No se guardó un modelo de los bots que ya se había cambiado por otro:", error);
      else setListError(messageOf(error));
    },
    [generalSetting],
  );
  /** El último cambio de cada bot: la respuesta de uno anterior, si llega después, no lo pisa. */
  const lastChangeRef = useRef(new Map<string, number>());
  const updateBot = useCallback(
    async (botId: string, changes: BotChanges): Promise<string | null> => {
      // Optimista: dos cambios seguidos (otro esfuerzo tras otro modelo) parten de lo elegido.
      const apply = (next: Partial<Bot> & { id: string }) =>
        setListing(
          (current) =>
            current && { ...current, bots: current.bots.map((b) => (b.id === next.id ? { ...b, ...next } : b)) },
        );
      const before = listing?.bots.find((b) => b.id === botId);
      apply({ id: botId, ...changes });
      const change = (lastChangeRef.current.get(botId) ?? 0) + 1;
      lastChangeRef.current.set(botId, change);
      const latest = () => lastChangeRef.current.get(botId) === change;
      try {
        const saved = await patchBot(botId, changes);
        if (latest()) apply(saved);
        return null;
      } catch (error) {
        if (before && latest()) apply(before);
        return messageOf(error);
      }
    },
    [listing],
  );

  // Estables entre renders: la charla abierta los usa en sus efectos (el sondeo de 15 s
  // se reiniciaría con cada render si cambiaran).
  const reloadThread = useCallback(() => {
    const threadId = threadRef.current;
    return Promise.all([loadMessages(threadId), loadProposals(threadId)]).then(() => undefined);
  }, [loadMessages, loadProposals]);
  const markRead = useCallback(async (threadId: string) => {
    setListing(
      (current) =>
        current && {
          ...current,
          creator: current.creator.id === threadId ? { ...current.creator, unread: 0 } : current.creator,
          bots: current.bots.map((b) => (b.id === threadId ? { ...b, unread: 0 } : b)),
        },
    );
    try {
      await markBotRead(threadId);
    } catch {
      // Sin conexión: la marca vuelve con la próxima lectura de la lista.
    }
  }, []);

  const all = useMemo(() => listing?.bots ?? [], [listing]);
  const bots = useMemo(() => all.filter((bot) => !bot.archived), [all]);
  const archived = useMemo(() => all.filter((bot) => bot.archived), [all]);
  const activeBot = useMemo(() => all.find((bot) => bot.id === activeThread) ?? null, [all, activeThread]);
  const visible = useMemo(() => messages.filter((message) => message.status !== "retried"), [messages]);
  const queued = useMemo(() => (queues[activeThread] ?? []).map((entry) => entry.text), [queues, activeThread]);

  const canRetry = useMemo(() => {
    if (busy) return false;
    const turns = visible.filter((message) => message.role !== "event");
    const last = turns[turns.length - 1];
    if (!last) return false;
    return last.role === "user" || last.status === "failed";
  }, [busy, visible]);

  return {
    available,
    listError,
    bots,
    archived,
    drafts: listing?.drafts ?? [],
    creator: listing?.creator ?? null,
    activeThread,
    activeBot,
    selectThread: setActiveThread,
    reloadThread,
    markRead,
    catalog,
    refreshModels,
    settings,
    setSettings,
    updateBot,
    messages: visible,
    proposals,
    approveProposal,
    discardProposal,
    refreshProposals,
    loadingMessages,
    streaming,
    freshReplyId: freshReply?.thread === activeThread ? freshReply.id : null,
    busy,
    step,
    computerRequest,
    turnError,
    canRetry,
    send,
    queued,
    unqueue,
    retry,
    confirmDraft,
    discardDraft,
    archive,
    restore,
    remove,
    refresh,
  };
}
