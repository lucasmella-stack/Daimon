import { useCallback, useEffect, useRef, useState } from "react";
import { isModuleEnabled, isPromptModule, type KernelState, type LocalTeam, type NewModuleInput, type NewModuleResult } from "@daimon/core";

import { fetchStatus, kernelClient } from "../bots/client";

/** Lo mismo que el escritorio (`useKernelModules`): el kernel se vuelve a pedir cada 10 s. */
const REFRESH_MS = 10_000;

export interface KernelHook {
  kernel: KernelState | null;
  /** El equipo local, para el panel «Estado»; `undefined` si no se pudo saber del host. */
  team: LocalTeam | null | undefined;
  error: string | null;
  /** Prende o apaga un módulo; los manuales de agente no se apagan. */
  toggle: (id: string) => Promise<void>;
  create: (input: NewModuleInput) => Promise<NewModuleResult>;
}

/** El kernel del Cerebro (§7 quater), el mismo para el Kernel y para Módulos. */
export function useKernel(): KernelHook {
  const [kernel, setKernel] = useState<KernelState | null>(null);
  const [team, setTeam] = useState<LocalTeam | null | undefined>(undefined);
  const [error, setError] = useState<string | null>(null);
  const controller = useRef<AbortController | null>(null);

  const load = useCallback(async () => {
    controller.current?.abort();
    const current = new AbortController();
    controller.current = current;
    try {
      const [state, status] = await Promise.all([kernelClient.load(current.signal), fetchStatus().catch((cause: unknown) => {
          console.warn("Daimon: no se pudo leer el estado del host:", cause);
          return null;
        })]);
      if (current.signal.aborted) return;
      setKernel(state);
      // Sin estado del host no se dice nada del modelo (como el escritorio sin `/health`).
      setTeam(status ? status.team : undefined);
      setError(null);
    } catch (cause) {
      if (current.signal.aborted) return;
      setError(cause instanceof Error ? cause.message : String(cause));
    }
  }, []);

  useEffect(() => {
    void load();
    const timer = setInterval(() => void load(), REFRESH_MS);
    return () => {
      controller.current?.abort();
      clearInterval(timer);
    };
  }, [load]);

  const toggle = useCallback(
    async (id: string) => {
      const target = kernel?.modules.find((module) => module.id === id);
      if (!target || isPromptModule(target)) return;
      const enabled = !isModuleEnabled(target);
      // Se ve al toque; si el host no lo toma, vuelve y se dice por qué.
      setKernel((current) => current && { ...current, modules: current.modules.map((m) => (m.id === id ? { ...m, enabled } : m)) });
      try {
        await kernelClient.setEnabled(id, enabled);
      } catch (cause) {
        setError(cause instanceof Error ? cause.message : String(cause));
      }
      await load();
    },
    [kernel, load],
  );

  const create = useCallback(
    async (input: NewModuleInput) => {
      const created = await kernelClient.create(input);
      await load();
      return created;
    },
    [load],
  );

  return { kernel, team, error, toggle, create };
}
