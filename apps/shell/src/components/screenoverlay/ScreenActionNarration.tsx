import { IconCloud } from "@tabler/icons-react";

import { DialogBubble } from "../bubble/DialogBubble.js";

const BUTTON =
  "rounded-lg px-3 py-1.5 text-xs font-medium transition hover:opacity-85 focus:outline-none focus-visible:ring-2 focus-visible:ring-(--color-crt-eye)/60";

/**
 * Lo que Daimon hace en la pantalla, contado en el globo de la pantallita (§3.4): el plan y cada
 * paso, el Sí/No de lo que pregunta, y el aviso de nube cuando la imagen sale de la máquina
 * (§3.6). Parar corta la corrida; la cruz de al lado no entra en la ventana ancha.
 */
export function ScreenActionNarration({
  line,
  active,
  confirming,
  cloud,
  onAnswer,
  onStop,
  onSpeak,
}: {
  line: string | null;
  active: boolean;
  confirming: boolean;
  /** El modelo de nube que mira la pantalla, o null si se mira en local. */
  cloud: string | null;
  onAnswer: (ok: boolean) => void;
  onStop: () => void;
  onSpeak?: (amplitude: number | null) => void;
}) {
  return (
    <div className="flex h-full flex-1 flex-col justify-center gap-2 pr-4">
      <DialogBubble key={line ?? ""} text={line} thinking={line === null} onSpeak={onSpeak} />
      <div className="flex items-center gap-2">
        {confirming && (
          <>
            <button type="button" onClick={() => onAnswer(true)} className={`${BUTTON} bg-ink text-surface`}>
              Sí
            </button>
            <button type="button" onClick={() => onAnswer(false)} className={`${BUTTON} border border-edge text-ink-soft`}>
              No
            </button>
          </>
        )}
        {active && (
          <button type="button" onClick={onStop} className={`${BUTTON} ml-auto text-red-300 hover:bg-red-500/15`}>
            Parar
          </button>
        )}
      </div>
      {cloud && (
        <span className="flex items-center gap-1.5 text-[11px] text-sky-300">
          <IconCloud size={13} stroke={2} aria-hidden />
          {`Mira con ${cloud} (nube)`}
        </span>
      )}
    </div>
  );
}
