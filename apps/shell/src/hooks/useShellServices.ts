import { useEffect } from "react";

import type { HarbandStatus } from "../harband/types";
import { useHarband } from "./useHarband";
import { useHealth, type HealthState } from "./useHealth";
import { usePwa, type PwaApi } from "./usePwa";

export interface ShellServicesApi {
  harband: HarbandStatus;
  health: HealthState;
  pwa: PwaApi;
}

/**
 * Los servicios de fondo del shell: salud del stack, hårband, PWA y push.
 * Corren en cualquier vista y nadie los apaga; acá se los pide una sola vez.
 */
export function useShellServices(): ShellServicesApi {
  const harband = useHarband();
  const health = useHealth();
  const pwa = usePwa();

  useEffect(() => {
    if (!pwa.storagePersisted) void pwa.requestPersistentStorage();
  }, [pwa]);


  return { harband, health, pwa };
}
