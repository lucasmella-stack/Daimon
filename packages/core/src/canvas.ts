// El canvas: leer el prototipo de una respuesta y armar el documento que se dibuja, aislado. Lo usan
// el lienzo del escritorio (`ArtifactCanvas`) y el del teléfono (`CanvasSheet`).

export interface ArtifactData {
  /** Unique id for this artifact. */
  id: string;
  /** Display title. */
  title: string;
  /** The raw HTML content to render. */
  html: string;
  /** Language of the code block that triggered this artifact. */
  language?: string;
}

/**
 * Las etiquetas que abren un documento, sin confundirlas con otras que empiezan igual:
 * `<head[^>]*>` también calza con `<header ...>`, y un prototipo con un `<header>` quedaba
 * con Tailwind y el aviso metidos adentro de ese elemento, o sin envolver.
 */
const HEAD_TAG = /<head(?:\s[^>]*)?>/i;
const HTML_TAG = /<html(?:\s[^>]*)?>/i;
const DOCUMENT_TAG = /<(?:html|body|head)(?:\s[^>]*)?>/i;
const BODY_TAG = /<body(?:\s[^>]*)?>/i;
// Sin ancla al principio: un comentario puede ir antes del doctype sin romper nada.
const DOCTYPE = /<!doctype[^>]*>/i;

/** Mete `piece` justo después de lo que calzó. */
function after(doc: string, match: RegExpExecArray, piece: string): string {
  const end = match.index + match[0].length;
  return doc.slice(0, end) + piece + doc.slice(end);
}

