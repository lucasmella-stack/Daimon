/**
 * Lo que se escribe en la barra del Navegador, como dirección: la misma regla en el escritorio (el
 * panel Navegador y su lado en Rust) y en el teléfono. Sin esquema es https, salvo esta máquina
 * (`localhost:5173`: un servidor de desarrollo no tiene certificado); con espacios no es una
 * dirección (`null`); sólo http y https.
 */
/** `daimon.localhost` queda afuera: ése sí va con certificado. */
const LOCAL = /^(localhost|127\.0\.0\.1)(?=[:/?#]|$)/i;

export function normalizeUrl(raw: string): string | null {
  const text = raw.trim();
  if (!text || /\s/.test(text)) return null;
  const candidate = /:\/\//.test(text) ? text : `${LOCAL.test(text) ? "http" : "https"}://${text}`;
  try {
    const url = new URL(candidate);
    if (url.protocol !== "http:" && url.protocol !== "https:") return null;
    return url.toString();
  } catch {
    return null;
  }
}
