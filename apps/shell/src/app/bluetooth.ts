// Web Bluetooth service for iTag-style trackers (any brand exposing the
// common immediate-alert profile). Handles the device picker, GATT connection,
// battery, the ring command, and live RSSI via advertisement broadcasts.

// Generic iTag immediate-alert profile (used by most cheap iTag/Tile clones).
export const ITAG_SERVICE_UUID = '0000ffe0-0000-1000-8000-00805f9b34fb';
export const ITAG_CHARACTERISTIC_UUID = '0000ffe1-0000-1000-8000-00805f9b34fb';
export const IMMEDIATE_ALERT_SERVICE = '00001802-0000-1000-8000-00805f9b34fb';
export const ALERT_LEVEL_CHARACTERISTIC = '00002a06-0000-1000-8000-00805f9b34fb';
export const BATTERY_SERVICE_UUID = '0000180f-0000-1000-8000-00805f9b34fb';
export const BATTERY_LEVEL_UUID = '00002a19-0000-1000-8000-00805f9b34fb';
export const DEVICE_INFO_SERVICE_UUID = '0000180a-0000-1000-8000-00805f9b34fb';

export type BleConnectionState = 'disconnected' | 'connecting' | 'connected' | 'error';

export interface BleDeviceInfo {
  id: string;
  name: string;
  rssi: number | null;
}

interface BleDeviceState {
  info: BleDeviceInfo;
  state: BleConnectionState;
  battery: number | null;
  device: BluetoothDevice;
  server: BluetoothRemoteGATTServer | null;
  watchingAdvertisements: boolean;
}

export interface BleCallbacks {
  onConnectionChange?: (deviceId: string, state: BleConnectionState) => void;
  onButtonPress?: (deviceId: string) => void;
  onBattery?: (deviceId: string, level: number) => void;
  onRssi?: (deviceId: string, rssi: number) => void;
  onError?: (error: Error) => void;
}

class BluetoothService {
  private devices = new Map<string, BleDeviceState>();
  private callbacks: BleCallbacks = {};

  isAvailable(): boolean {
    return typeof navigator !== 'undefined' && 'bluetooth' in navigator;
  }

  setCallbacks(callbacks: BleCallbacks): void {
    this.callbacks = { ...this.callbacks, ...callbacks };
  }

  /** Show the browser device picker. Returns the chosen device, or null if cancelled. */
  async requestDevice(): Promise<BleDeviceInfo | null> {
    if (!this.isAvailable()) {
      this.callbacks.onError?.(new Error('Bluetooth no disponible en este navegador'));
      return null;
    }
    try {
      const device = await navigator.bluetooth.requestDevice({
        // Any tracker is fair game: known profiles, common name prefixes, or all.
        filters: [
          { services: [ITAG_SERVICE_UUID] },
          { services: [IMMEDIATE_ALERT_SERVICE] },
          { namePrefix: 'iTAG' },
          { namePrefix: 'iTag' },
          { namePrefix: 'ITAG' },
          { namePrefix: 'Tile' },
        ],
        optionalServices: [
          ITAG_SERVICE_UUID,
          IMMEDIATE_ALERT_SERVICE,
          BATTERY_SERVICE_UUID,
          DEVICE_INFO_SERVICE_UUID,
        ],
      });
      const info: BleDeviceInfo = { id: device.id, name: device.name ?? 'Tag', rssi: null };
      this.devices.set(device.id, {
        info,
        state: 'disconnected',
        battery: null,
        device,
        server: null,
        watchingAdvertisements: false,
      });
      device.addEventListener('gattserverdisconnected', () => this.handleDisconnect(device.id));
      void this.watchAdvertisements(device.id);
      return info;
    } catch (error) {
      if (error instanceof Error && error.name === 'NotFoundError') return null;
      this.callbacks.onError?.(error as Error);
      return null;
    }
  }

  async connect(deviceId: string): Promise<boolean> {
    const entry = this.devices.get(deviceId);
    if (!entry) {
      this.callbacks.onError?.(new Error('Dispositivo no encontrado'));
      return false;
    }
    try {
      this.setState(deviceId, 'connecting');
      const server = await entry.device.gatt?.connect();
      if (!server) throw new Error('No se pudo conectar al servidor GATT');
      entry.server = server;
      this.setState(deviceId, 'connected');
      await this.readBattery(deviceId);
      await this.subscribeButton(deviceId);
      return true;
    } catch (error) {
      this.setState(deviceId, 'error');
      this.callbacks.onError?.(error as Error);
      return false;
    }
  }

