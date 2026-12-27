import { memo, useCallback, useEffect, useLayoutEffect, useRef, type ReactNode } from "react";
import { IconPlayerStopFilled } from "@tabler/icons-react";

import type { ChatMessage } from "../../hooks/useChat";
import type { RateResult } from "../../hooks/useConversationLifecycle";
import type { ArtifactData } from "./ArtifactCanvas";
import { MessageBubble } from "./MessageBubble";
import type { LiveStreamStats } from "../../hooks/useChat";
import { ErrorCard } from "./ChatPanelPieces";

interface MessageListProps {
  history: ChatMessage[];
  streamingReply: string;
  liveStats?: LiveStreamStats | null;
  isThinking: boolean;
  chatError: string | null;
  voiceError: string | null;
  /** Rendered while a turn is in flight and nothing has streamed yet. */
  thinkingIndicator: ReactNode;
  onOpenArtifact: (artifact: ArtifactData) => void;
  onRate?: (index: number, content: string) => Promise<RateResult>;
  onEditMessage?: (index: number, newText: string) => void;
  onAbort?: () => void;
  onRetry?: () => void;
  /**
   * Lo que va después de la charla, en el mismo scroll: el trabajo de Work. Afuera crecía sin tope y
   * empujaba el cuadro de texto fuera de la vista.
   */
  tail?: ReactNode;
}

/** A cuánto del fondo todavía se considera que la persona está leyendo lo último. */
const NEAR_BOTTOM_PX = 80;

type OpenArtifact = (artifact: ArtifactData) => void;
type Rate = (index: number, content: string) => Promise<RateResult>;
type Edit = (index: number, newText: string) => void;

/**
 * Un mensaje de la lista, que sólo se vuelve a dibujar si cambió. El borrador vive en
 * el panel, así que sin esto cada tecla y cada token dibujaban la conversación entera
 * (medido con 1000 mensajes: 145 ms por tecla).
 */
const ListedBubble = memo(function ListedBubble({
  message,
  index,
  canRate,
  canEdit,
  canRetry,
  openArtifact,
  rate,
  edit,
  retry,
}: {
  message: ChatMessage;
  index: number;
  canRate: boolean;
  canEdit: boolean;
  canRetry: boolean;
  openArtifact: OpenArtifact;
  rate: Rate;
  edit: Edit;
  retry: () => void;
}) {
  return (
    <MessageBubble
      message={message}
      index={index}
      onOpenArtifact={openArtifact}
      onRate={canRate ? rate : undefined}
      onEdit={canEdit ? (newText) => edit(index, newText) : undefined}
      onRetry={canRetry ? retry : undefined}
    />
  );
});

/** The scrollable message region: errors, bubbles, streaming reply and the stop/retry/reset row. */
export function MessageList({
  history,
  streamingReply,
  liveStats,
  isThinking,
  chatError,
  voiceError,
  thinkingIndicator,
  onOpenArtifact,
  onRate,
  onEditMessage,
  onAbort,
  onRetry,
  tail,
}: MessageListProps) {
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const tailRef = useRef<HTMLDivElement | null>(null);
  // Si la persona está abajo, lo que crece al final (los pasos del equipo, la respuesta) se sigue; si
  // subió a leer algo, no se la mueve.
  const following = useRef(true);
  const onScroll = () => {
    const node = scrollRef.current;
    if (node) following.current = node.scrollHeight - node.scrollTop - node.clientHeight < NEAR_BOTTOM_PX;
  };
  useEffect(() => {
    const node = tailRef.current;
    if (!node || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => {
      const scroller = scrollRef.current;
      if (scroller && following.current) scroller.scrollTop = scroller.scrollHeight;
    });
    observer.observe(node);
    return () => observer.disconnect();
  }, []);

  // Las funciones del panel cambian en cada dibujo: los mensajes reciben unas fijas que
  // llaman a la última, así no se dibujan de nuevo por eso ni quedan con datos viejos.
  const latest = useRef({ onOpenArtifact, onRate, onEditMessage, onRetry });
  useLayoutEffect(() => {
    latest.current = { onOpenArtifact, onRate, onEditMessage, onRetry };
  });
  const openArtifact = useCallback<OpenArtifact>((artifact) => latest.current.onOpenArtifact(artifact), []);
  const rate = useCallback<Rate>((index, content) => latest.current.onRate!(index, content), []);
  const edit = useCallback<Edit>((index, newText) => latest.current.onEditMessage?.(index, newText), []);
  const retry = useCallback(() => latest.current.onRetry?.(), []);

  useEffect(() => {
    const node = scrollRef.current;
    if (!node) return;
    node.scrollTop = node.scrollHeight;
  }, [history, isThinking, streamingReply]);

  // Se reintenta la última vuelta: desde su respuesta o, si se cortó antes, desde la pregunta.
  const lastIndex = history.length - 1;

  return (
    <div
      ref={scrollRef}
      onScroll={onScroll}
      className="scroll-thick flex-1 min-h-0 overflow-y-auto px-4 py-4 space-y-3 pr-20"
    >
      {(chatError || voiceError) && (
        <div className="grid gap-2 md:grid-cols-2 mb-1">
          {chatError && <ErrorCard title="Sesión" message={chatError} />}
          {voiceError && <ErrorCard title="Voz local" message={voiceError} />}
        </div>
      )}
      {history.map((message, index) => (
        <ListedBubble
          key={`${message.role}-${index}`}
          message={message}
          index={index}
          // Una respuesta armada con datos privados no se manda a la memoria.
          canRate={Boolean(onRate) && !message.private}
          canEdit={message.role === "user" && Boolean(onEditMessage)}
          canRetry={!isThinking && !streamingReply && Boolean(onRetry) && index === lastIndex}
          openArtifact={openArtifact}
          rate={rate}
          edit={edit}
          retry={retry}
        />
      ))}
      {streamingReply ? (
        // Todavía streameando: no es calificable (onRate va undefined), así que
        // index nunca se usa de verdad. Va marcada como privada mientras se escribe:
        // el host recién dice si lo es al terminar, y hasta entonces el Observador y
        // la ayuda no la leen.
        <MessageBubble
          message={{ role: "assistant", content: streamingReply, private: true }}
          liveStats={liveStats}
          index={-1}
          onOpenArtifact={onOpenArtifact}
        />
      ) : (
        isThinking && thinkingIndicator
      )}
      {/* Sólo el stop mientras escribe. "Reintentar" se mudó a la fila de
          acciones de la última respuesta (ahí están copiar, calificar, corregir
          y editar: era una fila entera para un botón), y "Reiniciar sesión" se
          fue del todo — con editar y reintentar a mano, y "Nuevo" en la barra
          lateral, no aportaba nada y competía por atención con lo que sí. */}
      {isThinking && onAbort && (
        <div className="flex items-center justify-end pt-1">
          <button
            type="button"
            onClick={onAbort}
            // Una tecla, como Esc: se ve que se aprieta, sin el rojo de alarma.
            data-stop-button
            className="keycap flex h-7 w-7 items-center justify-center rounded-md border text-ink-soft hover:text-ink"
            title="Detener respuesta"
            aria-label="Detener respuesta"
          >
            <IconPlayerStopFilled size={14} />
          </button>
        </div>
      )}
      <div ref={tailRef}>{tail}</div>
    </div>
  );
}
