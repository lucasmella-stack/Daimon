import { useCallback, useEffect, useRef } from "react";

import { logger } from "../app/logger";
import { useNotices } from "../app/notify";
import {
  canObserve,
  initialPolicy,
  isStuck,
  loadBrakes,
  onActivity,
  onDismissed,
  onObserved,
  onOpened,
  onSection,
} from "../app/observer/policy";
import { getObserver, type ObserverTrigger } from "../app/observerApi";
import { isQuietTime, readProfile } from "../app/profile";
import { observe, observerEnabled, setObserverEnabled, useObserver } from "./useObserver";

/** Cada cuánto se mira si la persona se trabó. La decisión es de la política, no de este reloj. */
const STUCK_CHECK_MS = 30_000;

/**
 * Los disparadores del Observador: cuándo mira por su cuenta. Sólo con el
 * Observador prendido (Ajustes → Proactividad), fuera del horario de no molestar, y siempre pasando por los frenos de
 * `policy.ts`. Dos motivos: algo falló (un aviso de error de la app, o una
 * corrida del Equipo que terminó mal) y la persona lleva un rato en la misma
 * sección. La idea, si hay, espera con el globito: no interrumpe.
 */
export function useObserverTriggers({
  section,
  name,
  run = null,
}: {
  section: string;
  name: string;
  /** La corrida del Equipo de la sesión activa. */
  run?: { id: string; status: string } | null;
}): void {
  const notices = useNotices();
  const observer = useObserver();
  const policy = useRef(initialPolicy(section, Date.now()));

  // Si está prendido lo sabe el host; Ajustes lo actualiza al cambiarlo.
  useEffect(() => {
    getObserver()
      .then((config) => setObserverEnabled(config.enabled))
      .catch((cause) => logger.warn("No se pudo saber si el Observador está prendido:", cause));
  }, []);

  useEffect(() => {
    policy.current = onSection(policy.current, section, Date.now());
  }, [section]);

  useEffect(() => {
    const touch = () => {
      policy.current = onActivity(policy.current, Date.now());
    };
    document.addEventListener("keydown", touch, true);
    document.addEventListener("pointerdown", touch, true);
    return () => {
      document.removeEventListener("keydown", touch, true);
      document.removeEventListener("pointerdown", touch, true);
    };
  }, []);

  const fire = useCallback(
    (trigger: ObserverTrigger) => {
      const now = Date.now();
      if (!observerEnabled() || !canObserve(policy.current, now, loadBrakes())) return;
      // En el horario de no molestar no ofrece nada por su cuenta, igual que los pensamientos
      // (hasta el 22/11 las ideas lo ignoraban). Pedirle una a mano sigue andando.
      if (isQuietTime(readProfile().week, new Date(now))) return;
      policy.current = onObserved(policy.current, now);
      void observe(trigger, section, name);
    },
    [name, section],
  );

  // Algo falló: un aviso de error nuevo. Los que ya estaban al montar no cuentan.
  const lastError = useRef<number | null | undefined>(undefined);
  useEffect(() => {
    const newest = notices.filter((notice) => notice.tone === "error").at(-1)?.id ?? null;
    const first = lastError.current === undefined;
    if (newest === lastError.current) return;
    lastError.current = newest;
    if (!first && newest !== null) fire("error");
  }, [fire, notices]);

  // Una corrida del Equipo que falla delante de la persona; una que ya estaba fallida al cargar, no.
  const lastRun = useRef(run);
  useEffect(() => {
    const previous = lastRun.current;
    lastRun.current = run;
    if (run?.status === "failed" && previous?.id === run.id && previous.status !== "failed") fire("error");
  }, [fire, run]);

  useEffect(() => {
    const id = window.setInterval(() => {
      if (isStuck(policy.current, Date.now(), loadBrakes())) fire("stuck");
    }, STUCK_CHECK_MS);
    return () => window.clearInterval(id);
  }, [fire]);

  // Qué hizo la persona con una idea que esperaba cerrada: abrirla o descartarla.
  const before = useRef(observer);
  useEffect(() => {
    const waiting = before.current.phase === "ready" && !before.current.open;
    before.current = observer;
    if (!waiting) return;
    if (observer.phase === "ready" && observer.open) policy.current = onOpened(policy.current);
    else if (observer.phase === "idle") policy.current = onDismissed(policy.current);
  }, [observer]);
}
