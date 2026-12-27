import { useSyncExternalStore } from 'react';

import { EYE_STYLE_CHANGED_EVENT, SETTINGS_STORAGE_KEY } from '../app/identity';
import { logger } from '../app/logger';
import { DEFAULT_EYE_STYLE, isEyeStyleId, type EyeStyleId } from '../components/avatar/eyes';
import { DEFAULT_SHELL_COLOR, isShellColorId, type ShellColorId } from '../components/avatar/shells';

export function readEyeStyle(): EyeStyleId {
  try {
    const raw = localStorage.getItem(SETTINGS_STORAGE_KEY);
    const value = raw ? (JSON.parse(raw) as { eyeStyle?: unknown }).eyeStyle : undefined;
    return isEyeStyleId(value) ? value : DEFAULT_EYE_STYLE;
  } catch (err) {
    logger.warn('Ajustes ilegibles: los ojos vuelven a los de daimon.', err);
    return DEFAULT_EYE_STYLE;
  }
}

function subscribe(onChange: () => void): () => void {
  window.addEventListener('storage', onChange);
  window.addEventListener(EYE_STYLE_CHANGED_EVENT, onChange);
  return () => {
    window.removeEventListener('storage', onChange);
    window.removeEventListener(EYE_STYLE_CHANGED_EVENT, onChange);
  };
}

/** La forma de ojos elegida en Ajustes, en cualquier ventana y sin pasarla por props. */
export function useEyeStyleSetting(): EyeStyleId {
  return useSyncExternalStore(subscribe, readEyeStyle, () => DEFAULT_EYE_STYLE);
}

export function readShellColor(): ShellColorId {
  try {
    const raw = localStorage.getItem(SETTINGS_STORAGE_KEY);
    const value = raw ? (JSON.parse(raw) as { shellColor?: unknown }).shellColor : undefined;
    return isShellColorId(value) ? value : DEFAULT_SHELL_COLOR;
  } catch (err) {
    logger.warn('Ajustes ilegibles: la carcasa vuelve a la crema.', err);
    return DEFAULT_SHELL_COLOR;
  }
}

/** El color de carcasa elegido en Ajustes, en cualquier ventana y sin pasarlo por props. */
export function useShellColorSetting(): ShellColorId {
  return useSyncExternalStore(subscribe, readShellColor, () => DEFAULT_SHELL_COLOR);
}
