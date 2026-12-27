import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { type BleConnectionState } from '../app/bluetooth';
import { getBleService } from '../app/bleService';
import {
  createTag,
  rssiToDistance,
  shouldAlarm,
  type ConnectionStatus,
  type RadarTag,
  type TagKind,
  type TrackerSource,
} from '../app/radar';
import { ringtoneService, type RingtoneName } from '../app/ringtones';
import { loadFromStorage, saveToStorage } from '../app/storage';

const STORAGE_KEY = 'daimon_radar_tags';
const ALARM_COOLDOWN_MS = 20_000;

function migrate(raw: unknown): RadarTag[] {
  if (!Array.isArray(raw)) return [];
  return raw.map((item) => {
    const t = item as Partial<RadarTag>;
    return {
      id: t.id ?? crypto.randomUUID(),
      name: t.name ?? 'Tag',
      kind: (t.kind ?? 'otro') as TagKind,
      source: (t.source ?? 'itag') as TrackerSource,
      battery: t.battery ?? 100,
      lastSeenAt: t.lastSeenAt ?? Date.now(),
      sound: (t.sound ?? 'Radar') as RingtoneName,
      alertDistance: t.alertDistance ?? 10,
      alertOnDisconnect: t.alertOnDisconnect ?? true,
      bleDeviceId: t.bleDeviceId,
      connectionStatus: 'disconnected',
      rssi: undefined,
    };
  });
}

function readTags(): RadarTag[] {
  return migrate(loadFromStorage<unknown>(STORAGE_KEY, []));
}

const STATUS_MAP: Record<BleConnectionState, ConnectionStatus> = {
  disconnected: 'disconnected',
  connecting: 'connecting',
  connected: 'connected',
  error: 'disconnected',
};

export interface UseRadar {
  tags: RadarTag[];
  now: number;
  bleAvailable: boolean;
  scanning: boolean;
  ringingId: string | null;
  alarmingId: string | null;
  distanceOf: (tag: RadarTag) => number | null;
  scanItag: () => Promise<void>;
  registerPhone: (name: string) => void;
  registerHarband: (name: string) => void;
  connect: (id: string) => Promise<void>;
  disconnect: (id: string) => Promise<void>;
  ring: (id: string) => Promise<void>;
  update: (id: string, patch: Partial<RadarTag>) => void;
  remove: (id: string) => void;
  markSeen: (id: string) => void;
}

