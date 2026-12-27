/**
 * «Conectá la API de AI/ML…»: conectar una API de modelos lo hace la Charla, no Work (16/12).
 *
 * En Work el agente sólo puede conectar si escribe, y lee la clave dentro de la carpeta: en Descargas
 * (siempre consulta) con la clave en Documentos, el pedido derrapaba sin hacer nada. La Charla lo
 * resuelve con `conectar_proveedor` del host, que lee la ruta que se le da.
 *
 * Es la misma palabra que dispara esa herramienta en el host (`tools/connect_provider.py`, `_ASK`);
 * si cambia allá, cambia acá.
 */
const ASK = /(?:^|[^\p{L}])conect(?:a|á|ate|áte|ame|ar|alo)(?![\p{L}])/iu;
/** Que hable de una API, una clave o un proveedor de modelos, no de «conectá el bluetooth». */
const ABOUT_A_PROVIDER = /\b(?:api|apis|clave|key|proveedor|aiml|aimlapi|groq|together|mistral|openrouter|deepseek)\b/i;

export function asksToConnectProvider(text: string): boolean {
  return ASK.test(text) && ABOUT_A_PROVIDER.test(text);
}
