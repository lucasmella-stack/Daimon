import type { LiveStreamStats } from '../../hooks/useChat';
import type { ConversationMessage } from "@daimon/core";
import { useState } from "react";
import {
  IconCheck,
  IconCode,
  IconCloud,
  IconCopy,
  IconPencil,
  IconRefresh,
  IconThumbUp,
  IconThumbUpFilled,
  IconX,
} from "@tabler/icons-react";

import type { ChatMessage } from "../../hooks/useChat";
import { getMessageText } from "../../hooks/useChat";
import { logger } from "../../app/logger";
import { AnswerActions } from "./AnswerActions";
import { TextWithCuadros } from "./cuadro";
import type { RateResult } from "../../hooks/useConversationLifecycle";
import {
  extractArtifacts,
  stripArtifactCode,
  type ArtifactData,
} from "./ArtifactCanvas";

export function MessageBubble({
  message,
  index,
  onOpenArtifact,
  onRate,
  onEdit,
  onRetry,
  liveStats,
  writing,
}: {
  message: ChatMessage;
  /** Todavía se está escribiendo: lo que está sin cerrar no es que se cortó. */
  writing?: boolean;
  /** Ritmo del stream en curso: sólo la burbuja que se está escribiendo. */
  liveStats?: LiveStreamStats | null;
  /** This message's position in `history` — feeds `onRate` so the caller can
   * slice the REAL conversation up to this point, not a placeholder. */
  index: number;
  onOpenArtifact?: (artifact: ArtifactData) => void;
  /** 👍 de una respuesta: el intercambio se guarda en misMEM. */
  onRate?: (index: number, content: string) => Promise<RateResult>;
  /** Edit a user message and re-run the turn with the new text. */
  onEdit?: (newText: string) => void;
  /** Reintentar este turno; sólo lo recibe el último mensaje. */
  onRetry?: () => void;
}) {
  const isUser = message.role === "user";
  const textContent = getMessageText(message.content);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(textContent);
  // Antes el 👍/👎 no daba NINGUNA señal — ni de éxito ni de error — así que un
  // click que sí funcionaba (200 OK) era indistinguible de uno que fallaba en
  // silencio (401/503/red caída). Los dos casos se veían como "no hace nada".
  const [rateState, setRateState] = useState<"idle" | "sending" | "up" | "error">("idle");
  const artifacts = !isUser ? extractArtifacts(textContent) : [];
  const displayContent = artifacts.length > 0 ? stripArtifactCode(textContent) : textContent;
  const daimonRoute = message.daimon
    ? message.daimon.source === 'cloud'
      ? `${message.daimon.localModel ?? message.daimon.requestedLocalModel ?? 'local'} -> ${
          message.daimon.resolvedModel ?? message.daimon.cloudModel ?? message.daimon.requestedCloudModel ?? 'cloud'
        }`
      : message.daimon.resolvedModel ?? message.daimon.localModel ?? 'local'
    : null;
  const daimonTitle = message.daimon ? `Ruta: ${daimonRoute}` : undefined;
  // A failed escalation degrades to local silently server-side; the badge is
  // the only place the user learns the cloud call broke (e.g. invalid key).
  const cloudFailed =
    message.daimon != null
    && ['cloud_unavailable', 'cloud_error', 'escalate_unavailable'].includes(
      message.daimon.finishReason ?? '',
    );
  const cloudFailedTitle = message.daimon?.cloudError
    ? `La escalada a la nube falló: ${message.daimon.cloudError}. Respondió el modelo local.`
    : 'La escalada a la nube falló. Respondió el modelo local.';
  const showsBadges =
    (liveStats != null && liveStats.tokens > 0)
    || message.daimon?.source === 'rag'
    || cloudFailed
    || message.spore != null;

  const saveEdit = () => {
    const next = draft.trim();
    setEditing(false);
    // Aunque el texto quede igual: reenviar después de cambiar de modelo es rehacer el turno (16/12).
    if (next) onEdit?.(next);
    else setDraft(textContent);
  };

  const rate = () => {
    if (!onRate || rateState === "sending" || rateState === "up") return;
    setRateState("sending");
    void onRate(index, textContent).then((result) => {
      setRateState(result.ok ? "up" : result.reason);
    });
  };
  const rateFeedback = rateState === "error" ? "No se pudo guardar la calificación." : null;

  // Edit mode (user message): textarea + save re-runs the turn from this point.
  if (isUser && editing) {
    return (
      <div className="flex flex-col items-end">
        <div className="w-full max-w-[82%] rounded-xl border border-indigo-300/30 bg-indigo-300/10 px-4 py-3">
          <textarea
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            rows={Math.min(8, draft.split("\n").length + 1)}
            autoFocus
            aria-label="Editar mensaje"
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                saveEdit();
              }
              if (e.key === "Escape") {
                setDraft(textContent);
                setEditing(false);
              }
            }}
            className="w-full resize-none bg-transparent text-sm leading-6 text-ink outline-none placeholder:text-ink-faint"
          />
        </div>
        <div className="mt-1 flex items-center gap-1 pr-1">
          <MsgIconBtn
            title="Cancelar (Esc)"
            onClick={() => {
              setDraft(textContent);
              setEditing(false);
            }}
          >
            <IconX size={13} />
          </MsgIconBtn>
          <MsgIconBtn title="Guardar y reenviar (Enter)" onClick={saveEdit}>
            <IconCheck size={13} className="text-emerald-400" />
          </MsgIconBtn>
        </div>
      </div>
    );
  }

  return (
    <div
      className={`flex flex-col ${isUser ? "items-end" : "items-start"}`}
      data-private={message.private ? "" : undefined}
    >
      <div
        // `rounded-xl` y no `rounded-3xl`: con un mensaje corto el radio grande
        // se comía los lados y quedaba una pastilla ovalada. Rectangular de
        // esquinas suaves es la geometría de daimon (la misma del mando de la
        // pantallita y del botón de enviar).
        className={`max-w-[82%] rounded-xl text-sm leading-6 ${
          isUser
            ? // Sin borde: el relleno más claro marca el límite, como los bloques del Cerebro.
              "deck-block px-4 py-3 text-ink-soft"
            : "px-1 py-1 text-ink-soft"
        }`}
        title={message.daimon?.timings ? timingsTitle(message.daimon.timings) : undefined}
      >
        {/* Solo lo EXCEPCIONAL lleva chapita. El rótulo "agente", el ritmo del
            turno cerrado y el "local" de todos los días eran ruido: quién habla
            ya se distingue por el globo con borde del mensaje propio, y local
            es el caso normal. El tok/s en vivo se ve mientras escribe; el del
            turno terminado queda en el tooltip del mensaje. */}
        {!isUser && showsBadges && (
          <>
            <span className="mb-0.5 inline-flex items-center gap-1">
              {liveStats && liveStats.tokens > 0 && (
                <span
                  className="inline-flex h-4 items-center rounded-full border border-emerald-300/20 bg-emerald-300/10 px-1 font-mono text-2xs font-medium leading-none text-emerald-200/80"
                  title="Ritmo de generación del modelo local, en vivo"
                >
                  {liveStats.tokensPerSecond === null
                    ? `${liveStats.tokens} tok`
                    : `${liveStats.tokensPerSecond.toLocaleString('es-AR', { maximumFractionDigits: 1 })} tok/s · ${liveStats.tokens} tok`}
                </span>
              )}
              {message.daimon?.source === 'rag' && (
                <span
                  className="inline-flex h-4 items-center rounded-full border border-violet-300/20 bg-violet-300/10 px-1 text-[8px] font-medium leading-none text-violet-200/80"
                  title={message.daimon.projectName ? `Proyecto: ${message.daimon.projectName}` : 'Respuesta del proyecto documental'}
                >
                  proyecto
                </span>
              )}
              {cloudFailed && (
                <span
                  className="inline-flex h-4 items-center rounded-full border border-amber-300/25 bg-amber-300/10 px-1 text-2xs font-medium leading-none text-amber-200/90"
                  title={cloudFailedTitle}
                >
                  ⚠ nube falló
                </span>
              )}
              {message.spore && (
                <span
                  className="inline-flex h-4 items-center rounded-full border border-emerald-300/20 bg-emerald-300/10 px-1 text-2xs font-medium leading-none text-emerald-200/80"
                  title={`cre-allucination inyectó el spore ${message.spore.spore}`}
                >
                  🧬 {message.spore.domain || message.spore.spore}
                </span>
              )}
            </span>
            <br />
          </>
        )}
        {isUser ? (
          <span className="whitespace-pre-wrap break-words">{displayContent.trim() || "Abrí el prototipo en el canvas."}</span>
        ) : (
          <TextWithCuadros content={displayContent.trim() || "Abrí el prototipo en el canvas."} writing={writing} />
        )}

        {/* Assistant actions stay inside the bubble-less block. */}
        {!isUser && (
          <div className="mt-1.5">
          <AnswerActions text={textContent} at={message.timestamp} isPrivate={message.private}>
            {onRate && (
              <>
                <MsgIconBtn
                  title={rateState === "up" ? "Calificado como buena respuesta" : "Buena respuesta"}
                  onClick={rate}
                >
                  {rateState === "up" ? (
                    <IconThumbUpFilled size={13} className="text-emerald-400" />
                  ) : (
                    <IconThumbUp size={13} />
                  )}
                </MsgIconBtn>
                {rateFeedback && (
                  <span className="text-2xs text-amber-300/80">{rateFeedback}</span>
                )}
              </>
            )}
            {/* Reintentar vive acá, con el resto de las acciones del mensaje:
                abajo de todo era una fila entera para un solo botón. Sólo
                aparece en la última respuesta, que es la única que se puede
                rehacer. */}
            {onRetry && (
              <MsgIconBtn title="Reintentar esta respuesta" onClick={onRetry}>
                <IconRefresh size={13} />
              </MsgIconBtn>
            )}
            {/* El prototipo, en la MISMA fila: con ícono y palabra, porque no
                es una acción más sino la salida del turno. */}
            {artifacts.length > 0 && onOpenArtifact && artifacts.map((a) => (
              <button
                key={a.id}
                type="button"
                onClick={() => onOpenArtifact(a)}
                className="ml-1 inline-flex items-center gap-1 rounded-lg border border-indigo-500/25 bg-indigo-500/10 px-2 py-1 text-2xs font-medium text-indigo-300 transition hover:bg-indigo-500/20"
              >
                <IconCode size={11} />
                Ver prototipo
              </button>
            ))}
            {/* Que contestó la nube se marca al pie y en color, pegado a la hora: arriba
                del texto, como chapita, tapaba el comienzo de la respuesta. */}
            {message.daimon?.source === 'cloud' && (
              <span
                role="img"
                aria-label="Respondió la nube"
                title={`Respondió la nube · ${daimonTitle}`}
                className="flex h-6 w-6 items-center justify-center text-sky-300/80"
              >
                <IconCloud size={13} />
              </span>
            )}
          </AnswerActions>
          </div>
        )}
        {!isUser && message.daimon?.sources && message.daimon.sources.length > 0 && (
          <div className="mt-2 rounded-lg border border-edge bg-field/30 px-3 py-2 text-[11px] text-ink-muted">
            <div className="font-medium text-ink">Fuentes</div>
            <ul className="mt-1 space-y-0.5">
              {message.daimon.sources.map((source, index) => (
                <li key={`${source.sourceId ?? source.document}-${index}`} className="flex flex-wrap gap-x-2">
                  <span className="text-ink">{source.document}</span>
                  {source.pages.length > 0 && <span>{`páginas ${source.pages.join(', ')}`}</span>}
                </li>
              ))}
            </ul>
            {message.daimon.projectName && <div className="mt-1">Proyecto: {message.daimon.projectName}</div>}
          </div>
        )}
        {!isUser && message.daimon?.ragError && !textContent.includes(message.daimon.ragError) && (
          <div role="alert" className="mt-2 text-[11px] text-red-300">{message.daimon.ragError}</div>
        )}
      </div>

      {/* User actions OUTSIDE the bubble, always visible: copy + edit-and-rerun. */}
      {isUser && (
        <div className="mt-1 flex items-center gap-1 pr-1">
          <CopyButton text={textContent} />
          {onEdit && (
            <MsgIconBtn
              title="Editar y reenviar"
              onClick={() => {
                setDraft(textContent);
                setEditing(true);
              }}
            >
              <IconPencil size={13} />
            </MsgIconBtn>
          )}
          {onRetry && (
            <MsgIconBtn title="Reintentar" onClick={onRetry}>
              <IconRefresh size={13} />
            </MsgIconBtn>
          )}
        </div>
      )}
    </div>
  );
}

