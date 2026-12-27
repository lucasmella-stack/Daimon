import type {
  ConversationContentPart,
  ConversationDaimonRouting,
  ConversationMessage,
  ConversationSporeRouting,
} from '@daimon/core';
import { extractArtifacts } from '../../components/chat/artifacts';

/** Which knowledge spore cre-allucination injected for an assistant turn. */
export type SporeRouting = ConversationSporeRouting;
export type DaimonRouting = ConversationDaimonRouting;
export type MultimodalContent = ConversationContentPart;
export type ChatMessage = ConversationMessage;

/** Extract text content from a ChatMessage (handles both string and multimodal). */
export function getMessageText(content: string | MultimodalContent[]): string {
  if (typeof content === 'string') return content;
  return content
    .filter((c): c is MultimodalContent & { type: 'text' } => c.type === 'text')
    .map((c) => c.text ?? '')
    .join('');
}

/** Lo que queda de una imagen en una conversación guardada. */
export const STORED_IMAGE_PLACEHOLDER = '[imagen]';

/**
 * El mensaje tal como se guarda: sólo texto. Una imagen viaja en el pedido
 * (`useChat.send`) pero no se guarda: en base64 llenaba el localStorage, que
 * deja de guardar en silencio, y se reenviaba en cada turno. Las
 * conversaciones viejas que ya la tenían se limpian al cargar.
 */
export function withoutImages(message: ChatMessage): ChatMessage {
  if (typeof message.content === 'string') return message;
  const text = getMessageText(message.content).trim();
  const hadImage = message.content.some((part) => part.type === 'image_url');
  const content = hadImage ? [text, STORED_IMAGE_PLACEHOLDER].filter(Boolean).join(' ') : text;
  return { ...message, content };
}

/** Lo que va en lugar de una respuesta privada cuando la conversación se manda a recordar. */
export const PRIVATE_REPLY_PLACEHOLDER = '[Esta respuesta usó datos privados y no sale de esta máquina.]';

/**
 * La respuesta de Daimon tal como entra al historial. Si el host avisó que el
 * turno llevó datos privados (la ficha con candado o un recuerdo personal), queda
 * marcada: el shell la sigue mandando en el historial, y es el host quien la
 * reemplaza por una marca cuando el turno puede salir a la nube. Lo que la marca
 * no cubre está en el spec (§4.4): una voz de nube, y lo que se muestra en pantalla
 * a un modelo de nube que ve.
 */
export function assistantMessage(reply: string, spore: SporeRouting | null, daimon: DaimonRouting | null): ChatMessage {
  return {
    role: 'assistant',
    content: reply,
    spore,
    daimon,
    timestamp: Date.now(),
    ...(daimon?.usedPrivate ? { private: true } : {}),
  };
}

/**
 * Lo guardado puede venir editado a mano: una marca de privado ilegible se lee
 * como puesta (falla cerrado), y sin marca no queda ni la clave.
 */
export function normalizePrivate(message: ChatMessage): ChatMessage {
  const stored: unknown = message.private;
  const rest = { ...message };
  delete rest.private;
  return stored === undefined || stored === false ? rest : { ...rest, private: true };
}

/** La conversación para mandar a la memoria: sólo texto, y sin lo que es privado. */
export function forRemembering(messages: ChatMessage[]): { role: ChatMessage['role']; content: string }[] {
  return messages.map((message) => ({
    role: message.role,
    content: message.private ? PRIVATE_REPLY_PLACEHOLDER : getMessageText(message.content),
  }));
}

/** Un artefacto (el canvas) es privado si sale de una respuesta marcada como privada. */
export function isFromPrivateReply(history: ChatMessage[], artifactId: string): boolean {
  return history.some(
    (message) =>
      message.private === true &&
      extractArtifacts(getMessageText(message.content)).some((artifact) => artifact.id === artifactId),
  );
}
