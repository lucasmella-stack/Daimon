import type { HarbandStatus } from '../harband/types.js';
import { HarbandIcon } from './HarbandIcon.js';

interface HarbandSoonViewProps {
  status: HarbandStatus;
  onBack: () => void;
}

export function HarbandSoonView({ status, onBack }: HarbandSoonViewProps) {
  return (
    <section className="flex min-h-full flex-col items-center justify-center px-6 py-10 text-center">
      <div className="relative flex h-40 w-64 items-center justify-center">
        <div className="absolute inset-x-10 top-14 h-14 rounded-full bg-cyan-300/12 transform-gpu blur-3xl" />
        <div className="absolute inset-x-12 bottom-7 h-10 rounded-full bg-violet-400/10 transform-gpu blur-2xl" />
        <HarbandIcon className="relative h-24 w-48 opacity-95" tone="hero" />
      </div>

      <p className="mt-8 text-xs uppercase tracking-[0.28em] text-ink-faint">{status.label}</p>
      <h1 className="mt-3 text-4xl font-semibold text-zinc-100 sm:text-5xl">Proximamente</h1>
      <p className="mt-4 max-w-xl text-sm leading-6 text-ink-faint">
        El slot queda reservado para vision local, dos camaras laterales, LED y conduccion osea. El hardware permanece inhabilitado hasta conectar el prototipo.
      </p>

      <div className="mt-7 flex flex-wrap justify-center gap-2">
        {status.capabilities.map((capability) => (
          <span key={capability.id} className="rounded-full border border-zinc-400/12 bg-zinc-400/6 px-3 py-1.5 text-xs uppercase tracking-[0.14em] text-ink-faint">
            {capability.label}
          </span>
        ))}
      </div>

      <button
        type="button"
        onClick={onBack}
        className="mt-9 rounded-full border border-edge bg-white/7 px-5 py-2.5 text-sm font-medium text-ink-soft transition hover:bg-edge"
      >
        Volver a prueba produccion
      </button>
    </section>
  );
}