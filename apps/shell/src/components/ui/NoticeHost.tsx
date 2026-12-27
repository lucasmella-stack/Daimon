import { useEffect, useId, useRef, useState } from "react";

import {
  dismissNotice,
  resolveConfirm,
  resolvePrompt,
  useConfirm,
  useNotices,
  usePrompt,
} from "../../app/notify";
import { Modal } from "./Modal";

/**
 * Pila de avisos + diálogo de confirmación propios del shell.
 *
 * Reemplaza los diálogos nativos del navegador, que en escritorio salen
 * como diálogos del sistema y rompen la estética minimalista. Se monta una
 * sola vez en `App` y escucha el store de `app/notify.ts`.
 *
 * Los avisos (la pila de abajo a la derecha) siguen siendo propios; la
 * confirmación y el prompt usan `Modal size="sm"`, la pieza única para modales.
 */
export function NoticeHost() {
  const notices = useNotices();
  const confirm = useConfirm();
  const prompt = usePrompt();
  // La pila visible recorta a 3: los más nuevos arriba (el store los guarda
  // en orden de llegada y acá se muestran los últimos).
  const visible = notices.slice(-3);

  return (
    <>
      <div
        aria-live="polite"
        className="pointer-events-none fixed bottom-4 right-4 z-50 flex w-72 flex-col gap-2"
      >
        {visible.map((notice) => (
          <div
            key={notice.id}
            role={notice.tone === "error" ? "alert" : "status"}
            // Reusa la entrada del BottomSheet (desliza desde abajo en 180ms):
            // ya existe en `index.css`, así no se toca ningún otro archivo.
            className="pointer-events-auto flex items-start gap-2 rounded-xl border border-composer-border bg-composer px-3 py-2.5 text-sm text-ink shadow-[0_8px_40px_rgba(0,0,0,0.14)] transition-transform duration-[180ms] motion-safe:animate-[bottom-sheet-in_180ms_ease-out] motion-reduce:transition-none"
          >
            <span
              aria-hidden
              className={
                notice.tone === "error"
                  ? "mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full bg-rose-400"
                  : notice.tone === "success"
                    ? "mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full bg-emerald-400"
                    : "mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full bg-field"
              }
            />
            <p className="min-w-0 flex-1 text-sm leading-5 text-ink-soft">{notice.message}</p>
            <button
              type="button"
              onClick={() => dismissNotice(notice.id)}
              aria-label={`Cerrar aviso: ${notice.message}`}
              className="shrink-0 rounded-md px-1.5 py-0.5 text-xs text-ink-faint transition hover:bg-field hover:text-ink"
            >
              ×
            </button>
          </div>
        ))}
      </div>

      {confirm && <ConfirmDialog key={confirm.title} />}
      {prompt && <PromptDialog key={prompt.title} />}
    </>
  );
}

function ConfirmDialog() {
  const confirm = useConfirm();
  const cancelRef = useRef<HTMLButtonElement | null>(null);
  const confirmRef = useRef<HTMLButtonElement | null>(null);

  // Enter confirma desde cualquier lugar del diálogo (Escape lo cubre `Modal`,
  // que llama a `onClose` y resuelve `false`).
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Enter") return;
      event.preventDefault();
      resolveConfirm(true);
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, []);

  if (!confirm) return null;
  const confirmLabel = confirm.confirmLabel ?? "Confirmar";

  return (
    <Modal
      open
      onClose={() => resolveConfirm(false)}
      title={confirm.title}
      description={confirm.detail}
      size="sm"
      // En lo destructivo el foco arranca en Cancelar: cuesta un Tab más borrar
      // sin querer y el Enter accidental no confirma.
      initialFocusRef={confirm.destructive ? cancelRef : confirmRef}
      footer={
        <>
          <button
            ref={cancelRef}
            type="button"
            onClick={() => resolveConfirm(false)}
            className="rounded-lg border border-composer-border bg-field px-3 py-1.5 text-xs text-ink-soft transition hover:text-ink"
          >
            Cancelar
          </button>
          <button
            ref={confirmRef}
            type="button"
            onClick={() => resolveConfirm(true)}
            className={
              confirm.destructive
                ? "rounded-lg border border-rose-400/30 bg-rose-400/10 px-3 py-1.5 text-xs font-semibold text-rose-300 transition hover:bg-rose-400/20"
                : "rounded-lg border border-composer-border bg-composer px-3 py-1.5 text-xs font-semibold text-ink transition hover:bg-field"
            }
          >
            {confirmLabel}
          </button>
        </>
      }
    >
      {null}
    </Modal>
  );
}

function PromptDialog() {
  const prompt = usePrompt();
  const inputRef = useRef<HTMLInputElement | null>(null);
  const [value, setValue] = useState(prompt?.initial ?? "");
  const inputId = useId();

  // El campo arranca enfocado (lo pide `Modal` con `initialFocusRef`) y con el
  // texto inicial seleccionado: escribir encima reemplaza el valor viejo, igual
  // que el prompt nativo.
  useEffect(() => {
    const input = inputRef.current;
    if (!input) return;
    input.focus();
    input.select();
  }, []);

  // Enter acepta; Escape lo resuelve `Modal` a través de `onClose` (`null`).
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Enter") return;
      event.preventDefault();
      const current = inputRef.current?.value ?? "";
      if (current.trim().length === 0) return;
      resolvePrompt(current);
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, []);

  if (!prompt) return null;
  const confirmLabel = prompt.confirmLabel ?? "Aceptar";
  const canSubmit = value.trim().length > 0;

  const submit = () => {
    if (!canSubmit) return;
    resolvePrompt(value);
  };

  return (
    <Modal
      open
      onClose={() => resolvePrompt(null)}
      title={prompt.title}
      size="sm"
      initialFocusRef={inputRef}
      footer={
        <>
          <button
            type="button"
            onClick={() => resolvePrompt(null)}
            className="rounded-lg border border-composer-border bg-field px-3 py-1.5 text-xs text-ink-soft transition hover:text-ink"
          >
            Cancelar
          </button>
          <button
            type="button"
            disabled={!canSubmit}
            onClick={submit}
            className="rounded-lg border border-composer-border bg-composer px-3 py-1.5 text-xs font-semibold text-ink transition hover:bg-field disabled:cursor-not-allowed disabled:opacity-40"
          >
            {confirmLabel}
          </button>
        </>
      }
    >
      {prompt.label && (
        <label htmlFor={inputId} className="block text-xs leading-5 text-ink-soft">
          {prompt.label}
        </label>
      )}
      <input
        ref={inputRef}
        id={inputId}
        type="text"
        value={value}
        onChange={(event) => setValue(event.target.value)}
        className="mt-2 w-full rounded-lg bg-field px-3 py-2 text-sm text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent"
      />
    </Modal>
  );
}
