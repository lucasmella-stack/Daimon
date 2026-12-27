import { useState } from 'react';
import {
  IconBluetooth,
  IconDeviceMobile,
  IconDeviceWatch,
  IconPlus,
} from '@tabler/icons-react';

import { Spinner } from '../ui/Spinner';

type Draft = 'phone' | 'harband' | null;

interface AddTagMenuProps {
  bleAvailable: boolean;
  scanning: boolean;
  onScanItag: () => void;
  onRegisterPhone: (name: string) => void;
  onRegisterHarband: (name: string) => void;
}

/** Registration row: pair a BLE iTag, or register the phone / a D-Hårband. */
export function AddTagMenu({
  bleAvailable,
  scanning,
  onScanItag,
  onRegisterPhone,
  onRegisterHarband,
}: AddTagMenuProps) {
  const [draft, setDraft] = useState<Draft>(null);
  const [name, setName] = useState('');

  const submit = () => {
    if (draft === 'phone') onRegisterPhone(name);
    if (draft === 'harband') onRegisterHarband(name);
    setName('');
    setDraft(null);
  };

  if (draft) {
    return (
      <form
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
        className="flex items-center gap-2"
      >
        <input
          autoFocus
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder={draft === 'phone' ? 'Nombre del teléfono' : 'Nombre del D-Hårband'}
          className="min-w-0 flex-1 rounded-lg bg-field px-3 py-1.5 text-sm text-ink-soft focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent sm:w-56"
        />
        <button
          type="submit"
          className="shrink-0 rounded-lg bg-indigo-500/80 px-3 py-1.5 text-sm font-medium text-white transition hover:bg-indigo-400"
        >
          Registrar
        </button>
        <button
          type="button"
          onClick={() => {
            setDraft(null);
            setName('');
          }}
          className="shrink-0 rounded-lg px-2 py-1.5 text-sm text-ink-muted hover:text-ink"
        >
          Cancelar
        </button>
      </form>
    );
  }

  return (
    <div className="flex flex-wrap items-center gap-2">
      <button
        type="button"
        onClick={onScanItag}
        disabled={!bleAvailable || scanning}
        title={bleAvailable ? 'Vincular un iTag por Bluetooth' : 'Bluetooth no disponible en este navegador'}
        className="flex items-center gap-2 rounded-lg bg-indigo-500/80 px-3 py-1.5 text-sm font-medium text-white transition hover:bg-indigo-400 disabled:opacity-40"
      >
        {scanning ? <Spinner size={16} /> : <IconBluetooth size={16} />}
        Vincular iTag
      </button>
      <button
        type="button"
        onClick={() => setDraft('phone')}
        className="flex items-center gap-2 rounded-lg border border-edge px-3 py-1.5 text-sm text-ink-soft transition hover:bg-edge"
      >
        <IconDeviceMobile size={16} /> Teléfono
      </button>
      <button
        type="button"
        onClick={() => setDraft('harband')}
        className="flex items-center gap-2 rounded-lg border border-edge px-3 py-1.5 text-sm text-ink-soft transition hover:bg-edge"
      >
        <IconDeviceWatch size={16} /> D-Hårband
      </button>
      {!bleAvailable && (
        <span className="flex items-center gap-1 text-xs text-ink-faint">
          <IconPlus size={12} /> Bluetooth requiere Chrome/Edge sobre HTTPS o localhost
        </span>
      )}
    </div>
  );
}
