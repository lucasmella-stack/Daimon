import { useEffect, useRef, useState } from "react";
import { IconMicrophone } from "@tabler/icons-react";
import { EnterIcon } from "./icons/EnterIcon.js";

interface ScreenShareChatComposerProps {
  open: boolean;
  onClose: () => void;
  onSend: (text: string) => Promise<unknown>;
  onObserve: () => Promise<void>;
  onDictate: (onText: (text: string) => void) => void;
}

/** Minimal chat field surfaced by the screen: microphone while empty, send only
 * after there is something to say. Sent text lives in the normal Daimon chat. */
export function ScreenShareChatComposer({ open, onClose, onSend, onObserve, onDictate }: ScreenShareChatComposerProps) {
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!open) return;
    window.setTimeout(() => inputRef.current?.focus(), 0);
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose, open]);

  if (!open) return null;

  const send = async () => {
    const text = draft.trim();
    if (!text || busy) return;
    setBusy(true);
    try {
      // The compact composer has no extra control strip: asking naturally to
      // look at the shared screen is the capture gesture itself.
      if (/\b(observ[aá]|mir[aá]|analiz[aá]|revis[aá])\b.*\b(pantalla|esto|lo que)/i.test(text)) {
        await onObserve();
      }
      await onSend(`Sobre la pantalla que estoy compartiendo: ${text}`);
      setDraft("");
      onClose();
    } catch {
      // Keep the message in place if the active host cannot answer yet.
    } finally {
      setBusy(false);
    }
  };

  return (
    <form
      // fixed => se posiciona contra el viewport, NO contra el root con safe-area:
      // sin el inset de abajo queda debajo de la barra de gestos en el movil.
      className="fixed inset-x-3 bottom-[calc(1.25rem+env(safe-area-inset-bottom))] z-[70] mx-auto flex w-auto max-w-xl items-center gap-2 rounded-full border border-composer-border bg-composer px-3 py-2 shadow-[0_12px_42px_rgba(0,0,0,0.3)] backdrop-blur-xl"
      onSubmit={(event) => {
        event.preventDefault();
        void send();
      }}
    >
      <input
        ref={inputRef}
        value={draft}
        onChange={(event) => setDraft(event.target.value)}
        placeholder="Escribile a Daimon sobre la pantalla…"
        className="min-w-0 flex-1 bg-transparent px-1 text-sm text-ink-soft outline-none placeholder:text-ink-faint"
      />
      {draft.trim() ? (
        <button
          type="submit"
          disabled={busy}
          className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg eye-key transition hover:opacity-85 disabled:opacity-45"
          aria-label="Enviar a Daimon"
          title="Enviar"
        >
          <EnterIcon size={17} />
        </button>
      ) : (
        <button
          type="button"
          onClick={() => onDictate((text) => setDraft((current) => current ? `${current} ${text}` : text))}
          className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-ink-muted transition hover:bg-edge hover:text-ink-soft"
          aria-label="Dictar mensaje"
          title="Dictar mensaje"
        >
          <IconMicrophone size={19} stroke={1.75} />
        </button>
      )}
    </form>
  );
}