  async disconnect(deviceId: string): Promise<void> {
    const entry = this.devices.get(deviceId);
    if (entry?.server?.connected) entry.server.disconnect();
    if (entry) entry.server = null;
    this.setState(deviceId, 'disconnected');
  }

  async readBattery(deviceId: string): Promise<number | null> {
    const entry = this.devices.get(deviceId);
    if (!entry?.server?.connected) return null;
    try {
      const service = await entry.server.getPrimaryService(BATTERY_SERVICE_UUID);
      const characteristic = await service.getCharacteristic(BATTERY_LEVEL_UUID);
      const value = await characteristic.readValue();
      const level = value.getUint8(0);
      entry.battery = level;
      this.callbacks.onBattery?.(deviceId, level);
      return level;
    } catch {
      return null;
    }
  }

  /** Make the tag beep. Tries the iTag profile, falls back to immediate-alert. */
  async ring(deviceId: string): Promise<boolean> {
    const entry = this.devices.get(deviceId);
    if (!entry?.server?.connected) {
      this.callbacks.onError?.(new Error('Tag no conectado'));
      return false;
    }
    try {
      const characteristic = await this.alertCharacteristic(entry.server);
      await characteristic.writeValue(new Uint8Array([0x01]));
      setTimeout(() => {
        void characteristic.writeValue(new Uint8Array([0x00])).catch(() => undefined);
      }, 3000);
      return true;
    } catch (error) {
      this.callbacks.onError?.(error as Error);
      return false;
    }
  }

  async stopRinging(deviceId: string): Promise<boolean> {
    const entry = this.devices.get(deviceId);
    if (!entry?.server?.connected) return false;
    try {
      const characteristic = await this.alertCharacteristic(entry.server);
      await characteristic.writeValue(new Uint8Array([0x00]));
      return true;
    } catch {
      return false;
    }
  }

  removeDevice(deviceId: string): void {
    void this.disconnect(deviceId);
    this.devices.delete(deviceId);
  }

  getState(deviceId: string): BleConnectionState {
    return this.devices.get(deviceId)?.state ?? 'disconnected';
  }

  private async alertCharacteristic(
    server: BluetoothRemoteGATTServer,
  ): Promise<BluetoothRemoteGATTCharacteristic> {
    try {
      const service = await server.getPrimaryService(ITAG_SERVICE_UUID);
      return await service.getCharacteristic(ITAG_CHARACTERISTIC_UUID);
    } catch {
      const service = await server.getPrimaryService(IMMEDIATE_ALERT_SERVICE);
      return service.getCharacteristic(ALERT_LEVEL_CHARACTERISTIC);
    }
  }

  private async subscribeButton(deviceId: string): Promise<void> {
    const entry = this.devices.get(deviceId);
    if (!entry?.server?.connected) return;
    try {
      const service = await entry.server.getPrimaryService(ITAG_SERVICE_UUID);
      const characteristic = await service.getCharacteristic(ITAG_CHARACTERISTIC_UUID);
      await characteristic.startNotifications();
      characteristic.addEventListener('characteristicvaluechanged', () => {
        this.callbacks.onButtonPress?.(deviceId);
      });
    } catch {
      // Not all tags expose the button characteristic.
    }
  }

  /** Subscribe to advertisement broadcasts for live RSSI (Chrome, secure ctx). */
  private async watchAdvertisements(deviceId: string): Promise<void> {
    const entry = this.devices.get(deviceId);
    if (!entry || entry.watchingAdvertisements) return;
    if (typeof entry.device.watchAdvertisements !== 'function') return;
    try {
      entry.device.addEventListener('advertisementreceived', (event) => {
        if (typeof event.rssi === 'number') {
          entry.info.rssi = event.rssi;
          this.callbacks.onRssi?.(deviceId, event.rssi);
        }
      });
      await entry.device.watchAdvertisements();
      entry.watchingAdvertisements = true;
    } catch {
      // Experimental API; absence just means no live distance.
    }
  }

  private handleDisconnect(deviceId: string): void {
    const entry = this.devices.get(deviceId);
    if (entry) entry.server = null;
    this.setState(deviceId, 'disconnected');
  }

  private setState(deviceId: string, state: BleConnectionState): void {
    const entry = this.devices.get(deviceId);
    if (!entry) return;
    entry.state = state;
    this.callbacks.onConnectionChange?.(deviceId, state);
  }
}

export const bluetoothService = new BluetoothService();
