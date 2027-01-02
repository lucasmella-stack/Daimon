import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";

import { isTauriRuntime } from "../app/embeddedBrowser";
import { logger } from "../app/logger";

/** Lo que el sistema aprobó de los atajos del acompañante (`shortcuts.rs`). */
export interface ShortcutsStatus {
  bound: Array<[string, string]>;
  failed: string | null;
}

/**
 * Qué teclas se pueden dibujar: sólo las que el sistema aprobó, escritas como "Alt+Z".
 * `failed` es por qué no las aprobó, si lo dijo.
 */
export interface ApprovedKeys {
  talk: string | null;
  write: string | null;
  toggle: string | null;
  failed: string | null;
}

const NONE: ApprovedKeys = { talk: null, write: null, toggle: null, failed: null };

const MODIFIERS: Record<string, string> = {
  alt: "Alt",
  control: "Ctrl",
  ctrl: "Ctrl",
  primary: "Ctrl",
  shift: "Shift",
  super: "Super",
  meta: "Super",
};

/**
 * La tecla como se lee: GNOME la describe como "Pulse <Alt>z" (o "Press <Alt>z"), y eso
 * es "Alt+Z". Lo que no viene en ese formato queda tal cual, sin la palabra de adelante.
 */
export function keyLabel(trigger: string): string {
  const text = trigger.trim();
  if (!text.includes("<")) return text.split(/\s+/).pop() ?? text;
  const modifiers = [...text.matchAll(/<(\w+)>/g)].map(([, name = ""]) => MODIFIERS[name.toLowerCase()] ?? name);
  const key = text.slice(text.lastIndexOf(">") + 1).trim();
  return [...modifiers, key.length === 1 ? key.toUpperCase() : key].join("+");
}

export function approvedKeys(status: ShortcutsStatus | null): ApprovedKeys {
  if (!status) return NONE;
  if (status.failed) return { ...NONE, failed: status.failed };
  const find = (id: string) => {
    const trigger = status.bound.find(([bound]) => bound === id)?.[1];
    return trigger ? keyLabel(trigger) : null;
  };
  return { talk: find("talk"), write: find("write"), toggle: find("toggle"), failed: null };
}

/**
 * Si Alt+Z / Alt+X quedaron aprobados. El recorrido de Ajustes no dibuja teclas que no
 * andan (§4.2 de la spec): fuera de la app de escritorio, o si el sistema no los aprobó,
 * no hay teclas y quedan los botones. Se pregunta al montar (se aprueban al arrancar,
 * antes de que nadie escuche) y se sigue el aviso por si cambian.
 */
export function useShortcutsState(): ApprovedKeys {
  const [status, setStatus] = useState<ShortcutsStatus | null>(null);

  useEffect(() => {
    if (!isTauriRuntime()) return;
    let alive = true;
    invoke<ShortcutsStatus>("shortcuts_state")
      .then((value) => {
        if (alive) setStatus(value);
      })
      .catch((cause: unknown) => logger.warn("No se pudo preguntar qué atajos aprobó el sistema:", cause));
    const onState = (event: Event) => {
      try {
        setStatus(JSON.parse((event as CustomEvent<string>).detail) as ShortcutsStatus);
      } catch (cause) {
        // No rompe Ajustes: quedan las teclas que se sabían.
        logger.warn("Llegó un aviso de atajos que no se entiende:", cause);
      }
    };
    window.addEventListener("daimon-shortcuts-state", onState);
    return () => {
      alive = false;
      window.removeEventListener("daimon-shortcuts-state", onState);
    };
  }, []);

  return approvedKeys(status);
}