/** Wrap raw artifact HTML into a full document, injecting the Tailwind CDN when needed. */
export function buildSrcDoc(html: string): string {
  const needsTailwind = /class\s*=\s*['"][^'"]*(?:bg-|text-|flex|grid|p-|m-|border-|w-|h-|rounded-|shadow-|transition|hover:)[^'"]*['"]/i.test(html);
  const tailwindScript = needsTailwind ? '  <script src="https://cdn.tailwindcss.com"></script>\n' : '';

  // If the HTML already has <html> or <body>, use it as-is, but inject Tailwind if needed
  if (DOCUMENT_TAG.test(html)) {
    if (needsTailwind && !/cdn\.tailwindcss\.com/i.test(html)) {
      const head = HEAD_TAG.exec(html);
      if (head) return after(html, head, '\n  <script src="https://cdn.tailwindcss.com"></script>');
      const root = HTML_TAG.exec(html);
      if (root) return after(html, root, '\n<head>\n  <script src="https://cdn.tailwindcss.com"></script>\n</head>');
      // Sólo trae <body>: va antes, que es donde el navegador arma el <head> que falta.
      const body = BODY_TAG.exec(html);
      if (body) return `${html.slice(0, body.index)}<script src="https://cdn.tailwindcss.com"></script>\n${html.slice(body.index)}`;
    }
    return html;
  }
  // Otherwise wrap in a minimal document
  return `<!DOCTYPE html>
<html lang="es">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
${tailwindScript}  <style>
    * { margin: 0; padding: 0; box-sizing: border-box; }
    html, body { width: 100%; }
    body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; padding: clamp(0.75rem, 3vw, 2rem); max-width: 1100px; margin: 0 auto; line-height: 1.5; color: #1a1a1a; }
    img, svg, video, canvas { max-width: 100%; height: auto; }
    input, select, textarea, button { font: inherit; max-width: 100%; }
    button { cursor: pointer; }
  </style>
</head>
<body>
${html}
</body>
</html>`;
}

/** El tipo del mensaje con el que el prototipo le cuenta a la app cómo quedó. */
export const CANVAS_STATE_MESSAGE = 'daimon-canvas-state';

/**
 * Lo que el prototipo ejecuta para avisar si quedó vacío. El marco corre
 * aislado (sin `allow-same-origin`), así que la app no puede mirarle el
 * documento por dentro: es el prototipo el que avisa, con `postMessage`.
 */
const CANVAS_REPORTER = `<script>addEventListener('load',function(){setTimeout(function(){var b=document.body;parent.postMessage({type:'${CANVAS_STATE_MESSAGE}',empty:!b||b.innerHTML.trim().length===0},'*')},1500)})</script>`;

/**
 * `localStorage` en memoria para el prototipo. Sin origen, tocar el de verdad tira
 * SecurityError y corta el código que lo usa, y las apps generadas lo usan seguido: es
 * sólo suyo y dura lo que dure abierto, sin darle nada de la app.
 */
export const CANVAS_STORAGE = `['localStorage','sessionStorage'].forEach(function(name){try{window[name].length;return}catch(e){}var d=new Map();Object.defineProperty(window,name,{configurable:true,value:{get length(){return d.size},key:function(i){var k=Array.from(d.keys())[i];return k===undefined?null:k},getItem:function(k){k=String(k);return d.has(k)?d.get(k):null},setItem:function(k,v){d.set(String(k),String(v))},removeItem:function(k){d.delete(String(k))},clear:function(){d.clear()}}})});`;

/**
 * Mete el aviso en el documento, lo más arriba posible: si el prototipo llegó
 * cortado por la mitad, el aviso igual corre. Nunca antes del doctype, que
 * dejaría al documento en modo quirks.
 */
export function withCanvasReporter(doc: string): string {
  const setup = `<script>${CANVAS_STORAGE}</script>${CANVAS_REPORTER}`;
  // Un `<head>` adentro de un comentario o de `<title>` no es el de verdad: un script ahí no corre.
  const blanked = doc.replace(/<!--[\s\S]*?(-->|$)|<title\b[\s\S]*?(<\/title>|$)/gi, (hidden) => ' '.repeat(hidden.length));
  const spot = HEAD_TAG.exec(blanked) ?? HTML_TAG.exec(blanked) ?? DOCTYPE.exec(blanked);
  return spot ? after(doc, spot, setup) : setup + doc;
}

/**
 * Con qué permisos corre el prototipo, en el lienzo y en una pestaña propia. SIN
 * `allow-same-origin`: es HTML que escribió el modelo. Con el origen de la app podía leer
 * `localStorage` (la API key), mandar turnos de chat y llamar a los comandos nativos —la
 * captura de pantalla incluida— como si fuera la persona. Aislado queda en un origen
 * opaco: no ve a la app ni lo que ella guarda.
 */
export const CANVAS_SANDBOX = 'allow-scripts allow-forms allow-popups allow-modals';

/** Para un atributo entre comillas dobles; el navegador lo deshace al leerlo. */
function attribute(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/**
 * La página que se abre en una pestaña del navegador: el prototipo va adentro de un marco
 * con la misma caja que el lienzo. Abrir el HTML del modelo directo en un `blob:` le daba
 * el origen de la app, que es justo lo que la caja le saca.
 */
export function isolatedPage(html: string, title: string): string {
  return `<!DOCTYPE html>
<html lang="es">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>${attribute(title)}</title>
<style>html,body{margin:0;height:100%}iframe{display:block;width:100%;height:100%;border:0}</style>
</head>
<body><iframe title="${attribute(title)}" sandbox="${CANVAS_SANDBOX}" srcdoc="${attribute(html)}"></iframe></body>
</html>`;
}

interface ParsedBlock {
  start: number;
  end: number;
  data: ArtifactData;
}

function findArtifactBlocks(content: string): ParsedBlock[] {
  const blocks: ParsedBlock[] = [];
  let pos = 0;

  while (true) {
    const startIdx = content.indexOf('```', pos);
    if (startIdx === -1) break;

    const contentStart = startIdx + 3;
    let endIdx = content.indexOf('```', contentStart);
    let isClosed = true;
    if (endIdx === -1) {
      endIdx = content.length;
      isClosed = false;
    }

    const blockText = content.substring(contentStart, endIdx);

    // Parse language and code
    const firstLineMatch = blockText.match(/^([a-zA-Z0-9+-]+)?(?:\s|\n)/);
    let lang = '';
    let code = blockText;
    if (firstLineMatch) {
      lang = (firstLineMatch[1] ?? '').trim();
      code = blockText.substring(firstLineMatch[0].length);
    } else {
      // If there's no newline or space, the block might be just language name
      const trimmed = blockText.trim();
      if (/^(html|htm|jsx|tsx|vue|svelte|xml|svg|javascript|js|css)$/i.test(trimmed)) {
        lang = trimmed;
        code = '';
      }
    }

    code = code.trim();
    const langLower = lang.toLowerCase();
    const isRenderableLang = ['html', 'htm', 'jsx', 'tsx', 'vue', 'svelte', 'xml', 'svg'].includes(langLower);
    const hasHtmlTags = /<[a-z][\s\S]*>/i.test(code);

    // Con otro lenguaje declarado es código para leer: `Array<string>` o `a<b && c>d` calzan
    // con "tiene etiquetas" y la respuesta perdía el bloque, escondido en el canvas.
    if (isRenderableLang || (!langLower && hasHtmlTags)) {
      blocks.push({
        start: startIdx,
        end: isClosed ? endIdx + 3 : endIdx,
        data: {
          id: `artifact-${hashStr(code)}`,
          title: guessTitle(code),
          html: code,
          language: langLower || 'html',
        },
      });
    }

    if (!isClosed) break;
    pos = endIdx + 3;
  }

  return blocks;
}

/**
 * Scans an AI message for HTML/JSX code blocks and returns them as artifacts.
 * Returns empty array if no renderable code is found.
 */
export function extractArtifacts(content: string): ArtifactData[] {
  return findArtifactBlocks(content).map((b) => b.data);
}

/**
 * Removes renderable code blocks from an AI message, leaving prose only.
 */
export function stripArtifactCode(content: string): string {
  const blocks = findArtifactBlocks(content);
  let result = content;
  for (let i = blocks.length - 1; i >= 0; i--) {
    const block = blocks[i]!;
    result = result.substring(0, block.start) + result.substring(block.end);
  }
  return result.trim();
}

function hashStr(s: string): string {
  let h = 0;
  for (let i = 0; i < s.length; i++) {
    h = ((h << 5) - h + s.charCodeAt(i)) | 0;
  }
  return Math.abs(h).toString(36);
}

function guessTitle(html: string): string {
  const titleMatch = html.match(/<title>(.*?)<\/title>/i);
  if (titleMatch?.[1]) return titleMatch[1];
  const h1Match = html.match(/<h1[^>]*>(.*?)<\/h1>/i);
  if (h1Match?.[1]) return h1Match[1].replace(/<[^>]+>/g, '').trim();
  return 'Vista previa';
}
