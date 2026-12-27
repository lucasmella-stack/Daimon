import { useEffect, useState } from 'react';

import { isLightTheme, type EditorTheme } from '../app/themes';
import type { DaimonSettings } from '../app/settingsTypes';

export type { EditorTheme } from '../app/themes';

/**
 * Components that only know light/dark (code editor, file tree). Every Monokai
 * Pro filter is a dark surface except the Light one.
 */
export function surfaceTheme(theme: EditorTheme): 'light' | 'dark' {
  return isLightTheme(theme) ? 'light' : 'dark';
}

function isNight(hour: number, start: number, end: number): boolean {
  // The night window usually wraps midnight (e.g. 20 -> 7).
  return start <= end ? hour >= start && hour < end : hour >= start || hour < end;
}

/**
 * Resolve the editor's effective theme from settings.
 *
 * 'auto' follows the configured night window (re-checked each minute so the
 * switch happens while the app is open, not on the next reload). An explicit
 * 'light'/'dark'/Monokai filter pins it until the user changes it again.
 */
export function useEditorTheme(settings: DaimonSettings): EditorTheme {
  const [hour, setHour] = useState(() => new Date().getHours());

  useEffect(() => {
    const id = setInterval(() => setHour(new Date().getHours()), 60_000);
    return () => clearInterval(id);
  }, []);

  if (settings.editorTheme !== 'auto') return settings.editorTheme;
  return isNight(hour, settings.nightStartHour, settings.nightEndHour) ? 'dark' : 'light';
}
