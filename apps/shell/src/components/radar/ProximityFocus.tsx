import {
  IconBluetooth,
  IconBluetoothConnected,
  IconChevronLeft,
  IconVolume,
} from '@tabler/icons-react';

import { distanceLabel, proximityFor, type ProximityTier, type RadarTag } from '../../app/radar';
import { ringtoneService } from '../../app/ringtones';
import { KindIcon } from './iconForKind';

interface ProximityFocusProps {
  tag: RadarTag;
  distance: number | null;
  ringing: boolean;
  onBack: () => void;
  onConnect: () => void;
  onRing: () => void;
}

const TIER_COLOR: Record<ProximityTier, string> = {
  here: 'text-emerald-300',
  'very-close': 'text-emerald-300',
  near: 'text-amber-300',
  warm: 'text-orange-300',
  cold: 'text-sky-300',
};

/** Locate view: live distance + proximity for one tag, with connect/ring. */
export function ProximityFocus({
  tag,
  distance,
  ringing,
  onBack,
  onConnect,
  onRing,
}: ProximityFocusProps) {
  const proximity = distance != null ? proximityFor(distance) : null;
  const connected = tag.connectionStatus === 'connected';
  const color = proximity ? TIER_COLOR[proximity.tier] : 'text-ink';

  return (
    <section className="flex min-w-0 flex-1 flex-col">
      <header className="flex items-center gap-3 border-b border-divider px-4 py-3">
        <button
          type="button"
          onClick={onBack}
          aria-label="Volver"
          className="rounded-lg p-1.5 text-ink-muted transition hover:bg-edge hover:text-ink"
        >
          <IconChevronLeft size={18} />
        </button>
        <KindIcon kind={tag.kind} size={18} />
        <span className="truncate text-sm font-medium text-ink">{tag.name}</span>
        <span
          className={`ml-auto flex items-center gap-1 text-xs ${
            connected ? 'text-emerald-300' : 'text-ink-faint'
          }`}
        >
          {connected ? <IconBluetoothConnected size={14} /> : <IconBluetooth size={14} />}
          {connected ? 'Conectado' : 'Desconectado'}
        </span>
      </header>

      <div className="flex flex-1 flex-col items-center justify-center gap-2 py-10">
        <p className={`text-6xl font-semibold tracking-tight ${color}`}>
          {distanceLabel(distance)}
        </p>
        <p className="text-xs uppercase tracking-[0.18em] text-ink-faint">
          {proximity?.label ?? (connected ? 'Sin lectura de señal' : 'Conectá para medir')}
        </p>
      </div>

      <div className="flex flex-col gap-2 border-t border-divider px-4 py-3">
        <div className="flex gap-2">
          {tag.source === 'itag' && tag.bleDeviceId && !connected && (
            <button
              type="button"
              onClick={onConnect}
              className="flex flex-1 items-center justify-center gap-2 rounded-lg border border-edge px-3 py-2 text-sm text-ink-soft transition hover:bg-edge"
            >
              <IconBluetooth size={16} /> Conectar
            </button>
          )}
          <button
            type="button"
            onClick={onRing}
            disabled={ringing}
            className={`flex flex-1 items-center justify-center gap-2 rounded-lg px-3 py-2 text-sm font-medium transition ${
              ringing
                ? 'bg-indigo-500/30 text-indigo-200'
                : 'bg-indigo-500/80 text-white hover:bg-indigo-400'
            }`}
          >
            <IconVolume size={16} /> {ringing ? 'Sonando…' : 'Hacer sonar'}
          </button>
        </div>
        <button
          type="button"
          onClick={() => void ringtoneService.preview(tag.sound)}
          className="flex items-center justify-center gap-2 rounded-lg border border-edge px-3 py-1.5 text-xs text-ink-muted transition hover:bg-edge"
        >
          <IconVolume size={14} /> Tono: {tag.sound}
        </button>
      </div>
    </section>
  );
}
