import React, { useEffect, useState, type ReactNode } from 'react';
import {
  IconAccessPoint,
  IconBulb,
  IconDevices,
  IconPlug,
  IconTemperature,
  IconTrash,
  IconVolume,
} from '@tabler/icons-react';

import {
  countOn,
  createDevice,
  DEVICE_TYPES,
  groupByRoom,
  toggleDevice,
  type DeviceType,
  type HouseDevice,
} from '../app/house';
import { loadFromStorage, saveToStorage } from '../app/storage';
import { ConfirmButton } from './ui/ConfirmButton';
import { Select } from './ui/Select';
import { Switch } from './ui/Switch';

const STORAGE_KEY = 'daimon_house_devices';

const TYPE_ICON: Record<DeviceType, ReactNode> = {
  enchufe: <IconPlug size={18} />,
  luz: <IconBulb size={18} />,
  sensor: <IconAccessPoint size={18} />,
  clima: <IconTemperature size={18} />,
  parlante: <IconVolume size={18} />,
  otro: <IconDevices size={18} />,
};

function readDevices(): HouseDevice[] {
  return loadFromStorage<HouseDevice[]>(STORAGE_KEY, []);
}

/** Smart home: register the house's devices and drive them from daimon. */
export function HousePanel() {
  const [devices, setDevices] = useState<HouseDevice[]>(readDevices);
  const [draftName, setDraftName] = useState('');
  const [draftRoom, setDraftRoom] = useState('');
  const [draftType, setDraftType] = useState<DeviceType>('enchufe');

  useEffect(() => {
    saveToStorage(STORAGE_KEY, devices);
  }, [devices]);

  const register = (e: React.FormEvent) => {
    e.preventDefault();
    if (!draftName.trim()) return;
    setDevices((prev) => [...prev, createDevice(draftName, draftRoom, draftType, Date.now())]);
    setDraftName('');
  };

  const groups = groupByRoom(devices);
  const onCount = countOn(devices);

  return (
    <div className="mx-auto w-full max-w-5xl">
      <header className="flex flex-wrap items-end justify-between gap-3 border-b border-divider pb-4">
        <div>
          <h2 className="text-lg font-semibold text-ink">Casa</h2>
          <p className="text-sm text-ink-muted">
            Los dispositivos de tu casa, a un toque de daimon: enchufes, luces, sensores.
          </p>
        </div>
        <p className="text-xs text-ink-muted">
          {devices.length} dispositivos
          <span aria-hidden="true"> · </span>
          <span className={onCount > 0 ? 'text-emerald-400' : ''}>{onCount} encendidos</span>
          <span aria-hidden="true"> · </span>
          {groups.length} ambientes
        </p>
      </header>

      <form onSubmit={register} className="flex flex-wrap items-center gap-2 border-b border-divider px-1 py-3">
        <input
          type="text"
          value={draftName}
          onChange={(e) => setDraftName(e.target.value)}
          placeholder="Nombre — ej: Enchufe de la pava"
          className="min-w-44 flex-1 rounded-lg bg-field px-3 py-1.5 text-sm text-ink-soft focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent"
        />
        <input
          type="text"
          value={draftRoom}
          onChange={(e) => setDraftRoom(e.target.value)}
          placeholder="Ambiente — ej: Cocina"
          className="w-40 rounded-lg bg-field px-3 py-1.5 text-sm text-ink-soft focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent"
        />
        <Select
          value={draftType}
          onChange={(value) => setDraftType(value)}
          aria-label="Tipo de dispositivo"
          options={DEVICE_TYPES.map((t) => ({ value: t.type, label: t.label }))}
        />
        <button
          type="submit"
          disabled={!draftName.trim()}
          className="shrink-0 rounded-lg bg-indigo-500/80 px-3 py-1.5 text-sm font-medium text-white transition hover:bg-indigo-400 disabled:opacity-40"
        >
          Registrar
        </button>
      </form>

      {devices.length === 0 ? (
        <p className="px-4 py-12 text-center text-sm italic text-ink-faint">
          Casa vacía por ahora. Registrá un enchufe inteligente, una luz o un sensor para empezar.
        </p>
      ) : (
        groups.map(([room, roomDevices]) => (
          <section key={room} className="border-b border-divider py-4">
            <h3 className="px-1 pb-2 text-2xs font-semibold uppercase tracking-wider text-ink-faint">
              {room}
            </h3>
            <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
              {roomDevices.map((device) => (
                <div
                  key={device.id}
                  className={`group flex items-center gap-3 rounded-xl border px-3 py-2.5 transition ${
                    device.on
                      ? 'border-indigo-500/40 bg-indigo-500/10'
                      : 'border-edge bg-field'
                  }`}
                >
                  <span className={device.on ? 'text-indigo-300' : 'text-ink-faint'}>
                    {TYPE_ICON[device.type]}
                  </span>
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm text-ink">{device.name}</p>
                    <p className="text-xs text-ink-muted">
                      {DEVICE_TYPES.find((t) => t.type === device.type)?.label ?? device.type}
                    </p>
                  </div>
                  <span className="shrink-0 opacity-0 transition group-hover:opacity-100">
                    <ConfirmButton
                      icon={<IconTrash size={15} />}
                      label={<span className="sr-only">Quitar {device.name}</span>}
                      question={`¿Quitar ${device.name}?`}
                      confirmLabel="Quitar"
                      doneLabel="Quitado"
                      danger
                      onConfirm={() =>
                        setDevices((prev) => prev.filter((d) => d.id !== device.id))
                      }
                    />
                  </span>
                  <Switch
                    checked={device.on}
                    onChange={() => setDevices((prev) => toggleDevice(prev, device.id))}
                    aria-label={`${device.on ? 'Apagar' : 'Encender'} ${device.name}`}
                  />
                </div>
              ))}
            </div>
          </section>
        ))
      )}
    </div>
  );
}
