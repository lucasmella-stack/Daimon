/**
 * Un ajuste que se muestra apenas se elige y se guarda en el host. Con poca señal las respuestas
 * llegan desordenadas: la del primer cambio, después de la del segundo, volvía la pantalla al primero.
 *
 * Manda lo último que se eligió. Si no se pudo guardar, vuelve a lo último que el host confirmó.
 */
export interface SavedSetting<T> {
  /** Lo lee del host. No pisa un cambio hecho mientras tanto, ni una lectura más nueva. */
  read: (fetch: () => Promise<T>) => Promise<void>;
  /** Lo muestra y lo guarda. */
  save: (next: T, send: () => Promise<T>) => Promise<SaveOutcome>;
}

export interface SaveOutcome {
  /** Por qué no se pudo guardar; `null` si se guardó. */
  error: unknown;
  /** Mientras se guardaba se eligió otra cosa: este resultado ya no le importa a nadie. */
  replaced: boolean;
}

export function savedSetting<T>(show: (value: T | null) => void): SavedSetting<T> {
  let turn = 0;
  let lastSave = 0;
  let saving = false;
  let confirmed: T | null = null;
  let confirmedTurn = 0;
  const confirm = (at: number, value: T) => {
    if (at < confirmedTurn) return false;
    confirmedTurn = at;
    confirmed = value;
    return true;
  };
  return {
    read: async (fetch) => {
      const at = ++turn;
      const value = await fetch();
      if (!saving && confirm(at, value)) show(value);
    },
    save: async (next, send) => {
      const at = ++turn;
      lastSave = at;
      saving = true;
      show(next);
      let error: unknown = null;
      try {
        const saved = await send();
        // Las lecturas que salieron mientras se guardaba pueden traer lo de antes: quedan atrás.
        confirm(at === lastSave ? ++turn : at, saved);
      } catch (cause) {
        error = cause;
      }
      const replaced = at !== lastSave;
      if (!replaced) {
        saving = false;
        show(confirmed);
      }
      return { error, replaced };
    },
  };
}