function MsgIconBtn({
  title,
  onClick,
  children,
}: {
  title: string;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      title={title}
      aria-label={title}
      className="flex h-6 w-6 items-center justify-center rounded-md text-ink-faint transition hover:bg-edge hover:text-ink-soft"
    >
      {children}
    </button>
  );
}

function CopyButton({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);
  const copy = () => {
    navigator.clipboard
      .writeText(text)
      .then(() => {
        setCopied(true);
        window.setTimeout(() => setCopied(false), 1200);
      })
      .catch((err) => logger.error("copy failed:", err));
  };
  return (
    <MsgIconBtn title={copied ? "Copiado" : "Copiar"} onClick={copy}>
      {copied ? <IconCheck size={13} className="text-emerald-400" /> : <IconCopy size={13} />}
    </MsgIconBtn>
  );
}

/** El detalle del turno cerrado, en el tooltip del mensaje: la chapita con el
 *  ritmo se sacó de la vista (era ruido en cada respuesta), pero el número
 *  sigue a un hover de distancia. */
export function timingsTitle(t: NonNullable<NonNullable<ConversationMessage['daimon']>['timings']>): string {
  const f = (v: number | null, unit: string) => (v === null ? '—' : `${v.toLocaleString('es-AR', { maximumFractionDigits: 1 })} ${unit}`);
  return [
    `Generación: ${f(t.decodeTokensPerSecond, 'tok/s')} (${t.completionTokens} tokens, ${f(t.decodeMs === null ? null : t.decodeMs / 1000, 's')})`,
    `Prefill: ${f(t.promptTokensPerSecond, 'tok/s')} (${t.promptTokens} tokens, ${t.cachedTokens} en cache)`,
  ].join('\n');
}
