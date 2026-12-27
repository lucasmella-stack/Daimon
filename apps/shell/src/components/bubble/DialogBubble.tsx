import { useEffect, useMemo, useRef, useState } from "react";

import { prefersReducedMotion } from "../avatar/motion";
import { charAmplitude, charDelay, PAGE_CHARS, pagePauseMs, splitPages } from "./dialogText";

/** Una opción dentro de la caja, como el «Sí / No» de los juegos. */
export interface DialogChoice {
  label: string;
  onSelect: () => void;
  disabled?: boolean;
}

/**
 * El globo de diálogo de Daimon, como en Zelda o Pokémon: la respuesta se
 * escribe letra por letra, crece hasta unas cuatro líneas y pagina. Un clic
 * mientras escribe completa la página; con la página completa, pasa a la
 * siguiente, y si no tocás nada avanza solo cuando dio tiempo a leerla. El ▼ titila cuando hay
 * más; en la última, el ▲ avisa que un clic vuelve a la primera.
 *
 * Los lectores de pantalla reciben la respuesta entera en una región aparte:
 * el tipeo es un efecto visual, no la forma de leerla.
 */
export function DialogBubble({
  text,
  thinking = false,
  thinkingLabel,
  autoAdvanceMs = 3000,
  onSpeak,
  lifted = false,
  choices,
  privado = false,
}: {
  /** La respuesta, o `null` si todavía no llegó. */
  text: string | null;
  /** Daimon está pensando: los puntitos en vez de texto. */
  thinking?: boolean;
  /** Qué está haciendo mientras piensa, al lado de los puntitos. Sin esto, sólo los puntitos. */
  thinkingLabel?: string;
  /** La pausa mínima antes de pasar sola de página; una página larga espera lo que lleva leerla. */
  autoAdvanceMs?: number;
  /**
   * Cuánto abrir los ojos del monitor con cada letra (0 a 1): así Daimon mueve
   * los ojos mientras escribe, como si hablara. `null` = terminó de hablar.
   */
  onSpeak?: (amplitude: number | null) => void;
  /**
   * Un tono más claro que el resto de la app: la ayuda flota sobre la interfaz y con el mismo
   * color no se distinguía.
   */
  lifted?: boolean;
  /** Las opciones adentro de la caja (los avisos del monitorcito: «Sí», «No», «Entendido»). */
  choices?: DialogChoice[];
  /** El texto salió de datos privados: va marcado para que el Observador no lo lea. */
  privado?: boolean;
}) {
  const skin = lifted ? "gb-box gb-lifted" : "gb-box";
  const pages = useMemo(() => (text ? splitPages(text, PAGE_CHARS) : []), [text]);
  const [page, setPage] = useState(0);
  const [shown, setShown] = useState(0);
  /** La página que el clic completó: su tipeo se corta ahí. */
  const [skipped, setSkipped] = useState(-1);
  const reduced = prefersReducedMotion();
  const speak = useRef(onSpeak);
  speak.current = onSpeak;
  /** Hasta dónde se escribió: si la respuesta crece mientras llega, el tipeo sigue desde ahí. */
  const shownNow = useRef(0);
  shownNow.current = shown;
  const previous = useRef<string | null>(null);
  /** Cuántas veces volvió a cero: el tipeo arranca de nuevo aunque la página se llame igual. */
  const [restarts, setRestarts] = useState(0);

  // Una respuesta nueva empieza de cero; la misma que sigue llegando (18/12, la nube a pedazos), no.
  useEffect(() => {
    const before = previous.current;
    previous.current = text;
    if (before && text && text.startsWith(before)) return;
    setPage(0);
    setShown(0);
    setSkipped(-1);
    setRestarts((n) => n + 1);
  }, [text]);

  const current = pages[page] ?? "";
  const done = reduced || skipped === page || shown >= current.length;
  const last = page >= pages.length - 1;
  const several = pages.length > 1;

  // El tipeo: una cadena de temporizadores por página, no un efecto por letra.
  useEffect(() => {
    if (reduced || skipped === page || !current) return;
    let count = Math.min(shownNow.current, current.length);
    if (count >= current.length) return;
    let id = 0;
    const step = () => {
      count += 1;
      setShown(count);
      const char = current[count - 1]!;
      speak.current?.(charAmplitude(char));
      // La última letra también se ve un instante con la boca abierta; después, quieto.
      id = window.setTimeout(count < current.length ? step : () => speak.current?.(null), charDelay(char));
    };
    id = window.setTimeout(step, 0);
    return () => {
      window.clearTimeout(id);
      speak.current?.(null);
    };
  }, [current, page, reduced, skipped, restarts]);

  // Con la página completa y más por leer, avanza solo después de la pausa.
  useEffect(() => {
    if (!done || last) return;
    const id = window.setTimeout(() => {
      setPage((p) => p + 1);
      setShown(0);
    }, pagePauseMs(current, autoAdvanceMs));
    return () => window.clearTimeout(id);
  }, [autoAdvanceMs, current, done, last, page]);

  const advance = () => {
    if (!done) {
      setSkipped(page);
      setShown(current.length);
      return;
    }
    if (!last) {
      setPage((p) => p + 1);
      setShown(0);
    } else if (several) {
      // Lo de las páginas anteriores no se pierde: desde la última se vuelve a leer de arriba.
      setPage(0);
      setShown(0);
      setSkipped(-1);
    }
  };

  // La caja de diálogo de las Game Boy: una línea clara pareja, las esquinas
  // redondeadas y la flecha adentro. Va al costado del monitor, así que no lleva colita.
  return (
    <div className="relative w-full">
      {thinking || !text ? (
        <div aria-label="Daimon está pensando" className={`flex min-h-12 items-center gap-1 px-4 py-2 ${skin}`}>
          {[0, 1, 2].map((i) => (
            <span
              key={i}
              className="dialog-dot h-1.5 w-1.5 bg-ink-muted"
              style={{ animationDelay: `${i * 160}ms` }}
            />
          ))}
          {thinkingLabel && <span className="ml-2 text-sm text-ink-muted">{thinkingLabel}</span>}
        </div>
      ) : (
        <div className={skin}>
        <button
          type="button"
          onClick={advance}
          aria-label={
            !last
              ? "Respuesta de Daimon: tocá para seguir"
              : several
                ? "Respuesta de Daimon: tocá para volver al principio"
                : "Respuesta de Daimon"
          }
          className={`relative block w-full px-4 pt-3 text-left ${choices?.length ? "pb-2" : "pb-5"}`}
        >
          {/* Lo que falta escribir ocupa su lugar invisible: así una palabra no
              arranca al final de una línea y salta a la siguiente a mitad de tipeo. */}
          <p aria-hidden data-private={privado ? "" : undefined} className="min-h-5 whitespace-pre-wrap text-sm leading-relaxed text-ink">
            <span data-testid="dialog-text">{done ? current : current.slice(0, shown)}</span>
            {!done && <span className="invisible">{current.slice(shown)}</span>}
          </p>
          {done && !last && (
            <span data-testid="dialog-more" aria-hidden className="dialog-more absolute bottom-1 right-3 text-xs text-ink">
              ▼
            </span>
          )}
          {done && last && several && (
            <span data-testid="dialog-back" aria-hidden className="absolute bottom-1 right-3 text-xs text-ink-faint">
              ▲
            </span>
          )}
        </button>
        {choices && choices.length > 0 && (
          // Las opciones de los juegos: abajo a la derecha, adentro de la caja, con el ▸ al apuntar.
          <div role="group" aria-label="Opciones" className="flex justify-end gap-1 px-3 pb-2.5">
            {choices.map((choice) => (
              <button
                key={choice.label}
                type="button"
                disabled={choice.disabled}
                onClick={choice.onSelect}
                className="group flex items-center gap-1 rounded px-2 py-0.5 text-sm font-semibold text-ink transition hover:bg-ink/10 focus-visible:bg-ink/10 disabled:cursor-wait disabled:opacity-40"
              >
                <span aria-hidden className="opacity-0 group-hover:opacity-100 group-focus-visible:opacity-100">▸</span>
                {choice.label}
              </button>
            ))}
          </div>
        )}
        </div>
      )}
      <p role="status" data-private={privado ? "" : undefined} className="sr-only">
        {text ?? ""}
      </p>
    </div>
  );
}

