import { useCallback, useLayoutEffect, useRef } from "react";
import type { ClipboardEvent, FormEvent, KeyboardEvent, ReactNode, Ref } from "react";

import { readDesktopClipboardImage } from "../../app/desktopClipboard";
import { logger } from "../../app/logger";

interface ComposerShellProps {
  draft: string;
  onDraftChange: (value: string) => void;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void | Promise<void>;
  placeholder: string;
  /** Nombre accesible del textarea cuando el placeholder no alcanza (Proyectos). */
  ariaLabel?: string;
  /** Arriba del renglón de leading/textarea/actions, dentro de la misma caja
      (adjuntos del editor, feedback, píldora de dictado del chat). */
  above?: ReactNode;
  /** A la izquierda del textarea (el menú `+` del editor, el menú de creación del chat). */
  leading?: ReactNode;
  /** La fila de acciones: model select, micrófono, botones, enviar. */
  actions?: ReactNode;
  /** Clases extra para la caja — hoy sólo el ancho de cada vista
      (`max-w-2xl` en el chat, `max-w-lg` en el editor). La sombra va SIEMPRE,
      horneada en la caja de ComposerShell: las dos vistas comparten una sola
      caja a propósito, y que el editor herede la misma sombra que el chat es
      el punto. */
  className?: string;
  /** El editor enfoca el textarea al insertar `@` o `/`. */
  textareaRef?: Ref<HTMLTextAreaElement>;
  /** Deshabilita sólo el textarea — no los botones de `actions` ni `leading`.
      Hoy ningún llamador lo usa; si lo cableás, que sea a propósito. */
  disabled?: boolean;
  /** Tab o flecha derecha en el textarea: si devuelve true, se lo queda (el editor acepta así su sugerencia). */
  onTab?: () => boolean;
  /** Pegar una imagen (Ctrl+V) la adjunta; pegar texto sigue siendo texto. */
  onPasteImage?: (file: File) => void;
  /** Todavía viene texto (dictado): tres puntos detrás de lo escrito. */
  pending?: boolean;
  /**
   * Una sola fila: el texto entre el `leading` y las `actions` (el editor, 6/11/2026). Y un solo
   * renglón siempre: lo que no entra queda oculto y se corre con el cursor.
   */
  inline?: boolean;
}

/** Lo que comparten el textarea y la capa de los puntos: tienen que partir las líneas igual. */
const TEXT_BOX = "w-full whitespace-pre-wrap break-words px-1 py-1 text-sm leading-6";
/** Lo mismo en un solo renglón: sin partir líneas y sin barra de desplazamiento. */
const ONE_LINE_BOX = "h-6 whitespace-pre px-1 text-sm leading-6 [scrollbar-width:none]";

/** La capa de los puntos va corrida lo mismo que el texto. */
function syncDots(input: HTMLTextAreaElement, dots: HTMLDivElement | null) {
  if (!dots) return;
  dots.scrollTop = input.scrollTop;
  dots.scrollLeft = input.scrollLeft;
}

/**
 * La caja + el textarea que chat y editor comparten. Nada absoluto ni
 * borroneado detrás: el fondo de la vista que lo aloja es lo único que se ve
 * detrás de esta caja (ver ChatComposer.test.tsx, mismo criterio acá).
 */
