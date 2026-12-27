import { useSyncExternalStore } from "react";

/**
 * Avisos y confirmación propios del shell.
 *
 * Viven fuera de React porque los disparan hooks y paneles distintos
 * (editor, proyectos, carpeta local) sin compartir árbol: un store mínimo
 * con `useSyncExternalStore` evita levantar el estado hasta App, igual que
 * `hooks/useBrainTab.ts`. Los timers usan `setTimeout` del módulo para que
 * los tests los controlen con fake timers.
 */

export type NoticeTone = "info" | "success" | "error";

export interface Notice {
  id: number;
  message: string;
  tone: NoticeTone;
}

export interface ConfirmOptions {
  title: string;
  detail?: string;
  confirmLabel?: string;
  destructive?: boolean;
}

export interface PromptOptions {
  title: string;
  label?: string;
  initial?: string;
  confirmLabel?: string;
}

let nextId = 0;
let notices: Notice[] = [];
let pendingConfirm: ConfirmOptions | null = null;
let pendingResolve: ((value: boolean) => void) | null = null;
let pendingPrompt: PromptOptions | null = null;
let pendingPromptResolve: ((value: string | null) => void) | null = null;

const listeners = new Set<() => void>();

function subscribe(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

function emit(): void {
  listeners.forEach((fn) => fn());
}

function getNoticesSnapshot(): Notice[] {
  return notices;
}

function getConfirmSnapshot(): ConfirmOptions | null {
  return pendingConfirm;
}

function getPromptSnapshot(): PromptOptions | null {
  return pendingPrompt;
}

/** Pila de avisos (abajo a la derecha, la pinta `NoticeHost`). */
export function useNotices(): Notice[] {
  return useSyncExternalStore(subscribe, getNoticesSnapshot, getNoticesSnapshot);
}

/** Confirmación pendiente, o null si no hay ninguna abierta. */
export function useConfirm(): ConfirmOptions | null {
  return useSyncExternalStore(subscribe, getConfirmSnapshot, getConfirmSnapshot);
}

/** Prompt de texto pendiente, o null si no hay ninguno abierto. */
export function usePrompt(): PromptOptions | null {
  return useSyncExternalStore(subscribe, getPromptSnapshot, getPromptSnapshot);
}

/**
 * Muestra un aviso que se descarta solo: 4 s, 7 s para errores (dan tiempo
 * a leer qué falló). Devuelve el id para descartarlo a mano.
 */
export function notify(message: string, tone: NoticeTone = "info"): number {
  const id = ++nextId;
  const lifetime = tone === "error" ? 7000 : 4000;
  notices = [...notices, { id, message, tone }];
  emit();
  window.setTimeout(() => {
    dismissNotice(id);
  }, lifetime);
  return id;
}

/** Cierra un aviso antes de su vencimiento (botón × del `NoticeHost`). */
export function dismissNotice(id: number): void {
  if (!notices.some((n) => n.id === id)) return;
  notices = notices.filter((n) => n.id !== id);
  emit();
}

/**
 * Confirmación inline centrada (la pinta `NoticeHost`). Sólo una abierta a
 * la vez: si llega otra, la anterior resuelve `false` (cancelada) para no
 * dejar promesas colgadas ni dos velos apilados.
 */
export function confirmAction(options: ConfirmOptions): Promise<boolean> {
  if (pendingResolve) {
    // Se cancela la anterior antes de abrir la nueva: el llamador viejo ve
    // `false` y vuelve sin borrar nada.
    const cancel = pendingResolve;
    pendingResolve = null;
    pendingConfirm = null;
    cancel(false);
  }
  return new Promise<boolean>((resolve) => {
    pendingConfirm = { ...options };
    pendingResolve = resolve;
    emit();
  });
}

/** Resuelve la confirmación abierta (la usan los botones del `NoticeHost`). */
export function resolveConfirm(value: boolean): void {
  if (!pendingResolve) return;
  const resolve = pendingResolve;
  pendingResolve = null;
  pendingConfirm = null;
  emit();
  resolve(value);
}

/**
 * Prompt de texto inline (lo pinta `NoticeHost`), reemplazo del prompt
 * nativo del navegador para que no salga el diálogo del sistema. Igual que
 * `confirmAction`, sólo uno abierto a la vez: si llega otro, el anterior
 * resuelve `null` (cancelado).
 */
export function promptText(options: PromptOptions): Promise<string | null> {
  if (pendingPromptResolve) {
    const cancel = pendingPromptResolve;
    pendingPromptResolve = null;
    pendingPrompt = null;
    cancel(null);
  }
  return new Promise<string | null>((resolve) => {
    pendingPrompt = { ...options };
    pendingPromptResolve = resolve;
    emit();
  });
}

/** Resuelve el prompt abierto con el texto (o `null` si se canceló). */
export function resolvePrompt(value: string | null): void {
  if (!pendingPromptResolve) return;
  const resolve = pendingPromptResolve;
  pendingPromptResolve = null;
  pendingPrompt = null;
  emit();
  resolve(value);
}

/** Limpia el store entre tests (fake timers + promesas sin resolver). */
export function __resetNotifyForTests(): void {
  notices = [];
  pendingConfirm = null;
  pendingResolve = null;
  pendingPrompt = null;
  pendingPromptResolve = null;
  nextId = 0;
  emit();
}
