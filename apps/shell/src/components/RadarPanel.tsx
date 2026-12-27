import { useEffect, useRef, useState, type ReactNode } from 'react';
import {
  IconBluetooth,
  IconBluetoothConnected,
  IconRadar2,
  IconSettings,
  IconTarget,
  IconVolume,
} from '@tabler/icons-react';

import { StateButton } from './ui/StateButton';

import {
  distanceLabel,
  lastSeenLabel,
  proximityScore,
  type RadarTag,
} from '../app/radar';
import { ringtoneService, type SweepSound } from '../app/ringtones';
import { useRadar } from '../hooks/useRadar';
import { AddTagMenu } from './radar/AddTagMenu';
import { ProximityFocus } from './radar/ProximityFocus';
import { RadarScope } from './radar/RadarScope';
import { TagConfigModal } from './radar/TagConfigModal';
import { KindIcon } from './radar/iconForKind';

interface RadarPanelProps {
  /** The daimon sphere at the radar's center — it's daimon who watches. */
  bubble?: ReactNode;
  /** Sweep sound, chosen in Settings → Radar. */
  sweepSound: SweepSound;
}

const SWEEP_MIN_MS = 140;
const SWEEP_MAX_MS = 900;

/** Tracker radar: phone, D-Hårbands and any-brand iTags orbiting the sphere. */
export function RadarPanel({ bubble, sweepSound }: RadarPanelProps) {
  const radar = useRadar();
  const [focusId, setFocusId] = useState<string | null>(null);
  const [configTag, setConfigTag] = useState<RadarTag | null>(null);
  const [sweeping, setSweeping] = useState(false);

  const focusTag = radar.tags.find((t) => t.id === focusId) ?? null;

  // The mapping sound: ping faster and higher as the nearest tracker closes in,
  // like a metal detector. Reads live tags through a ref so it never re-arms.
  const tagsRef = useRef(radar.tags);
  tagsRef.current = radar.tags;
  const { distanceOf } = radar;

  useEffect(() => {
    if (!sweeping) return;
    let timer: ReturnType<typeof setTimeout>;
    const tick = () => {
      let nearest = 0;
      for (const tag of tagsRef.current) {
        nearest = Math.max(nearest, proximityScore(distanceOf(tag)));
      }
      ringtoneService.sweepTick(sweepSound, nearest);
      timer = setTimeout(tick, SWEEP_MAX_MS - nearest * (SWEEP_MAX_MS - SWEEP_MIN_MS));
    };
    tick();
    return () => clearTimeout(timer);
  }, [sweeping, sweepSound, distanceOf]);

  return (
    <div className="mx-auto w-full max-w-5xl">
      <header className="flex flex-col gap-4 border-b border-divider pb-4 lg:flex-row lg:items-start lg:justify-between">
        <div className="min-w-0">
          <h2 className="text-lg font-semibold text-ink">Radar</h2>
          <p className="text-sm text-ink-muted">
            Tu teléfono, los D-Hårbands y cualquier iTag, orbitando alrededor de daimon. Registralos,
            configurá su tono y un radio de alerta — él los vigila.
          </p>
        </div>
        <div className="flex shrink-0 flex-wrap items-center gap-2">
          <StateButton
            labels={{ off: 'Mapear', on: 'Mapeando…' }}
            state={sweeping ? 'on' : 'off'}
            icon={<IconRadar2 size={16} />}
            pulseOn="on"
            size="md"
            onClick={() => setSweeping((s) => !s)}
          />
          <AddTagMenu
            bleAvailable={radar.bleAvailable}
            scanning={radar.scanning}
            onScanItag={() => void radar.scanItag()}
            onRegisterPhone={radar.registerPhone}
            onRegisterHarband={radar.registerHarband}
          />
        </div>
      </header>

      <div className="flex flex-col gap-0 lg:flex-row">
        <section className="flex items-center justify-center border-b border-divider py-10 lg:w-1/2 lg:border-b-0 lg:border-r">
          <RadarScope
            tags={radar.tags}
            now={radar.now}
            distanceOf={radar.distanceOf}
            onSelect={(tag) => setFocusId(tag.id)}
            ringingId={radar.ringingId}
            alarmingId={radar.alarmingId}
            sweeping={sweeping}
            bubble={bubble}
          />
        </section>

        {focusTag ? (
          <ProximityFocus
            tag={focusTag}
            distance={radar.distanceOf(focusTag)}
            ringing={radar.ringingId === focusTag.id}
            onBack={() => setFocusId(null)}
            onConnect={() => void radar.connect(focusTag.id)}
            onRing={() => void radar.ring(focusTag.id)}
          />
        ) : (
          <section className="flex min-w-0 flex-1 flex-col">
            {radar.tags.length === 0 ? (
              <p className="px-4 py-10 text-center text-sm italic text-ink-faint">
                Todavía no hay objetos. Registrá tu teléfono, un D-Hårband o vinculá un iTag desde el
                encabezado.
              </p>
            ) : (
              radar.tags.map((tag) => (
                <TagRow
                  key={tag.id}
                  tag={tag}
                  now={radar.now}
                  distance={radar.distanceOf(tag)}
                  ringing={radar.ringingId === tag.id}
                  alarming={radar.alarmingId === tag.id}
                  onLocate={() => setFocusId(tag.id)}
                  onRing={() => void radar.ring(tag.id)}
                  onConnect={() => void radar.connect(tag.id)}
                  onConfigure={() => setConfigTag(tag)}
                />
              ))
            )}
          </section>
        )}
      </div>

      {configTag && (
        <TagConfigModal
          tag={configTag}
          onClose={() => setConfigTag(null)}
          onSave={(patch) => radar.update(configTag.id, patch)}
          onDelete={() => {
            radar.remove(configTag.id);
            if (focusId === configTag.id) setFocusId(null);
            setConfigTag(null);
          }}
        />
      )}
    </div>
  );
}

