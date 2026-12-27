import { useCallback, useEffect, useState } from "react";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { parseRecents, pushRecent } from "@daimon/core";

/** Los modelos usados hace poco en este teléfono, el último primero: van arriba en todo desplegable. */
const KEY = "daimon.mobile.recentModels";

// En memoria para toda la app: lo elegido en la charla ya está arriba al abrir el de un bot.
let remembered: string[] = [];
let loading: Promise<void> | null = null;

function load(): Promise<void> {
  loading ??= AsyncStorage.getItem(KEY)
    .then((raw) => {
      // Lo elegido mientras se leía es más nuevo que lo guardado.
      remembered = [...remembered].reverse().reduce(pushRecent, parseRecents(raw));
    })
    .catch((cause: unknown) => console.warn("Daimon: no se pudieron leer los modelos recientes:", cause));
  return loading;
}

/** `refresh` se llama al abrir, con el modelo en uso, que va primero: así la lista no se reordena bajo el dedo mientras está abierta. */
export function useRecentModels(): { recents: readonly string[]; refresh: (inUse?: string) => void; remember: (ids: readonly string[]) => void } {
  const [recents, setRecents] = useState<readonly string[]>(remembered);
  useEffect(() => {
    let alive = true;
    void load().then(() => alive && setRecents(remembered));
    return () => {
      alive = false;
    };
  }, []);
  const refresh = useCallback((inUse?: string) => setRecents(inUse ? pushRecent(remembered, inUse) : remembered), []);
  const remember = useCallback((ids: readonly string[]) => {
    remembered = ids.reduce<string[]>(pushRecent, remembered);
    void load()
      .then(() => AsyncStorage.setItem(KEY, JSON.stringify(remembered)))
      .catch((cause: unknown) => console.warn("Daimon: no se pudieron guardar los modelos recientes:", cause));
  }, []);
  return { recents, refresh, remember };
}
