import { useCallback, useEffect, useState } from "react";
import AsyncStorage from "@react-native-async-storage/async-storage";

const KEY = "daimon.mobile.profile";

export interface Profile {
  /** Cómo te llamás. Vacío hasta que lo escribas en Ajustes. */
  name: string;
}

// Un solo valor en memoria para toda la app: el encabezado de la lista y los
// ajustes muestran el mismo nombre sin esperar al almacenamiento.
let cached: Profile = { name: "" };
let loaded = false;
const listeners = new Set<(profile: Profile) => void>();

function publish(next: Profile): void {
  cached = next;
  for (const listener of listeners) listener(next);
}

/**
 * Quién usa la app, guardado en el teléfono. Por ahora es sólo el nombre: cuando
 * exista el emparejamiento con el host, va a venir de la cuenta.
 */
export function useProfile(): { profile: Profile; setName: (name: string) => void } {
  const [profile, setProfile] = useState(cached);

  useEffect(() => {
    listeners.add(setProfile);
    if (!loaded) {
      loaded = true;
      AsyncStorage.getItem(KEY)
        .then((raw) => {
          const parsed = raw ? (JSON.parse(raw) as Partial<Profile>) : null;
          if (parsed && typeof parsed.name === "string") publish({ name: parsed.name });
        })
        .catch((cause: unknown) => console.warn("Daimon: no se pudo leer el perfil:", cause));
    }
    return () => {
      listeners.delete(setProfile);
    };
  }, []);

  const setName = useCallback((name: string) => {
    const next = { name: name.slice(0, 40) };
    publish(next);
    AsyncStorage.setItem(KEY, JSON.stringify({ name: next.name.trim() })).catch((cause: unknown) =>
      console.warn("Daimon: no se pudo guardar el perfil:", cause),
    );
  }, []);

  return { profile, setName };
}

/** La inicial para la tecla del encabezado; vacía si todavía no hay nombre. */
export function initialOf(name: string): string {
  return name.trim().charAt(0).toUpperCase();
}