/** Tracker radar state: BLE wiring, persistence and the leaving-alarm monitor. */
export function useRadar(): UseRadar {
  const [tags, setTags] = useState<RadarTag[]>(readTags);
  const [now, setNow] = useState(() => Date.now());
  const [scanning, setScanning] = useState(false);
  const [ringingId, setRingingId] = useState<string | null>(null);
  const [alarmingId, setAlarmingId] = useState<string | null>(null);

  const tagsRef = useRef(tags);
  tagsRef.current = tags;
  const lastAlarmAt = useRef<Map<string, number>>(new Map());

  // Native BLE on Android, Web Bluetooth in the browser/PWA — same interface.
  const ble = useMemo(() => getBleService(), []);
  const bleAvailable = useMemo(() => ble.isAvailable(), [ble]);

  useEffect(() => {
    saveToStorage(STORAGE_KEY, tags);
  }, [tags]);

  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, []);

  const patchByDevice = useCallback((deviceId: string, patch: Partial<RadarTag>) => {
    setTags((prev) =>
      prev.map((t) => (t.bleDeviceId === deviceId ? { ...t, ...patch } : t)),
    );
  }, []);

  // Fire the per-tag ringtone when a tag breaches its radius or drops out.
  const evaluateAlarm = useCallback((tag: RadarTag, distance: number | null) => {
    const connected = tag.connectionStatus === 'connected';
    if (!shouldAlarm(tag, distance, connected)) return;
    const last = lastAlarmAt.current.get(tag.id) ?? 0;
    if (Date.now() - last < ALARM_COOLDOWN_MS) return;
    lastAlarmAt.current.set(tag.id, Date.now());
    void ringtoneService.play(tag.sound, 2500);
    setAlarmingId(tag.id);
    setTimeout(() => setAlarmingId((c) => (c === tag.id ? null : c)), 2500);
  }, []);

  useEffect(() => {
    ble.setCallbacks({
      onConnectionChange: (deviceId, state) => {
        const status = STATUS_MAP[state];
        patchByDevice(deviceId, { connectionStatus: status, lastSeenAt: Date.now() });
        if (state === 'disconnected') {
          const tag = tagsRef.current.find((t) => t.bleDeviceId === deviceId);
          if (tag) evaluateAlarm({ ...tag, connectionStatus: 'disconnected' }, null);
        }
      },
      onBattery: (deviceId, level) => patchByDevice(deviceId, { battery: level }),
      onRssi: (deviceId, rssi) => {
        patchByDevice(deviceId, { rssi, lastSeenAt: Date.now() });
        const tag = tagsRef.current.find((t) => t.bleDeviceId === deviceId);
        if (tag) evaluateAlarm({ ...tag, rssi }, rssiToDistance(rssi));
      },
    });
  }, [ble, patchByDevice, evaluateAlarm]);

  const distanceOf = useCallback(
    (tag: RadarTag): number | null => (tag.rssi != null ? rssiToDistance(tag.rssi) : null),
    [],
  );

  const scanItag = useCallback(async () => {
    if (!bleAvailable) return;
    setScanning(true);
    try {
      const device = await ble.requestDevice();
      if (!device) return;
      setTags((prev) => {
        if (prev.some((t) => t.bleDeviceId === device.id)) return prev;
        return [
          ...prev,
          createTag(device.name, 'otro', Date.now(), { source: 'itag', bleDeviceId: device.id }),
        ];
      });
    } finally {
      setScanning(false);
    }
  }, [ble, bleAvailable]);

  const registerPhone = useCallback((name: string) => {
    setTags((prev) => [
      ...prev,
      createTag(name || 'Mi teléfono', 'telefono', Date.now(), {
        source: 'phone',
        sound: 'Campanilla',
        alertDistance: 0,
      }),
    ]);
  }, []);

  const registerHarband = useCallback((name: string) => {
    setTags((prev) => [
      ...prev,
      createTag(name || 'D-Hårband', 'harband', Date.now(), {
        source: 'harband',
        sound: 'Señal',
      }),
    ]);
  }, []);

  const connect = useCallback(async (id: string) => {
    const tag = tagsRef.current.find((t) => t.id === id);
    if (!tag?.bleDeviceId) return;
    await ble.connect(tag.bleDeviceId);
  }, [ble]);

  const disconnect = useCallback(async (id: string) => {
    const tag = tagsRef.current.find((t) => t.id === id);
    if (!tag?.bleDeviceId) return;
    await ble.disconnect(tag.bleDeviceId);
  }, [ble]);

  const ring = useCallback(async (id: string) => {
    const tag = tagsRef.current.find((t) => t.id === id);
    if (!tag) return;
    setRingingId(id);
    setTimeout(() => setRingingId((c) => (c === id ? null : c)), 2800);
    // Real iTags beep on the device; phone/harband channels aren't wired yet,
    // so we sound the tone locally as feedback.
    if (tag.source === 'itag' && tag.bleDeviceId && tag.connectionStatus === 'connected') {
      const ok = await ble.ring(tag.bleDeviceId);
      if (ok) return;
    }
    void ringtoneService.play(tag.sound, 2500);
  }, [ble]);

  const update = useCallback((id: string, patch: Partial<RadarTag>) => {
    setTags((prev) => prev.map((t) => (t.id === id ? { ...t, ...patch } : t)));
  }, []);

  const remove = useCallback((id: string) => {
    const tag = tagsRef.current.find((t) => t.id === id);
    if (tag?.bleDeviceId) ble.removeDevice(tag.bleDeviceId);
    setTags((prev) => prev.filter((t) => t.id !== id));
  }, [ble]);

  const markSeen = useCallback((id: string) => {
    setTags((prev) => prev.map((t) => (t.id === id ? { ...t, lastSeenAt: Date.now() } : t)));
    setNow(Date.now());
  }, []);

  return {
    tags,
    now,
    bleAvailable,
    scanning,
    ringingId,
    alarmingId,
    distanceOf,
    scanItag,
    registerPhone,
    registerHarband,
    connect,
    disconnect,
    ring,
    update,
    remove,
    markSeen,
  };
}
