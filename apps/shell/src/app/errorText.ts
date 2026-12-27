/** Lo que tiran el navegador y el sistema, en inglés, y cómo se le dice a la persona. */
const KNOWN: readonly (readonly [RegExp, string])[] = [
  [
    /^(load failed|failed to fetch|fetch failed\b.*|network ?error\b.*|network request failed|the network connection was lost\.?|could not connect to .*)$/i,
    "No me pude conectar con Daimon. Fijate que esté prendido y probá de nuevo.",
  ],
  [/^((the |this )?(operation|request|signal)?\s*(timed out|timeout)\.?|timeout of \d+ ?ms exceeded)$/i, "Tardó demasiado en contestar. Probá de nuevo."],
  [/^(((the |this )?operation|(the )?request) was (aborted|cancell?ed)\.?|fetch is aborted|signal is aborted without reason|the user aborted a request\.?)$/i, "Se cortó antes de terminar."],
  [/^(internal server error|bad gateway|service unavailable|gateway time-?out)$/i, "Daimon tuvo un problema adentro. Probá de nuevo."],
  [/^not found$/i, "Eso ya no está."],
  [/^(unauthorized|forbidden|not authenticated)$/i, "No tenés permiso para esto. Probá cerrar sesión y entrar de nuevo."],
  [/(is not valid json|unexpected end of json|json parse error|unexpected token)/i, "Daimon contestó algo que no pude leer. Probá de nuevo."],
  [/(quota ?exceeded|quota has been exceeded)/i, "No queda lugar para guardar."],
  [/^(permission denied|the request is not allowed by the user agent\b.*)$/i, "El sistema no me dio permiso."],
  [/^requested device not found$/i, "No encontré el dispositivo: fijate que esté conectado."],
];

/** Un error conocido en castellano. Uno que no conoce queda como vino: el detalle sirve para arreglarlo. */
export function inSpanish(message: string): string {
  const text = message.trim();
  const status = /^(?:request failed: )?(?:http(?: error)?|error|status)[:\s]*(\d{3})$/i.exec(text)?.[1];
  if (status) return `Daimon contestó con un error (${status}). Probá de nuevo.`;
  return KNOWN.find(([pattern]) => pattern.test(text))?.[1] ?? message;
}

/** El texto de un rechazo; `unknown` porque una promesa rechaza con lo que sea. */
export function errorText(cause: unknown): string {
  return messageOf(cause, "el host no respondió");
}

/**
 * El motivo de un rechazo para mostrarle a la persona, en castellano. Sin motivo va `fallback`; sin
 * `fallback`, lo que se haya tirado si es un texto (los comandos de Rust rechazan así).
 */
export function messageOf(error: unknown, fallback?: string): string {
  if (error instanceof Error && error.message) return inSpanish(error.message);
  if (fallback !== undefined) return fallback;
  return typeof error === "string" && error.trim() ? inSpanish(error) : "Algo falló. Probá de nuevo.";
}
