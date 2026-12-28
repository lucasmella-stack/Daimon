/**
 * Qué quiere un pedido del chat en modo Work: leer el repo y contestar (`ask`, el modo
 * Consulta del equipo) o cambiar algo (`change`, el flujo de siempre).
 *
 * Probándolo el 21/10/2026, "leé estos archivos y explicame… No cambies nada" armó el
 * equipo entero (investigar, diseñar, implementar, revisar) y pidió permiso para
 * escribir. Lucas eligió que Daimon lo detecte solo; el chip de la bandeja muestra lo
 * detectado y deja corregirlo antes de mandar.
 *
 * Cambia sólo lo que se le ordena: sin un verbo de cambio, se lee y se contesta.
 * Hasta entonces la duda era un cambio, y «fijate» en Descargas armó el equipo entero y propuso
 * integrar un README que nadie pidió.
 */
export type WorkIntent = 'ask' | 'change';

/** Lo que dice explícitamente que no se toque nada. */
export const HANDS_OFF = /\b(no (cambies|toques|modifiques|edites|escribas|borres)|sin (tocar|cambiar|modificar|editar))\b/;

/** Órdenes e infinitivos de cambiar algo (sin tildes: el texto se normaliza antes). */
const CHANGE_WORDS = new Set([
  'agrega', 'agregar', 'agregale', 'anadi', 'anadir', 'arregla', 'arreglar', 'arreglalo', 'corregi', 'corregir',
  'cambia', 'cambiar', 'cambialo', 'implementa', 'implementar', 'crea', 'crear', 'borra', 'borrar', 'elimina',
  'eliminar', 'renombra', 'renombrar', 'refactoriza', 'refactorizar', 'escribi', 'escribir', 'move', 'mover',
  'mueve', 'modifica', 'modificar', 'reemplaza', 'reemplazar', 'saca', 'sacar', 'pone', 'poner', 'instala',
  'instalar', 'migra', 'migrar', 'mejora', 'mejorar', 'optimiza', 'optimizar', 'limpia', 'limpiar', 'completa',
  'completar', 'converti', 'convertir', 'traduci', 'traducir', 'configura', 'configurar', 'genera', 'generar',
  'desarrolla', 'desarrollar', 'construi', 'construir', 'integra', 'integrar', 'conecta', 'conectar', 'actualiza',
  'actualizar', 'arma', 'armar', 'fix', 'add', 'implement', 'refactor', 'rename', 'remove', 'delete', 'update',
  'create', 'write',
]);

/** «Necesito que conectes…»: con la persona pidiendo, también ordenan (salió como consulta). */
const WANTED_WORDS = new Set([
  'agregues', 'anadas', 'arregles', 'corrijas', 'cambies', 'implementes', 'borres', 'elimines', 'renombres',
  'refactorices', 'escribas', 'muevas', 'modifiques', 'reemplaces', 'saques', 'pongas', 'instales', 'migres', 'mejores',
  'optimices', 'limpies', 'completes', 'conviertas', 'traduzcas', 'configures', 'generes', 'desarrolles', 'construyas',
  'integres', 'conectes', 'actualices', 'armes',
]);
const WANTING = /\b(necesito|quiero|quisiera|querria|preciso|pido|gustaria) que\b/;
/** «Crees» también es de creer: ordena sólo pegado al pedido, y no en «quiero que me digas si crees que…». */
const WANTING_CREATED = new RegExp(`${WANTING.source}( me| nos)? crees\\b(?! que\\b)`);

/** «Hacé la conexión», «hacé los cambios»: hacer una de estas cosas es cambiar algo; un resumen, no. */
const MAKE_WORDS = new Set(['hace', 'haceme', 'hacer', 'hagas', 'haz']);
const MADE_THINGS = new Set([
  'conexion', 'conexiones', 'cambio', 'cambios', 'arreglo', 'arreglos', 'integracion', 'migracion', 'correccion',
  'correcciones', 'ajuste', 'ajustes', 'configuracion', 'instalacion', 'implementacion', 'refactor',
]);
/** Delante de «hace», cuentan o preguntan: «¿qué hace la conexión?», «cómo se hace el cambio». */
const NOT_ORDERING = new Set(['que', 'como', 'se', 'quien', 'lo', 'cuando', 'donde']);
const DO_IT = new Set(['hacelo', 'hacela', 'hacelos', 'hacelas']);

/** Delante de estas palabras el verbo describe, no ordena: "dónde se arma", "lo que actualiza". */
export const DESCRIBING = new Set(['se', 'que']);

/**
 * Un saludo o un agradecimiento solo no es un pedido: en la prueba en la app del 17/11, «hola» en
 * Work salió como cambio y pidió permiso para tocar archivos.
 */
const SMALL_TALK = new Set([
  'hola', 'holis', 'buenas', 'buen', 'buenos', 'dia', 'dias', 'tardes', 'noches', 'gracias', 'graciass', 'mil', 'muchas', 'muchisimas',
  'chau', 'chao', 'hey', 'hi', 'hello', 'ok', 'oka', 'okey', 'dale', 'genial', 'perfecto', 'joya', 'bien', 'como',
  'va', 'estas', 'andas', 'todo', 'daimon',
]);

