import { useEffect, useState } from "react";

import type { ChatTurnPhase } from "../../hooks/useChat";

/** Las frases ROTAN mientras dura la fase: la espera se hace corta si Daimon te habla como
 * un compañero y no como una barra de progreso. Variedad pan-hispana a propósito (rioplatense,
 * mexicano, caribeño, andino, peninsular, chileno) — Daimon habla español, no UN español.
 * Si el navegador está en inglés, usa el set en inglés. */
const PHASE_COPY_ES: Record<ChatTurnPhase, { label: string; phrases: string[]; tone: string }> = {
  idle: { label: "Listo", phrases: ["sin turno activo"], tone: "text-zinc-300" },
  listening: {
    label: "Escuchando",
    phrases: ["te escucho", "capturando tu voz", "dale que te sigo", "cuéntame", "te oigo, dale"],
    tone: "text-emerald-200",
  },
  transcribing: {
    label: "Transcribiendo",
    phrases: ["pasando voz a texto", "poniendo en palabras lo que dijiste", "descifrando el audio"],
    tone: "text-emerald-200",
  },
  routing: {
    label: "Preparando contexto",
    phrases: [
      "ordenando historial, spore y herramientas",
      "viendo de qué venía la mano",
      "eligiendo con qué atacar esto",
      "acomodando las piezas",
      "revisando qué tengo a mano",
    ],
    tone: "text-cyan-200",
  },
  local_thinking: {
    label: "Pensando",
    phrases: [
      "preparando una respuesta",
      "atando cabos",
      "buscándole la vuelta",
      "dándole una pensadita",
      "ahorita lo resuelvo",
      "dame un momentico",
      "dándole al coco",
      "al tiro te respondo",
      "masticando la idea",
      "pensando en voz baja",
      "cavilando un poco",
      "ya mero lo tengo",
    ],
    tone: "text-amber-700 dark:text-amber-200",
  },
  rag_retrieving: {
    label: "Buscando en el proyecto",
    phrases: [
      "revisando los documentos del proyecto",
      "buscando dónde dice eso",
      "rastreando las fuentes",
      "leyendo entre los papeles",
    ],
    tone: "text-fuchsia-200",
  },
  quality_gate: {
    label: "Evaluando calidad",
    phrases: [
      "decidiendo si hace falta nube",
      "releyéndome antes de mandarlo",
      "chequeando que no sea cualquiera",
      "dándole una repasada",
    ],
    tone: "text-amber-200",
  },
  cloud_escalating: {
    label: "Escalando a nube",
    phrases: [
      "el local pidió respaldo",
      "llamando a los refuerzos",
      "pidiendo una mano arriba",
      "esta va para el equipo grande",
    ],
    tone: "text-sky-200",
  },
  cloud_thinking: {
    label: "Pensando",
    phrases: [
      "resolviendo con ayuda",
      "esta me costó, eh",
      "consultándolo con la almohada rápida",
      "pidiendo una segunda opinión",
      "dándole vueltas con refuerzos",
    ],
    tone: "text-amber-700 dark:text-amber-200",
  },
  speaking: {
    label: "Hablando",
    phrases: ["respuesta en voz", "te lo cuento", "poniéndole voz", "ahí te va"],
    tone: "text-indigo-200",
  },
  complete: { label: "Respuesta lista", phrases: ["turno cerrado"], tone: "text-emerald-200" },
  error: {
    label: "Error",
    phrases: ["el turno no terminó bien", "esto se me rompió", "no salió, perdón", "se me chispoteó"],
    tone: "text-rose-200",
  },
};