interface TagRowProps {
  tag: RadarTag;
  now: number;
  distance: number | null;
  ringing: boolean;
  alarming: boolean;
  onLocate: () => void;
  onRing: () => void;
  onConnect: () => void;
  onConfigure: () => void;
}

function TagRow({
  tag,
  now,
  distance,
  ringing,
  alarming,
  onLocate,
  onRing,
  onConnect,
  onConfigure,
}: TagRowProps) {
  const connected = tag.connectionStatus === 'connected';

  return (
    <div className="group flex items-center gap-3 border-b border-divider px-4 py-3">
      <KindIcon kind={tag.kind} size={20} />
      <div className="min-w-0 flex-1">
        <p className="flex items-center gap-2 text-sm text-ink">
          <span className="truncate">{tag.name}</span>
          {alarming && (
            <span className="shrink-0 animate-pulse text-2xs font-medium text-rose-300">
              ¡se aleja!
            </span>
          )}
          {ringing && !alarming && (
            <span className="shrink-0 animate-pulse text-2xs text-indigo-300">sonando…</span>
          )}
        </p>
        <p className="flex items-center gap-2 text-xs text-ink-muted">
          {connected ? (
            <IconBluetoothConnected size={12} className="text-emerald-300" />
          ) : (
            <IconBluetooth size={12} className="text-ink-faint" />
          )}
          {distance != null ? distanceLabel(distance) : lastSeenLabel(tag.lastSeenAt, now)}
          <span aria-hidden="true">·</span>
          🔋 {tag.battery}%
          {tag.alertDistance > 0 && (
            <>
              <span aria-hidden="true">·</span>
              alerta {tag.alertDistance} m
            </>
          )}
        </p>
      </div>
      <span className="flex shrink-0 items-center gap-1">
        <button
          type="button"
          onClick={onRing}
          title="Hacer sonar"
          aria-label={`Hacer sonar ${tag.name}`}
          className={`rounded-lg p-1.5 transition hover:bg-edge ${
            ringing ? 'text-indigo-300' : 'text-ink-muted hover:text-indigo-300'
          }`}
        >
          <IconVolume size={16} />
        </button>
        <button
          type="button"
          onClick={onLocate}
          title="Localizar"
          aria-label={`Localizar ${tag.name}`}
          className="rounded-lg p-1.5 text-ink-muted transition hover:bg-edge hover:text-indigo-300"
        >
          <IconTarget size={16} />
        </button>
        {tag.source === 'itag' && tag.bleDeviceId && !connected && (
          <button
            type="button"
            onClick={onConnect}
            title="Conectar"
            aria-label={`Conectar ${tag.name}`}
            className="rounded-lg p-1.5 text-ink-muted transition hover:bg-edge hover:text-emerald-300"
          >
            <IconBluetooth size={16} />
          </button>
        )}
        <button
          type="button"
          onClick={onConfigure}
          title="Ajustes"
          aria-label={`Ajustes de ${tag.name}`}
          className="rounded-lg p-1.5 text-ink-muted transition hover:bg-edge hover:text-ink"
        >
          <IconSettings size={16} />
        </button>
      </span>
    </div>
  );
}
