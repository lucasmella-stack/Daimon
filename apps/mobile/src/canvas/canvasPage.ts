import { buildSrcDoc, extractArtifacts, isolatedPage, stripArtifactCode, withCanvasReporter, type ArtifactData } from "@daimon/core";

/**
 * El prototipo listo para la WebView: adentro de un marco sin el origen de nadie, como el lienzo del
 * escritorio. Es HTML que escribió el modelo: no ve la app, ni la llave del teléfono, ni la PC.
 */
export function canvasPage(artifact: ArtifactData): string {
  // `withCanvasReporter` trae el `localStorage` en memoria: sin él, una app que lo usa se corta.
  return isolatedPage(withCanvasReporter(buildSrcDoc(artifact.html)), artifact.title);
}

/** La WebView carga su propia página y nada más: un enlace del prototipo no la lleva a otro lado. */
export function canvasMayLoad(url: string): boolean {
  return url === "about:blank" || url === "about:srcdoc" || url.startsWith("data:text/html");
}

/** Una respuesta partida en lo que se lee y los prototipos que se abren aparte. */
export function splitAnswer(content: string): { prose: string; artifacts: ArtifactData[] } {
  const artifacts = extractArtifacts(content);
  return { prose: artifacts.length > 0 ? stripArtifactCode(content) : content, artifacts };
}

/** Con qué empieza el pedido cuando se elige «Crear en el canvas» en el `+`. */
export const CANVAS_DRAFT = "Creá una app o web y mostrámela en el canvas: ";

/** Lo que ya se había escrito no se pierde: queda como el pedido. */
export function canvasDraft(draft: string): string {
  const rest = draft.trim();
  return rest.startsWith(CANVAS_DRAFT.trim()) ? draft : `${CANVAS_DRAFT}${rest}`;
}
