/**
 * Si lo que se le dice a la pantallita es una orden de hacer algo en la pantalla ("arreglá
 * esto", "cerrá esta pestaña"): entonces, con las manos prendidas en Ajustes, Daimon lo hace
 * con el mouse y el teclado (fases 4–5 del acompañante). Si no, es charla y va al chat.
 *
 * Ante la duda, NO: al revés que en Work (`workIntent.ts`), en la pantallita lo normal es
 * charlar, y equivocarse para este lado mueve el mouse sin que se lo pidan.
 */
import { DESCRIBING, HANDS_OFF, words } from './workIntent';

/** Órdenes e infinitivos de hacer algo en la pantalla (sin tildes: el texto se normaliza). */
const ORDERS = new Set([
  'arregla', 'arreglar', 'arreglalo', 'cerra', 'cerrar', 'cerrala', 'cerralo', 'escribi', 'escribir', 'completa',
  'completar', 'completalo', 'pone', 'poner', 'ponele', 'cambia', 'cambiar', 'cambialo', 'borra', 'borrar',
  'borralo', 'elimina', 'eliminar', 'manda', 'mandar', 'mandale', 'mandalo', 'envia', 'enviar', 'aprieta', 'apreta',
  'apretar', 'copia', 'copiar', 'copialo', 'pega', 'pegar', 'pegalo', 'guarda', 'guardar', 'guardalo', 'abri',
  'abrir', 'abrilo', 'toca', 'tocar', 'tocalo', 'clickea', 'cliquea', 'selecciona', 'seleccionar', 'activa',
  'activar', 'desactiva', 'desactivar', 'agrega', 'agregar', 'reemplaza', 'reemplazar', 'corregi', 'corregir',
  'move', 'mover', 'mueve', 'instala', 'instalar', 'descarga', 'descargar', 'baja', 'bajar', 'subi', 'subir',
  'achica', 'agranda', 'minimiza', 'maximiza',
]);

/** Delante de un infinitivo estas palabras lo vuelven descripción: "el botón de guardar", "el botón guardar". */
const NAMING = new Set(['de', 'del', 'para', 'al', 'sin', 'boton', 'opcion', 'tecla', 'menu', 'icono', 'pestana']);

/** Pedir que le expliquen algo nombra la acción sin pedirla: "explicame cómo cerrar esto". */
const ASKING = new Set(['explicame', 'contame', 'decime', 'ensename', 'mostrame', 'como']);

/** Una pregunta es una orden sólo si pide por favor: "¿podés cerrar esta ventana?". */
const POLITE = new Set(['podes', 'podrias', 'puedes', 'podria', 'podrian']);

/** "No hagas clic en guardar": lo que se nombra es lo que NO hay que hacer. */
const FORBIDDING =
  /\bno (hagas|toques|cierres|borres|mandes|envies|aprietes|apretes|cambies|pongas|abras|guardes|copies|pegues|escribas|elimines|muevas|instales|descargues|selecciones|actives|desactives)\b/;

/**
 * Buscar es orden sólo si dice dónde: en internet se busca con el navegador de la pantalla, pero
 * "buscá en mis notas" o "buscame un ejemplo" no piden mover el mouse.
 */
const SEARCH = new Set([
  'busca', 'buscar', 'buscalo', 'buscala', 'buscame', 'buscamelo', 'googlea', 'googlear', 'averigua', 'averiguar',
]);
const ON_THE_WEB = new Set(['internet', 'google', 'web', 'navegador', 'online']);

/** Googlear ya dice dónde. */
const SEARCH_ON_THE_WEB = new Set(['googlea', 'googlear']);

function searchesTheWeb(tokens: string[]): boolean {
  if (tokens.some((word) => SEARCH_ON_THE_WEB.has(word))) return true;
  return tokens.some((word) => SEARCH.has(word)) && tokens.some((word) => ON_THE_WEB.has(word));
}

function orders(word: string, before: string): boolean {
  if (!ORDERS.has(word) || DESCRIBING.has(before)) return false;
  return !(word.endsWith('r') && NAMING.has(before));
}

const CLICK = new Set(['clic', 'click']);
/** Entre el verbo y el clic: "hacé un clic", "hacé doble clic", "dale un click". */
const CLICK_COUNT = new Set(['un', 'doble', 'dos']);

/**
 * "hacé clic en guardar", "hacé un clic", "dale clic al botón": "hace" o "dale" solos no ordenan nada
 * ("dale, gracias"), con el clic al lado sí. Antes sólo contaba "hace clic" y el resto iba a la charla (18/12).
 */
function asksToClick(tokens: string[]): boolean {
  return tokens.some((word, index) => {
    if (word !== 'hace' && word !== 'dale') return false;
    const next = tokens[index + 1] ?? '';
    return CLICK.has(next) || (CLICK_COUNT.has(next) && CLICK.has(tokens[index + 2] ?? ''));
  });
}

function isBareQuestion(text: string, tokens: string[]): boolean {
  return /[?¿]/.test(text) && !tokens.some((word) => POLITE.has(word));
}

function forbidsActing(tokens: string[]): boolean {
  const said = tokens.join(' ');
  return HANDS_OFF.test(said) || FORBIDDING.test(said);
}

/**
 * Si pide buscar en internet. El chat escrito lo usa para mandar la búsqueda a la compu de verdad
 * cuando las manos están prendidas, igual que Alt+Z.
 */
export function asksToSearchTheWeb(text: string): boolean {
  const tokens = words(text);
  // "buscalo en internet y mostrame": mostrar es lo que se pide que haga, no una pregunta.
  return !forbidsActing(tokens) && searchesTheWeb(tokens) && !isBareQuestion(text, tokens);
}

export function detectScreenAction(text: string): boolean {
  const tokens = words(text);
  if (forbidsActing(tokens)) return false;
  if (asksToSearchTheWeb(text)) return true;
  const bareQuestion = isBareQuestion(text, tokens);
  if (tokens.some((word) => ASKING.has(word))) return false;
  if (bareQuestion) return false;
  if (asksToClick(tokens)) return true;
  return tokens.some((word, index) => orders(word, tokens[index - 1] ?? ''));
}
