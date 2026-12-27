export type DeviceType = 'enchufe' | 'luz' | 'sensor' | 'clima' | 'parlante' | 'otro';

export interface HouseDevice {
  id: string;
  name: string;
  room: string;
  type: DeviceType;
  on: boolean;
  addedAt: number;
}

export const DEVICE_TYPES: Array<{ type: DeviceType; label: string }> = [
  { type: 'enchufe', label: 'Enchufe inteligente' },
  { type: 'luz', label: 'Luz' },
  { type: 'sensor', label: 'Sensor' },
  { type: 'clima', label: 'Clima' },
  { type: 'parlante', label: 'Parlante' },
  { type: 'otro', label: 'Otro' },
];

export function createDevice(
  name: string,
  room: string,
  type: DeviceType,
  now: number,
): HouseDevice {
  return {
    id: crypto.randomUUID(),
    name: name.trim(),
    room: room.trim() || 'Sin ambiente',
    type,
    on: false,
    addedAt: now,
  };
}

/** Flips only the target device. */
export function toggleDevice(devices: HouseDevice[], id: string): HouseDevice[] {
  return devices.map((d) => (d.id === id ? { ...d, on: !d.on } : d));
}

/** Rooms alphabetically, each with its devices in insertion order. */
export function groupByRoom(devices: HouseDevice[]): Array<[string, HouseDevice[]]> {
  const byRoom = new Map<string, HouseDevice[]>();
  for (const device of devices) {
    const group = byRoom.get(device.room) ?? [];
    group.push(device);
    byRoom.set(device.room, group);
  }
  return [...byRoom.entries()].sort(([a], [b]) => a.localeCompare(b));
}

export function countOn(devices: HouseDevice[]): number {
  return devices.filter((d) => d.on).length;
}
