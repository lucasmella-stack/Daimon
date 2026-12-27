export type HarbandRuntimeState = 'disabled' | 'discovering' | 'connected' | 'streaming' | 'error';

export type HarbandCapabilityId = 'left-camera' | 'right-camera' | 'led' | 'bone-conduction';

export interface HarbandCapability {
  id: HarbandCapabilityId;
  label: string;
  enabled: boolean;
}

export interface HarbandVisionConfig {
  enabled: boolean;
  endpoint: string;
  model: string;
}

export interface HarbandStatus {
  id: 'daimon-harband';
  label: 'D-Hårband';
  enabled: boolean;
  materialsReady: boolean;
  state: HarbandRuntimeState;
  vision: HarbandVisionConfig;
  capabilities: HarbandCapability[];
}

export const HARBAND_CAPABILITIES: HarbandCapability[] = [
  { id: 'left-camera', label: 'camara izquierda', enabled: false },
  { id: 'right-camera', label: 'camara derecha', enabled: false },
  { id: 'led', label: 'LED', enabled: false },
  { id: 'bone-conduction', label: 'conduccion osea', enabled: false },
];