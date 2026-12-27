/**
 * Las charlas con Daimon guardadas en el host (`/v1/chats`).
 * Las usa el teléfono; el contrato es el del host, `daimon_host/chats/routes.py`.
 */

import { failure, readEventStream, type BotModelCatalog, type BotsClientOptions } from "./bots";

export interface ChatSummary {
  id: string;
  /** La primera línea del primer mensaje; vacía hasta que se dice algo. */
  title: string;
  created_at: string;
  updated_at: string;
  /** Lo último que se dijo bien (ni fallas ni vacíos). */
  last_message: string;
}

export interface ChatMessageRecord {
  id: string;
  seq: number;
  chat_id: string;
  role: "user" | "assistant";
  content: string;
  /** Se armó con datos privados: no viaja a un turno que sale de la máquina. */
  private: boolean;
  status: "ok" | "failed";
  error: string;
  created_at: string;
}

export interface ChatThread {
  chat: ChatSummary;
  messages: ChatMessageRecord[];
  /** El host está contestando un turno de esta charla. */
  busy: boolean;
}

export type ChatTurnEvent =
  | { type: "user"; message: ChatMessageRecord }
  /** Se vuelve a contestar este pedido: lo que había después se va. */
  | { type: "retry"; message: ChatMessageRecord }
  | { type: "delta"; text: string }
  | { type: "done"; message: ChatMessageRecord }
  | { type: "error"; message: ChatMessageRecord };

/** La charla pedida no existe en este host (se borró, o es otro host). */
export class ChatNotFound extends Error {}

export interface ChatsClient {
  fetchChats(): Promise<ChatSummary[]>;
  createChat(): Promise<ChatSummary>;
  /** Un 404 lanza `ChatNotFound`. */
  fetchChat(chatId: string): Promise<ChatThread>;
  deleteChat(chatId: string): Promise<void>;
  /**
   * Manda un mensaje y transmite la respuesta. Lo que no puede empezar (charla ocupada, texto
   * vacío) vuelve como error HTTP y se lanza; de ahí en más las fallas llegan como `error`.
   * `system` es la identidad de Daimon y el estilo de quien pregunta.
   */
  sendMessage(chatId: string, text: string, onEvent: (event: ChatTurnEvent) => void, extra?: ChatSendExtra): Promise<void>;
  /** Vuelve a contestar el último pedido (la respuesta de antes se borra). La foto no vuelve a viajar. */
  retry(chatId: string, onEvent: (event: ChatTurnEvent) => void, extra?: Omit<ChatSendExtra, "image">): Promise<void>;
  /** Detiene la respuesta en curso: el host guarda lo que alcanzó a escribir. `false` si no había ninguna. */
  stop(chatId: string): Promise<boolean>;
  /** El 👍 de una respuesta: se guarda en la memoria. `false` si no se guardó (privada, o sin misMEM). */
  remember(chatId: string, messageId: string): Promise<boolean>;
  /** Lo que ofrece el selector de modelo de la charla, con la forma del catálogo de bots. */
  fetchModels(): Promise<BotModelCatalog>;
}

/** Lo que acompaña a un mensaje, todo opcional. */
export interface ChatSendExtra {
  /** El system: la identidad de Daimon la arma quien pregunta. */
  system?: string;
  /** Lo que tiene candado en la ficha: el host lo agrega sólo si el turno se queda en la máquina. */
  privateContext?: string | null;
  /** Una foto como data URL (png, jpeg o webp); la ve el modelo en este turno y no se guarda. */
  image?: string | null;
  /** `local` o `cloud:<modelo>` (de `fetchModels`); sin él, la política del host. */
  model?: string | null;
  effort?: string | null;
}

