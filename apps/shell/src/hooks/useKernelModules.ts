import { useCallback, useEffect, useState } from "react";

import { isModuleEnabled, isPromptModule } from "../app/kernel/modules";
import { getKernelApiProvider } from "../app/kernel/provider";
import type {
  KernelModule,
  KernelState,
  ModuleDraft,
  ModuleWriter,
  NewModuleInput,
  NewModuleResult,
  TestedDraft,
} from "../app/kernel/types";
import { logger } from "../app/logger";
import { messageOf } from "../app/errorText";

export interface KernelModulesApi {
  state: KernelState | null;
  loading: boolean;
  online: boolean;
  error: string | null;
  refresh: () => void;
  /** Deja o no deja que el chat use un módulo; el resto no cambia. */
  toggleModule: (id: string) => Promise<void>;
  /** Crea un módulo y recarga la lista. El error del host se propaga: el
   *  formulario lo muestra junto a lo que la persona escribió. */
  createModule: (input: NewModuleInput) => Promise<NewModuleResult>;
  /** Redacta un módulo con un modelo y lo prueba. No guarda nada. Los errores se propagan. */
  draftModule: (description: string, source: string, writer: ModuleWriter) => Promise<TestedDraft>;
  /** Vuelve a probar un borrador corregido. */
  checkModule: (draft: ModuleDraft) => Promise<TestedDraft>;
  /** Borra un módulo y recarga la lista. El error del host se propaga a quien lo pidió. */
  removeModule: (id: string) => Promise<void>;
  /** Recupera los módulos de fábrica borrados. */
  restoreModules: () => Promise<void>;
}

const OLD_HOST = "Este host todavía no sabe hacerlo: hay que actualizarlo y reiniciar.";

const POLL_MS = 10000;

/**
 * Estado del kernel + módulos desde el provider registrado
 * (app/kernel/provider.ts). El panel no conoce el backend: solo este contrato.
 */
export function useKernelModules(): KernelModulesApi {
  const api = getKernelApiProvider();
  const [state, setState] = useState<KernelState | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async (signal?: AbortSignal) => {
    try {
      const next = await api.load(signal);
      setState(next);
      setError(null);
    } catch (err) {
      // Salir del panel corta la carga en curso: eso no es un error que mostrar ni registrar.
      if (signal?.aborted) return;
      logger.error("Error cargando estado del kernel:", err);
      setError(messageOf(err, "Error de red"));
    } finally {
      setLoading(false);
    }
  }, [api]);

  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    const id = window.setInterval(() => void load(controller.signal), POLL_MS);
    return () => {
      controller.abort();
      window.clearInterval(id);
    };
  }, [load]);

  const toggleModule = useCallback(async (id: string) => {
    if (!state) return;
    const target = state.modules.find((m) => m.id === id);
    // Los módulos de prompt son el manual de herramientas de un agente: sin
    // ellos el agente no sabe usarlas, así que no se apagan.
    if (!target || isPromptModule(target)) return;
    try {
      await api.setEnabled(id, !isModuleEnabled(target));
      await load();
    } catch (err) {
      logger.error("Error cambiando el módulo:", err);
      setError(messageOf(err, "No se pudo cambiar el módulo"));
    }
  }, [state, api, load]);

  const createModule = useCallback(async (input: NewModuleInput) => {
    const created = await api.create(input);
    await load();
    return created;
  }, [api, load]);

  const draftModule = useCallback(
    (description: string, source: string, writer: ModuleWriter) =>
      api.draft?.(description, source, writer) ?? Promise.reject(new Error(OLD_HOST)),
    [api],
  );
  const checkModule = useCallback(
    (draft: ModuleDraft) => api.check?.(draft) ?? Promise.reject(new Error(OLD_HOST)),
    [api],
  );
  const removeModule = useCallback(async (id: string) => {
    if (!api.remove) throw new Error(OLD_HOST);
    await api.remove(id);
    await load();
  }, [api, load]);
  const restoreModules = useCallback(async () => {
    if (!api.restore) throw new Error(OLD_HOST);
    await api.restore();
    await load();
  }, [api, load]);

  const refresh = useCallback(() => {
    setLoading(true);
    void load();
  }, [load]);

  return {
    state,
    loading,
    online: Boolean(state?.engine.online),
    error,
    refresh,
    toggleModule,
    createModule,
    draftModule,
    checkModule,
    removeModule,
    restoreModules,
  };
}

export type { KernelModule, KernelState };
