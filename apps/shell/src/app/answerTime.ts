import { useSyncExternalStore } from "react";

const pad = (n: number) => String(n).padStart(2, "0");

/**
 * Cuándo se escribió una respuesta, como se lee al pie: «Ahora», «hace 5 min», la hora si fue
 * hoy y el día con la hora si fue antes.
 */
export function answerTime(at: number, now: number): string {
  const seconds = Math.max(0, Math.floor((now - at) / 1000));
  if (seconds < 60) return "Ahora";
  if (seconds < 3600) return `hace ${Math.floor(seconds / 60)} min`;
  const then = new Date(at);
  const clock = `${pad(then.getHours())}:${pad(then.getMinutes())}`;
  const today = new Date(now);
  const sameDay =
    then.getFullYear() === today.getFullYear() && then.getMonth() === today.getMonth() && then.getDate() === today.getDate();
  return sameDay ? clock : `${then.getDate()}/${then.getMonth() + 1} ${clock}`;
}

// Un solo reloj para todas las respuestas a la vista: cada una con el suyo eran cientos de timers.
const TICK_MS = 30_000;
const listeners = new Set<() => void>();
let timer: number | null = null;
let current = Date.now();

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  if (timer === null) {
    current = Date.now();
    timer = window.setInterval(() => {
      current = Date.now();
      listeners.forEach((notify) => notify());
    }, TICK_MS);
  }
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0 && timer !== null) {
      window.clearInterval(timer);
      timer = null;
    }
  };
}

/** La hora de ahora, renovada cada medio minuto mientras alguien la mire. */
export function useNow(): number {
  return useSyncExternalStore(subscribe, () => current);
}