/** Las palabras del texto, en minúscula y sin tildes. */
export function words(text: string): string[] {
  const plain = text.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
  return plain.match(/[a-z]+/g) ?? [];
}

/**
 * El texto no pide nada: es sólo un saludo, un agradecimiento o un «dale». Como consulta, «hola»
 * leyó el repo dos minutos y contestó un informe sobre un endpoint que se llamaba igual (22/11):
 * esto lo contesta el modelo sin tocar el repositorio (`run_mode: "talk"` en el host).
 */
export function isSmallTalk(text: string): boolean {
  const tokens = words(text);
  return tokens.length > 0 && tokens.every((word) => SMALL_TALK.has(word));
}

/** Lo que acepta («dale», «sí», «ok») y lo que puede acompañarlo sin cambiarle el sentido. */
const ACCEPT_WORDS = new Set(['dale', 'ok', 'oka', 'okey', 'si', 'hacelo', 'mandale', 'adelante', 'obvio', 'claro']);
const ACCEPT_FILLERS = new Set(['daimon', 'por', 'favor', 'nomas']);

/**
 * El texto sólo dice que sí. Después de una respuesta del agente es aceptar lo que propuso («¿querés
 * que agregue el test?» — «dale»): la corrida lo hace en vez de contestar como a un saludo (Lucas,
 * 22/11). Un elogio o un «gracias» no aceptan nada.
 */
export function isAcceptance(text: string): boolean {
  const tokens = words(text);
  return (
    tokens.some((word) => ACCEPT_WORDS.has(word)) &&
    tokens.every((word) => ACCEPT_WORDS.has(word) || ACCEPT_FILLERS.has(word))
  );
}

/**
 * Con lo que se arma una pregunta que sólo señala lo que se venía hablando: «¿por?», «¿y eso?»,
 * «explicame mejor», «dame un ejemplo». Ninguna nombra nada del repositorio.
 */
const FOLLOW_UP_WORDS = new Set([
  'por', 'que', 'porque', 'como', 'y', 'o', 'eso', 'esto', 'cual', 'cuales', 'cuando', 'donde', 'quien', 'cuanto',
  'seguro', 'segura', 'entonces', 'osea', 'sea', 'es', 'asi', 'mejor', 'mas', 'menos', 'explica', 'explicame',
  'explicamelo', 'no', 'si', 'de', 'verdad', 'en', 'serio', 'a', 'te', 'referis', 'un', 'una', 'ejemplo', 'dame',
  'decime', 'contame', 'detalle', 'detalles', 'corto', 'corta', 'simple', 'claro', 'otra', 'vez', 'repeti',
  'repetilo', 'lo', 'ultimo', 'anterior', 'entendi', 'entiendo', 'me', 'para', 'pero', 'significa', 'quiere',
  'decir', 'cierto', 'daimon',
]);
/** Más largo que esto ya es un pedido con contenido propio. */
const FOLLOW_UP_MAX_WORDS = 6;

/**
 * El texto sólo pregunta por lo anterior. Después de una respuesta se contesta con lo conversado, sin
 * leer el repositorio: «¿por?» salió como consulta y el agente se puso a leer archivos sin saber de
 * qué se hablaba (Lucas, 30/11 y 1/12). Con una sola palabra de afuera de la lista («¿hay tests?»,
 * «¿qué hace main.py?») deja de serlo: equivocarse para ese lado sólo lee el repositorio de más.
 */
export function isFollowUp(text: string): boolean {
  const tokens = words(text);
  // Una ruta, un nombre con guion bajo o código entre comillas nombran algo del repositorio.
  if (/[/\\`_]|\.\w/.test(text)) return false;
  return tokens.length > 0 && tokens.length <= FOLLOW_UP_MAX_WORDS && tokens.every((word) => FOLLOW_UP_WORDS.has(word));
}

export function detectWorkIntent(text: string): WorkIntent {
  const tokens = words(text);
  if (HANDS_OFF.test(tokens.join(' '))) return 'ask';
  const orders = tokens.some((word, index) => CHANGE_WORDS.has(word) && !DESCRIBING.has(tokens[index - 1] ?? ''));
  // "Hacé que el login…" ordena un cambio; "hacé un resumen" no.
  const makeItSo = tokens.some((word, index) => (word === 'hace' || word === 'haceme') && tokens[index + 1] === 'que');
  const sentence = tokens.join(' ');
  const wanted =
    WANTING_CREATED.test(sentence) || (WANTING.test(sentence) && tokens.some((word) => WANTED_WORDS.has(word)));
  const makes = tokens.some(
    (word, index) =>
      MAKE_WORDS.has(word) &&
      tokens[index + 1] !== 'falta' &&
      (word === 'hagas' || !NOT_ORDERING.has(tokens[index - 1] ?? '')) &&
      tokens.slice(index + 1, index + 4).some((next) => MADE_THINGS.has(next)),
  );
  if (orders || makeItSo || wanted || makes || tokens.some((word) => DO_IT.has(word))) return 'change';
  return 'ask';
}