export function ComposerShell({
  draft,
  onDraftChange,
  onSubmit,
  placeholder,
  ariaLabel,
  above,
  leading,
  actions,
  className = "",
  textareaRef,
  disabled = false,
  onTab,
  onPasteImage,
  pending = false,
  inline = false,
}: ComposerShellProps) {
  const inputRef = useRef<HTMLTextAreaElement | null>(null);
  const dotsRef = useRef<HTMLDivElement | null>(null);
  const setInputRef = useCallback(
    (element: HTMLTextAreaElement | null) => {
      inputRef.current = element;
      if (typeof textareaRef === "function") textareaRef(element);
      else if (textareaRef) textareaRef.current = element;
    },
    [textareaRef],
  );

  // El textarea crece con el texto, hasta `max-h`: si no, lo que sobra queda oculto y parece
  // que se cortó. Dictando se sigue el final, que es donde está pasando algo.
  useLayoutEffect(() => {
    const input = inputRef.current;
    if (!input) return;
    if (inline) {
      // No crece. Dictando, o escribiendo al final, se sigue lo último: con la primera letra aparece
      // el botón de enviar, el cuadro se achica y el cursor quedaba tapado.
      const typingAtEnd = document.activeElement === input && input.selectionEnd === input.value.length;
      if (pending || typingAtEnd) {
        // Con varios renglones el último puede ser corto: el ancho lo mueve el navegador.
        if (!draft.includes("\n")) input.scrollLeft = input.scrollWidth;
        input.scrollTop = input.scrollHeight;
      }
      syncDots(input, dotsRef.current);
      return;
    }
    const fit = () => {
      input.style.height = "auto";
      // Los puntos pueden caer en una línea más que el texto: si no se cuentan, quedan ocultos.
      const height = Math.max(input.scrollHeight, dotsRef.current?.scrollHeight ?? 0);
      input.style.height = `${height}px`;
      if (pending) input.scrollTop = input.scrollHeight;
      syncDots(input, dotsRef.current);
    };
    fit();
    if (typeof ResizeObserver === "undefined") return;
    // Al angostarse la columna, el mismo texto ocupa más líneas.
    let width = input.clientWidth;
    const observer = new ResizeObserver(() => {
      if (input.clientWidth === width) return;
      width = input.clientWidth;
      fit();
    });
    observer.observe(input);
    return () => observer.disconnect();
  }, [draft, pending, inline]);

  const handlePaste = (e: ClipboardEvent<HTMLTextAreaElement>) => {
    if (!onPasteImage || !e.clipboardData) return;
    // Hay navegadores que dan la captura sólo por `items`, con `files` vacío.
    const fromItems = Array.from(e.clipboardData.items ?? [])
      .filter((item) => item.kind === "file")
      .map((item) => item.getAsFile());
    const image = [...Array.from(e.clipboardData.files ?? []), ...fromItems].find((file) => file?.type.startsWith("image/"));
    if (!image) {
      // WebKitGTK (la app de escritorio) no pasa la imagen al evento: se la pide al portapapeles nativo.
      if (!e.clipboardData.getData("text/plain")) {
        void readDesktopClipboardImage().then(
          (file) => file && onPasteImage(file),
          (error: unknown) => logger.warn("No se pudo leer la imagen del portapapeles:", error),
        );
      }
      return;
    }
    onPasteImage(image);
    // Si con la imagen vino texto (copiar de una página), el texto se pega igual.
    if (!e.clipboardData.getData("text/plain")) e.preventDefault();
  };

  const handleKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    // La flecha derecha también, como en Claude; el editor sólo la toma con el cuadro vacío.
    if ((e.key === "Tab" || e.key === "ArrowRight") && !e.shiftKey && onTab?.()) {
      e.preventDefault();
      return;
    }
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      e.currentTarget.form?.requestSubmit();
    }
  };

  return (
    <form
      onSubmit={onSubmit}
      className={`mx-auto flex w-full flex-wrap gap-2 border border-composer-border bg-composer shadow-[0_8px_40px_rgba(0,0,0,0.14)] ${
        inline ? "items-end rounded-[1.3rem] px-2 py-1.5" : "items-center rounded-[1.6rem] p-2.5"
      } ${className}`}
    >
      {above && <div className="order-first w-full basis-full">{above}</div>}

      {leading}

      {/* En una fila, el texto queda en el medio (mismo `order` que el `leading`, que va antes en el DOM). */}
      <div className={inline ? "relative order-2 min-w-[7rem] flex-1 self-center" : "relative order-1 w-full basis-full"}>
        <textarea
          ref={setInputRef}
          value={draft}
          onChange={(e) => onDraftChange(e.target.value)}
          onScroll={(e) => {
            syncDots(e.currentTarget, dotsRef.current);
          }}
          rows={1}
          placeholder={pending ? "" : placeholder}
          aria-label={ariaLabel}
          disabled={disabled}
          className={`${
            inline
              ? `${ONE_LINE_BOX} overflow-auto placeholder:overflow-hidden placeholder:text-ellipsis placeholder:whitespace-pre ${
                  // Dictando, los puntos van detrás del texto: se les deja su lugar.
                  pending ? "w-[calc(100%-2.5rem)]" : "w-full"
                }`
              : `${TEXT_BOX} max-h-[40vh] min-h-6 overflow-y-auto`
          } block resize-none bg-transparent text-ink-soft outline-none placeholder:text-ink-faint`}
          onKeyDown={handleKeyDown}
          onPaste={handlePaste}
        />
        {pending && (
          // Un textarea no admite nada en medio del texto: esta capa repite el texto invisible
          // para que los puntos caigan justo detrás. No entran al valor, así que no se mandan.
          <div
            ref={dotsRef}
            aria-hidden
            data-dictation-dots
            className={`${inline ? `${ONE_LINE_BOX} w-full` : `${TEXT_BOX} max-h-[40vh]`} pointer-events-none absolute inset-0 overflow-hidden text-transparent`}
          >
            {draft ? `${draft} ` : ""}
            {/* Los mismos puntos que el globo de diálogo: en una unidad, para no partirse entre líneas. */}
            <span className="ml-0.5 inline-flex items-center gap-1 align-middle">
              {[0, 160, 320].map((delay) => (
                <span
                  key={delay}
                  data-dictation-dot
                  className="dialog-dot inline-block h-1.5 w-1.5 rounded-full bg-ink"
                  style={{ animationDelay: `${delay}ms` }}
                />
              ))}
            </span>
          </div>
        )}
      </div>

      {actions}
    </form>
  );
}
