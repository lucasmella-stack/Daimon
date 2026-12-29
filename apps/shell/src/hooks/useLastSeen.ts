import { useCallback, useState } from 'react';

import { loadFromStorage, saveToStorage } from '../app/storage';

const storageKey = (what: string) => `daimon.last-seen.${what}`;

/** Lo último que contestó el motor sobre `what`, o `empty` si nunca se supo. */
export function lastSeen<T>(what: string, empty: T): T {
  return loadFromStorage(storageKey(what), empty);
}

/**
 * Un estado que arranca con lo último que contestó el motor. La ventana abre antes que él: hasta que
 * atiende, el selector mostraba otro modelo que el elegido y el pedido salía con ése (28/12/2026). Si
 * una lectura falla se sigue con lo último: no poder preguntar no es que ya no esté.
 *
 * Se guarda la respuesta tal cual vino, sin traducir: al leerla pasa por el mismo código que una nueva,
 * y la de una versión anterior no puede romper la pantalla.
 */
export function useLastSeen<T>(what: string, empty: T): [T, (answer: T) => void] {
  const [value, setValue] = useState<T>(() => lastSeen(what, empty));
  const see = useCallback((answer: T) => {
    saveToStorage(storageKey(what), answer);
    setValue(answer);
  }, [what]);
  return [value, see];
}
