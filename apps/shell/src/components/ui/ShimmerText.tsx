import { Fragment } from "react";

/**
 * Un texto cuyas letras pasan de la tinta a la tinta apagada una detrás de otra: el brillo del saludo de
 * MonkeyGrab. Sólo color, sin movimiento; con movimiento reducido queda quieto. Para el
 * lector de pantalla es una sola palabra: las letras sueltas van ocultas.
 */
export function ShimmerText({ text }: { text: string }) {
  return (
    <>
      <span className="sr-only">{text}</span>
      <span aria-hidden>
        {words(text).map(({ word, start }, index) => (
          <Fragment key={start}>
            {index > 0 && " "}
            <span className="whitespace-nowrap">
              {Array.from(word).map((char, offset) => (
                <span
                  key={offset}
                  className="shimmer-char"
                  style={{ animationDelay: `${(start + offset) * 0.12}s` }}
                >
                  {char}
                </span>
              ))}
            </span>
          </Fragment>
        ))}
      </span>
    </>
  );
}

/**
 * Cada palabra y dónde arranca: las letras sueltas son inline-block y sin este agrupado el renglón se
 * corta en el medio de una palabra («documento / s»). El espacio va afuera del grupo: adentro,
 * WebKitGTK no corta entre palabras y el título se sale de la columna.
 */
function words(text: string): { word: string; start: number }[] {
  return Array.from(text.matchAll(/\S+/g), (match) => ({ word: match[0], start: Array.from(text.slice(0, match.index)).length }));
}
