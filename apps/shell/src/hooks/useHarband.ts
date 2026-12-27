import { useMemo } from 'react';

import { HARBAND_CAPABILITIES } from '../harband/types.js';
import type { HarbandStatus } from '../harband/types.js';
import { LOCAL_VISION_URL } from '../voice/endpoints.js';

const DEFAULT_VISION_MODEL = import.meta.env.VITE_HARBAND_VISION_MODEL ?? 'local-vision';

export function useHarband(): HarbandStatus {
  return useMemo(
    () => ({
      id: 'daimon-harband',
      label: 'D-Hårband',
      enabled: false,
      materialsReady: true,
      state: 'disabled',
      vision: {
        enabled: false,
        // Pasa por el resolver: con un backend host configurado (móvil por
        // Tailscale) la visión NO vive en el localhost del teléfono.
        endpoint: LOCAL_VISION_URL,
        model: DEFAULT_VISION_MODEL,
      },
      capabilities: HARBAND_CAPABILITIES,
    }),
    [],
  );
}