import {
  createBotsClient,
  type Bot,
  type BotDraft,
  type BotMessage,
  type BotsListing,
  type BotChanges,
  type BotJob,
  type BotModelCatalog,
  type BotsModel,
  type BotsSettings,
  type BotTurnEvent,
  type MailProposal,
  type MailProposalStatus,
} from "@daimon/core";

import { hostHeaders } from "./http";
import { LOCAL_HOST_BASE_URL } from "../voice/endpoints";

/**
 * Los bots desde el escritorio. El contrato y el cliente viven en `@daimon/core`
 * (los comparte el teléfono); acá sólo se le dice a qué host hablarle y con qué
 * cabeceras. El bot, su charla y sus fichas viven en el host: acá no se guarda nada.
 */
export { BotConnectionError, BotThreadNotFound, CREATOR_NAME, CREATOR_THREAD, readBotStream } from "@daimon/core";
export type {
  Bot,
  BotChanges,
  BotDraft,
  BotJob,
  BotMessage,
  BotModelCatalog,
  BotsListing,
  BotsModel,
  BotsSettings,
  BotTurnEvent,
  MailProposal,
  MailProposalStatus,
};

const client = createBotsClient({
  baseUrl: LOCAL_HOST_BASE_URL,
  // Toda llamada al host lleva la sesión y la clave (ver `hostHeaders`).
  headers: hostHeaders,
  // Se busca `fetch` en cada llamada, no al cargar el módulo: los tests lo reemplazan.
  fetch: (url, init) => fetch(url, init),
});

/** Todos los bots, archivados incluidos: la barra los separa. */
export const fetchBots = (): Promise<BotsListing> => client.fetchBots();

/**
 * La charla de un hilo. Un 404 se distingue de un corte de red: lo primero dice
 * que el hilo ya no está; lo segundo no dice nada, y no es motivo para moverse.
 */
export const fetchBotMessages = (threadId: string): Promise<{ messages: BotMessage[]; busy: boolean }> =>
  client.fetchMessages(threadId);

export const confirmBotDraft = (draftId: string): Promise<Bot> => client.confirmDraft(draftId);
export const discardBotDraft = (draftId: string): Promise<BotDraft> => client.discardDraft(draftId);
export const archiveBot = (botId: string): Promise<Bot> => client.archiveBot(botId);
/** Abrir una charla la marca leída (pieza 4): el punto de "nuevo" se va también en el teléfono. */
export const markBotRead = (threadId: string): Promise<void> => client.markRead(threadId);
export const restoreBot = (botId: string): Promise<Bot> => client.restoreBot(botId);
export const deleteBot = (botId: string): Promise<{ deleted: string }> => client.deleteBot(botId);
export const fetchBotsModel = (): Promise<BotsSettings> => client.fetchModel();
export const saveBotsModel = (model: BotsModel): Promise<BotsSettings> => client.saveModel(model);
/** El modelo y el esfuerzo generales (los de Mr. Bot Boss), con un modelo concreto. */
export const saveBotsSettings = (next: BotsSettings): Promise<BotsSettings> => client.saveModel(next.model, next.effort);
export const fetchBotModels = (): Promise<BotModelCatalog> => client.fetchModels();
export const updateBot = (botId: string, changes: BotChanges): Promise<Bot> => client.updateBot(botId, changes);
export const fetchBotJobs = (botId: string): Promise<BotJob[]> => client.fetchJobs(botId);
export const setBotJobPaused = (botId: string, jobId: string, paused: boolean): Promise<BotJob> =>
  client.setJobPaused(botId, jobId, paused);
export const removeBotJob = (botId: string, jobId: string): Promise<void> => client.removeJob(botId, jobId);

/** Los correos propuestos de un hilo. La clave de aprobación no va acá: la lleva `approveBotProposal` sola. */
/** El escritorio también pide las acciones MCP propuestas: las aprueba en la misma charla. */
export const fetchBotProposals = (threadId: string): Promise<MailProposal[]> => client.fetchProposals(threadId, true);
/** Aprobar lleva la clave en la cabecera, sólo en este pedido (ver `approvalSecret`). */
export const approveBotProposal = (
  threadId: string,
  proposalId: string,
  payloadHash: string,
  approval: string,
): Promise<MailProposal> => client.approveProposal(threadId, proposalId, payloadHash, approval);
export const discardBotProposal = (threadId: string, proposalId: string): Promise<MailProposal> =>
  client.discardProposal(threadId, proposalId);

/**
 * Manda un mensaje a un hilo (o reintenta el último turno) y transmite la respuesta.
 *
 * Lo que no puede empezar —hilo ocupado, bot archivado, texto vacío— vuelve como
 * error HTTP y se lanza; de ahí en más las fallas llegan como evento `error`.
 */
export const sendBotTurn = (
  threadId: string,
  text: string | null,
  onEvent: (event: BotTurnEvent) => void,
  /** Una foto (data URL png, jpeg o webp) que viaja con el mensaje; el host no la guarda. */
  image?: string,
): Promise<void> => client.sendTurn(threadId, text, onEvent, image ? { image } : undefined);