export function createChatsClient(options: BotsClientOptions): ChatsClient {
  const base = () => `${typeof options.baseUrl === "function" ? options.baseUrl() : options.baseUrl}/v1/chats`;
  const headers = (json: boolean): Record<string, string> => ({
    ...(json ? { "Content-Type": "application/json" } : {}),
    ...(options.headers?.() ?? {}),
  });
  const id = encodeURIComponent;

  return {
    async fetchChats() {
      const res = await options.fetch(base(), { headers: headers(false) });
      if (!res.ok) throw await failure(res, "No se pudieron cargar las charlas");
      return ((await res.json()) as { chats: ChatSummary[] }).chats;
    },

    async createChat() {
      const res = await options.fetch(base(), { method: "POST", headers: headers(false) });
      if (!res.ok) throw await failure(res, "No se pudo abrir una charla nueva");
      return (await res.json()) as ChatSummary;
    },

    async fetchChat(chatId) {
      const res = await options.fetch(`${base()}/${id(chatId)}`, { headers: headers(false) });
      if (res.status === 404) throw new ChatNotFound(chatId);
      if (!res.ok) throw await failure(res, `No se pudo cargar la charla (HTTP ${res.status})`);
      return (await res.json()) as ChatThread;
    },

    async deleteChat(chatId) {
      const res = await options.fetch(`${base()}/${id(chatId)}`, { method: "DELETE", headers: headers(false) });
      if (!res.ok) throw await failure(res, "No se pudo borrar la charla");
    },

    async retry(chatId, onEvent, extra = {}) {
      const { system, privateContext, model, effort } = extra;
      const res = await options.fetch(`${base()}/${id(chatId)}/retry`, {
        method: "POST",
        headers: headers(true),
        body: JSON.stringify({
          ...(system ? { system } : {}),
          ...(privateContext ? { private_context: privateContext } : {}),
          ...(model ? { model } : {}),
          ...(model && effort ? { effort } : {}),
        }),
      });
      if (!res.ok) throw await failure(res, `No se pudo reintentar (HTTP ${res.status})`);
      await readEventStream<ChatTurnEvent>(res, onEvent);
    },

    async remember(chatId, messageId) {
      const res = await options.fetch(`${base()}/${id(chatId)}/messages/${id(messageId)}/remember`, {
        method: "POST",
        headers: headers(false),
      });
      if (!res.ok) throw await failure(res, "No se pudo guardar");
      return Boolean(((await res.json()) as { remembered?: unknown }).remembered);
    },

    async fetchModels() {
      const res = await options.fetch(`${base()}/models`, { headers: headers(false) });
      if (!res.ok) throw await failure(res, "No se pudieron cargar los modelos");
      return (await res.json()) as BotModelCatalog;
    },

    async stop(chatId) {
      const res = await options.fetch(`${base()}/${id(chatId)}/stop`, { method: "POST", headers: headers(false) });
      if (!res.ok) throw await failure(res, "No se pudo detener");
      return Boolean(((await res.json()) as { stopping?: boolean }).stopping);
    },

    async sendMessage(chatId, text, onEvent, extra = {}) {
      const { system, privateContext, image, model, effort } = extra;
      const res = await options.fetch(`${base()}/${id(chatId)}/messages`, {
        method: "POST",
        headers: headers(true),
        body: JSON.stringify({
          text,
          ...(system ? { system } : {}),
          ...(privateContext ? { private_context: privateContext } : {}),
          ...(image ? { image } : {}),
          ...(model ? { model } : {}),
          ...(model && effort ? { effort } : {}),
        }),
      });
      if (!res.ok) throw await failure(res, `No se pudo enviar (HTTP ${res.status})`);
      await readEventStream<ChatTurnEvent>(res, onEvent);
    },
  };
}

/** Lo que se ve de una charla mientras contesta: lo guardado y lo que va llegando. */
export interface ChatView {
  messages: ChatMessageRecord[];
  /** El texto del turno en curso; vacío cuando no hay ninguno. */
  streaming: string;
}

function appendOnce(messages: ChatMessageRecord[], message: ChatMessageRecord): ChatMessageRecord[] {
  return messages.some((m) => m.id === message.id) ? messages : [...messages, message];
}

/** Un evento del turno sobre lo que se ve. Un mensaje que ya estaba (una relectura ganó) no se repite. */
export function applyChatTurnEvent(view: ChatView, event: ChatTurnEvent): ChatView {
  switch (event.type) {
    case "user":
      return { ...view, messages: appendOnce(view.messages, event.message) };
    case "retry": {
      // Queda hasta el pedido que se vuelve a contestar; la respuesta vieja (o su falla) se va.
      const at = view.messages.findIndex((message) => message.id === event.message.id);
      return { messages: at < 0 ? view.messages : view.messages.slice(0, at + 1), streaming: "" };
    }
    case "delta":
      return { ...view, streaming: view.streaming + event.text };
    case "done":
    case "error":
      return { messages: appendOnce(view.messages, event.message), streaming: "" };
    default:
      return view;
  }
}

/**
 * Qué charla abre la pestaña Daimon: la que se estaba mirando, si sigue existiendo; si no, la que se
 * movió último (el host las da en ese orden). Sin ninguna, `null`: la primera se crea al mandar.
 */
export function chatToOpen(chats: ChatSummary[], remembered: string | null): string | null {
  if (remembered && chats.some((chat) => chat.id === remembered)) return remembered;
  return chats[0]?.id ?? null;
}

/** A cuántos píxeles del final una charla se considera «al fondo». */
export const NEAR_BOTTOM_PX = 80;

/**
 * ¿La charla sigue al último mensaje? Deja de seguir sólo si la persona subió (el desplazamiento
 * bajó): mientras la respuesta crece, un evento de scroll medido a mitad de camino da una distancia
 * grande sin que nadie haya subido, y antes eso cortaba el seguimiento.
 */
export function followsBottom(following: boolean, offsetY: number, lastOffsetY: number, distanceToBottom: number): boolean {
  if (distanceToBottom < NEAR_BOTTOM_PX) return true;
  if (offsetY < lastOffsetY - 1) return false;
  return following;
}
