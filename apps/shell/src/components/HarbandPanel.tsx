import type { HarbandStatus } from '../harband/types.js';
import { HarbandIcon } from './HarbandIcon.js';

interface HarbandPanelProps {
  status: HarbandStatus;
}

const STATE_LABEL: Record<HarbandStatus['state'], string> = {
  disabled: 'inhabilitado',
  discovering: 'buscando',
  connected: 'conectado',
  streaming: 'vision',
  error: 'error',
};

export function HarbandPanel({ status }: HarbandPanelProps) {
  return (
    <section className="rounded-[28px] border border-edge bg-slate-950/45 p-4 text-ink-soft opacity-90 backdrop-blur-xl">
      <div className="flex items-center gap-4">
        <div className="relative flex h-18 w-24 shrink-0 items-center justify-center">
          <div className="absolute inset-x-3 top-5 h-9 rounded-full bg-cyan-300/8 transform-gpu blur-xl" />
          <HarbandIcon className="relative h-12 w-20 opacity-75" />
        </div>

        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-base font-semibold text-ink-soft">{status.label}</h2>
            <span className="rounded-full border border-zinc-400/15 bg-zinc-400/8 px-2.5 py-1 text-2xs font-medium uppercase tracking-[0.18em] text-ink-muted">
              {STATE_LABEL[status.state]}
            </span>
          </div>
          <p className="mt-1 truncate text-xs text-ink-faint">vision local preparada · {status.vision.endpoint}</p>
        </div>
      </div>

      <div className="mt-4 flex flex-wrap gap-2">
        {status.capabilities.map((capability) => (
          <span
            key={capability.id}
            className="rounded-full border border-zinc-400/12 bg-zinc-400/6 px-3 py-1 text-2xs uppercase tracking-[0.16em] text-ink-faint"
          >
            {capability.label}
          </span>
        ))}
        {status.materialsReady && (
          <span className="rounded-full border border-zinc-400/12 bg-zinc-400/6 px-3 py-1 text-2xs uppercase tracking-[0.16em] text-ink-faint">
            materiales listos
          </span>
        )}
      </div>
    </section>
  );
}