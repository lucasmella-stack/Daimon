import {
  bluetoothService,
  type BleCallbacks,
  type BleConnectionState,
  type BleDeviceInfo,
} from './bluetooth';

/**
 * Transport-agnostic BLE surface for the Radar/iTag feature. Hoy la cumple sólo
 * Web Bluetooth (`bluetooth.ts`); una implementación nativa futura (Expo) entra
 * por acá sin que `useRadar` se entere.
 */
export interface BleService {
  isAvailable(): boolean;
  setCallbacks(callbacks: BleCallbacks): void;
  requestDevice(): Promise<BleDeviceInfo | null>;
  connect(deviceId: string): Promise<boolean>;
  disconnect(deviceId: string): Promise<void>;
  readBattery(deviceId: string): Promise<number | null>;
  ring(deviceId: string): Promise<boolean>;
  stopRinging(deviceId: string): Promise<boolean>;
  removeDevice(deviceId: string): void;
  getState(deviceId: string): BleConnectionState;
}

/**
 * El servicio BLE: Web Bluetooth (navegador/PWA). La versión nativa de Android
 * (Capacitor) se sacó con la app vieja el 11/11/2026; la de Expo va aparte.
 */
export function getBleService(): BleService {
  return bluetoothService;
}
