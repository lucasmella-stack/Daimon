import { useRef, type ReactNode } from 'react';
import Markdown, { type Components } from 'react-markdown';
import rehypeKatex from 'rehype-katex';
import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';
import 'katex/dist/katex.min.css';

import { openWebLink } from '../../app/externalBrowser';
import { CopyButton } from '../chat/AnswerActions';

/** Un bloque de código con su ícono de copiar, siempre a la vista. */
function CodeBlock({ children }: { children?: ReactNode }) {
  const block = useRef<HTMLPreElement>(null);
  return (
    <div className="relative my-3">
      <pre
        ref={block}
        className="overflow-x-auto rounded-md border border-(--ed-border) bg-(--ed-card) p-3 pr-11 text-[13px] leading-relaxed [&_code]:bg-transparent [&_code]:p-0"
      >
        {children}
      </pre>
      <div className="absolute right-2 top-2 rounded-md bg-(--ed-card)">
        {/* Sin el renglón vacío del final: pegado en una terminal, ejecutaría el comando. */}
        <CopyButton text={() => (block.current?.textContent ?? '').replace(/\n+$/, '')} />
      </div>
    </div>
  );
}

/**
 * Lo que escribió un agente, con formato: títulos, listas, negritas y código,
 * en vez de los `##` y `**` sueltos.
 *
 * Es salida de un modelo, así que: el HTML crudo se muestra como texto (es lo
 * que hace react-markdown sin rehype-raw), las imágenes no se cargan, y los
 * links no navegan — en la app de escritorio un link llevaría el webview
 * entero a otra página. El href queda a la vista al pasar el mouse.
 */
// Se lee como un documento: 15 px, renglones aireados, títulos que separan partes,
// listas con aire entre ítems y viñetas tenues, para que el ojo encuentre dónde está.
const COMPONENTS: Components = {
  h1: ({ children }) => <h3 className="mb-2 mt-5 text-base font-semibold text-(--ed-text) first:mt-0">{children}</h3>,
  h2: ({ children }) => <h3 className="mb-2 mt-5 text-base font-semibold text-(--ed-text) first:mt-0">{children}</h3>,
  h3: ({ children }) => <h4 className="mb-1.5 mt-4 font-semibold text-(--ed-text) first:mt-0">{children}</h4>,
  p: ({ children }) => <p className="my-2.5 first:mt-0 last:mb-0">{children}</p>,
  ul: ({ children }) => <ul className="my-2.5 list-disc space-y-1.5 pl-5 marker:text-(--ed-muted)">{children}</ul>,
  ol: ({ children }) => <ol className="my-2.5 list-decimal space-y-1.5 pl-5 marker:text-(--ed-muted)">{children}</ol>,
  li: ({ children }) => <li className="pl-1 [&>ol]:mt-1.5 [&>ul]:mt-1.5">{children}</li>,
  // Lo que el modelo marca como importante, con resaltador suave del color de los ojos.
  strong: ({ children }) => <strong className="ed-resaltado font-semibold text-(--ed-text)">{children}</strong>,
  code: ({ children }) => <code className="ed-code rounded px-1 py-0.5 text-[0.87em]">{children}</code>,
  pre: ({ children }) => <CodeBlock>{children}</CodeBlock>,
  blockquote: ({ children }) => (
    <blockquote className="my-3 border-l-2 border-(--ed-border) pl-3 text-(--ed-muted)">{children}</blockquote>
  ),
  hr: () => <hr className="my-4 border-(--ed-border)" />,
  table: ({ children }) => (
    <div className="my-3 overflow-x-auto">
      <table className="w-full border-collapse text-[13px]">{children}</table>
    </div>
  ),
  th: ({ children }) => <th className="border border-(--ed-border) bg-(--ed-card) px-2 py-1 text-left font-semibold">{children}</th>,
  td: ({ children }) => <td className="border border-(--ed-border) px-2 py-1 align-top">{children}</td>,
  a: ({ children, href }) => (
    <span className="underline decoration-(--ed-muted) underline-offset-2" title={href}>
      {children}
    </span>
  ),
};

/** En la prosa de Proyectos (documentos de la persona) la negrita es sólo negrita, sin resaltar. */
const PROSE_COMPONENTS: Components = {
  ...COMPONENTS,
  strong: ({ children }) => <strong className="font-semibold text-(--ed-text)">{children}</strong>,
};

/** En el Chat, además, los enlaces web se abren, siempre afuera de la app: el webview no se mueve de Daimon. */
const CHAT_COMPONENTS: Components = {
  ...PROSE_COMPONENTS,
  a: ({ children, href }) =>
    href && /^https?:\/\//i.test(href) ? (
      <a
        href={href}
        title={href}
        className="underline decoration-(--ed-muted) underline-offset-2 hover:decoration-current"
        onClick={(event) => {
          event.preventDefault();
          openWebLink(href);
        }}
      >
        {children}
      </a>
    ) : (
      <span title={href}>{children}</span>
    ),
};

