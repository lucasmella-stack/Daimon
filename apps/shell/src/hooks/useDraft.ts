import { useEffect, useState } from 'react';

const KEY_PREFIX = 'daimon_draft:';

/**
 * A text state that persists to localStorage (debounced) so an unsent draft survives
 * closing/reopening the window. Clears storage when emptied.
 */
export function useDraft(
  key: string,
  debounceMs = 400,
): [string, React.Dispatch<React.SetStateAction<string>>] {
  const storageKey = KEY_PREFIX + key;
  const [value, setValue] = useState<string>(() => {
    try {
      return localStorage.getItem(storageKey) ?? '';
    } catch {
      return '';
    }
  });

  useEffect(() => {
    const id = window.setTimeout(() => {
      try {
        if (value) localStorage.setItem(storageKey, value);
        else localStorage.removeItem(storageKey);
      } catch {
        /* storage unavailable — drafts are best-effort */
      }
    }, debounceMs);
    return () => window.clearTimeout(id);
  }, [value, storageKey, debounceMs]);

  return [value, setValue];
}
