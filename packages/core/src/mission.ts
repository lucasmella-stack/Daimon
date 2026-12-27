/** Lo que termina en punto y no cierra una frase. */
const ABBREVIATION = /(?:^|[\s(«"])(?:ej|etc|sr|sra|dr|dra|vs|aprox|máx|mín|núm|pág|ud|uds|[a-záéíóúñ])\.$/i;
/** Con dos frases, un párrafo ya se lee bien. */
const MIN_SENTENCES = 3;

function sentences(text: string): string[] {
  const out: string[] = [];
  let from = 0;
  for (const match of text.matchAll(/[.!?…]["»)]?\s+(?=[A-ZÁÉÍÓÚÑ¿¡«"(])/g)) {
    const end = match.index + match[0].trimEnd().length;
    const piece = text.slice(from, end);
    if (ABBREVIATION.test(piece)) continue;
    out.push(piece.trim());
    from = match.index + match[0].length;
  }
  out.push(text.slice(from).trim());
  return out.filter(Boolean);
}

/**
 * La misión de un bot, para leerla: los modelos la escribían en un solo bloque. La primera
 * frase queda arriba, como resumen, y cada una de las demás en su renglón con «- ». No cambia ni una
 * palabra, y una que ya viene con renglones se deja como está.
 */
export function tidyMission(mission: string): string {
  const text = mission.trim();
  if (text.includes("\n")) return text;
  const parts = sentences(text);
  if (parts.length < MIN_SENTENCES) return text;
  const [summary, ...rest] = parts;
  return `${summary}\n\n${rest.map((part) => `- ${part}`).join("\n")}`;
}