type TextNode = { type: string; value?: string; children?: TextNode[] };

/** Un salto de renglón es un salto: Markdown los junta, y en una charla eso pega los versos o los pasos. */
function remarkLineBreaks() {
  const walk = (node: TextNode): void => {
    node.children = node.children?.flatMap((child) => {
      walk(child);
      if (child.type !== 'text' || !child.value?.includes('\n')) return [child];
      return child.value
        .split('\n')
        .flatMap((value, index) => [...(index > 0 ? [{ type: 'break' }] : []), ...(value ? [{ type: 'text', value }] : [])]);
    });
  };
  return walk;
}

/** Bloques ``` y código en línea: ahí `\(`, `\[` o `$` son texto, no fórmulas. */
const CODE_SEGMENT = /(```[\s\S]*?(?:```|$)|`[^`\n]*`)/g;

/** Lo que delata una fórmula entre dos `$`: operadores, comandos, sub/superíndices. */
const MATH_HINT = /[\\^_{}=+\-*/<>]/;

/**
 * Un `$` pegado a una cifra («$5 al mes») es un precio, no el principio de una
 * fórmula, salvo que cierre una: si en el mismo párrafo hay otro `$` y lo de en
 * medio tiene pinta de matemáticas (`$2 + x$`, `$2 \cdot x = 4$`), se deja.
 */
function escapePrices(text: string): string {
  let out = "";
  let index = 0;
  const price = /\$(?=\d[\d.,]*(?:\s|[.,;:!?)]|$))/g;
  for (let match = price.exec(text); match; match = price.exec(text)) {
    const start = match.index;
    if (start > 0 && text[start - 1] === "\\") continue;
    const paragraphEnd = text.indexOf("\n\n", start);
    const rest = text.slice(start + 1, paragraphEnd === -1 ? undefined : paragraphEnd);
    const close = rest.indexOf("$");
    const isFormula = close !== -1 && MATH_HINT.test(rest.slice(0, close));
    if (isFormula) {
      // Salta la fórmula entera: su `$` de cierre no es otro precio.
      price.lastIndex = start + 1 + close + 1;
      continue;
    }
    out += text.slice(index, start) + "\\$";
    index = start + 1;
  }
  return out + text.slice(index);
}

/**
 * Prepara el texto para remark-math, sólo fuera del código: `\(…\)` y `\[…\]`
 * pasan a `$…$` y `$$…$$` (los modelos usan los dos estilos), y los precios se
 * escapan para no leerse como fórmulas.
 */
function normalizeMathDelimiters(text: string): string {
  return text
    .split(CODE_SEGMENT)
    .map((segment, index) => {
      if (index % 2 === 1) return segment;
      return escapePrices(
        segment
          // En líneas propias: `$$…$$` en mitad de un renglón remark-math lo pinta en línea, no en bloque.
          .replace(/\\\[([\s\S]+?)\\\]/g, (_m, tex: string) => `\n\n$$\n${tex.trim()}\n$$\n\n`)
          .replace(/\\\(([\s\S]+?)\\\)/g, (_m, tex: string) => `$${tex}$`),
      );
    })
    .join('');
}

/**
 * `prose`: la prosa de Proyectos, con tablas (GFM) y fórmulas LaTeX con KaTeX,
 * como el visor de MonkeyGrab. No en el editor: allí un `$HOME` de un agente de
 * código se leería como fórmula.
 * `chat`: las respuestas de Daimon y de los bots, con el tamaño de letra de la charla, los saltos de
 * renglón como vinieron y los enlaces vivos. Sin fórmulas, por el mismo `$HOME`.
 */
export function AgentMarkdown({ text, prose = false, chat = false }: { text: string; prose?: boolean; chat?: boolean }) {
  return (
    <div className={chat ? 'break-words' : 'text-[15px] leading-[1.7]'}>
      <Markdown
        components={chat ? CHAT_COMPONENTS : prose ? PROSE_COMPONENTS : COMPONENTS}
        disallowedElements={['img']}
        unwrapDisallowed={false}
        // Tablas (GFM) en todos lados; las fórmulas sólo en la prosa de Proyectos.
        remarkPlugins={chat ? [remarkGfm, remarkLineBreaks] : prose ? [remarkGfm, remarkMath] : [remarkGfm]}
        rehypePlugins={prose ? [rehypeKatex] : undefined}
      >
        {prose ? normalizeMathDelimiters(text) : text}
      </Markdown>
    </div>
  );
}
