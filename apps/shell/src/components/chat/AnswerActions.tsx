import { useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { IconArrowsSplit2, IconCheck, IconCopy, IconPin, IconPinFilled, IconPlayerStop, IconVolume } from "@tabler/icons-react";

import { answerTime, useNow } from "../../app/answerTime";
import { AnswerVoiceContext } from "../../app/answerVoice";
import { logger } from "../../app/logger";

interface AnswerActionsProps {
  /** Lo que Daimon contestó: es lo que se copia y lo que se lee. */
  text: string;
  /** Cuándo lo contestó (ms). Sin dato no se muestra la hora. */
  at?: number | null;
  /** Abre una sesión nueva que arranca con esta respuesta como contexto. Sin esto no se ofrece. */
  onFork?: () => void;
  /** La sesión de esta respuesta está fijada arriba en la lista; el botón la fija o la suelta. */
  pinned?: boolean;
  onTogglePin?: () => void;
  /** Otras acciones de esa respuesta (calificar, reintentar): van entre los botones y la hora. */
  children?: ReactNode;
  /** Se contestó con cosas personales: leerla no puede mandar el texto a una voz de nube. */
  isPrivate?: boolean;
}

/**
 * Los botones al pie de lo que contesta Daimon, iguales en el chat y en el Editor: copiar,
 * bifurcar y fijar (donde hay sesión), leer en voz alta y la hora.
 */
export function AnswerActions({ text, at, onFork, pinned = false, onTogglePin, children, isPrivate = false }: AnswerActionsProps) {
  return (
    <div data-answer-actions className="flex items-center gap-1">
      <CopyButton text={text} />
      {onFork && (
        <AnswerIconButton title="Seguir desde acá en una sesión nueva" onClick={onFork}>
          <IconArrowsSplit2 size={13} />
        </AnswerIconButton>
      )}
      {onTogglePin && (
        <AnswerIconButton title={pinned ? "Soltar la sesión" : "Fijar la sesión arriba"} onClick={onTogglePin}>
          {pinned ? <IconPinFilled size={13} /> : <IconPin size={13} />}
        </AnswerIconButton>
      )}
      <SpeakButton text={text} isPrivate={isPrivate} />
      {children}
      {typeof at === "number" && at > 0 && <AnswerTime at={at} />}
    </div>
  );
}

export function AnswerIconButton({ title, onClick, children }: { title: string; onClick: () => void; children: ReactNode }) {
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

/** `text` puede ser una función: lo que hay en pantalla recién se lee al tocarlo. */
export function CopyButton({ text }: { text: string | (() => string) }) {
  const [copied, setCopied] = useState(false);
  const copy = () => {
    navigator.clipboard
      .writeText(typeof text === "string" ? text : text())
      .then(() => {
        setCopied(true);
        window.setTimeout(() => setCopied(false), 1200);
      })
      .catch((err) => logger.error("copy failed:", err));
  };
  return (
    <AnswerIconButton title={copied ? "Copiado" : "Copiar"} onClick={copy}>
      {copied ? <IconCheck size={13} className="text-emerald-400" /> : <IconCopy size={13} />}
    </AnswerIconButton>
  );
}

/** Si la voz nunca arranca (motor caído), el botón vuelve solo a su estado. */
const NEVER_STARTED_MS = 20_000;

function SpeakButton({ text, isPrivate }: { text: string; isPrivate: boolean }) {
  const voice = useContext(AnswerVoiceContext);
  // Esta respuesta es la que se pidió leer; `started` dice si la voz ya arrancó con ella.
  const [reading, setReading] = useState(false);
  const started = useRef(false);
  const busy = voice?.busy ?? false;
  useEffect(() => {
    if (!reading) return;
    if (busy) {
      started.current = true;
      return;
    }
    // Arrancó y se calló: terminó, o la cortó otra lectura.
    if (started.current) {
      setReading(false);
      return;
    }
    const timer = window.setTimeout(() => setReading(false), NEVER_STARTED_MS);
    return () => window.clearTimeout(timer);
  }, [reading, busy]);
  if (!voice) return null;
  const toggle = () => {
    if (reading) {
      setReading(false);
      voice.stop();
      return;
    }
    started.current = false;
    setReading(true);
    voice.speak(text, { private: isPrivate });
  };
  return (
    <AnswerIconButton title={reading ? "Dejar de leer" : "Leer en voz alta"} onClick={toggle}>
      {reading ? <IconPlayerStop size={13} /> : <IconVolume size={13} />}
    </AnswerIconButton>
  );
}

function AnswerTime({ at }: { at: number }) {
  const now = useNow();
  return (
    <time dateTime={new Date(at).toISOString()} title={new Date(at).toLocaleString("es-AR", { hourCycle: "h23" })} className="ml-1 text-2xs text-ink-faint">
      {answerTime(at, now)}
    </time>
  );
}