const PHASE_COPY_EN: Record<ChatTurnPhase, { label: string; phrases: string[]; tone: string }> = {
  idle: { label: "Ready", phrases: ["no active turn"], tone: "text-zinc-300" },
  listening: {
    label: "Listening",
    phrases: ["I'm listening", "capturing your voice", "go on, I'm with you"],
    tone: "text-emerald-200",
  },
  transcribing: {
    label: "Transcribing",
    phrases: ["turning speech into text", "putting your words down", "decoding the audio"],
    tone: "text-emerald-200",
  },
  routing: {
    label: "Preparing context",
    phrases: [
      "lining up history, spore and tools",
      "checking where we left off",
      "picking the right tool for this",
      "getting my ducks in a row",
    ],
    tone: "text-cyan-200",
  },
  local_thinking: {
    label: "Thinking",
    phrases: [
      "putting a reply together",
      "connecting the dots",
      "chewing on it",
      "give me a sec",
      "working it out",
      "mulling it over",
      "thinking out loud, quietly",
      "cooking something up",
    ],
    tone: "text-amber-700 dark:text-amber-200",
  },
  rag_retrieving: {
    label: "Searching the project",
    phrases: [
      "going through the project's documents",
      "looking for where that's written",
      "tracing the sources",
      "reading through the pages",
    ],
    tone: "text-fuchsia-200",
  },
  quality_gate: {
    label: "Quality check",
    phrases: [
      "deciding if this needs the cloud",
      "re-reading myself before sending",
      "making sure it's not sloppy",
    ],
    tone: "text-amber-200",
  },
  cloud_escalating: {
    label: "Escalating to cloud",
    phrases: ["local asked for backup", "calling in reinforcements", "phoning a friend"],
    tone: "text-sky-200",
  },
  cloud_thinking: {
    label: "Thinking",
    phrases: [
      "working it out with backup",
      "this one's a tough one",
      "getting a second opinion",
    ],
    tone: "text-amber-700 dark:text-amber-200",
  },
  speaking: {
    label: "Speaking",
    phrases: ["reading it out", "here it comes", "giving it a voice"],
    tone: "text-indigo-200",
  },
  complete: { label: "Done", phrases: ["turn finished"], tone: "text-emerald-200" },
  error: {
    label: "Error",
    phrases: ["that turn didn't end well", "something broke on my end", "sorry, that one failed"],
    tone: "text-rose-200",
  },
};

// Sin config de idioma propia en la app: el locale del navegador decide.
// (Constante de módulo: el locale no cambia en medio de una sesión.)
const PHASE_COPY = (typeof navigator !== "undefined" &&
  navigator.language?.toLowerCase().startsWith("es"))
  ? PHASE_COPY_ES
  : PHASE_COPY_EN;

const PHRASE_MS = 2400;

/**
 * Visible advanced-turn state. It intentionally exposes the useful silence:
 * route, local draft, quality gate, the cloud (Nube mode), then speaking.
 */
export function ThinkingIndicator({
  phase = "local_thinking",
  phaseLabel,
  startedAt,
}: {
  phase?: ChatTurnPhase;
  phaseLabel?: string;
  startedAt?: number | null;
}) {
  const [elapsed, setElapsed] = useState(0);
  const [pulseIndex, setPulseIndex] = useState(0);
  const copy = PHASE_COPY[phase];
  const phrases = copy.phrases;
  const detail = phrases[pulseIndex % phrases.length];

  useEffect(() => {
    const started = startedAt ?? Date.now();
    const update = () => setElapsed(Math.max(0, (Date.now() - started) / 1000));
    update();
    const timer = window.setInterval(update, 100);
    return () => window.clearInterval(timer);
  }, [startedAt]);

  // Antes iba `% 3` contra un detalle FIJO: rotaba sobre la misma frase. Ahora el índice
  // avanza libre y en el render se moduliza por la cantidad de frases de la fase.
  useEffect(() => {
    const rotate = window.setInterval(() => setPulseIndex((i) => i + 1), PHRASE_MS);
    return () => window.clearInterval(rotate);
  }, []);

  // El nombre de la fase NO se escribe: la frase que rota lo dice en criollo. Quedan los
  // ojitos + cronómetro + frase; el nombre vive en el tooltip para quien lo busque.
  return (
    <div
      className={`flex flex-wrap items-center gap-2 px-1 py-2 text-sm ${copy.tone}`}
      title={phaseLabel ?? copy.label}
    >
      <ThinkingEyes />
      <span className="tabular-nums font-medium text-ink-muted">{elapsed.toFixed(1)}s</span>
      <span key={`${phase}-${pulseIndex}`} className="font-medium text-ink-muted animate-pulse">
        {detail}
      </span>
    </div>
  );
}

/**
 * Los dos ojos del personaje, girando y cambiando de forma mientras piensa (en
 * lugar de la lamparita, como el asterisco de Claude Code). Toman el color de los ojos elegido
 * en Ajustes (`--color-crt-eye-glow`); la animación vive en `index.css` (`.thinking-eyes`).
 */
export function ThinkingEyes() {
  return (
    <span data-thinking-eyes="" aria-hidden="true" className="thinking-eyes">
      <span data-thinking-eye="" className="thinking-eye" style={{ "--side": -1 } as React.CSSProperties} />
      <span data-thinking-eye="" className="thinking-eye" style={{ "--side": 1 } as React.CSSProperties} />
    </span>
  );
}
