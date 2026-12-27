import { useCallback, useEffect, useRef, useState } from "react";
import type { SharedSettings } from "@daimon/core";

import { settingsClient } from "../bots/client";
import { normalizeShared } from "./normalizeShared";
import { SHARED_IDS } from "./sharedIds";
import { applySharedTheme } from "./useThemeSync";
import { setEyeStyle } from "./eyeStyleStore";

const THEME_KEYS = ["editorTheme", "uiHue", "nightStartHour", "nightEndHour"] as const;

/**
 * Los Ajustes compartidos con el escritorio, leídos y guardados en el host (spec
 * 2026-11-26-ajustes-compartidos). Un cambio se ve al toque y se guarda; si el host no lo toma,
 * vuelve a lo que tenía y se dice por qué. `null` mientras se lee.
 */
export function useSharedSettings() {
  const [settings, setSettings] = useState<SharedSettings | null>(null);
  const [error, setError] = useState<string | null>(null);
  const saved = useRef<SharedSettings | null>(null);

  useEffect(() => {
    let alive = true;
    settingsClient
      .fetch()
      .then((document) => {
        if (!alive) return;
        const value = normalizeShared(document.settings, SHARED_IDS);
        saved.current = value;
        setSettings(value);
      })
      .catch((cause: unknown) => alive && setError(cause instanceof Error ? cause.message : String(cause)));
    return () => {
      alive = false;
    };
  }, []);

  const update = useCallback((changes: Partial<SharedSettings>) => {
    setError(null);
    setSettings((current) => (current ? { ...current, ...changes } : current));
    settingsClient
      .patch(changes)
      .then((document) => {
        const value = normalizeShared(document.settings, SHARED_IDS);
        saved.current = value;
        setSettings(value);
        setEyeStyle(value.eyeStyle);
        // Un tema o un color nuevo se ve al recargar la app (ver `applySharedTheme`); otro cambio no recarga.
        if (THEME_KEYS.some((key) => key in changes)) applySharedTheme(value);
      })
      .catch((cause: unknown) => {
        setSettings(saved.current);
        setError(cause instanceof Error ? cause.message : String(cause));
      });
  }, []);

  return { settings, error, update };
}
