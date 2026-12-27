import type { BubbleState } from "@daimon/core";

const STATE_LABELS: Record<BubbleState, string> = {
  idle: "esperando",
  listening: "te escucho",
  thinking: "pensando",
  speaking: "hablando",
};

/**
 * La voz avanzada prendida en la charla de un bot. En el chat principal se nota porque aparece
 * Daimon grande; acá sólo estaba la cara chiquita del botón, y no se sabía si estaba prendida.
 */
export function BotVoiceStatus({ name, state, onStop }: { name: string; state: BubbleState; onStop: () => void }) {
  return (
    <div role="status" data-bot-voice="" className="mx-auto mb-2 flex max-w-2xl items-center gap-2 px-1 text-xs text-ink-muted">
      <span className="h-2 w-2 shrink-0 animate-pulse rounded-full bg-(--color-crt-eye)" aria-hidden />
      <span>
        Voz con {name}: {STATE_LABELS[state]}
      </span>
      <button type="button" onClick={onStop} className="ml-auto text-ink-faint hover:text-ink-soft">
        Apagar
      </button>
    </div>
  );
}
