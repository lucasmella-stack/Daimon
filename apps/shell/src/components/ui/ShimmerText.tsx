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
        {words(text).map(({ word, start }) => (
          <span key={start} className="whitespace-nowrap">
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
        ))}
      </span>
    </>
  );
}

/**
 * Cada palabra con el espacio que la sigue, y dónde arranca: las letras sueltas son inline-block y sin
 * este agrupado el renglón se corta en el medio de una palabra («documento / s»).
 */
function words(text: string): { word: string; start: number }[] {
  const result: { word: string; start: number }[] = [];
  let start = 0;
  for (const word of text.match(/\S+\s*|\s+/g) ?? []) {
    result.push({ word, start });
    start += Array.from(word).length;
  }
  return result;
}
